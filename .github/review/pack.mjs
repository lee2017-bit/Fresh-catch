// Review pack: text of the contest's official pages and pictures of the live site,
// for a fresh review. Reads public pages only; types nothing anywhere.
import { createRequire } from "node:module";
import { writeFileSync, mkdirSync } from "node:fs";
const require = createRequire("/tmp/pw/");
const { chromium, devices } = require("playwright");
const OUT = "/tmp/pack";
mkdirSync(OUT, { recursive: true });
const SITE = "https://lee2017-bit.github.io/Fresh-catch/";
const PAGES = [
  ["devpost-home", "https://cognizant-agenticweb.devpost.com/"],
  ["devpost-rules", "https://cognizant-agenticweb.devpost.com/rules"],
  ["devpost-resources", "https://cognizant-agenticweb.devpost.com/resources"],
  ["devpost-updates", "https://cognizant-agenticweb.devpost.com/updates"],
  ["devpost-faq", "https://cognizant-agenticweb.devpost.com/details/faq"],
  ["devpost-dates", "https://cognizant-agenticweb.devpost.com/details/dates"],
  ["devpost-gallery", "https://cognizant-agenticweb.devpost.com/project-gallery"],
  ["wwaw-home", "https://worldwideagenticweb.org/"],
];
const browser = await chromium.launch();
const ctx = await browser.newContext({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" });
for (const [name, url] of PAGES) {
  const page = await ctx.newPage();
  let status = 0;
  try {
    const r = await page.goto(url, { waitUntil: "networkidle", timeout: 45000 });
    status = r ? r.status() : 0;
  } catch (e) { status = `error ${e.message.split("\n")[0]}`; }
  const text = await page.evaluate(() => document.body ? document.body.innerText : "").catch(() => "");
  const links = await page.evaluate(() => [...document.querySelectorAll("a[href]")].map((a) => a.href).filter((h) => /devpost|agentic|github|youtube/i.test(h)).slice(0, 200)).catch(() => []);
  writeFileSync(`${OUT}/${name}.txt`, `URL: ${url}\nStatus: ${status}\nRead: ${new Date().toISOString()}\n\n${text}\n\nLINKS:\n${[...new Set(links)].join("\n")}\n`);
  console.log(`${name}: ${status}, ${text.length} chars`);
  await page.close();
}
// Live site, desktop and phone, first screen and full page.
for (const [label, opts] of [["desktop", { viewport: { width: 1280, height: 800 } }], ["phone", { ...devices["iPhone 13"] }]]) {
  const c = await browser.newContext(opts);
  const page = await c.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(SITE, { waitUntil: "networkidle" });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${OUT}/site-${label}-first.jpg`, type: "jpeg", quality: 60 });
  await page.screenshot({ path: `${OUT}/site-${label}-full.jpg`, type: "jpeg", quality: 45, fullPage: true });
  const text = await page.evaluate(() => document.body.innerText);
  writeFileSync(`${OUT}/site-${label}-text.txt`, text + `\n\nCONSOLE/PAGE ERRORS:\n${errors.join("\n")}\n`);
  console.log(`site ${label}: ${text.length} chars, ${errors.length} errors`);
  await c.close();
}
await browser.close();
