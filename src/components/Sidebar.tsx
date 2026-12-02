import {
  Album,
  AudioLines,
  BarChart3,
  Download,
  Heart,
  Headphones,
  History,
  Library,
  Home,
  Search,
  ChevronDown,
  ChevronRight,
  Pin,
  PinOff,
  FolderTree,
  ListMusic,
  Music2,
  Settings,
  Radio,
  Youtube,
  Users,
  LoaderCircle,
  type LucideIcon
} from "lucide-react";
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Album as LibraryAlbum, DownloadProgress, ViewKey } from "../types";
import { Cover } from "./Cover";
import { displayArtist } from "../lib/format";
import { t } from "../lib/i18n";
import { pinStore, usePins, type Pin as PinItem } from "../lib/pins";

const items: Array<{ key: ViewKey; label: string; icon: LucideIcon; group: string }> = [
  { key: "songs", label: t("Songs"), icon: Music2, group: "Your library" },
  { key: "albums", label: t("Albums"), icon: Album, group: "Your library" },
  { key: "artists", label: t("Artists"), icon: Users, group: "Your library" },
  { key: "playlists", label: t("Playlists"), icon: ListMusic, group: "Your library" },
  { key: "favorites", label: t("Favorites"), icon: Heart, group: "Your library" },
  { key: "recent", label: t("Recently Played"), icon: History, group: "Your library" },
  { key: "stats", label: t("Listening stats"), icon: BarChart3, group: "Your library" },
  { key: "ytmusic", label: t("YouTube Music"), icon: Youtube, group: "Streaming" },
  { key: "spotify", label: t("Spotify"), icon: Headphones, group: "Streaming" },
  { key: "folders", label: t("Folders"), icon: FolderTree, group: "On this device" },
  { key: "folderQueue", label: t("Folder Queue"), icon: ListMusic, group: "On this device" },
  { key: "downloader", label: t("Downloader"), icon: Download, group: "Shortcuts" },
  { key: "room", label: t("Room"), icon: Radio, group: "Listen together" }
];

type Props = {
  active: ViewKey;
  onSelect: (view: ViewKey) => void;
  compact: boolean;
  albums?: LibraryAlbum[];
  currentAlbum?: string | null;
  currentPlaylist?: string | null;
  onOpenAlbum?: (album: string) => void;
  onOpenPin?: (pin: PinItem) => void;
  onSearch?: () => void;
  counts?: Partial<Record<ViewKey, number>>;
};

/** Tracks the downloader from anywhere, so the sidebar can show it's busy. */
function useDownloadActivity() {
  const [activity, setActivity] = useState<{ percent: number | null; at: number } | null>(null);
  useEffect(() => {
    let disposed = false;
    const clear = () => { if (!disposed) setActivity(null); };
    const subscriptions = [
      listen<DownloadProgress>("download://progress", (event) => { if (!disposed) setActivity({ percent: event.payload.percent ?? null, at: Date.now() }); }),
      listen("download://completed", clear),
      listen("download://failed", clear)
    ];
    window.addEventListener("loavy:downloader-idle", clear);
    return () => {
      disposed = true;
      window.removeEventListener("loavy:downloader-idle", clear);
      void Promise.allSettled(subscriptions).then((results) => results.forEach((result) => { if (result.status === "fulfilled") result.value(); }));
    };
  }, []);
  // A job that stops reporting (for example a closed repair) shouldn't spin forever.
  useEffect(() => {
    if (!activity) return;
    const timer = window.setTimeout(() => setActivity(null), 120_000);
    return () => window.clearTimeout(timer);
  }, [activity]);
  return activity;
}

