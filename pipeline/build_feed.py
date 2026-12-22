#!/usr/bin/env python3
"""Build data/feed.json: new, fast-rising GitHub repositories with machine-readable
requirements, each backed by a quote from the repository's README.

Rules only, no LLM, standard library only, so it runs free on a GitHub Actions schedule.
GITHUB_TOKEN is optional: without it the unauthenticated limits apply (search 10/min).
README text is untrusted data: it is quoted as evidence, never executed or followed.
"""
import argparse
import datetime as dt
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.github.com"
RAW = "https://raw.githubusercontent.com"
UA = "fresh-catch-feed/0.1"
README_NAMES = ["README.md", "readme.md", "Readme.md", "README.MD", "README.rst", "README"]


def http_get(url, accept="application/vnd.github+json"):
    headers = {"User-Agent": UA, "Accept": accept}
    token = os.environ.get("GITHUB_TOKEN")
    if token and url.startswith(API):
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def search(days, min_stars, limit):
    since = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=days)).strftime("%Y-%m-%d")
    q = f"created:>{since} stars:>{min_stars} fork:false archived:false"
    url = f"{API}/search/repositories?" + urllib.parse.urlencode(
        {"q": q, "sort": "stars", "order": "desc", "per_page": min(limit + 20, 100)})
    kept = [r for r in json.loads(http_get(url))["items"] if not off_board(r)]
    return kept[:limit]


# Kept off the board: adult or uncensored models, piracy and cheating tools. A short,
# plain list so the editorial choice is easy to see and change.
OFF_BOARD = re.compile(r"\b(uncensored|nsfw|porn|hentai|crack(ed|s)?|keygen|warez|pirat\w*|aimbot|cheats?)\b", re.I)


def off_board(r):
    text = " ".join([r.get("full_name") or "", r.get("description") or "", " ".join(r.get("topics") or [])])
    return bool(OFF_BOARD.search(text))


def fetch_readme(full_name, branch):
    for name in README_NAMES:
        url = f"{RAW}/{full_name}/{branch}/{name}"
        try:
            text = http_get(url, accept="text/plain").decode("utf-8", "replace")
            return url.replace(RAW, "https://github.com").replace(f"/{branch}/", f"/blob/{branch}/", 1), text[:200_000]
        except urllib.error.HTTPError:
            continue
    return None, ""


def clean(line):
    line = re.sub(r"<[^>]+>", " ", line)
    line = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", line)
    line = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", line)
    line = re.sub(r"[`*_>#|]", " ", line)
    return re.sub(r"\s+", " ", line).strip()[:200]


NEGATED = re.compile(r"\b(no|without|zero|not|don't|doesn't)\b[^\n]{0,30}\b(gpu|cuda|nvidia|vram)\b", re.I)


def evidence(lines, url, pattern, flags=re.I, limit=2, skip_negated=False):
    out = []
    rx = re.compile(pattern, flags)
    for i, raw in enumerate(lines):
        if skip_negated and NEGATED.search(raw):
            continue
        if rx.search(raw):
            q = clean(raw)
            if len(q) >= 6:
                out.append({"quote": q, "line": i + 1, "source": f"{url}#L{i + 1}" if url else None})
            if len(out) >= limit:
                break
    return out


def numbers_near(text, unit_rx):
    vals = []
    for m in re.finditer(r"(?P<n>\d{1,3}(?:\.\d)?)\s*(?:GB|G|GiB)\b[^\n,;]{0,12}?" + unit_rx, text, re.I):
        vals.append(float(m.group("n")))
    for m in re.finditer(unit_rx + r"[^\n,;]{0,12}?(?P<n>\d{1,3}(?:\.\d)?)\s*(?:GB|GiB)\b", text, re.I):
        vals.append(float(m.group("n")))
    return [v for v in vals if 0 < v <= 1024]


INSTALL_RX = re.compile(
    r"^\s*(?:\$\s*)?((?:pip3?|uv|uvx|pipx|conda|npm|npx|pnpm|yarn|bun|brew|cargo|go|docker|"
    r"apt(?:-get)?|winget|scoop|nix|curl|wget)\b[^\n]{0,140})$", re.M)


