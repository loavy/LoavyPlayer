import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ArrowLeft, ArrowRight, AudioLines, CheckCircle2, PanelRight, Quote, RefreshCw, Search, SidebarIcon, X } from "lucide-react";
import { Sidebar } from "./components/Sidebar";
import { RouteStage } from "./components/RouteStage";
import { PlayerBar } from "./components/PlayerBar";
import { AlbumsView } from "./views/AlbumsView";
import { ArtistsView } from "./views/ArtistsView";
import { SettingsView } from "./views/SettingsView";
import { SongsView } from "./views/SongsView";
import { HomeView } from "./views/HomeView";
import { StatsView } from "./views/StatsView";
import { SpotifyView } from "./views/SpotifyView";
import { installSpotify, spotify } from "./lib/spotify";
import { WindowControls, hasNativeWindow } from "./components/WindowControls";
import { installListeningStats } from "./lib/listeningStats";
import { ListeningPanel, type InspectorMode } from "./components/ListeningPanel";
import { QueuePanel } from "./components/QueuePanel";
import { useAudioSelector } from "./lib/useAudio";
import { RoomView } from "./views/RoomView";
import { FoldersView } from "./views/PlaylistsView";
import { UserPlaylistsView } from "./views/UserPlaylistsView";
import { FolderQueueView } from "./views/FolderQueueView";
import { DownloaderView } from "./views/DownloaderView";
import { api } from "./lib/api";
import { displayAlbum, displayArtist, displayTrackTitle } from "./lib/format";
import type {
  Album,
  Artist,
  DownloadResult,
  FetcherDescriptor,
  MusicFolder,
  RoomGuestTrack,
  RoomPlaybackState,
  ScanProgress,
  ScanSummary,
  Track,
  ViewKey
} from "./types";
import { audioEngine } from "./lib/audioEngine";
import { installMouseNavigation, navigation, useNavigation } from "./lib/navigation";
import { toggleAudioTrackFavorite } from "./lib/favoriteActions";
import { LibraryActionsProvider, errorMessage, type NoticeTone } from "./lib/LibraryContext";
import { t } from "./lib/i18n";
import { mediaSrc } from "./lib/media";
import { installDiscordPresence } from "./lib/discordPresence";
import { installYtRadio, startYtRadio } from "./lib/ytRadio";
import { runSelfTestIfAsked } from "./lib/selfTest";
import { pinStore, usePins, type Pin } from "./lib/pins";
import { hostPlayback, playbackSignature, songFromPlayback, youtubeMatch } from "./lib/roomSources";
import { isYtMusicTrack, resolveYtStream, ytTrack, ytVideoId } from "./lib/ytmusic";
import { YouTubeMusicView } from "./views/YouTubeMusicView";

function streamTrackFromPlayback(playback: RoomPlaybackState, streamUrl: string): Track {
  const title = playback.title || t("Host stream");
  return {
    id: -Math.abs(playback.trackId || Date.now()),
    path: streamUrl,
    fileName: title,
    fileExt: "stream",
    fileSize: 0,
    modifiedAt: playback.hostTimestampMs,
    title,
    artist: playback.artist || null,
    album: playback.album || null,
    albumArtist: playback.artist || null,
    genre: null,
    year: null,
    trackNumber: null,
    durationMs: playback.durationMs || null,
    coverPath: playback.coverPath || null,
    favorite: false,
    dateAdded: playback.hostTimestampMs,
    lastPlayedAt: null,
    playCount: 0
  };
}

function receivedGuestTrack(playback: RoomPlaybackState, path: string): Track {
  const title = playback.title || path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || t("Guest song");
  return {
    ...streamTrackFromPlayback(playback, path),
    fileName: path.split(/[\\/]/).pop() || title,
    fileExt: path.split(".").pop()?.toLowerCase() || "",
    path
  };
}

function trackMatchesPlayback(track: Track, playback: RoomPlaybackState) {
  // Database IDs belong to a computer, so an equal ID alone is not a song match.
  return (
    displayTrackTitle(track) === playback.title &&
    displayArtist(track.artist) === playback.artist &&
    displayAlbum(track.album) === playback.album
  );
}

// Quiet (13) default accent. Earlier default accents move to it; custom colors are kept.
const DEFAULT_ACCENT = "#a3adff";
const LEGACY_ACCENTS = new Set(["#88cbd5", "#f2b661"]);

