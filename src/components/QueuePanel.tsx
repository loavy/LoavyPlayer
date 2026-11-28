import { ChevronDown, ChevronUp, ListMusic, Pause, Play, Trash2, X } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type UIEvent as ReactUIEvent
} from "react";
import { createPortal } from "react-dom";
import { audioEngine, type AudioSnapshot } from "../lib/audioEngine";
import { displayArtist, displayTrackTitle } from "../lib/format";
import { useAudioSelector } from "../lib/useAudio";
import { Cover } from "./Cover";
import { t } from "../lib/i18n";

const QUEUE_ROW_HEIGHT = 58;
const QUEUE_ROW_GAP = 4;
const QUEUE_ROW_STRIDE = QUEUE_ROW_HEIGHT + QUEUE_ROW_GAP;
const QUEUE_OVERSCAN = 6;

type QueuePanelAudio = Pick<
  AudioSnapshot,
  "current" | "playing" | "currentIndex" | "upNext" | "queue" | "localControlBlocked"
>;

function selectQueuePanelAudio(snapshot: AudioSnapshot): QueuePanelAudio {
  return {
    current: snapshot.current,
    playing: snapshot.playing,
    currentIndex: snapshot.currentIndex,
    upNext: snapshot.upNext,
    queue: snapshot.queue,
    localControlBlocked: snapshot.localControlBlocked
  };
}

function sameQueuePanelAudio(left: QueuePanelAudio, right: QueuePanelAudio) {
  return left.current === right.current
    && left.playing === right.playing
    && left.currentIndex === right.currentIndex
    && left.upNext === right.upNext
    && left.queue === right.queue
    && left.localControlBlocked === right.localControlBlocked;
}

