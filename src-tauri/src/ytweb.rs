//! Signing in to YouTube Music with Google, inside Loavy.
//!
//! A small Google sign-in window opens. When Google sends it back to
//! music.youtube.com, Loavy reads the YouTube cookies from Loavy's own cookie
//! store, closes the window and uses them for the home page, playlists and
//! library. The store keeps the Google session (like a browser does), so a
//! later sign-in is a single click, and when Google renews its cookies Loavy
//! loads YouTube Music in a hidden window to pick up the new ones. The
//! YouTube Music website itself is never shown.

use std::time::Duration;

use tauri::webview::cookie::Cookie;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const LOGIN_LABEL: &str = "ytmusic-login";
const REFRESH_LABEL: &str = "ytmusic-refresh";
const LOGIN_URL: &str =
    "https://accounts.google.com/ServiceLogin?service=youtube&continue=https://music.youtube.com/";
const ADD_ACCOUNT_URL: &str =
    "https://accounts.google.com/AddSession?service=youtube&continue=https://music.youtube.com/";
const HOME_URL: &str = "https://music.youtube.com/";
const REFRESH_TIMEOUT: Duration = Duration::from_secs(40);

/// All cookies in Loavy's store (every Loavy window shares it). Reading
/// waits for the window's thread, so it runs off this one.
async fn all_cookies(app: &AppHandle, label: &str) -> Result<Vec<Cookie<'static>>, String> {
    let window = app
        .get_webview_window(label)
        .or_else(|| app.get_webview_window("main"))
        .ok_or_else(|| "Loavy's window is not ready.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        window.cookies().map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

fn is_youtube(domain: &str) -> bool {
    domain == "youtube.com" || domain.ends_with(".youtube.com")
}

fn is_google(domain: &str) -> bool {
    domain == "google.com" || domain.ends_with(".google.com")
}

/// The cookies a browser would send to music.youtube.com. The most specific
/// domain wins when two share a name.
fn youtube_jar(mut cookies: Vec<Cookie<'static>>) -> Vec<(String, String)> {
    cookies.sort_by_key(|cookie| cookie.domain().unwrap_or_default().len());
    let mut jar: Vec<(String, String)> = Vec::new();
    for cookie in cookies {
        let domain = cookie
            .domain()
            .unwrap_or_default()
            .trim_start_matches('.')
            .to_ascii_lowercase();
        let (name, value) = (cookie.name(), cookie.value());
        if !is_youtube(&domain) || name.is_empty() || value.contains(['\r', '\n', ';']) {
            continue;
        }
        match jar.iter_mut().find(|(known, _)| known == name) {
            Some(existing) => existing.1 = value.to_string(),
            None => jar.push((name.to_string(), value.to_string())),
        }
    }
    jar
}

fn signed_in(jar: &[(String, String)]) -> bool {
    jar.iter()
        .any(|(name, _)| name == "SAPISID" || name == "__Secure-3PAPISID")
}

/// The YouTube cookies of the Google sign-in made in Loavy.
pub(crate) async fn youtube_cookies(app: &AppHandle) -> Result<Vec<(String, String)>, String> {
    Ok(youtube_jar(all_cookies(app, "main").await?))
}

/// Closes the sign-in windows (when Loavy closes).
pub fn close_windows(app: &AppHandle) {
    close(app, LOGIN_LABEL);
    close(app, REFRESH_LABEL);
}

fn close(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.destroy();
    }
}

