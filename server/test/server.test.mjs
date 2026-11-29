import test from "node:test";
import assert from "node:assert/strict";
import { distanceKm, newNearbyEvents, buildNotifications } from "../src/alerts.mjs";
import { parseEonet, parseUsgs } from "../src/events.mjs";
import { openDb } from "../src/db.mjs";
import { createPoller } from "../src/poller.mjs";
import { createApp } from "../src/app.mjs";
import { toFcm } from "../src/push.mjs";

const TOKEN = "t".repeat(40);
const KM_PER_DEG = (6371 * Math.PI) / 180;
const ev = (id, km, extra = {}) => ({
  id, aliases: [id], title: id, category: "earthquake", details: "x",
  lat: km / KM_PER_DEG, lng: 0, time: Date.now(), ...extra,
});
const fakePush = (result = () => "ok") => {
  const sent = [];
  return {
    sent,
    verify: async (t) => !t.startsWith("bad"),
    send: async (list) => { sent.push(...list); return list.map(result); },
  };
};
function setup(events, push = fakePush()) {
  const db = openDb(":memory:");
  const poller = createPoller({ db, push, sources: [{ name: "a", everyMs: 0, fetch: async () => events }] });
  return { db, push, poller };
}

test("250 km boundary, and distance across the antimeridian", () => {
  const d = { token: TOKEN, lat: 0, lng: 0 };
  const ids = newNearbyEvents(d, [ev("in", 249.9), ev("out", 250.1)], new Set()).map((e) => e.id);
  assert.deepEqual(ids, ["in"]);
  assert.ok(distanceKm(0, 179.5, 0, -179.5) < 112);
});

test("each event alerts once; a newly appearing one alerts later", async () => {
  const events = [ev("a", 10), ev("far", 900)];
  const { db, push, poller } = setup(events);
  db.upsert(TOKEN, "android", 0, 0);
  await poller.tick();
  await poller.tick();
  assert.equal(push.sent.length, 1);
  events.push(ev("b", 20));
  await poller.tick();
  assert.deepEqual(push.sent.map((n) => n.tag), ["a", "b"]);
});

test("moving into range triggers an alert", async () => {
  const { db, push, poller } = setup([ev("far", 900)]);
  db.upsert(TOKEN, "ios", 0, 0);
  await poller.tick();
  assert.equal(push.sent.length, 0);
  db.upsert(TOKEN, "ios", 8, 0);
  await poller.tick();
  assert.equal(push.sent.length, 1);
});

test("a USGS id change does not re-alert", async () => {
  const events = [ev("usgs_1", 10, { aliases: ["usgs_1", "usgs_2"] })];
  const { db, push, poller } = setup(events);
  db.upsert(TOKEN, "ios", 0, 0);
  await poller.tick();
  events[0] = ev("usgs_2", 10);
  await poller.tick();
  assert.equal(push.sent.length, 1);
});

test("many events become one summary and all are marked", async () => {
  const { db, push, poller } = setup([1, 2, 3, 4, 5].map((i) => ev("e" + i, i)));
  db.upsert(TOKEN, "ios", 0, 0);
  await poller.tick();
  await poller.tick();
  assert.equal(push.sent.length, 1);
  assert.match(push.sent[0].title, /5 disasters within 250 km/);
});

test("failed sends retry, dead tokens are removed", async () => {
  let result = "retry";
  const { db, push, poller } = setup([ev("a", 1)], fakePush(() => result));
  db.upsert(TOKEN, "ios", 0, 0);
  await poller.tick();
  await poller.tick();
  assert.equal(push.sent.length, 2);
  result = "dead";
  await poller.tick();
  assert.equal(db.devices().length, 0);
});

test("one failing feed does not block the other", async () => {
  const db = openDb(":memory:");
  const push = fakePush();
  const poller = createPoller({
    db,
    push,
    sources: [
      { name: "bad", everyMs: 0, fetch: async () => { throw new Error("expected in test"); } },
      { name: "good", everyMs: 0, fetch: async () => [ev("a", 1)] },
    ],
  });
  db.upsert(TOKEN, "ios", 0, 0);
  await poller.tick();
  assert.equal(push.sent.length, 1);
});

test("concurrent registration and poll send once", async () => {
  const { db, push, poller } = setup([ev("a", 1)]);
  await poller.tick();
  db.upsert(TOKEN, "ios", 0, 0);
  await Promise.all([poller.alertOne(TOKEN), poller.tick(), poller.alertOne(TOKEN)]);
  assert.equal(push.sent.length, 1);
});

test("parsers skip malformed geometry", () => {
  const eonet = parseEonet({
    events: [
      { id: 1, title: "x", geometry: [] },
      { id: 2, title: "x", geometry: [{ type: "Polygon", date: "2026-01-01", coordinates: [[[5, 6], [7, 8]]] }] },
    ],
  });
  assert.deepEqual(eonet.map((e) => [e.lat, e.lng]), [[6, 5]]);
  const usgs = parseUsgs({
    features: [
      { id: "a", properties: { mag: 5, ids: ",a,b,", title: "A", time: 1 }, geometry: { coordinates: [1, 2, 3] } },
      { id: "c", properties: { mag: 1 }, geometry: { coordinates: [1, 2, 3] } },
    ],
  });
  assert.deepEqual(usgs.map((x) => x.aliases), [["usgs_a", "usgs_b"]]);
});

test("FCM data values are strings and the channel matches the app", () => {
  const [n] = buildNotifications({ token: TOKEN, lat: 0, lng: 0 }, [{ ...ev("a", 1), km: 1 }]);
  const m = toFcm(n);
  assert.ok(Object.values(m.data).every((v) => typeof v === "string"));
  assert.equal(m.android.notification.channelId, "disaster-alerts");
});

test("HTTP API", async (t) => {
  const { db, push, poller } = setup([ev("a", 1)]);
  const server = createApp({ db, push, poller, limitPerMinute: 12, testDelayMs: 1 });
  await new Promise((r) => server.listen(0, r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const call = (method, path, body) => fetch(`http://localhost:${server.address().port}${path}`, {
    method, headers: { origin: "capacitor://localhost" }, body: body && JSON.stringify(body),
  });
  const good = { token: TOKEN, platform: "ios", lat: 0.001234, lng: 0 };
  await poller.tick();

  const ok = await call("POST", "/api/devices", good);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("access-control-allow-origin"), "capacitor://localhost");
  assert.equal(db.devices()[0].lat, 0, "coordinates are rounded before storage");
  for (const bad of [{ token: "bad" + TOKEN }, { lat: 91 }, { lng: null }, { platform: "x" }]) {
    assert.equal((await call("POST", "/api/devices", { ...good, ...bad })).status, 400);
  }
  assert.equal((await call("POST", "/api/test", { token: TOKEN })).status, 200);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(push.sent.map((n) => n.tag.slice(0, 3)), ["a", "sim"]);
  assert.equal((await call("DELETE", "/api/devices", { token: TOKEN })).status, 200);
  assert.equal(db.devices().length, 0);
  assert.equal((await call("POST", "/api/test", { token: TOKEN })).status, 404);
  assert.equal((await call("OPTIONS", "/api/devices")).status, 204);
  let last;
  for (let i = 0; i < 10; i++) last = await call("DELETE", "/api/devices", { token: TOKEN });
  assert.equal(last.status, 429);
  assert.equal((await call("GET", "/healthz")).status, 200);
});
