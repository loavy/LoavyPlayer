//! YouTube Music inside Loavy: song search, radio ("up next"), lyrics and a
//! small cache of the songs being played. Audio comes straight from YouTube
//! (directly, or through yt-dlp when needed), so there are no ads.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, SystemTime},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;

use crate::state::AppState;

const API_BASE: &str = "https://music.youtube.com/youtubei/v1";
const CLIENT_NAME: &str = "WEB_REMIX";
const CLIENT_NAME_ID: &str = "67";
const CLIENT_VERSION: &str = "1.20251117.03.00";
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/// The "Songs" filter of the YouTube Music search page.
const SONGS_FILTER: &str = "EgWKAQIIAWoMEA4QChADEAQQCRAF";
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MAX_RESULTS: usize = 40;
const CACHE_FOLDER: &str = "ytmusic-cache";
const CACHE_MAX_FILES: usize = 80;
const CACHE_MAX_BYTES: u64 = 700 * 1024 * 1024;
const TYPE_LABELS: &[&str] = &[
    "song",
    "songs",
    "música",
    "músicas",
    "video",
    "vídeo",
    "videos",
    "vídeos",
    "episode",
    "episódio",
    "single",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct YtMusicTrack {
    pub video_id: String,
    pub title: String,
    pub artists: Vec<String>,
    pub album: Option<String>,
    pub duration_ms: Option<u64>,
    pub thumbnail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamedAudio {
    pub path: String,
    pub bytes: u64,
}

pub(crate) fn valid_video_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn ensure_online(state: &AppState) -> Result<(), String> {
    let db = state.db.lock().map_err(|error| error.to_string())?;
    if db
        .get_setting("offlineMode")
        .map_err(|error| error.to_string())?
        .as_deref()
        == Some("true")
    {
        return Err("Offline mode is on. Turn it off in Settings to use YouTube Music.".into());
    }
    Ok(())
}

fn client() -> Result<reqwest::Client, String> {
    static CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .user_agent(USER_AGENT)
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(20))
                .build()
                .ok()
        })
        .clone()
        .ok_or_else(|| "Loavy could not prepare a connection to YouTube Music.".to_string())
}

fn context(language: &str) -> Value {
    let (hl, gl) = if language.to_ascii_lowercase().starts_with("pt") {
        ("pt", "BR")
    } else {
        ("en", "US")
    };
    json!({
        "client": {
            "clientName": CLIENT_NAME,
            "clientVersion": CLIENT_VERSION,
            "hl": hl,
            "gl": gl
        },
        "user": { "lockedSafetyMode": false }
    })
}

async fn post(endpoint: &str, body: Value, language: &str) -> Result<Value, String> {
    request(endpoint, body, language, None, &[]).await
}

/// One YouTube Music API call; signed in when an account is given.
async fn request(
    endpoint: &str,
    mut body: Value,
    language: &str,
    account: Option<&Account>,
    query: &[(&str, &str)],
) -> Result<Value, String> {
    body["context"] = context(language);
    let mut url = reqwest::Url::parse(&format!("{API_BASE}/{endpoint}"))
        .map_err(|error| error.to_string())?;
    url.query_pairs_mut().append_pair("prettyPrint", "false");
    for (key, value) in query {
        url.query_pairs_mut().append_pair(key, value);
    }
    let mut builder = client()?
        .post(url)
        .header("Origin", "https://music.youtube.com")
        .header("X-Origin", "https://music.youtube.com")
        .header("Referer", "https://music.youtube.com/")
        .header("X-YouTube-Client-Name", CLIENT_NAME_ID)
        .header("X-YouTube-Client-Version", CLIENT_VERSION);
    builder = match account {
        Some(account) => builder
            .header("Cookie", &account.cookie_header)
            .header("Authorization", account.authorization())
            .header("X-Goog-AuthUser", "0"),
        None => builder.header("Cookie", "SOCS=CAI"),
    };
    let response = builder.json(&body).send().await.map_err(|_| {
        "YouTube Music could not be reached. Check your connection and try again.".to_string()
    })?;
    if account.is_some() && matches!(response.status().as_u16(), 401 | 403) {
        return Err(SIGNED_OUT.into());
    }
    if !response.status().is_success() {
        return Err(format!(
            "YouTube Music answered with HTTP {}. Try again in a moment.",
            response.status().as_u16()
        ));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|_| "YouTube Music stopped answering. Try again.".to_string())?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("YouTube Music sent an unexpectedly large answer.".into());
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| "YouTube Music sent an answer Loavy could not read.".to_string())
}

/// Collects every value stored under `key`, anywhere in the document.
fn collect<'a>(value: &'a Value, key: &str, out: &mut Vec<&'a Value>) {
    match value {
        Value::Object(map) => {
            for (name, child) in map {
                if name == key {
                    out.push(child);
                } else {
                    collect(child, key, out);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                collect(item, key, out);
            }
        }
        _ => {}
    }
}

fn find_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    match value {
        Value::Object(map) => {
            if let Some(found) = map.get(key).and_then(Value::as_str) {
                return Some(found);
            }
            map.values().find_map(|child| find_str(child, key))
        }
        Value::Array(items) => items.iter().find_map(|item| find_str(item, key)),
        _ => None,
    }
}

fn runs(value: Option<&Value>) -> Vec<&Value> {
    value
        .and_then(|value| value.get("runs"))
        .and_then(Value::as_array)
        .map(|items| items.iter().collect())
        .unwrap_or_default()
}

fn run_text(run: &Value) -> &str {
    run.get("text").and_then(Value::as_str).unwrap_or_default()
}

fn joined_text(value: Option<&Value>) -> String {
    runs(value)
        .into_iter()
        .map(run_text)
        .collect::<String>()
        .trim()
        .to_string()
}