/// Opens the Google sign-in. Returns at once; the interface hears
/// `ytmusic://signed-in` when it worked and `ytmusic://sign-in-closed` when
/// the window closes. `other_account` signs out of Google in Loavy first, so
/// a different account can be chosen.
#[tauri::command]
pub async fn ytmusic_google_sign_in(
    app: AppHandle,
    other_account: Option<bool>,
) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LOGIN_LABEL) {
        let _ = window.unminimize();
        let _ = window.set_focus();
        return Ok(());
    }
    let other_account = other_account.unwrap_or(false);
    if other_account {
        forget_google_session(&app).await?;
    }
    let address = if other_account {
        ADD_ACCOUNT_URL
    } else {
        LOGIN_URL
    };
    let url = address
        .parse()
        .map_err(|_| "Loavy could not open the Google sign-in.".to_string())?;
    let (arrived, mut arrivals) = tokio::sync::mpsc::unbounded_channel::<()>();
    let window = WebviewWindowBuilder::new(&app, LOGIN_LABEL, WebviewUrl::External(url))
        .title("Google · Loavy")
        .inner_size(480.0, 720.0)
        .min_inner_size(380.0, 520.0)
        .center()
        .on_page_load(move |_window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished)
                && payload.url().host_str() == Some("music.youtube.com")
            {
                let _ = arrived.send(());
            }
        })
        .build()
        .map_err(|_| "Loavy could not open the Google sign-in.".to_string())?;
    let closed_app = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = closed_app.emit("ytmusic://sign-in-closed", ());
        }
    });
    // Once Google is back on music.youtube.com, the cookies arrive a moment later.
    let watcher = app.clone();
    tauri::async_runtime::spawn(async move {
        while arrivals.recv().await.is_some() {
            for _ in 0..10 {
                if let Ok(cookies) = all_cookies(&watcher, LOGIN_LABEL).await {
                    let jar = youtube_jar(cookies);
                    if signed_in(&jar) && crate::ytmusic::use_google_cookies(jar) {
                        let _ = watcher.emit("ytmusic://signed-in", ());
                        close(&watcher, LOGIN_LABEL);
                        return;
                    }
                }
                tokio::time::sleep(Duration::from_millis(700)).await;
            }
        }
    });
    Ok(())
}

/// Loads YouTube Music in a hidden window so Google renews its cookies, then
/// returns the fresh ones.
pub(crate) async fn refreshed_cookies(app: &AppHandle) -> Result<Vec<(String, String)>, String> {
    close(app, REFRESH_LABEL);
    let url = HOME_URL
        .parse()
        .map_err(|_| "Loavy could not renew the Google sign-in.".to_string())?;
    let (arrived, mut arrivals) = tokio::sync::mpsc::unbounded_channel::<()>();
    WebviewWindowBuilder::new(app, REFRESH_LABEL, WebviewUrl::External(url))
        .title("YouTube Music")
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .decorations(false)
        .inner_size(1024.0, 768.0)
        .on_page_load(move |_window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished)
                && payload.url().host_str() == Some("music.youtube.com")
            {
                let _ = arrived.send(());
            }
        })
        .build()
        .map_err(|_| "Loavy could not renew the Google sign-in.".to_string())?;
    let loaded = matches!(
        tokio::time::timeout(REFRESH_TIMEOUT, arrivals.recv()).await,
        Ok(Some(()))
    );
    if loaded {
        // The page's own start-up is what renews the cookies.
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    let jar = all_cookies(app, REFRESH_LABEL).await.map(youtube_jar);
    close(app, REFRESH_LABEL);
    let jar = jar?;
    if signed_in(&jar) {
        Ok(jar)
    } else {
        Err(
            "Your Google sign-in in Loavy has ended. Sign in with Google again in the Sign in tab."
                .into(),
        )
    }
}

/// Signs Loavy's store out of Google and YouTube.
async fn forget_google_session(app: &AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Loavy's window is not ready.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let cookies = window.cookies().map_err(|error| error.to_string())?;
        for cookie in cookies {
            let domain = cookie
                .domain()
                .unwrap_or_default()
                .trim_start_matches('.')
                .to_ascii_lowercase();
            if is_google(&domain) || is_youtube(&domain) {
                window
                    .delete_cookie(cookie)
                    .map_err(|error| error.to_string())?;
            }
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Signs out of Google in Loavy (the browser's own sign-in is untouched).
#[tauri::command]
pub async fn ytmusic_google_sign_out(app: AppHandle) -> Result<(), String> {
    close(&app, LOGIN_LABEL);
    forget_google_session(&app).await
}
