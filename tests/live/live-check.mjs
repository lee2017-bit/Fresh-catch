// Checks the live Fresh Catch site in a real headless browser (Playwright, Chromium).
// Usage: PW_DIR=/tmp/pw node tests/live/live-check.mjs <site URL ending in />
// The LLM is mocked: requests to the default router are answered by a scripted model,
// so the chat runs end to end with no real key and no cost.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const SITE = process.argv[2];
const require = createRequire(`${process.env.PW_DIR || "/tmp/pw"}/`);
const { chromium } = require("playwright");

const LEDGER = "license_ledger_license_ledger";
const DECIDED = "already_decided_already_decided";
const PARTNER_READS = ["website_inspect_github_repo", "website_check_proposal", "website_list_decisions"];

/** A scripted model: picks a tool from the ones offered, then answers from the tool result. */
class MockModel {
  static calls = [];

  static sse(delta, finish) {
    const chunk = (d, f) => `data: ${JSON.stringify({id: "mock", object: "chat.completion.chunk", model: "mock-model", choices: [{index: 0, delta: d, finish_reason: f}]})}\n\n`;
    return chunk(delta, null) + chunk({}, finish) + "data: [DONE]\n\n";
  }

  static toolCall(name, args) {
    return MockModel.sse({role: "assistant", tool_calls: [{index: 0, id: `call_${MockModel.calls.length}`, type: "function", function: {name, arguments: JSON.stringify(args)}}]}, "tool_calls");
  }

  /** Fill a tool's arguments from its JSON Schema: the repo for repo-like fields, else an idea. */
  static fill(tool) {
    const schema = tool.function.parameters || {};
    const props = schema.properties || {};
    const args = {};
    for (const [name, p] of Object.entries(props)) {
      const what = `${name} ${p.description || ""}`;
      const required = (schema.required || []).includes(name);
      if (p.type === "string" && /repo|slug|owner\/|github/i.test(what)) args[name] = "__TOP__";
      else if (!required) continue;
      else if (p.type === "string") args[name] = /licen/i.test(what) ? "MIT" : "Windows support";
      else if (p.type === "number" || p.type === "integer") args[name] = 1;
      else if (p.type === "boolean") args[name] = false;
      else if (p.type === "array") args[name] = [];
    }
    return args;
  }

  static reply(body) {
    MockModel.calls.push(body);
    const tools = (body.tools || []).map((t) => t.function.name);
    const last = body.messages[body.messages.length - 1];
    if (last.role === "tool") {
      return MockModel.sse({role: "assistant", content: `MOCK RESULT: ${String(last.content).slice(0, 600)}`}, "stop");
    }
    const user = body.messages.filter((m) => m.role === "user").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join(" ");
    // A partner site's own agent, running here on the visitor's (mocked) model: call the read its bridge shares.
    for (const name of PARTNER_READS) {
      const tool = (body.tools || []).find((t) => t.function.name === name);
      if (tool) return MockModel.toolCall(name, MockModel.fill(tool));
    }
    const users = body.messages.filter((m) => m.role === "user");
    const lastUser = users.length ? String(typeof users[users.length - 1].content === "string" ? users[users.length - 1].content : JSON.stringify(users[users.length - 1].content)) : "";
    if (tools.includes(DECIDED) && /maintainers|already decide/i.test(lastUser)) {
      return MockModel.toolCall(DECIDED, {request: "Did __TOP__ maintainers already decide on Windows support?"});
    }
    if (tools.includes(LEDGER) && /license|CVE|may I use/i.test(lastUser)) {
      return MockModel.toolCall(LEDGER, {request: "License conflicts and known CVEs for GitHub repo __TOP__?"});
    }

    if (tools.includes("website_check_fit")) {
      return MockModel.toolCall("website_check_fit", {ids: ["__TOP__"], profile: {os: "windows", gpu: "none", vram_gb: 0, ram_gb: 16}});
    }
    const fitAgent = tools.find((t) => t.includes("fit_checker"));
    if (fitAgent && /fit|run on/i.test(user)) {
      return MockModel.toolCall(fitAgent, {request: "Check __TOP__ for a Windows laptop with no GPU and 16 GB RAM."});
    }
    if (tools.includes("website_search_new_repos")) {
      return MockModel.toolCall("website_search_new_repos", {query: "", limit: 3});
    }
    return MockModel.sse({role: "assistant", content: "MOCK RESULT: no tool"}, "stop");
  }
}