def extract(readme, url):
    lines = readme.splitlines()
    low = readme.lower()
    req = {}

    gpu_need = r"\b(requires?|need(s|ed)?|must have|recommended)\b[^\n]{0,60}\b(gpu|cuda|nvidia|vram)\b|\b(gpu|cuda)\b[^\n]{0,40}\b(required|needed)\b"
    cpu_ok = (r"\b(cpu[- ]only|runs? on (a |the )?cpu|renders? on the cpu|no gpu|zero[- ]gpu|without (a )?gpu|cpu inference|"
              r"gpu (is )?not (needed|required)|does(n'?t| not) (need|require) a gpu)\b")
    gpu_any = r"\b(cuda|vram|rocm|gpu|geforce|radeon)\b"  # "NVIDIA" alone is often a model author
    ev_need, ev_cpu, ev_any = evidence(lines, url, gpu_need, skip_negated=True), evidence(lines, url, cpu_ok), evidence(lines, url, gpu_any)
    if ev_cpu and not ev_need:
        req["gpu"] = {"value": "not_required", "evidence": ev_cpu}
    elif ev_need:
        req["gpu"] = {"value": "required", "evidence": ev_need}
    elif ev_any:
        req["gpu"] = {"value": "mentioned", "evidence": ev_any}
    else:
        req["gpu"] = {"value": "unknown", "evidence": []}
    # A vendor counts only on a line about graphics hardware, so "a model by NVIDIA" or
    # "Apple silicon Mac" (a CPU) does not make a GPU vendor.
    hw = [ln.lower() for ln in lines if re.search(r"\b(gpu|cuda|vram|rtx|geforce|radeon|rx ?\d{3,4}|graphics|rocm|mps|metal)\b", ln, re.I)]
    hw_text = "\n".join(hw)
    vendors = [v for v, rx in (("nvidia", r"\b(cuda|nvidia|rtx|geforce)\b"), ("amd", r"\b(rocm|radeon|amd|rx ?\d{3,4})\b"), ("apple", r"\b(mps|metal)\b"))
               if re.search(rx, hw_text)]
    if vendors:
        req["gpu"]["vendors"] = vendors

    vram = numbers_near(readme, r"\b(vram|gpu memory|graphics memory)\b")
    if vram:
        req["vram_gb_min"] = {"value": min(vram), "evidence": evidence(lines, url, r"\d\s*(GB|GiB)[^\n,;]{0,12}(vram|gpu memory)|(vram|gpu memory)[^\n,;]{0,12}\d\s*(GB|GiB)")}
        if req["gpu"]["value"] != "required":
            # A stated VRAM amount means the README expects a GPU, whatever else it says.
            req["gpu"]["value"] = "required"
            req["gpu"]["evidence"] = req["vram_gb_min"]["evidence"] or req["gpu"]["evidence"]
    ram = numbers_near(readme, r"\b(ram|system memory)\b")
    if ram:
        req["ram_gb_min"] = {"value": min(ram), "evidence": evidence(lines, url, r"\d\s*(GB|GiB)[^\n,;]{0,12}\bram\b|\bram\b[^\n,;]{0,12}\d\s*(GB|GiB)")}

    os_ev = {}
    for name, rx in (("windows", r"\bwindows\b"), ("macos", r"\b(macos|mac os|osx)\b"), ("linux", r"\b(linux|ubuntu)\b")):
        ev = evidence(lines, url, rx, limit=1)
        if ev:
            os_ev[name] = ev
    # OS names are capitalised here on purpose: "the app's windows only" is not Windows.
    only_rx = (r"\b(Windows|macOS|Linux|Ubuntu)(?:-only\b| only(?=\s*(?:[.,;:)!]|$|for now|at the moment|currently)))|\bonly (?:supports?|support|works on|runs on) (?:x86[-_]64 |64-bit |arm64 )?(Windows|macOS|Linux)\b"
               r"|\bis an? (?:64-bit |x86[-_]64 )?(Windows|macOS|Linux) (?:program|binary|app|application)\b")
    # "macOS-only shortcut" is a feature, not a platform limit: the line must talk about support.
    platform_rx = re.compile(r"\b(support(s|ed)?|runs?|works?|available|platforms?|compatible|targets?|program|binary)\b", re.I)
    feature_rx = re.compile(r"\b(feature|button|shortcut|setting|option|mode|menu|hotkey|integration)s?\b", re.I)
    only_lines = [ln for ln in lines if re.search(only_rx, ln) and platform_rx.search(ln) and not feature_rx.search(ln)]
    only = []
    if only_lines:
        i = lines.index(only_lines[0])
        text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>|[`*_>#|]", " ", lines[i])).strip()
        at = re.search(only_rx, text)
        start = max(0, at.start() - 90) if at else 0
        quote = ("…" if start else "") + text[start:start + 200].strip()
        only = [{"quote": quote, "line": i + 1, "source": f"{url}#L{i + 1}" if url else None}]
        for j in range(i + 1, min(i + 4, len(lines))):
            if re.search(r"\b(docker|wsl|virtual machine)\b", lines[j], re.I):
                only.append({"quote": clean(lines[j]), "line": j + 1, "source": f"{url}#L{j + 1}" if url else None})
                break
    req["os"] = {"mentioned": sorted(os_ev), "only": only, "evidence": [e for v in os_ev.values() for e in v][:3]}
    if only:
        m = re.search(only_rx, only_lines[0])
        name = next(g for g in m.groups() if g).lower()
        req["os"]["only_value"] = {"ubuntu": "linux"}.get(name, name)

    rt = {}
    m = re.search(r"python\s*(?:version\s*)?(?:>=|≥|\^|~=)?\s*(3\.\d{1,2})\s*(\+|or (later|higher|newer)|and above)?", low)
    if m:
        rt["python_min"] = {"value": m.group(1), "evidence": evidence(lines, url, r"python\s*(version\s*)?(>=|≥|\^|~=)?\s*3\.\d", limit=1)}
    m = re.search(r"node(?:\.js)?\s*(?:version\s*)?(?:>=|≥|\^|v)?\s*(1[4-9]|2\d)\b", low)
    if m:
        rt["node_min"] = {"value": int(m.group(1)), "evidence": evidence(lines, url, r"node(\.js)?\s*(version\s*)?(>=|≥|\^|v)?\s*(1[4-9]|2\d)\b", limit=1)}
    if re.search(r"docker (run|compose)|docker-compose", low):
        rt["docker"] = {"value": True, "evidence": evidence(lines, url, r"docker (run|compose)|docker-compose", limit=1)}
    req["runtimes"] = rt

    keys = sorted(set(re.findall(r"\b([A-Z][A-Z0-9]+_API_KEY)\b", readme)))
    req["api_keys"] = {"names": keys[:8], "evidence": evidence(lines, url, r"\b[A-Z][A-Z0-9]+_API_KEY\b|\bapi key\b", limit=2)}

    installs = []
    for m in INSTALL_RX.finditer(readme):
        cmd = m.group(1).strip()
        if cmd not in installs and not re.search(r"\b(sudo rm|rm -rf)\b", cmd):
            installs.append(cmd)
        if len(installs) >= 4:
            break
    req["install"] = installs

    kinds = []
    for kind, rx in (("mcp_server", r"\bmcp server\b|model context protocol"), ("agent_skill", r"\bskill\.md\b|agent skills?\b"),
                     ("cli", r"\bcli\b|command[- ]line"), ("library", r"\bpip install|npm i(nstall)?\b|cargo add"),
                     ("model", r"\bweights\b|huggingface\.co/|checkpoint")):
        if re.search(rx, low):
            kinds.append(kind)
    req["kinds"] = kinds
    return req


def build(days, min_stars, limit):
    now = dt.datetime.now(dt.timezone.utc)
    items = []
    for r in search(days, min_stars, limit):
        url, readme = fetch_readme(r["full_name"], r.get("default_branch") or "main")
        created = dt.datetime.fromisoformat(r["created_at"].replace("Z", "+00:00"))
        age_days = max((now - created).total_seconds() / 86400, 0.5)
        flags = []
        if not (r.get("license") or {}).get("spdx_id") or (r.get("license") or {}).get("spdx_id") == "NOASSERTION":
            flags.append("no_clear_license")
        if not readme:
            flags.append("no_readme")
        if r["stargazers_count"] / age_days > 1500 and r.get("forks_count", 0) < r["stargazers_count"] / 200:
            flags.append("star_spike_low_forks")
        items.append({
            "id": r["full_name"],
            "url": r["html_url"],
            "description": (r.get("description") or "")[:300],
            "language": r.get("language"),
            "topics": (r.get("topics") or [])[:10],
            "license": (r.get("license") or {}).get("spdx_id"),
            "stars": r["stargazers_count"],
            "forks": r.get("forks_count", 0),
            "created_at": r["created_at"],
            "pushed_at": r.get("pushed_at"),
            "stars_per_day": round(r["stargazers_count"] / age_days, 1),
            "readme": url,
            "requirements": extract(readme, url) if readme else None,
            "flags": flags,
        })
    return {
        "schema": "fresh-catch/feed/v1",
        "generated_at": now.replace(microsecond=0).isoformat(),
        "window_days": days,
        "min_stars": min_stars,
        "method": "GitHub search API, README rules (no LLM). Each requirement cites README lines; unknown means the README did not say.",
        "items": items,
    }


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--days", type=int, default=21)
    p.add_argument("--min-stars", type=int, default=150)
    p.add_argument("--limit", type=int, default=40)
    p.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "data", "feed.json"))
    a = p.parse_args()
    feed = build(a.days, a.min_stars, a.limit)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(feed, f, ensure_ascii=False, indent=1)
    print(f"wrote {len(feed['items'])} repos to {a.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
