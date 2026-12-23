/**
 * Picks who computes a trip. Online: Transitous for public transport, Valhalla
 * for car, bike and foot with Transitous as its stand-in. On device: the routing
 * that runs in this browser on a downloaded region. "Auto" asks the open
 * services first and falls back to the device when they do not answer.
 *
 * The outcome says which service failed, so the screen can name it.
 */
import type { Engine } from "../app/prefs";
import { motisRouter } from "./motis";
import type { Itinerary, PlanRequest, Router, TravelMode } from "./types";
import { isAbort } from "./types";
import { valhallaRouter } from "./valhalla";

export interface PlanOutcome {
  itineraries: Itinerary[];
  /** The online services the trip was sent to, whatever they answered, in the order tried. */
  asked: string[];
  /** The services that were asked and did not answer, in the order they were tried. */
  failed: string[];
  /** True when the device was asked to route and no downloaded region covers the trip. */
  noRegion: boolean;
  /** True when the device was asked for a mode it cannot route (by car). */
  noDeviceMode: boolean;
}

/** A router that works in this browser, when a region is installed that covers the request. */
export type DeviceLookup = (req: PlanRequest) => Router | null;

/** What the routing in this browser can answer: its street graph has no car rules. */
export const DEVICE_MODES: readonly TravelMode[] = ["transit", "bike", "walk"];

let deviceLookup: DeviceLookup = () => null;

/** Lets the region packs offer their router without this module loading them up front. */
export function setDeviceLookup(lookup: DeviceLookup): void {
  deviceLookup = lookup;
}

export function onlineRouters(mode: PlanRequest["mode"]): Router[] {
  return mode === "transit" ? [motisRouter] : [valhallaRouter, motisRouter];
}

/** Whether a trip can make a stop on the way: only Valhalla computes one. */
export function takesStop(mode: TravelMode, engine: Engine): boolean {
  return mode !== "transit" && engine !== "device";
}

/** The routers to try, in order, for an engine choice. */
export function chain(engine: Engine, req: PlanRequest, device: Router | null): Router[] {
  // Another service would answer with a trip that leaves the stop out.
  if (req.via) return takesStop(req.mode, engine) ? [valhallaRouter] : [];
  const online = onlineRouters(req.mode);
  if (engine === "online") return online;
  if (engine === "device") return device ? [device] : [];
  return device ? [...online, device] : online;
}

export async function planTrip(req: PlanRequest, engine: Engine): Promise<PlanOutcome> {
  const device = DEVICE_MODES.includes(req.mode) ? deviceLookup(req) : null;
  const routers = chain(engine, req, device);
  const asked: string[] = [];
  const failed: string[] = [];
  for (const router of routers) {
    if (router !== device) asked.push(router.origin.name);
    try {
      const itineraries = await router.plan(req);
      // An empty answer from the first choice still lets the next one try.
      if (itineraries.length > 0)
        return { itineraries, asked, failed, noRegion: false, noDeviceMode: false };
    } catch (err) {
      if (isAbort(err)) throw err;
      failed.push(router.origin.name);
    }
  }
  const noDeviceMode = engine === "device" && !DEVICE_MODES.includes(req.mode);
  return {
    itineraries: [],
    asked,
    failed,
    noRegion: engine === "device" && !device && !noDeviceMode,
    noDeviceMode,
  };
}
