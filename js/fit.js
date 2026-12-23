// Matches one repository's published requirements against an owner's machine profile.
// Pure function, no network: the page, the site actions, the bridge and any visiting
// agent can run it locally, so the owner's machine details never leave their side.

/** JSON Schema of a machine profile, shared by the page, the actions and the bridge. */
export const PROFILE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  description: "The owner's machine, only if the visitor gave it in this chat. Leave it out to use the profile saved on this page.",
  properties: {
    os: { type: "string", enum: ["windows", "macos", "linux"] },
    gpu: { type: "string", enum: ["none", "nvidia", "amd", "apple"] },
    vram_gb: { type: "number", minimum: 0, maximum: 512 },
    ram_gb: { type: "number", minimum: 0, maximum: 4096 },
    docker: { type: "boolean" },
    python: { type: "string", maxLength: 5, description: "Python version, such as 3.12." },
    node: { type: "integer", minimum: 0, maximum: 40 },
    api_keys: { type: "array", items: { type: "string", maxLength: 60, description: "A key name, such as OPENAI_API_KEY. Never a key value." }, maxItems: 20 },
    avoid_licenses: { type: "array", items: { type: "string", maxLength: 40 }, maxItems: 20 },
  },
};

const ORDER = { ok: 0, unknown: 1, blocker: 2 };

function ver(a) {
  return String(a).split(".").map((x) => parseInt(x, 10) || 0);
}

function lower(a, b) {
  const x = ver(a), y = ver(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  }
  return false;
}

/**
 * Check one repository against a profile.
 *
 * :param repo: A feed item from data/feed.json.
 * :param profile: {os, gpu: "none"|"nvidia"|"amd"|"apple", vram_gb, ram_gb, docker,
 *   python, node, api_keys: [names], avoid_licenses: [SPDX ids]}. Every field optional.
 * :return: {id, verdict: "can_use"|"check_first"|"cannot_use", checks: [...]}
 */
export function checkFit(repo, profile = {}) {
  const checks = [];
  const add = (check, result, detail, evidence = []) => checks.push({ check, result, detail, evidence: evidence.slice(0, 2) });
  const r = repo.requirements;
  if (!r) {
    add("readme", "unknown", "No README to read requirements from.");
  } else {
    const gpu = r.gpu || { value: "unknown", evidence: [] };
    const vendors = gpu.vendors || [];
    if (gpu.value === "required") {
      if (!profile.gpu) add("gpu", "unknown", "The README expects a GPU; the profile does not say whether it has one.", gpu.evidence);
      else if (profile.gpu === "none") add("gpu", "blocker", "The README expects a GPU and the profile has none.", gpu.evidence);
      else if (vendors.length && !vendors.includes(profile.gpu)) add("gpu", "unknown", `The README mentions ${vendors.join(", ")} GPUs; the profile has ${profile.gpu}.`, gpu.evidence);
      else add("gpu", "ok", "A GPU is expected and the profile has one.", gpu.evidence);
    } else if (gpu.value === "mentioned" && (!profile.gpu || profile.gpu === "none")) {
      add("gpu", "unknown", "The README mentions GPUs; check whether a CPU is enough.", gpu.evidence);
    } else if (gpu.value === "not_required") {
      add("gpu", "ok", "The README says it runs without a GPU.", gpu.evidence);
    }
    if (r.vram_gb_min) {
      const need = r.vram_gb_min.value;
      if (profile.vram_gb == null) add("vram", "unknown", `Needs about ${need} GB of GPU memory; the profile does not say.`, r.vram_gb_min.evidence);
      else add("vram", profile.vram_gb >= need ? "ok" : gpu.value === "required" ? "blocker" : "unknown", `Needs about ${need} GB of GPU memory; the profile has ${profile.vram_gb} GB.`, r.vram_gb_min.evidence);
    }
    if (r.ram_gb_min && profile.ram_gb != null) {
      const need = r.ram_gb_min.value;
      add("ram", profile.ram_gb >= need ? "ok" : "blocker", `Mentions ${need} GB of RAM; the profile has ${profile.ram_gb} GB.`, r.ram_gb_min.evidence);
    }
    const os = r.os || {};
    if (os.only && os.only.length && profile.os) {
      const q = os.only.map((e) => e.quote).join(" ").toLowerCase();
      const fits = os.only_value ? os.only_value === profile.os : os.only[0].quote.toLowerCase().includes(profile.os === "macos" ? "mac" : profile.os);
      if (fits) add("os", "ok", "Only one OS is supported, and it is the profile's.", os.only);
      else if (/docker|wsl|virtual machine/.test(q)) add("os", "unknown", "The README targets another OS; this one may work through Docker, WSL or a VM.", os.only);
      else add("os", "blocker", "The README limits it to another OS.", os.only);
    }
    const rt = r.runtimes || {};
    if (rt.python_min) {
      if (!profile.python) add("python", "unknown", `Needs Python ${rt.python_min.value} or later; the profile does not say.`, rt.python_min.evidence);
      // A runtime is something the owner can install, and READMEs often ask for it only to
      // build from source, so an older one means "check first", never "cannot use".
      else add("python", lower(profile.python, rt.python_min.value) ? "unknown" : "ok", lower(profile.python, rt.python_min.value) ? `Mentions Python ${rt.python_min.value}+ (maybe only to build from source); the profile has ${profile.python}.` : `Needs Python ${rt.python_min.value}+; the profile has ${profile.python}.`, rt.python_min.evidence);
    }
    if (rt.node_min) {
      if (profile.node == null) add("node", "unknown", `Needs Node ${rt.node_min.value}+; the profile does not say.`, rt.node_min.evidence);
      else add("node", profile.node < rt.node_min.value ? "unknown" : "ok", profile.node < rt.node_min.value ? `Mentions Node ${rt.node_min.value}+ (maybe only to build from source); the profile has ${profile.node}.` : `Needs Node ${rt.node_min.value}+; the profile has ${profile.node}.`, rt.node_min.evidence);
    }
    if (rt.docker) {
      add("docker", profile.docker === false ? "unknown" : "ok", profile.docker === false ? "The README uses Docker and the profile has none; another install path may exist." : "The README uses Docker.", rt.docker.evidence);
    }
    const keys = repo.access ? [] : (r.api_keys && r.api_keys.names) || [];
    const missing = keys.filter((k) => !(profile.api_keys || []).includes(k));
    if (missing.length) add("api_keys", "unknown", `Mentions ${missing.join(", ")}, which the profile does not list.`, r.api_keys.evidence);
  }
  if (repo.access) accessChecks(repo, profile, add);
  const lic = String(repo.license || "").trim().toLowerCase();
  const avoid = (profile.avoid_licenses || []).map((a) => String(a).trim().toLowerCase()).filter(Boolean);
  if (!lic || lic === "noassertion") add("license", "unknown", repo.license_note ? `License terms are in the skill's own note: “${repo.license_note}”` : "No clear license on GitHub.");
  else if (avoid.some((a) => lic === a || lic.startsWith(`${a}-`))) add("license", "blocker", `License ${repo.license} is on the owner's avoid list.`);
  for (const f of repo.flags || []) if (f === "star_spike_low_forks") add("popularity", "unknown", "Stars rose very fast with few forks; check the project before trusting it.");
  if (!checks.length) add("coverage", "unknown", "The README states nothing this board can check against your machine. Silence is not proof that it runs.");
  const worst = checks.reduce((w, c) => Math.max(w, ORDER[c.result]), 0);
  return { id: repo.id, verdict: ["can_use", "check_first", "cannot_use"][worst], checks };
}

