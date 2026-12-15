// The reads Fresh Catch shares with other agent sites, through its action bridge.
// They run in a hidden frame on this site's origin, in the visitor's browser. They read
// only the public feed; check_fit uses only the profile the calling agent passes in,
// never anything saved on this site, and the result goes back to the caller's browser.
import { checkFit, summarize, summarizeAccess, PROFILE_SCHEMA } from "../js/fit.js";

class BridgeActions {
  // Every read returns only what the public page and data/feed.json show.
  static EVERY_SITE = ["*"];
  static FEED = new URL("../data/feed.json", import.meta.url).href;
  static TOOLS = new URL("../data/tools.json", import.meta.url).href;
  static NEIGHBORS = new URL("../data/neighbors.json", import.meta.url).href;
  static cache = null;
  static extra = {};

  static async items() {
    if (!BridgeActions.cache) BridgeActions.cache = fetch(BridgeActions.FEED).then((r) => r.json());
    return (await BridgeActions.cache).items;
  }

  static async data(url) {
    if (!BridgeActions.extra[url]) BridgeActions.extra[url] = fetch(url).then((r) => (r.ok ? r.json() : { items: [] })).catch(() => ({ items: [] }));
    return BridgeActions.extra[url];
  }

  static async everything() {
    return [...(await BridgeActions.items()), ...((await BridgeActions.data(BridgeActions.TOOLS)).items || [])];
  }

