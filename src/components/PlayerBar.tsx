import { Expand, Heart, ListMusic, LoaderCircle, MoreHorizontal, Pause, Play, Quote, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, SlidersHorizontal, Volume2 } from "lucide-react";
import { useEffect, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { audioEngine } from "../lib/audioEngine";
import { toggleAudioTrackFavorite } from "../lib/favoriteActions";
import { formatDuration, displayArtist, displayTrackTitle } from "../lib/format";
import { errorMessage, useLibraryActions } from "../lib/LibraryContext";
import { useAudio } from "../lib/useAudio";
import { Cover } from "./Cover";
import { NowPlayingView } from "./NowPlayingView";
import { QueuePanel } from "./QueuePanel";
import { SongContextMenu } from "./SongContextMenu";
import type { MenuPoint } from "./ContextMenu";
import { AudioSettingsDialog } from "./AudioSettingsPanel";
import { MusicVisualizer } from "./MusicVisualizer";
import { useSpotify } from "../lib/spotify";
import { SpotifyPlayerBar } from "./SpotifyPlayerBar";

import type { Track } from "../types";
import { t } from "../lib/i18n";

type Props = { onQueueToggle?: () => void; queueOpen?: boolean; onLyricsToggle?: () => void; lyricsOpen?: boolean; libraryTracks?: Track[] };

export function PlayerBar({ onQueueToggle, queueOpen, onLyricsToggle, lyricsOpen, libraryTracks = [] }: Props = {}) {
  const audio = useAudio();
  const spotifyState = useSpotify();
  const { notify, openArtist } = useLibraryActions();
  const [showNowPlaying, setShowNowPlaying] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [showSound, setShowSound] = useState(false);
  const [menuPoint, setMenuPoint] = useState<MenuPoint | null>(null);
  useEffect(() => { const open = () => { if (audioEngine.snapshot().current && !spotifyState.active) { localStorage.setItem("loavy.nowPlayingMode", "lyrics"); setShowNowPlaying(true); } }; window.addEventListener("loavy:open-lyrics", open); return () => window.removeEventListener("loavy:open-lyrics", open); }, [spotifyState.active]);
  const repeatIcon = audio.repeat === "one" ? <Repeat1 size={17} /> : <Repeat size={17} />;
  const favorite = Boolean(audio.current?.favorite);
  const currentTitle = audio.current ? displayTrackTitle(audio.current) : t("Ready to play");
  const librarySize = libraryTracks.length;
  const currentArtist = audio.current
    ? displayArtist(audio.current.artist)
    : librarySize > 0
      ? t("{0} {1} ready, press play", librarySize.toLocaleString(), librarySize === 1 ? t("song") : t("songs"))
      : t("Add music in Settings");
  // With nothing loaded, Play starts the whole library instead of doing nothing.
  const startLibrary = () => { if (libraryTracks[0]) void audioEngine.playTrack(libraryTracks[0], libraryTracks, 0); };
  const seekProgress = audio.duration ? Math.min(100, (audio.position / audio.duration) * 100) : 0;
  const seekStyle = { "--range-progress": `${seekProgress}%` } as CSSProperties;
  const volumeStyle = { "--range-progress": `${audio.volume * 100}%` } as CSSProperties;

  if (spotifyState.active) return <SpotifyPlayerBar />;

  async function toggleFavorite() {
    if (!audio.current || audio.current.id <= 0) return;
    try {
      await toggleAudioTrackFavorite(audio.current.id);
    } catch (error) {
      notify(errorMessage(error), "error");
    }
  }

  function openMenu(button: HTMLButtonElement) {
    const rect = button.getBoundingClientRect();
    setMenuPoint({ x: rect.right - 6, y: rect.top - 8 });
  }

  function openContextMenu(event: ReactMouseEvent) {
    if (!audio.current) return;
    event.preventDefault();
    setMenuPoint({ x: event.clientX, y: event.clientY });
  }

  function navigateToArtist() {
    const artist = audio.current?.artist?.trim();
    if (!artist) return;
    setShowNowPlaying(false);
    openArtist(artist);
  }

  return (
    <>
      <footer className="playerBar">
        <MusicVisualizer className="playerVisualizer" />
        <div className="nowPlaying" onContextMenu={openContextMenu}>
          <button className="playerArtworkButton" onClick={() => setShowNowPlaying(true)} title={t("Open now playing")} disabled={!audio.current}>
            <span className="playerCover" aria-hidden="true">
              <Cover path={audio.current?.coverPath} title={audio.current?.album || undefined} size="sm" />
            </span>
          </button>
          <div className="playerTrackText">
            <button className="playerTitleButton" onClick={() => setShowNowPlaying(true)} disabled={!audio.current} title={audio.current ? currentTitle : undefined}>
              <strong>{currentTitle}</strong>
            </button>
            <button className="playerArtistButton" onClick={navigateToArtist} disabled={!audio.current?.artist?.trim()} title={audio.current ? currentArtist : undefined}>
              {currentArtist}
            </button>
          </div>
          {audio.current && (
            <span className="playerTrackActions">
              <button className={favorite ? "iconButton active favoriteButton" : "iconButton favoriteButton"} onClick={() => void toggleFavorite()} disabled={audio.current.id <= 0} title={favorite ? t("Remove from favorites") : t("Add to favorites")} aria-label={favorite ? t("Remove from favorites") : t("Add to favorites")}><Heart size={16} fill={favorite ? "currentColor" : "none"} /></button>
              <button className="iconButton" onClick={(event) => openMenu(event.currentTarget)} title={t("More song actions")} aria-label={t("More song actions")}><MoreHorizontal size={18} /></button>
            </span>
          )}
        </div>

        <div className="transport">
          <div className="transportButtons">
            <button className={audio.shuffle ? "iconButton active" : "iconButton"} onClick={() => audioEngine.setShuffle(!audio.shuffle)} title={t("Shuffle")} aria-label={t("Toggle shuffle")} aria-pressed={audio.shuffle} disabled={audio.localControlBlocked}><Shuffle size={17} /></button>
            <button className="iconButton" onClick={() => void audioEngine.previous()} title={t("Previous")} aria-label={t("Previous song")} disabled={!audio.current || audio.localControlBlocked}><SkipBack size={19} /></button>
            <button className="playButton" onClick={() => audio.current ? void audioEngine.toggle() : startLibrary()} title={audio.playing ? t("Pause") : audio.current ? t("Play") : t("Play all songs")} aria-label={audio.playing ? t("Pause") : audio.current ? t("Play") : t("Play all songs")} disabled={(!audio.current && librarySize === 0) || audio.localControlBlocked} aria-busy={audio.preparing}>{audio.preparing ? <LoaderCircle className="spin" size={22} /> : audio.playing ? <Pause size={22} /> : <Play size={22} fill="currentColor" />}</button>
            <button className="iconButton" onClick={() => void audioEngine.next()} title={t("Next")} aria-label={t("Next song")} disabled={!audio.current || audio.localControlBlocked}><SkipForward size={19} /></button>
            <button className={audio.repeat !== "off" ? "iconButton active" : "iconButton"} onClick={() => audioEngine.setRepeat(audio.repeat === "off" ? "all" : audio.repeat === "all" ? "one" : "off")} title={t("Repeat {0}", audio.repeat)} aria-label={t("Repeat {0}", audio.repeat)} disabled={audio.localControlBlocked}>{repeatIcon}</button>
          </div>
          <div className="seekRow">
            <span>{formatDuration(audio.position)}</span>
            <input
              aria-label={t("Song progress")}
              aria-valuetext={t("{0} of {1}", formatDuration(audio.position), formatDuration(audio.duration))}
              type="range"
              min={0}
              max={Math.max(audio.duration, 1)}
              value={Math.min(audio.position, Math.max(audio.duration, 1))}
              onChange={(event) => audioEngine.seek(Number(event.target.value))}
              onPointerUp={() => { audioEngine.commitSeek(); }}
              onKeyUp={() => { audioEngine.commitSeek(); }}
              onBlur={() => { audioEngine.commitSeek(); }}
              style={seekStyle}
              disabled={!audio.current || audio.localControlBlocked}
            />
            <span>{formatDuration(audio.duration)}</span>
          </div>
        </div>

        <div className="playerUtilities">
          <button className="iconButton soundButton" onClick={() => setShowSound(true)} title={t("Sound settings")} aria-label={t("Sound settings")}><SlidersHorizontal size={17} /></button>
          <button className={lyricsOpen ? "iconButton active playerLyricsButton" : "iconButton playerLyricsButton"} onClick={onLyricsToggle || (() => { localStorage.setItem("loavy.nowPlayingMode", "lyrics"); setShowNowPlaying(true); })} disabled={!audio.current} title={t("Show lyrics")} aria-label={t("Show lyrics")} aria-pressed={Boolean(lyricsOpen)}><Quote size={17} /></button>
          <button className={queueOpen || showQueue ? "iconButton active queueButton" : "iconButton queueButton"} onClick={onQueueToggle || (() => setShowQueue(true))} title={t("Open queue")} aria-label={t("Open queue, {0} upcoming", audio.upNext.length)} aria-pressed={queueOpen || showQueue}>
            <ListMusic size={18} />
            <span className="queueButtonLabel">{t("Queue")}</span>
            {audio.upNext.length > 0 && <span className="queueButtonCount">{Math.min(audio.upNext.length, 99)}</span>}
          </button>
          <label className="volume">
            <Volume2 size={18} />
            <input aria-label={t("Volume")} aria-valuetext={t("{0} percent", Math.round(audio.volume * 100))} type="range" min={0} max={1} step={0.01} value={audio.volume} onChange={(event) => audioEngine.setVolume(Number(event.target.value))} onWheel={(event) => audioEngine.setVolume(audio.volume + (event.deltaY < 0 ? 0.02 : -0.02))} title={t("Volume: {0}%", Math.round(audio.volume * 100))} style={volumeStyle} />
          </label>
          <button className="iconButton expandPlayerButton" onClick={() => setShowNowPlaying(true)} disabled={!audio.current} title={t("Expand now playing")} aria-label={t("Expand now playing")}><Expand size={17} /></button>
        </div>
      </footer>
      {showNowPlaying && <NowPlayingView onClose={() => setShowNowPlaying(false)} onToggleFavorite={() => void toggleFavorite()} onOpenMenu={openMenu} />}
      {showQueue && <QueuePanel onClose={() => setShowQueue(false)} />}
      {showSound && <AudioSettingsDialog onClose={() => setShowSound(false)} />}
      {menuPoint && audio.current && <SongContextMenu track={audio.current} point={menuPoint} playbackQueue={audio.queue} queueIndex={audio.currentIndex} onClose={() => setMenuPoint(null)} onNavigate={() => setShowNowPlaying(false)} />}
    </>
  );
}
