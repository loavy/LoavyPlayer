//! Discord Rich Presence through Discord's local IPC pipe. Loavy only sets its
//! own "Listening" activity: the custom status and the activities of games or
//! other apps stay as they are, side by side.

use std::{
    io::{self, Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Mutex, OnceLock,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const RETRY_EVERY: Duration = Duration::from_secs(15);
const REFRESH_EVERY: Duration = Duration::from_secs(90);
const MAX_FRAME_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PresenceUpdate {
    pub client_id: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub cover_url: Option<String>,
    pub duration_ms: Option<u64>,
    pub position_ms: Option<u64>,
    pub link_url: Option<String>,
    pub link_label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceStatus {
    pub connected: bool,
    pub message: Option<String>,
    /// The song Discord accepted last, while it is shown.
    pub showing: Option<String>,
}

enum Message {
    Set(PresenceUpdate),
    Clear,
    Stop,
}

static CONNECTED: AtomicBool = AtomicBool::new(false);
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);
static SHOWING: Mutex<Option<String>> = Mutex::new(None);

fn set_showing(title: Option<&str>) {
    if let Ok(mut showing) = SHOWING.lock() {
        *showing = title.map(str::to_string);
    }
}

fn set_error(message: Option<&str>) {
    if let Ok(mut error) = LAST_ERROR.lock() {
        *error = message.map(str::to_string);
    }
}

fn sender() -> Option<mpsc::Sender<Message>> {
    static SENDER: OnceLock<Option<Mutex<mpsc::Sender<Message>>>> = OnceLock::new();
    SENDER
        .get_or_init(|| {
            let (sender, receiver) = mpsc::channel();
            std::thread::Builder::new()
                .name("loavy-discord".into())
                .spawn(move || worker(receiver))
                .ok()
                .map(|_| Mutex::new(sender))
        })
        .as_ref()
        .and_then(|sender| sender.lock().ok().map(|sender| sender.clone()))
}

fn send(message: Message) -> Result<(), String> {
    sender()
        .ok_or_else(|| "Discord status is unavailable on this computer.".to_string())?
        .send(message)
        .map_err(|_| {
            "Discord status stopped working. Restart Loavy to turn it on again.".to_string()
        })
}

fn valid_client_id(id: &str) -> bool {
    (15..=25).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_digit())
}

#[tauri::command]
pub fn discord_set_activity(update: PresenceUpdate) -> Result<(), String> {
    if !valid_client_id(update.client_id.trim()) {
        return Err(
            "Enter the Application ID from the Discord Developer Portal (only numbers).".into(),
        );
    }
    if update.title.trim().is_empty() {
        return send(Message::Clear);
    }
    send(Message::Set(update))
}

#[tauri::command]
pub fn discord_clear_activity() -> Result<(), String> {
    send(Message::Clear)
}

#[tauri::command]
pub fn discord_disconnect() -> Result<(), String> {
    send(Message::Stop)
}

#[tauri::command]
pub fn discord_status() -> PresenceStatus {
    let connected = CONNECTED.load(Ordering::SeqCst);
    PresenceStatus {
        connected,
        message: LAST_ERROR.lock().ok().and_then(|error| error.clone()),
        showing: if connected {
            SHOWING.lock().ok().and_then(|showing| showing.clone())
        } else {
            None
        },
    }
}

struct Connection {
    pipe: Pipe,
    client_id: String,
}

fn worker(receiver: mpsc::Receiver<Message>) {
    let mut connection: Option<Connection> = None;
    let mut wanted: Option<PresenceUpdate> = None;
    let mut dirty = false;
    let mut next_attempt = Instant::now();
    let mut last_sent = Instant::now();
    loop {
        let first = match receiver.recv_timeout(RETRY_EVERY) {
            Ok(message) => Some(message),
            Err(mpsc::RecvTimeoutError::Timeout) => None,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };
        // Handle bursts (seeking, skipping) as one update.
        let mut messages = first.into_iter().collect::<Vec<_>>();
        std::thread::sleep(Duration::from_millis(250));
        while let Ok(message) = receiver.try_recv() {
            messages.push(message);
        }
        for message in messages {
            match message {
                Message::Set(update) => {
                    if wanted.as_ref() != Some(&update) {
                        wanted = Some(update);
                        dirty = true;
                    }
                }
                Message::Clear => {
                    if wanted.is_some() {
                        wanted = None;
                        dirty = true;
                    }
                }
                Message::Stop => {
                    if let Some(mut open) = connection.take() {
                        let _ = set_activity(&mut open, None);
                    }
                    CONNECTED.store(false, Ordering::SeqCst);
                    set_error(None);
                    wanted = None;
                    dirty = false;
                }
            }
        }

        let Some(update) = wanted.clone() else {
            if dirty {
                if let Some(open) = connection.as_mut() {
                    if set_activity(open, None).is_err() {
                        connection = None;
                        CONNECTED.store(false, Ordering::SeqCst);
                    }
                }
                dirty = false;
            }
            continue;
        };

        if connection
            .as_ref()
            .is_some_and(|open| open.client_id != update.client_id.trim())
        {
            if let Some(mut open) = connection.take() {
                let _ = set_activity(&mut open, None);
            }
            CONNECTED.store(false, Ordering::SeqCst);
        }
        if connection.is_none() {
            if Instant::now() < next_attempt && !dirty {
                continue;
            }
            match connect(update.client_id.trim()) {
                Ok(open) => {
                    connection = Some(open);
                    CONNECTED.store(true, Ordering::SeqCst);
                    set_error(None);
                    dirty = true;
                }
                Err(error) => {
                    next_attempt = Instant::now() + RETRY_EVERY;
                    set_error(Some(&error));
                    continue;
                }
            }
        }
        if !dirty && last_sent.elapsed() < REFRESH_EVERY {
            continue;
        }
        let Some(open) = connection.as_mut() else {
            continue;
        };
        match set_activity(open, Some(&update)) {
            Ok(()) => {
                dirty = false;
                last_sent = Instant::now();
            }
            Err(_) => {
                // Discord was closed or restarted: connect again next time.
                connection = None;
                CONNECTED.store(false, Ordering::SeqCst);
                dirty = true;
                next_attempt = Instant::now();
            }
        }
    }
}

fn connect(client_id: &str) -> Result<Connection, String> {
    for index in 0..10 {
        let Ok(mut pipe) = Pipe::open(index) else {
            continue;
        };
        write_frame(&mut pipe, 0, &json!({ "v": 1, "client_id": client_id }))
            .map_err(|_| "Discord closed the connection.".to_string())?;
        let (opcode, payload) =
            read_frame(&mut pipe).map_err(|_| "Discord did not answer.".to_string())?;
        if opcode == 1 && payload.get("evt").and_then(Value::as_str) == Some("READY") {
            return Ok(Connection {
                pipe,
                client_id: client_id.to_string(),
            });
        }
        return Err("Discord did not accept this Application ID. Check it in Settings.".into());
    }
    Err("Discord is not open on this computer.".into())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
}

/// Discord needs 2–128 characters in each text field.
fn text_field(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    let mut text = value.chars().take(128).collect::<String>();
    if text.chars().count() < 2 {
        text.push('\u{2800}');
    }
    Some(text)
}

fn https_url(value: Option<&str>, limit: usize) -> Option<String> {
    value
        .map(str::trim)
        .filter(|url| url.starts_with("https://") && url.len() <= limit)
        .map(str::to_string)
}

fn activity(update: &PresenceUpdate, level: u8, with_cover: bool) -> Value {
    let rich = level >= 2;
    let mut activity = json!({
        "details": text_field(&update.title).unwrap_or_else(|| "Loavy".into()),
        "instance": false
    });
    if level >= 1 {
        // "Listening to …" instead of "Playing …".
        activity["type"] = json!(2);
    }
    if rich {
        activity["status_display_type"] = json!(2);
    }
    if let Some(artist) = update.artist.as_deref().and_then(text_field) {
        activity["state"] = json!(artist);
    }
    if let (Some(duration), Some(position)) = (update.duration_ms, update.position_ms) {
        if duration > 0 && position <= duration {
            let start = now_ms().saturating_sub(position);
            activity["timestamps"] = json!({ "start": start, "end": start + duration });
        }
    }
    let mut assets = serde_json::Map::new();
    if level >= 1 && with_cover {
        // Discord takes picture addresses of up to 256 characters.
        if let Some(cover) = https_url(update.cover_url.as_deref(), 256) {
            assets.insert("large_image".into(), json!(cover));
        }
    }
    if let Some(album) = update.album.as_deref().and_then(text_field) {
        assets.insert("large_text".into(), json!(album));
    }
    if !assets.is_empty() {
        activity["assets"] = Value::Object(assets);
    }
    if rich {
        if let Some(url) = https_url(update.link_url.as_deref(), 512) {
            let label = update
                .link_label
                .as_deref()
                .map(|label| label.trim().chars().take(32).collect::<String>())
                .filter(|label| !label.is_empty())
                .unwrap_or_else(|| "Open".into());
            activity["buttons"] = json!([{ "label": label, "url": url }]);
        }
    }
    activity
}

/// Sends one command and returns Discord's answer to it.
fn command(connection: &mut Connection, activity: Value) -> io::Result<Value> {
    write_frame(
        &mut connection.pipe,
        1,
        &json!({
            "cmd": "SET_ACTIVITY",
            "args": { "pid": std::process::id(), "activity": activity },
            "nonce": format!("loavy-{}", now_ms())
        }),
    )?;
    loop {
        let (opcode, payload) = read_frame(&mut connection.pipe)?;
        match opcode {
            // Ping: answer with pong, then keep waiting for the answer.
            3 => write_frame(&mut connection.pipe, 4, &payload)?,
            2 => return Err(io::Error::new(io::ErrorKind::ConnectionAborted, "closed")),
            // Discord answers each command once (Loavy subscribes to nothing).
            _ => return Ok(payload),
        }
    }
}

fn set_activity(connection: &mut Connection, update: Option<&PresenceUpdate>) -> io::Result<()> {
    let Some(update) = update else {
        command(connection, Value::Null)?;
        set_showing(None);
        return Ok(());
    };
    // Newer fields first; an older Discord may refuse them, so fall back. A
    // cover Discord can't use is dropped before anything else, so the status
    // still says "Listening".
    let mut refusal = None;
    let has_cover = update.cover_url.is_some();
    let attempts: &[(u8, bool)] = if has_cover {
        &[(2, true), (2, false), (1, true), (1, false), (0, false)]
    } else {
        &[(2, false), (1, false), (0, false)]
    };
    for &(level, with_cover) in attempts {
        let answer = command(connection, activity(update, level, with_cover))?;
        if answer.get("evt").and_then(Value::as_str) != Some("ERROR") {
            set_error(None);
            set_showing(Some(&update.title));
            return Ok(());
        }
        refusal = answer
            .pointer("/data/message")
            .and_then(Value::as_str)
            .map(str::to_string);
    }
    set_showing(None);
    set_error(Some(&format!(
        "Discord refused the status: {}",
        refusal.unwrap_or_else(|| "no reason given".into())
    )));
    Ok(())
}

fn write_frame(pipe: &mut Pipe, opcode: u32, payload: &Value) -> io::Result<()> {
    let data = serde_json::to_vec(payload)?;
    let mut frame = Vec::with_capacity(8 + data.len());
    frame.extend_from_slice(&opcode.to_le_bytes());
    frame.extend_from_slice(&(data.len() as u32).to_le_bytes());
    frame.extend_from_slice(&data);
    pipe.write_all(&frame)?;
    pipe.flush()
}

fn read_frame(pipe: &mut Pipe) -> io::Result<(u32, Value)> {
    let mut header = [0u8; 8];
    pipe.read_exact(&mut header)?;
    let opcode = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
    let length = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if length > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "frame too large",
        ));
    }
    let mut data = vec![0u8; length];
    pipe.read_exact(&mut data)?;
    Ok((opcode, serde_json::from_slice(&data).unwrap_or(Value::Null)))
}

