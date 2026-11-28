//! Reads song details for a Spotify link without spotDL.
//!
//! 1. With a connected Spotify account, the official Web API gives complete
//!    albums and playlists (every page) with ISRC codes.
//! 2. Without an account, Spotify's public embed page gives the same details
//!    for tracks, albums, and playlists.

use std::time::Duration;

use anyhow::{bail, Context, Result};
use serde_json::Value;

const API_ROOT: &str = "https://api.spotify.com/v1";
const BROWSER_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
const MAX_PAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_COLLECTION_TRACKS: usize = 5_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EntityKind {
    Track,
    Album,
    Playlist,
}

impl EntityKind {
    fn path(self) -> &'static str {
        match self {
            Self::Track => "track",
            Self::Album => "album",
            Self::Playlist => "playlist",
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct SpotifyEntity {
    pub kind: EntityKind,
    pub id: String,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct SpotifyTrack {
    pub id: Option<String>,
    pub title: String,
    pub artists: Vec<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub track_number: Option<u32>,
    pub total_tracks: Option<u32>,
    pub disc_number: Option<u32>,
    pub release_date: Option<String>,
    pub isrc: Option<String>,
    pub duration_ms: Option<u64>,
    pub cover_url: Option<String>,
    /// 1-based position inside the album or playlist.
    pub position: u32,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct SpotifyCollection {
    pub name: String,
    pub cover_url: Option<String>,
    pub tracks: Vec<SpotifyTrack>,
    /// "your Spotify account" or "Spotify's public page".
    pub source_label: &'static str,
}

pub(crate) fn parse_entity(url: &reqwest::Url) -> Result<SpotifyEntity> {
    let segments = url
        .path_segments()
        .map(|segments| segments.filter(|s| !s.is_empty()).collect::<Vec<_>>())
        .unwrap_or_default();
    for (index, segment) in segments.iter().enumerate() {
        let kind = match segment.to_ascii_lowercase().as_str() {
            "track" => EntityKind::Track,
            "album" => EntityKind::Album,
            "playlist" => EntityKind::Playlist,
            _ => continue,
        };
        let id = segments.get(index + 1).copied().unwrap_or_default().trim();
        if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
            bail!("The Spotify link has an invalid identifier.");
        }
        return Ok(SpotifyEntity {
            kind,
            id: id.to_string(),
        });
    }
    bail!("The Spotify link must point to a track, album, or playlist.")
}

fn client(user_agent: &str) -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(user_agent)
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(30))
        .build()
        .context("Could not prepare Spotify networking.")
}

/// Expands spotify.link / spoti.fi share links into an open.spotify.com URL.
pub(crate) async fn resolve_short_link(url: &reqwest::Url) -> Result<reqwest::Url> {
    let client = client(BROWSER_USER_AGENT)?;
    let response = client
        .get(url.clone())
        .send()
        .await
        .context("Could not open the Spotify share link.")?;
    let final_url = response.url().clone();
    if final_url
        .host_str()
        .is_some_and(|host| host.eq_ignore_ascii_case("open.spotify.com"))
    {
        return Ok(final_url);
    }
    let body = read_limited_text(response).await?;
    find_open_spotify_link(&body)
        .and_then(|link| reqwest::Url::parse(&link).ok())
        .context("The Spotify share link didn't lead to a track, album, or playlist.")
}

fn find_open_spotify_link(body: &str) -> Option<String> {
    let mut rest = body;
    while let Some(index) = rest.find("https://open.spotify.com/") {
        let candidate = &rest[index..];
        let end = candidate
            .find(|c: char| {
                c == '"' || c == '\'' || c == '<' || c == '?' || c == '&' || c.is_whitespace()
            })
            .unwrap_or(candidate.len());
        let link = &candidate[..end];
        if let Ok(url) = reqwest::Url::parse(link) {
            if parse_entity(&url).is_ok() {
                return Some(link.to_string());
            }
        }
        rest = &candidate[end.max(1)..];
    }
    None
}

async fn read_limited_text(response: reqwest::Response) -> Result<String> {
    if response
        .content_length()
        .is_some_and(|length| length as usize > MAX_PAGE_BYTES)
    {
        bail!("Spotify returned an unexpectedly large page.");
    }
    let bytes = response
        .bytes()
        .await
        .context("Could not read the Spotify page.")?;
    if bytes.len() > MAX_PAGE_BYTES {
        bail!("Spotify returned an unexpectedly large page.");
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Reads the track list, trying the connected account first.
pub(crate) async fn resolve(
    entity: &SpotifyEntity,
    access_token: Option<&str>,
) -> Result<SpotifyCollection> {
    let mut api_error = None;
    if let Some(token) = access_token.filter(|token| !token.is_empty()) {
        match resolve_with_api(entity, token).await {
            Ok(collection) if !collection.tracks.is_empty() => return Ok(collection),
            Ok(_) => api_error = Some("Spotify returned no songs for this link.".to_string()),
            Err(error) => api_error = Some(format!("{error:#}")),
        }
    }
    match resolve_with_embed(entity).await {
        Ok(collection) if !collection.tracks.is_empty() => Ok(collection),
        Ok(_) => bail!("Spotify returned no songs for this link. If it's a private playlist, connect your Spotify account on the Spotify page and try again."),
        Err(error) => match api_error {
            Some(api_error) => bail!("Could not read the Spotify link ({api_error}; {error:#})."),
            None => Err(error),
        },
    }
}

// ---------------------------------------------------------------------------
// Web API
// ---------------------------------------------------------------------------

async fn api_get(client: &reqwest::Client, token: &str, url: &str) -> Result<Value> {
    if !url.starts_with(API_ROOT) {
        bail!("Spotify returned an unexpected page link.");
    }
    for attempt in 0..4 {
        let response = client
            .get(url)
            .bearer_auth(token)
            .send()
            .await
            .context("Could not reach the Spotify Web API.")?;
        let status = response.status();
        if status.as_u16() == 429 && attempt < 3 {
            let wait = response
                .headers()
                .get("retry-after")
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.trim().parse::<u64>().ok())
                .unwrap_or(2)
                .clamp(1, 10);
            tokio::time::sleep(Duration::from_secs(wait)).await;
            continue;
        }
        if status.is_server_error() && attempt < 2 {
            tokio::time::sleep(Duration::from_millis(800)).await;
            continue;
        }
        if !status.is_success() {
            bail!("Spotify Web API answered HTTP {}", status.as_u16());
        }
        return response
            .json::<Value>()
            .await
            .context("Spotify Web API returned an invalid response.");
    }
    bail!("Spotify Web API is busy. Try again in a minute.")
}

fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn number(value: &Value, key: &str) -> Option<u64> {
    value.get(key).and_then(Value::as_u64)
}

fn artist_names(value: &Value) -> Vec<String> {
    value
        .get("artists")
        .and_then(Value::as_array)
        .map(|artists| {
            artists
                .iter()
                .filter_map(|artist| text(artist, "name"))
                .collect()
        })
        .unwrap_or_default()
}

/// Picks the largest image from a Spotify `images` style array.
fn best_image(images: Option<&Value>) -> Option<String> {
    let images = images?.as_array()?;
    images
        .iter()
        .filter_map(|image| {
            let url = text(image, "url")?;
            let width = number(image, "width")
                .or_else(|| number(image, "maxWidth"))
                .unwrap_or(0);
            Some((width, url))
        })
        .max_by_key(|(width, _)| *width)
        .map(|(_, url)| url)
}

fn api_track(track: &Value, album: Option<&Value>, position: u32) -> Option<SpotifyTrack> {
    if track.get("type").and_then(Value::as_str) == Some("episode") {
        return None;
    }
    let title = text(track, "name")?;
    let album = album.or_else(|| track.get("album"));
    let album_artists = album.map(artist_names).unwrap_or_default();
    Some(SpotifyTrack {
        id: text(track, "id"),
        title,
        artists: artist_names(track),
        album: album.and_then(|album| text(album, "name")),
        album_artist: album_artists.first().cloned(),
        track_number: number(track, "track_number").map(|n| n as u32),
        total_tracks: album
            .and_then(|album| number(album, "total_tracks"))
            .map(|n| n as u32),
        disc_number: number(track, "disc_number").map(|n| n as u32),
        release_date: album.and_then(|album| text(album, "release_date")),
        isrc: track.get("external_ids").and_then(|ids| text(ids, "isrc")),
        duration_ms: number(track, "duration_ms"),
        cover_url: album.and_then(|album| best_image(album.get("images"))),
        position,
    })
}

async fn resolve_with_api(entity: &SpotifyEntity, token: &str) -> Result<SpotifyCollection> {
    let client = client(concat!("Loavy-Player/", env!("CARGO_PKG_VERSION")))?;
    let id = &entity.id;
    match entity.kind {
        EntityKind::Track => {
            let track = api_get(&client, token, &format!("{API_ROOT}/tracks/{id}")).await?;
            let parsed = api_track(&track, None, 1).context("Spotify returned an empty track.")?;
            Ok(SpotifyCollection {
                name: parsed.title.clone(),
                cover_url: parsed.cover_url.clone(),
                tracks: vec![parsed],
                source_label: "your Spotify account",
            })
        }
        EntityKind::Album => {
            let album = api_get(&client, token, &format!("{API_ROOT}/albums/{id}")).await?;
            let mut items = album
                .pointer("/tracks/items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut next = album
                .pointer("/tracks/next")
                .and_then(Value::as_str)
                .map(str::to_string);
            while let Some(url) = next.take() {
                if items.len() >= MAX_COLLECTION_TRACKS {
                    break;
                }
                let page = api_get(&client, token, &url).await?;
                items.extend(
                    page.get("items")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default(),
                );
                next = page.get("next").and_then(Value::as_str).map(str::to_string);
            }
            let tracks = items
                .iter()
                .enumerate()
                .filter_map(|(index, track)| api_track(track, Some(&album), index as u32 + 1))
                .collect();
            Ok(SpotifyCollection {
                name: text(&album, "name").unwrap_or_else(|| "Spotify album".to_string()),
                cover_url: best_image(album.get("images")),
                tracks,
                source_label: "your Spotify account",
            })
        }
        EntityKind::Playlist => {
            let playlist = api_get(
                &client,
                token,
                &format!("{API_ROOT}/playlists/{id}?fields=name,images"),
            )
            .await?;
            let mut entries = Vec::new();
            // Newer Web API versions name the list "items"; older ones "tracks".
            let mut next = Some(format!("{API_ROOT}/playlists/{id}/items?limit=50&offset=0"));
            let mut tried_legacy = false;
            while let Some(url) = next.take() {
                if entries.len() >= MAX_COLLECTION_TRACKS {
                    break;
                }
                let page = match api_get(&client, token, &url).await {
                    Ok(page) => page,
                    Err(_) if !tried_legacy && entries.is_empty() => {
                        tried_legacy = true;
                        next = Some(format!(
                            "{API_ROOT}/playlists/{id}/tracks?limit=50&offset=0"
                        ));
                        continue;
                    }
                    Err(error) => return Err(error),
                };
                for entry in page
                    .get("items")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    if let Some(track) = entry.get("item").or_else(|| entry.get("track")) {
                        if !track.is_null() {
                            entries.push(track.clone());
                        }
                    }
                }
                next = page.get("next").and_then(Value::as_str).map(str::to_string);
            }
            let tracks = entries
                .iter()
                .enumerate()
                .filter_map(|(index, track)| api_track(track, None, index as u32 + 1))
                .collect();
            Ok(SpotifyCollection {
                name: text(&playlist, "name").unwrap_or_else(|| "Spotify playlist".to_string()),
                cover_url: best_image(playlist.get("images")),
                tracks,
                source_label: "your Spotify account",
            })
        }
    }
}

// ---------------------------------------------------------------------------
// Public embed page
// ---------------------------------------------------------------------------

async fn fetch_embed_entity(client: &reqwest::Client, kind: EntityKind, id: &str) -> Result<Value> {
    let url = format!("https://open.spotify.com/embed/{}/{id}", kind.path());
    let mut last_error = None;
    for attempt in 0..3 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(700 * attempt as u64)).await;
        }
        let response = match client
            .get(&url)
            .header("Accept-Language", "en")
            .send()
            .await
        {
            Ok(response) => response,
            Err(error) => {
                last_error = Some(anyhow::Error::from(error).context("Could not reach Spotify."));
                continue;
            }
        };
        let status = response.status();
        if status.as_u16() == 404 {
            bail!(
                "Spotify couldn't find this {}. Check that the link is public.",
                kind.path()
            );
        }
        if !status.is_success() {
            last_error = Some(anyhow::anyhow!("Spotify answered HTTP {}", status.as_u16()));
            continue;
        }
        let body = read_limited_text(response).await?;
        return parse_embed_page(&body);
    }
    Err(last_error.unwrap_or_else(|| anyhow::anyhow!("Could not reach Spotify.")))
}

