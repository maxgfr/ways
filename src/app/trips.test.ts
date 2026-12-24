import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setDeviceLookup } from "../providers/router";
import type { Itinerary, PlanRequest } from "../providers/types";
import { engine, setTravel, travel } from "./prefs";
import { route, userPosition, when } from "./state";
import { requestKey, resolveFrom, startTrips, trips } from "./trips";

const a = { lat: 48.1, lng: -1.6, name: "A" };
const b = { lat: 48.2, lng: -1.7, name: "B", stopId: "stop-b" };
const req: PlanRequest = { from: a, to: b, mode: "transit" };

describe("requestKey", () => {
  test("same request, same key; a name alone changes nothing", () => {
    const now = { kind: "now" as const, time: 0 };
    expect(requestKey(req, "auto", now)).toBe(
      requestKey({ ...req, from: { ...a, name: "renamed" } }, "auto", now),
    );
  });

  test("mode, time, engine and preferences each make a different request", () => {
    const now = { kind: "now" as const, time: 0 };
    const base = requestKey(req, "auto", now);
    const others = [
      requestKey({ ...req, mode: "bike" }, "auto", now),
      requestKey(req, "auto", { kind: "depart", time: 1000 }),
      requestKey(req, "auto", { kind: "arrive", time: 1000 }),
      requestKey(req, "device", now),
      requestKey({ ...req, avoidHills: true }, "auto", now),
      requestKey({ ...req, stepFree: true }, "auto", now),
      requestKey({ ...req, pace: "slow" }, "auto", now),
      requestKey({ ...req, via: { lat: 48.15, lng: -1.65, name: "C" } }, "auto", now),
    ];
    expect(new Set([base, ...others]).size).toBe(others.length + 1);
  });
});

describe("resolveFrom", () => {
  test("a given start wins over the position", () => {
    expect(resolveFrom(a, [2, 1])).toBe(a);
  });

  test("no start means where the user is, when that is known", () => {
    expect(resolveFrom(null, [-1.68, 48.11])).toMatchObject({ lat: 48.11, lng: -1.68 });
    expect(resolveFrom(null, null)).toBeNull();
  });
});

describe("startTrips", () => {
  /** What the device was asked, in order. */
  const asked: PlanRequest[] = [];
  const preferences = travel.peek();
  let stop = () => {};

  beforeEach(() => {
    asked.length = 0;
    engine.value = "device";
    const origin = { name: "This device", host: "device" };
    setDeviceLookup(() => ({
      origin,
      modes: ["walk"],
      plan: async (req) => {
        asked.push(req);
        const id = String(asked.length);
        const it: Itinerary = {
          id,
          start: 0,
          end: 60_000,
          duration: 60,
          transfers: 0,
          legs: [],
          origin,
        };
        return [it];
      },
    }));
  });
  afterEach(() => {
    stop();
    route.value = { name: "home" };
    userPosition.value = null;
    when.value = { kind: "now", time: 0 };
    travel.value = preferences;
    engine.value = "auto";
    setDeviceLookup(() => null);
  });

  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** The trip shown, by the request it answers. */
  const shown = () => {
    const s = trips.peek();
    return s.status === "done" ? s.outcome.itineraries[0]?.id : s.status;
  };

  test("from where the user is, moving keeps the trip and changing the request asks again", async () => {
    userPosition.value = [-1.68, 48.11];
    route.value = { name: "dir", from: null, to: b, mode: "walk", pick: null };
    stop = startTrips();
    await settled();
    expect(shown()).toBe("1");

    userPosition.value = [-1.681, 48.111];
    await settled();
    expect(asked).toHaveLength(1);

    when.value = { kind: "depart", time: 1_800_000_000_000 };
    await settled();
    expect(shown()).toBe("2");
    expect(asked[1]).toMatchObject({ time: 1_800_000_000_000, from: { lat: 48.111 } });

    setTravel({ pace: "slow" });
    await settled();
    expect(shown()).toBe("3");
    expect(asked[2]?.pace).toBe("slow");

    // Still the same request: moving again changes nothing.
    userPosition.value = [-1.682, 48.112];
    await settled();
    expect(asked).toHaveLength(3);
  });

  /** A device that answers when told to. */
  function slowDevice(): { answer: (() => void)[] } {
    const answer: (() => void)[] = [];
    const origin = { name: "This device", host: "device" };
    setDeviceLookup(() => ({
      origin,
      modes: ["walk"],
      plan: (req) => {
        asked.push(req);
        const id = String(asked.length);
        return new Promise((resolve) => {
          answer.push(() =>
            resolve([{ id, start: 0, end: 60_000, duration: 60, transfers: 0, legs: [], origin }]),
          );
        });
      },
    }));
    return { answer };
  }

  test("from where the user is, before the position is known, an older answer is not shown", async () => {
    const { answer } = slowDevice();
    route.value = { name: "dir", from: a, to: b, mode: "walk", pick: null };
    stop = startTrips();
    await settled();
    expect(asked).toHaveLength(1);
    route.value = { name: "dir", from: null, to: b, mode: "walk", pick: null };
    expect(shown()).toBe("need-position");
    answer[0]?.();
    await settled();
    expect(shown()).toBe("need-position");

    userPosition.value = [-1.68, 48.13];
    await settled();
    answer[1]?.();
    await settled();
    expect(shown()).toBe("2");
    expect(asked[1]?.from).toMatchObject({ lat: 48.13 });
  });

  test("moving before the first answer does not start over", async () => {
    const { answer } = slowDevice();
    userPosition.value = [-1.68, 48.14];
    route.value = { name: "dir", from: null, to: b, mode: "walk", pick: null };
    stop = startTrips();
    for (const lat of [48.1401, 48.1402, 48.1403]) {
      await settled();
      userPosition.value = [-1.68, lat];
    }
    await settled();
    expect(asked).toHaveLength(1);
    answer[0]?.();
    await settled();
    expect(shown()).toBe("1");
  });
});