export function QueuePanel({ onClose, embedded = false }: { onClose: () => void; embedded?: boolean }) {
  const audio = useAudioSelector(selectQueuePanelAudio, sameQueuePanelAudio);
  const panelRef = useRef<HTMLDivElement>(null);
  const queueListRef = useRef<HTMLDivElement>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  onCloseRef.current = onClose;
  const firstUpcomingIndex = Math.max(0, audio.currentIndex + 1);
  const visibleStart = Math.max(0, Math.floor(scrollTop / QUEUE_ROW_STRIDE) - QUEUE_OVERSCAN);
  const visibleEnd = Math.min(
    audio.upNext.length,
    Math.ceil((scrollTop + Math.max(viewportHeight, QUEUE_ROW_STRIDE)) / QUEUE_ROW_STRIDE) + QUEUE_OVERSCAN
  );
  const visibleTracks = audio.upNext.slice(visibleStart, visibleEnd);

  useEffect(() => {
    if (embedded) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousRootOverflow = document.documentElement.style.overflow;
    const previousBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    panelRef.current?.querySelector<HTMLElement>("button")?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;

      const panel = panelRef.current;
      if (!panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(
        "button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])"
      )).filter((element) => !element.hasAttribute("hidden") && element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        panel.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.documentElement.style.overflow = previousRootOverflow;
      document.body.style.overflow = previousBodyOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [embedded]);

  useEffect(() => {
    const element = queueListRef.current;
    if (!element) return;
    const updateHeight = () => setViewportHeight(element.clientHeight);
    updateHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateHeight);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = queueListRef.current;
    if (!element) return;
    const maximum = Math.max(0, audio.upNext.length * QUEUE_ROW_STRIDE - element.clientHeight);
    if (element.scrollTop <= maximum) return;
    element.scrollTop = maximum;
    setScrollTop(maximum);
  }, [audio.upNext.length, viewportHeight]);

  useEffect(() => () => {
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
  }, []);

  function onQueueScroll(event: ReactUIEvent<HTMLDivElement>) {
    const nextScrollTop = event.currentTarget.scrollTop;
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      setScrollTop(nextScrollTop);
    });
  }

  function onQueueKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;

    const list = event.currentTarget;
    const maximum = Math.max(0, audio.upNext.length * QUEUE_ROW_STRIDE - list.clientHeight);
    const page = Math.max(QUEUE_ROW_STRIDE, list.clientHeight - QUEUE_ROW_STRIDE);
    let nextScrollTop: number | null = null;

    switch (event.key) {
      case "ArrowDown":
        nextScrollTop = list.scrollTop + QUEUE_ROW_STRIDE;
        break;
      case "ArrowUp":
        nextScrollTop = list.scrollTop - QUEUE_ROW_STRIDE;
        break;
      case "PageDown":
        nextScrollTop = list.scrollTop + page;
        break;
      case "PageUp":
        nextScrollTop = list.scrollTop - page;
        break;
      case "Home":
        nextScrollTop = 0;
        break;
      case "End":
        nextScrollTop = maximum;
        break;
      default:
        return;
    }

    event.preventDefault();
    list.scrollTo({ top: Math.max(0, Math.min(maximum, nextScrollTop)) });
  }

  const panel = (
      <div className={embedded ? "queuePanel embeddedQueue" : "queuePanel"} ref={panelRef} role={embedded ? "region" : "dialog"} aria-modal={embedded ? undefined : true} aria-label={t("Playback queue")} tabIndex={-1}>
        <header className="queueHeader">
          <div><ListMusic size={20} /><span><strong>{t("Queue")}</strong><small>{t("{0} next up", audio.upNext.length)}</small></span></div>
          <button className="iconButton" onClick={onClose} aria-label={t("Close queue")}><X size={19} /></button>
        </header>

        {audio.localControlBlocked && <p className="queuePermission">{t("The room host controls playback and the queue.")}</p>}

        <div className="queueContent">
          {embedded && audio.currentIndex > 0 && <section className="queueSection queueHistory"><header><span>{t("History")}</span></header>{audio.queue.slice(Math.max(0, audio.currentIndex - 2), audio.currentIndex).map((track, offset) => <button className="queueHistoryTrack" key={`${track.id}:${offset}`} onClick={() => void audioEngine.playQueuedItem(Math.max(0, audio.currentIndex - 2) + offset)} disabled={audio.localControlBlocked}><Cover path={track.coverPath} title={track.album || undefined} size="sm" /><span><strong>{displayTrackTitle(track)}</strong><small>{displayArtist(track.artist)}</small></span></button>)}</section>}
          <section className="queueSection">
            <header><span>{t("Now playing")}</span></header>
            {audio.current ? (
              <button
                className="queueTrack current"
                onClick={() => void audioEngine.toggle()}
                disabled={audio.localControlBlocked}
                title={`${displayTrackTitle(audio.current)} — ${displayArtist(audio.current.artist)}`}
              >
                <Cover path={audio.current.coverPath} title={audio.current.album || undefined} size="sm" />
                <span><strong>{displayTrackTitle(audio.current)}</strong><small>{displayArtist(audio.current.artist)}</small></span>
                {audio.playing ? <Pause size={18} /> : <Play size={18} fill="currentColor" />}
              </button>
            ) : <p className="queueEmpty">{t("Choose a song to start a queue.")}</p>}
          </section>

          <section className="queueSection queueUpcoming">
            <header>
              <span>{t("Next up")}</span>
              {!!audio.upNext.length && (
                <button
                  onClick={() => audioEngine.clearUpcoming()}
                  disabled={audio.localControlBlocked}
                  aria-label={t("Clear {0} upcoming songs", audio.upNext.length)}
                >{t("Clear")}</button>
              )}
            </header>
            <div
              className={`queueList${audio.upNext.length ? "" : " empty"}`}
              ref={queueListRef}
              onScroll={onQueueScroll}
              onKeyDown={onQueueKeyDown}
              role="list"
              tabIndex={0}
              aria-label={t("Next up, {0} {1}", audio.upNext.length, audio.upNext.length === 1 ? t("song") : t("songs"))}
            >
              {!!audio.upNext.length && (
                <div className="queueListSpacer" style={{ height: audio.upNext.length * QUEUE_ROW_STRIDE }}>
                  <div className="queueListWindow" style={{ transform: `translateY(${visibleStart * QUEUE_ROW_STRIDE}px)` }}>
              {visibleTracks.map((track, visibleOffset) => {
                const offset = visibleStart + visibleOffset;
                const queueIndex = firstUpcomingIndex + offset;
                return (
                  <div
                    className="queueTrack"
                    key={`${track.id}-${track.path}-${queueIndex}`}
                    role="listitem"
                    aria-setsize={audio.upNext.length}
                    aria-posinset={offset + 1}
                  >
                    <button className="queueTrackMain" onClick={() => void audioEngine.playQueuedItem(queueIndex)} disabled={audio.localControlBlocked} title={t("Play now")}>
                      <Cover path={track.coverPath} title={track.album || undefined} size="sm" />
                      <span><strong>{displayTrackTitle(track)}</strong><small>{displayArtist(track.artist)}</small></span>
                      <Play size={15} />
                    </button>
                    <span className="queueTrackActions">
                      <button
                        onClick={() => audioEngine.moveQueueItem(queueIndex, queueIndex - 1)}
                        disabled={audio.localControlBlocked || offset === 0}
                        aria-label={t("Move {0} up", displayTrackTitle(track))}
                      ><ChevronUp size={15} /></button>
                      <button
                        onClick={() => audioEngine.moveQueueItem(queueIndex, queueIndex + 1)}
                        disabled={audio.localControlBlocked || offset === audio.upNext.length - 1}
                        aria-label={t("Move {0} down", displayTrackTitle(track))}
                      ><ChevronDown size={15} /></button>
                      <button
                        onClick={() => audioEngine.removeFromQueue(queueIndex)}
                        disabled={audio.localControlBlocked}
                        aria-label={t("Remove {0} from queue", displayTrackTitle(track))}
                      ><Trash2 size={15} /></button>
                    </span>
                  </div>
                );
              })}
                  </div>
                </div>
              )}
              {!audio.upNext.length && (
                <div className="queueEmpty queueEmptyState"><ListMusic size={28} /><strong>{t("Nothing queued")}</strong><span>{t("Use a song's menu to play it next or add it here.")}</span></div>
              )}
            </div>
          </section>
        </div>
      </div>
  );
  if (embedded) return panel;
  return createPortal(<div className="queueBackdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>{panel}</div>, document.body);
}
