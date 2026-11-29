import { createApp } from "./app.mjs";
import { openDb } from "./db.mjs";
import { createPoller } from "./poller.mjs";
import { createPush } from "./push.mjs";
import { fetchEonet, fetchUsgs } from "./events.mjs";

const minMagnitude = Number(process.env.MIN_MAGNITUDE || 2.5);
const port = Number(process.env.PORT || 8080);

const db = openDb(process.env.DB_PATH || "./data/disasterwatch.db");
const push = createPush();
const poller = createPoller({
  db,
  push,
  sources: [
    { name: "usgs", everyMs: 60_000, fetch: () => fetchUsgs(minMagnitude) },
    { name: "eonet", everyMs: 10 * 60_000, fetch: fetchEonet },
  ],
});

async function loop() {
  try {
    const sent = await poller.tick();
    if (sent) console.log(`sent ${sent} alert(s)`);
  } catch (e) {
    console.error("poll failed:", e);
  }
  setTimeout(loop, 60_000);
}

createApp({ db, push, poller, trustProxy: process.env.TRUST_PROXY === "1" })
  .listen(port, () => console.log(`DisasterWatch alert server on :${port}`));
loop();