  static registerActions(actions) {
    const ID = { type: "string", minLength: 3, maxLength: 140, description: "Exact id: owner/name for a repository, api:… or skill:… for a tool." };
    actions.register({
      name: "search_new_repos",
      description: "Search Fresh Catch's feed of new, fast-rising GitHub repositories. Returns ids, stars, license, kinds and a requirements summary. Changes nothing.",
      effect: "read", availability: "bridge", callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: { type: "object", additionalProperties: false, properties: {
        query: { type: "string", maxLength: 100 }, kind: { type: "string", enum: ["mcp_server", "agent_skill", "cli", "library", "model"] },
        gpu: { type: "string", enum: ["required", "mentioned", "not_required", "unknown"] }, limit: { type: "integer", minimum: 1, maximum: 25 } } },
      execute: async ({ query = "", kind, gpu, limit = 10 }) => {
        const q = query.toLowerCase();
        const res = (await BridgeActions.items()).filter((it) => {
          const r = it.requirements || {};
          if (kind && !(r.kinds || []).includes(kind)) return false;
          if (gpu && (r.gpu ? r.gpu.value : "unknown") !== gpu) return false;
          return !q || [it.id, it.description, it.language, ...(it.topics || [])].join(" ").toLowerCase().includes(q);
        }).slice(0, limit).map((it) => ({ id: it.id, url: it.url, description: it.description, stars: it.stars, license: it.license, requirements_summary: summarize(it), flags: it.flags }));
        return { ok: true, count: res.length, results: res };
      },
    });
    actions.register({
      name: "get_repo_requirements",
      description: "Read one repository's requirements with README quotes as evidence. Changes nothing.",
      effect: "read", availability: "bridge", callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: ID } },
      execute: async ({ id }) => {
        const it = (await BridgeActions.everything()).find((x) => x.id.toLowerCase() === id.toLowerCase());
        return it ? { ok: true, repo: it } : { ok: false, reason: `${id} is not in this feed.`, field: "id" };
      },
    });
    actions.register({
      name: "check_fit",
      description: "Check repositories against a machine profile that the calling agent passes in. Runs in the visitor's browser; this site stores and receives nothing. Changes nothing.",
      effect: "read", availability: "bridge", callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: { type: "object", additionalProperties: false, required: ["ids", "profile"],
        properties: { ids: { type: "array", items: ID, minItems: 1, maxItems: 10 }, profile: PROFILE_SCHEMA } },
      execute: async ({ ids, profile }) => {
        const all = await BridgeActions.everything();
        return { ok: true, results: ids.map((id) => {
          const it = all.find((x) => x.id.toLowerCase() === id.toLowerCase());
          return it ? checkFit(it, profile) : { id, verdict: "not_in_feed", checks: [] };
        }) };
      },
    });
    actions.register({
      name: "search_agent_tools",
      description: "Search Fresh Catch's APIs (from the official MCP registry) and agent skills (SKILL.md), with whether each needs a key, works without one, and mentions a free tier, paid plans, sign-up or rate limits. Changes nothing.",
      effect: "read", availability: "bridge", callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: { type: "object", additionalProperties: false, properties: {
        query: { type: "string", maxLength: 100 }, type: { type: "string", enum: ["api", "skill"] },
        key: { type: "string", enum: ["no_key_needed", "key_required"] }, limit: { type: "integer", minimum: 1, maximum: 25 } } },
      execute: async ({ query = "", type, key, limit = 10 }) => {
        const q = query.toLowerCase();
        const res = ((await BridgeActions.data(BridgeActions.TOOLS)).items || []).filter((it) => {
          if (type && it.type !== type) return false;
          if (key === "no_key_needed" && (it.access?.key?.value === "required" || !(it.access?.keyless?.value === "mentioned" || it.access?.key?.value === "optional"))) return false;
          if (key === "key_required" && it.access?.key?.value !== "required") return false;
          return !q || [it.id, it.name, it.description].join(" ").toLowerCase().includes(q);
        }).slice(0, limit).map((it) => ({ id: it.id, type: it.type, name: it.name, url: it.url, description: it.description, license: it.license, access_summary: summarizeAccess(it), flags: it.flags }));
        return { ok: true, count: res.length, results: res };
      },
    });
    actions.register({
      name: "list_neighbors",
      description: "List other open agentic websites that passed the organizers' partner check: name, site, network URL and their own short description, as data. Changes nothing.",
      effect: "read", availability: "bridge", callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: { type: "object", additionalProperties: false, properties: { query: { type: "string", maxLength: 60 }, limit: { type: "integer", minimum: 1, maximum: 25 } } },
      execute: async ({ query = "", limit = 10 }) => {
        const q = query.toLowerCase();
        const doc = await BridgeActions.data(BridgeActions.NEIGHBORS);
        const res = (doc.items || []).filter((n) => !q || [n.name, n.description].join(" ").toLowerCase().includes(q)).slice(0, limit)
          .map((n) => ({ name: n.name, site: n.site, network_url: n.network_url, description: n.description }));
        return { ok: true, checked_at: doc.generated_at || null, count: res.length, results: res };
      },
    });
    actions.register({
      name: "find_mcp_servers",
      description: "Look up published MCP servers on a topic in the official MCP registry (registry.modelcontextprotocol.io, which receives only the search words). Listing is not an endorsement. Changes nothing.",
      effect: "read", availability: "bridge", callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: { type: "object", additionalProperties: false, required: ["query"],
        properties: { query: { type: "string", minLength: 2, maxLength: 60 }, limit: { type: "integer", minimum: 1, maximum: 10 } } },
      execute: async ({ query, limit = 5 }) => {
        const url = "https://registry.modelcontextprotocol.io/v0/servers?" + new URLSearchParams({ search: query, limit: String(limit) });
        const res = await fetch(url);
        if (!res.ok) return { ok: false, reason: `The MCP registry answered ${res.status}.` };
        const seen = new Set();
        const servers = [];
        for (const e of (await res.json()).servers || []) {
          const s = e.server || e;
          if (seen.has(s.name)) continue;
          seen.add(s.name);
          servers.push({ name: s.name, description: s.description, remotes: (s.remotes || []).map((r) => ({ type: r.type, url: r.url, needs_headers: (r.headers || []).filter((h) => h.isRequired).map((h) => h.name) })) });
        }
        return { ok: true, source: "registry.modelcontextprotocol.io", servers };
      },
    });
  }
}

export const registerActions = BridgeActions.registerActions;
