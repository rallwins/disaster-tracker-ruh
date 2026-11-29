import http from "node:http";
import { buildNotifications, distanceKm } from "./alerts.mjs";

const ORIGINS = new Set(["https://localhost", "capacitor://localhost"]); // Android / iOS app
const TOKEN_RE = /^[\w:.-]{20,512}$/;
const inRange = (n, max) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= max;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJson(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) throw new HttpError(413, "Body too large");
  }
  let parsed = null;
  try { parsed = JSON.parse(body); } catch { /* rejected below */ }
  if (!parsed || typeof parsed !== "object") throw new HttpError(400, "Invalid JSON");
  if (typeof parsed.token !== "string" || !TOKEN_RE.test(parsed.token)) throw new HttpError(400, "Invalid token");
  return parsed;
}

export function createApp({ db, push, poller, trustProxy = false, limitPerMinute = 30, testDelayMs = 5000 }) {
  let hits = new Map();
  const timer = setInterval(() => { hits = new Map(); }, 60_000);
  timer.unref();

  function rateLimit(req) {
    const forwarded = trustProxy && req.headers["x-forwarded-for"]?.split(",").at(-1).trim();
    const ip = forwarded || req.socket.remoteAddress;
    const n = (hits.get(ip) ?? 0) + 1;
    hits.set(ip, n);
    if (n > limitPerMinute) throw new HttpError(429, "Too many requests");
  }

  const routes = {
    async "POST /api/devices"(req) {
      const { token, platform, lat, lng } = await readJson(req);
      if (!["android", "ios"].includes(platform)) throw new HttpError(400, "Invalid platform");
      if (!inRange(lat, 90) || !inRange(lng, 180)) throw new HttpError(400, "Invalid coordinates");
      if (!db.get(token)) {
        let valid;
        try {
          valid = await push.verify(token);
        } catch (e) {
          console.error("token verification failed:", e.message);
          throw new HttpError(503, "Push service unavailable");
        }
        if (!valid) throw new HttpError(400, "Invalid token");
      }
      db.upsert(token, platform, lat, lng);
      poller.alertOne(token).catch((e) => console.error("initial alert failed:", e));
      return { ok: true };
    },

    async "DELETE /api/devices"(req) {
      db.remove((await readJson(req)).token);
      return { ok: true };
    },

    async "POST /api/test"(req) {
      const d = db.get((await readJson(req)).token);
      if (!d) throw new HttpError(404, "Device not registered");
      const lat = Math.min(89, d.lat + 0.35);
      const lng = d.lng + 0.25;
      const event = {
        id: "sim_" + Date.now(), aliases: [], category: "floods", lat, lng, time: Date.now(),
        title: "SIMULATED: Severe Flash Flood Warning", details: "Test alert only",
        km: distanceKm(d.lat, d.lng, lat, lng),
      };
      // Delayed so there is time to lock the phone and see a real background alert.
      setTimeout(() => push.send(buildNotifications(d, [event])).catch(console.error), testDelayMs);
      return { ok: true, delaySeconds: testDelayMs / 1000 };
    },

    async "GET /healthz"() {
      const feeds = poller.status();
      const ok = feeds.every((f) => f.lastOk && Date.now() - f.lastOk < 30 * 60_000);
      return { ok, feeds };
    },
  };

  const server = http.createServer(async (req, res) => {
    const { origin } = req.headers;
    if (ORIGINS.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Vary", "Origin");
    }
    const reply = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(body ? JSON.stringify(body) : undefined);
    };
    try {
      if (req.method === "OPTIONS") return reply(204);
      const path = req.url.split("?")[0];
      if (path.startsWith("/api/")) rateLimit(req);
      const handler = routes[`${req.method} ${path}`];
      if (!handler) throw new HttpError(404, "Not found");
      reply(200, await handler(req));
    } catch (e) {
      if (!e.status) console.error(e);
      reply(e.status ?? 500, { error: e.status ? e.message : "Server error" });
    }
  });
  server.on("close", () => clearInterval(timer));
  return server;
}
