import type { YtMusicTrack } from "../types";
import { audioEngine } from "./audioEngine";
import { isYtMusicTrack, rememberYtSong, songFromTrack, ytMusicApi, ytTrack, ytVideoId } from "./ytmusic";

/** Queue key for songs started as a YouTube Music radio. */
export const YT_RADIO_KEY = "ytmusic:radio";
const extendedFrom = new Set<string>();
let extending = false;

/** Plays a song now and fills the queue with YouTube Music's radio for it. */
export function startYtRadio(song: YtMusicTrack) {
  const track = ytTrack(song);
  extendedFrom.clear();
  void audioEngine.playTrack(track, [track], 0, YT_RADIO_KEY);
  void extendRadio(song.videoId);
}

async function extendRadio(videoId: string) {
  if (extending || extendedFrom.has(videoId)) return;
  extending = true;
  extendedFrom.add(videoId);
  try {
    const songs = await ytMusicApi.radio(videoId);
    const snapshot = audioEngine.snapshot();
    if (snapshot.playlistKey !== YT_RADIO_KEY) return;
    const queued = new Set(snapshot.queue.filter(isYtMusicTrack).map((track) => ytVideoId(track)));
    const fresh = songs.filter((song) => !queued.has(song.videoId)).map(ytTrack);
    if (fresh.length) audioEngine.appendToQueue(fresh);
  } catch {
    // Without a radio the queue simply ends after the chosen song.
  } finally {
    extending = false;
  }
}

/** Remembers played YouTube Music songs and keeps a radio from running out. */
export function installYtRadio() {
  let lastPath = "";
  return audioEngine.subscribe(() => {
    const snapshot = audioEngine.snapshot();
    const current = snapshot.current;
    if (!current || current.path === lastPath) return;
    lastPath = current.path;
    if (!isYtMusicTrack(current)) return;
    rememberYtSong(songFromTrack(current));
    if (snapshot.playlistKey === YT_RADIO_KEY && snapshot.currentIndex >= snapshot.queue.length - 3) {
      void extendRadio(ytVideoId(current));
    }
  });
}
