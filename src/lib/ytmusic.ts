import { convertFileSrc } from "@tauri-apps/api/core";
import type { Track, YtMusicPlaylist, YtMusicPlaylistDetail, YtMusicTrack } from "../types";
import { api } from "./api";
import { language } from "./i18n";

/** Songs from YouTube Music are queued with this path and fetched just before they play. */
export const YT_MUSIC_PREFIX = "ytmusic:";
const COOKIES_STORAGE_KEY = "loavy.downloader.cookiesFromBrowser";
const RECENT_STORAGE_KEY = "loavy.ytmusic.recent";
const RADIO_STORAGE_KEY = "loavy.ytmusic.radio";
const MAX_RECENT = 30;

export function isYtMusicPath(path: string | null | undefined): path is string {
  return typeof path === "string" && path.startsWith(YT_MUSIC_PREFIX);
}

export function isYtMusicTrack(track: Track | null | undefined): boolean {
  return !!track && isYtMusicPath(track.path);
}

export function ytVideoId(trackOrPath: Track | string) {
  const path = typeof trackOrPath === "string" ? trackOrPath : trackOrPath.path;
  return isYtMusicPath(path) ? path.slice(YT_MUSIC_PREFIX.length) : "";
}

export function ytMusicUrl(videoId: string) {
  return `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

/** Stable negative id: YouTube Music songs never mix with library ids. */
function streamId(videoId: string) {
  let hash = 7;
  for (const letter of videoId) hash = (hash * 31 + letter.charCodeAt(0)) % 2_000_000_000;
  return -(hash + 1_000_000);
}

export function ytTrack(song: YtMusicTrack): Track {
  const artist = song.artists.filter(Boolean).join(", ");
  return {
    id: streamId(song.videoId),
    path: `${YT_MUSIC_PREFIX}${song.videoId}`,
    fileName: song.title,
    fileExt: "stream",
    fileSize: 0,
    modifiedAt: 0,
    title: song.title,
    artist: artist || null,
    album: song.album || null,
    albumArtist: song.artists[0] || null,
    genre: null,
    year: null,
    trackNumber: null,
    durationMs: song.durationMs || null,
    coverPath: song.thumbnail || null,
    favorite: false,
    dateAdded: Date.now(),
    lastPlayedAt: null,
    playCount: 0
  };
}

export function songFromTrack(track: Track): YtMusicTrack {
  return {
    videoId: ytVideoId(track),
    title: track.title || track.fileName,
    artists: (track.artist || "").split(", ").filter(Boolean),
    album: track.album,
    durationMs: track.durationMs,
    thumbnail: track.coverPath
  };
}

function storedCookieBrowser() {
  try {
    return localStorage.getItem(COOKIES_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

const pending = new Map<string, Promise<string>>();

/** Gets the song ready and returns where the player reads it: the cached file,
 * or Loavy's stream address, which plays while the song downloads. */
export function resolveYtStream(videoId: string): Promise<string> {
  const existing = pending.get(videoId);
  if (existing) return existing;
  const request = api.ytmusicPrepare(videoId, storedCookieBrowser())
    .then((result) => {
      if (result.path) return result.path;
      return convertFileSrc(videoId, "ytstream");
    })
    .finally(() => { pending.delete(videoId); });
  pending.set(videoId, request);
  return request;
}

/** Starts fetching a song that will play soon, so it starts without waiting. */
export function prefetchYtStream(videoId: string) {
  if (videoId) void resolveYtStream(videoId).catch(() => undefined);
}

let hoverTimer: number | undefined;
let hoverPrefetches = 0;

/** Starts fetching a song the pointer rests on, so a click plays it at once.
 * At most two of these run together, so sweeping over a list costs nothing. */
export function prefetchOnHover(videoId: string) {
  window.clearTimeout(hoverTimer);
  if (!videoId || pending.has(videoId) || hoverPrefetches >= 2) return;
  hoverTimer = window.setTimeout(() => {
    if (pending.has(videoId) || hoverPrefetches >= 2) return;
    hoverPrefetches += 1;
    void resolveYtStream(videoId).catch(() => undefined).finally(() => { hoverPrefetches -= 1; });
  }, 280);
}

export function cancelHoverPrefetch() {
  window.clearTimeout(hoverTimer);
}

export const ytMusicApi = {
  search: (query: string) => api.ytmusicSearch(query, language()),
  radio: (videoId: string) => api.ytmusicRadio(videoId, language())
};

export function radioEnabled() {
  try {
    return localStorage.getItem(RADIO_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setRadioEnabled(enabled: boolean) {
  try {
    localStorage.setItem(RADIO_STORAGE_KEY, String(enabled));
  } catch {
    // The choice simply isn't remembered.
  }
}

export function recentYtSongs(): YtMusicTrack[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_STORAGE_KEY) || "[]");
    return Array.isArray(parsed)
      ? parsed.filter((song): song is YtMusicTrack => !!song && typeof song.videoId === "string" && typeof song.title === "string" && Array.isArray(song.artists))
      : [];
  } catch {
    return [];
  }
}

export function rememberYtSong(song: YtMusicTrack) {
  try {
    const next = [song, ...recentYtSongs().filter((item) => item.videoId !== song.videoId)].slice(0, MAX_RECENT);
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent("loavy:ytmusic-recent"));
  } catch {
    // History is a convenience only.
  }
}

const BROWSER_KEY = "loavy.ytmusic.browser";
const LIBRARY_KEY = "loavy.ytmusic.library";
const SAVED_KEY = "loavy.ytmusic.savedPlaylists";

export const YT_BROWSERS = [
  { value: "firefox", label: "Firefox" },
  { value: "chrome", label: "Google Chrome" },
  { value: "edge", label: "Microsoft Edge" },
  { value: "brave", label: "Brave" },
  { value: "opera", label: "Opera" },
  { value: "vivaldi", label: "Vivaldi" }
];

export type YtLibrary = { browser: string; playlists: YtMusicPlaylist[]; updatedAt: number };

function readJson<T>(key: string, fallback: T): T {
  try {
    const stored = localStorage.getItem(key);
    return stored ? JSON.parse(stored) as T : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Kept for this session only.
  }
}

/** Sign-ins that don't come from a browser: a pasted token, or Loavy's
 * YouTube Music window. */
export const YT_TOKEN_SOURCE = "token";
export const YT_WEB_SOURCE = "web";

export function isBrowserSource(source: string | null | undefined): source is string {
  return YT_BROWSERS.some((browser) => browser.value === source);
}

/** Where Loavy reads the YouTube Music sign-in: a browser, a token or the web window. */
export function accountBrowser() {
  const stored = readJson<string | null>(BROWSER_KEY, null) || storedCookieBrowser();
  return isBrowserSource(stored) || stored === YT_TOKEN_SOURCE || stored === YT_WEB_SOURCE ? stored! : "firefox";
}

export function setAccountBrowser(browser: string) {
  writeJson(BROWSER_KEY, browser);
}

export function storedLibrary(): YtLibrary | null {
  const library = readJson<YtLibrary | null>(LIBRARY_KEY, null);
  return library && Array.isArray(library.playlists) && typeof library.browser === "string" ? library : null;
}

export function storeLibrary(library: YtLibrary | null) {
  writeJson(LIBRARY_KEY, library);
}

/** Playlists opened from a link, kept next to the account's playlists. */
export function savedPlaylists(): YtMusicPlaylist[] {
  const saved = readJson<YtMusicPlaylist[]>(SAVED_KEY, []);
  return Array.isArray(saved) ? saved.filter((playlist) => playlist && typeof playlist.id === "string" && typeof playlist.title === "string") : [];
}

export function savePlaylist(playlist: YtMusicPlaylist) {
  writeJson(SAVED_KEY, [playlist, ...savedPlaylists().filter((item) => item.id !== playlist.id)].slice(0, 100));
}

export function forgetPlaylist(id: string) {
  writeJson(SAVED_KEY, savedPlaylists().filter((item) => item.id !== id));
}

/** Reads a playlist id from a YouTube / YouTube Music link, or a bare id. */
export function playlistIdFromText(text: string) {
  const trimmed = text.trim();
  try {
    const list = new URL(trimmed).searchParams.get("list");
    if (list) return /^[A-Za-z0-9_-]{2,64}$/.test(list) ? list : null;
  } catch {
    // Not a link: maybe a bare id.
  }
  const bare = trimmed.replace(/^VL/, "");
  return /^(PL|OLAK5uy_|RD|LM|UU|FL)[A-Za-z0-9_-]*$/.test(bare) && bare.length <= 64 ? bare : null;
}

export function ytPlaylistUrl(id: string) {
  return `https://music.youtube.com/playlist?list=${encodeURIComponent(id)}`;
}

const details = new Map<string, YtMusicPlaylistDetail>();

export function cachedYtPlaylist(id: string) {
  return details.get(id) ?? null;
}

export async function loadYtPlaylist(id: string, refresh = false) {
  const known = details.get(id);
  if (known && !refresh) return known;
  const detail = await api.ytmusicPlaylist(id, storedLibrary()?.browser ?? null, language());
  details.set(id, detail);
  return detail;
}
