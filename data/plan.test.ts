import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Router, type Stop, StopsIndex, Timetable } from "minotor";
import { lang } from "../src/i18n";
import { decodeGraph, indexGraph } from "../src/local/graph";
import { parseRegion, regionFor } from "../src/local/packs";
import { pareto, plan, type RegionData, stopsNear } from "../src/local/plan";
import { fromServiceTime, toServiceTime } from "../src/local/time";
import type { PlanRequest } from "../src/providers/types";
import type { Published } from "./build";
import { buildFixture, PLACES, STREETS, TESTVILLE } from "./fixture";
import { buildGraph, type OsmElement } from "./osm";

/** A Tuesday at 08:00 in Testville. */
const NOW = fromServiceTime("2026-11-17", 8 * 60, "Europe/Paris");
let dir = "";
let info: Published;
let data: RegionData;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "ways-plan-test-"));
  info = await buildFixture(dir, NOW);
  const read = async (file: string) => gunzipSync(await readFile(join(dir, "testville", file)));
  const graph = decodeGraph(new Uint8Array(await read("streets.bin.gz")));
  const stops = StopsIndex.fromData(new Uint8Array(await read("stops.bin.gz")));
  const routers = new Map<string, Router>();
  for (const day of info.days) {
    const bytes = new Uint8Array(await read(`timetable-${day}.bin.gz`));
    routers.set(day, new Router(Timetable.fromData(bytes), stops));
  }
  data = {
    timezone: info.timezone,
    graph,
    index: indexGraph(graph),
    stops,
    lines: JSON.parse(await readFile(join(dir, "testville", "lines.json"), "utf8")),
    router: (date) => routers.get(date) ?? null,
  };
});

afterAll(async () => {
  lang.value = "en";
  await rm(dir, { recursive: true, force: true });
});

const req = (over: Partial<PlanRequest> = {}): PlanRequest => ({
  from: PLACES.gare,
  to: PLACES.plage,
  mode: "transit",
  ...over,
});
/** Testville with a house beside Gare, reached from there by the given way only. */
const HOUSE = { lat: 48.0, lng: -1.0214, name: "House" };
const withHouse = (highway: "steps" | "footway", around: OsmElement[] = []): RegionData => {
  const graph = buildGraph([
    ...STREETS,
    { type: "node", id: 20, lat: HOUSE.lat, lon: HOUSE.lng },
    ...around,
    {
      type: "way",
      id: 21,
      nodes: [1, ...around.map((el) => (el as { id: number }).id), 20],
      tags: { highway },
    },
  ]);
  return { ...data, graph, index: indexGraph(graph) };
};
/** The way round is 2.2 km, where the straight line is 105 m. */
const farRound = () => withHouse("footway", [{ type: "node", id: 22, lat: 48.01, lon: -1.0214 }]);
const clock = (ms: number) => toServiceTime(ms, "Europe/Paris").minutes;

describe("the region files", () => {
  test("describe themselves the way the app expects", () => {
    expect(parseRegion(info)).toMatchObject({ id: "testville", timezone: "Europe/Paris" });
    expect(info.days).toHaveLength(3);
    expect(info.days[0]).toBe("2026-11-17");
    expect(info.files).toContain("streets.bin.gz");
    expect(info.files).toContain("timetable-2026-11-17.bin.gz");
    expect(info.sources.map((s) => s.name)).toContain("OpenStreetMap contributors");
  });

  test("cover a trip inside their box, and no other", () => {
    expect(regionFor(req(), [info])?.id).toBe("testville");
    expect(regionFor(req({ to: { lat: 48.5, lng: -1, name: "far" } }), [info])).toBeNull();
    expect(TESTVILLE.bbox).toEqual(info.bbox);
  });
});

