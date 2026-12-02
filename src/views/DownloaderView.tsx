import { listen } from "@tauri-apps/api/event";
import { navigateTabList } from "../components/SegmentedTabs";
import {
  Check,
  CheckCircle2,
  Cloud as CloudIcon,
  ClipboardPaste,
  Disc3,
  Download,
  FolderOpen,
  KeyRound,
  Globe2,
  Info,
  Link2,
  ListMusic,
  LoaderCircle,
  Music2,
  Play,
  RotateCcw,
  Square,
  Wrench,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent, FormEvent } from "react";
import type {
  DownloadFormat,
  DownloadFailure,
  DownloadMode,
  DownloadProgress,
  DownloadResult,
  DownloaderStatus,
  DownloaderToolHealth,
  DownloadSource,
  MediaDownloadRequest
} from "../types";
import { t, tMessage } from "../lib/i18n";

type DownloaderSection = "download" | "naming";
type TemplateField = "filename" | "folder";

type Props = {
  onDownloadMedia: (request: MediaDownloadRequest) => Promise<DownloadResult>;
  onGetStatus: () => Promise<DownloaderStatus>;
  onRepairTools: () => Promise<DownloaderStatus>;
  onCancel: () => Promise<void>;
  onSelectFolder: () => Promise<string | null>;
  onRevealDownload: (path: string) => Promise<void>;
};

const spotifyModes: Array<{ value: DownloadMode; label: string }> = [
  { value: "single", label: t("Track") },
  { value: "album", label: t("Album") },
  { value: "playlist", label: t("Playlist") }
];

const webModes: Array<{ value: DownloadMode; label: string }> = [
  { value: "single", label: t("Song") },
  { value: "playlist", label: t("Playlist") }
];

const DEFAULT_FILENAME_TEMPLATE = "{artist} - {title}";
const DEFAULT_FOLDER_TEMPLATE = "{album_artist}/{album}";
const FILENAME_TEMPLATE_STORAGE_KEY = "loavy.downloader.filenameTemplate";
const FOLDER_TEMPLATE_STORAGE_KEY = "loavy.downloader.folderTemplate";
const APPLY_FOLDER_TO_SINGLE_STORAGE_KEY = "loavy.downloader.applyFolderToSingle";
const DESTINATION_STORAGE_KEY = "loavy.downloader.destination";
const FORMAT_STORAGE_KEY = "loavy.downloader.format";
const COOKIES_STORAGE_KEY = "loavy.downloader.cookiesFromBrowser";
const COOKIE_BROWSERS: Array<{ value: string; label: string }> = [
  { value: "", label: t("Don't use") },
  { value: "firefox", label: t("Firefox (recommended)") },
  { value: "edge", label: t("Microsoft Edge") },
  { value: "chrome", label: t("Google Chrome") },
  { value: "brave", label: t("Brave") },
  { value: "opera", label: t("Opera") },
  { value: "vivaldi", label: t("Vivaldi") }
];

type QueuedDownload = { id: string; request: MediaDownloadRequest; label: string };
type QueueFailure = { id: string; request: MediaDownloadRequest; label: string; message: string };
const AUDIO_FORMATS: Array<{ value: DownloadFormat; label: string; description: string }> = [
  { value: "m4a", label: t("M4A"), description: t("Recommended") },
  { value: "mp3", label: t("MP3"), description: t("Widely compatible") },
  { value: "opus", label: t("Opus"), description: t("Smaller files") },
  { value: "flac", label: t("FLAC"), description: t("Converted audio") }
];
const TEMPLATE_TOKENS = [
  "{title}",
  "{artist}",
  "{artists}",
  "{album}",
  "{album_artist}",
  "{track}",
  "{total_tracks}",
  "{disc}",
  "{total_discs}",
  "{year}",
  "{date}",
  "{isrc}",
  "{playlist}",
  "{position}"
] as const;

