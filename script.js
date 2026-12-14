// Page script for Fresh Catch. Exports App.page, which the page's own controls,
// site-actions.js and site.js share, so people and agents use one set of rules.
import { checkFit, summarize } from "./js/fit.js";

const PROFILE_KEY = "fresh-catch.profile.v1";
const REGISTRY = "https://registry.modelcontextprotocol.io/v0/servers";

class Page {
  constructor() {
    this.feed = null;
    this.ready = fetch(new URL("./data/feed.json", import.meta.url)).then((r) => r.json()).then((f) => {
      this.feed = f;
      this.render();
      return f;
    }).catch((e) => {
      this.feed = { items: [], window_days: 0, generated_at: null, method: "", error: `The feed could not load: ${e.message}` };
      return this.feed;
    });
  }

  async items() {
    await this.ready;
    return this.feed.items;
  }

  /** Plain JSON snapshot of the feed facts. No profile here. */
  async getState() {
    await this.ready;
    return {
      generated_at: this.feed.generated_at,
      window_days: this.feed.window_days,
      method: this.feed.method,
      repo_count: this.feed.items.length,
      has_saved_profile: !!this.loadProfile(),
    };
  }

  /** Search the feed. Every filter is optional. */
  async search({ query = "", kind, gpu, limit = 10 } = {}) {
    const q = query.trim().toLowerCase();
    let list = (await this.items()).filter((it) => {
      const r = it.requirements || {};
      if (kind && !(r.kinds || []).includes(kind)) return false;
      if (gpu && (r.gpu ? r.gpu.value : "unknown") !== gpu) return false;
      if (!q) return true;
      return [it.id, it.description, it.language, ...(it.topics || [])].join(" ").toLowerCase().includes(q);
    });
    list = list.slice(0, Math.min(Math.max(limit, 1), 25)).map((it) => ({
      id: it.id, url: it.url, description: it.description, stars: it.stars,
      stars_per_day: it.stars_per_day, created_at: it.created_at, license: it.license,
      kinds: (it.requirements || {}).kinds || [], requirements_summary: summarize(it), flags: it.flags,
    }));
    return { ok: true, count: list.length, results: list };
  }

  async getRepo(id) {
    const it = (await this.items()).find((x) => x.id.toLowerCase() === String(id).toLowerCase());
    if (!it) return { ok: false, reason: `${id} is not in this feed. Search the feed for an exact id.`, field: "id" };
    return { ok: true, repo: it };
  }

  /** Match repos against a profile. With no profile given, use the one saved in this browser. */
  async checkFit(ids, profile) {
    const p = profile || this.loadProfile();
    if (!p) return { ok: false, reason: "No machine profile. Ask the visitor to fill in 'My machine' on this page, or ask them for their OS, GPU and memory.", field: "profile" };
    const all = await this.items();
    const out = [];
    for (const id of ids) {
      const it = all.find((x) => x.id.toLowerCase() === String(id).toLowerCase());
      out.push(it ? checkFit(it, p) : { id, verdict: "not_in_feed", checks: [] });
    }
    return { ok: true, matched_in: "this browser", results: out };
  }

  /** Ask the official MCP registry for published MCP servers on a topic. */
  async findMcpServers(query, limit = 5) {
    const url = `${REGISTRY}?${new URLSearchParams({ search: query, limit: String(Math.min(Math.max(limit, 1), 10)) })}`;
    const res = await fetch(url);
    if (!res.ok) return { ok: false, reason: `The MCP registry answered ${res.status}.` };
    const data = await res.json();
    const seen = new Set();
    const servers = [];
    for (const e of data.servers || []) {
      const s = e.server || e;
      if (seen.has(s.name)) continue;
      seen.add(s.name);
      servers.push({
        name: s.name, description: s.description, website: s.websiteUrl || null,
        remotes: (s.remotes || []).map((r) => ({ type: r.type, url: r.url, needs_headers: (r.headers || []).filter((h) => h.isRequired).map((h) => h.name) })),
      });
    }
    return { ok: true, source: "registry.modelcontextprotocol.io", servers };
  }

  loadProfile() {
    try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || "null"); } catch { return null; }
  }

  saveProfile(p) {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
    this.render();
    return { ok: true };
  }

  clearProfile() {
    localStorage.removeItem(PROFILE_KEY);
    this.render();
  }

  // ---- rendering (textContent only: README quotes are untrusted text) ----
  render() {
    if (typeof document === "undefined" || !this.feed) return;
    const info = document.querySelector("#feed-info");
    if (info) {
      const day = this.feed.generated_at ? new Date(this.feed.generated_at).toUTCString().slice(0, 16) : "";
      info.textContent = `${this.feed.items.length} catches on ice · landed in the last ${this.feed.window_days} days · board chalked ${day}`;
    }
    const list = document.querySelector("#repo-list");
    if (!list) return;
    const p = this.loadProfile();
    list.replaceChildren(...this.feed.items.map((it) => Board.card(it, p ? checkFit(it, p) : null)));
    const status = document.querySelector("#profile-status");
    if (status) status.textContent = p ? "Saved in this browser only. Every catch below now says whether it fits your machine." : "Nothing saved yet. Tell the board your machine and every catch gets a verdict.";
  }
}

