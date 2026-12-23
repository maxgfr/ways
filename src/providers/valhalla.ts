/**
 * Car, bike and foot routes from Valhalla, on the server FOSSGIS runs for the
 * OpenStreetMap community: turn-by-turn instructions in the user's language
 * and the terrain along the way. Fair use: one call at a time per user, and
 * the app names itself in a header, as the operators ask.
 */
import { endpoint, hostOf } from "../app/prefs";
import { decodePolyline } from "../geo/polyline";
import { locale, t } from "../i18n";
import { getJson } from "./http";
import type {
  Itinerary,
  Leg,
  LegKind,
  Origin,
  PlanRequest,
  Point,
  Router,
  Step,
  StepTurn,
  TravelMode,
  Vehicle,
} from "./types";

export const SERVICE = "Valhalla (FOSSGIS)";
const CLIENT_ID = "ways (https://github.com/maxgfr/ways)";

interface Maneuver {
  instruction?: string;
  length?: number;
  /** Valhalla's maneuver type number. */
  type?: number;
}

/** Valhalla's maneuver types, as the move they ask for. Ramps, exits and merges are drawn as the side they keep to. */
export const TURNS: Partial<Record<number, StepTurn>> = {
  1: "depart",
  2: "depart",
  3: "depart",
  4: "arrive",
  5: "arrive",
  6: "arrive",
  7: "continue",
  8: "continue",
  9: "slightRight",
  10: "right",
  11: "hardRight",
  12: "uturn",
  13: "uturn",
  14: "hardLeft",
  15: "left",
  16: "slightLeft",
  17: "continue",
  18: "slightRight",
  19: "slightLeft",
  20: "slightRight",
  21: "slightLeft",
  22: "continue",
  23: "slightRight",
  24: "slightLeft",
  25: "continue",
  26: "roundabout",
  27: "roundabout",
  37: "slightRight",
  38: "slightLeft",
};

interface Summary {
  time?: number;
  length?: number;
}

interface TripLeg {
  summary?: Summary;
  shape?: string;
  maneuvers?: Maneuver[];
  elevation?: number[];
}

interface Trip {
  summary?: Summary;
  legs?: TripLeg[];
}

interface Answer {
  trip?: Trip;
  alternates?: { trip?: Trip }[];
}

export function origin(): Origin {
  return { name: SERVICE, host: hostOf("valhalla") };
}

/** Metres climbed and descended along a height profile, ignoring wobbles under a metre. */
export function climb(heights: number[]): { ascent: number; descent: number } {
  let ascent = 0;
  let descent = 0;
  let ref = heights[0] ?? 0;
  for (const h of heights) {
    const d = h - ref;
    if (d >= 1) {
      ascent += d;
      ref = h;
    } else if (d <= -1) {
      descent -= d;
      ref = h;
    }
  }
  return { ascent: Math.round(ascent), descent: Math.round(descent) };
}

/** How each mode is costed by Valhalla and named in a leg. */
const STREET: Record<TravelMode, { costing: string; kind: LegKind; vehicle: Vehicle }> = {
  transit: { costing: "pedestrian", kind: "walk", vehicle: "foot" },
  car: { costing: "auto", kind: "car", vehicle: "car" },
  bike: { costing: "bicycle", kind: "bike", vehicle: "bike" },
  walk: { costing: "pedestrian", kind: "walk", vehicle: "foot" },
};

/** Legs of the answer that make one leg of the trip, between two of its points. */
function toLeg(
  legs: TripLeg[],
  seconds: number,
  metres: number,
  req: PlanRequest,
  from: Point,
  to: Point,
  start: number,
): Leg {
  const path = legs.flatMap((l) => (l.shape ? decodePolyline(l.shape, 6) : []));
  const steps: Step[] = legs.flatMap((l) =>
    (l.maneuvers ?? [])
      .filter((m) => typeof m.instruction === "string" && m.instruction.length > 0)
      .map((m) => {
        const turn = m.type !== undefined ? TURNS[m.type] : undefined;
        // The service says "you have arrived at your destination" at the stop on the way too.
        const atStop = turn === "arrive" && to === req.via;
        return {
          text: atStop ? t("guide.arriveAt", { place: to.name }) : (m.instruction as string),
          distance: Math.round((m.length ?? 0) * 1000),
          ...(turn ? { turn } : {}),
        };
      }),
  );
  const elevation = legs.flatMap((l) => l.elevation ?? []);
  const end = start + seconds * 1000;
  const leg: Leg = {
    kind: STREET[req.mode].kind,
    vehicle: STREET[req.mode].vehicle,
    from: { name: from.name, lat: from.lat, lng: from.lng, departure: start },
    to: { name: to.name, lat: to.lat, lng: to.lng, arrival: end },
    start,
    end,
    scheduledStart: start,
    scheduledEnd: end,
    duration: seconds,
    distance: Math.round(metres),
    realTime: false,
    cancelled: false,
    stops: [],
    path,
    steps,
    alerts: [],
  };
  if (elevation.length > 1) {
    const c = climb(elevation);
    leg.elevation = elevation;
    leg.ascent = c.ascent;
    leg.descent = c.descent;
  }
  return leg;
}

