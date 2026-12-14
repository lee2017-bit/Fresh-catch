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
      if (!profile.gpu || profile.gpu === "none") add("gpu", "blocker", "The README expects a GPU and the profile has none.", gpu.evidence);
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
      else add("vram", profile.vram_gb >= need ? "ok" : "blocker", `Needs about ${need} GB of GPU memory; the profile has ${profile.vram_gb} GB.`, r.vram_gb_min.evidence);
    }
    if (r.ram_gb_min && profile.ram_gb != null) {
      const need = r.ram_gb_min.value;
      add("ram", profile.ram_gb >= need ? "ok" : "blocker", `Mentions ${need} GB of RAM; the profile has ${profile.ram_gb} GB.`, r.ram_gb_min.evidence);
    }
    const os = r.os || {};
    if (os.only && os.only.length && profile.os) {
      const q = os.only[0].quote.toLowerCase();
      const fits = q.includes(profile.os === "macos" ? "mac" : profile.os);
      add("os", fits ? "ok" : "blocker", fits ? "Only one OS is supported, and it is the profile's." : "The README limits it to another OS.", os.only);
    }
    const rt = r.runtimes || {};
    if (rt.python_min) {
      if (!profile.python) add("python", "unknown", `Needs Python ${rt.python_min.value} or later; the profile does not say.`, rt.python_min.evidence);
      else add("python", lower(profile.python, rt.python_min.value) ? "blocker" : "ok", `Needs Python ${rt.python_min.value}+; the profile has ${profile.python}.`, rt.python_min.evidence);
    }
    if (rt.node_min) {
      if (profile.node == null) add("node", "unknown", `Needs Node ${rt.node_min.value}+; the profile does not say.`, rt.node_min.evidence);
      else add("node", profile.node < rt.node_min.value ? "blocker" : "ok", `Needs Node ${rt.node_min.value}+; the profile has ${profile.node}.`, rt.node_min.evidence);
    }
    if (rt.docker) {
      add("docker", profile.docker === false ? "unknown" : "ok", profile.docker === false ? "The README uses Docker and the profile has none; another install path may exist." : "The README uses Docker.", rt.docker.evidence);
    }
    const keys = (r.api_keys && r.api_keys.names) || [];
    const missing = keys.filter((k) => !(profile.api_keys || []).includes(k));
    if (missing.length) add("api_keys", "unknown", `Mentions ${missing.join(", ")}, which the profile does not list.`, r.api_keys.evidence);
  }
  if (!repo.license) add("license", "unknown", "No clear license on GitHub.");
  else if ((profile.avoid_licenses || []).includes(repo.license)) add("license", "blocker", `License ${repo.license} is on the owner's avoid list.`);
  for (const f of repo.flags || []) if (f === "star_spike_low_forks") add("popularity", "unknown", "Stars rose very fast with few forks; check the project before trusting it.");
  const worst = checks.reduce((w, c) => Math.max(w, ORDER[c.result]), 0);
  return { id: repo.id, verdict: ["can_use", "check_first", "cannot_use"][worst], checks };
}

/** Short one-line requirement summary for lists. */
export function summarize(repo) {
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
