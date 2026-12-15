// Takes the submission screenshots of the live site in headless Chromium.
// Usage: PW_DIR=/tmp/pw node tests/live/shots.mjs <site URL ending in /> <out dir>
import { createRequire } from "node:module";

const [SITE, OUT] = process.argv.slice(2);
const require = createRequire(`${process.env.PW_DIR || "/tmp/pw"}/`);
const { chromium } = require("playwright");

const browser = await chromium.launch();
const desk = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
await desk.goto(SITE, { waitUntil: "networkidle" });
await desk.waitForSelector("#repo-list li.catch");
await desk.screenshot({ path: `${OUT}/1-board.png` });

await desk.selectOption("#profile-form select[name=os]", "windows");
await desk.selectOption("#profile-form select[name=gpu]", "none");
await desk.fill("#profile-form input[name=ram_gb]", "16");
await desk.click("#profile-form button[type=submit]");
await desk.waitForSelector("#repo-list .stamp");
await desk.locator("#feed").scrollIntoViewIfNeeded();
await desk.evaluate(() => window.scrollTo(0, document.querySelector("#feed").offsetTop - 16));
await desk.screenshot({ path: `${OUT}/2-verdicts.png` });

const card = desk.locator("#repo-list li.catch").filter({ hasText: "Won't fit" }).filter({ has: desk.locator(".tag", { hasText: "GB+" }) }).first();
await card.locator("details summary").click();
await card.scrollIntoViewIfNeeded();
const box = await card.boundingBox();
await desk.screenshot({ path: `${OUT}/3-readme-evidence.png`, clip: { x: box.x - 24, y: box.y - 28, width: box.width + 48, height: box.height + 52 } });

await desk.locator("#agents").screenshot({ path: `${OUT}/4-for-agents.png` });
await desk.evaluate(() => window.scrollTo(0, document.querySelector("#assistant").offsetTop - 16));
await desk.screenshot({ path: `${OUT}/5-assistant-byok.png` });

const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });
await phone.goto(SITE, { waitUntil: "networkidle" });
await phone.waitForSelector("#repo-list li.catch");
await phone.evaluate(() => localStorage.setItem("fresh-catch.profile.v1", JSON.stringify({ os: "macos", gpu: "apple", ram_gb: 16 })));
await phone.reload({ waitUntil: "networkidle" });
await phone.waitForSelector("#repo-list .stamp");
await phone.evaluate(() => window.scrollTo(0, document.querySelector("#feed").offsetTop - 8));
await phone.screenshot({ path: `${OUT}/6-phone.png` });
await browser.close();
console.log("shots done");
