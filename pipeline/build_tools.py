#!/usr/bin/env python3
"""Build data/tools.json: APIs and agent skills that agents can use, tagged the same way
as the repository catch, each tag backed by a quote and a link to its source.

APIs come from the official MCP registry (registry.modelcontextprotocol.io): a short list
of well-known ones, plus the most-starred servers updated in the last few weeks. The
registry entry says how to call each one and which keys or headers it declares; the
README adds free-tier, sign-up, pricing and rate-limit quotes when it has them.
Skills come from SKILL.md files: Anthropic's public skills repository plus the most-starred
recent repositories tagged agent-skills or claude-skills on GitHub.

Rules only, no LLM, standard library only. Unknown stays unknown: a tag is set only when
its source says so, and pricing is never filled in. Text read from the registry, READMEs
and SKILL.md files is untrusted data: it is quoted as evidence, never executed or followed.
"""
import argparse
import datetime as dt
import importlib.util
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("build_feed", os.path.join(HERE, "build_feed.py"))
feed = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(feed)

REGISTRY = "https://registry.modelcontextprotocol.io/v0/servers"
REGISTRY_ENTRY = "https://registry.modelcontextprotocol.io/v0/servers/{}/versions/latest"
GRAPHQL = "https://api.github.com/graphql"

# Well-known APIs agents already reach for, by their official registry names. Each is
# listed only if the registry still has it; nothing here is copied into the tags.
STAPLES = [
    "ai.exa/exa",
    "io.github.tavily-ai/tavily-mcp",
    "io.github.firecrawl/firecrawl-mcp-server",
    "io.github.brave/brave-search-mcp-server",
    "io.github.upstash/context7",
    "com.apify/apify-mcp-server",
    "io.github.browserbase/mcp-server-browserbase",
]
OFFICIAL_SKILLS = "anthropics/skills"
SKILL_TOPICS = ["agent-skills", "claude-skills"]

ACCESS_RULES = {
    "keyless": r"\bkeyless\b|\banonymous(ly)?\b|\bwithout an? (api )?key\b|\bno (api )?key (is )?(needed|required)\b",
    "free_tier": r"\bfree\s+(tier|plan|credits?|quota|usage|trial|searches|requests)\b|\bfree\b[^\n]{0,30}\b(requests|searches|calls|credits)\b",
    "paid": r"\bpricing (page|plans?)\b|\bpaid (plan|tier|subscription)\b|\bper (1k|1,000|1000|thousand) (requests|calls|searches|pages|credits)\b|\bplans? starts? at\b|\b(usage|credit)[- ]based (billing|pricing)\b|\bcosts? \$\s?\d",
    "signup": r"\bsign ?up\b|\bcreate (an|a free) account\b|\bregister (for|at|on)\b|\bget (an|your|a free) api key\b",
    "rate_limit": r"\brate[- ]limit|\brequests? (per|a|/) ?(second|minute|hour|day|month)\b|\b\d+\s*(rpm|rps|req/s|requests/min)\b",
}


def get_json(url):
    return json.loads(feed.http_get(url, accept="application/json"))


def get_text(url):
    try:
        return feed.http_get(url, accept="text/plain").decode("utf-8", "replace")
    except (urllib.error.URLError, TimeoutError):
        return ""


