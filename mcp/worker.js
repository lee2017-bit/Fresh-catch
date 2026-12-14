// Fresh Catch as a read-only, keyless MCP server (Streamable HTTP, stateless JSON).
// Runs on Cloudflare Workers' free plan. It reads the public data/feed.json of the static
// site and never receives anything about the owner's machine: agents get requirements
// and the matching rules, and compare on their own side.

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26"];
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version",
  "Access-Control-Max-Age": "86400",
};

const ID = { type: "string", pattern: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", maxLength: 140 };
const TOOLS = [
  {
    name: "search_new_repos",
    title: "Search new GitHub repositories",
    description: "Search a daily feed of new, fast-rising GitHub repositories (created in the last few weeks). Returns ids, stars, stars per day, license, kinds and a one-line requirements summary.",
    inputSchema: { type: "object", additionalProperties: false, properties: {
      query: { type: "string", maxLength: 100, description: "Words to match in name, description, language or topics. Empty lists the top ones." },
      kind: { type: "string", enum: ["mcp_server", "agent_skill", "cli", "library", "model"] },
      gpu: { type: "string", enum: ["required", "mentioned", "not_required", "unknown"] },
      limit: { type: "integer", minimum: 1, maximum: 25 } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_repo_requirements",
    title: "Requirements of one repository",
    description: "Full machine-readable requirements of one repository (GPU, GPU memory, RAM, OS, Python/Node/Docker, API key names, install commands, license, flags), each with quotes from its README and links to the lines. Compare them with your owner's machine on your side; do not send machine details here.",
    inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: ID } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_fit_rules",
    title: "Rules for matching requirements to a machine",
    description: "Where to get the matching rules (a small JavaScript module) and the machine-profile schema, so an agent can decide can_use / check_first / cannot_use locally without sharing the owner's machine.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

function json(body, status = 200, extra = {}) {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS, ...extra } });
}

async function loadFeed(env) {
  if (env.FEED) return env.FEED; // tests
  const res = await fetch(env.FEED_URL, { cf: { cacheTtl: 900 } });
  if (!res.ok) throw new Error(`feed answered ${res.status}`);
  return res.json();
}

function summarize(it) {
  const r = it.requirements;
  if (!r) return "no README";
  const p = [`GPU: ${r.gpu ? r.gpu.value : "unknown"}`];
  if (r.vram_gb_min) p.push(`VRAM >= ${r.vram_gb_min.value} GB`);
  if (r.runtimes?.python_min) p.push(`Python ${r.runtimes.python_min.value}+`);
  if (r.runtimes?.node_min) p.push(`Node ${r.runtimes.node_min.value}+`);
  if (r.runtimes?.docker) p.push("Docker");
  if (r.api_keys?.names?.length) p.push(`keys: ${r.api_keys.names.join(", ")}`);
  return p.join(" · ");
}

function result(data) {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

async function callTool(name, args, env) {
  const feed = await loadFeed(env);
  if (name === "search_new_repos") {
    const { query = "", kind, gpu, limit = 10 } = args || {};
    const q = String(query).toLowerCase();
    const results = feed.items.filter((it) => {
      const r = it.requirements || {};
      if (kind && !(r.kinds || []).includes(kind)) return false;
      if (gpu && (r.gpu ? r.gpu.value : "unknown") !== gpu) return false;
      return !q || [it.id, it.description, it.language, ...(it.topics || [])].join(" ").toLowerCase().includes(q);
    }).slice(0, Math.min(Math.max(Number(limit) || 10, 1), 25)).map((it) => ({
      id: it.id, url: it.url, description: it.description, stars: it.stars, stars_per_day: it.stars_per_day,
      created_at: it.created_at, license: it.license, kinds: (it.requirements || {}).kinds || [], requirements_summary: summarize(it), flags: it.flags }));
    return result({ generated_at: feed.generated_at, count: results.length, results });
  }
  if (name === "get_repo_requirements") {
    const id = String(args?.id || "");
    const it = feed.items.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!it) return { ...result({ error: `${id} is not in this feed. Use search_new_repos for exact ids.` }), isError: true };
    return result({ generated_at: feed.generated_at, method: feed.method, repo: it });
  }
  if (name === "get_fit_rules") {
    return result({
      rules_module: new URL("js/fit.js", env.SITE_URL).href,
      usage: "import { checkFit, PROFILE_SCHEMA } from rules_module; checkFit(repo, profile) returns {verdict, checks}. Run it on your side.",
      profile_fields: ["os", "gpu", "vram_gb", "ram_gb", "docker", "python", "node", "api_keys", "avoid_licenses"],
      note: "Requirements are read from README files by rules and can be wrong; each one carries its README quote.",
    });
  }
  return null;
}

async function handleRpc(msg, env, version) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid Request" } };
  if (msg.id === undefined) return null; // notification
  const ok = (r) => ({ jsonrpc: "2.0", id: msg.id, result: r });
  switch (msg.method) {
    case "initialize":
      return ok({
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "fresh-catch", title: "Fresh Catch", version: "0.1.0" },
        instructions: "Read-only feed of new GitHub repositories with README-backed requirements. Match against your owner's machine locally (get_fit_rules); never send machine details here.",
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      try {
        const r = await callTool(msg.params?.name, msg.params?.arguments, env);
        return r ? ok(r) : { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `Unknown tool: ${msg.params?.name}` } };
      } catch (e) {
        return ok({ content: [{ type: "text", text: `The feed could not be read: ${e.message}` }], isError: true });
      }
    }
    default:
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (url.pathname !== "/mcp") return json({ name: "Fresh Catch MCP", endpoint: "/mcp", site: env.SITE_URL }, url.pathname === "/" ? 200 : 404);
    if (request.method !== "POST") return json({ error: "Use POST for MCP requests." }, 405, { Allow: "POST, OPTIONS" });
    let body;
    try { body = await request.json(); } catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
    const asked = request.headers.get("mcp-protocol-version") || (body?.method === "initialize" && body.params?.protocolVersion);
    const version = SUPPORTED.includes(asked) ? asked : SUPPORTED[0];
    const head = { "mcp-protocol-version": version };
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handleRpc(m, env, version)))).filter(Boolean);
      return out.length ? json(out, 200, head) : new Response(null, { status: 202, headers: { ...CORS, ...head } });
    }
    const out = await handleRpc(body, env, version);
    return out ? json(out, 200, head) : new Response(null, { status: 202, headers: { ...CORS, ...head } });
  },
};
