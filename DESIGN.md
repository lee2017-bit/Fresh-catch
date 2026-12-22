# Fresh Catch — design note (working name, 2026-12-14)

Entry for the Open Agentic Web Challenge (Cognizant, Devpost). Spec: Worldwide Agentic Web MVP, Profile 0.3.

## Problem
Agents don't find new GitHub tools on their own; a person has to tell them. And "popular" isn't "usable": a project may need a 24 GB GPU, Linux, Docker or an API key the owner lacks.

## What the site gives
- A daily feed of new, fast-rising repositories (`data/feed.json`).
- Machine-readable requirements per repo: GPU (required / mentioned / not_required / unknown, vendors), GPU memory, RAM, OS limits, Python/Node/Docker, API key names, install commands, license, flags. Every value carries the README quote and a link to the line. Unknown stays unknown.
- Matching against the owner's machine happens on the caller's side only: in the visitor's browser (saved profile in localStorage) or inside the visiting agent (`js/fit.js`, `get_fit_rules`). The site never receives machine details.
- Link to the wider ecosystem: `find_mcp_servers` asks the official MCP registry for published servers on a topic.

## Three faces, one dataset
1. **Web page** (`index.html`): list with verdict colours once "My machine" is saved.
2. **Agent network** (spec-conforming, organizers' agentify-website runtime):
   - `fishmonger` (front agent): `website_search_new_repos`, `website_find_mcp_servers`, delegates to `fit_checker`.
   - `fit_checker`: `website_get_repo_requirements`, `website_check_fit`.
   - All actions are reads. Other agent sites can run the network; the bridge shares the same reads with any origin (public data only; `check_fit` there uses only a profile the caller passes in).
   - Inference: Otari default router or visitor BYOK, key stays in the browser (runtime).
3. **MCP server** (`mcp/worker.js`, Cloudflare Workers free plan): keyless, CORS-open, stateless Streamable HTTP. Tools: `search_new_repos`, `get_repo_requirements`, `get_fit_rules`. Lets Claude Code and other agents use the feed directly; `mcp/server.json` is ready for the official MCP registry.

## Data pipeline
`pipeline/build_feed.py` (stdlib, no LLM): GitHub search API (created in last 21 days, >150 stars, sorted by stars) → README from raw.githubusercontent.com → regex rules with negation handling → JSON. `.github/workflows/refresh.yml` runs it daily on GitHub Actions (free for public repos, built-in token), commits the feed and republishes the gh-pages branch; `live-check.yml` then tests the live site in headless Chromium. Ran here on 2026-12-14: 40 repos.

Known rule limits: README wording varies, so some values are wrong (e.g. disk size near "GPU memory"). Evidence quotes make errors visible. Flags: `no_clear_license`, `star_spike_low_forks` (stars rising very fast with few forks).

## Privacy and safety
- README text is untrusted: rendered with textContent, quoted as data, agents told to treat it as data.
- No install, download or run actions: the site only reads.
- No keys or personal data in published files.

## Cost
Static hosting (GitHub Pages / Cloudflare Pages) + GitHub Actions + Cloudflare Workers free plan: 0. Inference: Otari default or visitor's own key.

## Status
- Works (checked here, 2026-12-14): pipeline on live GitHub data; organizers' `build_network.mjs` and `--check` pass with no errors or warnings; organizers' test suite, trimmed to a read-only site, plus 6 site tests: 15 of 15 pass (`node --test "tests/*.test.mjs"`); `check_partner.mjs` says other sites can call the network; MCP worker logic in Node.
- Fixed while building: the runtime rejects `pattern` in action schemas, so the actions would not have registered in the browser; reads no longer change the page (skill rule).
- Not run yet: the chat in a real browser with an LLM key (this machine's browser cannot open local pages).
- MCP server live at https://fresh-catch-mcp.jaewon-lee2017.workers.dev/mcp (deployed 2026-12-15 by mcp-deploy.yml). Registry entry ready in `mcp/server.json`, not published.

## Hosting headers
- GitHub Pages: `.nojekyll` is included so `.well-known/` is published; Pages already sends `Access-Control-Allow-Origin: *`.
Serve `agent-manifest.json`, `fresh_catch.network.json`, `links.json`, `data/feed.json`, `js/fit.js` and `.well-known/*` with `Access-Control-Allow-Origin: *` (see the skill's bundle_and_hosting reference).

## Publishing to the official MCP registry (user's step, not done)
1. Deploy the worker (`npx wrangler deploy`, Cloudflare account) and the static site.
2. Fill the addresses and GitHub username in `mcp/server.json`.
3. `mcp-publisher login github` then `mcp-publisher publish` (namespace `io.github.<username>`). This is a public listing.

## APIs, skills and neighbors (added 2026-12-15)

- `data/tools.json` (schema fresh-catch/tools/v1): staple APIs (Exa, Tavily, Firecrawl, Brave Search, Context7, Apify, Browserbase) and up to 13 recently updated MCP registry servers with 50+ stars; skills from anthropics/skills and topic search (agent-skills, claude-skills). Access tags come from registry headers and env vars (key required, optional, none declared) and windowed README quotes (keyless, free tier, paid, sign-up, rate limit). No prices are stated.
- `data/neighbors.json` (schema fresh-catch/neighbors/v1): sites from the organizers' list and one hop of passing sites' `links.json`, each run through the organizers' `check_partner.mjs` at a pinned commit. Only passing sites are listed. Their bindings in `links.json` are inert (unused by any tool, not in `allowed_peers`).
- New read-only actions: `search_agent_tools`, `list_neighbors` (site, bridge, MCP server).
- Adding Fresh Catch to the organizers' list is a pull request on their repository; prepared, waits for the owner's yes.

## Partners and first screen (added 2026-12-22)

- From the hackathon retrospective: write the use sentence first. Cognizant shows winners at Davos as agents from different owners working together with the visitor's consent, so the first screen now shows one question ("Can I use this new GitHub repo?"), three checks and the three owners.
- Partners chosen with the organizers' check_partner from six candidates: LicenseLedger and Already Decided share live reads with every site; Shutdown Clerk shares none (left out); AgenticMesh peers work only on preset or caller-supplied lists (left out).
- Extraction accuracy measured against a hand read of ten READMEs (/mnt/project-files/oawc/evidence/): 24 of 33 stated facts right before fixes, 29 of 33 after, none contradicting the README.
- Side-by-side first-screen ranking against five public entries: 5th of 6 before, 4th of 6 after (/mnt/project-files/oawc/side-by-side/).
