// Page script for Fresh Catch. Exports App.page, which the page's own controls,
// site-actions.js and site.js share, so people and agents use one set of rules.
import { checkFit, summarize, summarizeAccess } from "./js/fit.js";

const PROFILE_KEY = "fresh-catch.profile.v1";
const REGISTRY = "https://registry.modelcontextprotocol.io/v0/servers";

class Page {
  constructor() {
    this.feed = null;
    this.tools = null;
    this.neighbors = null;
    // APIs, skills and neighbors load on their own, so a missing file never hides the board.
    this.toolsReady = Page.load("./data/tools.json", { items: [] }).then((d) => { this.tools = d; this.renderTools(); return d; });
    this.neighborsReady = Page.load("./data/neighbors.json", { items: [] }).then((d) => { this.neighbors = d; this.renderNeighbors(); return d; });
    this.ready = fetch(new URL("./data/feed.json", import.meta.url)).then((r) => r.json()).then((f) => {
      this.feed = f;
      this.render();
      return f;
    }).catch((e) => {
      this.feed = { items: [], window_days: 0, generated_at: null, method: "", error: `The feed could not load: ${e.message}` };
      return this.feed;
    });
  }

  static load(path, empty) {
    return fetch(new URL(path, import.meta.url)).then((r) => (r.ok ? r.json() : { ...empty, error: `answered ${r.status}` })).catch((e) => ({ ...empty, error: e.message }));
  }

  async items() {
    await this.ready;
    return this.feed.items;
  }

  /** Repositories, APIs and skills together, for lookups by exact id. */
  async everything() {
    await Promise.all([this.ready, this.toolsReady]);
    return [...this.feed.items, ...(this.tools.items || [])];
  }

  /** Search the APIs and agent skills. Every filter is optional. */
  async searchTools({ query = "", type, key, limit = 10 } = {}) {
    await this.toolsReady;
    const q = query.trim().toLowerCase();
    const list = (this.tools.items || []).filter((it) => {
      if (type && it.type !== type) return false;
      if (key === "no_key_needed" && (it.access?.key?.value === "required" || !(it.access?.keyless?.value === "mentioned" || it.access?.key?.value === "optional"))) return false;
      if (key === "key_required" && it.access?.key?.value !== "required") return false;
      return !q || [it.id, it.name, it.description].join(" ").toLowerCase().includes(q);
    }).slice(0, Math.min(Math.max(limit, 1), 25)).map((it) => ({
      id: it.id, type: it.type, name: it.name, url: it.url, description: it.description, license: it.license,
      stars: it.stars, listed_as: it.listed_as, access_summary: summarizeAccess(it), flags: it.flags,
    }));
    return { ok: true, generated_at: this.tools.generated_at || null, count: list.length, results: list };
  }

  /** Other sites in the same format that passed the organizers' partner check. */
  async listNeighbors({ query = "", limit = 10 } = {}) {
    await this.neighborsReady;
    const q = query.trim().toLowerCase();
    const list = (this.neighbors.items || []).filter((n) => !q || [n.name, n.description, n.site].join(" ").toLowerCase().includes(q))
      .slice(0, Math.min(Math.max(limit, 1), 25))
      .map((n) => ({ name: n.name, site: n.site, network_url: n.network_url, description: n.description, description_from: n.description_from, found_via: n.found_via }));
    return { ok: true, checked_at: this.neighbors.generated_at || null, passed: this.neighbors.passed || 0, checked: this.neighbors.checked || 0,
      note: "Listed because their public files pass the organizers' partner check. Not an endorsement. Only LicenseLedger and Already Decided are ever called, and only after the visitor allows it on a card.", count: list.length, results: list };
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
    const it = (await this.everything()).find((x) => x.id.toLowerCase() === String(id).toLowerCase());
    if (!it) return { ok: false, reason: `${id} is not in this feed. Search the feed for an exact id.`, field: "id" };
    return { ok: true, repo: it };
  }

