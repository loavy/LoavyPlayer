import { api } from "./api";
import { audioEngine } from "./audioEngine";
import { displayTrackTitle } from "./format";
import { t } from "./i18n";
import type { Track } from "../types";
import { isYtMusicTrack, ytMusicUrl, ytVideoId } from "./ytmusic";
import { ytWeb } from "./ytWeb";

const STORAGE_KEY = "loavy.discord";

export type DiscordSettings = { enabled: boolean; clientId: string };

const listeners = new Set<() => void>();
let settings = readSettings();

function readSettings(): DiscordSettings {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") as Partial<DiscordSettings>;
    return { enabled: parsed.enabled === true, clientId: typeof parsed.clientId === "string" ? parsed.clientId : "" };
  } catch {
    return { enabled: false, clientId: "" };
  }
}

export function validDiscordClientId(id: string) {
  return /^\d{15,25}$/.test(id.trim());
}

export const discordSettings = {
  get: () => settings,
  update(patch: Partial<DiscordSettings>) {
    settings = { ...settings, ...patch };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // The status still works until Loavy closes.
    }
    listeners.forEach((listener) => listener());
    if (!settings.enabled) {
      sent = null;
      void api.discordDisconnect().catch(() => undefined);
    } else {
      sync(true);
    }
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
};

/** What Discord currently shows, so only real changes are sent. */
let sent: { path: string; start: number; duration: number; clientId: string; cover: string | null } | null = null;

/** Web addresses of covers for songs from the user's folders (null: none found). */
const coverUrls = new Map<string, string | null>();
const coverLookups = new Map<string, number>();
const COVER_WAIT_MS = 4000;

/** Discord takes picture addresses of up to 256 characters. YouTube Music
 * covers can be longer; the song's YouTube picture is short and always there. */
function youtubeCover(videoId: string, cover: string | null) {
  if (cover && cover.startsWith("https://") && cover.length <= 256) return cover;
  return /^[A-Za-z0-9_-]{11}$/.test(videoId) ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : null;
}

/** The cover Discord should show: undefined while it is still being looked up. */
function coverFor(track: Track): string | null | undefined {
  const cover = track.coverPath?.trim() || null;
  if (isYtMusicTrack(track)) return youtubeCover(ytVideoId(track), cover);
  // A song without artwork shows the app's own picture.
  if (!cover) return null;
  if (cover.startsWith("https://")) return cover;
  if (coverUrls.has(track.path)) return coverUrls.get(track.path) ?? null;
  const started = coverLookups.get(track.path);
  if (started === undefined) {
    coverLookups.set(track.path, Date.now());
    if (coverUrls.size > 500) coverUrls.clear();
    void api.discordCoverUrl(displayTrackTitle(track), track.artist || "", track.album || null)
      .then((url) => { coverUrls.set(track.path, url); })
      .catch(() => { coverUrls.set(track.path, null); })
      .finally(() => { coverLookups.delete(track.path); sync(true); });
    window.setTimeout(() => sync(), COVER_WAIT_MS + 50);
    return undefined;
  }
  // Don't hold the status back for a slow lookup; the cover follows when found.
  return Date.now() - started > COVER_WAIT_MS ? null : undefined;
}

function clearActivity() {
  if (sent === null) return;
  sent = null;
  void api.discordClearActivity().catch(() => undefined);
}

function sync(force = false) {
  if (!settings.enabled || !validDiscordClientId(settings.clientId)) {
    clearActivity();
    return;
  }
  const snapshot = audioEngine.snapshot();
  const track = snapshot.current;
  // While the next YouTube Music song gets ready, the last status stays up
  // instead of blinking off.
  if (track && snapshot.preparing && sent) return;
  if (!track || !snapshot.playing) {
    // The YouTube Music window, when that is what's playing.
    const web = ytWeb.get().now;
    if (web?.playing) {
      syncWeb(web);
      return;
    }
    clearActivity();
    return;
  }
  const duration = Math.round(snapshot.duration || track.durationMs || 0);
  const position = Math.max(0, Math.round(snapshot.position));
  const start = Date.now() - position;
  const clientId = settings.clientId.trim();
  const cover = coverFor(track);
  if (cover === undefined) return;
  if (!force && sent && sent.path === track.path && sent.clientId === clientId && sent.cover === cover && Math.abs(sent.duration - duration) < 1500 && Math.abs(sent.start - start) < 3000) return;
  if (force && sent && sent.path === track.path && sent.clientId === clientId && sent.cover === cover && Math.abs(sent.start - start) < 3000) return;
  sent = { path: track.path, start, duration, clientId, cover };
  const youtube = isYtMusicTrack(track);
  void api.discordSetActivity({
    clientId,
    title: displayTrackTitle(track),
    artist: track.artist || null,
    album: track.album || null,
    coverUrl: cover,
    durationMs: duration || null,
    positionMs: duration ? Math.min(position, duration) : null,
    linkUrl: youtube ? ytMusicUrl(ytVideoId(track)) : null,
    linkLabel: youtube ? t("Listen on YouTube Music") : null
  }).catch(() => { sent = null; });
}

function syncWeb(web: NonNullable<ReturnType<typeof ytWeb.get>["now"]>) {
  const clientId = settings.clientId.trim();
  const path = `web:${web.videoId}`;
  const duration = Math.round(web.durationMs || 0);
  const position = Math.round(ytWeb.position(web));
  const start = Date.now() - position;
  const cover = youtubeCover(web.videoId, web.cover);
  if (sent && sent.path === path && sent.clientId === clientId && sent.cover === cover && Math.abs(sent.duration - duration) < 1500 && Math.abs(sent.start - start) < 3000) return;
  sent = { path, start, duration, clientId, cover };
  void api.discordSetActivity({
    clientId,
    title: web.title || t("YouTube Music"),
    artist: web.artist || null,
    album: web.album || null,
    coverUrl: cover,
    durationMs: duration || null,
    positionMs: duration ? Math.min(position, duration) : null,
    linkUrl: ytMusicUrl(web.videoId),
    linkLabel: t("Listen on YouTube Music")
  }).catch(() => { sent = null; });
}

/** Shows what's playing in Loavy (or its YouTube Music window) on Discord,
 * next to any other status. */
export function installDiscordPresence() {
  const unsubscribe = audioEngine.subscribe(() => sync());
  const unsubscribeWeb = ytWeb.subscribe(() => sync());
  sync(true);
  return () => {
    unsubscribe();
    unsubscribeWeb();
    clearActivity();
  };
}