export function Sidebar({ active, onSelect, compact, albums = [], currentAlbum, currentPlaylist, onOpenAlbum, onOpenPin, onSearch, counts = {} }: Props) {
  const [libraryExpanded, setLibraryExpanded] = useState(() => { try { return localStorage.getItem("loavy.libraryExpanded") !== "false"; } catch { return true; } });
  const [localExpanded, setLocalExpanded] = useState(() => { try { return localStorage.getItem("loavy.localExpanded") === "true"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("loavy.libraryExpanded", String(libraryExpanded)); localStorage.setItem("loavy.localExpanded", String(localExpanded)); } catch {} }, [libraryExpanded, localExpanded]);
  useEffect(() => { if (items.some(item => item.key === active && item.group === "Your library" && item.key !== "recent")) setLibraryExpanded(true); if (items.some(item => item.key === active && item.group === "On this device")) setLocalExpanded(true); }, [active]);
  const downloadActivity = useDownloadActivity();
  const pins = usePins();
  const shortcuts = albums.slice(0, 6);
  const pinActive = (pin: PinItem) => (pin.kind === "album" && currentAlbum === pin.key)
    || (pin.kind === "playlist" && active === "playlists" && currentPlaylist === pin.key)
    || (pin.kind === "ytplaylist" && active === "ytmusic" && currentPlaylist === pin.key);
  const pinCover = (pin: PinItem) => pin.cover || (pin.kind === "album" ? albums.find((album) => album.title === pin.key)?.coverPath : null) || null;
  const pinDetail = (pin: PinItem) => {
    if (pin.kind === "album") {
      const artist = pin.subtitle || albums.find((album) => album.title === pin.key)?.artist;
      return artist ? t("Album · {0}", displayArtist(artist)) : t("Album");
    }
    if (pin.kind === "song") return pin.subtitle ? t("Song · {0}", pin.subtitle) : t("Song");
    if (pin.kind === "playlist") return t("Playlist");
    if (pin.kind === "ytplaylist") return t("Playlist · YouTube Music");
    return t("{0} · YouTube Music", pin.subtitle || t("Song"));
  };

  function navItem(item: typeof items[number]) {
    const Icon = item.icon;
    return <button key={item.key} data-nav={item.key} className={active === item.key && !currentAlbum ? "navItem active" : "navItem"} onClick={() => onSelect(item.key)} title={item.label} aria-label={item.label} aria-current={active === item.key && !currentAlbum ? "page" : undefined}><Icon size={18} />{!compact && <><span>{item.label}</span>{counts[item.key] !== undefined && <small className="navCount" aria-hidden="true">{counts[item.key]!.toLocaleString()}</small>}{item.key === "room" && <small className="navJamHint" aria-hidden="true">{t("JAM")}</small>}{item.key === "downloader" && downloadActivity && <small className="navDownloadBadge" title={t("Downloading")}>{downloadActivity.percent !== null ? `${Math.round(downloadActivity.percent)}%` : <LoaderCircle size={12} className="spin" />}</small>}</>}{compact && item.key === "downloader" && downloadActivity && <span className="navDownloadDot" aria-hidden="true" />}</button>;
  }
  return (
    <aside className={compact ? "sidebar compact" : "sidebar"}>
      <div className="brand">
        <div className="brandMark"><AudioLines size={24} /></div>
        {!compact && <span>{t("loavy")}<span className="brandDot">.</span></span>}
      </div>
      <nav aria-label={t("Main navigation")}>
        <button className={active === "home" ? "navItem active" : "navItem"} onClick={() => onSelect("home")} aria-label={t("Home")} title={t("Home")} aria-current={active === "home" ? "page" : undefined}><Home size={18} />{!compact && <span>{t("Home")}</span>}</button>
        <button className="navItem sidebarSearch" onClick={onSearch || (() => onSelect("songs"))} aria-label={t("Search")} title={t("Search")}><Search size={18} />{!compact && <span>{t("Search")}</span>}</button>
        <div className="navGroup libraryTree">
          <button className="navItem navTreeToggle" onClick={() => setLibraryExpanded(!libraryExpanded)} aria-expanded={libraryExpanded} aria-label={t("Your library")}><Library size={18} />{!compact && <><span>{t("Your Library")}</span>{libraryExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</>}</button>
          <div className={libraryExpanded || compact ? "navTreeChildren" : "navTreeChildren collapsed"}>{items.filter((item) => item.group === "Your library" && item.key !== "recent").map(navItem)}</div>
        </div>
        <div className="navGroup localTree">
          <button className="navItem navTreeToggle" onClick={() => setLocalExpanded(!localExpanded)} aria-expanded={localExpanded} aria-label={t("Local music")} title={t("Local music")}><FolderTree size={18} />{!compact && <><span>{t("Local Music")}</span>{localExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</>}</button>
          <div className={localExpanded || compact ? "navTreeChildren" : "navTreeChildren collapsed"}>{items.filter((item) => item.group === "On this device").map(navItem)}</div>
        </div>
        {["ytmusic", "spotify", "recent", "downloader", "room"].map(key => navItem(items.find(item => item.key === key)!))}
        {pins.length && onOpenPin ? <section className="sidebarCollections sidebarPins" aria-label={t("Pinned")}><div className="navGroupLabel"><Pin size={12} /><span>{t("Pinned")}</span></div>{pins.map((pin) => <div className="sidebarPin" key={`${pin.kind}:${pin.key}`}><button className={pinActive(pin) ? "sidebarAlbum active" : "sidebarAlbum"} onClick={() => onOpenPin(pin)} aria-label={t("Open {0}", pin.title)} title={`${pin.title} · ${pinDetail(pin)}`}><Cover path={pinCover(pin)} title={pin.title} size="sm" /><span><strong>{pin.title}</strong><small>{pinDetail(pin)}</small></span></button><button className="sidebarUnpin" onClick={() => pinStore.remove(pin.kind, pin.key)} aria-label={t("Unpin {0}", pin.title)} title={t("Unpin")}><PinOff size={13} /></button></div>)}</section>
          : !!shortcuts.length && onOpenAlbum && <section className="sidebarCollections" aria-label={t("Album shortcuts")}><div className="navGroupLabel"><Pin size={12} /><span>{t("Albums")}</span></div>{shortcuts.map((album) => <button className={currentAlbum === album.title ? "sidebarAlbum active" : "sidebarAlbum"} key={`${album.artist}:${album.title}`} onClick={() => onOpenAlbum(album.title)} aria-label={t("Open {0}", album.title)} title={`${album.title} · ${displayArtist(album.artist)}`}><Cover path={album.coverPath} title={album.title} size="sm" /><span><strong>{album.title}</strong><small>{displayArtist(album.artist)}</small></span></button>)}</section>}
      </nav>
      <div className="sidebarFooter">
        <button className={active === "settings" ? "navItem active" : "navItem"} onClick={() => onSelect("settings")} title={t("Settings")} aria-label={t("Settings")} aria-current={active === "settings" ? "page" : undefined}>
          <Settings size={18} />{!compact && <span>{t("Settings")}</span>}
        </button>
        {!compact && <div className="localLibraryNote"><span /> {t("Music, right at home.")}</div>}
      </div>
    </aside>
  );
}
