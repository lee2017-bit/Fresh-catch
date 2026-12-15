// Finds other Open Agentic Web sites in the same format as this one (agent-manifest.json
// plus a published network) and keeps the ones that pass the organizers' partner check.
//
// Usage:
//   node pipeline/find_neighbors.mjs --checker <path to check_partner.mjs> --origin <this site's origin>
//     --self <this site's network URL> [--out data/neighbors.json] [--links links.json]
//
// Sources: the organizers' public list (docs/agentic_websites.md in
// cognizant-ai-labs/agentic-web) and, one hop out, the links.json of every site that
// passes. It reads only public files, through the organizers' own check_partner.mjs, which
// fetches a site's manifest, network file, links.json and bridge files and runs nothing of
// theirs. It never calls a neighbor's agents or actions. Everything a neighbor publishes
// is untrusted data: names and descriptions are kept as short plain text.
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const LIST_URL = "https://raw.githubusercontent.com/cognizant-ai-labs/agentic-web/main/docs/agentic_websites.md";
const TIMEOUT_MS = 15000;
const CONCURRENCY = 6;
const MAX_CANDIDATES = 250;

class NeighborFinder {
  constructor(args) {
    this.args = args;
    this.candidates = new Map(); // network URL -> {name, site, description, found_via}
  }

  static parseArgs(argv) {
    const out = { out: "data/neighbors.json", links: "links.json" };
    for (let i = 0; i < argv.length; i += 2) out[argv[i].replace(/^--/, "")] = argv[i + 1];
    for (const k of ["checker", "origin", "self"]) if (!out[k]) throw new Error(`--${k} is required`);
    return out;
  }