function App() {
  const nav = useNavigation();
  const activeView = nav.route.view;
  const collectionFilter = nav.route.collection;
  const setActiveView = (view: ViewKey) => navigation.view(view);
  const setCollectionFilter = (collection: typeof collectionFilter) => navigation.navigate({ ...navigation.current(), collection });
  useEffect(installMouseNavigation, []);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [albums, setAlbums] = useState<Album[]>([]);
  const [artists, setArtists] = useState<Artist[]>([]);
  const [folders, setFolders] = useState<MusicFolder[]>([]);
  const [fetchers, setFetchers] = useState<FetcherDescriptor[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanSummary, setScanSummary] = useState<ScanSummary | null>(null);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [theme, setTheme] = useState(() => localStorage.getItem("loavy.theme") || "dark");
  const [accent, setAccent] = useState(() => { const saved = localStorage.getItem("loavy.accent"); return !saved || LEGACY_ACCENTS.has(saved.toLowerCase()) ? DEFAULT_ACCENT : saved; });
  const [density, setDensity] = useState(() => localStorage.getItem("loavy.density") || "comfortable");
  const [cardStyle, setCardStyle] = useState(() => localStorage.getItem("loavy.cardStyle") || "soft");
  const [playerStyle, setPlayerStyle] = useState(() => localStorage.getItem("loavy.playerStyle") || "docked");
  const [fontScale, setFontScale] = useState(() => localStorage.getItem("loavy.fontScale") || "100");
  const [showCovers, setShowCovers] = useState(() => localStorage.getItem("loavy.showCovers") !== "false");
  const [reduceMotion, setReduceMotion] = useState(() => localStorage.getItem("loavy.reduceMotion") === "true");
  const [cornerStyle, setCornerStyle] = useState(() => localStorage.getItem("loavy.cornerStyle") || "rounded");
  const [backgroundStyle, setBackgroundStyle] = useState(() => localStorage.getItem("loavy.backgroundStyle") || "ambient");
  const [highContrast, setHighContrast] = useState(() => localStorage.getItem("loavy.highContrast") === "true");
  const [glass, setGlass] = useState(() => localStorage.getItem("loavy.glass") !== "false");
  // Linux windows can't be see-through, so glass needs Windows.
  const glassAvailable = !(hasNativeWindow() && /Linux/i.test(navigator.userAgent));
  const [glassOpacity, setGlassOpacity] = useState(() => Math.max(40, Math.min(95, Number(localStorage.getItem("loavy.glassOpacity")) || 65)));
  const [showTrackFormat, setShowTrackFormat] = useState(() => localStorage.getItem("loavy.showTrackFormat") === "true");
  const [offlineMode, setOfflineMode] = useState(() => localStorage.getItem("loavy.offlineMode") === "true");
  const [backgroundMode, setBackgroundMode] = useState(false);
  const [compactSidebar, setCompactSidebar] = useState(false);
  const [wideLayout, setWideLayout] = useState(() => window.matchMedia("(min-width: 1100px)").matches);
  const [inspectorMode, setInspectorMode] = useState<InspectorMode>(() => {
    // 13 starts everyone with the side panel closed once: the queue is one click away in the player.
    if (!localStorage.getItem("loavy.quietLayout")) { localStorage.setItem("loavy.quietLayout", "1"); return "closed"; }
    const saved = localStorage.getItem("loavy.listeningPanel");
    return saved === "lyrics" || saved === "queue" ? saved : "closed";
  });
  const [queueModalOpen, setQueueModalOpen] = useState(false);
  const pins = usePins();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ message: string; tone: NoticeTone } | null>(null);
  const [roomHostRunning, setRoomHostRunning] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const sessionRestoredRef = useRef(false);
  const libraryRefreshTimerRef = useRef<number | null>(null);
  const roomClientStatusRef = useRef<{ connected: boolean; allowGuestControl: boolean; host?: string | null; port?: number | null }>({
    connected: false,
    allowGuestControl: false,
    host: null,
    port: null
  });
  const deferredQuery = useDeferredValue(query);
  useEffect(installListeningStats, []);
  useEffect(installSpotify, []);
  useEffect(() => { spotify.setOffline(offlineMode); }, [offlineMode]);
  // The release builds' automatic check (only with --self-test).
  useEffect(() => { if (hasNativeWindow()) window.setTimeout(() => void runSelfTestIfAsked(), 1500); }, []);
  useEffect(() => {
    const disposeRadio = installYtRadio();
    const disposePresence = installDiscordPresence();
    return () => { disposeRadio(); disposePresence(); };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.glass = glass && glassAvailable && !highContrast ? "on" : "off";
    document.documentElement.dataset.native = hasNativeWindow() ? "true" : "false";
    document.documentElement.style.setProperty("--glass-opacity", String(glassOpacity / 100));
    localStorage.setItem("loavy.glass", String(glass));
    localStorage.setItem("loavy.glassOpacity", String(glassOpacity));
  }, [glass, glassOpacity, highContrast, theme]);
  useEffect(() => { if (hasNativeWindow()) void api.setWindowAppearance(theme, glass && glassAvailable && !highContrast).catch((error) => notify(errorMessage(error), "error")); }, [glass, highContrast, theme]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1100px)");
    const update = () => setWideLayout(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => { localStorage.setItem("loavy.listeningPanel", inspectorMode); }, [inspectorMode]);

  function toggleQueue() {
    if (wideLayout) setInspectorMode((mode) => mode === "queue" ? "closed" : "queue");
    else setQueueModalOpen(true);
  }

  function focusSearch() {
    if (activeView !== "songs" && activeView !== "albums" && activeView !== "artists") setActiveView("songs");
    searchInputRef.current?.focus();
  }

  const refreshLibrary = useCallback(async () => {
    const [nextTracks, nextAlbums, nextArtists, nextFolders, nextFetchers] = await Promise.all([
      api.listTracks(),
      api.listAlbums(),
      api.listArtists(),
      api.listMusicFolders(),
      api.listFetchers()
    ]);
    setTracks(nextTracks);
    setAlbums(nextAlbums);
    setArtists(nextArtists);
    setFolders(nextFolders);
    setFetchers(nextFetchers);
    if (sessionRestoredRef.current) audioEngine.reconcileQueue(nextTracks);
    return nextTracks;
  }, []);

  const notify = useCallback((message: string, tone: NoticeTone = "info") => {
    if (tone === "error") setError(message);
    else setNotice({ message, tone });
  }, []);

  const openAlbum = useCallback((album: string) => {
    navigation.navigate({ view: "songs", collection: { type: "album", value: album || t("Unknown Album") }, playlist: null, folder: null });
    setQuery("");
  }, []);

  const openArtist = useCallback((artist: string) => {
    navigation.navigate({ view: "songs", collection: { type: "artist", value: artist || t("Unknown Artist") }, playlist: null, folder: null });
    setQuery("");
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.density = density;
    document.documentElement.dataset.cards = cardStyle;
    document.documentElement.dataset.player = playerStyle;
    document.documentElement.dataset.covers = showCovers ? "show" : "hide";
    document.documentElement.dataset.motion = reduceMotion ? "reduced" : "full";
    document.documentElement.dataset.corners = cornerStyle;
    document.documentElement.dataset.background = backgroundStyle;
    document.documentElement.dataset.contrast = highContrast ? "high" : "normal";
    document.documentElement.dataset.trackFormat = showTrackFormat ? "show" : "hide";
    document.documentElement.style.setProperty("--accent", accent);
    document.documentElement.style.setProperty("--font-scale", `${Number(fontScale) / 100}`);
    localStorage.setItem("loavy.theme", theme);
    localStorage.setItem("loavy.accent", accent);
    localStorage.setItem("loavy.density", density);
    localStorage.setItem("loavy.cardStyle", cardStyle);
    localStorage.setItem("loavy.playerStyle", playerStyle);
    localStorage.setItem("loavy.fontScale", fontScale);
    localStorage.setItem("loavy.showCovers", String(showCovers));
    localStorage.setItem("loavy.reduceMotion", String(reduceMotion));
    localStorage.setItem("loavy.cornerStyle", cornerStyle);
    localStorage.setItem("loavy.backgroundStyle", backgroundStyle);
    localStorage.setItem("loavy.highContrast", String(highContrast));
    localStorage.setItem("loavy.showTrackFormat", String(showTrackFormat));
  }, [theme, accent, density, cardStyle, playerStyle, fontScale, showCovers, reduceMotion, cornerStyle, backgroundStyle, highContrast, showTrackFormat]);

  useEffect(() => {
    setLoading(true);
    Promise.all([refreshLibrary(), api.getScanState(), api.getSetting("backgroundMode")])
      .then(([initialTracks, scanState, savedBackgroundMode]) => {
        audioEngine.restoreSession(initialTracks);
        sessionRestoredRef.current = true;
        setScanning(scanState.running);
        setBackgroundMode(savedBackgroundMode === "true");
      })
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setLoading(false));
  }, [refreshLibrary]);

  useEffect(() => {
    function handleRoomStatus(event: Event) {
      const detail = (event as CustomEvent<{
        hostRunning: boolean;
        client: { connected: boolean; allowGuestControl: boolean; host?: string | null; port?: number | null };
      }>).detail;
      if (!detail) return;
      setRoomHostRunning(detail.hostRunning);
      audioEngine.setTransitionBlocked(detail.hostRunning || detail.client.connected);
      // The host may play Spotify in a Jam (listeners follow in their own
      // Spotify, or on YouTube Music); listeners can't start it themselves.
      spotify.setRoomBlocked(detail.client.connected);
      spotify.setRoomHosting(detail.hostRunning);
      roomClientStatusRef.current = detail.client;
      audioEngine.setLocalControlBlocked(detail.client.connected && !detail.client.allowGuestControl, () => {
        setError(t("The host does not allow guests to change songs."));
      });
    }

    window.addEventListener("loavy:room-status", handleRoomStatus);
    return () => {
      window.removeEventListener("loavy:room-status", handleRoomStatus);
      audioEngine.setLocalControlBlocked(false);
      audioEngine.setTransitionBlocked(false);
      spotify.setRoomBlocked(false);
      spotify.setRoomHosting(false);
    };
  }, []);

  useEffect(() => {
    function handleLocalPlaybackChanged(event: Event) {
      const detail = (event as CustomEvent<RoomPlaybackState>).detail;
      const client = roomClientStatusRef.current;
      if (!client.connected) return;
      if (!client.allowGuestControl) {
        setError(t("The host does not allow guests to change songs."));
        return;
      }
      const current = audioEngine.snapshot().current;
      // YouTube Music songs travel as a song ID: everyone fetches it from
      // YouTube, so nothing has to be uploaded to the host.
      const send = current && !isYtMusicTrack(current) && !/^https?:\/\//i.test(current.path)
        ? api.sendGuestTrack(detail, current.path)
        : api.sendGuestPlaybackState(detail);
      send.catch((err) => setError(String(err)));
    }

    window.addEventListener("loavy:local-playback-changed", handleLocalPlaybackChanged);
    return () => window.removeEventListener("loavy:local-playback-changed", handleLocalPlaybackChanged);
  }, []);

  useEffect(() => {
    let disposed = false;
    let syncRevision = 0;
    let disconnectReason: string | null = null;

    async function hostStreamTrack(playback: RoomPlaybackState): Promise<Track | null> {
      let client = roomClientStatusRef.current;
      if (!client.host || !client.port) {
        const status = await api.getRoomClientStatus();
        client = { connected: status.connected, allowGuestControl: status.allowGuestControl, host: status.host || null, port: status.port || null };
        roomClientStatusRef.current = client;
        audioEngine.setLocalControlBlocked(client.connected && !client.allowGuestControl);
      }
      if (!playback.streamPath || !client.host || !client.port) return null;
      const host = client.host.includes(":") ? `[${client.host}]` : client.host;
      return streamTrackFromPlayback(playback, `http://${host}:${client.port}${playback.streamPath}`);
    }

    async function syncToRoomPlayback(incoming: RoomPlaybackState, receivedTrack?: Track) {
      if (disposed) return;
      const revision = ++syncRevision;
      const receivedAt = Date.now();
      let playback = incoming;
      const stale = () => disposed || revision !== syncRevision;
      try {
        // Spotify: follow along in this listener's own Spotify when it can
        // play there, otherwise play the same song from YouTube Music.
        if (playback.source === "spotify" && playback.spotifyUri && !receivedTrack) {
          const followed = await spotify.syncFromRoom({ uri: playback.spotifyUri, positionMs: playback.positionMs + (playback.playing ? Date.now() - receivedAt : 0), playing: playback.playing });
          if (stale()) return;
          if (followed) { setError(null); return; }
          const videoId = await youtubeMatch(playback);
          if (stale()) return;
          if (!videoId) {
            setError(t("The host is playing “{0}” on Spotify. Connect Spotify in Loavy (Premium) to listen along.", playback.title || t("a song")));
            return;
          }
          playback = { ...playback, source: "ytmusic", videoId, streamPath: null };
        } else {
          spotify.leaveRoomSync();
        }

        const current = audioEngine.snapshot().current;
        let track: Track | null = receivedTrack ?? null;
        if (!track && playback.source === "ytmusic" && playback.videoId) {
          if (current && isYtMusicTrack(current) && ytVideoId(current) === playback.videoId) {
            track = current;
          } else {
            // Fetch the song from YouTube first (fast, and spares the host's
            // upload); the host's copy is the fallback.
            try {
              await resolveYtStream(playback.videoId);
              track = ytTrack(songFromPlayback(playback, playback.videoId));
            } catch (err) {
              if (stale()) return;
              track = await hostStreamTrack(playback);
              if (!track) throw err;
            }
            if (stale()) return;
          }
        }
        track = track
          || (current && trackMatchesPlayback(current, playback) ? current : null)
          || await api.findRoomPlaybackTrack(playback);
        if (stale()) return;
        if (!track) {
          track = await hostStreamTrack(playback);
          if (stale()) return;
          if (!track) {
            setError(t("Room sync could not find \"{0}\" in your local library, and the host did not provide a stream.", playback.title || "the current track"));
            return;
          }
        }
        setError(null);
        const late = playback.playing ? Date.now() - receivedAt : 0;
        await audioEngine.syncToRoomPlayback(track, { ...playback, positionMs: playback.positionMs + late });
      } catch (err) {
        if (!disposed && revision === syncRevision) setError(String(err));
      }
    }

    const unsubs = Promise.all([
      listen<RoomPlaybackState>("room://playback-state", (event) => void syncToRoomPlayback(event.payload)),
      listen<RoomPlaybackState>("room://guest-playback-state", (event) => void syncToRoomPlayback(event.payload)),
      listen<RoomGuestTrack>("room://guest-track-received", (event) => {
        void syncToRoomPlayback(
          event.payload.playback,
          receivedGuestTrack(event.payload.playback, event.payload.path)
        );
      }),
      listen("room://guest-scan-request", () => {
        api.startLibraryScan().catch((err) => setError(String(err)));
      }),
      listen<string>("room://kicked", (event) => {
        if (!disposed) {
          disconnectReason = event.payload || t("The host removed you from the Jam.");
          setError(disconnectReason);
        }
      }),
      listen<string>("room://error", (event) => {
        if (!disposed) {
          setError(event.payload || t("Room error."));
        }
      }),
      listen("room://disconnected", () => {
        if (!disposed) {
          syncRevision++;
          setError(disconnectReason || t("Jam connection was lost. Rejoin to sync playback again."));
          disconnectReason = null;
          roomClientStatusRef.current = { connected: false, allowGuestControl: false, host: null, port: null };
          audioEngine.setLocalControlBlocked(false);
        }
      })
    ]);

    return () => {
      disposed = true;
      unsubs.then((callbacks) => callbacks.forEach((unlisten) => unlisten())).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (!roomHostRunning) return;
    let disposed = false;
    let timer = 0;
    let lastSignature = "";
    let broadcasting = false;
    let pendingBroadcast = false;
    async function broadcast() {
      if (disposed) return;
      if (broadcasting) { pendingBroadcast = true; return; }
      window.clearTimeout(timer);
      broadcasting = true;
      const playback = hostPlayback(audioEngine.snapshot());
      if (playback) {
        const signature = playbackSignature(playback);
        if (signature !== lastSignature) {
          try {
            await api.broadcastRoomPlaybackState(playback);
            lastSignature = signature;
          } catch {
            // Room sync is best-effort; the Room panel shows explicit server errors.
          }
        }
      }
      broadcasting = false;
      if (!disposed) timer = window.setTimeout(() => void broadcast(), pendingBroadcast ? 0 : 2_000);
      pendingBroadcast = false;
    }
    function onPlaybackChange() {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void broadcast(), 40);
    }
    window.addEventListener("loavy:local-playback-changed", onPlaybackChange);
    // Spotify changes (another song, pause) reach listeners right away too.
    let lastSpotify = "";
    const unsubscribeSpotify = spotify.subscribe(() => {
      const sp = spotify.get();
      const key = `${sp.active}:${sp.playback?.item?.uri}:${sp.playback?.is_playing}:${sp.playback?.progress_ms}`;
      if (key === lastSpotify) return;
      lastSpotify = key;
      onPlaybackChange();
    });
    void broadcast();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      unsubscribeSpotify();
      window.removeEventListener("loavy:local-playback-changed", onPlaybackChange);
    };
  }, [roomHostRunning]);

  useEffect(() => {
    let disposed = false;
    const unsubs = Promise.all([
      listen<ScanProgress>("library://scan-progress", (event) => {
        if (!disposed) {
          setScanProgress(event.payload);
          setScanning(event.payload.running);
        }
      }),
      listen<ScanProgress>("library://scan-finished", (event) => {
        if (!disposed) {
          setScanProgress(event.payload);
          setScanning(false);
          setScanSummary({
            foldersScanned: event.payload.foldersScanned,
            filesSeen: event.payload.filesSeen,
            tracksAddedOrUpdated: event.payload.tracksAddedOrUpdated,
            tracksRemoved: event.payload.tracksRemoved,
            errors: event.payload.errors
          });
          refreshLibrary().catch((err) => setError(String(err)));
        }
      }),
      listen<string>("library://scan-error", (event) => {
        if (!disposed) {
          setScanning(false);
          setError(event.payload);
        }
      })
    ]);
    return () => {
      disposed = true;
      unsubs.then((callbacks) => callbacks.forEach((unlisten) => unlisten())).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    function handleFavoriteChanged(event: Event) {
      const detail = (event as CustomEvent<{ trackId: number; favorite: boolean }>).detail;
      setTracks((currentTracks) =>
        currentTracks.map((track) =>
          track.id === detail.trackId ? { ...track, favorite: detail.favorite } : track
        )
      );
    }

    window.addEventListener("loavy:favorite-changed", handleFavoriteChanged);
    return () => window.removeEventListener("loavy:favorite-changed", handleFavoriteChanged);
  }, []);

  useEffect(() => {
    let disposed = false;
    const refresh = () => {
      if (libraryRefreshTimerRef.current !== null) window.clearTimeout(libraryRefreshTimerRef.current);
      libraryRefreshTimerRef.current = window.setTimeout(() => {
        libraryRefreshTimerRef.current = null;
        refreshLibrary().catch((err) => !disposed && setError(errorMessage(err)));
      }, 80);
    };
    const unlisten = listen<{ kind: string }>("library://changed", (event) => {
      // markTrackPlayed already updates the returned statistics locally.
      if (event.payload.kind !== "track-played") refresh();
    });
    return () => {
      disposed = true;
      if (libraryRefreshTimerRef.current !== null) window.clearTimeout(libraryRefreshTimerRef.current);
      unlisten.then((callback) => callback()).catch(() => undefined);
    };
  }, [refreshLibrary]);

  useEffect(() => {
    function handleTrackStarted(event: Event) {
      const { trackId } = (event as CustomEvent<{ trackId: number }>).detail;
      if (trackId <= 0) return;
      api.markTrackPlayed(trackId)
        .then((stats) => {
          setTracks((current) => current.map((track) => track.id === stats.trackId
            ? { ...track, lastPlayedAt: stats.lastPlayedAt, playCount: stats.playCount }
            : track));
        })
        .catch(() => undefined);
    }
    window.addEventListener("loavy:track-started", handleTrackStarted);
    function handlePlaybackError(event: Event) {
      const detail = (event as CustomEvent<{ message: string }>).detail;
      if (detail?.message) setError(detail.message);
    }
    window.addEventListener("loavy:playback-error", handlePlaybackError);
    return () => {
      window.removeEventListener("loavy:track-started", handleTrackStarted);
      window.removeEventListener("loavy:playback-error", handlePlaybackError);
    };
  }, []);

  useEffect(() => {
    const unlisten = listen("app://backgrounding", () => audioEngine.flushSession());
    return () => { unlisten.then((callback) => callback()).catch(() => undefined); };
  }, []);

  // Tell the listener when a download finishes while they're elsewhere in the app.
  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;
  useEffect(() => {
    const unlisten = listen<DownloadResult>("download://completed", (event) => {
      if (activeViewRef.current === "downloader") return;
      const { downloadedCount, skippedCount = 0, failedCount } = event.payload;
      const saved = downloadedCount > 0 ? t("{0} {1} downloaded", downloadedCount, downloadedCount === 1 ? t("song") : t("songs")) : skippedCount > 0 ? t("Already downloaded") : t("Download finished");
      notify(`${saved}${failedCount > 0 ? t(", {0} couldn't be found", failedCount) : ""}.`, "success");
    });
    return () => { unlisten.then((callback) => callback()).catch(() => undefined); };
  }, [notify]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    function isTyping(target: EventTarget | null) {
      return target instanceof Element && Boolean(
        target.closest("input, textarea, select, [contenteditable='true']")
      );
    }
    function hasOwnKeyboardAction(target: EventTarget | null) {
      return target instanceof Element && Boolean(target.closest([
        "button",
        "a[href]",
        "summary",
        "[role='button']",
        "[role='menuitem']",
        "[role='option']",
        "[role='switch']",
        "[role='slider']",
        "[role='row'][tabindex]",
        "[tabindex]:not([tabindex='-1'])"
      ].join(", ")));
    }
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented
        || isTyping(event.target)
        || document.querySelector("[role='dialog'][aria-modal='true'], [role='menu']")
      ) return;

      if (event.ctrlKey && !event.shiftKey && event.key.toLocaleLowerCase() === "l") {
        event.preventDefault();
        setActiveView("songs");
        window.requestAnimationFrame(() => searchInputRef.current?.focus());
        return;
      }
      if (event.code === "Space" && !event.ctrlKey && !event.altKey && !event.metaKey) {
        if (hasOwnKeyboardAction(event.target)) return;
        event.preventDefault();
        void audioEngine.toggle();
      } else if (event.ctrlKey && event.key === "ArrowRight") {
        event.preventDefault();
        void audioEngine.next();
      } else if (event.ctrlKey && event.key === "ArrowLeft") {
        event.preventDefault();
        void audioEngine.previous();
      } else if (event.ctrlKey && event.shiftKey && event.key.toLocaleLowerCase() === "f") {
        event.preventDefault();
        const current = audioEngine.snapshot().current;
        if (!current || current.id <= 0) return;
        void toggleAudioTrackFavorite(current.id).catch((err) => setError(errorMessage(err)));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const filteredTracks = useMemo(() => {
    let nextTracks = tracks;
    const search = deferredQuery.trim().toLocaleLowerCase();
    if (search) {
      nextTracks = nextTracks.filter((track) => [
        displayTrackTitle(track),
        displayArtist(track.artist),
        displayAlbum(track.album),
        track.genre || "",
        track.fileName
      ].some((value) => value.toLocaleLowerCase().includes(search)));
    }
    if (collectionFilter?.type === "album") {
      nextTracks = nextTracks.filter((track) => (track.album || t("Unknown Album")) === collectionFilter.value);
    }
    if (collectionFilter?.type === "artist") {
      nextTracks = nextTracks.filter((track) => displayArtist(track.artist) === collectionFilter.value);
    }
    if (activeView === "favorites") return nextTracks.filter((track) => track.favorite);
    if (activeView === "recent") return nextTracks.filter((track) => track.lastPlayedAt).sort((a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0));
    return nextTracks;
  }, [activeView, collectionFilter, deferredQuery, tracks]);

  async function addFolder() {
    setError(null);
    await api.selectMusicFolder();
    await refreshLibrary();
  }

  async function removeFolder(folderId: number) {
    setError(null);
    await api.removeMusicFolder(folderId);
    await refreshLibrary();
  }

  async function scan() {
    setScanning(true);
    setError(null);
    try {
      const client = roomClientStatusRef.current;
      if (client.connected && client.allowGuestControl) {
        await api.requestHostScan();
      }
      await api.startLibraryScan();
    } catch (err) {
      setError(String(err));
      setScanning(false);
    }
  }

  async function cancelScan() {
    try {
      await api.cancelLibraryScan();
      setScanProgress((progress) => progress ? { ...progress, cancelled: true } : progress);
    } catch (err) {
      setError(String(err));
    } finally {
    }
  }

  async function changeTheme(nextTheme: string) {
    setTheme(nextTheme);
    await api.setSetting("theme", nextTheme);
  }

  async function changeAccent(nextAccent: string) {
    setAccent(nextAccent);
    await api.setSetting("accent", nextAccent);
  }

  async function changeDensity(nextDensity: string) {
    setDensity(nextDensity);
    await api.setSetting("density", nextDensity);
  }

  async function changeCardStyle(nextCardStyle: string) {
    setCardStyle(nextCardStyle);
    await api.setSetting("cardStyle", nextCardStyle);
  }

  async function changePlayerStyle(nextPlayerStyle: string) {
    setPlayerStyle(nextPlayerStyle);
    await api.setSetting("playerStyle", nextPlayerStyle);
  }

  async function changeFontScale(nextFontScale: string) {
    setFontScale(nextFontScale);
    await api.setSetting("fontScale", nextFontScale);
  }

  async function changeShowCovers(enabled: boolean) {
    setShowCovers(enabled);
    await api.setSetting("showCovers", String(enabled));
  }

  async function changeReduceMotion(enabled: boolean) {
    setReduceMotion(enabled);
    await api.setSetting("reduceMotion", String(enabled));
  }

  async function changeAppearanceSetting(key: string, value: string, apply: (value: string) => void) {
    apply(value);
    await api.setSetting(key, value);
  }

  async function changeOfflineMode(enabled: boolean) {
    setOfflineMode(enabled);
    localStorage.setItem("loavy.offlineMode", String(enabled));
    await api.setSetting("offlineMode", String(enabled));
  }

  async function changeBackgroundMode(enabled: boolean) {
    try {
      await api.setBackgroundMode(enabled);
      setBackgroundMode(enabled);
    } catch (err) {
      setError(String(err));
    }
  }

  const title = {
    home: t("Home"),
    stats: t("Listening stats"),
    spotify: t("Spotify"),
    ytmusic: t("YouTube Music"),
    songs: t("Songs"),
    albums: t("Albums"),
    artists: t("Artists"),
    playlists: t("Playlists"),
    folders: t("Folders"),
    folderQueue: t("Folder Queue"),
    recent: t("Recently Played"),
    favorites: t("Favorites"),
    room: t("Room"),
    downloader: t("Downloader"),
    settings: t("Settings")
  }[activeView];

  function renderView() {
    if (loading) return <section className="emptyState"><h2>{t("Loading library")}</h2><p>{t("Preparing the local database.")}</p></section>;
    if (activeView === "home") return <HomeView tracks={tracks} albums={albums} onNavigate={setActiveView} />;
    if (activeView === "stats") return <StatsView tracks={tracks} />;
    if (activeView === "spotify") return <SpotifyView />;
    if (activeView === "ytmusic") return <YouTubeMusicView offline={offlineMode} />;
    if (activeView === "albums") {
      return (
        <AlbumsView
          albums={albums.filter((album) => !deferredQuery.trim() || `${album.title} ${album.artist || ""}`.toLocaleLowerCase().includes(deferredQuery.trim().toLocaleLowerCase()))}
          searching={Boolean(deferredQuery.trim())}
          onOpenAlbum={(album) => openAlbum(album.title || t("Unknown Album"))}
        />
      );
    }
    if (activeView === "artists") {
      return (
        <ArtistsView
          tracks={tracks}
          artists={artists.filter((artist) => !deferredQuery.trim() || artist.name.toLocaleLowerCase().includes(deferredQuery.trim().toLocaleLowerCase()))}
          searching={Boolean(deferredQuery.trim())}
          onOpenArtist={(artist) => openArtist(artist.name)}
        />
      );
    }
    if (activeView === "settings") {
      return (
        <SettingsView
          folders={folders}
          fetchers={fetchers}
          scanning={scanning}
          scanSummary={scanSummary}
          scanProgress={scanProgress}
          theme={theme}
          accent={accent}
          density={density}
          cardStyle={cardStyle}
          playerStyle={playerStyle}
          offlineMode={offlineMode}
          backgroundMode={backgroundMode}
          fontScale={fontScale}
          showCovers={showCovers}
          reduceMotion={reduceMotion}
          cornerStyle={cornerStyle}
          backgroundStyle={backgroundStyle}
          highContrast={highContrast}
          glass={glass && glassAvailable}
          glassAvailable={glassAvailable}
          glassOpacity={glassOpacity}
          onGlassChange={setGlass}
          onGlassOpacityChange={setGlassOpacity}
          showTrackFormat={showTrackFormat}
          onAddFolder={addFolder}
          onRemoveFolder={removeFolder}
          onScan={scan}
          onCancelScan={cancelScan}
          onThemeChange={changeTheme}
          onAccentChange={changeAccent}
          onDensityChange={changeDensity}
          onCardStyleChange={changeCardStyle}
          onPlayerStyleChange={changePlayerStyle}
          onFontScaleChange={changeFontScale}
          onShowCoversChange={changeShowCovers}
          onReduceMotionChange={changeReduceMotion}
          onCornerStyleChange={(value) => void changeAppearanceSetting("cornerStyle", value, setCornerStyle)}
          onBackgroundStyleChange={(value) => void changeAppearanceSetting("backgroundStyle", value, setBackgroundStyle)}
          onHighContrastChange={(enabled) => void changeAppearanceSetting("highContrast", String(enabled), (value) => setHighContrast(value === "true"))}
          onShowTrackFormatChange={(enabled) => void changeAppearanceSetting("showTrackFormat", String(enabled), (value) => setShowTrackFormat(value === "true"))}
          onOfflineModeChange={changeOfflineMode}
          onBackgroundModeChange={changeBackgroundMode}
          onApiKeyChange={(provider, key) => void api.setApiKey(provider, key)}
        />
      );
    }
    if (activeView === "room") return null;
    if (activeView === "playlists") return <UserPlaylistsView tracks={tracks} onOpenFolders={() => setActiveView("folders")} />;
    if (activeView === "folders") return <FoldersView folders={folders} tracks={tracks} onOpenSettings={() => setActiveView("settings")} />;
    if (activeView === "folderQueue") return <FolderQueueView tracks={tracks} />;
    return (
      <SongsView
        tracks={filteredTracks}
        title={title}
        onOpenSettings={() => setActiveView("settings")}
        pinned={collectionFilter?.type === "album" && pins.some((pin) => pin.kind === "album" && pin.key === collectionFilter.value)}
        onTogglePin={collectionFilter?.type === "album" ? () => toggleAlbumPin(collectionFilter.value) : undefined}
        collectionFilter={collectionFilter}
        onClearCollectionFilter={() => setCollectionFilter(null)}
        emptyKind={activeView === "favorites" ? "favorites" : activeView === "recent" ? "recent" : deferredQuery ? "search" : "library"}
      />
    );
  }

  function selectView(view: ViewKey) {
    setActiveView(view);
  }

  function toggleAlbumPin(title: string) {
    const album = albums.find((item) => item.title === title);
    pinStore.toggle({ kind: "album", key: title, title, subtitle: album?.artist || null, cover: album?.coverPath || null });
  }

  function openPin(pin: Pin) {
    const route = navigation.current();
    if (pin.kind === "album") openAlbum(pin.key);
    else if (pin.kind === "playlist") navigation.navigate({ ...route, view: "playlists", playlist: pin.key, collection: null, folder: null });
    else if (pin.kind === "ytplaylist") navigation.navigate({ ...route, view: "ytmusic", playlist: pin.key, collection: null, folder: null });
    else if (pin.kind === "ytsong" && pin.song) startYtRadio(pin.song);
    else if (pin.kind === "song") {
      const track = tracks.find((item) => String(item.id) === pin.key);
      if (track) void audioEngine.playTrack(track, [track], 0);
      else notify(t("“{0}” is no longer in your library.", pin.title), "error");
    }
  }

  const libraryActions = useMemo(() => ({
    refreshLibrary: async () => { await refreshLibrary(); },
    openArtist,
    openAlbum,
    notify
  }), [notify, openAlbum, openArtist, refreshLibrary]);
  const showInspector = wideLayout && inspectorMode !== "closed" && activeView !== "spotify";
  const navigationCounts = useMemo(() => ({ songs: tracks.length, albums: albums.length, artists: artists.length, favorites: tracks.filter(track => track.favorite).length }), [tracks, albums.length, artists.length]);

  return (
    <LibraryActionsProvider value={libraryActions}>
    <div className={`appShell desktopShell${showInspector ? " inspectorOpen" : ""}`} data-sidebar={compactSidebar ? "compact" : "expanded"}>
      <AppAtmosphere />
        <header className="topBar shellToolbar" data-tauri-drag-region>
          <div className="toolbarBrand" data-tauri-drag-region><AudioLines size={21} /><span>{t("loavy")}</span><small>{t("PLAYER")}</small></div>
          <div className="titleGroup">
            <div className="navigationButtons">
              <button className="iconButton" onClick={() => navigation.back()} disabled={!nav.canBack} aria-label={t("Go back")} title={t("Back (mouse back button or Alt+Left)")}><ArrowLeft size={17} /></button>
              <button className="iconButton" onClick={() => navigation.forward()} disabled={!nav.canForward} aria-label={t("Go forward")} title={t("Forward (mouse forward button or Alt+Right)")}><ArrowRight size={17} /></button>
            </div>
            <button className="iconButton" onClick={() => setCompactSidebar(!compactSidebar)} title={t("Toggle sidebar")} aria-label={t("Toggle sidebar")} aria-expanded={!compactSidebar}>
              <SidebarIcon size={18} />
            </button>
            <div className="topBarLocation">
              <h1>{title}</h1>
              {offlineMode && <span className="connectionBadge">{t("Offline")}</span>}
            </div>
          </div>
          <div className="topBarSearch">
            <button className="quickScanButton" onClick={() => void scan()} disabled={scanning} title={scanning ? t("Scanning library") : t("Quick scan library")} aria-label={scanning ? t("Scanning library") : t("Quick scan library")}>
              <RefreshCw size={17} className={scanning ? "spin" : ""} />
            </button>
            <div className="searchBox">
              <Search size={17} />
              <input ref={searchInputRef} value={query} onChange={(event) => { setQuery(event.target.value); if (activeView === "home") setActiveView("songs"); }} placeholder={t("Search your library")} aria-label={t("Search library")} />
              {query ? <button className="searchClear" onClick={() => setQuery("")} aria-label={t("Clear search")}><X size={14} /></button> : <kbd>{t("Ctrl L")}</kbd>}
            </div>
          </div>
          <div className="toolbarPanels" hidden={activeView === "spotify"}>
            <button className={inspectorMode === "lyrics" ? "iconButton active" : "iconButton"} onClick={() => setInspectorMode((mode) => mode === "lyrics" ? "closed" : "lyrics")} title={t("Lyrics panel")} aria-label={t("Toggle lyrics panel")} aria-pressed={inspectorMode === "lyrics"}><Quote size={17} /></button>
            <button className={inspectorMode !== "closed" ? "iconButton active" : "iconButton"} onClick={() => setInspectorMode((mode) => mode === "closed" ? "queue" : "closed")} title={t("Listening panel")} aria-label={t("Toggle listening panel")} aria-expanded={inspectorMode !== "closed"}><PanelRight size={18} /></button>
          </div>
          <WindowControls />
        </header>
      <Sidebar active={activeView} onSelect={selectView} compact={compactSidebar} albums={albums} currentAlbum={collectionFilter?.type === "album" ? collectionFilter.value : null} currentPlaylist={nav.route.playlist} onOpenAlbum={openAlbum} onOpenPin={openPin} onSearch={focusSearch} counts={navigationCounts} />
      <main className="mainPane">
        {error && <div className="errorBanner" role="alert"><span>{error}</span><button onClick={() => setError(null)} aria-label={t("Dismiss error")}><X size={16} /></button></div>}
        <div className="contentArea">
          <RouteStage routeKey={JSON.stringify([nav.route, deferredQuery, loading])}>
          <div className="persistentViewHost" hidden={activeView !== "room"}><RoomView onError={setError} /></div>
          <div className="persistentViewHost" hidden={activeView !== "downloader"}>
            <DownloaderView
              onDownloadMedia={api.downloadMedia}
              onGetStatus={api.getDownloaderStatus}
              onRepairTools={api.repairDownloaderTools}
              onCancel={api.cancelMediaDownload}
              onSelectFolder={api.selectDownloadFolder}
              onRevealDownload={api.revealDownload}
            />
          </div>
          {activeView !== "downloader" && renderView()}
          </RouteStage>
        </div>
      </main>
      {showInspector && <ListeningPanel mode={inspectorMode} onModeChange={setInspectorMode} />}
      <PlayerBar onQueueToggle={toggleQueue} queueOpen={wideLayout ? inspectorMode === "queue" : queueModalOpen} onLyricsToggle={wideLayout ? () => setInspectorMode((mode) => mode === "lyrics" ? "closed" : "lyrics") : undefined} lyricsOpen={wideLayout && inspectorMode === "lyrics"} libraryTracks={tracks} />
      {queueModalOpen && <QueuePanel onClose={() => setQueueModalOpen(false)} />}
      {notice && <div className={`toastNotice ${notice.tone}`} role="status"><CheckCircle2 size={17} /><span>{notice.message}</span><button onClick={() => setNotice(null)} aria-label={t("Dismiss notification")}><X size={15} /></button></div>}
    </div>
    </LibraryActionsProvider>
  );
}

export default App;

function AppAtmosphere() {
  const cover = useAudioSelector((state) => state.current?.coverPath);
  return <div className={`appAtmosphere${cover ? " hasArtwork" : ""}`} aria-hidden="true" style={cover ? { backgroundImage: `url(${JSON.stringify(mediaSrc(cover))})` } : undefined} />;
}