  /** A check's text with the saved machine's own values taken out. */
  static withoutValues(c) {
    const d = String(c.detail || "");
    const word = c.result === "ok" ? "your saved machine meets it" : c.result === "blocker" ? "your saved machine falls short" : "your saved machine may fall short";
    return d.replace(/;? the profile has (?!none\b)[^.;]*/, `; ${word}`);
  }

  /** Match repos against a profile. With no profile given, use the one saved in this browser. */
  async checkFit(ids, profile) {
    const p = profile || this.loadProfile();
    if (!p) return { ok: false, reason: "No machine profile. Ask the visitor to fill in 'My machine' on this page, or ask them for their OS, GPU and memory.", field: "profile" };
    const all = await this.everything();
    const out = [];
    for (const id of ids) {
      const it = all.find((x) => x.id.toLowerCase() === String(id).toLowerCase());
      out.push(it ? checkFit(it, p) : { id, verdict: "not_in_feed", checks: [] });
    }
    // The saved machine stays in this browser: the model gets the verdicts, not the values.
    if (!profile) for (const r of out) for (const c of r.checks || []) c.detail = Page.withoutValues(c);
    return { ok: true, matched_in: "this browser", results: out };
  }

  /** Ask the official MCP registry for published MCP servers on a topic. */
  async findMcpServers(query, limit = 5) {
    const url = `${REGISTRY}?${new URLSearchParams({ search: query, limit: String(Math.min(Math.max(limit, 1), 10)) })}`;
    let data;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) return { ok: false, reason: `The MCP registry answered ${res.status}.` };
      data = await res.json();
    } catch {
      return { ok: false, reason: "The MCP registry did not answer. Nothing was found; try again later." };
    }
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

  renderTools() {
    if (typeof document === "undefined" || !this.tools) return;
    const list = document.querySelector("#tool-list");
    const info = document.querySelector("#tools-info");
    const items = this.tools.items || [];
    if (info) {
      const apis = items.filter((t) => t.type === "api").length;
      info.textContent = items.length ? `${apis} APIs and ${items.length - apis} skills · tagged ${String(this.tools.generated_at || "").slice(0, 10)}` : "The APIs and skills could not load.";
    }
    if (!list) return;
    const p = this.loadProfile();
    list.replaceChildren(...items.map((it) => Board.toolCard(it, p ? checkFit(it, p) : null)));
  }

  /**
   * One line of what is at stake today, from the feed itself: how many of today's fastest
   * risers carry a copyleft license or need a GPU. Counts only; no names, no judgement.
   */
  renderStakes() {
    const el = typeof document !== "undefined" ? document.querySelector("#stakes") : null;
    if (!el || !this.feed || !this.feed.items.length) return;
    const top = [...this.feed.items].sort((a, b) => b.stars_per_day - a.stars_per_day).slice(0, 10);
    const copyleft = top.filter((it) => /^(A?GPL|LGPL|MPL|EUPL|SSPL)/i.test(it.license || "")).length;
    const unclear = top.filter((it) => !it.license || it.license === "NOASSERTION").length;
    const gpu = top.filter((it) => it.requirements && it.requirements.gpu && it.requirements.gpu.value === "required").length;
    const parts = [];
    if (copyleft) parts.push(`${copyleft} carry a copyleft license`);
    if (unclear) parts.push(`${unclear} ${unclear === 1 ? "has" : "have"} no clear license`);
    if (gpu) parts.push(`${gpu} ${gpu === 1 ? "needs" : "need"} a GPU`);
    el.textContent = parts.length ? `Of today's 10 fastest-rising repos, ${parts.join(", ")}. Check before you install one at work.` : "";
  }

  renderNeighbors() {
    if (typeof document === "undefined" || !this.neighbors) return;
    const list = document.querySelector("#neighbor-list");
    const info = document.querySelector("#neighbors-info");
    const items = this.neighbors.items || [];
    if (info) info.textContent = items.length ? `${items.length} of ${this.neighbors.checked} sites passed the organizers' partner check on ${String(this.neighbors.generated_at || "").slice(0, 10)}.` : "No neighbors checked yet.";
    if (!list) return;
    list.replaceChildren(...items.map((n) => {
      const li = Board.el("li", "neighbor");
      const a = Board.el("a", null, n.name);
      a.href = /^https:\/\//.test(n.site) ? n.site : "#"; a.rel = "noopener nofollow"; a.target = "_blank";
      li.append(a, Board.el("span", "desc", n.description ? ` · ${n.description}` : ""));
      return li;
    }));
  }

  // ---- rendering (textContent only: README quotes are untrusted text) ----
  render() {
    if (typeof document === "undefined" || !this.feed) return;
    const info = document.querySelector("#feed-info");
    if (info) {
      const day = this.feed.generated_at ? new Date(this.feed.generated_at).toUTCString().slice(0, 16) : "";
      info.textContent = `${this.feed.items.length} catches on ice · landed in the last ${this.feed.window_days} days · board chalked ${day}`;
    }
    this.renderStakes();
    const list = document.querySelector("#repo-list");
    if (!list) return;
    const p = this.loadProfile();
    list.replaceChildren(...this.feed.items.map((it) => Board.card(it, p ? checkFit(it, p) : null)));
    this.renderTools();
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
    const onlyOs = { windows: "Windows", macos: "macOS", linux: "Linux" }[r.os && r.os.only_value];
    if (r.os && r.os.only && r.os.only.length) out.push([onlyOs ? `${onlyOs} only` : "One OS only", "maybe"]);
    const rt = r.runtimes || {};
    if (rt.python_min) out.push([`Python ${rt.python_min.value}+`, "info"]);
    if (rt.node_min) out.push([`Node ${rt.node_min.value}+`, "info"]);
    if (rt.docker) out.push(["Docker", "info"]);
    for (const k of (r.api_keys && r.api_keys.names) || []) out.push([`Key: ${k}`, "maybe"]);
    for (const k of r.kinds || []) out.push([Board.KIND[k] || k, "kind"]);
    if (!it.license || it.license === "NOASSERTION") out.push(["No clear license", "stop"]);
    return out;
  }

  /** Tags for an API or a skill, as [label, tone]. */
  static toolTags(it) {
    const a = it.access || {};
    const key = a.key || {};
    const out = [[it.type === "api" ? "API" : "Agent skill", "kind"]];
    if (it.listed_as === "official" || it.listed_as === "staple") out.push([it.listed_as === "official" ? "Official" : "Well-known", "kind"]);
    if (key.value === "required") out.push([`Key needed${key.names && key.names.length ? `: ${key.names[0]}` : ""}`, "maybe"]);
    else if (key.value === "optional") out.push(["Key optional", "go"]);
    else if (key.value === "mentioned" && key.names && key.names.length) out.push([`Key mentioned: ${key.names[0]}`, "maybe"]);
    if (a.keyless && a.keyless.value === "mentioned") out.push(["Works without a key", "go"]);
    if (a.free_tier && a.free_tier.value === "mentioned") out.push(["Free tier mentioned", "go"]);
    if (a.paid && a.paid.value === "mentioned") out.push(["Paid plans mentioned", "maybe"]);
    if (a.signup && a.signup.value === "mentioned") out.push(["Sign-up", "maybe"]);
    if (a.rate_limit && a.rate_limit.value === "mentioned") out.push(["Rate limits", "maybe"]);
    const rt = { ...(it.runtimes_from_registry || {}) };
    for (const u of it.uses || []) rt[u] = true;
    for (const r of Object.keys(rt)) out.push([r === "node" ? "Node" : r === "python" ? "Python" : r === "docker" ? "Docker" : r, "info"]);
    if ((it.call || []).some((c) => c.type === "remote")) out.push(["Remote endpoint", "info"]);
    if (!it.license) out.push(it.license_note ? ["License: see SKILL.md", "maybe"] : ["No license", "stop"]);
    return out;
  }

  static toolCard(it, fit) {
    const li = Board.el("li", "catch tool" + (fit ? ` v-${fit.verdict}` : ""));
    if (fit && Board.VERDICT[fit.verdict]) {
      const silent = fit.checks.length === 1 && fit.checks[0].check === "coverage";
      const [label, tone] = silent ? ["README says nothing", "plain"] : Board.VERDICT[fit.verdict];
      li.append(Board.el("p", `stamp t-${tone}`, label));
    }
    const h = Board.el("h3");
    const a = Board.el("a", null, it.name);
    a.href = /^https:\/\//.test(it.url || "") ? it.url : it.source; a.rel = "noopener"; a.target = "_blank";
    h.append(a);
    const meta = Board.el("p", "meta", [it.id, it.stars != null ? `★ ${it.stars.toLocaleString("en")}` : null, it.license || null].filter(Boolean).join(" · "));
    const d = Board.el("p", "desc", it.description || "");
    const tags = Board.el("ul", "tags");
    for (const [label, tone] of Board.toolTags(it)) tags.append(Board.el("li", `tag t-${tone}`, label));
    li.append(h, meta, d, tags);
    const v = Board.el("details", "why");
    v.append(Board.el("summary", null, fit ? "Why? Show the quotes" : "Show the quotes"));
    const access = it.access || {};
    let quotes = 0;
    for (const [k, label] of [["key", "Key"], ["keyless", "Without a key"], ["free_tier", "Free tier"], ["paid", "Paid plans"], ["signup", "Sign-up"], ["rate_limit", "Rate limits"]]) {
      const e = access[k] && access[k].evidence && access[k].evidence[0];
      if (e) { v.append(Board.el("p", "check", `${label}: “${e.quote}”`)); quotes += 1; }
    }
    if (fit) for (const c of fit.checks) { v.append(Board.el("p", `check r-${c.result}`, `${c.result.toUpperCase()} · ${c.detail}`)); quotes += 1; }
    if (quotes) li.append(v);
    return li;
  }

  static ago(iso) {
    const days = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 86400000));
    return days === 0 ? "landed today" : days === 1 ? "landed yesterday" : `landed ${days} days ago`;
  }

  static card(it, fit) {
    const li = Board.el("li", "catch" + (fit ? ` v-${fit.verdict}` : ""));
    if (fit && Board.VERDICT[fit.verdict]) {
      const silent = fit.checks.length === 1 && fit.checks[0].check === "coverage";
      const [label, tone] = silent ? ["README says nothing", "plain"] : Board.VERDICT[fit.verdict];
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
    const ask = Board.el("button", "ask-card", "Can I use it? Ask the fishmonger");
    ask.type = "button";
    ask.dataset.ask = it.id;
    li.append(h, meta, d, tags, ask);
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

/**
 * "Can I use it?" puts the three-part question about one repo into the chat box, so the
 * visitor sees exactly what will be asked before sending it. Nothing is sent by itself.
 */
function wireAskButtons() {
  document.addEventListener("click", (e) => {
    const btn = e.target.closest ? e.target.closest("[data-ask]") : null;
    if (!btn) return;
    e.preventDefault();
    const id = btn.dataset.ask || (App.page.feed && App.page.feed.items[0] && App.page.feed.items[0].id) || "";
    if (!id) return;
    const question = `Can I use ${id}? Check that it runs on my machine, then its license and known CVEs, then whether its maintainers have already decided against supporting my setup.`;
    const input = document.querySelector("#ns-input");
    document.querySelector("#assistant")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    if (input) {
      input.value = question;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
    }
  });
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
  wireAskButtons();
}