pub(crate) fn parse_embed_page(body: &str) -> Result<Value> {
    let marker = "id=\"__NEXT_DATA__\"";
    let start = body
        .find(marker)
        .and_then(|index| body[index..].find('>').map(|offset| index + offset + 1))
        .context("Spotify's page format changed (song details are missing).")?;
    let end = body[start..]
        .find("</script>")
        .map(|offset| start + offset)
        .context("Spotify's page format changed (song details are incomplete).")?;
    let data: Value = serde_json::from_str(&body[start..end])
        .context("Spotify's page contained unreadable song details.")?;
    if let Some(entity) = data.pointer("/props/pageProps/state/data/entity") {
        if entity.is_object() {
            return Ok(entity.clone());
        }
    }
    find_entity(&data)
        .cloned()
        .context("Spotify's page didn't include the song list.")
}

fn find_entity(value: &Value) -> Option<&Value> {
    match value {
        Value::Object(map) => {
            if map.contains_key("trackList")
                || (map.contains_key("type") && map.contains_key("name") && map.contains_key("uri"))
            {
                return Some(value);
            }
            map.values().find_map(find_entity)
        }
        Value::Array(items) => items.iter().find_map(find_entity),
        _ => None,
    }
}

fn embed_cover(entity: &Value) -> Option<String> {
    best_image(entity.pointer("/coverArt/sources"))
        .or_else(|| best_image(entity.pointer("/visualIdentity/image")))
        .or_else(|| best_image(entity.get("images")))
}

