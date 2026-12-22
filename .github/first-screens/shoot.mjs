// First screen (1280x800, no scrolling) and first words of each site, for a side-by-side ranking.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const require = createRequire("/tmp/pw/");
const { chromium } = require("playwright");
mkdirSync("/tmp/fs", { recursive: true });
const browser = await chromium.launch();
for (const line of readFileSync(".github/first-screens/urls.txt", "utf8").trim().split("\n")) {
  const [name, url] = line.split(" ");
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: 45000 });
  } catch (e) { console.log(`${name}: load ${e.message.split("\n")[0]}`); }
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `/tmp/fs/${name}.jpg`, type: "jpeg", quality: 60 });
  const text = await page.evaluate(() => ({
    title: document.title,
    meta: document.querySelector('meta[name="description"]')?.content || "",
    h1: [...document.querySelectorAll("h1")].map((h) => h.innerText.trim()).join(" | "),
    visible: [...document.querySelectorAll("body *")].filter((el) => { const r = el.getBoundingClientRect(); return r.top < 800 && r.bottom > 0 && el.children.length === 0 && el.innerText && el.innerText.trim(); }).map((el) => el.innerText.trim()).join(" · ").slice(0, 1200),
  })).catch((e) => ({ error: e.message }));
  writeFileSync(`/tmp/fs/${name}.json`, JSON.stringify({ name, url, ...text }, null, 1));
  console.log(`FS-TEXT ${JSON.stringify({ name, url, ...text })}`);
  await page.close();
}
await browser.close();
