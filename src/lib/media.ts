import { convertFileSrc } from "@tauri-apps/api/core";

/** Image or audio address for a file on this computer, or a web address as is. */
export function mediaSrc(path: string) {
  return /^(?:https?:|data:|blob:|ytstream:)/i.test(path.trim()) ? path.trim() : convertFileSrc(path);
}
