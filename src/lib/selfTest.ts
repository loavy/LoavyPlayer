import { api } from "./api";
import { audioEngine } from "./audioEngine";
import { mediaSrc } from "./media";
import type { Track } from "../types";

/** The automatic start-up check of the release builds (see selftest.rs).
 * Runs only when Loavy was started with --self-test. */

type Check = { ok: boolean; optional?: boolean; detail?: unknown; error?: string };

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    promise.then((value) => { window.clearTimeout(timer); resolve(value); }, (error) => { window.clearTimeout(timer); reject(error); });
  });
}

/** Loads a file in an audio element the way Loavy's player does, reads its
 * length and jumps near the end (which needs byte-range reads). */
function decode(path: string): Promise<{ durationMs: number; seeked: boolean }> {
  return new Promise((resolve, reject) => {
    const audio = new Audio();
    audio.crossOrigin = "anonymous";
    audio.preload = "auto";
    audio.muted = true;
    audio.addEventListener("error", () => reject(new Error(`media error ${audio.error?.code ?? "?"}: ${audio.error?.message ?? ""}`)), { once: true });
    audio.addEventListener("loadedmetadata", () => {
      const duration = audio.duration;
      if (!Number.isFinite(duration) || duration <= 0) {
        reject(new Error(`no duration (${duration})`));
        return;
      }
      audio.addEventListener("seeked", () => resolve({ durationMs: Math.round(duration * 1000), seeked: true }), { once: true });
      audio.currentTime = Math.max(0, duration - 0.5);
    }, { once: true });
    audio.src = mediaSrc(path);
    audio.load();
  });
}

function sampleTrack(path: string): Track {
  const fileName = path.split(/[\\/]/).pop() || path;
  return {
    id: -424242,
    path,
    fileName,
    fileExt: fileName.split(".").pop() || "",
    fileSize: 0,
    modifiedAt: 0,
    title: "Self test",
    artist: "Loavy",
    album: null,
    favorite: false,
    dateAdded: 0,
    playCount: 0
  };
}

/** Plays a file through Loavy's real player and waits for it to move. */
async function play(path: string) {
  const track = sampleTrack(path);
  await audioEngine.playTrack(track, [track], 0, "self-test");
  const started = Date.now();
  while (Date.now() - started < 12_000) {
    const snapshot = audioEngine.snapshot();
    if (snapshot.error) throw new Error(snapshot.error);
    if (snapshot.position > 1_200) return { positionMs: Math.round(snapshot.position), playing: snapshot.playing };
    await new Promise((resolve) => window.setTimeout(resolve, 200));
  }
  const snapshot = audioEngine.snapshot();
  throw new Error(`playback did not advance (position ${Math.round(snapshot.position)} ms, playing ${snapshot.playing})`);
}

export async function runSelfTestIfAsked() {
  const plan = await api.selfTestPlan().catch(() => null);
  if (!plan) return;
  const checks: Record<string, Check> = {};
  // Optional checks depend on outside services (YouTube); they are reported
  // but don't fail the test.
  const check = async (name: string, run: () => Promise<unknown>, options: { timeoutMs?: number; optional?: boolean } = {}) => {
    try {
      checks[name] = { ok: true, optional: options.optional, detail: await withTimeout(run(), options.timeoutMs ?? 20_000, name) };
    } catch (error) {
      checks[name] = { ok: false, optional: options.optional, error: error instanceof Error ? error.message : String(error) };
    }
  };

  await check("interface", async () => ({ userAgent: navigator.userAgent, width: window.innerWidth, height: window.innerHeight, rendered: document.querySelectorAll(".sidebar, .desktopShell").length > 0 }));
  await check("library", async () => ({ tracks: (await api.listTracks()).length }));
  await check("webAudio", async () => {
    const context = new AudioContext();
    const state = context.state;
    await context.close();
    return { state, sampleRate: context.sampleRate };
  });
  for (const sample of plan.samples) {
    await check(`decode ${sample.split(/[\\/]/).pop()}`, () => decode(sample));
  }
  const playable = plan.samples.find((sample) => /\.(ogg|opus|flac|wav)$/i.test(sample)) ?? plan.samples[0];
  if (playable) await check("playback", () => play(playable));
  audioEngine.pauseForRoom();

  // The downloader installs its own yt-dlp, Deno and spotDL for this system.
  await check("downloaderTools", async () => {
    const status = await api.repairDownloaderTools();
    if (!status.installed || !status.ffmpegInstalled || !status.jsRuntimeInstalled || !status.spotdlInstalled) throw new Error(JSON.stringify(status));
    return status;
  }, { timeoutMs: 300_000 });
  await check("youtubeMusicSearch", async () => {
    const songs = await api.ytmusicSearch("lofi hip hop", "en");
    if (!songs.length) throw new Error("no results");
    return { results: songs.length, first: songs[0].title };
  }, { timeoutMs: 30_000, optional: true });

  const ok = Object.values(checks).every((item) => item.ok || item.optional);
  await api.selfTestReport(JSON.stringify({ ok, checks }, null, 2));
}
