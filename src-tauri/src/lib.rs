mod audio;
mod commands;
mod db;
mod discord;
mod downloader;
mod explorer;
mod fetchers;
mod library;
mod lyrics;
mod models;
mod playlist_art;
mod room;
mod state;
mod spotify;
mod ytmusic;
mod ytweb;
mod selftest;

use std::sync::atomic::Ordering;

use state::AppState;
use tauri::{Emitter, Manager, WindowEvent};

/// Linux desktop quirks, set before the window exists.
#[cfg(target_os = "linux")]
fn prepare_linux() {
    // WebKitGTK's DMA-BUF renderer shows a blank window with NVIDIA's own
    // driver; the older renderer works everywhere.
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
        && std::path::Path::new("/proc/driver/nvidia/version").exists()
    {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

pub fn run() {
    #[cfg(target_os = "linux")]
    prepare_linux();
    let builder = tauri::Builder::default();
    // The automatic test may run next to an open Loavy.
    let builder = if selftest::active() {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            commands::show_main_window(app);
        }))
    };
    builder
        .manage(std::sync::Arc::new(spotify::SpotifyState::default()))
        .plugin(tauri_plugin_opener::init())
        // YouTube Music songs play from here while they download (see ytmusic.rs).
        .register_asynchronous_uri_scheme_protocol("ytstream", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                responder.respond(ytmusic::serve_stream(app, request).await);
            });
        })
        .setup(|app| {
            let state = AppState::initialize(app.handle())?;
            let background_mode = state.background_mode.load(Ordering::SeqCst);
            app.manage(state);
            commands::sync_background_tray(app.handle(), background_mode)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if matches!(event, WindowEvent::Destroyed) {
                    // The Google sign-in windows go with Loavy.
                    ytweb::close_windows(window.app_handle());
                }
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let _ = window.emit("app://backgrounding", ());
                    let mini_player_open = window
                        .app_handle()
                        .get_webview_window(commands::MINI_PLAYER_LABEL)
                        .is_some();
                    if mini_player_open
                        || window
                            .state::<AppState>()
                            .background_mode
                            .load(Ordering::SeqCst)
                    {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            } else if window.label() == commands::MINI_PLAYER_LABEL
                && matches!(event, WindowEvent::Destroyed)
            {
                commands::show_main_window(window.app_handle());
                let _ = window
                    .app_handle()
                    .emit_to("main", "mini-player://closed", ());
            }
        })
        .invoke_handler(tauri::generate_handler![
            spotify::spotify_status,
            spotify::spotify_connect,
            spotify::spotify_disconnect,
            spotify::spotify_sdk_token,
            spotify::spotify_request,
            spotify::spotify_open,
            commands::set_window_appearance,
            commands::set_background_mode,
            commands::open_mini_player,
            commands::set_mini_player_always_on_top,
            commands::show_full_player,
            commands::select_music_folder,
            commands::list_music_folders,
            commands::remove_music_folder,
            commands::scan_library,
            commands::start_library_scan,
            commands::cancel_library_scan,
            commands::get_scan_state,
            commands::list_tracks,
            commands::set_track_favorite,
            commands::find_room_playback_track,
            commands::list_albums,
            commands::list_artists,
            commands::list_playlist_folders,
            commands::import_playlist_image,
            commands::copy_track_to_library_folder,
            commands::create_playlist_folder,
            commands::create_playlist_folder_with_track,
            commands::get_track_lyrics,
            commands::save_track_lyrics,
            commands::delete_track_lyrics,
            commands::import_track_lyrics,
            lyrics::lookup_online_lyrics,
            lyrics::search_online_lyrics,
            lyrics::export_track_lyrics,
            lyrics::ytmusic_lyrics,
            ytmusic::ytmusic_search,
            ytmusic::ytmusic_radio,
            ytmusic::ytmusic_stream,
            ytmusic::ytmusic_prepare,
            ytmusic::ytmusic_library,
            ytmusic::ytmusic_playlist,
            ytmusic::ytmusic_disconnect,
            ytmusic::ytmusic_set_token,
            ytmusic::ytmusic_token_saved,
            ytweb::ytmusic_google_sign_in,
            selftest::self_test_plan,
            selftest::self_test_report,
            ytweb::ytmusic_google_sign_out,
            ytmusic::ytmusic_home,
            ytmusic::ytmusic_artist,
            discord::discord_set_activity,
            discord::discord_clear_activity,
            discord::discord_disconnect,
            discord::discord_status,
            discord::discord_cover_url,
            commands::mark_track_played,
            commands::set_setting,
            commands::get_setting,
            commands::set_api_key,
            commands::list_fetchers,
            commands::fetch_metadata,
            commands::download_media,
            commands::get_downloader_status,
            commands::repair_downloader_tools,
            commands::cancel_media_download,
            commands::select_download_folder,
            commands::get_default_guest_song_folder,
            commands::select_guest_song_folder,
            commands::list_library_folder,
            commands::create_library_folder,
            commands::rename_library_folder,
            commands::inspect_library_folder,
            commands::delete_library_folder_to_trash,
            commands::reveal_library_folder,
            commands::reveal_track,
            commands::delete_track_to_trash,
            commands::reveal_download,
            commands::create_room,
            commands::stop_room,
            commands::get_room_status,
            commands::discover_rooms,
            commands::room_join_probe,
            commands::room_join,
            commands::room_leave,
            commands::get_room_client_status,
            commands::room_send_guest_playback_state,
            commands::room_send_guest_track,
            commands::room_request_host_scan,
            commands::room_broadcast_playback_state,
            commands::room_kick_user
        ])
        .run(tauri::generate_context!())
        .expect("error while running Loavy Player");
}
