import { buildNotifications, newNearbyEvents } from "./alerts.mjs";

/** Sends every due alert once. Failed sends stay unmarked, so the next pass retries them. */
async function alertDevices(db, push, events, devices) {
  const queue = devices.flatMap((d) => buildNotifications(d, newNearbyEvents(d, events, db.sentFor(d.token))));
  const results = await push.send(queue);
  results.forEach((r, i) => {
    if (r === "ok") db.markSent(queue[i].token, queue[i].eventIds);
    else if (r === "dead") db.remove(queue[i].token);
  });
  return results.filter((r) => r === "ok").length;
}

/** Each source keeps its last good result, so one feed being down never blocks the other. */
export function createPoller({ db, push, sources }) {
  const state = sources.map((s) => ({ ...s, events: null, nextAt: 0, lastOk: null }));
  const events = () => state.flatMap((s) => s.events ?? []);

  // Runs are serialised so a registration and a poll can't send the same alert twice.
  let queue = Promise.resolve();
  const serial = (fn) => (queue = queue.then(fn, fn));

  const refresh = (now) => Promise.all(state.filter((s) => now >= s.nextAt).map(async (s) => {
    try {
      s.events = await s.fetch();
      s.lastOk = Date.now();
      s.nextAt = now + s.everyMs;
    } catch (e) {
      s.nextAt = now + Math.min(s.everyMs, 60_000);
      console.error(`${s.name} feed failed:`, e.message);
    }
  }));

  return {
    async tick(now = Date.now()) {
      await refresh(now);
      return serial(async () => {
        const sent = await alertDevices(db, push, events(), db.devices());
        if (state.every((s) => s.events)) db.prune(events().flatMap((e) => e.aliases));
        return sent;
      });
    },
    alertOne: (token) => serial(() => {
      const d = db.get(token);
      return d ? alertDevices(db, push, events(), [d]) : 0;
    }),
    status: () => state.map((s) => ({ name: s.name, events: s.events?.length ?? null, lastOk: s.lastOk })),
  };
}
