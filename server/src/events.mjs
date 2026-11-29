// Fetches and normalises the same two feeds the app shows.
const USGS_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson";
// NASA never closes thousands of old wildfires, so "open" alone is not "active".
const EONET_URL = "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=30";

const LABELS = {
  earthquake: "Earthquake", wildfires: "Wildfire", severeStorms: "Storm",
  volcanoes: "Volcano", floods: "Flood", landslides: "Landslide",
};

export function labelFor(category) {
  return LABELS[category] ?? "Natural event";
}

export function parseUsgs(data, minMagnitude = 2.5) {
  return (data.features ?? [])
    .filter((f) => Number.isFinite(f.geometry?.coordinates?.[0]) && Number.isFinite(f.geometry?.coordinates?.[1]))
    .filter((f) => (f.properties.mag ?? 0) >= minMagnitude)
    .map((f) => {
      // USGS can change an event's preferred id; `ids` lists all of them.
      const ids = (f.properties.ids ?? "").split(",").filter(Boolean);
      return {
        id: "usgs_" + f.id,
        aliases: [...new Set([f.id, ...ids])].map((id) => "usgs_" + id),
        title: f.properties.title || "Earthquake",
        category: "earthquake",
        lat: f.geometry.coordinates[1],
        lng: f.geometry.coordinates[0],
        time: f.properties.time,
        details: `Magnitude ${f.properties.mag ?? "?"}`,
      };
    });
}

export function parseEonet(data) {
  return (data.events ?? []).flatMap((ev) => {
    const geom = ev.geometry?.at(-1);
    const coords = geom?.type === "Polygon" ? geom.coordinates?.[0]?.[0] : geom?.coordinates;
    if (!Number.isFinite(coords?.[0]) || !Number.isFinite(coords?.[1])) return [];
    const id = "eonet_" + ev.id;
    return [{
      id,
      aliases: [id],
      title: ev.title,
      category: ev.categories?.[0]?.id ?? "other",
      lat: coords[1],
      lng: coords[0],
      time: Date.parse(geom.date),
      details: ev.categories?.[0]?.title ?? "Active natural event",
    }];
  });
}

// USGS occasionally resets connections, so retry before giving up until the next poll.
async function getJson(url, attempts = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`${url} returned ${res.status}`);
      return await res.json();
    } catch (e) {
      if (i >= attempts) throw new Error(`${e.message} (${e.cause?.code ?? "no cause"})`, { cause: e });
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
}

export const fetchUsgs = async (minMagnitude) => parseUsgs(await getJson(USGS_URL), minMagnitude);
export const fetchEonet = async () => parseEonet(await getJson(EONET_URL));
