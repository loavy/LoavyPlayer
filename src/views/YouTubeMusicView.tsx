import { ArrowLeft, AudioLines, Download, House, KeyRound, Link2, ListEnd, ListStart, LoaderCircle, LogOut, Pause, Pin, Play, RefreshCw, RotateCcw, Search, Shuffle, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { audioEngine } from "../lib/audioEngine";
import { formatDuration } from "../lib/format";
import { t, tMessage } from "../lib/i18n";
import { errorMessage, useLibraryActions } from "../lib/LibraryContext";
import { navigation, useNavigation } from "../lib/navigation";
import { pinStore, usePins } from "../lib/pins";
import { useAudioSelector } from "../lib/useAudio";
import { startYtRadio } from "../lib/ytRadio";
import {
  YT_BROWSERS, YT_TOKEN_SOURCE, YT_WEB_SOURCE, accountBrowser, cachedYtPlaylist, cancelHoverPrefetch, isBrowserSource, forgetPlaylist, isYtMusicTrack, loadYtPlaylist, playlistIdFromText, prefetchOnHover, radioEnabled,
  recentYtSongs, savePlaylist, savedPlaylists, setAccountBrowser, setRadioEnabled, storeLibrary, storedLibrary, ytMusicApi, ytMusicUrl,
  ytPlaylistUrl, ytTrack, ytVideoId, type YtLibrary
} from "../lib/ytmusic";
import { api } from "../lib/api";
import { language } from "../lib/i18n";
import { Cover } from "../components/Cover";
import { SegmentedTabs } from "../components/SegmentedTabs";
import { Switch } from "../components/Switch";
import { listen } from "@tauri-apps/api/event";
import type { YtMusicCard, YtMusicPage, YtMusicPlaylist, YtMusicPlaylistDetail, YtMusicShelf, YtMusicTrack } from "../types";

const SUGGESTIONS = ["Lo-fi", "Pop", "Rock", "Funk", "Sertanejo", "MPB", "Rap", "Jazz", "Indie", "K-pop"];

type Results = { query: string; songs: YtMusicTrack[] };
type Tab = "home" | "search" | "library" | "signin";

/** Remembered while the app is open. */
let lastResults: Results | null = null;
let lastTab: Tab = "home";
/** The home page, kept while the app is open (refreshed after half an hour). */
let homeCache: { source: string | null; page: YtMusicPage; at: number } | null = null;
const HOME_FRESH_MS = 30 * 60_000;
/** Artist pages already opened. */
const artistCache = new Map<string, YtMusicPage>();
/** Titles and covers of pages opened from a card, shown while they load. */
const summaries = new Map<string, { title: string; thumbnail: string | null }>();
/** Playlists opened from a pasted link (these are listed under "Opened from links"). */
const linkOpened = new Set<string>();

/** The account Loavy is signed in with for YouTube Music, if any. */
function signedInSource() {
  return storedLibrary()?.browser ?? null;
}

function downloadLinks(links: string[], cookiesFromBrowser?: string | null) {
  window.dispatchEvent(new CustomEvent("loavy:download-links", { detail: { links, cookiesFromBrowser: cookiesFromBrowser || null } }));
}

function useYtPlayback() {
  return useAudioSelector((state) => ({
    videoId: state.current && isYtMusicTrack(state.current) ? ytVideoId(state.current) : "",
    playing: state.playing,
    preparing: state.preparing,
    blocked: state.localControlBlocked,
    key: state.playlistKey
  }), (left, right) => left.videoId === right.videoId && left.playing === right.playing && left.preparing === right.preparing && left.blocked === right.blocked && left.key === right.key);
}

export function YouTubeMusicView({ offline }: { offline: boolean }) {
  const route = useNavigation().route;
  const [tab, setTab] = useState<Tab>(lastTab);
  const playlistId = route.view === "ytmusic" ? route.playlist : null;

  function changeTab(next: Tab) {
    lastTab = next;
    setTab(next);
  }

  if (playlistId?.startsWith("artist:")) return <YtArtistPage key={playlistId} id={playlistId.slice(7)} offline={offline} />;
  if (playlistId) return <YtPlaylistPage key={playlistId} id={playlistId} offline={offline} />;

  return (
    <section className="songStack ytView" aria-label={t("YouTube Music")}>
      <header className="libraryHero ytHero">
        <div className="libraryHeroCopy">
          <h2>{t("YouTube Music")}</h2>
          <p className="libraryDescription">{t("Search any song and play it right here, with lyrics and no ads.")}</p>
        </div>
      </header>
      <SegmentedTabs
        className="ytTabs"
        label={t("YouTube Music")}
        value={tab}
        onChange={changeTab}
        panelId="ytmusic-panel"
        options={[
          { value: "home", label: t("Home"), icon: <House size={14} /> },
          { value: "search", label: t("Search"), icon: <Search size={14} /> },
          { value: "library", label: t("Your playlists"), icon: <AudioLines size={14} /> },
          { value: "signin", label: t("Sign in"), icon: <KeyRound size={14} /> }
        ]}
      />
      {offline && <div className="ytNotice" role="status">{t("Offline mode is on. Turn it off in Settings to use YouTube Music.")}</div>}
      <div id="ytmusic-panel" role="tabpanel" className="ytPanel">
        {tab === "home" && <HomePane offline={offline} onSignIn={() => changeTab("signin")} />}
        {tab === "search" && <SearchPane offline={offline} />}
        {tab === "library" && <LibraryPane offline={offline} onSignIn={() => changeTab("signin")} />}
        {tab === "signin" && <SignInPane offline={offline} onSignedIn={() => changeTab("home")} />}
      </div>
    </section>
  );
}

function SearchPane({ offline }: { offline: boolean }) {
  const [query, setQuery] = useState(lastResults?.query ?? "");
  const [results, setResults] = useState<Results | null>(lastResults);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [radio, setRadio] = useState(radioEnabled);
  const [recent, setRecent] = useState(recentYtSongs);
  const generation = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const playing = useYtPlayback();

  useEffect(() => {
    const refresh = () => setRecent(recentYtSongs());
    window.addEventListener("loavy:ytmusic-recent", refresh);
    return () => window.removeEventListener("loavy:ytmusic-recent", refresh);
  }, []);

  useEffect(() => {
    if (!lastResults) inputRef.current?.focus();
  }, []);

  async function search(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    const revision = ++generation.current;
    setQuery(trimmed);
    setSearching(true);
    setError(null);
    try {
      const songs = await ytMusicApi.search(trimmed);
      if (revision !== generation.current) return;
      lastResults = { query: trimmed, songs };
      setResults(lastResults);
    } catch (searchError) {
      if (revision === generation.current) setError(tMessage(errorMessage(searchError)));
    } finally {
      if (revision === generation.current) setSearching(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void search(query);
  }

  function clear() {
    generation.current += 1;
    lastResults = null;
    setQuery("");
    setResults(null);
    setSearching(false);
    setError(null);
    inputRef.current?.focus();
  }

  function play(list: YtMusicTrack[], index: number) {
    const song = list[index];
    if (!song) return;
    if (song.videoId === playing.videoId && !playing.preparing) {
      void audioEngine.toggle();
      return;
    }
    if (radio) {
      startYtRadio(song);
      return;
    }
    const queue = list.map(ytTrack);
    void audioEngine.playTrack(queue[index], queue, index, `ytmusic:list:${results?.query ?? "recent"}`);
  }

  function changeRadio(enabled: boolean) {
    setRadio(enabled);
    setRadioEnabled(enabled);
  }

  const list = results?.songs ?? [];
  const showing = results ? list : recent;

  return (
    <>
      <form className="ytSearch" role="search" onSubmit={submit}>
        <Search size={18} aria-hidden="true" />
        <input ref={inputRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Songs, artists or albums")} aria-label={t("Search YouTube Music")} maxLength={200} disabled={offline} />
        {query && <button type="button" className="iconButton" onClick={clear} aria-label={t("Clear search")}><X size={15} /></button>}
        <button type="submit" className="primaryAction" disabled={offline || searching || !query.trim()}>{searching ? <LoaderCircle className="spin" size={16} /> : <Search size={16} />}{t("Search")}</button>
      </form>

      <div className="ytOptions">
        <label className="ytRadio">
          <Switch checked={radio} onChange={changeRadio} label={t("Keep playing similar songs")} />
          <span><strong>{t("Keep playing similar songs")}</strong><small>{t("After the song you pick, YouTube Music's radio keeps the music going.")}</small></span>
        </label>
      </div>

      {error && <div className="ytNotice error" role="alert"><span>{error}</span><button className="secondaryAction" onClick={() => void search(query)}><RotateCcw size={14} />{t("Try again")}</button></div>}

      {searching && !results ? (
        <div className="ytStatus" role="status"><LoaderCircle className="spin" size={20} /><span>{t("Searching YouTube Music…")}</span></div>
      ) : results && !list.length && !searching ? (
        <div className="ytEmpty"><h3>{t("Nothing found for “{0}”", results.query)}</h3><p>{t("Try another spelling, or the artist's name.")}</p></div>
      ) : showing.length ? (
        <section className="ytResults" aria-busy={searching}>
          <header className="ytResultsHeader">
            <h3>{results ? t("Songs") : t("Played recently")}</h3>
            {results && <span>{t("{0} results", list.length)}</span>}
          </header>
          <SongRows songs={showing} onPlay={(index) => play(showing, index)} />
        </section>
      ) : (
        <div className="ytStart">
          <h3>{t("What do you want to hear?")}</h3>
          <p>{t("Songs play straight from YouTube Music. Lyrics appear in the lyrics panel when they're available.")}</p>
          <div className="ytChips">
            {SUGGESTIONS.map((suggestion) => <button key={suggestion} className="ytChip" onClick={() => void search(suggestion)} disabled={offline}>{suggestion}</button>)}
          </div>
        </div>
      )}
    </>
  );
}

/** Song rows shared by search, history and playlists. */
function SongRows({ songs, onPlay, numbered = false }: { songs: YtMusicTrack[]; onPlay: (index: number) => void; numbered?: boolean }) {
  const { notify } = useLibraryActions();
  const playing = useYtPlayback();
  const pins = usePins();

  function playNext(song: YtMusicTrack) {
    if (audioEngine.playNext(ytTrack(song))) notify(t("Plays next: {0}", song.title));
  }

  function addToQueue(song: YtMusicTrack) {
    if (audioEngine.addToQueue(ytTrack(song))) notify(t("Added to the queue: {0}", song.title));
  }

  function download(song: YtMusicTrack) {
    downloadLinks([ytMusicUrl(song.videoId)]);
    notify(t("Saving “{0}” to your library. Follow it in Downloads.", song.title));
  }

  function togglePin(song: YtMusicTrack) {
    const nowPinned = pinStore.toggle({ kind: "ytsong", key: song.videoId, title: song.title, subtitle: song.artists.join(", "), cover: song.thumbnail, song });
    notify(nowPinned ? t("Pinned “{0}” to the sidebar.", song.title) : t("Unpinned “{0}”.", song.title), "success");
  }

  return (
    <ol className={numbered ? "ytList numbered" : "ytList"}>
      {songs.map((song, index) => {
        const active = song.videoId === playing.videoId;
        const pinned = pins.some((pin) => pin.kind === "ytsong" && pin.key === song.videoId);
        const artists = song.artists.join(", ") || t("Unknown artist");
        return (
          <li key={`${song.videoId}-${index}`} className="ytRow" data-active={active || undefined}>
            <button className="ytRowMain" onClick={() => onPlay(index)} onPointerEnter={() => { if (!active) prefetchOnHover(song.videoId); }} onPointerLeave={cancelHoverPrefetch} onFocus={() => { if (!active) prefetchOnHover(song.videoId); }} disabled={playing.blocked} aria-label={active && playing.playing ? t("Pause {0}", song.title) : t("Play {0}", song.title)} title={active && playing.playing ? t("Pause") : t("Play")}>
              {numbered && <span className="ytRowNumber" aria-hidden="true">{index + 1}</span>}
              <span className="ytRowCover">
                <Cover path={song.thumbnail} title={song.title} size="sm" />
                <span className="ytRowState" aria-hidden="true">
                  {active && playing.preparing ? <LoaderCircle className="spin" size={16} /> : active && playing.playing ? <AudioLines size={16} /> : <Play size={15} fill="currentColor" />}
                </span>
              </span>
              <span className="ytRowText">
                <strong>{song.title}</strong>
                <small>{song.album ? `${artists} · ${song.album}` : artists}</small>
              </span>
            </button>
            <span className="ytRowDuration">{active && playing.preparing ? t("Loading…") : formatDuration(song.durationMs)}</span>
            <div className="ytRowActions">
              <button className="iconButton" onClick={() => playNext(song)} disabled={playing.blocked} aria-label={t("Play {0} next", song.title)} title={t("Play next")}><ListStart size={16} /></button>
              <button className="iconButton" onClick={() => addToQueue(song)} disabled={playing.blocked} aria-label={t("Add {0} to the queue", song.title)} title={t("Add to queue")}><ListEnd size={16} /></button>
              <button className={pinned ? "iconButton active" : "iconButton"} onClick={() => togglePin(song)} aria-pressed={pinned} aria-label={pinned ? t("Unpin {0}", song.title) : t("Pin {0} to the sidebar", song.title)} title={pinned ? t("Unpin from sidebar") : t("Pin to sidebar")}><Pin size={15} fill={pinned ? "currentColor" : "none"} /></button>
              <button className="iconButton" onClick={() => download(song)} aria-label={t("Save {0} to your library", song.title)} title={t("Save to your library")}><Download size={16} /></button>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function openPlaylist(id: string) {
  navigation.navigate({ ...navigation.current(), view: "ytmusic", playlist: id, collection: null, folder: null });
}

function openCardPage(card: YtMusicCard) {
  summaries.set(card.kind === "artist" ? `artist:${card.id}` : card.id, { title: card.title, thumbnail: card.thumbnail ?? null });
  openPlaylist(card.kind === "artist" ? `artist:${card.id}` : card.id);
}

/** Shelves of a YouTube Music page: rows of covers, or song lists. */
function Shelves({ shelves, queueKey }: { shelves: YtMusicShelf[]; queueKey: string }) {
  const playing = useYtPlayback();

  function playSong(shelf: YtMusicShelf, shelfIndex: number, card: YtMusicCard) {
    const song = card.song;
    if (!song) return;
    if (song.videoId === playing.videoId && !playing.preparing) {
      void audioEngine.toggle();
      return;
    }
    const songs = shelf.cards.flatMap((item) => item.song ? [item.song] : []);
    // A lone song keeps going with similar ones when the radio is on.
    if (songs.length < 2 && radioEnabled()) {
      startYtRadio(song);
      return;
    }
    const queue = songs.map(ytTrack);
    const start = Math.max(0, songs.findIndex((item) => item.videoId === song.videoId));
    void audioEngine.playTrack(queue[start], queue, start, `${queueKey}:${shelfIndex}`);
  }

  return (
    <>
      {shelves.map((shelf, shelfIndex) => (
        <section className="ytShelf" key={`${shelfIndex}:${shelf.title}`} aria-label={shelf.title || undefined}>
          {(shelf.title || shelf.morePlaylist) && (
            <header className="ytShelfHeader">
              <h3>{shelf.title}</h3>
              {shelf.morePlaylist && <button className="ytInlineLink" onClick={() => openPlaylist(shelf.morePlaylist!)}>{t("See all")}</button>}
            </header>
          )}
          {shelf.list ? (
            <ul className="ytQuickGrid">
              {shelf.cards.map((card) => {
                const active = !!card.song && card.id === playing.videoId;
                return (
                  <li key={`${card.kind}:${card.id}`}>
                    <button
                      className="ytQuickRow"
                      data-active={active || undefined}
                      onClick={() => card.song ? playSong(shelf, shelfIndex, card) : openCardPage(card)}
                      onPointerEnter={() => { if (card.song && !active) prefetchOnHover(card.id); }}
                      onPointerLeave={cancelHoverPrefetch}
                      disabled={playing.blocked}
                    >
                      <span className="ytQuickCover">
                        <Cover path={card.thumbnail} title={card.title} size="sm" />
                        <span className="ytQuickPlay" aria-hidden="true">{active && playing.preparing ? <LoaderCircle className="spin" size={16} /> : active && playing.playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}</span>
                      </span>
                      <span className="ytQuickText"><strong>{card.title}</strong>{card.subtitle && <small>{card.subtitle}</small>}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <ul className="ytCardRow">
              {shelf.cards.map((card) => {
                const active = !!card.song && card.id === playing.videoId;
                return (
                  <li key={`${card.kind}:${card.id}`}>
                    <button
                      className="ytCard"
                      data-kind={card.kind}
                      data-active={active || undefined}
                      onClick={() => card.song ? playSong(shelf, shelfIndex, card) : openCardPage(card)}
                      onPointerEnter={() => { if (card.song && !active) prefetchOnHover(card.id); }}
                      onPointerLeave={cancelHoverPrefetch}
                      aria-label={card.song ? t("Play {0}", card.title) : t("Open {0}", card.title)}
                    >
                      <span className="ytCardCover">
                        <Cover path={card.thumbnail} title={card.title} size="lg" />
                        {card.kind !== "artist" && <span className="ytCardPlay" aria-hidden="true">{card.song ? (active && playing.playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />) : <ListStart size={18} />}</span>}
                      </span>
                      <strong>{card.title}</strong>
                      {card.subtitle && <small>{card.subtitle}</small>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
    </>
  );
}

/** YouTube Music's home, drawn by Loavy. */
function HomePane({ offline, onSignIn }: { offline: boolean; onSignIn: () => void }) {
  const source = signedInSource();
  const cached = homeCache && homeCache.source === source ? homeCache : null;
  const [page, setPage] = useState<YtMusicPage | null>(cached?.page ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const next = await api.ytmusicHome(source, language());
      homeCache = { source, page: next, at: Date.now() };
      setPage(next);
    } catch (loadError) {
      setError(tMessage(errorMessage(loadError)));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!offline && (!cached || Date.now() - cached.at > HOME_FRESH_MS)) void load();
    // Loads when the tab opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="ytHome">
      <div className="ytHomeBar">
        {source
          ? <span>{t("Picked for your account.")}</span>
          : <span>{t("Sign in to see your own mixes and songs to listen again.")} <button className="ytInlineLink" onClick={onSignIn}>{t("Sign in")}</button></span>}
        <button className="secondaryAction" onClick={() => void load()} disabled={loading || offline}>{loading ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}{t("Refresh")}</button>
      </div>
      {error && <div className="ytNotice error" role="alert"><span>{error}</span><button className="secondaryAction" onClick={() => void load()}><RotateCcw size={14} />{t("Try again")}</button></div>}
      {loading && !page ? (
        <div className="ytStatus" role="status"><LoaderCircle className="spin" size={20} /><span>{t("Loading YouTube Music…")}</span></div>
      ) : page ? (
        <Shelves shelves={page.shelves} queueKey="ytmusic:home" />
      ) : null}
    </div>
  );
}

function YtArtistPage({ id, offline }: { id: string; offline: boolean }) {
  const summary = summaries.get(`artist:${id}`);
  const [page, setPage] = useState<YtMusicPage | null>(artistCache.get(id) ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const playback = useYtPlayback();

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const next = await api.ytmusicArtist(id, signedInSource(), language());
      artistCache.set(id, next);
      setPage(next);
    } catch (loadError) {
      setError(tMessage(errorMessage(loadError)));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!artistCache.has(id) && !offline) void load();
    // Loads once per artist.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const name = page?.title || summary?.title || t("Artist");
  const picture = page?.thumbnail || summary?.thumbnail || null;
  const topSongs = page?.shelves.find((shelf) => shelf.list)?.cards.flatMap((card) => card.song ? [card.song] : []) ?? [];

  function playTop(shuffle: boolean) {
    if (!topSongs.length) return;
    const queue = topSongs.map(ytTrack);
    if (shuffle) for (let position = queue.length - 1; position > 0; position--) {
      const swap = Math.floor(Math.random() * (position + 1));
      [queue[position], queue[swap]] = [queue[swap], queue[position]];
    }
    void audioEngine.playTrack(queue[0], queue, 0, `ytmusic:artist:${id}`);
  }

  return (
    <section className="songStack ytView" aria-label={name}>
      <button className="ytBack" onClick={() => navigation.navigate({ ...navigation.current(), view: "ytmusic", playlist: null })}><ArrowLeft size={14} /> {t("YouTube Music")}</button>
      <header className="ytPlaylistHero ytArtistHero">
        <div className="ytPlaylistCover ytArtistPicture"><Cover path={picture} title={name} size="lg" /></div>
        <div className="ytPlaylistCopy">
          <h2>{name}</h2>
          <p>{page?.subtitle || (loading ? t("Loading…") : t("Artist on YouTube Music"))}</p>
          <div className="libraryActions">
            <button className="primaryAction" onClick={() => playTop(false)} disabled={!topSongs.length || playback.blocked}><Play size={16} fill="currentColor" />{t("Play")}</button>
            <button className="secondaryAction" onClick={() => playTop(true)} disabled={!topSongs.length || playback.blocked}><Shuffle size={16} />{t("Shuffle")}</button>
            <button className="secondaryAction ytIconAction" onClick={() => void load()} disabled={loading || offline} aria-label={t("Refresh")} title={t("Refresh")}><RefreshCw size={16} className={loading ? "spin" : undefined} /></button>
          </div>
        </div>
      </header>
      {error && <div className="ytNotice error" role="alert"><span>{error}</span><button className="secondaryAction" onClick={() => void load()}><RotateCcw size={14} />{t("Try again")}</button></div>}
      {loading && !page ? (
        <div className="ytStatus" role="status"><LoaderCircle className="spin" size={20} /><span>{t("Loading the artist…")}</span></div>
      ) : page && <Shelves shelves={page.shelves} queueKey={`ytmusic:artist:${id}`} />}
    </section>
  );
}

function accountLine(source: string) {
  if (source === YT_TOKEN_SOURCE) return t("Your YouTube Music playlists, signed in with your token.");
  if (source === YT_WEB_SOURCE) return t("Your YouTube Music playlists, signed in with your Google account.");
  return t("Your YouTube Music playlists, through {0}.", YT_BROWSERS.find((item) => item.value === source)?.label || source);
}

function LibraryPane({ offline, onSignIn }: { offline: boolean; onSignIn: () => void }) {
  const [library, setLibrary] = useState<YtLibrary | null>(storedLibrary);
  const [saved, setSaved] = useState(savedPlaylists);
  const [browser, setBrowser] = useState(() => {
    const source = storedLibrary()?.browser || accountBrowser();
    return isBrowserSource(source) ? source : "firefox";
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);

  async function connect(refresh: boolean) {
    setLoading(true);
    setError(null);
    // Refreshing keeps the sign-in it was made with (browser, token or web).
    const source = refresh && library ? library.browser : browser;
    try {
      const playlists = await api.ytmusicLibrary(source, language(), refresh);
      const next = { browser: source, playlists, updatedAt: Date.now() };
      if (next.browser !== storedLibrary()?.browser) homeCache = null;
      setAccountBrowser(source);
      storeLibrary(next);
      setLibrary(next);
    } catch (connectError) {
      setError(tMessage(errorMessage(connectError)));
    } finally {
      setLoading(false);
    }
  }

  function disconnect() {
    const source = library?.browser;
    storeLibrary(null);
    setLibrary(null);
    homeCache = null;
    void api.ytmusicDisconnect().catch(() => undefined);
    // Signing out of Google in Loavy too, so the next sign-in asks again.
    if (source === YT_WEB_SOURCE) void api.ytmusicGoogleSignOut().catch(() => undefined);
  }

  function openLink(event: FormEvent) {
    event.preventDefault();
    const id = playlistIdFromText(link);
    if (!id) {
      setLinkError(t("Paste a YouTube Music playlist link (it has “list=” in it)."));
      return;
    }
    setLinkError(null);
    setLink("");
    linkOpened.add(id);
    openPlaylist(id);
  }

  function forget(id: string) {
    forgetPlaylist(id);
    setSaved(savedPlaylists());
  }

  const accountText = accountLine(library?.browser || browser);
  const libraryIds = new Set(library?.playlists.map((playlist) => playlist.id));
  const fromLinks = saved.filter((playlist) => !libraryIds.has(playlist.id));

  return (
    <div className="ytLibrary">
      {library ? (
        <div className="ytAccountBar">
          <span>{accountText}</span>
          <button className="secondaryAction" onClick={() => void connect(true)} disabled={loading || offline}>{loading ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}{t("Refresh")}</button>
          <button className="glassTextButton" onClick={disconnect} disabled={loading}><LogOut size={14} />{t("Disconnect")}</button>
        </div>
      ) : (
        <section className="ytConnect">
          <h3>{t("Bring your YouTube Music playlists")}</h3>
          <p>{t("Loavy uses the YouTube Music sign-in of a browser on this computer. It never sees your password, and the sign-in stays in memory until you close Loavy.")}</p>
          <div className="ytConnectRow">
            <label>
              <span>{t("Browser where you're signed in")}</span>
              <select value={browser} onChange={(event) => setBrowser(event.target.value)} disabled={loading}>
                {YT_BROWSERS.map((item) => <option key={item.value} value={item.value}>{item.value === "firefox" ? t("{0} (recommended)", item.label) : item.label}</option>)}
              </select>
            </label>
            <button className="primaryAction" onClick={() => void connect(false)} disabled={loading || offline}>{loading ? <LoaderCircle className="spin" size={16} /> : <AudioLines size={16} />}{loading ? t("Connecting…") : t("Connect")}</button>
          </div>
          <small>{t("Firefox works best. Chrome and Edge must be fully closed while connecting.")}</small>
          <button className="ytInlineLink" onClick={onSignIn}>{t("Easier: sign in with Google, or with a token, in the Sign in tab.")}</button>
        </section>
      )}

      {error && <div className="ytNotice error" role="alert"><span>{error}</span></div>}

      {library && (
        library.playlists.length
          ? <PlaylistGrid playlists={library.playlists} />
          : <div className="ytEmpty"><p>{t("No playlists in this account yet.")}</p></div>
      )}

      <form className="ytLinkForm" onSubmit={openLink}>
        <Link2 size={16} aria-hidden="true" />
        <input value={link} onChange={(event) => { setLink(event.target.value); setLinkError(null); }} placeholder={t("Or paste a playlist link from YouTube Music")} aria-label={t("Playlist link")} disabled={offline} />
        <button type="submit" className="secondaryAction" disabled={offline || !link.trim()}>{t("Open")}</button>
      </form>
      {linkError && <p className="ytLinkError" role="alert">{linkError}</p>}

      {!!fromLinks.length && (
        <section>
          <header className="ytResultsHeader"><h3>{t("Opened from links")}</h3></header>
          <PlaylistGrid playlists={fromLinks} onForget={forget} />
        </section>
      )}
    </div>
  );
}

/** Sign in with Google (a small window that closes by itself), or with a pasted token. */
function SignInPane({ offline, onSignedIn }: { offline: boolean; onSignedIn: () => void }) {
  const [token, setToken] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState<"token" | "web" | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const finish = useRef<(source: "token" | "web") => void>(() => undefined);

  useEffect(() => {
    void api.ytmusicTokenSaved().then(setSaved).catch(() => undefined);
    const stops: Array<() => void> = [];
    void listen("ytmusic://signed-in", () => { setWaiting(false); finish.current("web"); }).then((stop) => stops.push(stop)).catch(() => undefined);
    void listen("ytmusic://sign-in-closed", () => setWaiting(false)).then((stop) => stops.push(stop)).catch(() => undefined);
    return () => stops.forEach((stop) => stop());
  }, []);

  async function google(otherAccount: boolean) {
    setError(null);
    setWaiting(true);
    try {
      await api.ytmusicGoogleSignIn(otherAccount);
    } catch (openError) {
      setWaiting(false);
      setError(tMessage(errorMessage(openError)));
    }
  }

  async function signIn(source: "token" | "web") {
    setBusy(source);
    setError(null);
    try {
      if (source === "token") await api.ytmusicSetToken(token, remember);
      const playlists = await api.ytmusicLibrary(source, language(), false);
      setAccountBrowser(source);
      storeLibrary({ browser: source, playlists, updatedAt: Date.now() });
      homeCache = null;
      setToken("");
      onSignedIn();
    } catch (signInError) {
      setError(tMessage(errorMessage(signInError)));
    } finally {
      setBusy(null);
    }
  }
  finish.current = (source) => { void signIn(source); };

  return (
    <div className="ytLibrary">
      <section className="ytConnect">
        <h3>{t("Sign in with Google")}</h3>
        <p>{t("A small Google window opens. Sign in there and it closes by itself; then Loavy shows your home, your mixes and every playlist, private ones included. Your password goes only to Google.")}</p>
        <div className="ytConnectRow">
          <button className="primaryAction" onClick={() => void google(false)} disabled={waiting || !!busy || offline}>{waiting || busy === "web" ? <LoaderCircle className="spin" size={16} /> : <KeyRound size={16} />}{waiting ? t("Waiting for Google…") : busy === "web" ? t("Connecting…") : t("Sign in with Google")}</button>
          <button className="secondaryAction" onClick={() => void google(true)} disabled={waiting || !!busy || offline}>{t("Use another account")}</button>
        </div>
        <small>{t("Loavy keeps you signed in to Google in its own window, like a browser would, so next time it's one click.")}</small>
      </section>

      <section className="ytConnect">
        <h3>{t("Sign in with a token")}</h3>
        <p>{t("Paste the Cookie of a YouTube Music request from your browser. It works with any browser and shows every playlist, private ones included.")}</p>
        <details className="ytTokenHelp">
          <summary>{t("How do I get it?")}</summary>
          <ol>
            <li>{t("Open music.youtube.com in your browser, signed in.")}</li>
            <li>{t("Press F12 and open the Network tab, then reload the page.")}</li>
            <li>{t("Click a request to music.youtube.com (for example “browse”).")}</li>
            <li>{t("Under Request headers, copy the whole value of “Cookie” and paste it below.")}</li>
          </ol>
          <p>{t("The token works like a password for your Google account: don't share it with anyone.")}</p>
        </details>
        <textarea
          className="ytTokenInput"
          value={token}
          onChange={(event) => { setToken(event.target.value); setError(null); }}
          placeholder={t("Paste the Cookie value here")}
          aria-label={t("YouTube Music token")}
          spellCheck={false}
          autoComplete="off"
          rows={3}
          disabled={!!busy}
        />
        <label className="ytTokenRemember">
          <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
          <span>{t("Remember on this computer (saved in Loavy's data folder; otherwise it's forgotten when Loavy closes)")}</span>
        </label>
        <div className="ytConnectRow">
          <button className="primaryAction" onClick={() => void signIn("token")} disabled={!!busy || offline || !token.trim()}>{busy === "token" ? <LoaderCircle className="spin" size={16} /> : <KeyRound size={16} />}{busy === "token" ? t("Connecting…") : t("Sign in")}</button>
          {saved && !token.trim() && <button className="secondaryAction" onClick={() => void signIn("token")} disabled={!!busy || offline}>{t("Use the saved token")}</button>}
        </div>
      </section>
      {error && <div className="ytNotice error" role="alert"><span>{error}</span></div>}
    </div>
  );
}

function PlaylistGrid({ playlists, onForget }: { playlists: YtMusicPlaylist[]; onForget?: (id: string) => void }) {
  return (
    <ul className="ytPlaylistGrid">
      {playlists.map((playlist) => (
        <li key={playlist.id} className="ytPlaylistCard">
          <button onClick={() => openPlaylist(playlist.id)} aria-label={t("Open {0}", playlist.title)}>
            <Cover path={playlist.thumbnail} title={playlist.title} size="lg" />
            <strong>{playlist.title}</strong>
            <small>{playlist.subtitle || (playlist.count ? t("{0} songs", playlist.count) : t("Playlist"))}</small>
          </button>
          {onForget && <button className="ytPlaylistForget iconButton" onClick={() => onForget(playlist.id)} aria-label={t("Remove {0}", playlist.title)} title={t("Remove")}><X size={14} /></button>}
        </li>
      ))}
    </ul>
  );
}

function YtPlaylistPage({ id, offline }: { id: string; offline: boolean }) {
  const { notify } = useLibraryActions();
  const [detail, setDetail] = useState<YtMusicPlaylistDetail | null>(() => cachedYtPlaylist(id));
  const [loading, setLoading] = useState(!cachedYtPlaylist(id));
  const [error, setError] = useState<string | null>(null);
  const playback = useYtPlayback();
  const pins = usePins();
  const summary = useMemo(() => [...(storedLibrary()?.playlists ?? []), ...savedPlaylists()].find((playlist) => playlist.id === id) ?? (summaries.has(id) ? { id, title: summaries.get(id)!.title, thumbnail: summaries.get(id)!.thumbnail } : null), [id]);
  const queueKey = `ytmusic:playlist:${id}`;

  async function load(refresh: boolean) {
    setLoading(true);
    setError(null);
    try {
      const next = await loadYtPlaylist(id, refresh);
      setDetail(next);
      const inLibrary = storedLibrary()?.playlists.some((playlist) => playlist.id === id);
      if (!inLibrary && (linkOpened.has(id) || savedPlaylists().some((playlist) => playlist.id === id))) savePlaylist({ id, title: next.title, thumbnail: next.tracks[0]?.thumbnail ?? null, count: next.tracks.length, subtitle: null });
    } catch (loadError) {
      setError(tMessage(errorMessage(loadError)));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!cachedYtPlaylist(id) && !offline) void load(false);
    // Loads once per playlist page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const tracks = detail?.tracks ?? [];
  const title = detail?.title || summary?.title || t("Playlist");
  const cover = summary?.thumbnail || tracks[0]?.thumbnail || null;
  const minutes = Math.round(tracks.reduce((total, track) => total + (track.durationMs || 0), 0) / 60000);
  const active = playback.key === queueKey;
  const pinned = pins.some((pin) => pin.kind === "ytplaylist" && pin.key === id);

  function play(index: number, shuffle = false) {
    if (!tracks.length) return;
    if (!shuffle && active && index < 0) { void audioEngine.toggle(); return; }
    const queue = tracks.map(ytTrack);
    if (shuffle) for (let position = queue.length - 1; position > 0; position--) {
      const swap = Math.floor(Math.random() * (position + 1));
      [queue[position], queue[swap]] = [queue[swap], queue[position]];
    }
    const start = Math.max(0, index);
    if (!shuffle && tracks[start]?.videoId === playback.videoId && !playback.preparing) { void audioEngine.toggle(); return; }
    void audioEngine.playTrack(queue[start], queue, start, queueKey);
  }

  function togglePin() {
    const nowPinned = pinStore.toggle({ kind: "ytplaylist", key: id, title, cover, subtitle: null });
    notify(nowPinned ? t("Pinned “{0}” to the sidebar.", title) : t("Unpinned “{0}”.", title), "success");
  }

  function download() {
    const source = storedLibrary()?.browser;
    downloadLinks([ytPlaylistUrl(id)], isBrowserSource(source) ? source : null);
    notify(t("Saving “{0}” to your library. Follow it in Downloads.", title));
  }

  return (
    <section className="songStack ytView" aria-label={title}>
      <button className="ytBack" onClick={() => navigation.navigate({ ...navigation.current(), view: "ytmusic", playlist: null })}><ArrowLeft size={14} /> {t("YouTube Music")}</button>
      <header className="ytPlaylistHero">
        <div className="ytPlaylistCover"><Cover path={cover} title={title} size="lg" /></div>
        <div className="ytPlaylistCopy">
          <h2>{title}</h2>
          <p>{tracks.length ? <>{t("{0} songs", tracks.length)}{minutes > 0 && <> · {minutes >= 60 ? t("{0} hr {1} min", Math.floor(minutes / 60), minutes % 60) : t("{0} min", minutes)}</>}</> : loading ? t("Loading…") : t("YouTube Music playlist")}</p>
          <div className="libraryActions">
            <button className="primaryAction" onClick={() => play(-1)} disabled={!tracks.length || playback.blocked}>{active && playback.playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}{active && playback.playing ? t("Pause") : active ? t("Resume") : t("Play")}</button>
            <button className="secondaryAction" onClick={() => play(0, true)} disabled={!tracks.length || playback.blocked}><Shuffle size={16} />{t("Shuffle")}</button>
            <button className="secondaryAction ytIconAction" onClick={togglePin} aria-pressed={pinned} aria-label={pinned ? t("Unpin from sidebar") : t("Pin to sidebar")} title={pinned ? t("Unpin from sidebar") : t("Pin to sidebar")}><Pin size={17} fill={pinned ? "currentColor" : "none"} /></button>
            <button className="secondaryAction ytIconAction" onClick={download} disabled={!tracks.length} aria-label={t("Download playlist")} title={t("Save the whole playlist to your library")}><Download size={17} /></button>
            <button className="secondaryAction ytIconAction" onClick={() => void load(true)} disabled={loading || offline} aria-label={t("Refresh")} title={t("Refresh")}><RefreshCw size={16} className={loading ? "spin" : undefined} /></button>
          </div>
        </div>
      </header>
      {error && <div className="ytNotice error" role="alert"><span>{error}</span><button className="secondaryAction" onClick={() => void load(true)}><RotateCcw size={14} />{t("Try again")}</button></div>}
      {loading && !tracks.length ? (
        <div className="ytStatus" role="status"><LoaderCircle className="spin" size={20} /><span>{t("Loading the playlist…")}</span></div>
      ) : tracks.length ? (
        <SongRows songs={tracks} onPlay={(index) => play(index)} numbered />
      ) : !error && (
        <div className="ytEmpty"><p>{t("This playlist is empty, private, or unavailable.")}</p></div>
      )}
    </section>
  );
}
