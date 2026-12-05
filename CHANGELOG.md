# Changelog

## 13.8.0

- **Debian download.** A .deb for Debian 12, 13 and newer (64-bit). `sudo apt install ./Loavy-Player-13.8.0-Debian-amd64.deb` brings everything Loavy needs: WebKitGTK, the GStreamer codecs for MP3, AAC/M4A, FLAC, Ogg and Opus, and FFmpeg. The Fedora .rpm stays.
- **Tested on Debian before release.** A new GitHub workflow builds both downloads, installs the .deb on clean Debian 12 and Debian 13 systems and runs Loavy's self-test there: the window starts, the library opens, every common audio format loads and seeks, a song plays through Loavy's real player, and the downloader installs its tools.
- **The downloader and YouTube Music fallback work on Linux by themselves.** On 64-bit Linux Loavy now installs its own checksum-verified yt-dlp, Deno and spotDL, like on Windows (Debian's yt-dlp is too old for YouTube, and spotDL isn't packaged). FFmpeg comes from the system.
- **Linux details.** The window is solid on Linux (it can't be see-through there, so the glass setting says it's Windows-only); a blank window with NVIDIA's driver is avoided; the Discord status also finds Discord installed as a Flatpak, a Snap or Vesktop; the app has proper menu icons in every size.
- **Design pass.**
  - Every library page now has the same header: title, one line of facts, then actions. Playlists lost its capitalised label and stray counter, and reads "1 playlist" instead of "1 collections".
  - Album covers and artist portraits are bigger, share one grid and line up with the page title; album and artist details use the same separator.
  - On Songs, the sort menu sits on the Play/Shuffle row instead of a strip of its own.
  - Section titles have one size; the top bar's buttons match; every button and field shows the same focus ring when you use the keyboard.

## 13.7.0

- **YouTube Music now lives inside Loavy.** The Web tab and its separate website window are gone. In their place:
  - **Home:** YouTube Music's own home page, drawn by Loavy: Quick picks, mixes, listen again, recommended albums, playlists and artists. It's personal when you're signed in. Songs play straight away (a shelf of songs becomes the queue); albums and playlists open in Loavy; "See all" opens a whole shelf.
  - **Artist pages:** top songs, albums, singles and similar artists, with Play and Shuffle.
- **Sign in with Google.** A small Google window opens; sign in there and it closes by itself. Loavy then shows your home, mixes and every playlist, private ones included. Google stays signed in inside Loavy (like in a browser), so next time it's one click; "Use another account" picks a different one; Disconnect signs Loavy out of Google. When Google renews its sign-in, Loavy picks up the new one in a hidden window. Token sign-in is still there.
- Jams and the Discord status work with everything played from these pages, as with any song in Loavy.

## 13.6.0

- **Clicked YouTube Music songs start right away.** Loavy no longer waits for the whole song to download: it plays from the first piece while the rest downloads in the background (to the cache, for replays and Jams). Seeking ahead works while it downloads too.
- **New Web tab: YouTube Music on the web.** Opens music.youtube.com in a Loavy window, with your account, private playlists and everything the website does. Loavy follows what plays there: Jams share it (listeners hear the same song in Loavy, without ads), the Discord status shows it, and the website pauses when Loavy or Spotify starts playing (and the other way round). "Play in Loavy" continues the website's song in Loavy, ad-free. If this computer can't read the window, the Web tab and the Jam screen say so.
- **New Sign in tab.** Bring all your playlists, private ones included, either with the sign-in of Loavy's YouTube Music window or with a token (the Cookie of a YouTube Music request, copied from any browser; the tab explains how). The token stays in memory unless you choose to remember it on this computer; Disconnect forgets it.
- **Discord status, more reliable.** A cover address Discord can't use is dropped on its own, so the status keeps saying "Listening" instead of falling back to a plain one; YouTube Music songs always get a cover Discord accepts; the status no longer blinks off while the next song gets ready; and songs playing in the YouTube Music window show up too.

## 13.5.1

- **Scrolling fixed on the YouTube Music page.** Search results, Your playlists and playlist pages scroll again with the mouse wheel, trackpad or scrollbar; longer lists were cut off below the window.

## 13.5.0

