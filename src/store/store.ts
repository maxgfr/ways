/**
 * What the user keeps: saved places and stops, and the last things they looked
 * up. One small document in IndexedDB, in this browser only. Each change is
 * applied to what is stored at that moment, so two tabs never undo each other;
 * a tab hears of the other's through a BroadcastChannel. While IndexedDB is
 * unavailable the changes stay in memory, are tried again, and the interface
 * says so.
 */
import { computed, signal } from "@preact/signals";
import { keepRecents } from "../app/prefs";
import type { Point } from "../providers/types";

export interface Saved {
  id: string;
  kind: "place" | "stop";
  point: Point;
  /** The OpenStreetMap object of a place, to find its details again. */
  osm?: string;
  savedAt: number;
}

export interface Recent {
  kind: "place" | "stop";
  point: Point;
  osm?: string;
  at: number;
}

export interface Doc {
  version: 1;
  saved: Saved[];
  recents: Recent[];
  /** When the recents were last cleared: one looked up before that is not written again. */
  cleared?: number;
}

const DB_NAME = "ways";
const STORE = "kept";
const ID = "doc";
export const MAX_RECENTS = 8;

export function emptyDoc(): Doc {
  return { version: 1, saved: [], recents: [] };
}

function isPoint(v: unknown): v is Point {
  const p = v as Partial<Point> | null;
  return (
    !!p &&
    typeof p === "object" &&
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    typeof p.name === "string" &&
    (p.stopId === undefined || typeof p.stopId === "string")
  );
}

function isKind(v: unknown): v is "place" | "stop" {
  return v === "place" || v === "stop";
}

/** A stored document, with anything unreadable left out rather than trusted. */
export function parseDoc(raw: unknown): Doc {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const saved = (Array.isArray(r.saved) ? r.saved : []).filter(
    (s): s is Saved =>
      !!s &&
      typeof s.id === "string" &&
      isKind(s.kind) &&
      isPoint(s.point) &&
      Number.isFinite(s.savedAt) &&
      (s.osm === undefined || typeof s.osm === "string"),
  );
  const recents = (Array.isArray(r.recents) ? r.recents : []).filter(
    (x): x is Recent =>
      !!x &&
      isKind(x.kind) &&
      isPoint(x.point) &&
      Number.isFinite(x.at) &&
      (x.osm === undefined || typeof x.osm === "string"),
  );
  return {
    version: 1,
    saved,
    recents: recents.slice(0, MAX_RECENTS),
    ...(Number.isFinite(r.cleared) ? { cleared: r.cleared as number } : {}),
  };
}

/** Two points are the same place when they share a stop, or sit within a few metres. */
export function samePlace(a: Point, b: Point): boolean {
  if (a.stopId && b.stopId) return a.stopId === b.stopId;
  return Math.abs(a.lat - b.lat) < 0.00005 && Math.abs(a.lng - b.lng) < 0.00005;
}

export function withRecent(doc: Doc, entry: Recent): Doc {
  const rest = doc.recents.filter((r) => !samePlace(r.point, entry.point));
  return { ...doc, recents: [entry, ...rest].slice(0, MAX_RECENTS) };
}

export function withSaved(doc: Doc, entry: Saved): Doc {
  if (doc.saved.some((s) => samePlace(s.point, entry.point))) return doc;
  return { ...doc, saved: [entry, ...doc.saved] };
}

export function withoutSaved(doc: Doc, point: Point): Doc {
  return { ...doc, saved: doc.saved.filter((s) => !samePlace(s.point, point)) };
}

/** Saved entries run from the newest to the oldest. */
export function withRestored(doc: Doc, entry: Saved): Doc {
  const next = withSaved(doc, entry);
  return { ...next, saved: [...next.saved].sort((a, b) => b.savedAt - a.savedAt) };
}

export const doc = signal<Doc>(emptyDoc());
/** Set when the browser refuses to store: what is kept will not survive the tab. */
export const storageError = signal(false);

