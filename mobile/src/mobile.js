// Native layer for the Android/iOS apps. index.html stays the single UI; this file
// replaces its browser-only functions (notifications, GPS, test alert) with native ones.
import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Geolocation } from "@capacitor/geolocation";
import { LocalNotifications } from "@capacitor/local-notifications";
import { FirebaseMessaging } from "@capacitor-firebase/messaging";

const BACKEND = __BACKEND_URL__; // injected by build.mjs
const CHANNEL = "disaster-alerts"; // must match server/src/push.mjs
const ENABLED_KEY = "disasterWatchAlerts";
const platform = Capacitor.getPlatform();

let token = null;
let status = "off"; // off | pending | active | blocked
const enabled = () => localStorage.getItem(ENABLED_KEY) === "1";

function setStatus(next) {
  status = next;
  const btn = document.getElementById("notif-btn");
  btn.textContent = {
    off: "🔔 Enable Alerts", pending: "⏳ Connecting…",
    active: "🔔 Alerts Active", blocked: "🔕 Alerts Blocked",
  }[next];
  btn.style.borderColor = next === "active" ? "var(--success)" : "";
  btn.style.color = next === "active" ? "#86efac" : "";
}

async function api(method, path, body) {
  if (!BACKEND) throw new Error("The alert server is not configured in this build.");
  const res = await fetch(BACKEND + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Server error ${res.status}`);
  return res.json();
}

// Calls can overlap (resume + location change), so they run one after another and
// always read the latest location.
let chain = Promise.resolve();
function register() {
  return (chain = chain.catch(() => {}).then(async () => {
    if (!enabled()) return;
    const loc = window.getWatchLocation();
    if (!loc) return;
    if (status !== "active") setStatus("pending");
    if (!token) token = (await FirebaseMessaging.getToken()).token;
    // Leaflet longitudes can run past ±180 when the map is panned around the globe.
    const lng = ((((loc.lng + 180) % 360) + 360) % 360) - 180;
    await api("POST", "/api/devices", { token, platform, lat: loc.lat, lng });
    if (enabled()) setStatus("active");
  }));
}

let retryTimer = null;
function registerQuietly() {
  clearTimeout(retryTimer);
  return register().catch((e) => {
    console.error("alert registration failed", e);
    setStatus("pending");
    retryTimer = setTimeout(registerQuietly, 30_000);
  });
}

async function locate() {
  const { location } = await Geolocation.requestPermissions({ permissions: ["location"] })
    .catch(() => ({ location: "denied" }));
  if (location !== "granted") {
    // Approximate location is fine for a 250 km radius.
    const perms = await Geolocation.checkPermissions();
    if (perms.coarseLocation !== "granted") throw new Error("Location permission was not granted.");
  }
  const { coords } = await Geolocation.getCurrentPosition({ enableHighAccuracy: false, timeout: 20_000, maximumAge: 300_000 });
  return coords;
}

window.useMyLocation = async () => {
  try {
    const c = await locate();
    window.setWatchLocation(c.latitude, c.longitude, "My Current Location", true, "gps");
  } catch (e) {
    alert("Could not get your location: " + e.message);
  }
};

// In GPS mode the 250 km zone follows the phone each time the app is opened.
async function followGps() {
  const loc = window.getWatchLocation();
  if (loc?.source !== "gps") return;
  try {
    if ((await Geolocation.checkPermissions()).coarseLocation !== "granted") return;
    const c = await locate();
    if (window.getDistanceKm(loc.lat, loc.lng, c.latitude, c.longitude) > 1) {
      window.setWatchLocation(c.latitude, c.longitude, "My Current Location", false, "gps");
    }
  } catch (e) {
    console.warn("could not refresh location", e);
  }
}

window.requestNotifications = async () => {
  if (enabled()) {
    if (!confirm("Turn off disaster alerts on this phone?")) return;
    // Tell the server before forgetting the setting, so alerts don't keep coming.
    try {
      clearTimeout(retryTimer);
      await chain.catch(() => {});
      if (!token) token = (await FirebaseMessaging.getToken()).token;
      await api("DELETE", "/api/devices", { token });
      localStorage.removeItem(ENABLED_KEY);
      setStatus("off");
    } catch (e) {
      alert("Could not turn alerts off: " + e.message);
    }
    return;
  }
  const { receive } = await FirebaseMessaging.requestPermissions();
  if (receive !== "granted") {
    setStatus("blocked");
    alert("Notifications are blocked. Allow them for DisasterWatch in your phone's settings.");
    return;
  }
  localStorage.setItem(ENABLED_KEY, "1");
  if (!window.getWatchLocation()) await window.useMyLocation();
  if (!window.getWatchLocation()) {
    localStorage.removeItem(ENABLED_KEY);
    setStatus("off");
    alert("Choose a location first: use GPS, search for a city, or tap the map.");
    return;
  }
  try {
    await register();
  } catch (e) {
    localStorage.removeItem(ENABLED_KEY);
    setStatus("off");
    alert("Could not enable alerts: " + e.message);
  }
};

const simulateInApp = window.simulateDisaster;
window.simulateDisaster = async () => {
  if (status !== "active") return simulateInApp();
  try {
    const { delaySeconds } = await api("POST", "/api/test", { token });
    alert(`Test alert arrives in ${delaySeconds} seconds. Lock your phone or leave the app to see it.`);
  } catch (e) {
    alert("Test failed: " + e.message);
  }
};

function openAlert(data) {
  const lat = Number(data?.lat);
  const lng = Number(data?.lng);
  if (data?.lat && data?.lng && Number.isFinite(lat) && Number.isFinite(lng)) window.showEvent(lat, lng);
}

async function resume() {
  window.fetchDisasters();
  await followGps();
  if (!enabled()) return;
  const { receive } = await FirebaseMessaging.checkPermissions();
  if (receive === "denied") setStatus("blocked");
  else registerQuietly();
}

async function start() {
  if (platform === "android") {
    await FirebaseMessaging.createChannel({
      id: CHANNEL, name: "Disaster alerts", description: "Disasters within 250 km of your location",
      importance: 5, visibility: 1, vibration: true, lights: true,
    });
  }
  await FirebaseMessaging.addListener("tokenReceived", (e) => {
    if (e.token && e.token !== token) {
      token = e.token;
      registerQuietly();
    }
  });
  await FirebaseMessaging.addListener("notificationActionPerformed", (e) => openAlert(e.notification.data));
  await FirebaseMessaging.addListener("notificationReceived", ({ notification }) => {
    window.fetchDisasters();
    // iOS shows pushes while the app is open (presentationOptions); Android does not.
    if (platform === "android") {
      LocalNotifications.schedule({
        notifications: [{
          id: Math.floor(Math.random() * 2 ** 31), title: notification.title ?? "Disaster alert",
          body: notification.body ?? "", channelId: CHANNEL, smallIcon: "ic_stat_alert", extra: notification.data,
        }],
      });
    }
  });
  if (platform === "android") {
    await LocalNotifications.addListener("localNotificationActionPerformed", (e) => openAlert(e.notification.extra));
  }
  window.addEventListener("watchlocationchange", registerQuietly);
  window.addEventListener("online", registerQuietly);
  await App.addListener("resume", resume);
  setStatus(enabled() ? "pending" : "off");
  await resume();
}

if (Capacitor.isNativePlatform()) start().catch((e) => console.error("native start failed", e));