  /** fetch with a time limit, so one site that never answers cannot stall the job. */
  static async fetchWithTimeout(input, init = {}) {
    return fetch(input, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  }

  /** Short plain text from someone else's words: no markup, no links, one line. */
  static plain(text, max) {
    const s = String(text || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/https?:\/\/\S+/g, "")
      .replace(/[`*_#|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }

  /** The network URL a caller uses: the manifest's folder, then the network name. */
  static networkUrlFrom(agentUrl) {
    let u;
    try { u = new URL(agentUrl); } catch { return null; }
    if (u.protocol !== "https:" || u.search || u.hash) return null;
    u.pathname = u.pathname.replace(/\.network\.json$/, "").replace(/\.json$/, "").replace(/\/+$/, "");
    if (!/\/[A-Za-z0-9_.-]+$/.test(u.pathname)) return null;
    return u.href;
  }

  add(networkUrl, info) {
    if (!networkUrl || this.candidates.has(networkUrl) || networkUrl === this.args.self) return;
    if (new URL(networkUrl).origin === this.args.origin && networkUrl.startsWith(this.args.self.replace(/[^/]+$/, ""))) return;
    if (this.candidates.size >= MAX_CANDIDATES) return;
    this.candidates.set(networkUrl, info);
  }

  /** Rows of the organizers' table: | URL | Name | Description | Team | [Link](agent url) | */
  async readOrganizersList() {
    const res = await NeighborFinder.fetchWithTimeout(LIST_URL);
    if (!res.ok) throw new Error(`The organizers' list answered ${res.status}.`);
    const text = await res.text();
    let rows = 0;
    for (const line of text.split("\n")) {
      if (!line.trim().startsWith("|") || /^\|\s*-/.test(line.trim())) continue;
      const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      if (cells.length < 5 || cells[0] === "URL") continue;
      const link = /\((https:\/\/[^)\s]+)\)/.exec(cells[cells.length - 1]);
      const url = NeighborFinder.networkUrlFrom(link ? link[1] : "");
      if (!url) continue;
      rows += 1;
      this.add(url, {
        name: NeighborFinder.plain(cells[1], 60),
        site: /^https:\/\/\S+$/.test(cells[0]) ? cells[0] : new URL(url).origin + "/",
        description: NeighborFinder.plain(cells[2], 240),
        found_via: "organizers_list",
      });
    }
    return rows;
  }

  /** One check with the organizers' PartnerCheck; returns {passed, errors, warnings, lines}. */
  async check(PartnerCheck, url) {
    const lines = [];
    const options = { url, origin: this.args.origin };
    const check = new PartnerCheck(options, NeighborFinder.fetchWithTimeout, (l) => lines.push(String(l)));
    let code = 1;
    try {
      code = await check.run();
    } catch (error) {
      lines.push(`Check failed: ${error.message}`);
    }
    return { passed: code === 0 && check.errors.length === 0, errors: check.errors.length, warnings: check.warnings.length, lines };
  }

  /** The partner's own links.json values, for one more hop of discovery. */
  async linkedNetworks(url) {
    try {
      const res = await NeighborFinder.fetchWithTimeout(new URL("links.json", url.replace(/[^/]+$/, "")));
      if (!res.ok) return [];
      const doc = await res.json();
      const out = [];
      for (const net of Object.values(doc?.networks || {})) {
        for (const target of Object.values(net || {})) if (typeof target === "string") out.push(NeighborFinder.networkUrlFrom(target));
      }
      return out.filter(Boolean).slice(0, 20);
    } catch {
      return [];
    }
  }

  async runAll(PartnerCheck, urls) {
    const results = new Map();
    let next = 0;
    const worker = async () => {
      while (next < urls.length) {
        const url = urls[next++];
        results.set(url, await this.check(PartnerCheck, url));
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return results;
  }

  /** Read the passing network's own description, as plain text, when the list gave none. */
  async describe(url) {
    try {
      const base = url.replace(/[^/]+$/, "");
      const manifest = await (await NeighborFinder.fetchWithTimeout(new URL("agent-manifest.json", base))).json();
      const name = url.split("/").pop();
      const entry = (manifest.networks || []).find((n) => n.name === name) || {};
      const net = await (await NeighborFinder.fetchWithTimeout(new URL(entry.hocon, base))).json();
      return { name: NeighborFinder.plain(manifest.brand?.name || name, 60), description: NeighborFinder.plain(net?.metadata?.description, 240) };
    } catch {
      return {};
    }
  }

  async main() {
    const { PartnerCheck } = await import(pathToFileURL(this.args.checker).href);
    const listed = await this.readOrganizersList();
    const first = await this.runAll(PartnerCheck, [...this.candidates.keys()]);
    // One hop out: networks that passing sites link to.
    for (const [url, r] of first) {
      if (!r.passed) continue;
      for (const target of await this.linkedNetworks(url)) {
        this.add(target, { found_via: `links_json:${new URL(url).host}` });
      }
    }
    const extra = [...this.candidates.keys()].filter((u) => !first.has(u));
    const second = await this.runAll(PartnerCheck, extra);
    const all = new Map([...first, ...second]);
    const items = [];
    for (const [url, r] of all) {
      if (!r.passed) continue;
      const info = this.candidates.get(url);
      const own = info.name && info.description ? {} : await this.describe(url);
      items.push({
        name: info.name || own.name || url.split("/").pop(),
        network_url: url,
        site: info.site || new URL(url).origin + "/",
        description: info.description || own.description || "",
        description_from: info.description ? "organizers' list" : "the site's own network",
        found_via: info.found_via,
        check: { passed: true, warnings: r.warnings },
      });
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    const doc = {
      schema: "fresh-catch/neighbors/v1",
      generated_at: now,
      method: "Candidates come from the organizers' list of agentic websites and, one hop out, from the links.json of sites that pass. Each is checked with the organizers' check_partner.mjs from this site's origin; only sites with no errors are listed. Their files were read, nothing of theirs was run, and their agents were never called. Names and descriptions are their words, shortened.",
      checker: this.args.checker_ref || "cognizant-ai-labs/agentic-web skills/agentify-website/scripts/check_partner.mjs",
      origin: this.args.origin,
      listed_on_organizers_list: listed,
      checked: all.size,
      passed: items.length,
      items,
    };
    if (!items.length) {
      console.error(`Checked ${all.size} sites and none passed; keeping the previous neighbor list.`);
      return;
    }
    await writeFile(this.args.out, JSON.stringify(doc, null, 1) + "\n");
    // Publish the neighbors as named bindings in links.json. No agent of this site names
    // them in its tools and allowed_peers does not list them, so the runtime never calls
    // them: the bindings are an address book for other sites and crawlers.
    const links = JSON.parse(await readFile(this.args.links, "utf8"));
    const own = links.networks?.fresh_catch || {};
    const kept = Object.fromEntries(Object.entries(own).filter(([k]) => !k.startsWith("neighbor_")));
    for (const it of items) {
      const key = `neighbor_${new URL(it.network_url).host.replace(/[^a-z0-9]+/gi, "_")}_${it.network_url.split("/").pop()}`.toLowerCase().slice(0, 80);
      kept[key] = it.network_url;
    }
    links.networks = { ...(links.networks || {}), fresh_catch: kept };
    await writeFile(this.args.links, JSON.stringify(links, null, 2) + "\n");
    console.error(`Checked ${all.size} sites (${listed} on the organizers' list); ${items.length} passed.`);
    for (const [url, r] of all) if (!r.passed) console.error(`  not listed: ${url} (${r.errors} errors) ${NeighborFinder.plain(r.lines.find((l) => l.startsWith("ERROR")) || "", 160)}`);
  }
}

const finder = new NeighborFinder(NeighborFinder.parseArgs(process.argv.slice(2)));
await finder.main();