let opening: Promise<IDBDatabase> | null = null;
/** The database. After a refusal, or 3 s without an answer, the next call asks again. */
function database(): Promise<IDBDatabase> {
  if (opening) return opening;
  const attempt = new Promise<IDBDatabase>((resolve, reject) => {
    setTimeout(() => reject(new Error("busy")), 3000);
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => {
      // The browser may close it on its own, on a phone short of memory for example.
      request.result.onclose = () => {
        opening = null;
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
  opening = attempt;
  attempt.catch(() => {
    if (opening === attempt) opening = null;
  });
  return attempt;
}

/** A change to the document, as data: one the page had no time to write waits as text. */
export type Change =
  | { do: "save" | "restore"; entry: Saved }
  | { do: "unsave"; point: Point }
  | { do: "remember"; entry: Recent }
  | { do: "forget"; point: Point }
  /** Up to when; one left behind by an earlier version of the app does not say. */
  | { do: "forgetAll"; at?: number };

/** Applies a change. Applying it a second time changes nothing more. */
export function applied(doc: Doc, change: Change): Doc {
  switch (change.do) {
    case "save":
      return withSaved(doc, change.entry);
    case "restore":
      return withRestored(doc, change.entry);
    case "unsave":
      return withoutSaved(doc, change.point);
    case "remember":
      // Another tab, or one closed since, may only get to write it after the recents were cleared.
      return change.entry.at <= (doc.cleared ?? -Infinity) ? doc : withRecent(doc, change.entry);
    case "forget":
      return { ...doc, recents: doc.recents.filter((r) => !samePlace(r.point, change.point)) };
    case "forgetAll": {
      const { at } = change;
      if (at === undefined) return { ...doc, recents: [] };
      return {
        ...doc,
        recents: doc.recents.filter((r) => r.at > at),
        cleared: Math.max(at, doc.cleared ?? at),
      };
    }
  }
}

/** Changes read back from text, without anything malformed. */
export function parseChanges(raw: unknown): Change[] {
  return (Array.isArray(raw) ? raw : []).filter((c): c is Change => {
    switch (c?.do) {
      case "save":
      case "restore":
        return parseDoc({ saved: [c.entry] }).saved.length === 1;
      case "remember":
        return parseDoc({ recents: [c.entry] }).recents.length === 1;
      case "unsave":
      case "forget":
        return isPoint(c.point);
      default:
        return c?.do === "forgetAll" && (c.at === undefined || Number.isFinite(c.at));
    }
  });
}

const WAITING_KEY = "ways:waiting";

/** What was taken over and is not written yet: it stays there meanwhile, as this page may end too. */
let taken = "";

/** The changes a page left behind when it closed, taken over by this one. */
function leftBehind(): Change[] {
  try {
    const raw = localStorage.getItem(WAITING_KEY);
    if (!raw || raw === taken) return [];
    taken = raw;
    // Recents may have been turned off since.
    return parseChanges(JSON.parse(raw)).filter((c) => c.do !== "remember" || keepRecents.peek());
  } catch {
    return [];
  }
}

/** Applies changes to what is stored now, in one transaction, and returns the result. */
async function stored(changes: Change[]): Promise<Doc> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, changes.length > 0 ? "readwrite" : "readonly");
    let next = emptyDoc();
    const read = tx.objectStore(STORE).get(ID);
    read.onsuccess = () => {
      if (typeof read.result === "string") {
        try {
          next = parseDoc(JSON.parse(read.result));
        } catch {
          // Damaged: set aside in the same transaction as what replaces it, rather than lost.
          if (changes.length > 0) tx.objectStore(STORE).put(read.result, "unreadable");
        }
      }
      if (changes.length === 0) return;
      next = changes.reduce(applied, next);
      tx.objectStore(STORE).put(JSON.stringify(next), ID);
    };
    // A full disk is only known when the transaction ends.
    tx.oncomplete = () => resolve(next);
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

/** What was taken over is written: unless another page left more since, nothing waits any longer. */
function nothingLeft(text: string): void {
  if (!text) return;
  if (taken === text) taken = "";
  try {
    if (localStorage.getItem(WAITING_KEY) === text) localStorage.removeItem(WAITING_KEY);
  } catch {}
}

const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("ways-kept");
/** Changes made here and not written yet: they wait for as long as the browser refuses. */
let pending: Change[] = [];
let running = false;
let again = false;
let retry: ReturnType<typeof setTimeout> | undefined;

/**
 * Writes what is pending over what is stored, and shows the result. What another tab wrote, or
 * what was there before the database answered, is never replaced as a whole.
 */
async function sync(): Promise<void> {
  if (typeof window === "undefined") return;
  again = true;
  if (running) return;
  running = true;
  clearTimeout(retry);
  try {
    while (again) {
      again = false;
      const batch = pending;
      const text = taken;
      const next = await stored(batch);
      nothingLeft(text);
      pending = pending.slice(batch.length);
      doc.value = pending.reduce(applied, next);
      storageError.value = false;
      if (batch.length > 0) channel?.postMessage(JSON.stringify(next));
    }
  } catch {
    storageError.value = true;
    retry = setTimeout(() => void sync(), 5000);
  } finally {
    running = false;
  }
}

function update(change: Change): void {
  doc.value = applied(doc.value, change);
  pending = [...pending, change];
  void sync();
}

if (typeof window !== "undefined") {
  pending = leftBehind();
  void sync();
  // Closing in the middle of a write loses it: a synchronous copy waits for the next opening.
  window.addEventListener("pagehide", () => {
    if (pending.length === 0) return;
    try {
      localStorage.setItem(WAITING_KEY, JSON.stringify([...leftBehind(), ...pending]));
    } catch {}
  });
  // Back from the browser's page cache: nobody else may have taken over what was left behind.
  window.addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    pending = [...pending, ...leftBehind()];
    void sync();
  });
  channel?.addEventListener("message", () => void sync());
  // A tab asleep in the background hears nothing: it reads again when it comes back.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void sync();
  });
}

export const saved = computed(() => doc.value.saved);
export const recents = computed(() => doc.value.recents);

export function isSaved(point: Point): boolean {
  return doc.value.saved.some((s) => samePlace(s.point, point));
}

export function save(kind: "place" | "stop", point: Point, osm?: string): void {
  const entry: Saved = {
    id: crypto.randomUUID(),
    kind,
    point,
    ...(osm ? { osm } : {}),
    savedAt: Date.now(),
  };
  update({ do: "save", entry });
}

export function unsave(point: Point): void {
  update({ do: "unsave", point });
}

/** Puts back something removed by mistake, where it was in the list. */
export function restore(entry: Saved): void {
  update({ do: "restore", entry });
}

export function remember(kind: "place" | "stop", point: Point, osm?: string): void {
  if (!point.name || !keepRecents.peek()) return;
  // Always after the last time they were cleared, even if the clock was put back since.
  const at = Math.max(Date.now(), (doc.peek().cleared ?? 0) + 1);
  const entry: Recent = { kind, point, ...(osm ? { osm } : {}), at };
  update({ do: "remember", entry });
}

/** Takes over what a closed page left behind, so that what is forgotten next stays forgotten. */
function takeOver(): void {
  pending = [...pending, ...leftBehind()];
}

export function forgetRecent(point: Point): void {
  takeOver();
  update({ do: "forget", point });
}

export function forgetRecents(): void {
  takeOver();
  const at = Math.max(Date.now(), ...doc.peek().recents.map((r) => r.at));
  update({ do: "forgetAll", at });
}