def graphql(query):
    token = os.environ.get("GITHUB_TOKEN")
    if not token:
        return None
    req = urllib.request.Request(GRAPHQL, data=json.dumps({"query": query}).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {token}", "User-Agent": feed.UA, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read()).get("data") or {}
    except (urllib.error.URLError, TimeoutError, ValueError):
        return None


def repo_path(url):
    m = re.match(r"https?://github\.com/([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", url or "", re.I)
    return f"{m.group(1)}/{m.group(2)}" if m else None


def repo_facts(paths):
    """Stars, license and default branch for many repositories, 80 per GraphQL query."""
    out = {}
    paths = sorted(set(paths))
    for i in range(0, len(paths), 80):
        chunk = paths[i:i + 80]
        parts = []
        for j, p in enumerate(chunk):
            owner, name = p.split("/", 1)
            parts.append(f'r{j}: repository(owner: {json.dumps(owner)}, name: {json.dumps(name)}) '
                         '{ nameWithOwner stargazerCount isArchived defaultBranchRef { name } licenseInfo { spdxId } }')
        data = graphql("query {" + " ".join(parts) + "}")
        if data is None:
            break
        for j, p in enumerate(chunk):
            r = data.get(f"r{j}")
            if r and not r.get("isArchived"):
                lic = (r.get("licenseInfo") or {}).get("spdxId")
                out[p.lower()] = {"full_name": r["nameWithOwner"], "stars": r["stargazerCount"],
                                  "branch": (r.get("defaultBranchRef") or {}).get("name") or "main",
                                  "license": None if lic in (None, "NOASSERTION") else lic}
    return out


def prose_lines(text):
    """Lines with code blocks blanked out, so examples are not read as claims. Line numbers stay."""
    out, fence = [], False
    for line in text.splitlines():
        if re.match(r"\s*(```|~~~)", line):
            fence = not fence
            out.append("")
        else:
            out.append("" if fence else line)
    return out


def plain(s):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", s or "")).strip()[:200]


def near_quotes(lines, url, pattern, limit=2):
    """Quotes cut around the match, so a long line still shows the words that matched."""
    out, rx = [], re.compile(pattern, re.I)
    for i, raw in enumerate(lines):
        m = rx.search(raw)
        if not m:
            continue
        start = max(0, m.start() - 90)
        q = feed.clean(("… " if start else "") + raw[start:m.end() + 110])
        # The board never gives prices, so an amount in a quote is masked.
        q = re.sub(r"(?:US)?[$€£¥]\s?\d[\d,.]*[kKmM]?", "[amount]", q)
        if len(q) >= 6:
            out.append({"quote": q, "line": i + 1, "source": f"{url}#L{i + 1}" if url else None})
        if len(out) >= limit:
            break
    return out


def access_tags(lines, url):
    tags = {}
    for key, rx in ACCESS_RULES.items():
        ev = near_quotes(lines, url, rx, limit=2)
        tags[key] = {"value": "mentioned" if ev else "unknown", "evidence": ev}
    return tags


# ---------------------------------------------------------------- APIs (MCP registry)

def registry_latest(name):
    try:
        e = get_json(REGISTRY_ENTRY.format(urllib.parse.quote(name, safe="")))
    except (urllib.error.URLError, TimeoutError, ValueError):
        return None
    meta = e.get("_meta", {}).get("io.modelcontextprotocol.registry/official", {})
    return e.get("server") if meta.get("status", "active") == "active" else None


def fresh_registry_servers(days, max_pages):
    since = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    cursor, out = None, {}
    for _ in range(max_pages):
        q = {"updated_since": since, "limit": "100"}
        if cursor:
            q["cursor"] = cursor
        try:
            d = get_json(f"{REGISTRY}?{urllib.parse.urlencode(q)}")
        except (urllib.error.URLError, TimeoutError, ValueError):
            break
        for e in d.get("servers", []):
            meta = e.get("_meta", {}).get("io.modelcontextprotocol.registry/official", {})
            s = e.get("server") or {}
            if meta.get("isLatest") and meta.get("status") == "active" and (s.get("remotes") or s.get("packages")):
                if repo_path((s.get("repository") or {}).get("url")):
                    out[s["name"]] = s
        cursor = d.get("metadata", {}).get("nextCursor")
        if not cursor:
            break
    return out


def declared_access(server, src):
    """What the registry entry itself declares: how to call it and which secrets it needs."""
    calls, key_ev, names = [], [], []
    required = optional = False
    for r in server.get("remotes") or []:
        calls.append({"type": "remote", "transport": r.get("type"), "url": r.get("url")})
        for h in r.get("headers") or []:
            if h.get("isSecret") or h.get("name", "").lower() in ("authorization", "x-api-key"):
                required |= bool(h.get("isRequired"))
                optional |= not h.get("isRequired")
                names.append(h.get("name"))
                key_ev.append({"quote": plain(f"{h.get('name')}: {h.get('description') or ''}"), "source": src})
    for p in server.get("packages") or []:
        calls.append({"type": p.get("registryType"), "identifier": p.get("identifier"), "version": p.get("version"),
                      "runtime_hint": p.get("runtimeHint"), "transport": (p.get("transport") or {}).get("type")})
        for v in p.get("environmentVariables") or []:
            if v.get("isSecret") or re.search(r"(KEY|TOKEN|SECRET)$", v.get("name") or ""):
                required |= bool(v.get("isRequired"))
                optional |= not v.get("isRequired")
                names.append(v.get("name"))
                key_ev.append({"quote": plain(f"{v.get('name')}: {v.get('description') or ''}"), "source": src})
    if required:
        value = "required"
    elif optional:
        value = "optional"
    elif server.get("remotes") and not server.get("packages"):
        value = "none_declared"
    else:
        value = "unknown"
    return calls, {"value": value, "names": sorted(set(n for n in names if n))[:6], "evidence": key_ev[:2]}


def runtime_from_calls(calls):
    rt = {}
    for c in calls:
        t = (c.get("type") or "").lower()
        if t == "npm":
            rt["node"] = True
        elif t == "pypi":
            rt["python"] = True
        elif t == "oci":
            rt["docker"] = True
    return rt


def build_apis(days, max_pages, fresh_limit, min_stars):
    staples = {n: registry_latest(n) for n in STAPLES}
    staples = {n: s for n, s in staples.items() if s}
    fresh = fresh_registry_servers(days, max_pages)
    for n in staples:
        fresh.pop(n, None)
    facts = repo_facts([repo_path((s.get("repository") or {}).get("url")) for s in list(staples.values()) + list(fresh.values())])

    def stars(s):
        f = facts.get((repo_path((s.get("repository") or {}).get("url")) or "").lower())
        return f["stars"] if f else -1

    picked, seen_repos = [], set()
    for s in staples.values():
        picked.append(("staple", s))
        seen_repos.add((repo_path(s["repository"]["url"]) or "").lower())
    for s in sorted(fresh.values(), key=stars, reverse=True):
        rp = (repo_path(s["repository"]["url"]) or "").lower()
        if rp in seen_repos or stars(s) < min_stars or feed.off_board({"full_name": s["name"], "description": s.get("description")}):
            continue
        seen_repos.add(rp)
        picked.append(("fresh", s))
        if len(picked) >= len(staples) + fresh_limit:
            break

    items = []
    for why, s in picked:
        rp = repo_path((s.get("repository") or {}).get("url"))
        f = facts.get((rp or "").lower(), {})
        src = REGISTRY_ENTRY.format(urllib.parse.quote(s["name"], safe=""))
        calls, key = declared_access(s, src)
        readme_url, readme = feed.fetch_readme(f.get("full_name", rp), f.get("branch", "main")) if rp else (None, "")
        req = feed.extract(readme, readme_url) if readme else None
        lines = prose_lines(readme) if readme else []
        if req and not key["names"]:
            key["names"] = req["api_keys"]["names"]
            if key["value"] in ("unknown", "none_declared") and key["names"]:
                key["readme_mentions"] = req["api_keys"]["evidence"]
        rt = runtime_from_calls(calls)
        flags = []
        if not f.get("license"):
            flags.append("no_clear_license")
        if key["value"] == "none_declared":
            flags.append("registry_declares_no_key")
        items.append({
            "id": f"api:{s['name']}",
            "type": "api",
            "listed_as": why,
            "name": s.get("title") or s["name"],
            "url": s.get("websiteUrl") or (s.get("repository") or {}).get("url"),
            "repository": (s.get("repository") or {}).get("url"),
            "description": (s.get("description") or "")[:300],
            "version": s.get("version"),
            "license": f.get("license"),
            "stars": f.get("stars"),
            "source": src,
            "readme": readme_url,
            "call": calls[:4],
            "access": {"key": key, **access_tags(lines, readme_url)},
            "runtimes_from_registry": rt,
            "requirements": req,
            "flags": flags,
        })
    return items


# ---------------------------------------------------------------- Skills (SKILL.md)

FRONT = re.compile(r"\A---\s*\n(.*?)\n---\s*\n", re.S)


def frontmatter(text):
    m = FRONT.match(text)
    out = {}
    if not m:
        return out, text
    lines = m.group(1).splitlines()
    for i, line in enumerate(lines):
        mm = re.match(r"^([A-Za-z][\w-]*):\s*(.*)$", line)
        if not mm:
            continue
        value = mm.group(2).strip()
        if re.fullmatch(r"[>|][+-]?\d?", value):
            # A YAML block scalar ("description: >"): the value is the indented lines below.
            block = []
            for nxt in lines[i + 1:]:
                if nxt.strip() and not nxt.startswith((" ", "\t")):
                    break
                block.append(nxt.strip())
            value = " ".join(b for b in block if b)
        out[mm.group(1).lower()] = value.strip('"\'')[:300]
    return out, text[m.end():]


def skill_paths(full_name, branch, cap):
    try:
        tree = get_json(f"{feed.API}/repos/{full_name}/git/trees/{urllib.parse.quote(branch)}?recursive=1")
    except (urllib.error.URLError, TimeoutError, ValueError):
        return []
    paths = [t["path"] for t in tree.get("tree", []) if t.get("type") == "blob" and t["path"].endswith("SKILL.md")]
    # Skip a project's own housekeeping skills (hidden folders such as .claude/ or .agents/)
    # and test or benchmark copies: they are written for that repository, not for others.
    paths = [p for p in paths if not re.search(r"(^|/)(\.[^/]+|tests?|examples?|templates?|fixtures?|benchmarks?|docs?|node_modules)/", p, re.I)]
    return sorted(paths, key=lambda p: (p.count("/"), p))[:cap]


def skill_repos(days, per_topic):
    since = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=days)).strftime("%Y-%m-%d")
    out = []
    for topic in SKILL_TOPICS:
        q = f"topic:{topic} pushed:>{since} fork:false archived:false stars:>50"
        try:
            res = get_json(f"{feed.API}/search/repositories?" + urllib.parse.urlencode({"q": q, "sort": "stars", "order": "desc", "per_page": per_topic + 5}))
        except (urllib.error.URLError, TimeoutError, ValueError):
            continue
        for r in res.get("items", []):
            if r["full_name"].lower() != OFFICIAL_SKILLS and not feed.off_board(r) and r["full_name"] not in [x["full_name"] for x in out]:
                out.append(r)
            if len([x for x in out if topic in (x.get("topics") or [])]) >= per_topic:
                break
    return out