/// The Discord IPC endpoint: a named pipe on Windows, a socket elsewhere.
#[cfg(windows)]
struct Pipe(std::fs::File);

#[cfg(windows)]
impl Pipe {
    fn open(index: u8) -> io::Result<Self> {
        std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(format!(r"\\.\pipe\discord-ipc-{index}"))
            .map(Pipe)
    }
}

#[cfg(unix)]
struct Pipe(std::os::unix::net::UnixStream);

#[cfg(unix)]
impl Pipe {
    fn open(index: u8) -> io::Result<Self> {
        let base = ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"]
            .iter()
            .find_map(|key| std::env::var(key).ok())
            .unwrap_or_else(|| "/tmp".into());
        // Discord installed from a .deb, as a Flatpak or as a Snap (and Vesktop).
        let places = [
            format!("{base}/discord-ipc-{index}"),
            format!("{base}/app/com.discordapp.Discord/discord-ipc-{index}"),
            format!("{base}/app/com.discordapp.DiscordCanary/discord-ipc-{index}"),
            format!("{base}/snap.discord/discord-ipc-{index}"),
            format!("{base}/.flatpak/dev.vencord.Vesktop/xdg-run/discord-ipc-{index}"),
        ];
        let mut last = io::Error::from(io::ErrorKind::NotFound);
        for place in places {
            match std::os::unix::net::UnixStream::connect(&place) {
                Ok(stream) => return Ok(Pipe(stream)),
                Err(error) => last = error,
            }
        }
        Err(last)
    }
}