fn page_type(run: &Value) -> &str {
    run.pointer("/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn parse_duration(text: &str) -> Option<u64> {
    let parts = text.trim().split(':').collect::<Vec<_>>();
    if !(2..=3).contains(&parts.len()) {
        return None;
    }
    let mut seconds = 0u64;
    for part in parts {
        if part.is_empty() || part.len() > 3 || !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        seconds = seconds * 60 + part.parse::<u64>().ok()?;
    }
    Some(seconds * 1000)
}

fn upscale_thumbnail(url: &str) -> String {
    let url = if let Some(rest) = url.strip_prefix("//") {
        format!("https://{rest}")
    } else {
        url.to_string()
    };
    if url.contains("googleusercontent.com") || url.contains("ggpht.com") {
        if let Some(index) = url.rfind("=w") {
            return format!("{}=w544-h544-l90-rj", &url[..index]);
        }
    }
    url
}

fn thumbnail_from(list: Option<&Value>) -> Option<String> {
    let url = list?
        .as_array()?
        .iter()
        .filter_map(|thumbnail| thumbnail.get("url").and_then(Value::as_str))
        .last()?;
    let url = upscale_thumbnail(url);
    url.starts_with("https://").then_some(url)
}

/// Reads artists, album and length from a "Artist • Album • 3:45" line.
fn read_byline(lines: &[&Value]) -> (Vec<String>, Option<String>, Option<u64>) {
    let mut artists = Vec::new();
    let mut album = None;
    let mut duration_ms = None;
    let mut plain_groups = Vec::new();
    for line in lines {
        let mut group = String::new();
        for run in runs(Some(*line)) {
            let text = run_text(run);
            match page_type(run) {
                "MUSIC_PAGE_TYPE_ARTIST" | "MUSIC_PAGE_TYPE_USER_CHANNEL" => {
                    if !text.trim().is_empty() {
                        artists.push(text.trim().to_string());
                    }
                }
                "MUSIC_PAGE_TYPE_ALBUM" => album = Some(text.trim().to_string()),
                _ => {
                    if let Some(milliseconds) = parse_duration(text) {
                        duration_ms = Some(milliseconds);
                    } else if text.trim() == "•" {
                        if !group.trim().is_empty() {
                            plain_groups.push(group.trim().to_string());
                        }
                        group.clear();
                    } else {
                        group.push_str(text);
                    }
                }
            }
        }
        if !group.trim().is_empty() {
            plain_groups.push(group.trim().to_string());
        }
    }
    if artists.is_empty() {
        if let Some(group) = plain_groups
            .iter()
            .find(|group| !TYPE_LABELS.contains(&group.to_lowercase().as_str()))
        {
            artists = group
                .split(" & ")
                .flat_map(|part| part.split(", "))
                .map(str::trim)
                .filter(|part| !part.is_empty())
                .map(str::to_string)
                .collect();
        }
    }
    (
        artists,
        album.filter(|album| !album.is_empty()),
        duration_ms,
    )
}

fn parse_list_item(item: &Value) -> Option<YtMusicTrack> {
    let video_id = item
        .pointer("/playlistItemData/videoId")
        .and_then(Value::as_str)
        .or_else(|| find_str(item.get("overlay")?, "videoId"))
        .or_else(|| find_str(item.get("flexColumns")?, "videoId"))?;
    if !valid_video_id(video_id) {
        return None;
    }
    let columns = item
        .get("flexColumns")
        .and_then(Value::as_array)
        .map(|columns| {
            columns
                .iter()
                .filter_map(|column| {
                    column.pointer("/musicResponsiveListItemFlexColumnRenderer/text")
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let title = joined_text(columns.first().copied());
    if title.is_empty() {
        return None;
    }
    let mut lines = columns.iter().skip(1).copied().collect::<Vec<_>>();
    if let Some(fixed) = item.get("fixedColumns").and_then(Value::as_array) {
        lines.extend(fixed.iter().filter_map(|column| {
            column.pointer("/musicResponsiveListItemFixedColumnRenderer/text")
        }));
    }
    let (artists, album, duration_ms) = read_byline(&lines);
    Some(YtMusicTrack {
        video_id: video_id.to_string(),
        title,
        artists,
        album,
        duration_ms,
        thumbnail: thumbnail_from(
            item.pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails"),
        )
        .or_else(|| Some(format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"))),
    })
}

fn parse_panel_item(item: &Value) -> Option<YtMusicTrack> {
    let video_id = item.get("videoId").and_then(Value::as_str)?;
    if !valid_video_id(video_id) {
        return None;
    }
    let title = joined_text(item.get("title"));
    if title.is_empty() {
        return None;
    }
    let byline = item
        .get("longBylineText")
        .or_else(|| item.get("shortBylineText"));
    let lines = byline.into_iter().collect::<Vec<_>>();
    let (artists, album, byline_duration) = read_byline(&lines);
    let duration_ms = item
        .pointer("/lengthText/runs/0/text")
        .and_then(Value::as_str)
        .and_then(parse_duration)
        .or(byline_duration);
    Some(YtMusicTrack {
        video_id: video_id.to_string(),
        title,
        artists,
        album,
        duration_ms,
        thumbnail: thumbnail_from(item.pointer("/thumbnail/thumbnails"))
            .or_else(|| Some(format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"))),
    })
}

fn unique_up_to(
    tracks: impl IntoIterator<Item = YtMusicTrack>,
    skip: Option<&str>,
    limit: usize,
) -> Vec<YtMusicTrack> {
    let mut seen = HashSet::new();
    if let Some(skip) = skip {
        seen.insert(skip.to_string());
    }
    tracks
        .into_iter()
        .filter(|track| seen.insert(track.video_id.clone()))
        .take(limit)
        .collect()
}

fn unique(tracks: impl IntoIterator<Item = YtMusicTrack>, skip: Option<&str>) -> Vec<YtMusicTrack> {
    unique_up_to(tracks, skip, MAX_RESULTS)
}

async fn search_songs(query: &str, language: &str) -> Result<Vec<YtMusicTrack>, String> {
    let value = post(
        "search",
        json!({ "query": query, "params": SONGS_FILTER }),
        language,
    )
    .await?;
    let mut items = Vec::new();
    collect(&value, "musicResponsiveListItemRenderer", &mut items);
    Ok(unique(items.into_iter().filter_map(parse_list_item), None))
}

async fn watch_next(video_id: &str, language: &str) -> Result<Value, String> {
    post(
        "next",
        json!({
            "videoId": video_id,
            "playlistId": format!("RDAMVM{video_id}"),
            "isAudioOnly": true,
            "enablePersistentPlaylistPanel": true,
            "tunerSettingValue": "AUTOMIX_SETTING_NORMAL"
        }),
        language,
    )
    .await
}

/// Results found with yt-dlp, used when the YouTube Music web API changes.
async fn fallback_tracks(
    state: &AppState,
    query_url: &str,
    skip: Option<&str>,
    limit: usize,
) -> Result<Vec<YtMusicTrack>, String> {
    let results = crate::downloader::search_music(&state.app_data_dir, query_url, limit)
        .await
        .map_err(|error| format!("{error:#}"))?;
    Ok(unique_up_to(
        results.into_iter().map(|result| {
            let artist = result
                .channel
                .trim()
                .trim_end_matches(" - Topic")
                .trim()
                .to_string();
            YtMusicTrack {
                thumbnail: Some(format!(
                    "https://i.ytimg.com/vi/{}/hqdefault.jpg",
                    result.video_id
                )),
                video_id: result.video_id,
                title: result.title,
                artists: if artist.is_empty() {
                    Vec::new()
                } else {
                    vec![artist]
                },
                album: None,
                duration_ms: result
                    .duration_secs
                    .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
                    .map(|seconds| (seconds * 1000.0) as u64),
            }
        }),
        skip,
        limit,
    ))
}

#[tauri::command]
pub async fn ytmusic_search(
    state: State<'_, AppState>,
    query: String,
    language: Option<String>,
) -> Result<Vec<YtMusicTrack>, String> {
    ensure_online(&state)?;
    let query = query.trim().to_string();
    let length = query.chars().count();
    if length == 0 || length > 200 {
        return Err("Search with 1–200 characters, such as a song or an artist.".into());
    }
    let language = language.unwrap_or_default();
    let api_error = match search_songs(&query, &language).await {
        Ok(results) if !results.is_empty() => return Ok(results),
        Ok(_) => None,
        Err(error) => Some(error),
    };
    let url = reqwest::Url::parse_with_params(
        "https://music.youtube.com/search",
        &[("q", query.as_str())],
    )
    .map_err(|error| error.to_string())?;
    match fallback_tracks(&state, &format!("{url}#songs"), None, 30).await {
        Ok(results) => Ok(results),
        Err(error) => Err(api_error.unwrap_or(error)),
    }
}

#[tauri::command]
pub async fn ytmusic_radio(
    state: State<'_, AppState>,
    video_id: String,
    language: Option<String>,
) -> Result<Vec<YtMusicTrack>, String> {
    if !valid_video_id(&video_id) {
        return Err("This YouTube Music song is not valid.".into());
    }
    ensure_online(&state)?;
    let language = language.unwrap_or_default();
    let api_error = match watch_next(&video_id, &language).await {
        Ok(value) => {
            let mut items = Vec::new();
            collect(&value, "playlistPanelVideoRenderer", &mut items);
            let tracks = unique(
                items.into_iter().filter_map(parse_panel_item),
                Some(video_id.as_str()),
            );
            if !tracks.is_empty() {
                return Ok(tracks);
            }
            None
        }
        Err(error) => Some(error),
    };
    let url = format!("https://music.youtube.com/watch?v={video_id}&list=RDAMVM{video_id}");
    match fallback_tracks(&state, &url, Some(video_id.as_str()), 30).await {
        Ok(results) => Ok(results),
        Err(error) => Err(api_error.unwrap_or(error)),
    }
}

/// Plain lyrics from YouTube Music itself (provided by LyricFind).
pub(crate) async fn youtube_lyrics(
    video_id: &str,
    language: &str,
) -> Result<Option<String>, String> {
    let next = watch_next(video_id, language).await?;
    let mut ids = Vec::new();
    collect(&next, "browseId", &mut ids);
    let Some(browse_id) = ids
        .into_iter()
        .filter_map(Value::as_str)
        .find(|id| id.starts_with("MPLYt"))
        .map(str::to_string)
    else {
        return Ok(None);
    };
    let page = post("browse", json!({ "browseId": browse_id }), language).await?;
    let mut shelves = Vec::new();
    collect(&page, "musicDescriptionShelfRenderer", &mut shelves);
    Ok(shelves.into_iter().find_map(|shelf| {
        let text = runs(shelf.get("description"))
            .into_iter()
            .map(run_text)
            .collect::<String>();
        let text = text.trim().replace("\r\n", "\n");
        (!text.is_empty()).then_some(text)
    }))
}

const SIGNED_OUT: &str = "YouTube Music did not accept the sign-in. Sign in to music.youtube.com in your browser, then connect again.";
const BROWSERS: &[&str] = &[
    "firefox", "chrome", "edge", "brave", "opera", "vivaldi", "chromium",
];
const MAX_PLAYLIST_PAGES: usize = 60;

/// The signed-in YouTube Music session, read from the user's browser and kept
/// in memory only (it is never written to disk by Loavy).
#[derive(Clone)]
struct Account {
    browser: String,
    cookie_header: String,
    sapisid: String,
}

impl Account {
    fn authorization(&self) -> String {
        use sha1::{Digest, Sha1};
        let seconds = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_secs())
            .unwrap_or_default();
        let digest = Sha1::digest(format!(
            "{seconds} {} https://music.youtube.com",
            self.sapisid
        ));
        let hex = digest
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        format!("SAPISIDHASH {seconds}_{hex}")
    }
}

fn account_slot() -> &'static Mutex<Option<Account>> {
    static ACCOUNT: OnceLock<Mutex<Option<Account>>> = OnceLock::new();
    ACCOUNT.get_or_init(|| Mutex::new(None))
}

/// Reads the YouTube cookies from a Netscape cookie file.
fn account_from_cookie_file(browser: &str, contents: &str) -> Option<Account> {
    let mut cookies: Vec<(String, String)> = Vec::new();
    for line in contents.lines() {
        let line = line.strip_prefix("#HttpOnly_").unwrap_or(line);
        if line.starts_with('#') || line.trim().is_empty() {
            continue;
        }
        let fields = line.split('\t').collect::<Vec<_>>();
        if fields.len() < 7 {
            continue;
        }
        let domain = fields[0].trim_start_matches('.').to_ascii_lowercase();
        if domain != "youtube.com" && !domain.ends_with(".youtube.com") {
            continue;
        }
        let (name, value) = (fields[5].trim(), fields[6].trim());
        if name.is_empty() || value.contains(['\r', '\n', ';']) {
            continue;
        }
        if let Some(existing) = cookies.iter_mut().find(|(known, _)| known == name) {
            // Prefer the cookie set for the whole site.
            if fields[0].starts_with('.') {
                existing.1 = value.to_string();
            }
        } else {
            cookies.push((name.to_string(), value.to_string()));
        }
    }
    account_from_pairs(browser, cookies)
}

fn account_from_pairs(source: &str, cookies: Vec<(String, String)>) -> Option<Account> {
    let find = |key: &str| {
        cookies
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.clone())
    };
    let sapisid = find("SAPISID").or_else(|| find("__Secure-3PAPISID"))?;
    let cookie_header = cookies
        .iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ");
    Some(Account {
        browser: source.to_string(),
        cookie_header,
        sapisid,
    })
}

/// Sign-in sources besides browsers: a pasted token, or the YouTube Music
/// window inside Loavy.
const TOKEN_SOURCE: &str = "token";
const WEB_SOURCE: &str = "web";
const TOKEN_FILE: &str = "ytmusic-token.txt";
const TOKEN_MISSING: &str = "Paste your YouTube Music token again to sign in.";
const TOKEN_REFUSED: &str = "YouTube Music did not accept this token. It may have expired: copy a new one and paste it again.";
const WEB_SIGNED_OUT: &str =
    "Your Google sign-in in Loavy has ended. Sign in with Google again in the Sign in tab.";

/// Reads a pasted token: the Cookie header from the browser's developer
/// tools (with or without the "Cookie:" name), or a whole copied request.
fn account_from_token(text: &str) -> Option<Account> {
    let text = text.trim();
    // A "Cookie:" line (copied headers, or "Copy as cURL"), else the value alone.
    let header = match text.to_ascii_lowercase().find("cookie:") {
        Some(at) => text[at + "cookie:".len()..]
            .lines()
            .next()
            .unwrap_or("")
            .to_string(),
        None => text.lines().map(str::trim).collect::<Vec<_>>().join(""),
    };
    let header = header
        .trim()
        .trim_end_matches(|c: char| c == '\\' || c.is_whitespace())
        .trim_matches(|c: char| c == '"' || c == '\'');
    let mut cookies: Vec<(String, String)> = Vec::new();
    for part in header.split(';') {
        let Some((name, value)) = part.split_once('=') else {
            continue;
        };
        let (name, value) = (name.trim(), value.trim());
        if name.is_empty()
            || name.contains([' ', '\t'])
            || value.contains(['\r', '\n'])
            || cookies.iter().any(|(known, _)| known == name)
        {
            continue;
        }
        cookies.push((name.to_string(), value.to_string()));
    }
    account_from_pairs(TOKEN_SOURCE, cookies)
}

/// Uses the cookies of a Google sign-in made in Loavy. False when they hold
/// no YouTube sign-in.
pub(crate) fn use_google_cookies(cookies: Vec<(String, String)>) -> bool {
    match account_from_pairs(WEB_SOURCE, cookies) {
        Some(account) => {
            remember_account(&account);
            true
        }
        None => false,
    }
}

/// The account Loavy is signed in with, if any (for pages that are better signed in).
async fn optional_account(
    app: &tauri::AppHandle,
    state: &AppState,
    browser: Option<&str>,
) -> Option<Account> {
    let browser = browser
        .map(str::trim)
        .filter(|browser| !browser.is_empty())?;
    account(app, state, browser, false).await.ok()
}

fn token_path(state: &AppState) -> PathBuf {
    state.app_data_dir.join(TOKEN_FILE)
}

fn remember_account(account: &Account) {
    if let Ok(mut slot) = account_slot().lock() {
        *slot = Some(account.clone());
    }
}

/// Signs in with a pasted token. With `remember`, the token is kept in
/// Loavy's data folder so the next launch is signed in too.
#[tauri::command]
pub async fn ytmusic_set_token(
    state: State<'_, AppState>,
    token: String,
    remember: bool,
) -> Result<(), String> {
    if token.len() > 64 * 1024 {
        return Err("This token is too long. Copy only the Cookie value.".into());
    }
    let account = account_from_token(&token).ok_or_else(|| {
        "This doesn't look like a YouTube Music token: it must contain the SAPISID cookie. Copy the whole Cookie value from a request to music.youtube.com.".to_string()
    })?;
    let path = token_path(&state);
    if remember {
        tokio::fs::write(&path, &account.cookie_header)
            .await
            .map_err(|_| "Loavy could not save the token.".to_string())?;
    } else {
        let _ = tokio::fs::remove_file(&path).await;
    }
    remember_account(&account);
    Ok(())
}

/// Whether a remembered token is saved.
#[tauri::command]
pub fn ytmusic_token_saved(state: State<'_, AppState>) -> bool {
    token_path(&state).is_file()
}

async fn account(
    app: &tauri::AppHandle,
    state: &AppState,
    browser: &str,
    refresh: bool,
) -> Result<Account, String> {
    let browser = browser.trim().to_ascii_lowercase();
    if browser == TOKEN_SOURCE {
        let known = account_slot()
            .lock()
            .ok()
            .and_then(|slot| slot.clone())
            .filter(|account| account.browser == TOKEN_SOURCE);
        if let Some(known) = known {
            return Ok(known);
        }
        let saved = tokio::fs::read_to_string(token_path(state)).await.ok();
        let account = saved
            .as_deref()
            .and_then(account_from_token)
            .ok_or_else(|| TOKEN_MISSING.to_string())?;
        remember_account(&account);
        return Ok(account);
    }
    if browser == WEB_SOURCE {
        if !refresh {
            let known = account_slot()
                .lock()
                .ok()
                .and_then(|slot| slot.clone())
                .filter(|account| account.browser == WEB_SOURCE);
            if let Some(known) = known {
                return Ok(known);
            }
        }
        // Google renews its sign-in cookies now and then; a refresh loads YouTube
        // Music in a hidden window so the stored Google session hands out new ones.
        let cookies = if refresh {
            match crate::ytweb::refreshed_cookies(app).await {
                Ok(cookies) => cookies,
                Err(_) => crate::ytweb::youtube_cookies(app).await?,
            }
        } else {
            crate::ytweb::youtube_cookies(app).await?
        };
        let account =
            account_from_pairs(WEB_SOURCE, cookies).ok_or_else(|| WEB_SIGNED_OUT.to_string())?;
        remember_account(&account);
        return Ok(account);
    }
    if !BROWSERS.contains(&browser.as_str()) {
        return Err("Choose the browser where you're signed in to YouTube Music.".into());
    }
    if !refresh {
        let known = account_slot()
            .lock()
            .ok()
            .and_then(|slot| slot.clone())
            .filter(|account| account.browser == browser);
        if let Some(known) = known {
            return Ok(known);
        }
    }
    let contents = crate::downloader::export_youtube_cookies(&state.app_data_dir, &browser).await?;
    let account = account_from_cookie_file(&browser, &contents).ok_or_else(|| {
        "You're not signed in to YouTube Music in this browser. Sign in at music.youtube.com, then connect again.".to_string()
    })?;
    if let Ok(mut slot) = account_slot().lock() {
        *slot = Some(account.clone());
    }
    Ok(account)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct YtMusicPlaylist {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub thumbnail: Option<String>,
    pub count: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtMusicPlaylistDetail {
    pub id: String,
    pub title: String,
    pub tracks: Vec<YtMusicTrack>,
}

pub(crate) fn valid_playlist_id(id: &str) -> bool {
    (2..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// Reads "… • 25 songs" style counts.
fn count_from(subtitle: &str) -> Option<u32> {
    subtitle.split('•').rev().find_map(|part| {
        let digits = part
            .trim()
            .chars()
            .take_while(|character| {
                character.is_ascii_digit() || *character == '.' || *character == ','
            })
            .filter(char::is_ascii_digit)
            .collect::<String>();
        let rest = part.trim().trim_start_matches(|character: char| {
            character.is_ascii_digit() || character == '.' || character == ','
        });
        (!digits.is_empty() && !rest.trim().is_empty())
            .then(|| digits.parse().ok())
            .flatten()
    })
}

fn parse_library_item(item: &Value) -> Option<YtMusicPlaylist> {
    let browse_id = item
        .pointer("/navigationEndpoint/browseEndpoint/browseId")
        .and_then(Value::as_str)?;
    let id = browse_id.strip_prefix("VL")?;
    if !valid_playlist_id(id) {
        return None;
    }
    let title = joined_text(item.get("title"));
    if title.is_empty() {
        return None;
    }
    let subtitle = joined_text(item.get("subtitle"));
    Some(YtMusicPlaylist {
        id: id.to_string(),
        title,
        count: count_from(&subtitle),
        subtitle: (!subtitle.is_empty()).then_some(subtitle),
        thumbnail: thumbnail_from(
            item.pointer("/thumbnailRenderer/musicThumbnailRenderer/thumbnail/thumbnails"),
        ),
    })
}

enum Continuation {
    /// Older pages: the token goes in the address.
    Address(String),
    /// Newer pages: the token goes in the request body.
    Body(String),
}

fn continuation(value: &Value) -> Option<Continuation> {
    let mut found = Vec::new();
    collect(value, "nextContinuationData", &mut found);
    if let Some(token) = found
        .iter()
        .find_map(|data| data.get("continuation").and_then(Value::as_str))
    {
        return Some(Continuation::Address(token.to_string()));
    }
    found.clear();
    collect(value, "continuationCommand", &mut found);
    found
        .iter()
        .find_map(|command| command.get("token").and_then(Value::as_str))
        .map(|token| Continuation::Body(token.to_string()))
}

/// The page after `token`.
async fn browse_next(
    token: &Continuation,
    language: &str,
    account: Option<&Account>,
) -> Result<Value, String> {
    match token {
        Continuation::Address(token) => {
            request(
                "browse",
                json!({}),
                language,
                account,
                &[
                    ("ctoken", token.as_str()),
                    ("continuation", token.as_str()),
                    ("type", "next"),
                ],
            )
            .await
        }
        Continuation::Body(token) => {
            request(
                "browse",
                json!({ "continuation": token }),
                language,
                account,
                &[],
            )
            .await
        }
    }
}

/// Loads a browse page and every page after it.
async fn browse_all(
    browse_id: &str,
    language: &str,
    account: Option<&Account>,
    mut read_page: impl FnMut(&Value) -> usize,
) -> Result<Value, String> {
    let first = request(
        "browse",
        json!({ "browseId": browse_id }),
        language,
        account,
        &[],
    )
    .await?;
    let mut added = read_page(&first);
    let mut next = continuation(&first);
    let mut pages = 1;
    while let Some(token) = next.take() {
        if added == 0 || pages >= MAX_PLAYLIST_PAGES {
            break;
        }
        let Ok(page) = browse_next(&token, language, account).await else {
            break;
        };
        added = read_page(&page);
        next = continuation(&page);
        pages += 1;
    }
    Ok(first)
}

// ---------- Home and artist pages ----------
//
// YouTube Music's own pages (the home feed, artists), read into shelves of
// cards that Loavy draws itself.

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtMusicCard {
    /// "song", "playlist", "album" or "artist".
    pub kind: &'static str,
    /// The song's video ID, the playlist ID (albums too) or the artist's channel.
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub thumbnail: Option<String>,
    pub song: Option<YtMusicTrack>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtMusicShelf {
    pub title: String,
    pub cards: Vec<YtMusicCard>,
    /// Songs shown as a list rather than as covers ("Quick picks", "Top songs").
    pub list: bool,
    /// The whole shelf as a playlist, for "See all".
    pub more_playlist: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtMusicPage {
    pub title: Option<String>,
    pub subtitle: Option<String>,
    pub thumbnail: Option<String>,
    pub shelves: Vec<YtMusicShelf>,
}

const SHELF_KEYS: &[&str] = &[
    "musicCarouselShelfRenderer",
    "musicImmersiveCarouselShelfRenderer",
    "musicShelfRenderer",
];
const MAX_HOME_PAGES: usize = 4;

/// The shelves of a page, in the order YouTube Music shows them.
fn shelves_in_order<'a>(value: &'a Value, out: &mut Vec<(&'static str, &'a Value)>) {
    match value {
        Value::Object(map) => {
            for &key in SHELF_KEYS {
                if let Some(shelf) = map.get(key) {
                    out.push((key, shelf));
                    return;
                }
            }
            for child in map.values() {
                shelves_in_order(child, out);
            }
        }
        Value::Array(items) => {
            for child in items {
                shelves_in_order(child, out);
            }
        }
        _ => {}
    }
}

fn playlist_from_browse_id(browse_id: &str) -> Option<String> {
    let id = browse_id.strip_prefix("VL")?;
    valid_playlist_id(id).then(|| id.to_string())
}

fn valid_channel_id(id: &str) -> bool {
    id.starts_with("UC")
        && (4..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// A cover card: a song, playlist, album or artist.
fn parse_card(item: &Value) -> Option<YtMusicCard> {
    let title = joined_text(item.get("title"));
    if title.is_empty() {
        return None;
    }
    let subtitle_value = item.get("subtitle");
    let subtitle = joined_text(subtitle_value);
    let subtitle = (!subtitle.is_empty()).then_some(subtitle);
    let thumbnail = thumbnail_from(
        item.pointer("/thumbnailRenderer/musicThumbnailRenderer/thumbnail/thumbnails"),
    );
    let endpoint = item.get("navigationEndpoint")?;
    if let Some(video_id) = endpoint
        .pointer("/watchEndpoint/videoId")
        .and_then(Value::as_str)
        .filter(|id| valid_video_id(id))
    {
        let lines = subtitle_value.into_iter().collect::<Vec<_>>();
        let (artists, album, duration_ms) = read_byline(&lines);
        let song = YtMusicTrack {
            video_id: video_id.to_string(),
            title: title.clone(),
            artists,
            album,
            duration_ms,
            thumbnail: thumbnail
                .clone()
                .or_else(|| Some(format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"))),
        };
        return Some(YtMusicCard {
            kind: "song",
            id: video_id.to_string(),
            title,
            subtitle,
            thumbnail: song.thumbnail.clone(),
            song: Some(song),
        });
    }
    let browse_id = endpoint
        .pointer("/browseEndpoint/browseId")
        .and_then(Value::as_str)?;
    let (kind, id) = if let Some(id) = playlist_from_browse_id(browse_id) {
        ("playlist", id)
    } else if browse_id.starts_with("MPREb_") {
        // Albums open as their playlist (the play button carries its ID).
        let id = find_str(item.get("thumbnailOverlay")?, "playlistId")?;
        if !valid_playlist_id(id) {
            return None;
        }
        ("album", id.to_string())
    } else if valid_channel_id(browse_id) {
        ("artist", browse_id.to_string())
    } else {
        return None;
    };
    Some(YtMusicCard {
        kind,
        id,
        title,
        subtitle,
        thumbnail,
        song: None,
    })
}

fn song_card(song: YtMusicTrack) -> YtMusicCard {
    let subtitle = [
        song.artists.join(", "),
        song.album.clone().unwrap_or_default(),
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect::<Vec<_>>()
    .join(" • ");
    YtMusicCard {
        kind: "song",
        id: song.video_id.clone(),
        title: song.title.clone(),
        subtitle: (!subtitle.is_empty()).then_some(subtitle),
        thumbnail: song.thumbnail.clone(),
        song: Some(song),
    }
}

fn parse_shelf(key: &str, shelf: &Value) -> Option<YtMusicShelf> {
    let title = match key {
        "musicShelfRenderer" => joined_text(shelf.get("title")),
        _ => {
            let mut headers = Vec::new();
            collect(shelf.get("header")?, "title", &mut headers);
            headers
                .into_iter()
                .map(|title| joined_text(Some(title)))
                .find(|title| !title.is_empty())
                .unwrap_or_default()
        }
    };
    let mut cards = Vec::new();
    let mut rows = 0;
    for item in shelf.get("contents").and_then(Value::as_array)? {
        if let Some(row) = item.get("musicResponsiveListItemRenderer") {
            if let Some(song) = parse_list_item(row) {
                rows += 1;
                cards.push(song_card(song));
            }
        } else if let Some(card) = item.get("musicTwoRowItemRenderer").and_then(parse_card) {
            cards.push(card);
        }
    }
    if cards.is_empty() {
        return None;
    }
    let more = [
        shelf.pointer("/bottomEndpoint/browseEndpoint/browseId"),
        shelf.pointer("/header/musicCarouselShelfBasicHeaderRenderer/moreContentButton/buttonRenderer/navigationEndpoint/browseEndpoint/browseId"),
    ]
    .into_iter()
    .flatten()
    .filter_map(Value::as_str)
    .find_map(playlist_from_browse_id);
    Some(YtMusicShelf {
        title,
        list: rows * 2 > cards.len(),
        cards,
        more_playlist: more,
    })
}

fn read_shelves(page: &Value, into: &mut Vec<YtMusicShelf>) -> usize {
    let mut found = Vec::new();
    shelves_in_order(page, &mut found);
    let before = into.len();
    into.extend(
        found
            .into_iter()
            .filter_map(|(key, shelf)| parse_shelf(key, shelf)),
    );
    into.len() - before
}

/// YouTube Music's home: personal when signed in ("Quick picks", mixes,
/// listen again), the general one otherwise.
#[tauri::command]
pub async fn ytmusic_home(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    browser: Option<String>,
    language: Option<String>,
) -> Result<YtMusicPage, String> {
    ensure_online(&state)?;
    let language = language.unwrap_or_default();
    let account = optional_account(&app, &state, browser.as_deref()).await;
    let body = json!({ "browseId": "FEmusic_home" });
    let (first, account) =
        match request("browse", body.clone(), &language, account.as_ref(), &[]).await {
            Ok(page) => (page, account),
            // An old sign-in still gets the general home.
            Err(_) if account.is_some() => (post("browse", body, &language).await?, None),
            Err(error) => return Err(error),
        };
    let mut shelves = Vec::new();
    read_shelves(&first, &mut shelves);
    let mut next = continuation(&first);
    let mut pages = 1;
    while let Some(token) = next.take() {
        if pages >= MAX_HOME_PAGES {
            break;
        }
        let Ok(page) = browse_next(&token, &language, account.as_ref()).await else {
            break;
        };
        if read_shelves(&page, &mut shelves) == 0 {
            break;
        }
        next = continuation(&page);
        pages += 1;
    }
    if shelves.is_empty() {
        return Err("YouTube Music's home is empty right now. Try again in a moment.".into());
    }
    Ok(YtMusicPage {
        title: None,
        subtitle: None,
        thumbnail: None,
        shelves,
    })
}

/// An artist's page: top songs, albums, singles and similar artists.
#[tauri::command]
pub async fn ytmusic_artist(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    browse_id: String,
    browser: Option<String>,
    language: Option<String>,
) -> Result<YtMusicPage, String> {
    let browse_id = browse_id.trim().to_string();
    if !valid_channel_id(&browse_id) {
        return Err("This YouTube Music artist is not valid.".into());
    }
    ensure_online(&state)?;
    let language = language.unwrap_or_default();
    let account = optional_account(&app, &state, browser.as_deref()).await;
    let body = json!({ "browseId": browse_id });
    let page = match request("browse", body.clone(), &language, account.as_ref(), &[]).await {
        Ok(page) => page,
        Err(_) if account.is_some() => post("browse", body, &language).await?,
        Err(error) => return Err(error),
    };
    let header = ["musicImmersiveHeaderRenderer", "musicVisualHeaderRenderer"]
        .into_iter()
        .find_map(|key| {
            let mut found = Vec::new();
            collect(&page, key, &mut found);
            found.into_iter().next()
        });
    let title = header
        .map(|header| joined_text(header.get("title")))
        .filter(|title| !title.is_empty());
    let subtitle = header
        .map(|header| joined_text(header.get("monthlyListenerCount")))
        .filter(|text| !text.is_empty());
    let thumbnail = header.and_then(|header| {
        let mut lists = Vec::new();
        collect(header.get("thumbnail")?, "thumbnails", &mut lists);
        lists
            .into_iter()
            .find_map(|list| thumbnail_from(Some(list)))
    });
    let mut shelves = Vec::new();
    read_shelves(&page, &mut shelves);
    if shelves.is_empty() && title.is_none() {
        return Err("YouTube Music did not send this artist's page. Try again in a moment.".into());
    }
    Ok(YtMusicPage {
        title,
        subtitle,
        thumbnail,
        shelves,
    })
}

#[tauri::command]
pub async fn ytmusic_library(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    browser: String,
    language: Option<String>,
    refresh: Option<bool>,
) -> Result<Vec<YtMusicPlaylist>, String> {
    ensure_online(&state)?;
    let language = language.unwrap_or_default();
    let mut account = account(&app, &state, &browser, refresh.unwrap_or(false)).await?;
    let source = browser.trim().to_ascii_lowercase();
    let refused = || match source.as_str() {
        TOKEN_SOURCE => TOKEN_REFUSED.to_string(),
        WEB_SOURCE => WEB_SIGNED_OUT.to_string(),
        _ => SIGNED_OUT.to_string(),
    };
    let mut attempt = 0;
    loop {
        let mut playlists = Vec::new();
        let result = browse_all(
            "FEmusic_liked_playlists",
            &language,
            Some(&account),
            |page| {
                let mut items = Vec::new();
                collect(page, "musicTwoRowItemRenderer", &mut items);
                let before = playlists.len();
                for playlist in items.into_iter().filter_map(parse_library_item) {
                    if !playlists
                        .iter()
                        .any(|known: &YtMusicPlaylist| known.id == playlist.id)
                    {
                        playlists.push(playlist);
                    }
                }
                playlists.len() - before
            },
        )
        .await;
        match result {
            Ok(_) if !playlists.is_empty() => return Ok(playlists),
            Ok(_) | Err(_) if attempt == 0 => {
                // The saved session may be old: read the browser again once.
                attempt += 1;
                account = self::account(&app, &state, &browser, true).await?;
            }
            Ok(_) => return Err(refused()),
            Err(error) if error == SIGNED_OUT => return Err(refused()),
            Err(error) => return Err(error),
        }
    }
}

/// Forgets the sign-in, including a remembered token.
#[tauri::command]
pub fn ytmusic_disconnect(state: State<'_, AppState>) {
    if let Ok(mut slot) = account_slot().lock() {
        *slot = None;
    }
    let _ = std::fs::remove_file(token_path(&state));
}

fn playlist_title(page: &Value) -> Option<String> {
    for header in [
        "musicResponsiveHeaderRenderer",
        "musicEditablePlaylistDetailHeaderRenderer",
        "musicDetailHeaderRenderer",
        "musicImmersiveHeaderRenderer",
    ] {
        let mut found = Vec::new();
        collect(page, header, &mut found);
        if let Some(title) = found
            .into_iter()
            .map(|header| joined_text(header.get("title")))
            .find(|title| !title.is_empty())
        {
            return Some(title);
        }
    }
    None
}

fn playable_list_item(item: &Value) -> Option<YtMusicTrack> {
    if item
        .get("musicItemRendererDisplayPolicy")
        .and_then(Value::as_str)
        == Some("MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT")
    {
        return None;
    }
    parse_list_item(item)
}

#[tauri::command]
pub async fn ytmusic_playlist(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    playlist_id: String,
    browser: Option<String>,
    language: Option<String>,
) -> Result<YtMusicPlaylistDetail, String> {
    let playlist_id = playlist_id.trim().to_string();
    if !valid_playlist_id(&playlist_id) {
        return Err("This YouTube Music playlist link is not valid.".into());
    }
    ensure_online(&state)?;
    let language = language.unwrap_or_default();
    let signed_in = match browser
        .as_deref()
        .filter(|browser| !browser.trim().is_empty())
    {
        Some(browser) => account(&app, &state, browser, false).await.ok(),
        None => None,
    };
    let mut tracks: Vec<YtMusicTrack> = Vec::new();
    let mut seen = HashSet::new();
    let result = browse_all(
        &format!("VL{playlist_id}"),
        &language,
        signed_in.as_ref(),
        |page| {
            let mut items = Vec::new();
            collect(page, "musicResponsiveListItemRenderer", &mut items);
            let before = tracks.len();
            for track in items.into_iter().filter_map(playable_list_item) {
                if seen.insert(track.video_id.clone()) {
                    tracks.push(track);
                }
            }
            tracks.len() - before
        },
    )
    .await;
    let title = result.as_ref().ok().and_then(playlist_title);
    if !tracks.is_empty() {
        return Ok(YtMusicPlaylistDetail {
            id: playlist_id,
            title: title.unwrap_or_else(|| "YouTube Music".into()),
            tracks,
        });
    }
    // Public playlists can still be read with yt-dlp if the page changed.
    let url = format!("https://music.youtube.com/playlist?list={playlist_id}");
    match fallback_tracks(&state, &url, None, 3000).await {
        Ok(tracks) if !tracks.is_empty() => Ok(YtMusicPlaylistDetail {
            id: playlist_id,
            title: title.unwrap_or_else(|| "YouTube Music".into()),
            tracks,
        }),
        Ok(_) => Err("This playlist is empty, private, or unavailable.".into()),
        Err(error) => Err(result.err().unwrap_or(error)),
    }
}

fn song_lock(video_id: &str) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    let mut locks = LOCKS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if locks.len() > 200 {
        locks.retain(|_, lock| Arc::strong_count(lock) > 1);
    }
    locks
        .entry(video_id.to_string())
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
        .clone()
}

fn is_unfinished(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|extension| extension.to_str()),
        Some("part" | "ytdl" | "temp" | "tmp")
    ) || path.to_string_lossy().contains(".part")
}

fn cached_file(cache_dir: &Path, video_id: &str) -> Option<PathBuf> {
    std::fs::read_dir(cache_dir)
        .ok()?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .find(|path| {
            path.is_file()
                && !is_unfinished(path)
                && path.file_stem().and_then(|stem| stem.to_str()) == Some(video_id)
                && std::fs::metadata(path)
                    .map(|meta| meta.len() > 0)
                    .unwrap_or(false)
        })
}

fn touch(path: &Path) {
    if let Ok(file) = std::fs::File::options().write(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}

/// Keeps the cache small: the most recently played songs stay.
fn prune_cache(cache_dir: &Path, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return;
    };
    let now = SystemTime::now();
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let modified = meta.modified().unwrap_or(now);
        if is_unfinished(&path) {
            let stale = now
                .duration_since(modified)
                .map(|age| age > Duration::from_secs(60 * 60))
                .unwrap_or(false);
            if stale {
                let _ = std::fs::remove_file(&path);
            }
            continue;
        }
        files.push((path, meta.len(), modified));
    }
    files.sort_by(|a, b| b.2.cmp(&a.2));
    let mut total = 0u64;
    for (index, (path, size, _)) in files.into_iter().enumerate() {
        total = total.saturating_add(size);
        if path.as_path() != keep && (index >= CACHE_MAX_FILES || total > CACHE_MAX_BYTES) {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// The YouTube client used for the quick path: it answers with plain audio
/// addresses (no page script to run), so a song can be fetched in one or two
/// requests instead of starting yt-dlp.
const PLAYER_URL: &str = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
const VR_CLIENT_NAME_ID: &str = "28";
const VR_CLIENT_VERSION: &str = "1.62.27";
const VR_USER_AGENT: &str = "com.google.android.apps.youtube.vr.oculus/1.62.27 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip";
const DIRECT_CHUNK: u64 = 10 * 1024 * 1024;
const DIRECT_MAX_BYTES: u64 = 120 * 1024 * 1024;

fn media_client() -> Result<reqwest::Client, String> {
    static CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .user_agent(VR_USER_AGENT)
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(60))
                .build()
                .ok()
        })
        .clone()
        .ok_or_else(|| "Loavy could not prepare a connection to YouTube.".to_string())
}

#[derive(Clone)]
struct DirectAudio {
    url: String,
    extension: &'static str,
    length: Option<u64>,
}

/// Picks the best audio-only format that has a plain address.
fn pick_audio_format(player: &Value) -> Option<DirectAudio> {
    let formats = player
        .pointer("/streamingData/adaptiveFormats")?
        .as_array()?;
    let mut best: Option<(u8, u64, DirectAudio)> = None;
    for format in formats {
        let mime = format.get("mimeType").and_then(Value::as_str).unwrap_or("");
        let Some(url) = format.get("url").and_then(Value::as_str) else {
            continue;
        };
        let (rank, extension) = if mime.starts_with("audio/webm") && mime.contains("opus") {
            (2, "webm")
        } else if mime.starts_with("audio/mp4") {
            (1, "m4a")
        } else {
            continue;
        };
        let bitrate = format.get("bitrate").and_then(Value::as_u64).unwrap_or(0);
        let length = format
            .get("contentLength")
            .and_then(Value::as_str)
            .and_then(|text| text.parse::<u64>().ok());
        let better = best
            .as_ref()
            .map(|(best_rank, best_bitrate, _)| (rank, bitrate) > (*best_rank, *best_bitrate))
            .unwrap_or(true);
        if better {
            best = Some((
                rank,
                bitrate,
                DirectAudio {
                    url: url.to_string(),
                    extension,
                    length,
                },
            ));
        }
    }
    best.map(|(_, _, audio)| audio)
}

async fn direct_audio_source(video_id: &str) -> Result<DirectAudio, String> {
    let body = json!({
        "context": {
            "client": {
                "clientName": "ANDROID_VR",
                "clientVersion": VR_CLIENT_VERSION,
                "deviceMake": "Oculus",
                "deviceModel": "Quest 3",
                "androidSdkVersion": 32,
                "osName": "Android",
                "osVersion": "12L",
                "userAgent": VR_USER_AGENT,
                "hl": "en",
                "gl": "US"
            }
        },
        "videoId": video_id,
        "contentCheckOk": true,
        "racyCheckOk": true
    });
    let response = media_client()?
        .post(PLAYER_URL)
        .timeout(Duration::from_secs(12))
        .header("X-YouTube-Client-Name", VR_CLIENT_NAME_ID)
        .header("X-YouTube-Client-Version", VR_CLIENT_VERSION)
        .header("Origin", "https://www.youtube.com")
        .json(&body)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("player HTTP {}", response.status().as_u16()));
    }
    let bytes = response.bytes().await.map_err(|error| error.to_string())?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("player answer too large".into());
    }
    let player: Value = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    let status = player
        .pointer("/playabilityStatus/status")
        .and_then(Value::as_str)
        .unwrap_or("");
    if status != "OK" {
        return Err(format!("not playable: {status}"));
    }
    pick_audio_format(&player).ok_or_else(|| "no audio format".to_string())
}

/// Downloads a song's audio straight from YouTube into the cache, in ranges
/// (YouTube slows down single long requests).
async fn fetch_direct(video_id: &str, cache_dir: &Path) -> Result<PathBuf, String> {
    let source = match prepared_source(video_id) {
        Some(source) => source,
        None => direct_audio_source(video_id).await?,
    };
    download_direct(&source, video_id, cache_dir).await
}

async fn download_direct(
    source: &DirectAudio,
    video_id: &str,
    cache_dir: &Path,
) -> Result<PathBuf, String> {
    use tokio::io::AsyncWriteExt;

    if source
        .length
        .is_some_and(|length| length > DIRECT_MAX_BYTES)
    {
        return Err("audio too large".into());
    }
    let target = cache_dir.join(format!("{video_id}.{}", source.extension));
    let partial = cache_dir.join(format!("{video_id}.{}.part", source.extension));
    let client = media_client()?;
    let mut file = tokio::fs::File::create(&partial)
        .await
        .map_err(|error| error.to_string())?;
    let result = async {
        let mut written = 0u64;
        loop {
            let end = written + DIRECT_CHUNK - 1;
            let url = format!("{}&range={written}-{end}", source.url);
            let mut response = client
                .get(&url)
                .send()
                .await
                .map_err(|error| error.to_string())?;
            if !response.status().is_success() {
                return Err(format!("audio HTTP {}", response.status().as_u16()));
            }
            let before = written;
            while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
                written += chunk.len() as u64;
                if written > DIRECT_MAX_BYTES {
                    return Err("audio too large".to_string());
                }
                file.write_all(&chunk)
                    .await
                    .map_err(|error| error.to_string())?;
            }
            let received = written - before;
            let finished = match source.length {
                Some(length) => written >= length,
                None => received < DIRECT_CHUNK,
            };
            if finished {
                break;
            }
            if received == 0 {
                return Err("audio stopped early".into());
            }
        }
        if written < 16 * 1024 {
            return Err("audio too small".into());
        }
        file.flush().await.map_err(|error| error.to_string())?;
        Ok::<(), String>(())
    }
    .await;
    drop(file);
    if let Err(error) = result {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err(error);
    }
    tokio::fs::rename(&partial, &target)
        .await
        .map_err(|error| error.to_string())?;
    Ok(target)
}

/// The cached audio of a YouTube Music song, if it was played here.
pub(crate) fn cached_stream_file(app_data_dir: &Path, video_id: &str) -> Option<PathBuf> {
    if !valid_video_id(video_id) {
        return None;
    }
    cached_file(&app_data_dir.join(CACHE_FOLDER), video_id)
}

/// The song's audio in Loavy's cache: downloaded directly, or through
/// yt-dlp when YouTube does not hand it out directly.
async fn ensure_cached(
    state: &AppState,
    video_id: &str,
    cookies_from_browser: Option<&str>,
) -> Result<PathBuf, String> {
    let cache_dir = state.app_data_dir.join(CACHE_FOLDER);
    if let Some(path) = cached_file(&cache_dir, video_id) {
        touch(&path);
        return Ok(path);
    }
    ensure_online(state)?;
    let lock = song_lock(video_id);
    let _guard = lock.lock().await;
    if let Some(path) = cached_file(&cache_dir, video_id) {
        touch(&path);
        return Ok(path);
    }
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|_| "Loavy could not create its YouTube Music cache folder.".to_string())?;
    // The quick path first; yt-dlp (slower, but handles every special case)
    // when YouTube does not hand out the audio directly.
    let path = match fetch_direct(video_id, &cache_dir).await {
        Ok(path) => path,
        Err(_) => {
            forget_source(video_id);
            crate::downloader::stream_audio(
                &state.app_data_dir,
                video_id,
                &cache_dir,
                cookies_from_browser,
            )
            .await?
        }
    };
    prune_cache(&cache_dir, &path);
    Ok(path)
}

#[tauri::command]
pub async fn ytmusic_stream(
    state: State<'_, AppState>,
    video_id: String,
    cookies_from_browser: Option<String>,
) -> Result<StreamedAudio, String> {
    if !valid_video_id(&video_id) {
        return Err("This YouTube Music song is not valid.".into());
    }
    let path = ensure_cached(&state, &video_id, cookies_from_browser.as_deref()).await?;
    let bytes = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
    Ok(StreamedAudio {
        path: path.to_string_lossy().into_owned(),
        bytes,
    })
}

// ---------- Instant start ----------
//
// A clicked song plays from the first piece of audio instead of waiting for
// the whole file: the player asks Loavy's `ytstream` address for byte
// ranges, Loavy fetches just those from YouTube, and the full song lands in
// the cache in the background (for replays, Jams and the next request).

/// YouTube's audio addresses last about six hours; Loavy reuses them for less.
const SOURCE_LIFETIME: Duration = Duration::from_secs(3 * 60 * 60);
const FIRST_SLICE: u64 = 384 * 1024;
const SLICE: u64 = 1024 * 1024;
const FILE_SLICE: u64 = 4 * 1024 * 1024;

type PreparedSources = Mutex<HashMap<String, (std::time::Instant, DirectAudio)>>;

fn source_slot() -> &'static PreparedSources {
    static SOURCES: OnceLock<PreparedSources> = OnceLock::new();
    SOURCES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn prepared_source(video_id: &str) -> Option<DirectAudio> {
    let mut sources = source_slot().lock().ok()?;
    sources.retain(|_, (at, _)| at.elapsed() < SOURCE_LIFETIME);
    sources.get(video_id).map(|(_, source)| source.clone())
}

fn remember_source(video_id: &str, source: &DirectAudio) {
    if let Ok(mut sources) = source_slot().lock() {
        if sources.len() > 200 {
            sources.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(20 * 60));
        }
        sources.insert(
            video_id.to_string(),
            (std::time::Instant::now(), source.clone()),
        );
    }
}

fn forget_source(video_id: &str) {
    if let Ok(mut sources) = source_slot().lock() {
        sources.remove(video_id);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedStream {
    /// The cached file, when the song is already on this computer or could
    /// only be fetched whole.
    pub path: Option<String>,
    /// True when the song can play right away from the `ytstream` address.
    pub stream: bool,
}

/// Gets a song ready to play as soon as possible.
#[tauri::command]
pub async fn ytmusic_prepare(
    state: State<'_, AppState>,
    video_id: String,
    cookies_from_browser: Option<String>,
) -> Result<PreparedStream, String> {
    if !valid_video_id(&video_id) {
        return Err("This YouTube Music song is not valid.".into());
    }
    let cache_dir = state.app_data_dir.join(CACHE_FOLDER);
    if let Some(path) = cached_file(&cache_dir, &video_id) {
        touch(&path);
        return Ok(PreparedStream {
            path: Some(path.to_string_lossy().into_owned()),
            stream: false,
        });
    }
    ensure_online(&state)?;
    let source = match prepared_source(&video_id) {
        Some(source) => Some(source),
        None => direct_audio_source(&video_id).await.ok().filter(|source| {
            source
                .length
                .is_some_and(|length| length > 0 && length <= DIRECT_MAX_BYTES)
        }),
    };
    let Some(source) = source else {
        // No direct address: fetch the whole song (yt-dlp handles the rest).
        let path = ensure_cached(&state, &video_id, cookies_from_browser.as_deref()).await?;
        return Ok(PreparedStream {
            path: Some(path.to_string_lossy().into_owned()),
            stream: false,
        });
    };
    remember_source(&video_id, &source);
    // The full song goes to the cache in the background.
    let background_id = video_id.clone();
    tauri::async_runtime::spawn(async move {
        let lock = song_lock(&background_id);
        let _guard = lock.lock().await;
        if cached_file(&cache_dir, &background_id).is_some() {
            return;
        }
        if tokio::fs::create_dir_all(&cache_dir).await.is_err() {
            return;
        }
        if let Ok(path) = download_direct(&source, &background_id, &cache_dir).await {
            prune_cache(&cache_dir, &path);
        }
    });
    Ok(PreparedStream {
        path: None,
        stream: true,
    })
}

fn requested_range(request: &tauri::http::Request<Vec<u8>>) -> (u64, Option<u64>) {
    let Some(value) = request
        .headers()
        .get("range")
        .and_then(|value| value.to_str().ok())
    else {
        return (0, None);
    };
    let Some(spec) = value.trim().strip_prefix("bytes=") else {
        return (0, None);
    };
    let first = spec.split(',').next().unwrap_or("");
    let (start, end) = first.split_once('-').unwrap_or((first, ""));
    let start = start.trim().parse::<u64>().unwrap_or(0);
    let end = end.trim().parse::<u64>().ok().filter(|end| *end >= start);
    (start, end)
}

fn audio_mime(extension: &str) -> &'static str {
    match extension.to_ascii_lowercase().as_str() {
        "webm" | "weba" => "audio/webm",
        "m4a" | "mp4" | "aac" => "audio/mp4",
        "opus" | "ogg" => "audio/ogg",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

fn stream_response(
    status: u16,
    mime: &str,
    body: Vec<u8>,
    range: Option<(u64, u64, u64)>,
) -> tauri::http::Response<Vec<u8>> {
    let mut builder = tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", mime)
        .header("Accept-Ranges", "bytes")
        .header("Access-Control-Allow-Origin", "*")
        .header("Cache-Control", "no-store")
        .header("Content-Length", body.len().to_string());
    if let Some((start, end, total)) = range {
        builder = builder.header("Content-Range", format!("bytes {start}-{end}/{total}"));
    }
    builder.body(body).unwrap_or_else(|_| {
        tauri::http::Response::builder()
            .status(500)
            .body(Vec::new())
            .unwrap_or_default()
    })
}

fn not_satisfiable(total: u64) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(416)
        .header("Content-Range", format!("bytes */{total}"))
        .header("Access-Control-Allow-Origin", "*")
        .body(Vec::new())
        .unwrap_or_default()
}

fn serve_file(path: &Path, start: u64, end: Option<u64>) -> tauri::http::Response<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};

    let mime = audio_mime(
        path.extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or(""),
    );
    let Ok(mut file) = std::fs::File::open(path) else {
        return stream_response(404, "text/plain", Vec::new(), None);
    };
    let total = file.metadata().map(|meta| meta.len()).unwrap_or(0);
    if total == 0 || start >= total {
        return not_satisfiable(total);
    }
    let end = end
        .unwrap_or(start + FILE_SLICE - 1)
        .min(start + FILE_SLICE * 4 - 1)
        .min(total - 1);
    let mut body = vec![0u8; (end - start + 1) as usize];
    if file.seek(SeekFrom::Start(start)).is_err() || file.read_exact(&mut body).is_err() {
        return stream_response(500, "text/plain", Vec::new(), None);
    }
    stream_response(206, mime, body, Some((start, end, total)))
}

async fn fetch_slice(
    source: &DirectAudio,
    start: u64,
    end: Option<u64>,
) -> Result<tauri::http::Response<Vec<u8>>, String> {
    let total = source.length.ok_or("unknown length")?;
    if start >= total {
        return Ok(not_satisfiable(total));
    }
    let slice = if start == 0 { FIRST_SLICE } else { SLICE };
    let end = end
        .unwrap_or(start + slice - 1)
        .min(start + SLICE * 4 - 1)
        .min(total - 1);
    let url = format!("{}&range={start}-{end}", source.url);
    let response = media_client()?
        .get(&url)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("audio HTTP {}", response.status().as_u16()));
    }
    let body = response
        .bytes()
        .await
        .map_err(|error| error.to_string())?
        .to_vec();
    if body.is_empty() || body.len() as u64 > end - start + 1 {
        return Err("unexpected audio size".into());
    }
    let end = start + body.len() as u64 - 1;
    Ok(stream_response(
        206,
        audio_mime(source.extension),
        body,
        Some((start, end, total)),
    ))
}

/// Answers the player's requests to `ytstream://localhost/<song ID>`.
pub fn serve_stream(
    app: tauri::AppHandle,
    request: tauri::http::Request<Vec<u8>>,
) -> impl std::future::Future<Output = tauri::http::Response<Vec<u8>>> + Send {
    async move {
        use tauri::Manager;

        let video_id = request
            .uri()
            .path()
            .trim_start_matches('/')
            .split('/')
            .next()
            .unwrap_or("")
            .to_string();
        if !valid_video_id(&video_id) {
            return stream_response(404, "text/plain", Vec::new(), None);
        }
        let (start, end) = requested_range(&request);
        let state = app.state::<AppState>();
        let cache_dir = state.app_data_dir.join(CACHE_FOLDER);
        if let Some(path) = cached_file(&cache_dir, &video_id) {
            return serve_file(&path, start, end);
        }
        if let Some(source) = prepared_source(&video_id) {
            match fetch_slice(&source, start, end).await {
                Ok(response) => return response,
                Err(_) => forget_source(&video_id),
            }
        }
        // The direct address stopped working: wait for the whole song.
        match ensure_cached(&state, &video_id, None).await {
            Ok(path) => serve_file(&path, start, end),
            Err(error) => stream_response(502, "text/plain", error.into_bytes(), None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_song_rows_from_search_results() {
        let item = json!({
            "playlistItemData": { "videoId": "abcdefghijk" },
            "thumbnail": { "musicThumbnailRenderer": { "thumbnail": { "thumbnails": [
                { "url": "https://lh3.googleusercontent.com/cover=w60-h60-l90-rj" },
                { "url": "https://lh3.googleusercontent.com/cover=w120-h120-l90-rj" }
            ] } } },
            "flexColumns": [
                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Golden Hour" }] } } },
                { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [
                    { "text": "JVKE", "navigationEndpoint": { "browseEndpoint": { "browseEndpointContextSupportedConfigs": { "browseEndpointContextMusicConfig": { "pageType": "MUSIC_PAGE_TYPE_ARTIST" } } } } },
                    { "text": " • " },
                    { "text": "this is what ____ feels like", "navigationEndpoint": { "browseEndpoint": { "browseEndpointContextSupportedConfigs": { "browseEndpointContextMusicConfig": { "pageType": "MUSIC_PAGE_TYPE_ALBUM" } } } } },
                    { "text": " • " },
                    { "text": "3:29" }
                ] } } }
            ]
        });
        let track = parse_list_item(&item).expect("song");
        assert_eq!(track.video_id, "abcdefghijk");
        assert_eq!(track.title, "Golden Hour");
        assert_eq!(track.artists, vec!["JVKE".to_string()]);
        assert_eq!(track.album.as_deref(), Some("this is what ____ feels like"));
        assert_eq!(track.duration_ms, Some(209_000));
        assert_eq!(
            track.thumbnail.as_deref(),
            Some("https://lh3.googleusercontent.com/cover=w544-h544-l90-rj")
        );
    }

    #[test]
    fn reads_unlinked_artists_and_radio_rows() {
        let item = json!({
            "videoId": "abcdefghijk",
            "title": { "runs": [{ "text": "Song" }] },
            "longBylineText": { "runs": [{ "text": "One & Two" }, { "text": " • " }, { "text": "2024" }] },
            "lengthText": { "runs": [{ "text": "1:02:03" }] }
        });
        let track = parse_panel_item(&item).expect("song");
        assert_eq!(track.artists, vec!["One".to_string(), "Two".to_string()]);
        assert_eq!(track.duration_ms, Some(3_723_000));
    }

    #[test]
    fn validates_video_ids() {
        assert!(valid_video_id("dQw4w9WgXcQ"));
        assert!(!valid_video_id("../../etc/xx"));
        assert!(!valid_video_id("short"));
    }
}