def skill_item(full_name, branch, path, repo_license, stars, why):
    raw = f"{feed.RAW}/{full_name}/{branch}/{path}"
    text = get_text(raw)[:100_000]
    if not text:
        return None
    url = f"https://github.com/{full_name}/blob/{branch}/{path}"
    fm, body = frontmatter(text)
    offset = text[:len(text) - len(body)].count("\n")
    lines = prose_lines(text)
    req = feed.extract(text, url)
    low = body.lower()
    uses = [name for name, rx in (("python", r"\bpython3?\b|\.py\b|\bpip install\b"), ("node", r"\bnode(\.js)?\b|\bnpm\b|\bnpx\b"),
                                  ("bash", r"\bbash\b|```(sh|bash)"), ("docker", r"\bdocker\b")) if re.search(rx, low)]
    lic = fm.get("license")
    flags = []
    if not (lic or repo_license):
        flags.append("no_clear_license")
    folder = path.rsplit("/", 1)[0] if "/" in path else ""
    name = fm.get("name") or folder.rsplit("/", 1)[-1] or full_name
    if not fm.get("description") or feed.off_board({"full_name": name, "description": fm.get("description")}):
        return None  # no front matter: a guide, not a skill
    return {
        "id": f"skill:{full_name}/{folder}".rstrip("/"),
        "type": "skill",
        "listed_as": why,
        "name": name[:80],
        "url": f"https://github.com/{full_name}/tree/{branch}/{folder}" if folder else f"https://github.com/{full_name}",
        "repository": f"https://github.com/{full_name}",
        "description": (fm.get("description") or "")[:300],
        "license": repo_license if not lic or re.search(r"LICENSE|complete terms", lic, re.I) else lic[:60],
        "license_note": lic[:120] if lic else None,
        "stars": stars,
        "source": url,
        "install": {"how": "Copy the skill folder into your agent's skills folder (for Claude Code: ~/.claude/skills/ or .claude/skills/).",
                    "folder": f"https://github.com/{full_name}/tree/{branch}/{folder}" if folder else None},
        "compatibility": fm.get("compatibility"),
        "uses": uses,
        "access": {"key": {"value": "mentioned" if req["api_keys"]["names"] else "unknown", "names": req["api_keys"]["names"],
                           "evidence": req["api_keys"]["evidence"]}, **access_tags(lines, url)},
        "requirements": req,
        "flags": flags,
        "frontmatter_lines": offset,
    }


