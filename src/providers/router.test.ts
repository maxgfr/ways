import { describe, expect, test } from "bun:test";
import { motisRouter } from "./motis";
import { chain, onlineRouters, planTrip, setDeviceLookup, takesStop } from "./router";
import type { Itinerary, PlanRequest, Router } from "./types";

const req = (mode: PlanRequest["mode"]): PlanRequest => ({
  from: { lat: 0, lng: 0, name: "A" },
  to: { lat: 1, lng: 1, name: "B" },
  mode,
});
const device: Router = {
  origin: { name: "On device", host: "device" },
  modes: ["transit", "bike", "walk"],
  plan: async () => [],
};
const names = (routers: Router[]) => routers.map((r) => r.origin.name);

describe("onlineRouters", () => {
  test("transit goes to Transitous; bike and walk to Valhalla, then Transitous", () => {
    expect(names(onlineRouters("transit"))).toEqual(["Transitous"]);
    expect(names(onlineRouters("bike"))).toEqual(["Valhalla (FOSSGIS)", "Transitous"]);
    expect(names(onlineRouters("walk"))).toEqual(["Valhalla (FOSSGIS)", "Transitous"]);
    expect(names(onlineRouters("car"))).toEqual(["Valhalla (FOSSGIS)", "Transitous"]);
  });
});

describe("a stop on the way", () => {
  const via = { lat: 0.5, lng: 0.5, name: "Stop" };

  test("goes to Valhalla alone: the others would leave the stop out", () => {
    expect(names(chain("auto", { ...req("bike"), via }, device))).toEqual(["Valhalla (FOSSGIS)"]);
    expect(names(chain("online", { ...req("car"), via }, null))).toEqual(["Valhalla (FOSSGIS)"]);
  });

  test("is not offered by public transport, nor on the device", () => {
    expect(takesStop("transit", "auto")).toBe(false);
    expect(takesStop("walk", "device")).toBe(false);
    expect(takesStop("walk", "auto")).toBe(true);
  });
});

describe("planTrip", () => {
  test("in local mode, a car trip says the device cannot drive", async () => {
    setDeviceLookup(() => device);
    const out = await planTrip(req("car"), "device");
    setDeviceLookup(() => null);
    expect(out).toEqual({
      itineraries: [],
      asked: [],
      failed: [],
      noRegion: false,
      noDeviceMode: true,
    });
  });

  test("in local mode, a bike trip without a region says so", async () => {
    const out = await planTrip(req("bike"), "device");
    expect(out.noRegion).toBe(true);
    expect(out.noDeviceMode).toBe(false);
  });

  test("a trip computed here says which services it was sent to first", async () => {
    const trip = { id: "1", origin: device.origin } as Itinerary;
    setDeviceLookup(() => ({ ...device, plan: async () => [trip] }));
    const online = motisRouter.plan;
    try {
      motisRouter.plan = async () => [];
      const unanswered = await planTrip(req("transit"), "auto");
      expect(unanswered).toMatchObject({ itineraries: [trip], asked: ["Transitous"], failed: [] });
      motisRouter.plan = async () => {
        throw new Error("503");
      };
      const down = await planTrip(req("transit"), "auto");
      expect(down).toMatchObject({ asked: ["Transitous"], failed: ["Transitous"] });
      const local = await planTrip(req("transit"), "device");
      expect(local).toMatchObject({ itineraries: [trip], asked: [] });
    } finally {
      motisRouter.plan = online;
      setDeviceLookup(() => null);
    }
  });
});

describe("chain", () => {
  test("online never touches the device", () => {
    expect(names(chain("online", req("transit"), device))).toEqual(["Transitous"]);
  });

  test("device only asks the device, and nobody when no region covers the trip", () => {
    expect(names(chain("device", req("bike"), device))).toEqual(["On device"]);
    expect(chain("device", req("bike"), null)).toEqual([]);
  });

  test("auto asks the services first and keeps the device as the fallback", () => {
    expect(names(chain("auto", req("transit"), device))).toEqual(["Transitous", "On device"]);
    expect(names(chain("auto", req("transit"), null))).toEqual(["Transitous"]);
  });
});
