import { afterAll, beforeEach, expect, test } from "bun:test";
import { dropMovedCopies, install, PACKS_CACHE, type RegionInfo, remove } from "./packs";

const BASE = "https://ways.maxgfr.fr/";
const FILES = ["stops.bin.gz", "lines.json"];
const region = (built: string): RegionInfo => ({
  id: "rennes",
  name: "Rennes",
  timezone: "Europe/Paris",
  bbox: [-2, 48, -1, 49],
  built,
  days: ["2026-12-23"],
  bytes: 1,
  files: FILES,
  sources: [],
});

const real = {
  document: globalThis.document,
  caches: globalThis.caches,
  fetch: globalThis.fetch,
  localStorage: globalThis.localStorage,
};
/** What the browser holds: address to content. */
const held = new Map<string, string>();
/** The build the site serves, and the file that does not arrive. */
let served = "1";
let missing = "";
let full = false;
/** The file the browser refuses to keep. */
let refused = "";
let list = "[]";

beforeEach(async () => {
  held.clear();
  served = "1";
  missing = "";
  full = false;
  refused = "";
  list = "[]";
  const cache = {
    put: async (url: string, res: Response) => {
      if (refused && url.includes(refused)) throw new DOMException("full", "QuotaExceededError");
      held.set(url, await res.text());
    },
    keys: async () => [...held.keys()].map((url) => ({ url })),
    delete: async (req: string | { url: string }) =>
      held.delete(typeof req === "string" ? req : req.url),
  };
  Object.assign(globalThis, {
    document: { baseURI: BASE },
    localStorage: {
      getItem: () => list,
      setItem: (_key: string, value: string) => {
        if (full) throw new DOMException("full", "QuotaExceededError");
        list = value;
      },
    },
    caches: { open: async (name: string) => (name === PACKS_CACHE ? cache : undefined) },
    fetch: async (url: string) => {
      const file = url.split("/").at(-1);
      if (file === "index.json") return Response.json([region(served)]);
      return file === missing
        ? new Response("", { status: 503 })
        : new Response(`${file} of ${served}`);
    },
  });
  await install(region("1"), () => {});
});
afterAll(() => void Object.assign(globalThis, real));

const contents = () => [...held.values()].sort();

test("an update cut half-way leaves the copy in use whole", async () => {
  served = "2";
  missing = "lines.json";
  await expect(install(region("2"), () => {})).rejects.toThrow();
  expect(contents()).toEqual(["lines.json of 1", "stops.bin.gz of 1"]);
});

test("files published again during the download are not taken for the build asked for", async () => {
  served = "3";
  await expect(install(region("2"), () => {})).rejects.toThrow();
  expect(contents()).toEqual(["lines.json of 1", "stops.bin.gz of 1"]);
});

test("a list of areas the browser refuses to store is a failure, not a success", async () => {
  served = "2";
  full = true;
  await expect(install(region("2"), () => {})).rejects.toThrow();
  expect(contents()).toEqual(["lines.json of 1", "stops.bin.gz of 1"]);
});

test("downloading the copy in use again, without success, leaves it whole", async () => {
  refused = "lines.json";
  await expect(install(region("1"), () => {})).rejects.toThrow();
  expect(contents()).toEqual(["lines.json of 1", "stops.bin.gz of 1"]);
  refused = "";
  full = true;
  await expect(install(region("1"), () => {})).rejects.toThrow();
  expect(contents()).toEqual(["lines.json of 1", "stops.bin.gz of 1"]);
});

test("an update the browser has no room for leaves nothing of itself behind", async () => {
  served = "2";
  refused = "lines.json";
  await expect(install(region("2"), () => {})).rejects.toThrow();
  expect(contents()).toEqual(["lines.json of 1", "stops.bin.gz of 1"]);
});

test("a download that fails leaves the files of the same one another tab finished meanwhile", async () => {
  served = "2";
  const cache = await caches.open(PACKS_CACHE);
  const { put } = cache;
  // The other tab finishes while this one writes its last file, which the browser then refuses.
  cache.put = async (url, res) => {
    if (!String(url).includes("lines.json")) return put(url, res);
    cache.put = put;
    await install(region("2"), () => {});
    throw new DOMException("full", "QuotaExceededError");
  };
  try {
    await expect(install(region("2"), () => {})).rejects.toThrow();
  } finally {
    cache.put = put;
  }
  expect(contents()).toEqual(["lines.json of 2", "stops.bin.gz of 2"]);
});

test("an area listed without its files, as after a move from the old address, is to download again", async () => {
  expect(await dropMovedCopies()).toEqual([]);
  expect(JSON.parse(list)).toHaveLength(1);
  held.clear();
  expect((await dropMovedCopies()).map((r) => r.id)).toEqual(["rennes"]);
  expect(JSON.parse(list)).toEqual([]);
});

test("a complete update replaces the copy before", async () => {
  served = "2";
  await install(region("2"), () => {});
  expect(contents()).toEqual(["lines.json of 2", "stops.bin.gz of 2"]);
});

test("an area removed or updated in another tab is not used here as it was", async () => {
  const listeners: ((e: { key: string | null }) => void)[] = [];
  const before = globalThis.window;
  Object.assign(globalThis, {
    window: { addEventListener: (_type: string, run: () => void) => listeners.push(run) },
  });
  try {
    // A copy of the module of its own, as a second tab has.
    const second = (await import(`${"./packs"}?second-tab`)) as typeof import("./packs");
    const trip = { from: { lat: 48.1, lng: -1.6 }, to: { lat: 48.2, lng: -1.7 } };
    const ask = () => second.regionFor(trip as Parameters<typeof second.regionFor>[0]);
    const told = () => {
      for (const run of listeners) run({ key: "ways:regions" });
    };
    expect(ask()?.built).toBe("1");
    served = "2";
    await install(region("2"), () => {});
    told();
    expect(ask()?.built).toBe("2");
    await remove("rennes");
    told();
    expect(ask()).toBeNull();
  } finally {
    Object.assign(globalThis, { window: before });
  }
});