fn split_artists(subtitle: &str) -> Vec<String> {
    subtitle
        .replace('\u{a0}', " ")
        .split(", ")
        .map(str::trim)
        .filter(|artist| !artist.is_empty())
        .map(str::to_string)
        .collect()
}

fn embed_release_date(entity: &Value) -> Option<String> {
    entity
        .pointer("/releaseDate/isoString")
        .and_then(Value::as_str)
        .or_else(|| entity.get("releaseDate").and_then(Value::as_str))
        .map(|date| date.chars().take(10).collect::<String>())
        .filter(|date| date.len() >= 4)
}

fn id_from_uri(uri: Option<&str>) -> Option<String> {
    uri?.rsplit(':')
        .next()
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

pub(crate) fn embed_collection(entity: &Value, kind: EntityKind) -> SpotifyCollection {
    let name = text(entity, "name")
        .or_else(|| text(entity, "title"))
        .unwrap_or_else(|| "Spotify".to_string());
    let cover_url = embed_cover(entity);
    let subtitle_artists = text(entity, "subtitle")
        .map(|s| split_artists(&s))
        .unwrap_or_default();
    let release_date = embed_release_date(entity);

    if kind == EntityKind::Track {
        let mut artists = artist_names(entity);
        if artists.is_empty() {
            artists = subtitle_artists;
        }
        let track = SpotifyTrack {
            id: id_from_uri(entity.get("uri").and_then(Value::as_str))
                .or_else(|| text(entity, "id")),
            title: name.clone(),
            album_artist: artists.first().cloned(),
            artists,
            release_date,
            duration_ms: number(entity, "duration"),
            cover_url: cover_url.clone(),
            position: 1,
            ..SpotifyTrack::default()
        };
        return SpotifyCollection {
            name,
            cover_url,
            tracks: vec![track],
            source_label: "Spotify's public page",
        };
    }

    let list = entity
        .get("trackList")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let total = list.len() as u32;
    let tracks = list
        .iter()
        .filter(|item| {
            item.get("entityType")
                .and_then(Value::as_str)
                .unwrap_or("track")
                == "track"
                && !item
                    .get("uri")
                    .and_then(Value::as_str)
                    .is_some_and(|uri| uri.starts_with("spotify:episode:"))
        })
        .enumerate()
        .filter_map(|(index, item)| {
            let title = text(item, "title").or_else(|| text(item, "name"))?;
            let mut artists = text(item, "subtitle")
                .map(|s| split_artists(&s))
                .unwrap_or_default();
            if artists.is_empty() {
                artists = artist_names(item);
            }
            let position = index as u32 + 1;
            let is_album = kind == EntityKind::Album;
            Some(SpotifyTrack {
                id: id_from_uri(item.get("uri").and_then(Value::as_str)),
                title,
                album: is_album.then(|| name.clone()),
                album_artist: if is_album {
                    subtitle_artists.first().cloned()
                } else {
                    artists.first().cloned()
                },
                artists,
                track_number: is_album.then_some(position),
                total_tracks: is_album.then_some(total),
                disc_number: is_album.then_some(1),
                release_date: if is_album { release_date.clone() } else { None },
                duration_ms: number(item, "duration"),
                cover_url: if is_album { cover_url.clone() } else { None },
                position,
                ..SpotifyTrack::default()
            })
        })
        .collect();
    SpotifyCollection {
        name,
        cover_url,
        tracks,
        source_label: "Spotify's public page",
    }
}

/// The public track page links to the album. Reading that album gives the
/// album name, track number, and artwork that the track embed lacks.
async fn enrich_single_track(client: &reqwest::Client, track_id: &str, track: &mut SpotifyTrack) {
    let Ok(response) = client
        .get(format!("https://open.spotify.com/track/{track_id}"))
        .header("Accept-Language", "en")
        .send()
        .await
    else {
        return;
    };
    let Ok(body) = read_limited_text(response).await else {
        return;
    };
    let album_id = body
        .split("https://open.spotify.com/album/")
        .skip(1)
        .filter_map(|rest| {
            let id: String = rest
                .chars()
                .take_while(char::is_ascii_alphanumeric)
                .collect();
            (id.len() == 22).then_some(id)
        })
        .next();
    let Some(album_id) = album_id else { return };
    let Ok(album) = fetch_embed_entity(client, EntityKind::Album, &album_id).await else {
        return;
    };
    let album = embed_collection(&album, EntityKind::Album);
    if let Some(found) = album
        .tracks
        .iter()
        .find(|item| item.id.as_deref() == Some(track_id))
        .or_else(|| {
            album.tracks.iter().find(|item| {
                super::matcher::normalize(&item.title) == super::matcher::normalize(&track.title)
            })
        })
    {
        track.album = found.album.clone();
        track.album_artist = found.album_artist.clone().or(track.album_artist.take());
        track.track_number = found.track_number;
        track.total_tracks = found.total_tracks;
        track.disc_number = found.disc_number;
        track.release_date = track
            .release_date
            .take()
            .or_else(|| found.release_date.clone());
        if found.cover_url.is_some() {
            track.cover_url = found.cover_url.clone();
        }
    }
}

async fn resolve_with_embed(entity: &SpotifyEntity) -> Result<SpotifyCollection> {
    let client = client(BROWSER_USER_AGENT)?;
    let value = fetch_embed_entity(&client, entity.kind, &entity.id).await?;
    let mut collection = embed_collection(&value, entity.kind);
    if entity.kind == EntityKind::Track {
        if let Some(track) = collection.tracks.first_mut() {
            enrich_single_track(&client, &entity.id, track).await;
        }
    }
    Ok(collection)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_entities_from_localized_links() {
        let url =
            reqwest::Url::parse("https://open.spotify.com/intl-pt/track/0VjIjW4GlUZAMYd2vXMi3b")
                .unwrap();
        let entity = parse_entity(&url).unwrap();
        assert_eq!(entity.kind, EntityKind::Track);
        assert_eq!(entity.id, "0VjIjW4GlUZAMYd2vXMi3b");
        assert!(
            parse_entity(&reqwest::Url::parse("https://open.spotify.com/artist/x").unwrap())
                .is_err()
        );
    }

    #[test]
    fn reads_album_embeds() {
        let page = r#"<html><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"state":{"data":{"entity":{
            "type":"album","name":"Discovery","uri":"spotify:album:abc","subtitle":"Daft Punk",
            "releaseDate":{"isoString":"2001-03-12T00:00:00Z"},
            "coverArt":{"sources":[{"url":"https://i.scdn.co/small","width":64},{"url":"https://i.scdn.co/large","width":640}]},
            "trackList":[
              {"uri":"spotify:track:1","title":"One More Time","subtitle":"Daft Punk","duration":320357},
              {"uri":"spotify:track:2","title":"Aerodynamic","subtitle":"Daft Punk, Someone","duration":212546}
            ]}}}}}}</script></html>"#;
        let entity = parse_embed_page(page).unwrap();
        let album = embed_collection(&entity, EntityKind::Album);
        assert_eq!(album.name, "Discovery");
        assert_eq!(album.cover_url.as_deref(), Some("https://i.scdn.co/large"));
        assert_eq!(album.tracks.len(), 2);
        assert_eq!(album.tracks[1].artists, vec!["Daft Punk", "Someone"]);
        assert_eq!(album.tracks[1].track_number, Some(2));
        assert_eq!(album.tracks[1].total_tracks, Some(2));
        assert_eq!(album.tracks[0].release_date.as_deref(), Some("2001-03-12"));
        assert_eq!(album.tracks[0].album.as_deref(), Some("Discovery"));
    }

    #[test]
    fn finds_share_link_targets() {
        let body = r#"<a href="https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b?si=1">"#;
        assert_eq!(
            find_open_spotify_link(body).as_deref(),
            Some("https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b")
        );
    }
}
