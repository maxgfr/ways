/**
 * Translations. Every user-facing string lives in a catalogue, one standard
 * JSON bundle per language under `locales/`: `en.json` is the source (its keys
 * are the type) and the fallback; the others carry the same keys, which a test
 * checks. A new language is a new bundle, written by a translation tool such
 * as ultrai18n, and one line in LANGS.
 *
 * `t()` reads the current language; the app opens in English and a choice
 * made in the settings is remembered.
 */
import { effect, signal } from "@preact/signals";
import de from "./locales/de.json";
import en from "./locales/en.json";
import fr from "./locales/fr.json";

export type MessageKey = keyof typeof en;
export type Lang = "en" | "fr" | "de";

export const LANGS: { id: Lang; name: string; locale: string }[] = [
  { id: "en", name: "English", locale: "en-GB" },
  { id: "fr", name: "Français", locale: "fr-FR" },
  { id: "de", name: "Deutsch", locale: "de-DE" },
];

const CATALOGUES: Record<Lang, Partial<Record<MessageKey, string>>> = { en, fr, de };
const KEY = "ways:lang";

function isLang(v: unknown): v is Lang {
  return LANGS.some((x) => x.id === v);
}

/** `?lang=fr` in the address, as the French page links here: the language of this visit, never saved. */
function askedLang(): Lang | null {
  const asked =
    typeof location === "undefined" ? null : new URLSearchParams(location.search).get("lang");
  return isLang(asked) ? asked : null;
}

/** Takes `?lang=` out of the address: a language picked here wins over it, after a reload too. */
function forgetAskedLang(): void {
  const url = new URL(location.href);
  if (!url.searchParams.has("lang")) return;
  url.searchParams.delete("lang");
  history.replaceState(history.state, "", url);
}

function initial(): Lang {
  const asked = askedLang();
  if (asked) return asked;
  try {
    const saved = localStorage.getItem(KEY);
    if (isLang(saved)) return saved;
  } catch {}
  return "en";
}

export const lang = signal<Lang>(typeof window === "undefined" ? "en" : initial());

if (typeof document !== "undefined") {
  effect(() => {
    document.documentElement.lang = lang.value;
  });
}

/** Switches language and remembers the choice. */
export function setLang(next: Lang): void {
  forgetAskedLang();
  lang.value = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {}
}

/** The current language's version of a message, with its `{name}` placeholders filled. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const text = CATALOGUES[lang.value][key] ?? en[key];
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** Picks the singular or plural message for a count, by the language's own rule. */
export function plural(
  n: number,
  one: MessageKey,
  other: MessageKey,
  vars: Record<string, string | number> = {},
): string {
  const single = new Intl.PluralRules(locale()).select(n) === "one";
  return t(single ? one : other, { n, ...vars });
}

/** The BCP 47 locale of the current language, for Intl formatting. */
export function locale(): string {
  const id = lang.value;
  return LANGS.find((x) => x.id === id)?.locale ?? "en-GB";
}

/** A distance in metres, as the current language writes it ("350 m", "1.2 km" / "1,2 km"). */
export function formatDistance(m: number): string {
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  const km = m / 1000;
  return `${km.toLocaleString(locale(), { maximumFractionDigits: km < 10 ? 1 : 0 })} km`;
}

/** A duration in seconds as "8 min" or "1 h 05". Anything under a minute is one minute. */
export function formatDuration(seconds: number): string {
  const min = Math.max(1, Math.round(seconds / 60));
  if (min < 60) return t("unit.min", { n: min });
  return t("unit.hmin", { h: Math.floor(min / 60), m: String(min % 60).padStart(2, "0") });
}

/** A clock time ("14:05"), in the time zone of the place when it is known. */
export function formatTime(ms: number, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat(locale(), {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...(timeZone ? { timeZone } : {}),
    }).format(ms);
  } catch {
    return new Intl.DateTimeFormat(locale(), {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(ms);
  }
}

/** How far away a moment is, in whole minutes from `now` (negative when it has passed). */
export function minutesUntil(ms: number, now = Date.now()): number {
  return Math.round((ms - now) / 60000);
}