export function DownloaderView({
  onDownloadMedia,
  onGetStatus,
  onRepairTools,
  onCancel,
  onSelectFolder,
  onRevealDownload
}: Props) {
  const [section, setSection] = useState<DownloaderSection>("download");
  const [source, setSource] = useState<DownloadSource>("spotify");
  const [mode, setMode] = useState<DownloadMode>("single");
  const [format, setFormat] = useState<DownloadFormat>(() => {
    const stored = readStoredString(FORMAT_STORAGE_KEY, "m4a");
    return AUDIO_FORMATS.find((option) => option.value === stored)?.value ?? "m4a";
  });
  const [urls, setUrls] = useState<Record<DownloadSource, string>>({ spotify: "", web: "" });
  const [destination, setDestination] = useState(() => readStoredString(DESTINATION_STORAGE_KEY, ""));
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [status, setStatus] = useState<DownloaderStatus | null>(null);
  const [result, setResult] = useState<DownloadResult | null>(null);
  const [error, setError] = useState<DownloadFailure | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [filenameTemplate, setFilenameTemplate] = useState(() => readStoredString(
    FILENAME_TEMPLATE_STORAGE_KEY,
    DEFAULT_FILENAME_TEMPLATE
  ));
  const [folderTemplate, setFolderTemplate] = useState(() => readStoredString(
    FOLDER_TEMPLATE_STORAGE_KEY,
    DEFAULT_FOLDER_TEMPLATE
  ));
  const [applyFolderToSingle, setApplyFolderToSingle] = useState(() => readStoredBoolean(
    APPLY_FOLDER_TO_SINGLE_STORAGE_KEY,
    false
  ));
  const [activeTemplateField, setActiveTemplateField] = useState<TemplateField>("filename");
  const [history, setHistory] = useState<HistoryEntry[]>(readHistory);
  const [cookiesFromBrowser, setCookiesFromBrowser] = useState(() => {
    const stored = readStoredString(COOKIES_STORAGE_KEY, "");
    return COOKIE_BROWSERS.some((option) => option.value === stored) ? stored : "";
  });
  const [queue, setQueue] = useState<QueuedDownload[]>([]);
  const [queueFailures, setQueueFailures] = useState<QueueFailure[]>([]);
  const [queueNotice, setQueueNotice] = useState<string | null>(null);
  const lifecycleRevision = useRef(0);
  const repairingRef = useRef(false);
  const operationRef = useRef(false);
  const downloadingRef = useRef(false);
  const lastRequestRef = useRef<MediaDownloadRequest | null>(null);
  const filenameTemplateRef = useRef<HTMLInputElement>(null);
  const folderTemplateRef = useRef<HTMLInputElement>(null);

  const url = urls[source];
  const detectedSpotifyMode = source === "spotify" ? spotifyModeFromUrl(url) : null;
  const availableModes = source === "spotify" ? spotifyModes : webModes;
  const busy = downloading || repairing;
  // While a download runs, the link field stays open so more links can be queued.
  const formLocked = repairing;

  useEffect(() => {
    storeDownloaderSetting(DESTINATION_STORAGE_KEY, destination);
  }, [destination]);

  useEffect(() => {
    storeDownloaderSetting(FORMAT_STORAGE_KEY, format);
  }, [format]);

  useEffect(() => {
    storeDownloaderSetting(FILENAME_TEMPLATE_STORAGE_KEY, filenameTemplate);
  }, [filenameTemplate]);

  useEffect(() => {
    storeDownloaderSetting(FOLDER_TEMPLATE_STORAGE_KEY, folderTemplate);
  }, [folderTemplate]);

  useEffect(() => {
    storeDownloaderSetting(APPLY_FOLDER_TO_SINGLE_STORAGE_KEY, String(applyFolderToSingle));
  }, [applyFolderToSingle]);

  useEffect(() => {
    storeDownloaderSetting(COOKIES_STORAGE_KEY, cookiesFromBrowser);
  }, [cookiesFromBrowser]);

  useEffect(() => {
    if (!queueNotice) return;
    const timer = window.setTimeout(() => setQueueNotice(null), 2600);
    return () => window.clearTimeout(timer);
  }, [queueNotice]);

  // Other pages (YouTube Music) can hand links to the download queue.
  const enqueueRef = useRef(enqueue);
  enqueueRef.current = enqueue;
  useEffect(() => {
    const onLinks = (event: Event) => {
      const detail = (event as CustomEvent<{ links?: unknown; cookiesFromBrowser?: unknown }>).detail;
      const browser = typeof detail?.cookiesFromBrowser === "string" && COOKIE_BROWSERS.some((option) => option.value === detail.cookiesFromBrowser) ? detail.cookiesFromBrowser : null;
      if (Array.isArray(detail?.links)) enqueueRef.current(detail.links.filter((link): link is string => typeof link === "string"), browser);
    };
    window.addEventListener("loavy:download-links", onLinks);
    return () => window.removeEventListener("loavy:download-links", onLinks);
  }, []);

  // Start the next queued link as soon as the current job is finished.
  useEffect(() => {
    if (downloading || repairing || operationRef.current || downloadingRef.current) return;
    const next = queue[0];
    if (!next) return;
    setQueue((current) => current.slice(1));
    void runDownload(next.request, { fromQueue: true, label: next.label });
    // runDownload only reads refs and setters, so it is safe to omit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloading, repairing, queue]);
  useEffect(() => {
    let disposed = false;
    const statusRevision = lifecycleRevision.current;
    void onGetStatus()
      .then((nextStatus) => {
        if (disposed) return;
        setStatus(nextStatus);
        if (lifecycleRevision.current === statusRevision) {
          downloadingRef.current = nextStatus.running;
          setDownloading(nextStatus.running);
        }
      })
      .catch(() => {
        // A status check should not prevent the user from attempting a download.
      });

    const unlistenProgress = listen<DownloadProgress>("download://progress", (event) => {
      if (disposed) return;
      lifecycleRevision.current += 1;
      setProgress(event.payload);
      if (!repairingRef.current) {
        downloadingRef.current = true;
        setDownloading(true);
      }
    });
    const unlistenCompleted = listen<DownloadResult>("download://completed", (event) => {
      // The invoke promise owns jobs started here. Handling its terminal event
      // as well would unlock the form before the promise has settled.
      if (disposed || operationRef.current) return;
      downloadingRef.current = false;
      lifecycleRevision.current += 1;
      setResult(event.payload);
      rememberDownload(historyEntry(event.payload, { source: event.payload.source, url: event.payload.url, destinationDir: event.payload.destination || null, mode: event.payload.mode, format: event.payload.format, filenameTemplate: readStoredString(FILENAME_TEMPLATE_STORAGE_KEY, DEFAULT_FILENAME_TEMPLATE), folderTemplate: readStoredString(FOLDER_TEMPLATE_STORAGE_KEY, DEFAULT_FOLDER_TEMPLATE), applyFolderToSingle: readStoredBoolean(APPLY_FOLDER_TO_SINGLE_STORAGE_KEY, false) }));
      setSource(event.payload.source);
      setMode(event.payload.mode);
      setFormat(event.payload.format);
      setProgress(null);
      setError(null);
      setDownloading(false);
      setCancelling(false);
      void onGetStatus().then(setStatus).catch(() => undefined);
    });
    const unlistenFailed = listen<unknown>("download://failed", (event) => {
      if (disposed || operationRef.current) return;
      downloadingRef.current = false;
      lifecycleRevision.current += 1;
      setError(normalizeDownloadFailure(event.payload));
      setProgress(null);
      setDownloading(false);
      setCancelling(false);
      void onGetStatus().then(setStatus).catch(() => undefined);
    });
    // Observe rejections immediately, including in browser-only previews.
    const listeners = Promise.allSettled([unlistenProgress, unlistenCompleted, unlistenFailed]);
    return () => {
      disposed = true;
      void listeners.then((results) => results.forEach((entry) => {
        if (entry.status === "fulfilled") entry.value();
      }));
    };
  }, [onGetStatus]);

  function rememberDownload(entry: HistoryEntry) {
    if (entry.count <= 0 && !entry.skipped) return;
    setHistory((current) => {
      const next = [entry, ...current.filter((item) => item.request.url !== entry.request.url || item.format !== entry.format)].slice(0, 12);
      storeDownloaderSetting(HISTORY_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }

  function clearHistory() {
    setHistory([]);
    storeDownloaderSetting(HISTORY_STORAGE_KEY, "[]");
  }

  const percent = useMemo(() => {
    if (progress?.percent !== null && progress?.percent !== undefined) {
      return Math.min(100, Math.max(0, Math.round(progress.percent)));
    }
    if (!progress?.totalBytes) return null;
    return Math.min(100, Math.round((progress.bytesWritten / progress.totalBytes) * 100));
  }, [progress]);

  function buildRequest(link: string): { request: MediaDownloadRequest } | { error: string } {
    const trimmedUrl = normalizeLink(link);
    if (!trimmedUrl) {
      return { error: source === "spotify" ? t("Paste a Spotify track, album, or playlist link.") : t("Enter a {0} link.", mode === "playlist" ? t("playlist") : t("media")) };
    }
    const spotifyLink = isSpotifyLink(trimmedUrl);
    const linkSource: DownloadSource = spotifyLink ? "spotify" : "web";
    let requestMode = mode;
    if (linkSource === "spotify") {
      requestMode = spotifyModeFromUrl(trimmedUrl) ?? (spotifyLink ? "single" : mode);
    } else {
      if (!isHttpUrl(trimmedUrl)) return { error: t("Enter a valid http:// or https:// link.") };
      // Use the chosen type for the link in the box; guess it for other links.
      if (source !== "web" || normalizeLink(url) !== trimmedUrl) requestMode = webModeFromUrl(trimmedUrl);
      if (requestMode === "album") requestMode = "single";
    }
    return {
      request: {
        source: linkSource,
        url: trimmedUrl,
        destinationDir: destination.trim() || null,
        mode: requestMode,
        format,
        filenameTemplate,
        folderTemplate,
        applyFolderToSingle,
        cookiesFromBrowser: cookiesFromBrowser || null
      }
    };
  }

  /** Adds links to the queue. Returns how many were added. */
  function enqueue(links: string[], signInBrowser?: string | null) {
    const additions: QueuedDownload[] = [];
    for (const link of links) {
      const built = buildRequest(link);
      if ("error" in built) {
        setError(localFailure(built.error));
        continue;
      }
      // Links from a signed-in YouTube Music page use that sign-in when none is set here.
      const request = signInBrowser && !built.request.cookiesFromBrowser ? { ...built.request, cookiesFromBrowser: signInBrowser } : built.request;
      additions.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, request, label: describeLink(request.url) });
    }
    if (additions.length) {
      setQueue((current) => [...current, ...additions.filter((item) => !current.some((queued) => queued.request.url === item.request.url))]);
      setQueueNotice(additions.length === 1 ? t("Added to the queue: {0}", additions[0].label) : t("{0} links added to the queue", additions.length));
    }
    return additions.length;
  }

  async function handleDownload(event: FormEvent) {
    event.preventDefault();
    if (section !== "download" || repairing) return;
    const links = splitLinks(url);
    if (links.length === 0) {
      setError(localFailure(source === "spotify" ? t("Paste a Spotify track, album, or playlist link.") : t("Enter a {0} link.", mode === "playlist" ? t("playlist") : t("media"))));
      return;
    }
    if (downloading && !queueable) return;
    if (downloading || links.length > 1) {
      if (enqueue(links) > 0) setUrls((current) => ({ ...current, [source]: "" }));
      return;
    }
    const built = buildRequest(links[0]);
    if ("error" in built) {
      setError(localFailure(built.error));
      return;
    }
    setMode(built.request.mode);
    await runDownload(built.request);
  }

  async function runDownload(request: MediaDownloadRequest, options: { fromQueue?: boolean; label?: string } = {}) {
    if (operationRef.current || downloadingRef.current) return;
    operationRef.current = true;
    downloadingRef.current = true;
    request = { ...request, cookiesFromBrowser: cookiesFromBrowser || null };
    if (!options.fromQueue) {
      setSection("download");
      setSource(request.source);
      setMode(request.mode);
      setFormat(request.format);
      setUrls((current) => ({ ...current, [request.source]: request.url }));
    }
    lastRequestRef.current = { ...request };
    lifecycleRevision.current += 1;
    setDownloading(true);
    setCancelling(false);
    setProgress(null);
    setResult(null);
    setError(null);
    try {
      const nextResult = await onDownloadMedia(request);
      setResult(nextResult);
      rememberDownload(historyEntry(nextResult, request));
      setProgress(null);
    } catch (downloadError) {
      const failure = normalizeDownloadFailure(downloadError);
      setError(failure);
      if (options.fromQueue && failure.category !== "cancelled") {
        setQueueFailures((current) => [...current, { id: `${Date.now()}`, request, label: options.label || describeLink(request.url), message: failure.message }].slice(-10));
      }
      setProgress(null);
    } finally {
      operationRef.current = false;
      downloadingRef.current = false;
      lifecycleRevision.current += 1;
      setDownloading(false);
      setCancelling(false);
      window.dispatchEvent(new CustomEvent("loavy:downloader-idle"));
      // Tool health is auxiliary; a failed refresh must not erase saved files.
      void onGetStatus().then(setStatus).catch(() => undefined);
    }
  }

  async function repairTools() {
    if (operationRef.current || downloadingRef.current) return;
    operationRef.current = true;
    lifecycleRevision.current += 1;
    repairingRef.current = true;
    setRepairing(true);
    setSection("download");
    setProgress(null);
    setResult(null);
    setError(null);
    try {
      setStatus(await onRepairTools());
    } catch (repairError) {
      setError(localFailure(t("Could not repair the downloader tools: {0}", errorMessage(repairError))));
    } finally {
      operationRef.current = false;
      lifecycleRevision.current += 1;
      repairingRef.current = false;
      setRepairing(false);
      window.dispatchEvent(new CustomEvent("loavy:downloader-idle"));
      setCancelling(false);
      setProgress(null);
      void onGetStatus().then(setStatus).catch(() => undefined);
    }
  }

  async function chooseFolder() {
    try {
      const folder = await onSelectFolder();
      if (folder) setDestination(folder);
    } catch (folderError) {
      setError(localFailure(t("Could not open the folder picker: {0}", errorMessage(folderError))));
    }
  }

  async function revealDownload(path: string) {
    try {
      await onRevealDownload(path);
    } catch (revealError) {
      setError(localFailure(t("Could not show the saved files: {0}", errorMessage(revealError))));
    }
  }

  async function pasteUrl() {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      const links = splitLinks(text);
      if (links.length > 1 || (links.length === 1 && downloading)) enqueue(links);
      else if (text) changeUrl(links[0] || text);
    } catch {
      setError(localFailure(t("Clipboard access is unavailable. Paste your link into the URL field.")));
    }
  }

  function handleUrlPaste(event: ClipboardEvent<HTMLInputElement>) {
    const links = splitLinks(event.clipboardData.getData("text"));
    if (links.length > 1) {
      event.preventDefault();
      enqueue(links);
    }
  }

  function removeQueued(id: string) {
    setQueue((current) => current.filter((item) => item.id !== id));
  }

  function retryFailure(failure: QueueFailure) {
    setQueueFailures((current) => current.filter((item) => item.id !== failure.id));
    setQueue((current) => [...current, { id: failure.id, request: failure.request, label: failure.label }]);
  }

  async function cancelDownload() {
    setCancelling(true);
    try {
      await onCancel();
    } catch (cancelError) {
      setError(localFailure(errorMessage(cancelError)));
      setCancelling(false);
    }
  }

  function changeSource(nextSource: DownloadSource) {
    if (formLocked || source === nextSource) return;
    setSource(nextSource);
    if (nextSource === "spotify") {
      const storedMode = spotifyModeFromUrl(urls.spotify);
      if (storedMode) setMode(storedMode);
    } else if (mode === "album") {
      setMode("single");
    }
    setResult(null);
    setError(null);
    setProgress(null);
  }

  function changeUrl(nextUrl: string) {
    if (splitLinks(nextUrl).length > 1) {
      // Several links: keep the current settings; they'll be queued on submit.
      setUrls((current) => ({ ...current, [source]: nextUrl }));
      setError(null);
      return;
    }
    const normalized = normalizeLink(nextUrl);
    const inferredMode = spotifyModeFromUrl(normalized);
    const nextSource = isSpotifyLink(normalized) ? "spotify" : isHttpUrl(normalized) ? "web" : source;
    setSource(nextSource);
    setUrls((current) => ({ ...current, [nextSource]: nextUrl }));
    setError(null);
    setResult(null);
    lastRequestRef.current = null;
    if (inferredMode) setMode(inferredMode);
    else if (nextSource === "web" && (nextSource !== source || mode === "album") && isHttpUrl(normalized)) setMode(webModeFromUrl(normalized));
  }

  function reset() {
    lastRequestRef.current = null;
    setUrls((current) => ({ ...current, [source]: "" }));
    setResult(null);
    setError(null);
    setProgress(null);
  }

  function insertTemplateToken(token: string) {
    if (formLocked) return;
    const input = activeTemplateField === "filename" ? filenameTemplateRef.current : folderTemplateRef.current;
    const currentValue = activeTemplateField === "filename" ? filenameTemplate : folderTemplate;
    const setValue = activeTemplateField === "filename" ? setFilenameTemplate : setFolderTemplate;
    const selectionStart = input?.selectionStart ?? currentValue.length;
    const selectionEnd = input?.selectionEnd ?? selectionStart;
    const nextValue = `${currentValue.slice(0, selectionStart)}${token}${currentValue.slice(selectionEnd)}`;
    const nextCaretPosition = selectionStart + token.length;

    setValue(nextValue);
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(nextCaretPosition, nextCaretPosition);
    });
  }

  function resetFilenameTemplate() {
    setFilenameTemplate(DEFAULT_FILENAME_TEMPLATE);
    setActiveTemplateField("filename");
    requestAnimationFrame(() => filenameTemplateRef.current?.focus());
  }

  function resetFolderTemplate() {
    setFolderTemplate(DEFAULT_FOLDER_TEMPLATE);
    setActiveTemplateField("folder");
    requestAnimationFrame(() => folderTemplateRef.current?.focus());
  }

  const progressSource = progress?.source ?? source;
  const itemLabel = repairing
    ? t("Repairing managed tools")
    : progress?.itemIndex
    ? `${progress.phase === "matching" ? t("Finding song") : t("Song")} ${progress.itemIndex}${progress.itemCount ? t(" of {0}", progress.itemCount) : ""}`
    : progress
      ? phaseLabel(progress.phase, progressSource)
      : source === "spotify"
        ? t("Preparing Spotify match")
        : mode === "playlist"
          ? t("Preparing playlist")
          : t("Preparing song");
  const progressTitle = progress?.title || phaseFallback(progress?.phase, progressSource, format);
  const actionLabel = downloadActionLabel(source, detectedSpotifyMode ?? mode);
  const filenamePreview = `${renderTemplatePreview(filenameTemplate) || t("Untitled")}.${format}`;
  const folderPreview = renderTemplatePreview(folderTemplate, true);
  const useFolder = folderPreview && !(source === "spotify" && mode === "playlist")
    && (mode !== "single" || applyFolderToSingle);
  const outputPreview = `${useFolder ? `${folderPreview}/` : ""}${filenamePreview}`;

  const detected = detectLink(normalizeLink(url));
  const pendingLinks = splitLinks(url).length;
  // While downloading, a different link in the box can be queued; the running
  // link itself can't be added twice.
  const queueable = downloading && !!url.trim() && (pendingLinks > 1 || normalizeLink(url) !== lastRequestRef.current?.url);
  // spotDL is only a fallback for Spotify links and is installed on demand.
  const toolHealth = status ? [status.ytDlp, status.ffmpeg, status.jsRuntime] : [];
  const toolsReady = toolHealth.length > 0 && toolHealth.every((health) => health?.state === "ready" || health?.state === "updateAvailable");
  const toolsSummary = !status ? t("Checking tools") : toolsReady ? t("Tools ready") : t("Tools need repair");
  const stepIndex = repairing ? -1 : progress ? PHASE_STEPS.findIndex((step) => step.phases.includes(progress.phase)) : 0;

  return (
    <section className="downloaderView dlView" aria-labelledby="downloader-title" data-busy={busy}>
      <header className="dlHeader">
        <div className="dlHeaderText">
          <h2 id="downloader-title">{t("Downloader")}</h2>
          <p>{t("Paste a link from Spotify, YouTube or SoundCloud and keep the song in your collection.")}</p>
        </div>
        <details className="downloaderTools">
          <summary><span className="dlToolsDot" data-state={!status ? "checking" : toolsReady ? "ready" : "repair"} />{toolsSummary}</summary>
          <div className="downloaderStatuses" aria-label={t("Downloader tool status")}>
            <ToolStatusPill label={t("yt-dlp")} health={status?.ytDlp} />
            <ToolStatusPill label={t("FFmpeg")} health={status?.ffmpeg} />
            <ToolStatusPill label={status?.jsRuntime.provider || t("Deno")} health={status?.jsRuntime} />
            <ToolStatusPill label={t("spotDL (fallback)")} health={status?.spotdl} optional />
            <p>{t("Installed and kept up to date automatically on Windows. yt-dlp is checked for updates every few hours, because YouTube changes often.")}</p>
            <button type="button" className="downloaderRepairButton" onClick={() => void repairTools()} disabled={downloading || repairing}>
              {repairing ? <LoaderCircle size={14} className="spin" /> : <Wrench size={14} />}
              {repairing ? t("Repairing tools") : t("Repair tools")}
            </button>
          </div>
        </details>
      </header>

      <div className="dlLayout">
      <form className="downloadSurface dlSurface" onSubmit={handleDownload}>
        <div className="downloadSectionTabs" role="tablist" aria-label={t("Downloader settings")} onKeyDown={navigateTabList}>
          <button id="downloader-download-tab" type="button" role="tab" aria-selected={section === "download"} tabIndex={section === "download" ? 0 : -1} aria-controls="downloader-download-panel" className={section === "download" ? "active" : ""} onClick={() => setSection("download")}>
            <Download size={15} /> {t("Download")}
          </button>
          <button id="downloader-naming-tab" type="button" role="tab" aria-selected={section === "naming"} tabIndex={section === "naming" ? 0 : -1} aria-controls="downloader-naming-panel" className={section === "naming" ? "active" : ""} onClick={() => setSection("naming")} disabled={repairing}>
            <ListMusic size={15} /> {t("Options")}
          </button>
        </div>

        <div id="downloader-download-panel" className="downloadSectionPanel downloadMainPanel" role="tabpanel" aria-labelledby="downloader-download-tab" hidden={section !== "download"}>
          <div className="dlLinkCard" data-kind={detected?.kind || "empty"}>
            <label className="downloadField downloadUrlField">
              <span className="dlVisuallyHidden">{source === "spotify" ? t("Spotify URL") : mode === "playlist" ? t("Playlist URL") : t("Media URL")}</span>
              <div className="downloadUrlControl">
                <span className="dlLinkIcon" aria-hidden="true">{detected ? <SourceGlyph kind={detected.kind} /> : <Link2 size={20} />}</span>
                <input
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  value={url}
                  onChange={(event) => changeUrl(event.target.value)}
                  onPaste={handleUrlPaste}
                  placeholder={downloading ? t("Paste another link to add it to the queue") : source === "spotify" ? t("Paste a Spotify link") : mode === "playlist" ? t("Paste a playlist link") : t("Paste a YouTube or SoundCloud link")}
                  aria-describedby="download-link-status"
                  disabled={formLocked}
                  required={section === "download"}
                  spellCheck={false}
                />
                <button type="button" className="downloadPasteButton" onClick={() => void pasteUrl()} disabled={formLocked} title={t("Paste links from the clipboard (several links are queued)")}><ClipboardPaste size={15} /> {t("Paste")}</button>
              </div>
            </label>
            <div className="dlLinkMeta">
              <span id="download-link-status" className="dlDetected" data-kind={detected?.kind || "empty"}>
                {pendingLinks > 1 ? t("{0} links, they'll be queued", pendingLinks) : detected ? <>{detected.label}{source === "spotify" && detectedSpotifyMode ? ` ${modeName(detectedSpotifyMode)}` : ""}</> : t("Spotify, YouTube, SoundCloud and many more sites work. Paste several links to queue them.")}
              </span>
              <div className="downloadSourceTabs" role="tablist" aria-label={t("Download source")} onKeyDown={navigateTabList}>
                <button id="spotify-source-tab" type="button" role="tab" aria-selected={source === "spotify"} tabIndex={source === "spotify" ? 0 : -1} aria-controls="download-source-panel" className={source === "spotify" ? "active" : ""} onClick={() => changeSource("spotify")} disabled={formLocked}>
                  <Disc3 size={15} /><span>{t("Spotify")}</span>
                </button>
                <button id="web-source-tab" type="button" role="tab" aria-selected={source === "web"} tabIndex={source === "web" ? 0 : -1} aria-controls="download-source-panel" className={source === "web" ? "active" : ""} onClick={() => changeSource("web")} disabled={formLocked}>
                  <Globe2 size={15} /><span>{t("Other sites")}</span>
                </button>
              </div>
            </div>
          </div>

          <div id="download-source-panel" className="downloadSourcePanel" role="tabpanel" aria-labelledby={source === "spotify" ? "spotify-source-tab" : "web-source-tab"}>
            <div className="dlRow">
              <span className="dlRowLabel">{t("Get")}</span>
              <div className={availableModes.length === 3 ? "downloadMode threeOptions" : "downloadMode"} aria-label={t("Download type")}>
                {availableModes.map((option) => {
                  const urlLocksMode = source === "spotify" && detectedSpotifyMode !== null;
                  return (
                    <button key={option.value} type="button" className={mode === option.value ? "active" : ""} aria-pressed={mode === option.value} onClick={() => setMode(option.value)} disabled={formLocked || (urlLocksMode && detectedSpotifyMode !== option.value)} title={urlLocksMode && detectedSpotifyMode !== option.value ? t("The Spotify link decides this") : undefined}>
                      {option.value === "playlist" ? <ListMusic size={15} /> : option.value === "album" ? <Disc3 size={15} /> : <Music2 size={15} />}
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
            {source === "spotify" && <p id="spotify-download-note" className="downloadSourceNote"><Info size={14} />{t("Spotify gives the song details and cover; Loavy finds the same recording on YouTube Music (matching length and artist). Connect Spotify on the Spotify page to get whole private playlists.")}</p>}
          </div>

          <fieldset className="downloadFormats" disabled={formLocked}>
            <legend className="dlVisuallyHidden">{t("Audio format")}</legend>
            <div className="dlRow"><span className="dlRowLabel" aria-hidden="true">{t("Format")}</span><div className="dlFormatList">{AUDIO_FORMATS.map((option) => (
              <label key={option.value} className={format === option.value ? "selected" : ""} title={option.description}>
                <input type="radio" name="audio-format" value={option.value} checked={format === option.value} onChange={() => setFormat(option.value)} />
                <strong>{option.label}</strong><small>{option.description}</small>
              </label>
            ))}</div></div>
          </fieldset>
          {format === "flac" && <p className="downloadFieldHint">{t("FLAC keeps what the source has; it can't add quality that isn't there.")}</p>}

          <div className="dlRow dlSaveRow">
            <span className="dlRowLabel">{t("Save to")}</span>
            <label className="downloadField dlSaveField">
              <span className="dlVisuallyHidden">{t("Save to folder")}</span>
              <div className="pathPicker">
                <button type="button" className="iconButton borderedIconButton" onClick={chooseFolder} disabled={formLocked} title={t("Choose folder")} aria-label={t("Choose download folder")}><FolderOpen size={17} /></button>
                <input value={destination} onChange={(event) => setDestination(event.target.value)} placeholder={t("Downloads\\Loavy Player")} disabled={formLocked} />
              </div>
            </label>
          </div>

          <div className="downloadOutputPreview"><Music2 size={15} /><div><span>{t("Saved as")}</span><output>{outputPreview}</output></div><button type="button" onClick={() => setSection("naming")} disabled={formLocked}>{t("Change")}</button></div>

          {(downloading || repairing) && (
            <div className="downloadProgress dlProgress" aria-live="polite" role="status">
              <div className="dlProgressTop">
                <span className="dlProgressDisc" aria-hidden="true"><Disc3 size={26} /></span>
                <div className="downloadProgressMeta">
                  <span>{sourceName(progressSource)}, {itemLabel.toLowerCase()}</span>
                  <strong>{progressTitle}</strong>
                </div>
                <span className="dlPercent">{percent !== null ? `${percent}%` : ""}</span>
              </div>
              <div className={percent === null ? "progressTrack indeterminate" : "progressTrack"}><span style={percent === null ? undefined : { width: `${percent}%` }} /></div>
              {!repairing && <ol className="dlSteps" aria-label={t("Download steps")}>
                {PHASE_STEPS.map((step, index) => ({ step, index })).filter(({ step }) => progressSource === "spotify" || step.label !== "Match").map(({ step, index }, position) => <li key={step.label} data-state={index < stepIndex ? "done" : index === stepIndex ? "current" : "todo"}><span>{index < stepIndex ? <Check size={11} strokeWidth={3} /> : position + 1}</span>{step.label}</li>)}
              </ol>}
              {(progress?.bytesWritten || progress?.totalBytes) ? <small className="dlBytes">{progress?.bytesWritten ? formatBytes(progress.bytesWritten) : ""}{progress?.totalBytes ? t(" of {0}", formatBytes(progress.totalBytes)) : ""}</small> : null}
            </div>
          )}

          {error && (
            <div className="downloadNotice error downloadFailureNotice" role="alert">
              <Info size={18} aria-hidden="true" />
              <div>
                <strong>{tMessage(error.message)}</strong>
                <span>{failureHint(error)}</span>
                <div className="downloadFailureActions">
                  {lastRequestRef.current && error.category !== "cancelled" && (
                    <button type="button" className="secondaryAction" onClick={() => void runDownload({ ...lastRequestRef.current! })} disabled={downloading || repairing}><RotateCcw size={15} /> {t("Try again")}</button>
                  )}
                  {error.category === "botCheck" && !cookiesFromBrowser && (
                    <button type="button" className="secondaryAction" onClick={() => setSection("naming")} disabled={repairing}><KeyRound size={15} /> {t("Use my YouTube sign-in")}</button>
                  )}
                  {["jsRuntime", "unknown", "extractor", "forbidden", "tools"].includes(error.category) && (
                    <button type="button" className="secondaryAction" onClick={() => void repairTools()} disabled={downloading || repairing}><Wrench size={15} /> {t("Repair tools")}</button>
                  )}
                </div>
                {error.diagnostic && (
                  <details className="downloadFailureDetails">
                    <summary>{t("Show technical details")}</summary>
                    <pre>{formatDiagnostic(error)}</pre>
                  </details>
                )}
              </div>
            </div>
          )}

          {result && (
            <div className="downloadResult" aria-live="polite">
              <div className="downloadResultHeader">
                <span className="dlResultIcon"><CheckCircle2 size={22} /></span>
                <div>
                  <strong>{result.downloadedCount > 0 ? t("{0} {1} saved", result.downloadedCount, result.downloadedCount === 1 ? t("song") : t("songs")) : result.skippedCount ? t("Everything was already saved") : t("No new files saved")}</strong>
                  <span title={result.destination}>{result.destination}</span>
                  <small className="downloadResultMeta">{sourceName(result.source)}, {result.format.toUpperCase()}{result.skippedCount ? t(", {0} already in the folder", result.skippedCount) : ""}</small>
                </div>
                <button type="button" className="secondaryAction" onClick={() => void revealDownload(result.files[0] || result.destination)}><FolderOpen size={15} /> {t("Show files")}</button>
              </div>
              {(result.failedCount > 0 || result.warnings.length > 0) && (
                <div className="downloadPartialNotice" role="status">
                  <Info size={16} />
                  <div>
                    <strong>{result.failedCount > 0 ? t("{0} {1} couldn't be saved", result.failedCount, result.failedCount === 1 ? t("song") : t("songs")) : t("A few things to know")}</strong>
                    <span>{result.warnings[0] || t("The other files were saved.")}</span>
                    {result.warnings.length > 1 && <details><summary>{t("Show all {0} notes", result.warnings.length)}</summary><ul>{result.warnings.slice(1).map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
                  </div>
                </div>
              )}
              {result.files.length > 0 && (
                <div className="downloadedFiles">
                  {result.files.slice(0, 6).map((file) => <button type="button" key={file} onClick={() => void revealDownload(file)} title={file}><Music2 size={14} /><span>{fileName(file)}</span><FolderOpen size={14} /></button>)}
                  {result.files.length > 6 && <span>{t("and {0} more", result.files.length - 6)}</span>}
                </div>
              )}
            </div>
          )}

          <div className="downloadActions">
            <button className="primaryAction dlGo" type="submit" disabled={repairing || !url.trim() || (downloading && !queueable)}>
              {downloading && !queueable ? <LoaderCircle size={18} className="spin" /> : queueable || pendingLinks > 1 ? <ListMusic size={18} /> : <Download size={18} />}
              {repairing ? t("Repairing tools") : queueable ? t("Add to queue") : downloading ? t("Downloading") : pendingLinks > 1 ? t("Queue {0} links", pendingLinks) : actionLabel}
            </button>
            {(downloading || repairing) && (
              <button className="secondaryAction dangerAction" type="button" onClick={() => void cancelDownload()} disabled={cancelling}>
                <Square size={13} fill="currentColor" /> {cancelling ? t("Stopping") : repairing ? t("Cancel repair") : t("Cancel")}
              </button>
            )}
            {!downloading && !repairing && (result || error) && (
              <button className="secondaryAction" type="button" onClick={reset}><RotateCcw size={15} /> {t("New download")}</button>
            )}
          </div>
          {queueNotice && <p className="dlQueueNotice" role="status"><Check size={14} /> {queueNotice}</p>}
          {(queue.length > 0 || queueFailures.length > 0) && (
            <section className="dlQueue" aria-labelledby="dl-queue-title">
              <header>
                <h3 id="dl-queue-title">{t("Up next")} {queue.length > 0 && <span>{queue.length}</span>}</h3>
                {queue.length > 1 && <button type="button" className="dlHistoryClear" onClick={() => setQueue([])}>{t("Clear queue")}</button>}
              </header>
              <ol>
                {queue.map((item, index) => (
                  <li key={item.id}>
                    <span className="dlQueueIndex">{index + 1}</span>
                    <span className="dlHistoryIcon" data-kind={detectLink(item.request.url)?.kind || "web"}><SourceGlyph kind={detectLink(item.request.url)?.kind || "web"} /></span>
                    <div className="dlHistoryText"><strong title={item.request.url}>{item.label}</strong><small>{item.request.format.toUpperCase()}{index === 0 && downloading ? t(", starts next") : ""}</small></div>
                    <button type="button" className="iconButton" onClick={() => removeQueued(item.id)} aria-label={t("Remove {0} from the queue", item.label)} title={t("Remove from queue")}><X size={15} /></button>
                  </li>
                ))}
                {queueFailures.map((item) => (
                  <li key={item.id} className="dlQueueFailed">
                    <span className="dlQueueIndex" aria-hidden="true">!</span>
                    <span className="dlHistoryIcon" data-kind={detectLink(item.request.url)?.kind || "web"}><SourceGlyph kind={detectLink(item.request.url)?.kind || "web"} /></span>
                    <div className="dlHistoryText"><strong title={item.request.url}>{item.label}</strong><small title={item.message}>{t("Failed: {0}", tMessage(item.message))}</small></div>
                    <button type="button" className="iconButton" onClick={() => retryFailure(item)} aria-label={t("Try {0} again", item.label)} title={t("Try again")}><RotateCcw size={15} /></button>
                    <button type="button" className="iconButton" onClick={() => setQueueFailures((current) => current.filter((entry) => entry.id !== item.id))} aria-label={t("Dismiss {0}", item.label)} title={t("Dismiss")}><X size={15} /></button>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <p className="downloadLibraryHint">{t("Songs show up in your library when they're saved inside one of your music folders. Songs that are already in the folder are skipped, so you can run a playlist again to get only what's new.")}</p>
        </div>

        <div id="downloader-naming-panel" className="downloadSectionPanel downloadNamingPanel" role="tabpanel" aria-labelledby="downloader-naming-tab" hidden={section !== "naming"}>
          <div className="namingPanelHeader">
            <div>
              <h3>{t("File and folder names")}</h3>
              <p>{t("Built from each song's details. Changes are saved automatically.")}</p>
            </div>
            {downloading && <span className="namingLockedNotice">{t("Changes apply to the next download")}</span>}
          </div>

          <div className="namingTemplateGrid">
            <section className="namingTemplateCard" aria-labelledby="filename-template-label">
              <div className="namingFieldHeader">
                <label id="filename-template-label" htmlFor="filename-template">{t("File name")}</label>
                <button type="button" className="namingResetButton" onClick={resetFilenameTemplate} disabled={formLocked} title={t("Reset filename template")} aria-label={t("Reset filename template to artist and title")}><RotateCcw size={14} /> {t("Reset")}</button>
              </div>
              <div className="namingTemplateControl">
                <input id="filename-template" ref={filenameTemplateRef} value={filenameTemplate} onChange={(event) => setFilenameTemplate(event.target.value)} onFocus={() => setActiveTemplateField("filename")} disabled={formLocked} autoComplete="off" spellCheck={false} maxLength={512} aria-describedby="filename-template-help filename-template-preview" />
              </div>
              <p id="filename-template-help" className="namingFieldHelp">{t("The right extension is added for you.")}</p>
              <div id="filename-template-preview" className="namingPreview" aria-live="polite"><span>{t("Preview")}</span><output>{filenamePreview}</output></div>
            </section>

            <section className="namingTemplateCard" aria-labelledby="folder-template-label">
              <div className="namingFieldHeader">
                <label id="folder-template-label" htmlFor="folder-template">{t("Folders")}</label>
                <button type="button" className="namingResetButton" onClick={resetFolderTemplate} disabled={formLocked} title={t("Reset folder template")} aria-label={t("Reset folder template to album artist and album")}><RotateCcw size={14} /> {t("Reset")}</button>
              </div>
              <div className="namingTemplateControl">
                <input id="folder-template" ref={folderTemplateRef} value={folderTemplate} onChange={(event) => setFolderTemplate(event.target.value)} onFocus={() => setActiveTemplateField("folder")} disabled={formLocked} autoComplete="off" spellCheck={false} maxLength={512} aria-describedby="folder-template-help folder-template-preview" />
              </div>
              <label id="folder-template-help" className="namingFolderToggle">
                <span>
                  <strong>{t("Use folders for single songs")}</strong>
                  <small>{t("Albums and playlists from other sites always use folders. Spotify playlists stay together in one place.")}</small>
                </span>
                <input type="checkbox" role="switch" checked={applyFolderToSingle} onChange={(event) => setApplyFolderToSingle(event.target.checked)} disabled={formLocked} />
              </label>
              <div id="folder-template-preview" className="namingPreview" aria-live="polite"><span>{t("Preview")}</span><output>{folderPreview ? `${folderPreview}/` : t("No subfolder")}</output></div>
            </section>
          </div>

          <section className="namingTemplateCard dlSignInCard" aria-labelledby="youtube-signin-label">
            <div className="namingFieldHeader">
              <label id="youtube-signin-label" htmlFor="youtube-signin"><KeyRound size={14} /> {t("YouTube sign-in")}</label>
            </div>
            <p className="namingFieldHelp">{t("If YouTube says “confirm you're not a bot”, Loavy can borrow the YouTube sign-in from a browser on this computer. Nothing is stored or sent anywhere else. Firefox works best; Chrome and Edge must be closed while downloading.")}</p>
            <select id="youtube-signin" className="dlSelect" value={cookiesFromBrowser} onChange={(event) => setCookiesFromBrowser(event.target.value)} disabled={formLocked}>
              {COOKIE_BROWSERS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </section>

          <div className="namingTokenSection" aria-labelledby="naming-token-heading">
            <div className="namingTokenHeader">
              <strong id="naming-token-heading">{t("Song details you can use")}</strong>
              <span>{t("Click to add to the {0}", activeTemplateField === "filename" ? t("file name") : t("folders"))}</span>
            </div>
            <div className="namingTokenList" role="group" aria-label={t("Template tokens")}>
              {TEMPLATE_TOKENS.map((token) => (
                <button key={token} type="button" className="namingTokenChip" onClick={() => insertTemplateToken(token)} disabled={formLocked} aria-label={t("Insert {0} into {1} template", token, activeTemplateField)}>{token}</button>
              ))}
            </div>
          </div>
        </div>
      </form>

      <aside className="dlSide">
        <section className="dlHistory" aria-labelledby="dl-history-title">
          <header><h3 id="dl-history-title">{t("Recent downloads")}</h3>{history.length > 0 && <button type="button" className="dlHistoryClear" onClick={clearHistory}>{t("Clear")}</button>}</header>
          {history.length ? <ul>
            {history.map((entry) => (
              <li key={entry.id}>
                <span className="dlHistoryIcon" data-kind={entry.kind}><SourceGlyph kind={entry.kind} /></span>
                <div className="dlHistoryText">
                  <strong title={entry.title}>{entry.title}</strong>
                  <small>{entry.count} {entry.count === 1 ? t("song") : t("songs")}{entry.skipped ? t(" (+{0} already saved)", entry.skipped) : ""}, {entry.format.toUpperCase()}, {timeAgo(entry.at)}{entry.failed ? t(", {0} failed", entry.failed) : ""}</small>
                </div>
                <div className="dlHistoryActions">
                  {entry.firstFile && <button type="button" className="iconButton" onClick={() => void revealDownload(entry.firstFile!)} title={t("Show files")} aria-label={t("Show files for {0}", entry.title)}><FolderOpen size={15} /></button>}
                  <button type="button" className="iconButton" onClick={() => downloading ? setQueue((current) => [...current, { id: `${Date.now()}`, request: { ...entry.request }, label: entry.title }]) : void runDownload({ ...entry.request })} disabled={repairing} title={downloading ? t("Add to the queue") : t("Download again")} aria-label={t("Download {0} again", entry.title)}><RotateCcw size={15} /></button>
                </div>
              </li>
            ))}
          </ul> : <div className="dlHistoryEmpty"><span aria-hidden="true"><Download size={20} /></span><strong>{t("Nothing downloaded yet")}</strong><small>{t("Songs you save show up here, so you can open them or grab them again.")}</small></div>}
        </section>
        <section className="dlTips" aria-label={t("Tips")}>
          <h3>{t("Good to know")}</h3>
          <ul>
            <li><Disc3 size={15} /><span><strong>{t("Spotify links")}</strong> {t("bring the right title, artist, album and cover. Loavy picks the YouTube Music upload with the same length and artist.")}</span></li>
            <li><Download size={15} /><span><strong>{t("Queue several links")}</strong>{t(": paste them together, or add more while a download runs.")}</span></li>
            <li><ListMusic size={15} /><span><strong>{t("Spotify playlists")}</strong> {t("get an .m3u8 playlist file in Spotify's order.")}</span></li>
            <li><Music2 size={15} /><span><strong>{t("M4A")}</strong> {t("keeps the best quality with the smallest files.")}</span></li>
          </ul>
        </section>
      </aside>
      </div>
    </section>
  );
}

const PHASE_STEPS: Array<{ label: string; phases: DownloadProgress["phase"][] }> = [
  { label: t("Read"), phases: ["preparing", "reading"] },
  { label: t("Match"), phases: ["matching"] },
  { label: t("Download"), phases: ["downloading"] },
  { label: t("Convert"), phases: ["processing"] },
  { label: t("Tag"), phases: ["embedding"] },
  { label: t("Save"), phases: ["saving"] }
];

type LinkKind = "spotify" | "youtube" | "soundcloud" | "bandcamp" | "web";

function detectLink(value: string): { kind: LinkKind; label: string } | null {
  try {
    const parsed = new URL(value.trim());
    if (!/^https?:$/.test(parsed.protocol)) return null;
    const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\./, "");
    if (host === "open.spotify.com" || host === "play.spotify.com" || host === "spotify.link" || host === "spoti.fi") return { kind: "spotify", label: t("Spotify") };
    if (host === "music.youtube.com") return { kind: "youtube", label: t("YouTube Music") };
    if (host === "youtube.com" || host === "youtu.be") return { kind: "youtube", label: parsed.searchParams.has("list") && !parsed.searchParams.has("v") ? t("YouTube playlist") : t("YouTube") };
    if (host.endsWith("soundcloud.com")) return { kind: "soundcloud", label: t("SoundCloud") };
    if (host.endsWith("bandcamp.com")) return { kind: "bandcamp", label: t("Bandcamp") };
    return { kind: "web", label: host };
  } catch {
    return null;
  }
}

function SourceGlyph({ kind }: { kind: LinkKind }) {
  if (kind === "spotify") return <Disc3 size={18} />;
  if (kind === "youtube") return <Play size={16} fill="currentColor" />;
  if (kind === "soundcloud") return <CloudIcon size={18} />;
  if (kind === "bandcamp") return <Music2 size={18} />;
  return <Globe2 size={18} />;
}

type HistoryEntry = { id: string; at: number; kind: LinkKind; title: string; count: number; skipped?: number; failed: number; format: DownloadFormat; firstFile: string | null; request: MediaDownloadRequest };
const HISTORY_STORAGE_KEY = "loavy.downloader.history";

function readHistory(): HistoryEntry[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(HISTORY_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((entry) => entry && typeof entry.id === "string" && entry.request?.url).slice(0, 12) : [];
  } catch {
    return [];
  }
}

function historyEntry(result: DownloadResult, request: MediaDownloadRequest): HistoryEntry {
  const first = result.files[0] || null;
  const name = first ? fileName(first).replace(/\.[a-z0-9]{2,5}$/i, "") : detectLink(result.url)?.label || result.url;
  const title = result.files.length > 1 ? t("{0} and {1} more", name, result.files.length - 1) : name;
  return { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, at: Date.now(), kind: detectLink(result.url)?.kind || (result.source === "spotify" ? "spotify" : "web"), title, count: result.downloadedCount, skipped: result.skippedCount || 0, failed: result.failedCount, format: result.format, firstFile: first, request };
}

function timeAgo(at: number) {
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return t("just now");
  if (minutes < 60) return t("{0} min ago", minutes);
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("{0} h ago", hours);
  const days = Math.round(hours / 24);
  return days === 1 ? t("yesterday") : t("{0} days ago", days);
}

function ToolStatusPill({ label, health, optional = false }: { label: string; health?: DownloaderToolHealth; optional?: boolean }) {
  const usable = health?.state === "ready" || health?.state === "updateAvailable" || (optional && health?.state === "missing");
  const stateLabel = optional && health?.state === "missing"
    ? "installed when needed"
    : !health
    ? "checking"
    : health.state === "ready"
      ? health.version || "ready"
      : health.state === "updateAvailable"
        ? `${health.version || "installed"} · update ready`
        : health.state === "corrupt"
          ? "needs repair"
          : "not installed";
  return (
    <div
      className={usable ? "downloaderStatus ready" : health ? `downloaderStatus ${health.state}` : "downloaderStatus"}
      title={health?.detail || undefined}
    >
      {usable ? <CheckCircle2 size={14} /> : <Wrench size={14} />}
      <span>{label}: {stateLabel}</span>
    </div>
  );
}

/** Accepts links without https://, and spotify:track:… style URIs. */
function normalizeLink(value: string) {
  const trimmed = value.trim().replace(/^<|>$/g, "");
  const uri = /^spotify:(track|album|playlist):([A-Za-z0-9]+)$/.exec(trimmed);
  if (uri) return `https://open.spotify.com/${uri[1]}/${uri[2]}`;
  if (trimmed && !/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && /^[^\s/]+\.[^\s/]+/.test(trimmed)) return `https://${trimmed}`;
  return trimmed;
}

/** Splits pasted text into separate links (one per line, or separated by spaces). */
function splitLinks(value: string) {
  // A URL field drops line breaks from pasted text, which glues links together:
  // split again wherever a new http(s):// or spotify: link starts.
  return value.replace(/([^\s=%])(https?:\/\/|spotify:)/gi, "$1 $2").split(/\s+/).map((part) => part.trim()).filter((part) => /^(https?:\/\/|spotify:|[\w.-]+\.[a-z]{2,}\/)/i.test(part));
}

/** Guesses whether a link from another site is one song or a whole list. */
function webModeFromUrl(value: string): DownloadMode {
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase();
    if (/youtube\.com$|youtu\.be$/.test(host)) return parsed.searchParams.has("list") && !parsed.searchParams.has("v") ? "playlist" : "single";
    if (host.endsWith("soundcloud.com") && parsed.pathname.includes("/sets/")) return "playlist";
    if (host.endsWith("bandcamp.com") && parsed.pathname.startsWith("/album/")) return "playlist";
    return "single";
  } catch {
    return "single";
  }
}

function isSpotifyLink(value: string) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "open.spotify.com" || host === "play.spotify.com" || host === "spotify.link" || host === "spoti.fi" || host.endsWith(".spotify.link");
  } catch {
    return false;
  }
}

function describeLink(value: string) {
  const detected = detectLink(value);
  const mode = spotifyModeFromUrl(value);
  if (detected?.kind === "spotify") return t("Spotify {0}", mode ? modeName(mode) : t("link"));
  try {
    const parsed = new URL(value);
    const id = parsed.searchParams.get("v") || parsed.searchParams.get("list") || parsed.pathname.split("/").filter(Boolean).pop();
    return `${detected?.label || parsed.hostname}${id ? ` · ${id.slice(0, 24)}` : ""}`;
  } catch {
    return value;
  }
}

function spotifyModeFromUrl(value: string): DownloadMode | null {
  try {
    const parsed = new URL(value.trim());
    const host = parsed.hostname.toLowerCase();
    if (!/^https?:$/.test(parsed.protocol) || (host !== "open.spotify.com" && host !== "play.spotify.com")) return null;
    const segments = parsed.pathname.split("/").filter(Boolean);
    const typeIndex = segments.findIndex((segment) => segment === "track" || segment === "album" || segment === "playlist");
    if (typeIndex < 0 || !segments[typeIndex + 1]) return null;
    const type = segments[typeIndex];
    if (type === "track") return "single";
    if (type === "album") return "album";
    if (type === "playlist") return "playlist";
    return null;
  } catch {
    return null;
  }
}

function isHttpUrl(value: string) {
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
}

function phaseLabel(phase: DownloadProgress["phase"], source: DownloadSource) {
  switch (phase) {
    case "preparing": return t("Verifying managed tools");
    case "reading": return source === "spotify" ? t("Reading Spotify release") : t("Reading media information");
    case "matching": return t("Finding the best match");
    case "downloading": return t("Downloading audio");
    case "processing": return t("Processing audio");
    case "embedding": return t("Embedding metadata");
    case "saving": return t("Saving verified files");
  }
}

function phaseFallback(phase: DownloadProgress["phase"] | undefined, source: DownloadSource, format: DownloadFormat) {
  switch (phase) {
    case "preparing": return t("Downloading or verifying the managed downloader tools...");
    case "reading": return source === "spotify" ? t("Reading Spotify metadata...") : t("Reading media information...");
    case "matching": return t("Comparing YouTube Music results with Spotify...");
    case "downloading": return t("Downloading the best available audio...");
    case "processing": return t("Processing {0} audio...", format.toUpperCase());
    case "embedding": return t("Adding title, artist, album, and artwork...");
    case "saving": return t("Saving the finished audio file...");
    default: return source === "spotify" ? t("Starting the Spotify download...") : t("Starting yt-dlp...");
  }
}

function localFailure(message: string): DownloadFailure {
  return { message, category: "validation", retryable: false, diagnostic: null };
}

function normalizeDownloadFailure(error: unknown): DownloadFailure {
  if (error instanceof Error) return normalizeDownloadFailure(error.message);
  if (typeof error === "string") {
    try {
      return normalizeDownloadFailure(JSON.parse(error));
    } catch {
      return localFailure(error);
    }
  }
  if (error && typeof error === "object" && "message" in error) {
    const candidate = error as Partial<DownloadFailure>;
    return {
      message: typeof candidate.message === "string" ? candidate.message : t("The download failed."),
      category: typeof candidate.category === "string" ? candidate.category : "unknown",
      retryable: candidate.retryable === true,
      diagnostic: candidate.diagnostic && typeof candidate.diagnostic === "object"
        ? candidate.diagnostic
        : null
    };
  }
  return localFailure(String(error));
}

function failureHint(error: DownloadFailure) {
  switch (error.category) {
    case "jsRuntime": return t("Repair the tools, then retry the exact same request.");
    case "network": return t("Check your connection and retry when the source is reachable.");
    case "unavailable": return t("The source may be private, removed, restricted, or unavailable in your region.");
    case "disk": return t("Check the destination folder, free space, and write permissions.");
    case "cancelled": return t("No additional action is needed.");
    case "botCheck": return t("This is temporary on YouTube's side. Trying again in a few minutes usually works; your browser's YouTube sign-in makes it much rarer.");
    case "forbidden": return t("Repair tools installs the newest yt-dlp, which usually fixes this.");
    case "extractor": return t("Repair tools installs the newest yt-dlp, which usually fixes this.");
    case "noMatch": return t("Try a different link, or check that the song is on YouTube Music.");
    case "authentication": return t("Loavy only downloads media that's public.");
    default: return error.retryable ? t("You can retry the exact same request below.") : t("Review the technical details if you need to troubleshoot further.");
  }
}

function formatDiagnostic(error: DownloadFailure) {
  const diagnostic = error.diagnostic;
  if (!diagnostic) return t("No technical details were reported.");
  return [
    `Loavy: ${diagnostic.loavyVersion}`,
    `Source: ${diagnostic.source}`,
    `Format: ${diagnostic.requestedFormat}`,
    `yt-dlp: ${diagnostic.ytDlpVersion || "unavailable"}`,
    `FFmpeg: ${diagnostic.ffmpegVersion || "unavailable"}`,
    `JavaScript runtime: ${diagnostic.jsRuntime || "unavailable"}`,
    `Exit code: ${diagnostic.exitCode ?? "unavailable"}`,
    "",
    diagnostic.reason,
    diagnostic.relevantStderr ? `\nRelevant downloader output:\n${diagnostic.relevantStderr}` : ""
  ].filter((line) => line !== "").join("\n");
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function downloadActionLabel(source: DownloadSource, mode: DownloadMode) {
  if (source === "web") return mode === "playlist" ? t("Download playlist") : t("Download audio");
  if (mode === "album") return t("Download album");
  if (mode === "playlist") return t("Download playlist");
  return t("Download track");
}

function modeName(mode: DownloadMode) {
  if (mode === "single") return t("track");
  return t(mode);
}

function sourceName(source: DownloadSource) {
  return source === "spotify" ? t("Spotify") : t("Direct link");
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = units[0];
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024;
    unit = units[index];
  }
  return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`;
}

function fileName(path: string) {
  return path.split(/[\\/]/).pop() || path;
}

const TEMPLATE_PREVIEW_VALUES: Record<string, string> = {
  title: t("Golden"),
  artist: "HUNTR/X",
  artists: "HUNTR/X",
  album: "KPop Demon Hunters (Soundtrack from the Netflix Film)",
  album_artist: "KPop Demon Hunters Cast",
  track: "01",
  total_tracks: "12",
  disc: "1",
  total_discs: "1",
  year: "2025",
  date: "2025-06-20",
  isrc: "QZ8BZ2512345",
  playlist: "KPop Favorites",
  position: "01"
};

function renderTemplatePreview(template: string, folder = false) {
  const rendered = template.replace(/\{([a-z_]+)\}/g, (token, key: string) => {
    const value = TEMPLATE_PREVIEW_VALUES[key];
    return value === undefined ? token : value.replace(/[<>:"/\\|?*]/g, "_");
  }).trim();
  if (!folder) return rendered;
  return rendered.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "");
}

function readStoredString(key: string, fallback: string) {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function readStoredBoolean(key: string, fallback: boolean) {
  try {
    const stored = window.localStorage.getItem(key);
    if (stored === "true") return true;
    if (stored === "false") return false;
    return fallback;
  } catch {
    return fallback;
  }
}

function storeDownloaderSetting(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Downloads still work if the webview refuses local storage access.
  }
}
