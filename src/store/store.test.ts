import { describe, expect, test } from "bun:test";
import {
  applied,
  type Change,
  emptyDoc,
  MAX_RECENTS,
  parseChanges,
  parseDoc,
  samePlace,
  withoutSaved,
  withRecent,
  withRestored,
  withSaved,
} from "./store";

const a = { lat: 48.1, lng: -1.6, name: "A" };
const b = { lat: 48.2, lng: -1.7, name: "B" };

describe("samePlace", () => {
  test("stops are compared by id, places by position", () => {
    expect(samePlace({ ...a, stopId: "s1" }, { ...b, stopId: "s1" })).toBe(true);
    expect(samePlace({ ...a, stopId: "s1" }, { ...a, stopId: "s2" })).toBe(false);
    expect(samePlace(a, { ...a, name: "renamed", lat: a.lat + 0.00001 })).toBe(true);
    expect(samePlace(a, b)).toBe(false);
  });
});

describe("recents", () => {
  test("the newest comes first and a repeat moves up instead of doubling", () => {
    let d = emptyDoc();
    d = withRecent(d, { kind: "place", point: a, at: 1 });
    d = withRecent(d, { kind: "place", point: b, at: 2 });
    d = withRecent(d, { kind: "place", point: a, at: 3 });
    expect(d.recents.map((r) => r.point.name)).toEqual(["A", "B"]);
    expect(d.recents[0]?.at).toBe(3);
  });

  test("capped", () => {
    let d = emptyDoc();
    for (let i = 0; i < MAX_RECENTS + 5; i++)
      d = withRecent(d, { kind: "place", point: { lat: i, lng: i, name: `p${i}` }, at: i });
    expect(d.recents).toHaveLength(MAX_RECENTS);
    expect(d.recents[0]?.point.name).toBe(`p${MAX_RECENTS + 4}`);
  });
});

describe("saved", () => {
  test("saving twice keeps one; removing takes it out", () => {
    let d = withSaved(emptyDoc(), { id: "1", kind: "place", point: a, savedAt: 1 });
    d = withSaved(d, { id: "2", kind: "place", point: a, savedAt: 2 });
    expect(d.saved).toHaveLength(1);
    expect(withoutSaved(d, a).saved).toHaveLength(0);
  });

  test("what is put back takes its place again, once", () => {
    const entry = { id: "1", kind: "place", point: a, savedAt: 1 } as const;
    const d = withSaved(emptyDoc(), { id: "2", kind: "place", point: b, savedAt: 2 });
    const back = withRestored(withRestored(d, entry), entry);
    expect(back.saved.map((s) => s.id)).toEqual(["2", "1"]);
  });
});

describe("parseDoc", () => {
  test("drops what is malformed and keeps the rest", () => {
    const d = parseDoc({
      saved: [
        { id: "1", kind: "place", point: a, savedAt: 1 },
        { id: "2", kind: "planet", point: a, savedAt: 1 },
        { id: "3", kind: "stop", point: { lat: "x", lng: 1, name: "bad" }, savedAt: 1 },
        null,
      ],
      recents: [
        { kind: "stop", point: { ...b, stopId: "s" }, at: 5 },
        { kind: "stop", at: 5 },
      ],
    });
    expect(d.saved.map((s) => s.id)).toEqual(["1"]);
    expect(d.recents).toHaveLength(1);
  });

  test("anything that is not a document is an empty one", () => {
    expect(parseDoc("nope")).toEqual(emptyDoc());
    expect(parseDoc(null)).toEqual(emptyDoc());
  });
});

describe("changes a closing page leaves for the next one", () => {
  const all: Change[] = [
    { do: "save", entry: { id: "1", kind: "place", point: a, savedAt: 1 } },
    { do: "save", entry: { id: "2", kind: "place", point: b, savedAt: 2 } },
    { do: "remember", entry: { kind: "place", point: a, at: 1 } },
    { do: "unsave", point: a },
    { do: "forget", point: a },
    { do: "forgetAll", at: 1 },
    { do: "forgetAll" },
  ];

  test("they come back from text whole, and what is malformed does not", () => {
    const text = JSON.stringify([
      ...all,
      { do: "save", entry: { id: "3" } },
      { do: "forgetAll", at: "yesterday" },
      { do: "x" },
      null,
    ]);
    expect(parseChanges(JSON.parse(text))).toEqual(all);
    expect(parseChanges("nonsense")).toEqual([]);
  });

  test("written just before the page closed and applied again, they change nothing more", () => {
    const once = all.reduce(applied, emptyDoc());
    expect(once.saved.map((s) => s.id)).toEqual(["2"]);
    expect(all.reduce(applied, once)).toEqual(once);
  });

  test("a place looked up before the recents were cleared does not come back after", () => {
    const old: Change = { do: "remember", entry: { kind: "place", point: a, at: 3 } };
    const cleared = applied(applied(emptyDoc(), old), { do: "forgetAll", at: 5 });
    expect(cleared.recents).toEqual([]);
    expect(applied(cleared, old).recents).toEqual([]);
    // Nor from what is stored, read back by another page.
    const read = parseDoc(JSON.parse(JSON.stringify(cleared)));
    expect(applied(read, old).recents).toEqual([]);
    // What is looked up afterwards is kept, even when the clearing is written once more.
    const next: Change = { do: "remember", entry: { kind: "place", point: b, at: 6 } };
    const kept = applied(applied(read, next), { do: "forgetAll", at: 5 });
    expect(kept.recents.map((r) => r.point.name)).toEqual(["B"]);
  });
});
