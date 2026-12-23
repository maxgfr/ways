/** What a person keeps must not be lost: slow or refusing storage, two tabs, a slip of the finger. */
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { fakeServices, GARE, KENNEDY, REPUBLIQUE, setUp } from "./helpers";

test.beforeEach(async ({ page }) => {
  await setUp(page);
  await fakeServices(page);
});

const PARLEMENT = "48.11270,-1.67720,Parlement";
const kept = (page: Page) => page.getByRole("button", { name: /^Remove / });

async function save(page: Page, address: string): Promise<void> {
  await page.goto(`./#/${address}`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
}

/** The names of the places in the database: a save takes a moment to get there. */
const stored = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open("ways");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const read = open.result.transaction("kept").objectStore("kept").get("doc");
          read.onsuccess = () => {
            open.result.close();
            const { saved } = JSON.parse(read.result ?? '{"saved":[]}');
            resolve(saved.map((s: { point: { name: string } }) => s.point.name));
          };
        };
      }),
  );

async function secondTab(context: BrowserContext): Promise<Page> {
  const second = await context.newPage();
  await setUp(second);
  await fakeServices(second);
  return second;
}

test("a database slow to answer when the page opens does not cost the saved places", async ({
  page,
}) => {
  await save(page, `place/${PARLEMENT}`);
  await expect.poll(() => stored(page)).toEqual(["Parlement"]);
  // At the next opening the first request gets no answer, as on a phone short of memory.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("slow")) return;
    sessionStorage.setItem("slow", "1");
    const open = IDBFactory.prototype.open;
    let first = true;
    IDBFactory.prototype.open = function (...args: [string, number?]) {
      if (args[0] !== "ways" || !first) return open.apply(this, args);
      first = false;
      return {} as IDBOpenDBRequest;
    };
  });
  await page.reload();
  await save(page, `stop/${REPUBLIQUE}`);
  await page.goto("./#/saved");
  await expect(kept(page)).toHaveCount(2, { timeout: 15_000 });
  await expect.poll(() => stored(page)).toEqual(["République, Rennes", "Parlement"]);
  await page.reload();
  await expect(kept(page)).toHaveCount(2);
});

test("what the browser refused to store is stored once it accepts again", async ({ page }) => {
  await page.goto("./");
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    (window as unknown as { room: () => void }).room = () => {
      IDBObjectStore.prototype.put = put;
    };
  });
  await save(page, `place/${PARLEMENT}`);
  await page.goto("./#/");
  const refused = page.getByText("This browser refuses to store data");
  await expect(refused).toBeVisible();
  await page.evaluate(() => (window as unknown as { room: () => void }).room());
  await expect(refused).toBeHidden({ timeout: 15_000 });
  await expect.poll(() => stored(page)).toEqual(["Parlement"]);
  await page.reload();
  await page.goto("./#/saved");
  await expect(kept(page)).toHaveCount(1);
});

test("two tabs that cannot hear each other keep both their places", async ({ page, context }) => {
  // An older Safari has no BroadcastChannel; a tab asleep in the background does not listen.
  await context.addInitScript(() => {
    (window as unknown as { BroadcastChannel: unknown }).BroadcastChannel = undefined;
  });
  const second = await secondTab(context);
  await page.goto("./#/saved");
  await second.goto("./#/saved");
  await expect(second.getByText("Nothing saved yet.")).toBeVisible();
  await save(page, `place/${PARLEMENT}`);
  await expect.poll(() => stored(page)).toEqual(["Parlement"]);
  await save(second, `stop/${REPUBLIQUE}`);
  await expect.poll(() => stored(page)).toEqual(["République, Rennes", "Parlement"]);
  await second.goto("./#/saved");
  await second.reload();
  await expect(kept(second)).toHaveCount(2);
});