export function toItinerary(
  trip: Trip,
  req: PlanRequest,
  from: Origin,
  index: number,
  now: number,
): Itinerary | null {
  const duration = trip.summary?.time;
  const legs = trip.legs ?? [];
  if (typeof duration !== "number" || legs.length === 0) return null;
  const seconds = Math.round(duration);
  const start =
    req.arriveBy && req.time !== undefined ? req.time - seconds * 1000 : (req.time ?? now);
  const end = start + seconds * 1000;
  const metres = (trip.summary?.length ?? 0) * 1000;
  const [before, after] = legs;
  const stopAt = before?.summary?.time;
  let trips: Leg[];
  if (req.via && before && after && legs.length === 2 && typeof stopAt === "number") {
    const first = Math.round(stopAt);
    const there = toLeg(
      [before],
      first,
      (before.summary?.length ?? 0) * 1000,
      req,
      req.from,
      req.via,
      start,
    );
    const rest = metres - (before.summary?.length ?? 0) * 1000;
    trips = [there, toLeg([after], seconds - first, rest, req, req.via, req.to, there.end)];
  } else trips = [toLeg(legs, seconds, metres, req, req.from, req.to, start)];
  return {
    id: `${from.host}:${req.mode}:${index}`,
    start,
    end,
    duration: seconds,
    transfers: 0,
    legs: trips,
    origin: from,
  };
}

const WALKING_SPEED = { slow: 3.6, normal: 5.1, fast: 6.4 } as const;

/** The traveller's preferences, in Valhalla's terms. */
export function costingOptions(req: PlanRequest): Record<string, number> {
  if (req.mode === "bike") return { use_hills: req.avoidHills ? 0.1 : 0.5 };
  if (req.mode === "car")
    return {
      ...(req.avoidTolls ? { use_tolls: 0 } : {}),
      ...(req.avoidMotorways ? { use_highways: 0 } : {}),
    };
  return {
    walking_speed: WALKING_SPEED[req.pace ?? "normal"],
    ...(req.stepFree ? { step_penalty: 600, max_grade: 6 } : {}),
  };
}

export async function route(req: PlanRequest): Promise<Itinerary[]> {
  const costing = STREET[req.mode].costing;
  const body = {
    locations: [
      { lat: req.from.lat, lon: req.from.lng },
      ...(req.via ? [{ lat: req.via.lat, lon: req.via.lng }] : []),
      { lat: req.to.lat, lon: req.to.lng },
    ],
    costing,
    costing_options: { [costing]: costingOptions(req) },
    units: "kilometers",
    language: locale(),
    // Valhalla gives other ways between two points only.
    ...(req.via ? {} : { alternates: 2 }),
    // Climbs matter on foot and by bike, not at the wheel.
    ...(req.mode === "car" ? {} : { elevation_interval: 30 }),
  };
  const url = new URL(`${endpoint("valhalla")}/route`);
  url.searchParams.set("json", JSON.stringify(body));
  const json = await getJson<Answer>(url, {
    service: SERVICE,
    signal: req.signal,
    headers: { "X-Client-Id": CLIENT_ID },
    minGap: 1000,
  });
  const from = origin();
  const now = Date.now();
  const trips = [json.trip, ...(json.alternates ?? []).map((a) => a.trip)];
  return trips
    .map((trip, i) => (trip ? toItinerary(trip, req, from, i, now) : null))
    .filter((it): it is Itinerary => it !== null);
}

export const valhallaRouter: Router = {
  get origin() {
    return origin();
  },
  modes: ["car", "bike", "walk"],
  plan: route,
};