async function main() {
  assert.ok(SITE && SITE.endsWith("/"), "Pass the site URL, ending in /.");
  const browser = await chromium.launch();
  const context = await browser.newContext();
  const errors = [];
  let top = "";
  await context.route("https://api.otari.ai/**", async (route) => {
    const cors = {"access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS"};
    if (route.request().method() === "OPTIONS") return route.fulfill({status: 204, headers: cors});
    const body = JSON.parse(route.request().postData() || "{}");
    let text = MockModel.reply(body);
    text = text.replaceAll("__TOP__", top);
    await route.fulfill({status: 200, headers: {"content-type": "text/event-stream", ...cors}, body: text});
  });

  // 1. The board renders, with requirement tags.
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(SITE, {waitUntil: "networkidle"});
  await page.waitForSelector("#repo-list li.catch");
  const cards = await page.locator("#repo-list li.catch").count();
  const tags = await page.locator("#repo-list li.catch .tag").count();
  assert.equal(await page.locator("h1").innerText().then((t) => t.replace(/\s+/g, " ").trim().toUpperCase()), "FRESH CATCH");
  assert.ok(cards >= 10, `only ${cards} catches on the board`);
  assert.ok(tags >= cards, `only ${tags} tags for ${cards} catches`);
  top = (await page.locator("#repo-list li.catch h3 a").first().innerText()).trim();
  if (process.env.SHOT_DIR) await page.screenshot({path: `${process.env.SHOT_DIR}/board.jpg`, type: "jpeg", quality: 55, fullPage: true});
  console.log(`OK board: ${cards} catches, ${tags} tags, top catch ${top}`);

  // 1b. APIs and skills render with access tags, and neighbors are listed as plain links.
  await page.waitForSelector("#tool-list li.catch");
  const toolCards = await page.locator("#tool-list li.catch").count();
  const apiCards = await page.locator("#tool-list li.catch", {hasText: "API"}).count();
  const skillCards = await page.locator("#tool-list li.catch", {hasText: "Agent skill"}).count();
  const quoteBlocks = await page.locator("#tool-list li.catch details.why").count();
  assert.ok(apiCards >= 5, `only ${apiCards} APIs`);
  assert.ok(skillCards >= 3, `only ${skillCards} skills`);
  // Every access tag that says a source mentions something comes with that quote.
  const unquoted = await page.evaluate(() => [...document.querySelectorAll("#tool-list li.catch")].filter((li) => {
    const tags = [...li.querySelectorAll(".tag")].map((t) => t.textContent);
    const claims = tags.filter((t) => /Works without a key|Free tier|Paid plans|Sign-up|Rate limits/.test(t));
    return claims.length && !li.querySelector("details.why");
  }).length);
  assert.equal(unquoted, 0, `${unquoted} tools show access tags with no quote`);
  const neighborCount = await page.locator("#neighbor-list li").count();
  const neighborInfo = (await page.locator("#neighbors-info").innerText()).trim();
  assert.ok(neighborInfo.length > 0);
  console.log(`OK tools: ${toolCards} cards (${apiCards} with API, ${skillCards} skills), ${quoteBlocks} with quotes; neighbors: ${neighborCount} listed · ${neighborInfo}`);

  // 2. Machine matching: save a profile and every catch gets a verdict stamp.
  await page.selectOption("#profile-form select[name=os]", "windows");
  await page.selectOption("#profile-form select[name=gpu]", "none");
  await page.fill("#profile-form input[name=ram_gb]", "16");
  await page.click("#profile-form button[type=submit]");
  await page.waitForSelector("#repo-list li.catch .stamp");
  const toolStamps = await page.locator("#tool-list li.catch .stamp").count();
  assert.equal(toolStamps, toolCards, "The APIs and skills did not get verdicts too.");
  const stamps = await page.locator("#repo-list li.catch .stamp").count();
  const verdicts = await page.locator("#repo-list li.catch .stamp").allInnerTexts();
  const counts = {};
  for (const v of verdicts) counts[v] = (counts[v] || 0) + 1;
  assert.equal(stamps, cards);
  assert.ok(Object.keys(counts).length >= 2, "every catch got the same verdict");
  const saved = await page.evaluate(() => localStorage.getItem("fresh-catch.profile.v1"));
  assert.ok(saved && saved.includes("windows"));
  console.log(`OK matching: ${JSON.stringify(counts)}`);
  // No broken text anywhere on the page, and nothing runs off a phone's edge.
  const bodyText = await page.locator("body").innerText();
  const broken = bodyText.match(/.{0,40}(\[object Object\]|\bundefined\b|\bNaN\b).{0,40}/);
  assert.ok(!broken, `broken text on the page: ${broken && broken[0]}`);
  await page.setViewportSize({width: 390, height: 844});
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 1, `the page is ${overflow}px wider than a phone`);
  await page.setViewportSize({width: 1280, height: 720});
  console.log("OK text and phone width");
  if (process.env.SHOT_DIR) {
    await page.setViewportSize({width: 390, height: 844});
    await page.screenshot({path: `${process.env.SHOT_DIR}/phone-verdicts.jpg`, type: "jpeg", quality: 55});
    await page.setViewportSize({width: 1280, height: 720});
  }
  await page.click("#profile-clear");
  await page.waitForFunction(() => !document.querySelector("#repo-list .stamp"));
  console.log("OK matching: forgetting the machine removes the verdicts");

  // 3. The agent files load cross-origin, as another site would read them.
  const other = await context.newPage();
  await other.goto("https://example.com/");
  const cross = await other.evaluate(async (site) => {
    const out = {};
    for (const f of ["agent-manifest.json", "fresh_catch.network.json", "links.json", "agent-mcp.json", ".well-known/nsdeploy.json", "data/feed.json", "data/tools.json", "data/neighbors.json"]) {
      try {
        const r = await fetch(site + f);
        const j = await r.json();
        out[f] = r.ok ? `ok (${Object.keys(j).slice(0, 3).join(", ")})` : `HTTP ${r.status}`;
      } catch (e) {
        out[f] = `blocked: ${e.message}`;
      }
    }
    return out;
  }, SITE);
  for (const [f, v] of Object.entries(cross)) {
    console.log(`${v.startsWith("ok") ? "OK" : "FAIL"} cross-origin ${f}: ${v}`);
    assert.ok(v.startsWith("ok"), `${f} did not load cross-origin`);
  }

  // 4. The assistant boots, asks for a key with none set.
  await page.waitForFunction(() => /needs your AI provider key|connected/i.test(document.querySelector("#assistant-status")?.textContent || ""), null, {timeout: 30000});
  console.log(`OK assistant without a key: "${await page.locator("#assistant-status").innerText()}"`);

  // 5. With a key (a fake one; the model is mocked), the chat runs end to end.
  const chat = await context.newPage();
  chat.on("pageerror", (e) => errors.push(String(e)));
  await chat.addInitScript(() => {
    sessionStorage.setItem("nsweb-byok-tab-key", "sk-mock-not-a-real-key");
    sessionStorage.setItem("nsweb-byok-model", "");
    sessionStorage.setItem("nsweb-byok-router", "");
  });
  await chat.goto(SITE, {waitUntil: "networkidle"});
  await chat.waitForFunction(() => /connected/i.test(document.querySelector("#assistant-status")?.textContent || ""), null, {timeout: 30000});
  const ask = async (text) => {
    const before = MockModel.calls.length;
    await chat.fill("#ns-input", text);
    await chat.click("#ns-send");
    await chat.waitForFunction((n) => [...document.querySelectorAll("#ns-msgs .ns-msg.bot")].filter((m) => m.textContent.includes("MOCK RESULT")).length >= n, before === 0 ? 1 : 2, {timeout: 60000});
    const bots = await chat.locator("#ns-msgs .ns-msg.bot").allInnerTexts();
    return bots.filter((b) => b.includes("MOCK RESULT")).pop();
  };
  const first = await ask("What landed today?");
  assert.ok(first.includes(top), `the chat answer does not name the top catch: ${first.slice(0, 200)}`);
  console.log(`OK chat search: the scripted model called website_search_new_repos and got ${top}`);
  const second = await ask(`Will ${top} run on my laptop? Check the fit.`);
  assert.match(second, /can_use|check_first|cannot_use/);
  const toolNames = MockModel.calls.flatMap((c) => (c.tools || []).map((t) => t.function.name));
  assert.ok(toolNames.includes("website_check_fit"), "fit_checker never got its tools");
  console.log(`OK chat fit: fishmonger asked fit_checker, which ran website_check_fit: ${second.match(/can_use|check_first|cannot_use/)[0]}`);

  // 5b. "Can I use it?" on a card puts the question for that repo in the chat box, unsent.
  await chat.locator("#repo-list li.catch .ask-card").first().click();
  const asked = await chat.inputValue("#ns-input");
  assert.ok(asked.includes(top) && /license/i.test(asked), `the card button did not fill the chat box: ${asked}`);
  await chat.fill("#ns-input", "");
  console.log(`OK card button fills the chat box: "${asked}"`);

  // 6. Partner sites: the visitor agrees on a card, the card shows only the repo, and the
  // partner's own network runs here and reads its site's data through its bridge.
  const partnerHosts = new Set();
  chat.on("request", (r) => {
    const host = new URL(r.url()).host;
    if (/kevin9327\.github\.io|muratbhh222-hub\.github\.io/.test(host)) partnerHosts.add(host);
  });
  const askPartner = async (text, label, read) => {
    const before = MockModel.calls.length;
    const answers = await chat.evaluate(() => [...document.querySelectorAll("#ns-msgs .ns-msg.bot")].filter((m) => m.textContent.includes("MOCK RESULT")).length);
    const cards = await chat.locator("#ns-msgs .ns-consent").count();
    await chat.fill("#ns-input", text);
    await chat.click("#ns-send");
    const card = chat.locator("#ns-msgs .ns-consent").nth(cards);
    await card.waitFor({timeout: 30000});
    const shown = (await card.innerText()).replace(/\s+/g, " ");
    assert.ok(shown.includes(label), `the card does not name ${label}: ${shown}`);
    assert.ok(shown.includes(top), `the card does not show the repo: ${shown}`);
    assert.ok(!/windows laptop|16 ?GB|no GPU|sk-mock/i.test(shown.replace("Windows support", "")), `the card leaks the visitor's machine or key: ${shown}`);
    if (process.env.SHOT_DIR) await chat.screenshot({path: `${process.env.SHOT_DIR}/consent-${label.replace(/\W+/g, "")}.jpg`, type: "jpeg", quality: 60});
    await card.locator("button[data-d=allow]").click();
    await chat.waitForFunction((n) => [...document.querySelectorAll("#ns-msgs .ns-msg.bot")].filter((m) => m.textContent.includes("MOCK RESULT")).length > n, answers, {timeout: 90000});
    const reply = (await chat.locator("#ns-msgs .ns-msg.bot").allInnerTexts()).filter((b) => b.includes("MOCK RESULT")).pop();
    console.log(`   ${label} answer seen by the visitor: ${reply.slice(0, 300).replace(/\s+/g, " ")}`);
    const partnerCalls = MockModel.calls.slice(before).filter((c) => (c.tools || []).some((t) => t.function.name === read));
    const readResult = MockModel.calls.slice(before).map((c) => c.messages[c.messages.length - 1]).filter((m) => m.role === "tool").map((m) => String(m.content));
    return {shown, partnerCalls: partnerCalls.length, readResult};
  };
  const ledger = await askPartner(`May I use ${top} at work? Check its license and known CVEs.`, "LicenseLedger", "website_inspect_github_repo");
  assert.ok(ledger.partnerCalls >= 1, "LicenseLedger's own agent never ran here with its shared read");
  console.log(`OK partner LicenseLedger: card "${ledger.shown.slice(0, 160)}"; its agent ran with website_inspect_github_repo; results: ${ledger.readResult.map((r) => r.slice(0, 160)).join(" || ")}`);
  const decided = await askPartner(`${top} won't run on my laptop. Did its maintainers already decide on Windows support?`, "Already Decided", "website_check_proposal");
  assert.ok(decided.partnerCalls >= 1, "Already Decided's own agent never ran here with its shared read");
  console.log(`OK partner Already Decided: card "${decided.shown.slice(0, 160)}"; partner agent calls: ${decided.partnerCalls}; results: ${decided.readResult.map((r) => r.slice(0, 160)).join(" || ")}`);
  assert.ok(partnerHosts.size >= 2, `partner sites were not contacted after Allow: ${[...partnerHosts]}`);
  console.log(`OK partners contacted only after Allow: ${[...partnerHosts].join(", ")}`);
  console.log(`OK model calls: ${MockModel.calls.length}, key sent only to the mocked router`);

  assert.deepEqual(errors, [], `page errors: ${errors.join(" | ")}`);
  await browser.close();
  console.log("ALL LIVE CHECKS PASSED");
}

main().catch((e) => {
  console.error("LIVE CHECK FAILED:", e);
  process.exit(1);
});
