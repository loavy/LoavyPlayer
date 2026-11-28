/**
 * Interface language: English (the source text) and Brazilian Portuguese.
 *
 * Text is written in English in the components and wrapped in t("…"). With
 * Portuguese selected, t() looks the sentence up in the pt-BR dictionary; any
 * sentence without a translation simply stays in English. Placeholders are
 * written {0}, {1}… and filled from the extra arguments.
 */
import { ptBR } from "./i18n.pt-BR";

export type LanguageSetting = "auto" | "en" | "pt-BR";
export type Language = "en" | "pt-BR";

const STORAGE_KEY = "loavy.language";
const listeners = new Set<() => void>();

function readSetting(): LanguageSetting {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "en" || saved === "pt-BR" ? saved : "auto";
  } catch {
    return "auto";
  }
}

function systemLanguage(): Language {
  const languages = typeof navigator === "undefined" ? [] : [...(navigator.languages || []), navigator.language];
  return languages.some((value) => typeof value === "string" && value.toLowerCase().startsWith("pt")) ? "pt-BR" : "en";
}

let setting: LanguageSetting = readSetting();
let current: Language = setting === "auto" ? systemLanguage() : setting;

function apply() {
  current = setting === "auto" ? systemLanguage() : setting;
  if (typeof document !== "undefined") document.documentElement.lang = current === "pt-BR" ? "pt-BR" : "en";
}
apply();

export function languageSetting(): LanguageSetting {
  return setting;
}

export function language(): Language {
  return current;
}

export function setLanguageSetting(next: LanguageSetting) {
  setting = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Storage can be unavailable; the choice still applies until restart.
  }
  apply();
  listeners.forEach((listener) => listener());
}

export function subscribeLanguage(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Other windows (the mini player) follow a language change made here. */
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    // Text is chosen while the window renders, so a reload shows the new language everywhere.
    window.location.reload();
  });
}

type Value = string | number | null | undefined;

function fill(text: string, values: Value[]) {
  if (!values.length) return text;
  return text.replace(/\{(\d+)\}/g, (match, index) => {
    const value = values[Number(index)];
    return value === undefined || value === null ? "" : String(value);
  });
}

/** Translates an interface sentence written in English. */
export function t(text: string, ...values: Value[]): string {
  if (current === "pt-BR") {
    const translated = ptBR[text];
    if (translated !== undefined) return fill(translated, values);
  }
  return fill(text, values);
}

/** Translates a message that may come from the app's engine (errors, statuses). */
export function tMessage(message: string): string {
  if (current !== "pt-BR" || !message) return message;
  const exact = ptBR[message];
  if (exact !== undefined) return exact;
  const trimmed = message.trim();
  return ptBR[trimmed] ?? message;
}

/** The locale for numbers and dates in the chosen language. */
export function locale(): string {
  return current === "pt-BR" ? "pt-BR" : "en-US";
}
