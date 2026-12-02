import { useSyncExternalStore } from "react";
import { api } from "./api";
import { audioEngine } from "./audioEngine";
import { spotify } from "./spotify";

/** YouTube Music on the web, in a Loavy window. Loavy follows what plays
 * there (for Jams and Discord) and keeps it from playing over Loavy. */

export type WebNowPlaying = {
  videoId: string;
  title: string;
  artist: string;
  album: string;
  cover: string | null;
  durationMs: number;
  positionMs: number;
  playing: boolean;
  /** When the page wrote this. */
  at: number;
};

type State = {
  open: boolean;
  /** False when Loavy can't read the page on this computer: then Jams and
   * Discord can't follow the website. */
  readable: boolean;
  now: WebNowPlaying | null;
};

let state: State = { open: false, readable: true, now: null };
const listeners = new Set<() => void>();
let timer: number | undefined;
let polling = false;

function update(patch: Partial<State>) {
  const next = { ...state, ...patch };
  if (JSON.stringify(next) === JSON.stringify(state)) return;
  state = next;
  listeners.forEach((listener) => listener());
}

function parse(raw: string | null): WebNowPlaying | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(decodeURIComponent(raw)) as Record<string, unknown>;
    const videoId = typeof value.v === "string" ? value.v : "";
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;
    const text = (key: string) => (typeof value[key] === "string" ? (value[key] as string).slice(0, 300) : "");
    const number = (key: string) => (typeof value[key] === "number" && Number.isFinite(value[key]) ? (value[key] as number) : 0);
    const cover = text("c");
    return {
      videoId,
      title: text("t"),
      artist: text("a"),
      album: text("al"),
      cover: /^https:\/\//.test(cover) ? cover : null,
      durationMs: Math.max(0, number("d")),
      positionMs: Math.max(0, number("p")),
      playing: number("s") === 1,
      at: number("at") || Date.now()
    };
  } catch {
    return null;
  }
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const result = await api.ytwebState();
    const now = parse(result.now);
    const wasPlaying = !!state.now?.playing;
    update({ open: result.open, readable: result.readable, now: result.open ? now : null });
    if (now?.playing && !wasPlaying) {
      // The website started playing: Loavy's own players step aside.
      if (audioEngine.snapshot().playing) audioEngine.pauseForRoom();
      const sp = spotify.get();
      if (sp.active && sp.playback?.is_playing) void spotify.pause();
    }
    if (!result.open) stopPolling();
  } catch {
    // Not running in the desktop app (or the window is gone).
    update({ open: false, now: null });
    stopPolling();
  } finally {
    polling = false;
  }
}

function startPolling() {
  if (timer !== undefined) return;
  timer = window.setInterval(() => void poll(), 1_000);
  void poll();
}

function stopPolling() {
  if (timer === undefined) return;
  window.clearInterval(timer);
  timer = undefined;
}

export const ytWeb = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  async open() {
    await api.ytwebOpen();
    update({ open: true });
    startPolling();
  },
  async close() {
    await api.ytwebClose().catch(() => undefined);
    update({ open: false, now: null });
    stopPolling();
  },
  pause() {
    if (state.now?.playing) void api.ytwebControl("pause").catch(() => undefined);
  },
  /** Where the website's song is now. */
  position(now: WebNowPlaying | null = state.now) {
    if (!now) return 0;
    const elapsed = now.playing ? Math.max(0, Date.now() - now.at) : 0;
    return Math.min(now.durationMs || Infinity, now.positionMs + elapsed);
  }
};

export const useYtWeb = () => useSyncExternalStore(ytWeb.subscribe, ytWeb.get, ytWeb.get);

/** Keeps the website and Loavy from playing at the same time. */
export function installYtWeb() {
  let wasPlaying = audioEngine.snapshot().playing;
  const unsubscribe = audioEngine.subscribe(() => {
    const playing = audioEngine.snapshot().playing;
    if (playing && !wasPlaying) ytWeb.pause();
    wasPlaying = playing;
  });
  let spotifyWasPlaying = !!spotify.get().playback?.is_playing;
  const unsubscribeSpotify = spotify.subscribe(() => {
    const playing = !!spotify.get().playback?.is_playing;
    if (playing && !spotifyWasPlaying) ytWeb.pause();
    spotifyWasPlaying = playing;
  });
  // A window left open (after a reload of the interface) is picked up again.
  void api.ytwebState().then((result) => { if (result.open) startPolling(); }).catch(() => undefined);
  return () => {
    unsubscribe();
    unsubscribeSpotify();
    stopPolling();
  };
}