def build_skills(days, per_topic, per_repo, official_cap):
    items = []
    off = None
    try:
        off = get_json(f"{feed.API}/repos/{OFFICIAL_SKILLS}")
    except (urllib.error.URLError, TimeoutError, ValueError):
        pass
    if off:
        branch = off.get("default_branch") or "main"
        lic = (off.get("license") or {}).get("spdx_id")
        for p in skill_paths(OFFICIAL_SKILLS, branch, official_cap):
            it = skill_item(off["full_name"], branch, p, None if lic == "NOASSERTION" else lic, off.get("stargazers_count"), "official")
            if it:
                items.append(it)
    for r in skill_repos(days, per_topic):
        branch = r.get("default_branch") or "main"
        lic = (r.get("license") or {}).get("spdx_id")
        for p in skill_paths(r["full_name"], branch, per_repo):
            it = skill_item(r["full_name"], branch, p, None if lic == "NOASSERTION" else lic, r["stargazers_count"], "fresh")
            if it:
                items.append(it)
    seen, out = set(), []
    for it in items:
        if it["id"] not in seen:
            seen.add(it["id"])
            out.append(it)
    return out


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--days", type=int, default=21)
    p.add_argument("--registry-pages", type=int, default=15)
    p.add_argument("--fresh-apis", type=int, default=13)
    p.add_argument("--min-api-stars", type=int, default=50)
    p.add_argument("--skill-repos", type=int, default=4)
    p.add_argument("--skills-per-repo", type=int, default=4)
    p.add_argument("--official-skills", type=int, default=12)
    p.add_argument("--out", default=os.path.join(HERE, "..", "data", "tools.json"))
    a = p.parse_args()
    apis = build_apis(a.days, a.registry_pages, a.fresh_apis, a.min_api_stars)
    skills = build_skills(a.days, a.skill_repos, a.skills_per_repo, a.official_skills)
    if not apis and not skills and os.path.exists(a.out):
        print("Found nothing; keeping the previous data/tools.json.", file=sys.stderr)
        return
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
    doc = {
        "schema": "fresh-catch/tools/v1",
        "generated_at": now,
        "window_days": a.days,
        "method": ("APIs: the official MCP registry entry (how to call it, which keys it declares) plus README quotes. "
                   "Skills: SKILL.md files from GitHub. Rules only, no LLM. 'mentioned' means the source has a quote about it; "
                   "'unknown' means the source did not say. Prices are never filled in."),
        "items": apis + skills,
    }
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    print(f"wrote {len(apis)} APIs and {len(skills)} skills to {a.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