- **YouTube Music starts much faster.** Loavy now fetches a song's audio straight from YouTube in one or two requests instead of starting yt-dlp each time (yt-dlp stays as the fallback, and its setup is reused for half an hour). Resting the pointer on a song for a moment starts fetching it, so the click plays almost at once. Playlists benefit the same way.
- **Jams work with every source.**
  - YouTube Music: the host's song is sent as a YouTube Music song, so listeners fetch it from YouTube themselves (fast, and the host's upload is spared). The host's copy is the fallback. Guests who can pick songs can send YouTube Music songs too, without uploading anything.
  - Spotify: the host can now play Spotify during a Jam. Listeners with Spotify connected (Premium) follow in their own Spotify; everyone else hears the same song from YouTube Music, matched by title, artist and length.
  - The Jam screen shows where the song comes from and has shortcuts to YouTube Music and (for the host) Spotify.
- **New now-playing screen.** With lyrics, the song sits in a narrow column (cover, title, controls) and the lyrics fill the rest of the screen, larger and without a box. Without lyrics, a big cover sits beside the song with what plays next underneath. The background takes more colour from the cover.
- **Move the window from the now-playing screen.** Its top bar drags the window (double-click maximizes), and the window buttons are there too when not in full screen.
- **Finer volume.** The volume slider now follows how loudness is heard, so the lower half is usable for quiet listening instead of jumping from silent to loud. Your current volume is converted so it sounds the same. The mouse wheel over the slider changes it in small steps, and the tooltip shows the percentage.

## 13.4.1

- **Song covers in your Discord status.** Discord now shows the cover of the song you're playing instead of the app's picture. For songs from your folders, Loavy finds the same album's cover online (Deezer, then iTunes), because Discord only shows images from the web. Songs without artwork still show the app's picture.

## 13.4.0

