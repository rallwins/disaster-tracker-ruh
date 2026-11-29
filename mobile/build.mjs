// Builds www/ from ../index.html: bundles Leaflet locally and adds the native layer.
import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const { backendUrl = "" } = JSON.parse(await readFile("mobile.config.json", "utf8"));
const backend = backendUrl.replace(/\/+$/, "");
if (backend && !backend.startsWith("https://")) throw new Error("backendUrl must start with https://");
if (!backend) console.warn("WARNING: backendUrl is empty in mobile.config.json; push alerts will not work.");

await rm("www", { recursive: true, force: true });
await mkdir("www", { recursive: true });
await cp("node_modules/leaflet/dist", "www/leaflet", { recursive: true });
await build({
  entryPoints: ["src/mobile.js"], outfile: "www/mobile.js", bundle: true, minify: true,
  format: "iife", target: ["es2020"], define: { __BACKEND_URL__: JSON.stringify(backend) },
});

let html = await readFile("../index.html", "utf8");
const swap = (from, to) => {
  if (!html.includes(from)) throw new Error(`index.html no longer contains: ${from}`);
  html = html.replace(from, () => to);
};
swap("https://unpkg.com/leaflet@1.9.4/dist/leaflet.css", "leaflet/leaflet.css");
swap("https://unpkg.com/leaflet@1.9.4/dist/leaflet.js", "leaflet/leaflet.js");
swap("</body>", '  <script src="mobile.js"></script>\n</body>');
await writeFile("www/index.html", html);
console.log("www/ built");