impl Read for Pipe {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.0.read(buffer)
    }
}

impl Write for Pipe {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.0.write(buffer)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}

/// Album covers found online for songs from the user's folders, so Discord
/// can show them (Discord only shows images that are on the web).
fn cover_cache() -> &'static Mutex<std::collections::HashMap<String, Option<String>>> {
    static CACHE: OnceLock<Mutex<std::collections::HashMap<String, Option<String>>>> =
        OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

fn cover_client() -> Option<reqwest::Client> {
    static CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .user_agent(concat!("Loavy-Player/", env!("CARGO_PKG_VERSION")))
                .connect_timeout(Duration::from_secs(4))
                .timeout(Duration::from_secs(6))
                .build()
                .ok()
        })
        .clone()
}

fn simplified(value: &str) -> String {
    value
        .to_lowercase()
        .chars()
        .map(|character| {
            if character.is_alphanumeric() {
                character
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// True when two names are the same apart from case, punctuation and
/// additions such as "(Deluxe)" or "feat. …".
fn similar(found: &str, wanted: &str) -> bool {
    let (found, wanted) = (simplified(found), simplified(wanted));
    !found.is_empty()
        && !wanted.is_empty()
        && (found == wanted || found.starts_with(&wanted) || wanted.starts_with(&found))
}

async fn json_from(client: &reqwest::Client, url: reqwest::Url) -> Option<Value> {
    let response = client.get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let bytes = response.bytes().await.ok()?;
    if bytes.len() > 2 * 1024 * 1024 {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

async fn deezer_cover(
    client: &reqwest::Client,
    artist: &str,
    album: Option<&str>,
    title: &str,
) -> Option<String> {
    if let Some(album) = album {
        let query = format!("artist:\"{artist}\" album:\"{album}\"");
        let url = reqwest::Url::parse_with_params(
            "https://api.deezer.com/search/album",
            &[("q", query.as_str()), ("limit", "5")],
        )
        .ok()?;
        if let Some(value) = json_from(client, url).await {
            let found = value
                .get("data")
                .and_then(Value::as_array)
                .and_then(|items| {
                    items.iter().find(|item| {
                        similar(
                            item.get("title")
                                .and_then(Value::as_str)
                                .unwrap_or_default(),
                            album,
                        ) && similar(
                            item.pointer("/artist/name")
                                .and_then(Value::as_str)
                                .unwrap_or_default(),
                            artist,
                        )
                    })
                });
            if let Some(cover) = found
                .and_then(|item| item.get("cover_xl"))
                .and_then(Value::as_str)
            {
                return Some(cover.to_string());
            }
        }
    }
    let query = format!("artist:\"{artist}\" track:\"{title}\"");
    let url = reqwest::Url::parse_with_params(
        "https://api.deezer.com/search",
        &[("q", query.as_str()), ("limit", "5")],
    )
    .ok()?;
    let value = json_from(client, url).await?;
    value
        .get("data")
        .and_then(Value::as_array)?
        .iter()
        .find(|item| {
            similar(
                item.get("title")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
                title,
            ) && similar(
                item.pointer("/artist/name")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
                artist,
            )
        })
        .and_then(|item| item.pointer("/album/cover_xl"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

async fn itunes_cover(client: &reqwest::Client, artist: &str, title: &str) -> Option<String> {
    let term = format!("{artist} {title}");
    let url = reqwest::Url::parse_with_params(
        "https://itunes.apple.com/search",
        &[("term", term.as_str()), ("entity", "song"), ("limit", "5")],
    )
    .ok()?;
    let value = json_from(client, url).await?;
    value
        .get("results")
        .and_then(Value::as_array)?
        .iter()
        .find(|item| {
            similar(
                item.get("trackName")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
                title,
            ) && similar(
                item.get("artistName")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
                artist,
            )
        })
        .and_then(|item| item.get("artworkUrl100"))
        .and_then(Value::as_str)
        .map(|url| url.replace("100x100bb", "600x600bb"))
}

/// Finds a web address for the cover of a song from the user's folders.
#[tauri::command]
pub async fn discord_cover_url(
    state: tauri::State<'_, crate::state::AppState>,
    title: String,
    artist: String,
    album: Option<String>,
) -> Result<Option<String>, String> {
    let artist = artist
        .split([',', '&', ';'])
        .next()
        .unwrap_or_default()
        .trim()
        .to_string();
    let title = title.trim().to_string();
    let album = album
        .map(|album| album.trim().to_string())
        .filter(|album| !album.is_empty());
    if artist.is_empty() || title.is_empty() || artist.eq_ignore_ascii_case("unknown artist") {
        return Ok(None);
    }
    let key = format!(
        "{}|{}|{}",
        simplified(&artist),
        simplified(album.as_deref().unwrap_or_default()),
        simplified(&title)
    );
    if let Some(known) = cover_cache()
        .lock()
        .ok()
        .and_then(|cache| cache.get(&key).cloned())
    {
        return Ok(known);
    }
    let offline = state
        .db
        .lock()
        .ok()
        .and_then(|db| db.get_setting("offlineMode").ok().flatten())
        .as_deref()
        == Some("true");
    if offline {
        return Ok(None);
    }
    let Some(client) = cover_client() else {
        return Ok(None);
    };
    let mut found = deezer_cover(&client, &artist, album.as_deref(), &title).await;
    if found.is_none() {
        found = itunes_cover(&client, &artist, &title).await;
    }
    let found = found.filter(|url| url.starts_with("https://") && url.len() <= 300);
    if let Ok(mut cache) = cover_cache().lock() {
        if cache.len() > 500 {
            cache.clear();
        }
        cache.insert(key, found.clone());
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn update() -> PresenceUpdate {
        PresenceUpdate {
            client_id: "123456789012345678".into(),
            title: "A".into(),
            artist: Some("Artist".into()),
            album: None,
            cover_url: Some("http://not-secure.example/cover.jpg".into()),
            duration_ms: Some(200_000),
            position_ms: Some(20_000),
            link_url: Some("https://music.youtube.com/watch?v=abcdefghijk".into()),
            link_label: Some("Listen".into()),
        }
    }

    #[test]
    fn builds_a_listening_activity() {
        let value = activity(&update(), 2, true);
        assert_eq!(value["type"], 2);
        assert_eq!(value["details"].as_str().unwrap().chars().count(), 2);
        assert_eq!(value["state"], "Artist");
        assert!(value.get("assets").is_none());
        assert!(similar("Golden Hour (Deluxe)", "golden hour"));
        assert!(!similar("Golden", "Silver"));
        assert_eq!(value["buttons"][0]["label"], "Listen");
        let start = value["timestamps"]["start"].as_u64().unwrap();
        assert_eq!(
            value["timestamps"]["end"].as_u64().unwrap(),
            start + 200_000
        );
        let basic = activity(&update(), 1, true);
        assert_eq!(basic["type"], 2);
        assert!(activity(&update(), 0, false).get("type").is_none());
        assert!(basic.get("buttons").is_none());
        assert!(basic.get("status_display_type").is_none());
    }

    #[test]
    fn accepts_only_numeric_application_ids() {
        assert!(valid_client_id("123456789012345678"));
        assert!(!valid_client_id("abc"));
    }
}
