import { useSyncExternalStore } from "react";
import type { Track, YtMusicTrack } from "../types";
import { isYtMusicTrack, songFromTrack, ytVideoId } from "./ytmusic";

/** What can be pinned to the sidebar. */
export type PinKind = "album" | "song" | "playlist" | "ytplaylist" | "ytsong";

export type Pin = {
  kind: PinKind;
  /** Album title, track id, playlist key, YouTube playlist id or video id. */
  key: string;
  title: string;
  subtitle?: string | null;
  cover?: string | null;
  /** For YouTube Music songs: everything needed to play them again. */
  song?: YtMusicTrack;
};

const STORAGE_KEY = "loavy.pins";
const LEGACY_ALBUMS_KEY = "loavy.pinnedAlbums";
const MAX_PINS = 40;
const KINDS: PinKind[] = ["album", "song", "playlist", "ytplaylist", "ytsong"];
const listeners = new Set<() => void>();

function read(): Pin[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored !== null) {
      const parsed = JSON.parse(stored);
      return Array.isArray(parsed)
        ? parsed.filter((pin): pin is Pin => !!pin && KINDS.includes(pin.kind) && typeof pin.key === "string" && typeof pin.title === "string").slice(0, MAX_PINS)
        : [];
    }
    // Albums pinned before 13.4 become the first pins.
    const albums = JSON.parse(localStorage.getItem(LEGACY_ALBUMS_KEY) || "[]");
    return Array.isArray(albums)
      ? albums.filter((album): album is string => typeof album === "string").map((album) => ({ kind: "album" as const, key: album, title: album }))
      : [];
  } catch {
    return [];
  }
}

let pins: Pin[] = read();

function publish(next: Pin[]) {
  pins = next.slice(0, MAX_PINS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pins));
  } catch {
    // Pins still work until Loavy closes.
  }
  listeners.forEach((listener) => listener());
}

export const pinStore = {
  get: () => pins,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  has: (kind: PinKind, key: string) => pins.some((pin) => pin.kind === kind && pin.key === key),
  /** Pins the item, or unpins it when it is already pinned. Returns the new state. */
  toggle(pin: Pin) {
    if (pinStore.has(pin.kind, pin.key)) {
      publish(pins.filter((item) => !(item.kind === pin.kind && item.key === pin.key)));
      return false;
    }
    publish([pin, ...pins]);
    return true;
  },
  remove(kind: PinKind, key: string) {
    publish(pins.filter((item) => !(item.kind === kind && item.key === key)));
  }
};

export function usePins() {
  return useSyncExternalStore(pinStore.subscribe, pinStore.get, pinStore.get);
}

/** The pin for a song from the library or from YouTube Music, if it can be pinned. */
export function pinForTrack(track: Track): Pin | null {
  if (isYtMusicTrack(track)) {
    const song = songFromTrack(track);
    return { kind: "ytsong", key: ytVideoId(track), title: song.title, subtitle: track.artist, cover: track.coverPath, song };
  }
  if (track.id <= 0) return null;
  return { kind: "song", key: String(track.id), title: track.title || track.fileName.replace(/\.[^.]+$/, ""), subtitle: track.artist, cover: track.coverPath };
}
