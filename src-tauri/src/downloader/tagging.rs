//! Writes song details and cover art into downloaded files.
//!
//! Tagging is best effort: a song that downloaded correctly is never thrown
//! away because its tags or artwork could not be written.

use std::{path::Path, time::Duration};

use anyhow::{Context, Result};
use lofty::{
    config::WriteOptions,
    file::TaggedFileExt,
    picture::{MimeType, Picture, PictureType},
    prelude::ItemKey,
    probe::Probe,
    tag::{Accessor, Tag, TagExt},
};

const MAX_IMAGE_BYTES: usize = 12 * 1024 * 1024;

#[derive(Debug, Clone, Default)]
pub(crate) struct TrackTags {
    pub title: Option<String>,
    pub artists: Vec<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub track_number: Option<u32>,
    pub total_tracks: Option<u32>,
    pub disc_number: Option<u32>,
    pub release_date: Option<String>,
    pub isrc: Option<String>,
    pub cover: Option<Vec<u8>>,
}

fn image_mime(data: &[u8]) -> Option<MimeType> {
    if data.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(MimeType::Jpeg)
    } else if data.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some(MimeType::Png)
    } else {
        None
    }
}

/// Writes `tags` into the file. Existing values that `tags` doesn't know are
/// kept. When `replace_cover` is false, an existing cover is left alone.
pub(crate) fn write_tags(path: &Path, tags: &TrackTags, replace_cover: bool) -> Result<()> {
    let tagged_file = Probe::open(path)
        .context("Could not open the song to add its details.")?
        .guess_file_type()
        .context("Could not recognize the song's file type.")?
        .read()
        .context("Could not read the song's existing details.")?;
    let mut tag = tagged_file
        .primary_tag()
        .cloned()
        .unwrap_or_else(|| Tag::new(tagged_file.primary_tag_type()));

    if let Some(title) = tags
        .title
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        tag.set_title(title.trim().to_string());
    }
    if !tags.artists.is_empty() {
        tag.set_artist(tags.artists.join(", "));
    }
    if let Some(album) = tags
        .album
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        tag.set_album(album.trim().to_string());
    }
    if let Some(album_artist) = tags
        .album_artist
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        tag.insert_text(ItemKey::AlbumArtist, album_artist.trim().to_string());
    }
    if let Some(number) = tags.track_number.filter(|value| *value > 0) {
        tag.set_track(number);
    }
    if let Some(total) = tags.total_tracks.filter(|value| *value > 0) {
        tag.set_track_total(total);
    }
    if let Some(disc) = tags.disc_number.filter(|value| *value > 0) {
        tag.set_disk(disc);
    }
    if let Some(date) = tags
        .release_date
        .as_deref()
        .map(str::trim)
        .filter(|value| value.len() >= 4)
    {
        tag.insert_text(ItemKey::RecordingDate, date.to_string());
    }
    if let Some(isrc) = tags
        .isrc
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        tag.insert_text(ItemKey::Isrc, isrc.trim().to_string());
    }

    if let Some(cover) = tags.cover.as_ref() {
        let has_cover = !tag.pictures().is_empty();
        if let Some(mime) = image_mime(cover) {
            if replace_cover || !has_cover {
                tag.remove_picture_type(PictureType::CoverFront);
                tag.push_picture(Picture::new_unchecked(
                    PictureType::CoverFront,
                    Some(mime),
                    None,
                    cover.clone(),
                ));
            }
        }
    }

    tag.save_to_path(path, WriteOptions::default())
        .context("Could not save the song's details.")?;
    Ok(())
}

/// Async wrapper that runs the blocking tag writer off the async runtime.
pub(crate) async fn write_tags_async(
    path: std::path::PathBuf,
    tags: TrackTags,
    replace_cover: bool,
) -> Result<()> {
    tokio::task::spawn_blocking(move || write_tags(&path, &tags, replace_cover))
        .await
        .context("The tagging task did not finish.")?
}

pub(crate) fn http_client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(concat!("Loavy-Player/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(25))
        .build()
        .ok()
}

/// Downloads a JPEG or PNG image. Anything else (WebP, HTML, huge files) is ignored.
pub(crate) async fn fetch_image(client: &reqwest::Client, url: &str) -> Option<Vec<u8>> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    let response = client
        .get(parsed)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    if response
        .content_length()
        .is_some_and(|length| length as usize > MAX_IMAGE_BYTES)
    {
        return None;
    }
    let bytes = response.bytes().await.ok()?;
    if bytes.len() > MAX_IMAGE_BYTES || image_mime(&bytes).is_none() {
        return None;
    }
    Some(bytes.to_vec())
}

/// Tries a list of image URLs in order and returns the first usable one.
pub(crate) async fn fetch_first_image(
    client: &reqwest::Client,
    urls: &[String],
) -> Option<Vec<u8>> {
    for url in urls {
        if let Some(image) = fetch_image(client, url).await {
            return Some(image);
        }
    }
    None
}

/// Square, high-resolution artwork URLs for a YouTube video id, best first.
pub(crate) fn youtube_thumbnail_urls(video_id: &str) -> Vec<String> {
    if video_id.len() != 11
        || !video_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Vec::new();
    }
    ["maxresdefault", "sddefault", "hqdefault"]
        .iter()
        .map(|name| format!("https://i.ytimg.com/vi/{video_id}/{name}.jpg"))
        .collect()
}

/// YouTube Music artwork (googleusercontent) can be requested at any size.
pub(crate) fn upscale_music_artwork(url: &str) -> String {
    if !url.contains("googleusercontent.com") {
        return url.to_string();
    }
    match url.rfind('=') {
        Some(index) if url[index + 1..].starts_with('w') => {
            format!("{}=w1200-h1200-l90-rj", &url[..index])
        }
        _ => url.to_string(),
    }
}
