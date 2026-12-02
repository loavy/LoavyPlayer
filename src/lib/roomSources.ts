import type { RoomPlaybackState, Track, YtMusicTrack } from "../types";
import { displayAlbum, displayArtist, displayTrackTitle } from "./format";
import { estimatedPosition, spotify } from "./spotify";
import { isYtMusicTrack, ytMusicApi, ytVideoId } from "./ytmusic";
import { ytWeb } from "./ytWeb";

/** Jam playback can come from three places: the library, YouTube Music, or
 * the host's Spotify. These helpers turn each into what the Jam shares, and
 * back into something a listener can play. */

export type RoomSource = "local" | "ytmusic" | "spotify";

/** The player the host used last, so a paused Jam shows the right song. */
let lastSource: RoomSource | "web" | null = null;

/** What the host is listening to right now, in the Jam's terms: Loavy's
 * player, the YouTube Music window, or Spotify, whichever is playing. */
export function hostPlayback(snapshot: { current: Track | null; playing: boolean; position: number; duration: number }): RoomPlaybackState | null {
  const sp = spotify.get();
  const item = sp.playback?.item;
  const web = ytWeb.get().now;
  if (snapshot.playing) lastSource = "local";
  else if (web?.playing) lastSource = "web";
  else if (sp.active && item && sp.playback?.is_playing) lastSource = "spotify";
  if (web && lastSource === "web") {
    return {
      trackId: null,
      title: web.title || null,
      artist: web.artist || null,
      album: web.album || null,
      coverPath: web.cover,
      durationMs: web.durationMs || null,
      positionMs: Math.round(ytWeb.position(web)),
      playing: web.playing,
      hostTimestampMs: Date.now(),
      source: "ytmusic",
      videoId: web.videoId
    };
  }
  if (sp.active && item && !snapshot.playing && lastSource !== "local") {
    return {
      trackId: null,
      title: item.name,
      artist: item.artists.map((artist) => artist.name).filter(Boolean).join(", ") || null,
      album: item.album?.name || null,
      coverPath: item.album?.images[0]?.url || null,
      durationMs: item.duration_ms || null,
      positionMs: Math.round(estimatedPosition()),
      playing: !!sp.playback?.is_playing,
      hostTimestampMs: Date.now(),
      source: "spotify",
      spotifyUri: item.uri
    };
  }
  const current = snapshot.current;
  if (!current) return null;
  const youtube = isYtMusicTrack(current);
  return {
    trackId: current.id,
    title: displayTrackTitle(current),
    artist: displayArtist(current.artist),
    album: displayAlbum(current.album),
    coverPath: current.coverPath,
    durationMs: Math.round(snapshot.duration || current.durationMs || 0) || null,
    positionMs: Math.round(snapshot.position),
    playing: snapshot.playing,
    hostTimestampMs: Date.now(),
    source: youtube ? "ytmusic" : "local",
    videoId: youtube ? ytVideoId(current) : null
  };
}

/** A short key that changes whenever listeners need a new update. */
export function playbackSignature(playback: RoomPlaybackState) {
  const song = playback.spotifyUri || playback.videoId || `${playback.trackId}:${playback.title}`;
  return `${playback.source}:${song}:${playback.playing ? 1 : 0}:${Math.round(playback.positionMs)}`;
}

export function songFromPlayback(playback: RoomPlaybackState, videoId: string): YtMusicTrack {
  return {
    videoId,
    title: playback.title || "YouTube Music",
    artists: (playback.artist || "").split(", ").filter(Boolean),
    album: playback.album || null,
    durationMs: playback.durationMs || null,
    thumbnail: playback.coverPath || null
  };
}

const matches = new Map<string, Promise<string | null>>();

function normalized(value: string | null | undefined) {
  return (value || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

/** The same song on YouTube Music, for a listener without Spotify. Picks the
 * result whose length matches the host's song, so live and cover versions
 * are skipped. */
export function youtubeMatch(playback: RoomPlaybackState): Promise<string | null> {
  const key = playback.spotifyUri || `${playback.title}|${playback.artist}`;
  const known = matches.get(key);
  if (known) return known;
  const query = [playback.title, (playback.artist || "").split(", ")[0]].filter(Boolean).join(" ");
  const search = (query ? ytMusicApi.search(query) : Promise.resolve([] as YtMusicTrack[]))
    .then((songs) => {
      if (!songs.length) return null;
      const duration = playback.durationMs || 0;
      const title = normalized(playback.title);
      const scored = songs.slice(0, 10).map((song, index) => {
        const lengthGap = duration && song.durationMs ? Math.abs(song.durationMs - duration) : 5_000;
        const titleMatch = title && normalized(song.title).includes(title) ? 0 : 1;
        return { song, score: (lengthGap > 4_000 ? 10 : lengthGap / 1_000) + titleMatch * 3 + index * .3 };
      });
      scored.sort((a, b) => a.score - b.score);
      return scored[0].song.videoId;
    })
    .catch(() => {
      matches.delete(key);
      return null;
    });
  matches.set(key, search);
  return search;
}
