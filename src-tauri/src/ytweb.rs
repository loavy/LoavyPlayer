//! YouTube Music on the web, in a Loavy window.
//!
//! The window shows music.youtube.com itself (sign-in, private playlists,
//! everything the website does). A small script in that page writes what is
//! playing into a short-lived cookie; Loavy reads it back so Jams and the
//! Discord status can follow the website. The page gets no access to Loavy.

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const WEB_LABEL: &str = "ytmusic-web";
const WEB_URL: &str = "https://music.youtube.com/";
const NOW_PLAYING_COOKIE: &str = "loavy_np";

/// Runs in the YouTube Music page. Reads the player and stores a summary in
/// the `loavy_np` cookie (20 seconds long, so it disappears when the page is
/// gone).
const NOW_PLAYING_SCRIPT: &str = r#"(() => {
  if (location.hostname !== "music.youtube.com" || window.__loavyNowPlaying) return;
  window.__loavyNowPlaying = true;
  const read = () => {
    try {
      const video = document.querySelector("video");
      const player = document.getElementById("movie_player");
      const data = player && typeof player.getVideoData === "function" ? player.getVideoData() : null;
      const meta = navigator.mediaSession && navigator.mediaSession.metadata;
      const artwork = meta && meta.artwork && meta.artwork.length ? meta.artwork[meta.artwork.length - 1].src : "";
      const id = (data && data.video_id) || new URLSearchParams(location.search).get("v") || "";
      const state = video && id ? {
        v: id,
        t: (meta && meta.title) || (data && data.title) || "",
        a: (meta && meta.artist) || (data && data.author) || "",
        al: (meta && meta.album) || "",
        c: artwork,
        d: isFinite(video.duration) ? Math.round(video.duration * 1000) : 0,
        p: Math.round((video.currentTime || 0) * 1000),
        s: !video.paused && !video.ended ? 1 : 0,
        at: Date.now()
      } : { v: "", at: Date.now() };
      const value = encodeURIComponent(JSON.stringify(state));
      if (value.length > 3500) return;
      document.cookie = "loavy_np=" + value + "; path=/; max-age=20; SameSite=Lax; Secure";
    } catch (error) {}
  };
  window.setInterval(read, 1000);
  for (const type of ["play", "pause", "seeked", "ended", "loadedmetadata"]) document.addEventListener(type, read, true);
})();"#;

fn web_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(WEB_LABEL)
}

/// Opens (or brings back) the YouTube Music window.
#[tauri::command]
pub async fn ytweb_open(app: AppHandle) -> Result<(), String> {
    if let Some(window) = web_window(&app) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    let url = WEB_URL
        .parse()
        .map_err(|_| "Loavy could not open YouTube Music.".to_string())?;
    WebviewWindowBuilder::new(&app, WEB_LABEL, WebviewUrl::External(url))
        .title("YouTube Music · Loavy")
        .inner_size(1180.0, 800.0)
        .min_inner_size(420.0, 400.0)
        .initialization_script(NOW_PLAYING_SCRIPT)
        .build()
        .map_err(|_| "Loavy could not open the YouTube Music window.".to_string())?;
    Ok(())
}

#[tauri::command]
pub fn ytweb_close(app: AppHandle) {
    if let Some(window) = web_window(&app) {
        let _ = window.close();
    }
}

/// Plays or pauses the website's player.
#[tauri::command]
pub fn ytweb_control(app: AppHandle, action: String) -> Result<(), String> {
    let Some(window) = web_window(&app) else {
        return Ok(());
    };
    let script = match action.as_str() {
        "pause" => "document.querySelector('video')?.pause()",
        "play" => "document.querySelector('video')?.play()",
        _ => return Err("Unknown action.".into()),
    };
    window.eval(script).map_err(|error| error.to_string())
}

/// Cookies the webview keeps for an address. All Loavy windows share one
/// cookie store, so the main window can read them when the YouTube Music
/// window is closed.
async fn cookies(app: &AppHandle, url: &str) -> Result<Vec<(String, String)>, String> {
    let window = web_window(app)
        .or_else(|| app.get_webview_window("main"))
        .ok_or_else(|| "Loavy's window is not ready.".to_string())?;
    let url: tauri::Url = url.parse().map_err(|_| "bad address".to_string())?;
    // Reading cookies waits for the window's thread, so it runs off this one.
    tauri::async_runtime::spawn_blocking(move || {
        window
            .cookies_for_url(url)
            .map(|cookies| {
                cookies
                    .into_iter()
                    .map(|cookie| (cookie.name().to_string(), cookie.value().to_string()))
                    .collect::<Vec<_>>()
            })
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The YouTube cookies of the sign-in made in the YouTube Music window.
pub(crate) async fn youtube_cookies(app: &AppHandle) -> Result<Vec<(String, String)>, String> {
    let cookies = cookies(app, WEB_URL).await?;
    Ok(cookies
        .into_iter()
        .filter(|(name, value)| {
            name != NOW_PLAYING_COOKIE && !name.is_empty() && !value.contains(['\r', '\n', ';'])
        })
        .collect())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebPlayback {
    /// The YouTube Music window is open.
    pub open: bool,
    /// Loavy could read the page's state (false means Jams and Discord can't
    /// follow the website on this computer).
    pub readable: bool,
    /// What the page reported, as it wrote it (URL-encoded JSON).
    pub now: Option<String>,
}

#[tauri::command]
pub async fn ytweb_state(app: AppHandle) -> Result<WebPlayback, String> {
    if web_window(&app).is_none() {
        return Ok(WebPlayback {
            open: false,
            readable: true,
            now: None,
        });
    }
    match cookies(&app, WEB_URL).await {
        Ok(cookies) => Ok(WebPlayback {
            open: true,
            readable: true,
            now: cookies
                .into_iter()
                .find(|(name, _)| name == NOW_PLAYING_COOKIE)
                .map(|(_, value)| value),
        }),
        Err(_) => Ok(WebPlayback {
            open: true,
            readable: false,
            now: None,
        }),
    }
}