describe("a feed that no longer runs", () => {
  test("is not built: its timetables would be empty", async () => {
    const out = await mkdtemp(join(tmpdir(), "ways-expired-"));
    try {
      const lastYear = NOW - 400 * 24 * 3600 * 1000;
      await expect(buildFixture(out, NOW, lastYear)).rejects.toThrow(
        "no service in the coming days",
      );
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });
});

describe("planTransit", () => {
  test("bus, then tram, with the change at Mairie", () => {
    const [first] = plan(data, req(), NOW);
    const rides = first?.legs.filter((l) => l.kind === "transit") ?? [];
    expect(rides.map((l) => [l.line?.name, l.vehicle, l.from.name, l.to.name])).toEqual([
      ["1", "bus", "Gare", "Mairie"],
      ["T", "tram", "Mairie", "Plage"],
    ]);
    expect(first?.transfers).toBe(1);
    // 08:00 bus, at Mairie 08:06; 08:09 tram, at Plage 08:17.
    expect(clock(rides[0]?.start ?? 0)).toBe(8 * 60);
    expect(clock(rides[1]?.start ?? 0)).toBe(8 * 60 + 9);
    expect(clock(first?.end ?? 0)).toBe(8 * 60 + 17);
    expect(first?.origin.host).toBe("device");
  });

  test("lines carry the operator's colours, and nothing is called live", () => {
    const [first] = plan(data, req(), NOW);
    const bus = first?.legs.find((l) => l.line?.name === "1");
    expect(bus?.line).toEqual({ name: "1", color: "#004f9e", textColor: "#ffffff" });
    expect(first?.legs.every((l) => !l.realTime)).toBe(true);
  });

  test("offers the next departures too, earliest arrival first", () => {
    const list = plan(data, req(), NOW);
    expect(list.length).toBeGreaterThan(2);
    const ends = list.map((it) => it.end);
    expect(ends).toEqual([...ends].sort((a, b) => a - b));
    expect(clock(list[1]?.end ?? 0)).toBe(8 * 60 + 27);
  });

  test("a start away from the stop begins with the walk to it", () => {
    const from = { lat: 48.0, lng: -1.0214, name: "Home" };
    const [first] = plan(data, req({ from }), NOW);
    expect(first?.legs[0]?.kind).toBe("walk");
    expect(first?.legs[0]?.from.name).toBe("Home");
    expect(first?.legs[0]?.to.name).toBe("Gare");
    // About 105 m: two minutes, so the 08:00 bus is missed and the 08:10 taken.
    expect(clock(first?.legs[1]?.start ?? 0)).toBe(8 * 60 + 10);
    expect(first?.legs[0]?.end).toBeLessThanOrEqual(first?.legs[1]?.start ?? 0);
  });

  test("arrive by: the last trip that gets there in time", () => {
    const by = fromServiceTime("2026-11-17", 9 * 60, "Europe/Paris");
    const [first] = plan(data, req({ time: by, arriveBy: true }), NOW);
    expect(clock(first?.end ?? 0)).toBe(8 * 60 + 57);
    expect(first?.end).toBeLessThanOrEqual(by);
  });

  test("a ride is only offered when the walk to it, as the streets go, ends before it leaves", () => {
    const list = plan(farRound(), req({ from: HOUSE }), NOW);
    // 27 minutes on foot: the 08:30 bus, not the 08:10 one.
    expect(clock(list[0]?.legs[1]?.start ?? 0)).toBe(8 * 60 + 30);
    for (const it of list) {
      expect(it.start).toBeGreaterThanOrEqual(NOW);
      it.legs.slice(1).forEach((leg, i) => {
        expect(leg.start).toBeGreaterThanOrEqual(it.legs[i]?.end ?? Infinity);
      });
    }
  });

  test("arrive by: the walk from the last stop, as the streets go, is counted too", () => {
    const by = fromServiceTime("2026-11-17", 9 * 60, "Europe/Paris");
    const back = req({ from: PLACES.plage, to: HOUSE, time: by, arriveBy: true });
    const list = plan(farRound(), back, NOW);
    expect(list.length).toBeGreaterThan(0);
    for (const it of list) expect(it.end).toBeLessThanOrEqual(by);
  });

  test("a ride that left within the minute asked for is gone", () => {
    const [first] = plan(data, req(), NOW + 40_000);
    expect(clock(first?.legs[0]?.start ?? 0)).toBe(8 * 60 + 10);
  });

  test("a change on foot longer than the time between two rides is not offered", () => {
    const stop = (name: string) => data.stops.findStopsByName(name, 1)[0];
    const ride = (from: string, to: string, departureTime: number, arrivalTime: number) => ({
      from: stop(from),
      to: stop(to),
      route: { type: 4, name: "1" },
      departureTime,
      arrivalTime,
    });
    // From Marché to Mairie on foot: 750 m, nine minutes.
    const planned = (tramAt: number) => {
      const legs = [
        ride("Gare", "Marché", 481, 484),
        { from: stop("Marché"), to: stop("Mairie"), type: 0 },
        ride("Mairie", "Plage", tramAt, tramAt + 8),
      ];
      const route = { legs, departureTime: () => 481, arrivalTime: () => tramAt + 8 };
      const router = { rangeRoute: () => ({ routes: () => [route] }) } as unknown as Router;
      return plan({ ...data, router: () => router }, req(), NOW);
    };
    expect(planned(489)).toEqual([]);
    expect(planned(499)[0]?.legs.map((l) => l.kind)).toEqual(["transit", "walk", "transit"]);
  });

  test("a stop reached by stairs only is not offered to someone who asked for none", () => {
    const stairs = withHouse("steps");
    expect(plan(stairs, req({ from: HOUSE }), NOW).length).toBeGreaterThan(0);
    expect(plan(stairs, req({ from: HOUSE, stepFree: true }), NOW)).toEqual([]);
    expect(plan(stairs, req({ to: HOUSE, from: PLACES.plage, stepFree: true }), NOW)).toEqual([]);
    const ramp = plan(withHouse("footway"), req({ from: HOUSE, stepFree: true }), NOW);
    expect(ramp.length).toBeGreaterThan(0);
  });

  test("a change by stairs only is not offered to someone who asked for none, however short", () => {
    const stop = (name: string) => data.stops.findStopsByName(name, 1)[0] as Stop;
    // The tram leaves from below Mairie, 14 m away on the map.
    const below = { ...stop("Mairie"), id: 9999, sourceStopId: "below", lat: 48.00013 } as Stop;
    const planned = (highway: "steps" | "footway", stepFree: boolean) => {
      const graph = buildGraph([
        ...STREETS,
        { type: "node", id: 30, lat: 48.00013, lon: PLACES.mairie.lng },
        { type: "way", id: 31, nodes: [3, 30], tags: { highway } },
      ]);
      const ride = (from: Stop, to: Stop, departureTime: number, arrivalTime: number) => ({
        from,
        to,
        route: { type: 4, name: "1" },
        departureTime,
        arrivalTime,
      });
      const legs = [
        ride(stop("Gare"), stop("Mairie"), 481, 487),
        { from: stop("Mairie"), to: below, type: 0 },
        ride(below, stop("Plage"), 489, 497),
      ];
      const route = { legs, departureTime: () => 481, arrivalTime: () => 497 };
      const router = { rangeRoute: () => ({ routes: () => [route] }) } as unknown as Router;
      const town = { ...data, graph, index: indexGraph(graph), router: () => router };
      return plan(town, req({ stepFree }), NOW).length;
    };
    expect(planned("steps", false)).toBe(1);
    expect(planned("steps", true)).toBe(0);
    expect(planned("footway", true)).toBe(1);
  });

  test("the night the clocks go forward, yesterday's last rides are still offered", () => {
    // 27:30 on the Saturday is 04:30 on the Sunday's clocks, which have skipped an hour.
    const asked = Date.parse("2026-03-29T02:20:00Z");
    const stop = (name: string) => data.stops.findStopsByName(name, 1)[0] as Stop;
    const ride = {
      from: stop("Gare"),
      to: stop("Plage"),
      route: { type: 3, name: "N1" },
      departureTime: 27 * 60 + 30,
      arrivalTime: 27 * 60 + 45,
    };
    const route = {
      legs: [ride],
      departureTime: () => ride.departureTime,
      arrivalTime: () => ride.arrivalTime,
    };
    const router = { rangeRoute: () => ({ routes: () => [route] }) } as unknown as Router;
    const night = { ...data, router: (date: string) => (date === "2026-03-28" ? router : null) };
    const [trip] = plan(night, req({ time: asked }), asked);
    expect(trip?.start).toBe(Date.parse("2026-03-29T02:30:00Z"));
  });

  test("a day the region does not cover, or a place with no stop near, is no trip", () => {
    const later = fromServiceTime("2027-03-01", 8 * 60, "Europe/Paris");
    expect(plan(data, req({ time: later }), NOW)).toEqual([]);
    expect(plan(data, req({ to: { lat: 48.028, lng: -0.992, name: "Dunes" } }), NOW)).toEqual([]);
  });
});

describe("planStreet", () => {
  test("by bike, along the cycle track", () => {
    const [ride] = plan(data, req({ mode: "bike" }), NOW);
    const leg = ride?.legs[0];
    expect(ride?.legs).toHaveLength(1);
    expect(leg?.kind).toBe("bike");
    expect(leg?.steps[0]?.text).toBe("Start onto Voie verte");
    // About 2.7 km at 16 km/h.
    expect(leg?.distance).toBeGreaterThan(2600);
    expect(leg?.distance).toBeLessThan(2800);
    expect(Math.round((ride?.duration ?? 0) / 60)).toBe(10);
    expect(ride?.start).toBe(NOW);
  });

  test("on foot, slower, and the pace is the user's", () => {
    const [walk] = plan(data, req({ mode: "walk" }), NOW);
    const [slow] = plan(data, req({ mode: "walk", pace: "slow" }), NOW);
    expect(walk?.legs[0]?.kind).toBe("walk");
    expect((slow?.duration ?? 0) > (walk?.duration ?? 0)).toBe(true);
  });

  test("instructions follow the language", () => {
    lang.value = "fr";
    const [ride] = plan(data, req({ mode: "bike" }), NOW);
    expect(ride?.legs[0]?.steps[0]?.text).toBe("Pars sur Voie verte");
    lang.value = "en";
  });

  test("arrive by counts back from the time", () => {
    const by = NOW + 3600_000;
    const [ride] = plan(data, req({ mode: "bike", time: by, arriveBy: true }), NOW);
    expect(ride?.end).toBe(by);
  });

  test("a step-free walk where stairs are the only way is no trip, not a straight line", () => {
    const stairs = withHouse("steps");
    const walk = req({ mode: "walk", from: HOUSE, to: PLACES.marche });
    expect(plan(stairs, walk, NOW)[0]?.legs[0]?.steps.length).toBeGreaterThan(0);
    expect(plan(stairs, { ...walk, stepFree: true }, NOW)).toEqual([]);
    const ramp = plan(withHouse("footway"), { ...walk, stepFree: true }, NOW);
    expect(ramp[0]?.legs[0]?.steps.length).toBeGreaterThan(0);
  });

  test("far from any street, the straight line stands in", () => {
    const to = { lat: 48.5, lng: -1.5, name: "Elsewhere" };
    const [walk] = plan(data, req({ mode: "walk", to }), NOW);
    expect(walk?.legs[0]?.path).toHaveLength(2);
    expect(walk?.legs[0]?.steps).toEqual([]);
  });
});

describe("helpers", () => {
  test("stopsNear lists the stops in reach with the minutes to walk there", () => {
    const near = stopsNear(data.stops, { lat: 48.0, lng: -1.0214, name: "x" }, 1.42, 4);
    expect(near[0]?.stop.name).toBe("Gare");
    expect(near[0]?.minutes).toBe(2);
    expect(near.map((n) => n.stop.name)).not.toContain("Plage");
  });

  test("pareto drops a trip that leaves earlier and arrives later than another", () => {
    const a = { leave: 10, arrive: 30 };
    const b = { leave: 12, arrive: 28 };
    const c = { leave: 20, arrive: 40 };
    expect(pareto([a, b, c])).toEqual([b, c]);
    expect(pareto([a, { ...a }])).toHaveLength(1);
  });
});