/**
 * Checks for an API or an agent skill from data/tools.json: the key it needs and the
 * runtime its install path uses. A missing key is "check first", not a blocker: the
 * owner can often sign up, and the quotes say what the source said about that.
 */
function accessChecks(item, profile, add) {
  const a = item.access;
  const key = a.key || { value: "unknown", names: [], evidence: [] };
  const have = profile.api_keys || [];
  const names = key.names || [];
  const keyless = a.keyless && a.keyless.value === "mentioned";
  if (key.value === "required") {
    const held = names.filter((n) => have.includes(n));
    if (held.length) add("key", "ok", `Needs a key (${held.join(", ")}), and the profile lists it.`, key.evidence);
    else add("key", "unknown", `Needs a key${names.length ? ` (${names.join(", ")})` : ""} that the profile does not list.${a.signup && a.signup.value === "mentioned" ? " The source mentions signing up for one." : ""}`, key.evidence.length ? key.evidence : (a.signup || {}).evidence || []);
  } else if (key.value === "optional") {
    add("key", "ok", "A key is optional; it unlocks more.", key.evidence);
  } else if (keyless) {
    add("key", "ok", "The source says it works without a key.", a.keyless.evidence);
  } else if (key.value === "none_declared") {
    add("key", "unknown", "The registry declares no key; the source does not say whether it works without one.", []);
  } else if (names.length) {
    add("key", "unknown", `Mentions ${names.join(", ")}, which the profile may not have.`, key.evidence);
  }
  const rt = { ...(item.runtimes_from_registry || {}) };
  for (const u of item.uses || []) rt[u] = true;
  const pinned = (item.requirements && item.requirements.runtimes) || {};
  if (rt.node && !pinned.node_min && profile.node == null) add("node", "unknown", "Its install path uses Node; the profile does not say whether Node is installed.");
  if (rt.python && !pinned.python_min && !profile.python) add("python", "unknown", "It uses Python; the profile does not say whether Python is installed.");
  if (rt.docker && !pinned.docker && profile.docker === false) add("docker", "unknown", "Its install path uses Docker and the profile has none; another path may exist.");
}

/** Short one-line requirement summary for lists. */
export function summarize(repo) {
  if (repo.access) return summarizeAccess(repo);
  const r = repo.requirements;
  if (!r) return "no README";
  const parts = [`GPU: ${r.gpu ? r.gpu.value : "unknown"}`];
  if (r.vram_gb_min) parts.push(`VRAM ≥ ${r.vram_gb_min.value} GB`);
  if (r.runtimes && r.runtimes.python_min) parts.push(`Python ${r.runtimes.python_min.value}+`);
  if (r.runtimes && r.runtimes.node_min) parts.push(`Node ${r.runtimes.node_min.value}+`);
  if (r.runtimes && r.runtimes.docker) parts.push("Docker");
  if (r.api_keys && r.api_keys.names.length) parts.push(`keys: ${r.api_keys.names.join(", ")}`);
  return parts.join(" · ");
}

/** One-line summary for an API or a skill: key, keyless, free tier, sign-up, limits, runtimes. */
export function summarizeAccess(item) {
  const a = item.access || {};
  const key = a.key || {};
  const parts = [`key: ${key.value || "unknown"}${key.names && key.names.length ? ` (${key.names.join(", ")})` : ""}`];
  for (const [k, label] of [["keyless", "works without a key"], ["free_tier", "free tier"], ["paid", "paid plans"], ["signup", "sign-up"], ["rate_limit", "rate limits"]]) {
    if (a[k] && a[k].value === "mentioned") parts.push(`${label}: mentioned`);
  }
  const rt = Object.keys({ ...(item.runtimes_from_registry || {}), ...Object.fromEntries((item.uses || []).map((u) => [u, true])) });
  if (rt.length) parts.push(`uses ${rt.join(", ")}`);
  return parts.join(" · ");
}
