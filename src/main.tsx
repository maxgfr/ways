import { render } from "preact";
import { App } from "./app/App";
import { startAutoRegions } from "./app/autoRegions";
import { startTrips } from "./app/trips";
import { deviceLookup } from "./local/client";
import { setDeviceLookup } from "./providers/router";

// Trips can be computed on this device where a downloaded region covers them. In place before the
// first trip is asked for: the page may open on one.
setDeviceLookup(deviceLookup);
startTrips();

const root = document.getElementById("app");
if (root) render(<App />, root);
startAutoRegions();

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
