import { ArrowRight, Disc3, Heart, History, Music2, Pause, Play, Plus } from "lucide-react";
import { useMemo } from "react";
import { Cover } from "../components/Cover";
import { audioEngine } from "../lib/audioEngine";
import { displayArtist, displayTrackTitle } from "../lib/format";
import { useLibraryActions } from "../lib/LibraryContext";
import { useAudioSelector } from "../lib/useAudio";
import type { Album, Track, ViewKey } from "../types";
import { t } from "../lib/i18n";

type Props = { tracks: Track[]; albums: Album[]; onNavigate: (view: ViewKey) => void };

export function HomeView({ tracks, albums, onNavigate }: Props) {
  const { openAlbum } = useLibraryActions();
  const blocked = useAudioSelector((state) => state.localControlBlocked);
  const current = useAudioSelector((state) => state.current);
  const playing = useAudioSelector((state) => state.playing);
  const recent = useMemo(() => [...tracks].filter((track) => track.lastPlayedAt).sort((a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0)), [tracks]);
  const favorites = useMemo(() => tracks.filter((track) => track.favorite), [tracks]);
  const featured = useMemo(() => {
    const albumNames = [...new Set(recent.map((track) => track.album))];
    const byTitle = new Map(albums.map((album) => [album.title, album]));
    const ordered = albumNames.map((name) => name ? byTitle.get(name) : undefined).filter((album): album is Album => Boolean(album));
    return [...ordered, ...albums.filter((album) => !albumNames.includes(album.title))].slice(0, 12);
  }, [recent, albums]);

  const spotlight = current || recent[0] || null;

  function play(queue: Track[]) {
    if (!queue.length || blocked) return;
    audioEngine.setShuffle(false);
    void audioEngine.playTrack(queue[0], queue, 0);
  }

  return <section className="homeView">
    <header className={spotlight ? "homeHeading homeSpotlight" : "homeHeading"}>
      <div className="homeGreeting"><h2>{tracks.length ? greeting() : t("Home")}</h2>{!!tracks.length && <p>{t("{0} songs and {1} albums, ready when you are.", tracks.length.toLocaleString(), albums.length.toLocaleString())}</p>}<button className="secondaryAction" onClick={() => onNavigate("settings")}><Plus size={15} /> {t("Add music")}</button></div>
      {spotlight && <div className="homeContinue">
        <div className="homeContinueBackdrop" aria-hidden="true"><Cover path={spotlight.coverPath} title={spotlight.album || undefined} size="lg" /></div>
        <Cover path={spotlight.coverPath} title={spotlight.album || undefined} size="lg" />
        <div className="homeContinueText"><small>{current ? playing ? t("Now playing") : t("Paused") : t("Pick up where you left off")}</small><strong>{displayTrackTitle(spotlight)}</strong><span>{displayArtist(spotlight.artist)}</span></div>
        <button className="homeContinuePlay" disabled={blocked} aria-label={current && playing ? t("Pause the current song") : current ? t("Resume the current song") : t("Play {0} again", displayTrackTitle(spotlight))} onClick={() => current ? void audioEngine.toggle() : void audioEngine.playTrack(spotlight, recent, 0)}>{current && playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}</button>
      </div>}
    </header>
    {!tracks.length ? <div className="homeWelcome"><span className="homeWelcomeRecord"><Disc3 size={62} strokeWidth={.8} /></span><h3>{t("Your library starts here.")}</h3><p>{t("Add a folder from your computer and make yourself at home.")}</p><button className="primaryAction" onClick={() => onNavigate("settings")}><Plus size={16} /> {t("Add a music folder")}</button></div> : <>
      <div className="homeShortcuts">
        {[{ view: "songs" as const, label: t("All songs"), icon: Music2, count: tracks.length, queue: tracks }, { view: "favorites" as const, label: t("Favorites"), icon: Heart, count: favorites.length, queue: favorites }, { view: "recent" as const, label: t("Recently played"), icon: History, count: recent.length, queue: recent }].map((item) => <div className={`homeShortcut ${item.view}`} key={item.view}>
          <button className="shortcutLink" onClick={() => onNavigate(item.view)}><span className="shortcutIcon"><item.icon size={23} strokeWidth={1.5} /></span><span><strong>{item.label}</strong><small>{t("{0} songs", item.count.toLocaleString())}</small></span></button>
          <button className="shortcutPlay" aria-label={t("Play {0}", item.label.toLowerCase())} onClick={() => play(item.queue)} disabled={!item.queue.length || blocked}><Play size={16} fill="currentColor" /></button>
        </div>)}
      </div>
      <div className="homeSectionHeading"><h3>{recent.length ? t("Back in rotation") : t("From your library")}</h3><button onClick={() => onNavigate("albums")}>{t("All albums")} <ArrowRight size={14} /></button></div>
      <div className="homeAlbumGrid">{featured.map((album) => <button className="homeAlbumCard" key={`${album.artist}:${album.title}`} onClick={() => openAlbum(album.title)} title={t("Open {0}", album.title)}><div className="homeAlbumArt"><Cover path={album.coverPath} title={album.title} size="lg" /><span><ArrowRight size={20} /></span></div><strong>{album.title}</strong><small>{displayArtist(album.artist)}</small></button>)}</div>
      <div className="homeSectionHeading"><h3>{recent.length ? t("Keep listening") : t("A place to start")}</h3><button onClick={() => onNavigate(recent.length ? "recent" : "songs")}>{t("View all")} <ArrowRight size={14} /></button></div>
      <div className="homeTrackGrid">{(recent.length ? recent : tracks).slice(0, 6).map((track) => <button className="homeTrack" key={track.id} onClick={() => void audioEngine.playTrack(track, recent.length ? recent : tracks, (recent.length ? recent : tracks).indexOf(track))} disabled={blocked}><Cover path={track.coverPath} title={track.album || undefined} size="sm" /><span><strong>{displayTrackTitle(track)}</strong><small>{displayArtist(track.artist)}</small></span><Play size={14} /></button>)}</div>
    </>}
  </section>;
}

function greeting() {
  const hour = new Date().getHours();
  return hour < 5 ? t("Late night") : hour < 12 ? t("Good morning") : hour < 18 ? t("Good afternoon") : t("Good evening");
}
