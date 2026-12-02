import { AlignCenter, AlignLeft, ChevronDown, ChevronUp, Copy, Download, FileUp, Focus, Globe, LoaderCircle, Minus, Pencil, Plus, RotateCcw, Save, Search, SearchX, SlidersHorizontal, Timer, Trash2, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { api } from "../lib/api";
import { errorMessage, useLibraryActions } from "../lib/LibraryContext";
import { useAudio } from "../lib/useAudio";
import type { LyricsMatch, Track, TrackLyrics } from "../types";
import { ConfirmDialog } from "./OverlayDialogs";
import { activeLyricIndex, lrcOffset, lyricTimestamp, parseLrc, plainLyrics, shiftLyrics } from "../lib/lyrics";
import { audioEngine } from "../lib/audioEngine";
import { LyricsSearch } from "./LyricsSearch";
import { lyricsPreferences, useLyricsPreferences } from "../lib/lyricsPreferences";
import { formatDuration } from "../lib/format";
import { LyricWave } from "./LyricWave";
import { WordTimingEditor } from "./WordTimingEditor";
import { SegmentedTabs } from "./SegmentedTabs";
import { language, t, tMessage } from "../lib/i18n";
import { displayTrackTitle } from "../lib/format";
import { isYtMusicTrack, ytVideoId } from "../lib/ytmusic";

const missedLookups = new Map<number, number>();
/** Lyrics found for YouTube Music songs while Loavy is open (null: none found). */
const streamLyrics = new Map<string, TrackLyrics | null>();
function rememberStreamLyrics(videoId: string, lyrics: TrackLyrics | null) {
  if (streamLyrics.size > 150) streamLyrics.clear();
  streamLyrics.set(videoId, lyrics);
}
const draftKey = (id: number) => `loavy.lyricsDraft.${id}`;
function readDraft(id: number) { try { return localStorage.getItem(draftKey(id)); } catch { return null; } }

export function LyricsPanel({ track }: { track: Track | null }) {
  const audio = useAudio();
  const { notify } = useLibraryActions();
  const headingId = useId();
  const [lyrics, setLyrics] = useState<TrackLyrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editorMode, setEditorMode] = useState<"text" | "words">("text");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [following, setFollowing] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [searching, setSearching] = useState(false);
  const [finding, setFinding] = useState(false);
  const [onlineMessage, setOnlineMessage] = useState<string | null>(null);
  const [autoSearch, setAutoSearch] = useState(true);
  const [offline, setOffline] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const reading = useLyricsPreferences();
  const [readingOpen, setReadingOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findCursor, setFindCursor] = useState(0);
  const findRef = useRef<HTMLInputElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const activeLineRef = useRef<HTMLParagraphElement | null>(null);
  const lyricsScrollRef = useRef<HTMLDivElement | null>(null);
  const requestGenerationRef = useRef(0);
  const activeTrackIdRef = useRef<number | null>(null);
  activeTrackIdRef.current = track?.id ?? null;

  useEffect(() => {
    const trackId = track?.id ?? null;
    const generation = ++requestGenerationRef.current;
    setEditing(false);
    setSearching(false);
    setFinding(false);
    setToolsOpen(false);
    setReadingOpen(false); setFindOpen(false); setFindQuery(""); setFindCursor(0);
    setOnlineMessage(null);
    setFollowing(true);
    setLoadError(null);
    setLyrics(null);
    setDraft("");
    setConfirmDelete(false);
    setSaving(false);
    setLoading(false);
    if (track && trackId && isYtMusicTrack(track)) {
      const videoId = ytVideoId(track);
      const known = streamLyrics.get(videoId);
      if (known !== undefined) {
        setLyrics(known ? { ...known, trackId } : null);
        if (!known) setOnlineMessage(t("No lyrics found for this song yet. Try Find to search by title and artist."));
        return;
      }
      setFinding(true);
      api.ytmusicLyrics({ videoId, trackId, title: displayTrackTitle(track), artist: track.artist || "", durationMs: track.durationMs ?? null, language: language() })
        .then((found) => {
          rememberStreamLyrics(videoId, found);
          if (!isCurrentRequest(generation, trackId)) return;
          setLyrics(found);
          if (!found) setOnlineMessage(t("No lyrics found for this song yet. Try Find to search by title and artist."));
        })
        .catch((error) => { if (isCurrentRequest(generation, trackId)) setOnlineMessage(tMessage(errorMessage(error))); })
        .finally(() => { if (isCurrentRequest(generation, trackId)) setFinding(false); });
      return () => { requestGenerationRef.current += 1; };
    }
    if (!trackId || trackId <= 0) return;
    setLoading(true);
    api.getTrackLyrics(trackId)
      .then(async (result) => {
        if (!isCurrentRequest(generation, trackId)) return;
        setLyrics(result);
        setLoading(false);
        const [auto, offlineMode] = await Promise.all([api.getSetting("lyricsAutoSearch"), api.getSetting("offlineMode")]).catch(error => {
          if (isCurrentRequest(generation, trackId)) setOnlineMessage(errorMessage(error));
          return ["false", "false"];
        });
        if (!isCurrentRequest(generation, trackId)) return;
        setAutoSearch(auto !== "false"); setOffline(offlineMode === "true");
        if (result || auto === "false" || offlineMode === "true") return;
        if (Date.now() - (missedLookups.get(trackId) || 0) < 300000) return;
        setFinding(true);
        try {
          const found = await api.lookupOnlineLyrics(trackId);
          if (!isCurrentRequest(generation, trackId)) return;
          if (found) { setLyrics(found); setOnlineMessage(t("Found on LRCLIB · saved for offline listening.")); }
          else {
            if (missedLookups.size > 200) missedLookups.clear();
            missedLookups.set(trackId, Date.now());
            setOnlineMessage(t("No confident match. Search by title and artist to choose a version."));
          }
        } catch (error) { if (isCurrentRequest(generation, trackId)) setOnlineMessage(errorMessage(error)); }
        finally { if (isCurrentRequest(generation, trackId)) setFinding(false); }
      })
      .catch((error) => {
        if (isCurrentRequest(generation, trackId)) setLoadError(errorMessage(error));
      })
      .finally(() => {
        if (isCurrentRequest(generation, trackId)) setLoading(false);
      });
    return () => {
      requestGenerationRef.current += 1;
    };
  }, [notify, track?.id, reload]);

  function isCurrentRequest(generation: number, trackId: number) {
    return requestGenerationRef.current === generation && activeTrackIdRef.current === trackId;
  }

  const timedLines = useMemo(() => parseLrc(lyrics?.syncedText || ""), [lyrics?.syncedText]);
  const timingOffset = track ? reading.offsets[track.id] || 0 : 0;
  const position = audio.current?.id === track?.id ? audio.position : 0;
  const activeIndex = activeLyricIndex(timedLines, position + timingOffset);
  const lineEnds = useMemo(() => {
    const ends: number[] = [];
    let end = audio.duration || track?.durationMs || (timedLines[timedLines.length - 1]?.at || 0) + 6000;
    for (let index = timedLines.length - 1; index >= 0; index--) {
      if (index < timedLines.length - 1 && timedLines[index].at !== timedLines[index + 1].at) end = timedLines[index + 1].at;
      ends[index] = Math.max(timedLines[index].at + 1, end);
    }
    return ends;
  }, [timedLines, audio.duration, track?.durationMs]);
  const displayLines = useMemo(() => timedLines.length ? timedLines.map(line => line.text) : (lyrics?.plainText || "").split(/\r?\n/), [timedLines, lyrics?.plainText]);
  const matches = useMemo(() => { const query = findQuery.trim().toLocaleLowerCase(); return query ? displayLines.flatMap((text, index) => text.toLocaleLowerCase().includes(query) ? [index] : []) : []; }, [displayLines, findQuery]);
  const matchedLine = matches.length ? matches[findCursor % matches.length] : -1;
  const nextLine = timedLines[activeIndex + 1];
  const countdown = nextLine ? Math.max(0, Math.ceil((nextLine.at - position - timingOffset) / 1000)) : 0;
  const readingStyle = { "--lyric-size": reading.size === "small" ? .86 : reading.size === "large" ? 1.2 : 1 } as CSSProperties;
  // Playback ticks update the small status area; long lyric documents only
  // rebuild their lines when the active line, search, or permissions change.
  const lyricElements = useMemo(() => timedLines.map((line, index) => <p
    key={line.key}
    ref={index === activeIndex ? activeLineRef : undefined}
    className={`${activeIndex >= 0 && line.at === timedLines[activeIndex].at ? "active" : index < activeIndex ? "past" : ""}${findOpen && index === matchedLine ? " lyricMatch" : ""}`}
    data-lyric-index={index}
    aria-current={index === activeIndex ? "true" : undefined}
  ><time className="lyricTimestamp" aria-hidden="true">{formatDuration(line.at) === "--:--" ? "0:00" : formatDuration(line.at)}</time><button className="lyricLineButton" onClick={() => seekLine(line.at)} disabled={audio.localControlBlocked || audio.current?.id !== track?.id} title={audio.localControlBlocked ? t("Playback is controlled by the Jam host") : t("Jump to this line")}>{reading.wave && line.text && !findQuery.trim() && activeIndex >= 0 && line.at === timedLines[activeIndex].at ? <LyricWave line={line} end={lineEnds[index]} trackId={track?.id || 0} offset={timingOffset} /> : highlight(line.text || "♪", findQuery)}</button></p>), [timedLines, lineEnds, activeIndex, findOpen, matchedLine, findQuery, reading.wave, audio.localControlBlocked, audio.current?.id, track?.id, timingOffset]);

  useEffect(() => { if (findOpen) findRef.current?.focus(); }, [findOpen]);
  useEffect(() => {
    if (matchedLine < 0 || !findOpen) return;
    const container = lyricsScrollRef.current, line = container?.querySelector<HTMLElement>(`[data-lyric-index="${matchedLine}"]`);
    if (!container || !line) return;
    container.scrollTo({ top: Math.max(0, container.scrollTop + line.getBoundingClientRect().top - container.getBoundingClientRect().top - container.clientHeight / 2 + line.clientHeight / 2), behavior: "instant" });
  }, [matchedLine, findOpen, findQuery]);

  function openFind() { setFindOpen(true); setFollowing(false); setReadingOpen(false); }
  async function copyLyrics() {
    try { await navigator.clipboard.writeText(lyrics?.syncedText ? plainLyrics(lyrics.syncedText) : lyrics?.plainText || ""); notify(t("Lyrics copied."), "success"); }
    catch { notify(t("Could not copy lyrics. You can download a text file instead."), "error"); }
  }

  useEffect(() => {
    const container = lyricsScrollRef.current;
    const activeLine = activeLineRef.current;
    if (!container || !activeLine || !following || editing || searching) return;
    function centerLine() {
      const containerBounds = container!.getBoundingClientRect();
      const lineBounds = activeLine!.getBoundingClientRect();
      const centeredTop = container!.scrollTop + lineBounds.top - containerBounds.top - (container!.clientHeight - lineBounds.height) / 2;
      container!.scrollTo({ top: Math.max(0, centeredTop), behavior: document.documentElement.dataset.motion === "reduced" ? "instant" : "smooth" });
    }
    centerLine();
    const observer = new ResizeObserver(centerLine);
    observer.observe(container);
    observer.observe(activeLine);
    return () => observer.disconnect();
  }, [activeIndex, following, editing, searching, timedLines]);

  function seekLine(at: number) {
    if (audio.current?.id !== track?.id || audio.localControlBlocked) return;
    if (audioEngine.seek(Math.max(0, at - timingOffset))) { audioEngine.commitSeek(); setFindOpen(false); setFindQuery(""); setFollowing(true); }
  }

  function beginEdit() {
    if (!track) return;
    requestGenerationRef.current++;
    setFinding(false);
    setDraft(readDraft(track.id) ?? lyrics?.syncedText ?? lyrics?.plainText ?? "");
    setEditing(true);
    setEditorMode("text");
    setSearching(false);
    setFindOpen(false); setReadingOpen(false);
  }

  function updateDraft(value: string) {
    setDraft(value);
    if (track) { try { localStorage.setItem(draftKey(track.id), value); } catch { /* The in-memory draft remains available. */ } }
  }

  function stampLine() {
    const field = editorRef.current;
    if (!field || audio.current?.id !== track?.id) return;
    const start = field.selectionStart === 0 ? 0 : draft.lastIndexOf("\n", field.selectionStart - 1) + 1;
    const endIndex = draft.indexOf("\n", field.selectionStart);
    const end = endIndex < 0 ? draft.length : endIndex;
    const original = draft.slice(start, end);
    const line = original.replace(/^(?:\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\])+/, "");
    const target = audio.position + lrcOffset(draft), previous = parseLrc(original)[0]?.at;
    const replacement = lyricTimestamp(target) + (previous !== undefined && /<\d{1,3}:[0-5]\d/.test(line) ? shiftLyrics(line, target - previous) : line);
    updateDraft(draft.slice(0, start) + replacement + draft.slice(end));
    requestAnimationFrame(() => { field.focus(); const next = Math.min(start + replacement.length + 1, field.value.length); field.setSelectionRange(next, next); });
  }

  async function chooseOnline(match: LyricsMatch) {
    if (!track || saving) return;
    if (isYtMusicTrack(track)) {
      const chosen: TrackLyrics = { trackId: track.id, plainText: match.instrumental ? "[Instrumental]" : match.plainLyrics || plainLyrics(match.syncedLyrics || ""), syncedText: match.syncedLyrics, source: `lrclib:${match.id}`, updatedAt: Date.now() };
      rememberStreamLyrics(ytVideoId(track), chosen);
      setLyrics(chosen); setLoadError(null); setSearching(false); setOnlineMessage(null);
      return;
    }
    const trackId = track.id, generation = ++requestGenerationRef.current;
    setSaving(true);
    try {
      const next = await api.saveTrackLyrics({ trackId, plainText: match.instrumental ? "[Instrumental]" : match.plainLyrics || plainLyrics(match.syncedLyrics || ""), syncedText: match.syncedLyrics, source: `lrclib:${match.id}` });
      if (isCurrentRequest(generation, trackId)) { setLyrics(next); setLoadError(null); setSearching(false); setOnlineMessage(t("Saved for offline listening. You can edit or download this version.")); notify(t("Lyrics saved from LRCLIB."), "success"); }
    } catch (error) { if (isCurrentRequest(generation, trackId)) notify(errorMessage(error), "error"); }
    finally { if (isCurrentRequest(generation, trackId)) setSaving(false); }
  }

  function openSearch() { requestGenerationRef.current++; setFinding(false); setSearching(true); setToolsOpen(false); }

  async function download(format: "lrc" | "txt") {
    if (!track || exporting || saving) return;
    setExporting(true);
    try { if (await api.exportTrackLyrics(track.id, format)) notify(t("Lyrics downloaded."), "success"); }
    catch (error) { notify(errorMessage(error), "error"); }
    finally { setExporting(false); }
  }

  async function toggleAuto(enabled: boolean) {
    try { await api.setSetting("lyricsAutoSearch", String(enabled)); setAutoSearch(enabled); if (enabled) { if (track) missedLookups.delete(track.id); setReload(value => value + 1); } }
    catch (error) { notify(errorMessage(error), "error"); }
  }

  async function save() {
    if (!track || track.id <= 0 || saving || loading) return;
    const trackId = track.id;
    const generation = ++requestGenerationRef.current;
    setSaving(true);
    try {
      const containsTiming = parseLrc(draft).length > 0;
      const text = draft.trim() || null;
      const next = await api.saveTrackLyrics({
        trackId,
        plainText: containsTiming ? plainLyrics(draft) : text,
        syncedText: containsTiming ? text : null,
        source: "manual"
      });
      if (isCurrentRequest(generation, trackId)) {
        setLyrics(next);
        setLoadError(null);
        setEditing(false);
        try { localStorage.removeItem(draftKey(trackId)); } catch { /* Saving to the database succeeded. */ }
        notify(t("Lyrics saved locally."), "success");
      }
    } catch (error) {
      if (isCurrentRequest(generation, trackId)) notify(errorMessage(error), "error");
    } finally {
      if (isCurrentRequest(generation, trackId)) setSaving(false);
    }
  }

  async function importLyrics() {
    if (!track || track.id <= 0 || loading || saving) return;
    const trackId = track.id;
    const generation = ++requestGenerationRef.current;
    setLoading(true);
    try {
      const imported = await api.importTrackLyrics(trackId);
      if (imported && isCurrentRequest(generation, trackId)) {
        setLoadError(null);
        setLyrics(imported);
        setEditing(false);
        notify(t("Lyrics imported."), "success");
      }
    } catch (error) {
      if (isCurrentRequest(generation, trackId)) notify(errorMessage(error), "error");
    } finally {
      if (isCurrentRequest(generation, trackId)) setLoading(false);
    }
  }

  async function deleteLyrics() {
    if (!track || track.id <= 0 || loading || saving) return;
    const trackId = track.id;
    const generation = ++requestGenerationRef.current;
    setSaving(true);
    try {
      await api.deleteTrackLyrics(trackId);
      if (isCurrentRequest(generation, trackId)) {
        setLyrics(null);
        setConfirmDelete(false);
        notify(t("Lyrics removed from Loavy."), "success");
      }
    } catch (error) {
      if (isCurrentRequest(generation, trackId)) notify(errorMessage(error), "error");
    } finally {
      if (isCurrentRequest(generation, trackId)) setSaving(false);
    }
  }

  if (!track) {
    return (
      <section className="lyricsPanel lyricsEmpty">
        <SearchX size={36} />
        <h2>{t("No song selected")}</h2>
        <p>{t("Choose a song to view its lyrics.")}</p>
      </section>
    );
  }

  const streamed = isYtMusicTrack(track);
  if (track.id <= 0 && !streamed) {
    return (
      <section className="lyricsPanel lyricsEmpty">
        <SearchX size={36} />
        <h2>{t("Lyrics unavailable")}</h2>
        <p>{t("Room streams do not have editable local lyrics.")}</p>
      </section>
    );
  }

  return (
    <section className="lyricsPanel" data-reading-focus={reading.focus} data-reading-align={reading.align} style={readingStyle} aria-labelledby={headingId} aria-busy={loading || saving} onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && !editing && !searching && lyrics) { event.preventDefault(); event.stopPropagation(); openFind(); }
      if (event.key === "Escape" && (findOpen || readingOpen || toolsOpen)) { event.preventDefault(); event.stopPropagation(); setFindOpen(false); setFindQuery(""); setReadingOpen(false); setToolsOpen(false); }
    }}>
      <header className="lyricsHeader">
        <div className="lyricsHeaderCopy">
          <h2 id={headingId} className="lyricsHeading">{t("Lyrics")}</h2>
          <p className="lyricsSource">{lyrics?.source && streamed ? t("From {0}", sourceLabel(lyrics.source)) : lyrics?.source ? t("{0} · saved offline", sourceLabel(lyrics.source)) : offline ? t("Offline mode") : t("Your words. In time with your music.")}</p>
        </div>
        <div className="lyricsActions" role="group" aria-label={t("Lyrics actions")}>
          {!editing && !searching && <><button className="glassTextButton" onClick={openSearch} disabled={loading || saving} title={t("Search online lyrics")}><Search size={16} /> {t("Find")}</button>
          {!streamed && <><button className="glassTextButton" onClick={beginEdit} disabled={loading || saving} title={lyrics ? t("Edit lyrics") : t("Paste lyrics")}><Pencil size={16} />{readDraft(track.id) !== null ? t("Resume draft") : t("Edit")}</button>
          <button className="glassIconButton" disabled={loading || saving} onClick={() => setToolsOpen(value => !value)} title={t("Download and lyric options")} aria-label={t("Download and lyric options")} aria-expanded={toolsOpen}><Download size={17} /></button></>}</>}
          {!editing && !searching && <button className="glassIconButton" onClick={() => { setReadingOpen(value => !value); setFindOpen(false); setFindQuery(""); setToolsOpen(false); }} aria-label={t("Lyrics reading settings")} title={t("Reading and timing")} aria-expanded={readingOpen}><SlidersHorizontal size={16} /></button>}
        </div>
      </header>

      {readingOpen && !editing && !searching && <div className="lyricsReadingControls" aria-label={t("Lyrics reading settings")}>
        <div className="lyricsWaveSetting"><button className="glassTextButton" aria-label={t("Word wave")} aria-pressed={reading.wave} onClick={() => lyricsPreferences.update({ wave: !reading.wave })}><Focus size={14} />{t("Word wave")} {reading.wave ? t("on") : t("off")}</button><small>{!timedLines.length ? t("Available with synchronized lyrics.") : timedLines.some(line => line.words?.length) ? t("Uses word timestamps where supplied; other timing is estimated.") : t("Estimated word timing between line timestamps.")}</small></div>
        <div><label>{t("Text size")}<select aria-label={t("Lyrics text size")} value={reading.size} onChange={event => lyricsPreferences.update({ size: event.target.value as typeof reading.size })}><option value="small">{t("Small")}</option><option value="normal">{t("Comfortable")}</option><option value="large">{t("Large")}</option></select></label><div className="lyricAlignment" role="group" aria-label={t("Lyrics alignment")}><button className="glassIconButton" aria-label={t("Align lyrics left")} aria-pressed={reading.align === "left"} onClick={() => lyricsPreferences.update({ align: "left" })}><AlignLeft size={15} /></button><button className="glassIconButton" aria-label={t("Center lyrics")} aria-pressed={reading.align === "center"} onClick={() => lyricsPreferences.update({ align: "center" })}><AlignCenter size={15} /></button></div><button className="glassTextButton" aria-pressed={reading.focus} onClick={() => lyricsPreferences.update({ focus: !reading.focus })}><Focus size={14} />{t("Focus")}</button></div>
        {!!timedLines.length && <div className="lyricTiming"><span>{t("Timing offset")}<small>{t("Positive values show lyrics sooner, on this device.")}</small></span><div><button className="glassIconButton" aria-label={t("Show lyrics 0.25 seconds later")} disabled={timingOffset <= -10000} onClick={() => lyricsPreferences.offset(track.id, timingOffset - 250)}><Minus size={13} /></button><output aria-label="Lyrics timing offset">{t("{0}{1}s", timingOffset > 0 ? "+" : "", (timingOffset / 1000).toFixed(2))}</output><button className="glassIconButton" aria-label={t("Show lyrics 0.25 seconds sooner")} disabled={timingOffset >= 10000} onClick={() => lyricsPreferences.offset(track.id, timingOffset + 250)}><Plus size={13} /></button><button className="glassIconButton" aria-label={t("Reset lyrics timing")} disabled={!timingOffset} onClick={() => lyricsPreferences.offset(track.id, 0)}><RotateCcw size={13} /></button></div></div>}
        {!!lyrics && <div><button className="glassTextButton" onClick={openFind}><Search size={14} />{t("Search in lyrics")}</button><button className="glassTextButton" onClick={() => void copyLyrics()}><Copy size={14} />{t("Copy lyrics")}</button></div>}
      </div>}

      {findOpen && !editing && !searching && <div className="lyricsFindBar"><Search size={14} /><input ref={findRef} aria-label={t("Search in lyrics")} placeholder={t("Find a word or line")} value={findQuery} onChange={event => { setFindQuery(event.target.value); setFindCursor(0); }} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); setFindCursor(value => matches.length ? (value + (event.shiftKey ? matches.length - 1 : 1)) % matches.length : 0); } }} /><span role="status">{findQuery ? matches.length ? `${findCursor % matches.length + 1}/${matches.length}` : t("No matches") : ""}</span><button className="glassIconButton" aria-label={t("Previous lyric match")} disabled={!matches.length} onClick={() => setFindCursor(value => (value + matches.length - 1) % matches.length)}><ChevronUp size={14} /></button><button className="glassIconButton" aria-label={t("Next lyric match")} disabled={!matches.length} onClick={() => setFindCursor(value => (value + 1) % matches.length)}><ChevronDown size={14} /></button><button className="glassIconButton" aria-label={t("Close lyric search")} onClick={() => { setFindOpen(false); setFindQuery(""); }}><X size={14} /></button></div>}

      {toolsOpen && !editing && !searching && <div className="lyricsToolsBar"><div><button className="glassTextButton" onClick={() => void download("lrc")} disabled={!timedLines.length || exporting}><Download size={14} /> {t("LRC")}</button><button className="glassTextButton" onClick={() => void download("txt")} disabled={!lyrics || exporting}><Download size={14} /> {t("TXT")}</button><button className="glassTextButton" onClick={() => void importLyrics()} disabled={loading || saving} title={t("Import .lrc or .txt lyrics")}><FileUp size={14} /> {t("Import")}</button>{lyrics && <button className="glassIconButton" disabled={loading || saving || finding} onClick={() => setConfirmDelete(true)} title={t("Delete saved lyrics")} aria-label={t("Delete saved lyrics")}><Trash2 size={15} /></button>}</div><label><input type="checkbox" checked={autoSearch} onChange={event => void toggleAuto(event.target.checked)} /> {t("Find missing lyrics online automatically")}</label></div>}

      <div className="lyricsBody">
        {searching ? <LyricsSearch key={track.id} track={track} onClose={() => setSearching(false)} onChoose={chooseOnline} saving={saving} /> : loadError && !editing ? <div className="lyricsLoadError" role="alert">{t("Could not load lyrics.")} {loadError}<button className="secondaryAction" onClick={() => setReload((value) => value + 1)}>{t("Try again")}</button></div> : loading ? (
        <div className="lyricsLoading" role="status" aria-live="polite"><LoaderCircle className="spin" size={24} /><span>{t("Loading lyrics")}</span></div>
      ) : editing ? (
        <div className="lyricsEditor">
          <SegmentedTabs label={t("Lyrics editor mode")} value={editorMode} onChange={setEditorMode} panelId={`${headingId}-editor`} options={[{ value: "text", label: t("Text"), icon: <Pencil size={13} /> }, { value: "words", label: t("Word timing"), icon: <Timer size={13} /> }]} />
          <div className="lyricsEditorContent" id={`${headingId}-editor`} role="tabpanel" aria-label={editorMode === "words" ? t("Word timing") : t("Text editor")}>
          {editorMode === "words" ? <WordTimingEditor draft={draft} onChange={updateDraft} track={track} disabled={saving} /> : <>
          <div className="lyricsEditorTools"><button className="glassTextButton" onClick={stampLine} disabled={saving || audio.current?.id !== track.id} title={t("Stamp the cursor's line, then advance to the next")}><Timer size={15} /> {t("Stamp current time")}</button><button className="glassTextButton" onClick={() => updateDraft(shiftLyrics(draft, -250))} disabled={saving || !parseLrc(draft).length} title={t("Move all lines 0.25 seconds earlier")}><Minus size={14} /> {t("0.25s")}</button><button className="glassTextButton" onClick={() => updateDraft(shiftLyrics(draft, 250))} disabled={saving || !parseLrc(draft).length} title={t("Move all lines 0.25 seconds later")}><Plus size={14} /> {t("0.25s")}</button></div>
          <textarea
            ref={editorRef}
            autoFocus
            value={draft}
            disabled={saving}
            maxLength={200000}
            onChange={(event) => updateDraft(event.target.value)}
            placeholder={t("Paste plain text lyrics, or LRC lines such as [01:24.50]…")}
            aria-label={t("Lyrics text")}
          />
          </>}
          </div>
          <div>
            <span>{t("Draft kept on this device. Stamp lines while listening, then save.")}</span>
            <button className="glassTextButton" onClick={() => setEditing(false)} disabled={saving}><X size={16} /> {t("Cancel")}</button>
            <button className="primaryAction" onClick={() => void save()} disabled={saving || !draft.trim()}>
              {saving ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />} {t("Save")}
            </button>
          </div>
        </div>
      ) : timedLines.length ? (
        <div ref={lyricsScrollRef} className="lyricsScroll syncedLyrics" role="region" aria-label={t("Synchronized lyrics")} tabIndex={0}
          onWheel={() => setFollowing(false)} onTouchStart={() => setFollowing(false)}
          onPointerDown={(event) => { if (event.target === event.currentTarget) setFollowing(false); }}
          onKeyDown={(event) => { if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(event.key)) setFollowing(false); }}>
          {lyricElements}
        </div>
      ) : lyrics?.plainText === "[Instrumental]" ? <div className="lyricsEmpty lyricsEmptyInline"><Globe size={32} /><h2>{t("Let the music speak")}</h2><p>{t("This version is marked as instrumental. Find another version if that doesn't sound right.")}</p><button className="secondaryAction" onClick={openSearch}>{t("Find another version")}</button></div> : lyrics?.plainText ? (
        <div ref={lyricsScrollRef} className="lyricsScroll plainLyrics" role="region" aria-label={t("Lyrics text")} tabIndex={0}>
          {lyrics.plainText.split(/\r?\n/).map((line, index) => <p data-lyric-index={index} className={findOpen && index === matchedLine ? "lyricMatch" : undefined} key={`${index}-${line}`}>{highlight(line || "\u00a0", findQuery)}</p>)}
        </div>
      ) : (
        <div className="lyricsEmpty lyricsEmptyInline">
          {finding ? <LoaderCircle className="spin" size={32} /> : <Search size={32} />}
          <h2>{finding ? t("Finding your lyrics…") : t("Every song has a story")}</h2>
          <p>{finding ? streamed ? t("Looking on LRCLIB and YouTube Music.") : t("Looking for the right title, artist and timing on LRCLIB.") : onlineMessage || (offline ? t("Offline mode is on. Import a file or paste lyrics to keep listening offline.") : t("Search online, import a lyric file, or write your own."))}</p>
          <div><button className="primaryAction" onClick={openSearch}><Search size={16} /> {t("Find lyrics")}</button>{!streamed && <><button className="secondaryAction" onClick={beginEdit}><Pencil size={16} /> {t("Paste lyrics")}</button><button className="glassTextButton" onClick={() => void importLyrics()} disabled={finding}><FileUp size={16} /> {t("Import")}</button></>}</div>
        </div>
        )}
      </div>
      {!!lyrics && !editing && !searching && !loading && <footer className="lyricsFollowBar"><span>{timedLines.length ? audio.localControlBlocked ? t("Synced with your host") : following && countdown > 3 ? t("Next line in {0}s", countdown) : t("Click a line to jump to it") : streamed ? t("Plain lyrics, without timing") : t("Plain lyrics · add timestamps in Edit to enable seeking")}</span>{!!timedLines.length && <button className="glassTextButton" aria-pressed={following} onClick={() => { setFollowing((value) => !value); setFindOpen(false); setFindQuery(""); }}><Focus size={15} />{following ? t("Following song") : t("Follow song")}</button>}</footer>}

      {confirmDelete && (
        <ConfirmDialog
          title={t("Remove saved lyrics?")}
          description={t("Removes the saved lyrics. Automatic search will skip this song until you choose another version using Find.")}
          confirmLabel={t("Remove lyrics")}
          danger
          busy={saving}
          onClose={() => setConfirmDelete(false)}
          onConfirm={() => void deleteLyrics()}
        />
      )}
    </section>
  );
}

function sourceLabel(source: string) {
  if (source.startsWith("lrclib:")) return "LRCLIB";
  if (source === "local-file") return t("an imported file");
  if (source === "manual") return t("manual entry");
  if (source === "ytmusic") return "YouTube Music";
  return source;
}

function highlight(text: string, search: string) {
  const query = search.trim();
  if (!query) return text;
  const lower = text.toLocaleLowerCase(), needle = query.toLocaleLowerCase();
  const result = []; let cursor = 0, found = lower.indexOf(needle);
  while (found >= 0) { result.push(text.slice(cursor, found), <mark key={found}>{text.slice(found, found + query.length)}</mark>); cursor = found + query.length; found = lower.indexOf(needle, cursor); }
  result.push(text.slice(cursor)); return result;
}