/** Builds the market board's cards: each repository is a catch with requirement tags. */
class Board {
  static VERDICT = { can_use: ["Fits your machine", "go"], check_first: ["Check first", "maybe"], cannot_use: ["Won't fit your machine", "stop"] };
  static KIND = { mcp_server: "MCP server", agent_skill: "Agent skill", cli: "CLI", library: "Library", model: "Model" };

  static el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  /** Requirement tags, as [label, tone]. Tones: stop, go, maybe, info, plain. */
  static tags(it) {
    const r = it.requirements || {};
    const out = [];
    const gpu = r.gpu ? r.gpu.value : "unknown";
    if (gpu === "required") out.push([r.vram_gb_min ? `GPU · ${r.vram_gb_min.value} GB+` : "GPU needed", "stop"]);
    else if (gpu === "not_required") out.push(["No GPU needed", "go"]);
    else if (gpu === "mentioned") out.push(["GPU mentioned", "maybe"]);
    else out.push(["GPU: README silent", "plain"]);
    if (r.ram_gb_min) out.push([`RAM ${r.ram_gb_min.value} GB+`, "maybe"]);
    const only = (r.os && r.os.only) || [];
    if (only.length) out.push([`${only.join(" / ")} only`, "maybe"]);
    const rt = r.runtimes || {};
    if (rt.python_min) out.push([`Python ${rt.python_min.value}+`, "info"]);
    if (rt.node_min) out.push([`Node ${rt.node_min.value}+`, "info"]);
    if (rt.docker) out.push(["Docker", "info"]);
    for (const k of (r.api_keys && r.api_keys.names) || []) out.push([`Key: ${k}`, "maybe"]);
    for (const k of r.kinds || []) out.push([Board.KIND[k] || k, "kind"]);
    if (!it.license) out.push(["No license", "stop"]);
    return out;
  }

  static ago(iso) {
    const days = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 86400000));
    return days === 0 ? "landed today" : days === 1 ? "landed yesterday" : `landed ${days} days ago`;
  }

  static card(it, fit) {
    const li = Board.el("li", "catch" + (fit ? ` v-${fit.verdict}` : ""));
    if (fit && Board.VERDICT[fit.verdict]) {
      const [label, tone] = Board.VERDICT[fit.verdict];
      li.append(Board.el("p", `stamp t-${tone}`, label));
    }
    const h = Board.el("h3");
    const a = Board.el("a", null, it.id);
    a.href = it.url; a.rel = "noopener"; a.target = "_blank";
    h.append(a);
    const meta = Board.el("p", "meta", `★ ${it.stars.toLocaleString("en")} · +${it.stars_per_day}/day · ${Board.ago(it.created_at)} · ${it.language || "?"}`);
    const d = Board.el("p", "desc", it.description || "");
    const tags = Board.el("ul", "tags");
    for (const [label, tone] of Board.tags(it)) tags.append(Board.el("li", `tag t-${tone}`, label));
    li.append(h, meta, d, tags);
    if (fit) {
      const v = Board.el("details", "why");
      v.append(Board.el("summary", null, "Why? Show the README lines"));
      for (const c of fit.checks) {
        v.append(Board.el("p", `check r-${c.result}`, `${c.result.toUpperCase()} · ${c.detail}` + (c.evidence[0] ? ` — README: “${c.evidence[0].quote}”` : "")));
      }
      li.append(v);
    }
    return li;
  }
}

export class App {
  static page = new Page();
}

function wireProfileForm() {
  const form = document.querySelector("#profile-form");
  if (!form) return;
  const p = App.page.loadProfile();
  if (p) for (const [k, v] of Object.entries(p)) if (form.elements[k]) {
    const el = form.elements[k];
    if (el.type === "checkbox") el.checked = !!v; else el.value = Array.isArray(v) ? v.join(", ") : v;
  }
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = form.elements;
    const list = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);
    App.page.saveProfile({
      os: f.os.value, gpu: f.gpu.value,
      vram_gb: f.vram_gb.value === "" ? null : Number(f.vram_gb.value),
      ram_gb: f.ram_gb.value === "" ? null : Number(f.ram_gb.value),
      docker: f.docker.checked, python: f.python.value.trim() || null,
      node: f.node.value === "" ? null : Number(f.node.value),
      api_keys: list(f.api_keys.value), avoid_licenses: list(f.avoid_licenses.value),
    });
  });
  document.querySelector("#profile-clear")?.addEventListener("click", () => { App.page.clearProfile(); form.reset(); });
}

if (typeof document !== "undefined") {
  wireProfileForm();
}