test("local mode chosen in one tab holds in the others, and is not undone by them", async ({
  page,
  context,
}) => {
  const second = await secondTab(context);
  await page.goto("./#/settings");
  await second.goto("./#/layers");
  await page.getByRole("button", { name: "Local", exact: true }).click();
  await second.getByRole("switch", { name: /Cycl/ }).click();
  await second.goto("./#/settings");
  await expect(second.getByRole("button", { name: "Local", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("ways:prefs") ?? "{}"));
  expect(stored.engine).toBe("device");
  expect(stored.layers.cycling).toBe(true);
});

test("a place removed by mistake comes back", async ({ page }) => {
  await save(page, `place/${PARLEMENT}`);
  await save(page, `stop/${REPUBLIQUE}`);
  await page.goto("./#/saved");
  await page.getByRole("button", { name: "Remove Parlement" }).click();
  await expect.poll(() => stored(page)).toEqual(["République, Rennes"]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(kept(page)).toHaveCount(2);
  await expect.poll(() => stored(page)).toEqual(["République, Rennes", "Parlement"]);
  await page.reload();
  await expect(kept(page).last()).toHaveAccessibleName("Remove Parlement");
  await expect(kept(page)).toHaveCount(2);
});

test("leaving guidance at once lets the screen sleep again", async ({ page }) => {
  await page.addInitScript(() => {
    const seen = window as unknown as { asked: number; released: number };
    seen.asked = 0;
    seen.released = 0;
    const request = async () => {
      seen.asked++;
      await new Promise((r) => setTimeout(r, 1500));
      return { release: async () => void seen.released++ };
    };
    Object.defineProperty(navigator, "wakeLock", { value: { request } });
  });
  await page.goto(`./#/dir/${GARE}/${KENNEDY}/car/0`);
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Exit" }).click();
  await expect(page.getByRole("button", { name: "Start" })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { released: number }).released))
    .toBe(1);
});

test("guidance left and started again before the browser answers holds one lock, then none", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const seen = window as unknown as { answers: (() => void)[]; released: number };
    seen.answers = [];
    seen.released = 0;
    const request = async () => {
      await new Promise<void>((resolve) => seen.answers.push(resolve));
      return { release: async () => void seen.released++ };
    };
    Object.defineProperty(navigator, "wakeLock", { value: { request } });
  });
  const released = () => page.evaluate(() => (window as unknown as { released: number }).released);
  await page.goto(`./#/dir/${GARE}/${KENNEDY}/car/0`);
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("button", { name: "Exit" }).click();
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByRole("button", { name: "Exit" })).toBeVisible();
  const asked = await page.evaluate(() => {
    const { answers } = window as unknown as { answers: (() => void)[] };
    for (const answer of answers) answer();
    return answers.length;
  });
  expect(asked).toBe(2);
  await expect.poll(released).toBe(1);
  await page.getByRole("button", { name: "Exit" }).click();
  await expect.poll(released).toBe(2);
});

test("a reload in the middle of a save does not lose it", async ({ page }) => {
  await page.goto(`./#/place/${PARLEMENT}`);
  const button = page.getByRole("button", { name: "Save", exact: true });
  await button.waitFor();
  // The click and the reload in one go: the database has no time to answer.
  await button.evaluate((el: HTMLElement) => {
    el.click();
    location.reload();
  });
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
  await expect.poll(() => stored(page)).toEqual(["Parlement"]);
});

test("a browser that gives no access to its storage still opens, and says so", async ({ page }) => {
  await page.addInitScript(() => {
    for (const name of ["indexedDB", "localStorage"]) {
      Object.defineProperty(window, name, {
        get() {
          throw new DOMException("denied", "SecurityError");
        },
      });
    }
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`./#/place/${PARLEMENT}`);
  await page.getByRole("button", { name: /^(Save|Enregistrer)$/ }).click();
  await expect(page.locator(".notice").first()).toBeVisible();
  expect(errors.filter((e) => !e.includes("denied"))).toEqual([]);
});

test("on a narrow phone, what can be done with a place fits the screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto(`./#/stop/${REPUBLIQUE}`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const box = await page.getByRole("button", { name: "Share" }).boundingBox();
  expect((box?.x ?? 999) + (box?.width ?? 0)).toBeLessThanOrEqual(360);
});
