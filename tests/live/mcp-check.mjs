// Runs the MCP server (mcp/worker.js) against the live feed and checks each method.
// Usage: node tests/live/mcp-check.mjs <site URL ending in />
import assert from "node:assert/strict";
import worker from "../../mcp/worker.js";

const SITE = process.argv[2];
const env = {SITE_URL: SITE, FEED_URL: `${SITE}data/feed.json`};
const post = (body) => worker.fetch(new Request("https://mcp.example/mcp", {method: "POST", headers: {"content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18"}, body: JSON.stringify(body)}), env);

let r = await worker.fetch(new Request("https://mcp.example/mcp", {method: "OPTIONS"}), env);
assert.equal(r.status, 204);
assert.equal(r.headers.get("access-control-allow-origin"), "*");
console.log("OK MCP preflight: CORS open");
r = await post({jsonrpc: "2.0", id: 1, method: "initialize", params: {protocolVersion: "2025-06-18", capabilities: {}, clientInfo: {name: "live-check", version: "1"}}});
assert.equal((await r.json()).result.protocolVersion, "2025-06-18");
r = await post({jsonrpc: "2.0", id: 2, method: "tools/list"});
const tools = (await r.json()).result.tools.map((t) => t.name);
assert.deepEqual(tools, ["search_new_repos", "get_repo_requirements", "get_fit_rules"]);
console.log(`OK MCP tools: ${tools.join(", ")}`);
r = await post({jsonrpc: "2.0", id: 3, method: "tools/call", params: {name: "search_new_repos", arguments: {limit: 3}}});
const found = (await r.json()).result.structuredContent.results;
assert.equal(found.length, 3);
r = await post({jsonrpc: "2.0", id: 4, method: "tools/call", params: {name: "get_repo_requirements", arguments: {id: found[0].id}}});
const repo = (await r.json()).result.structuredContent;
assert.ok(JSON.stringify(repo).includes(found[0].id));
r = await post({jsonrpc: "2.0", id: 5, method: "tools/call", params: {name: "get_fit_rules", arguments: {}}});
assert.ok(JSON.stringify((await r.json()).result).includes(`${SITE}js/fit.js`));
console.log(`OK MCP with the live feed: top ${found.map((x) => x.id).join(", ")}`);
