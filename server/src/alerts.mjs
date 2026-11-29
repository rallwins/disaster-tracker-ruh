import { labelFor } from "./events.mjs";

export const ALERT_RADIUS_KM = 250; // keep in step with index.html
const MAX_INDIVIDUAL = 3; // more new events than this at once become one summary

export function distanceKm(lat1, lng1, lat2, lng2) {
  const rad = (d) => (d * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function ago(time, now = Date.now()) {
  const min = Math.max(0, Math.round((now - time) / 60_000));
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

/** Events inside the radius that this device has not been told about, nearest first. */
export function newNearbyEvents(device, events, alreadySent) {
  return events
    .map((e) => ({ ...e, km: distanceKm(device.lat, device.lng, e.lat, e.lng) }))
    .filter((e) => e.km <= ALERT_RADIUS_KM && !e.aliases.some((id) => alreadySent.has(id)))
    .sort((a, b) => a.km - b.km);
}

/** Turns new nearby events into notifications. `eventIds` are marked sent only on success. */
export function buildNotifications(device, nearby, now = Date.now()) {
  if (!nearby.length) return [];
  const make = (title, body, tag, event, eventIds) => ({
    token: device.token, title, body, tag, eventIds,
    data: { eventId: event.id, lat: String(event.lat), lng: String(event.lng) },
  });
  if (nearby.length > MAX_INDIVIDUAL) {
    const e = nearby[0];
    return [make(
      `⚠️ ${nearby.length} disasters within ${ALERT_RADIUS_KM} km`,
      `Closest: ${e.title} (${Math.round(e.km)} km, ${ago(e.time, now)})`,
      "summary", e, nearby.flatMap((x) => x.aliases),
    )];
  }
  return nearby.map((e) => make(
    `⚠️ ${labelFor(e.category)} ${Math.round(e.km)} km away`,
    `${e.title} • ${e.details} • ${ago(e.time, now)}`,
    e.id, e, e.aliases,
  ));
}
