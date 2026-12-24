import { describe, expect, test } from "bun:test";
import { auditHtml, CSP, fontsCss, serviceWorker } from "./build";

describe("build", () => {
  test("the CSP loads code, styles and fonts from the site only", () => {
    expect(CSP).toContain("script-src 'self'");
    expect(CSP).toContain("style-src 'self'");
    expect(CSP).toContain("font-src 'self'");
    expect(CSP).not.toContain("unsafe-inline");
    expect(CSP).not.toContain("unsafe-eval");
    expect(CSP).toContain("default-src 'none'");
  });

  test("auditHtml refuses inline code and other origins", () => {
    expect(() => auditHtml("<script>alert(1)</script>")).toThrow();
    expect(() => auditHtml("<style>a{}</style>")).toThrow();
    expect(() => auditHtml('<a onclick="x()">x</a>')).toThrow();
    expect(() => auditHtml('<script src="https://cdn.example/x.js"></script>')).toThrow();
    expect(() => auditHtml('<link href="/abs.css" />')).toThrow();
    expect(() => auditHtml('<script type="module" src="./index.js"></script>')).not.toThrow();
  });

  test("auditHtml takes the site's own address and structured data, and nothing near them", () => {
    const canonical = (href: string) => `<link rel="canonical" href="${href}" />`;
    const data = (body: string) => `<script type="application/ld+json">${body}</script>`;
    expect(() => auditHtml(canonical("https://ways.maxgfr.fr/"))).not.toThrow();
    expect(() => auditHtml(canonical("https://ways.maxgfr.fr.example/"))).toThrow();
    expect(() => auditHtml('<link rel="icon" href="https://ways.maxgfr.fr/" />')).toThrow();
    expect(() => auditHtml(data('{"@type":"WebApplication"}'))).not.toThrow();
    expect(() => auditHtml(data("alert(1)"))).toThrow();
  });

  test("the service worker precaches the files and keeps map tiles", () => {
    const sw = serviceWorker(["assets/a.js", "fonts/f.woff2"], "abc");
    expect(sw).toContain('"ways-abc"');
    expect(sw).toContain('"./assets/a.js"');
    expect(sw).toContain("tiles.openfreemap.org");
    expect(sw).toContain('"ways-tiles-kept"');
  });

  test("the page comes from the network, and from the kept copy when offline", async () => {
    const listeners: Record<string, (e: unknown) => void> = {};
    const kept = new Response("kept page");
    let online = true;
    const run = new Function("self", "caches", "fetch", "location", serviceWorker([], "abc"));
    run(
      { addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn) },
      { match: async (req: string) => (req === "./" ? kept : undefined) },
      async () => {
        if (!online) throw new TypeError("offline");
        return new Response("fresh page");
      },
      { origin: "https://ways.maxgfr.fr" },
    );
    const open = async (url = "https://ways.maxgfr.fr/") => {
      let answer: Promise<Response> | undefined;
      listeners.fetch?.({
        request: { url, method: "GET", mode: "navigate" },
        respondWith: (r: Promise<Response>) => (answer = r),
      });
      return (await answer)?.text();
    };
    expect(await open()).toBe("fresh page");
    online = false;
    expect(await open()).toBe("kept page");
    // The page that copies the data of the old address is left to the browser.
    expect(await open("https://ways.maxgfr.fr/move.html")).toBeUndefined();
    // So is what search engines read.
    for (const path of ["about/", "about/fr/", "robots.txt", "sitemap.xml", "og.png"]) {
      expect(await open(`https://ways.maxgfr.fr/${path}`)).toBeUndefined();
    }
  });

  /** Runs the service worker's code against a Cache Storage in memory. */
  function runWorker(version: string, kept: string[]) {
    const store = new Map(kept.map((k) => [k, [] as { url: string; cache?: string }[]]));
    const on: Record<string, (e: unknown) => void> = {};
    const caches = {
      open: async (name: string) => {
        if (!store.has(name)) store.set(name, []);
        return {
          addAll: async (all: { url: string; cache?: string }[]) => {
            store.get(name)?.push(...all);
          },
        };
      },
      keys: async () => [...store.keys()],
      delete: async (name: string) => store.delete(name),
    };
    const self = {
      addEventListener: (type: string, f: (e: unknown) => void) => {
        on[type] = f;
      },
      skipWaiting: async () => {},
      clients: { claim: async () => {}, matchAll: async () => [] },
    };
    class FakeRequest {
      cache: string | undefined;
      constructor(
        readonly url: string,
        init?: { cache?: string },
      ) {
        this.cache = init?.cache;
      }
    }
    new Function("self", "caches", "Request", serviceWorker(["assets/a.js"], version))(
      self,
      caches,
      FakeRequest,
    );
    const fire = async (type: string) => {
      let done: Promise<unknown> = Promise.resolve();
      on[type]?.({
        waitUntil: (p: Promise<unknown>) => {
          done = p;
        },
      });
      await done;
    };
    return { store, fire };
  }

  test("a new version is fetched past the browser's cache, which may still hold the old page", async () => {
    const { store, fire } = runWorker("new", []);
    await fire("install");
    const got = store.get("ways-new") ?? [];
    expect(got.map((r) => r.url)).toEqual(["./", "./assets/a.js"]);
    expect(got.every((r) => r.cache === "reload")).toBe(true);
  });

  test("the version before stays for the pages open on it; other sites' caches are left alone", async () => {
    const { store, fire } = runWorker("cccccccccccc", [
      "spots-1",
      "ways-aaaaaaaaaaaa",
      "ways-bbbbbbbbbbbb",
      "ways-tiles",
      "ways-tiles-kept",
      "ways-packs",
    ]);
    await fire("install");
    await fire("activate");
    expect([...store.keys()]).toEqual([
      "spots-1",
      "ways-bbbbbbbbbbbb",
      "ways-tiles",
      "ways-tiles-kept",
      "ways-packs",
      "ways-cccccccccccc",
    ]);
  });

  test("another site's cache whose name starts alike is not taken for an old version", async () => {
    const others = ["ways-notes", "ways-notes-v2", "ways-2026", "ways-abcdefabcdefabcd"];
    const { store, fire } = runWorker("cccccccccccc", ["ways-aaaaaaaaaaaa", ...others]);
    await fire("install");
    await fire("activate");
    expect([...store.keys()]).toEqual(["ways-aaaaaaaaaaaa", ...others, "ways-cccccccccccc"]);
  });

  test("offline, a tile kept before the map data was updated is still shown", async () => {
    const tile = (version: string, at = "14/8000/5700") =>
      `https://tiles.openfreemap.org/planet/${version}/${at}.pbf`;
    const kept = new Map([
      ["ways-tiles-kept", new Map([[tile("20261213_080001_pt"), "kept tile"]])],
      ["ways-tiles", new Map([[tile("20261213_080001_pt", "5/16/11"), "seen tile"]])],
    ]);
    const answer = (name: string, url: string) => {
      const body = kept.get(name)?.get(url);
      return body === undefined ? undefined : new Response(body);
    };
    const listeners: Record<string, (e: unknown) => void> = {};
    new Function("self", "caches", "fetch", "location", serviceWorker([], "abc"))(
      { addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn) },
      {
        match: async (req: { url: string }, opts: { cacheName: string }) =>
          answer(opts.cacheName, req.url),
        open: async (name: string) => ({
          keys: async () => [...(kept.get(name)?.keys() ?? [])].map((url) => ({ url })),
          match: async (req: { url: string }) => answer(name, req.url),
        }),
      },
      async () => {
        throw new TypeError("offline");
      },
      { origin: "https://ways.maxgfr.fr" },
    );
    const load = async (url: string) => {
      let answered: Promise<Response> | undefined;
      listeners.fetch?.({
        request: { url, method: "GET" },
        respondWith: (r: Promise<Response>) => (answered = r),
      });
      return (await answered)?.text();
    };
    expect(await load(tile("20261213_080001_pt"))).toBe("kept tile");
    expect(await load(tile("20261220_080001_pt"))).toBe("kept tile");
    expect(await load(tile("20261220_080001_pt", "5/16/11"))).toBe("seen tile");
    // One never seen, in any version, is still missing.
    await expect(load(tile("20261220_080001_pt", "14/1/1"))).rejects.toThrow("offline");
  });

  test("fonts are served from the site", () => {
    expect(fontsCss()).toContain('url("./fonts/');
    expect(fontsCss()).not.toContain("http");
  });
});
