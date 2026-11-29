import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";

const DEAD = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);
// A malformed token is reported as invalid-argument. That is only trusted for the
// verification message below, whose other fields are known to be valid.
const BAD_TOKEN = new Set([...DEAD, "messaging/invalid-argument", "messaging/mismatched-credential"]);

export function toFcm(n) {
  return {
    token: n.token,
    notification: { title: n.title, body: n.body },
    data: n.data,
    android: {
      priority: "high",
      ttl: 6 * 3600_000,
      notification: { channelId: "disaster-alerts", tag: n.tag, icon: "ic_stat_alert", color: "#ef4444", sound: "default" },
    },
    apns: {
      headers: {
        "apns-priority": "10",
        "apns-expiration": String(Math.floor(Date.now() / 1000) + 6 * 3600),
        "apns-collapse-id": n.tag.slice(0, 64),
      },
      payload: { aps: { sound: "default" } },
    },
  };
}

export function createPush() {
  if (process.env.PUSH_LOG_ONLY === "1") {
    return {
      verify: async () => true,
      send: async (list) => list.map((n) => {
        console.log(`[push] ${n.token.slice(0, 8)}… ${n.title} | ${n.body}`);
        return "ok";
      }),
    };
  }
  const messaging = getMessaging(initializeApp({ credential: applicationDefault() }));
  return {
    /** Dry-run send: proves the token really belongs to this Firebase project. */
    async verify(token) {
      try {
        await messaging.send({ token, notification: { title: "verify" } }, true);
        return true;
      } catch (e) {
        if (BAD_TOKEN.has(e.code)) return false;
        throw e;
      }
    },
    /** Returns "ok" | "dead" | "retry" per notification, in order. */
    async send(list) {
      const out = [];
      for (let i = 0; i < list.length; i += 500) {
        const chunk = list.slice(i, i + 500);
        try {
          const { responses } = await messaging.sendEach(chunk.map(toFcm));
          out.push(...responses.map((r) => {
            if (r.success) return "ok";
            if (DEAD.has(r.error?.code)) return "dead";
            console.error("push failed:", r.error?.code);
            return "retry";
          }));
        } catch (e) {
          console.error("push batch failed:", e.message);
          out.push(...chunk.map(() => "retry"));
        }
      }
      return out;
    },
  };
}
