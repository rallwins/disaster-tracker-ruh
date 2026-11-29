import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function openDb(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS devices (
      token TEXT PRIMARY KEY, platform TEXT NOT NULL,
      lat REAL NOT NULL, lng REAL NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sent (
      token TEXT NOT NULL REFERENCES devices(token) ON DELETE CASCADE,
      event_id TEXT NOT NULL, sent_at INTEGER NOT NULL,
      PRIMARY KEY (token, event_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS sent_event ON sent(event_id);
  `);
  const q = {
    get: db.prepare("SELECT * FROM devices WHERE token = ?"),
    all: db.prepare("SELECT * FROM devices"),
    upsert: db.prepare(`INSERT INTO devices VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET platform=excluded.platform, lat=excluded.lat,
        lng=excluded.lng, updated_at=excluded.updated_at`),
    remove: db.prepare("DELETE FROM devices WHERE token = ?"),
    sentFor: db.prepare("SELECT event_id FROM sent WHERE token = ?"),
    // Selecting from devices skips one that unregistered while a send was in flight.
    mark: db.prepare("INSERT OR IGNORE INTO sent SELECT token, ?, ? FROM devices WHERE token = ?"),
    touch: db.prepare("UPDATE sent SET sent_at = ? WHERE event_id = ?"),
    prune: db.prepare("DELETE FROM sent WHERE sent_at < ?"),
  };
  const tx = (fn) => {
    db.exec("BEGIN");
    try { fn(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  return {
    get: (token) => q.get.get(token),
    devices: () => q.all.all(),
    // ~1 km precision is plenty for a 250 km radius and keeps exact homes out of the database.
    upsert: (token, platform, lat, lng) =>
      q.upsert.run(token, platform, Math.round(lat * 100) / 100, Math.round(lng * 100) / 100, Date.now()),
    remove: (token) => q.remove.run(token),
    sentFor: (token) => new Set(q.sentFor.all(token).map((r) => r.event_id)),
    markSent: (token, ids) => tx(() => ids.forEach((id) => q.mark.run(id, Date.now(), token))),
    /** Forget events gone from the feeds for 60 days; live ones keep getting refreshed. */
    prune: (liveIds) => tx(() => {
      const now = Date.now();
      liveIds.forEach((id) => q.touch.run(now, id));
      q.prune.run(now - 60 * 864e5);
    }),
  };
}
