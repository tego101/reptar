import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const swPrecache = () => ({
  name: "reptar-sw-precache", apply: "build" as const,
  closeBundle() {
    const dist = path.resolve("dist"), sw = path.join(dist, "sw.js");
    if (!fs.existsSync(sw)) return;
    const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
    const entryAssets = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
    const urls = ["/", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/favicon.ico", ...entryAssets];
    const version = crypto.createHash("sha1").update(urls.join("|") + html).digest("hex").slice(0, 10);
    fs.writeFileSync(sw, fs.readFileSync(sw, "utf8").replace("__VERSION__", version).replace("__PRECACHE__", JSON.stringify(urls)));
  },
});

export default defineConfig({
  plugins: [react(), swPrecache()],
  define: { "process.env.IS_PREACT": JSON.stringify("false") },
  server: { host: process.env.DEV_HOST || "localhost", port: 5173, proxy: { "/api": { target: `http://127.0.0.1:${process.env.PORT || 7777}`, changeOrigin: false } } },
  build: { chunkSizeWarningLimit: 4000 },
});
