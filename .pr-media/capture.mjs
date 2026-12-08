// Before/after captures for the PR: node .pr-media/capture.mjs <outDir>
// Expects the desk running (npm run desk) with sample data (npm run desk:seed).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(new URL("../desk/server/package.json", import.meta.url));
const { chromium } = require("playwright");

const out = process.argv[2];
if (!out) throw new Error("usage: node .pr-media/capture.mjs <outDir>");
mkdirSync(out, { recursive: true });

const BASE = process.env.DESK_URL ?? "http://127.0.0.1:4310";
const routes = [
  { name: "home", path: "/" },
  { name: "voice", path: "/voice" },
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
for (const r of routes) {
  await page.goto(BASE + r.path, { waitUntil: "load" });
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(out, `${r.name}-1280.png`) });
  console.log(`captured ${r.name}`);
}
await browser.close();