- **Your YouTube Music playlists.** YouTube Music → Your playlists connects through the YouTube Music sign-in of a browser on this computer (Firefox works best) and lists every playlist in your account, Liked music included. Open one to play it, shuffle it, pin it, or save the whole playlist to your library. Public playlists also open from a link. The sign-in stays in memory only.
- **Pin anything to the sidebar.** Songs (from your library or YouTube Music), playlists (yours or YouTube Music's) and albums can be pinned; they appear under Pinned in the sidebar. Pin from a song's menu, a song row on the YouTube Music page, or a playlist or album page. Albums pinned before stay pinned.
- **Discord status fixes.** Loavy now reads exactly one answer per update from Discord (it could wait forever before), falls back step by step when Discord refuses newer fields, and Settings shows what Discord is showing or why it refused.

## 13.3.0

- **YouTube Music inside Loavy.** A new YouTube Music page searches the whole catalog and plays songs right in the app, with no ads: audio comes straight from YouTube through yt-dlp. Picking a song starts its YouTube Music radio, so similar songs keep playing (switch it off to play only the results). Songs can be played next, queued, or saved to your library through the downloader. The EQ, visualizer and mini player work with them too, and the next song is fetched early so it starts without a wait.
- **Lyrics for YouTube Music songs.** Loavy looks for synced lyrics on LRCLIB first (with the word wave), then uses the lyrics YouTube Music shows. Find searches LRCLIB by hand.
- **Discord status.** Settings → Discord status shows the song you're playing as "Listening to Loavy", with title, artist, time and (for YouTube Music) the cover and a "Listen on YouTube Music" button. It sits next to your other activities and never replaces your custom status; it clears when you pause. It needs a free Discord Application ID, explained step by step in Settings.

## 13.2.0

- **Português (Brasil).** The whole interface is now available in Brazilian Portuguese as well as English (US): menus, buttons, messages, the downloader, Jams, lyrics and the mini player. Settings → Appearance → Language chooses Automatic (follows Windows), English or Português; the app reloads in the new language.
- **Lyrics wave fixed** when Windows animation effects are off or "Reduce motion" is on: the words still fill in time with the singer, just without the bounce.
- Common download errors are translated; dates like "2 h ago" and song counts follow the chosen language.

## 13.1.0

- **Scrollbars fixed.** The white Windows scrollbar with arrow buttons (most visible in the sidebar) is gone: every scrollbar is now the same thin, theme-coloured bar, and native controls follow dark or light mode.
- **Works at every window size**, from the 640 × 520 minimum to 4K:
  - Below 700 px wide the player becomes one slim row (cover, previous/play/next, queue) with the progress as a line along its top edge, so lists get the height.
  - Below 900 px the sidebar is a clean icon rail: album shortcuts are hidden and the rows tighten on short windows.
  - Page titles shrink on small or short windows; long folder paths stay on one line; nothing scrolls sideways.
  - On very wide screens album grids use the extra room.
- Tabs (Artwork / Lyrics, Queue / Lyrics, Downloader) use one sliding pill without an outline.
- Switches are monochrome like the buttons: white when on.

## 13.0.0 "Quiet"

- **New look.** One calm graphite surface instead of floating glass panels: no glows, gradients or frosted cards. The interface is monochrome (white buttons, neutral selection), and the colour comes from your music: the playing album softly tints the top of the window, and the artwork carries everything else.
- New default accent, Iris (a soft periwinkle). Honey is still available in Settings → Appearance; custom colours are kept.
- Bigger, tighter page titles; labels above titles and repeated search in the sidebar are gone; plainer page names (Settings, Listening).
- The side panel starts closed (the queue is one click away in the player bar), and the file format under each song is now off by default (Settings → Appearance turns it back on).
- Thinner progress and volume lines that grow and show their handle on hover; a smaller, quieter play button; no pulsing.
- With "Glass & blur" on, Windows acrylic now shows through the whole window evenly.
- The mini player matches the new look.

## 12.7.0

- **Spotify downloads work again.** Loavy no longer depends on spotDL's bundled (and outdated) copy of yt-dlp. It reads the song list itself, from your connected Spotify account (full albums and private playlists) or from Spotify's public page, then finds each song on YouTube Music by title, artist and length, and writes Spotify's title, artists, album, track number, date and cover into the file. Three songs download at a time, songs already in the folder are skipped, and playlists get an `.m3u8` file. spotDL is kept only as a fallback. `spotify.link` share links, `spotify:` URIs and links without `https://` are accepted.
- **More reliable YouTube downloads.** yt-dlp now updates itself to the newest stable release (checked every few hours, verified with the release's own SHA-256 checksums). Failed downloads retry automatically after network errors, after updating yt-dlp, and with other YouTube player clients. Titles with accents no longer break the progress reader on Windows. New **YouTube sign-in** option for "confirm you're not a bot" checks. YouTube downloads now get the video thumbnail as cover art.
- **Download queue**: paste several links at once, or add more while a download runs.
- Clearer errors for bot checks, HTTP 403 and songs with no match, with the right action button.
- The sidebar shows download progress from every page, and a notification appears when a download finishes elsewhere.
- Play in the player bar starts your whole library when nothing is loaded.
- Settings shows when folders were last scanned in plain words ("2 h ago").
- Keyboard focus rings everywhere, and the sidebar scrolls with a soft fade in short windows.

## 12.6.0

- **Room (Jam)**: the page scrolls again with the mouse wheel and scrollbar.
- **Downloader**: on wide windows, a side column shows **Recent downloads** and short tips. The Download button keeps a normal size.
- Fixed a release where the Downloader and Spotify styles and the new glass look were left out of the build.

## 12.5.0

- **Glass**: panels follow the **Surface opacity** slider, the desktop shows through the gaps, and every panel has a lit edge and soft sheen. Light theme gets white frosted glass.
- **Downloader** redesign: one big link field that recognizes Spotify, YouTube, YouTube Music, SoundCloud and Bandcamp; compact rows for type, format and folder; a "Saved as" preview; a step-by-step progress card; "Try again" and "Repair tools" on errors; a **Recent downloads** list.
- **Spotify** redesign: Spotify green on its page and player bar, a large search bar, a **Playing on…** device picker, playlist cover cards, a playlist header built from the cover art, and moving bars on the song that's playing.

## 12.4.0

- **Room (Jam)** redesign: a live stage with a record sliding out of its sleeve and spinning while music plays, a red Live badge, listener avatars, and separate **Invite friends** and **In the room** cards. Setup uses two large choices, **Start a Jam** and **Join friends**.
- **Home** opens with a time-of-day greeting and a card to resume the last song.
- Small fixes in the full-screen player (queue count, status label) and a red Jam tag in the sidebar.

## 12.3.0

- New **Afterglow** design: plum-ink background, honey accent, floating panels, album-colored glow, Bahnschrift headings, a glowing play button and a dusk-to-honey progress line.
- **Accent presets** in Settings: Honey, Rose, Lilac, Lagoon, Fern and Ember, plus any custom color.
- `build-installer.cmd` builds the Windows installer and copies it to `Downloads\Loavy Player`.
