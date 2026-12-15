# Fresh Catch

**Today's fresh GitHub catch, tagged so your agent knows what your machine can run.**

Live: https://lee2017-bit.github.io/Fresh-catch/

Fresh Catch is an open agentic website for the Open Agentic Web Challenge (Cognizant, Devpost). Every day it lands the GitHub projects that are taking off and tags what each needs to run (GPU, GPU memory, RAM, OS, Python, Node, Docker, API keys, license). Every tag quotes the line of the project's own README it came from.

- **People** tell the board their machine once; it stays in their browser and every catch gets a verdict: fits, check first, or won't fit.
- **The assistant** (the "fishmonger" agent network, Neuro SAN HOCON run in the browser with the visitor's own key) answers what's new, what a project needs, and whether it fits.
- **Other agents** read `agent-manifest.json`, `fresh_catch.network.json`, `data/feed.json` and `js/fit.js`, and match their owner's machine on their own side. Other agentic sites can call the network through its action bridge.
- **MCP**: a read-only, keyless MCP server lives in `mcp/` (Cloudflare Worker, free plan), live at https://fresh-catch-mcp.jaewon-lee2017.workers.dev/mcp. `.github/workflows/mcp-deploy.yml` republishes it when `mcp/` changes.

## How it stays fresh

`.github/workflows/refresh.yml` runs daily: `pipeline/build_feed.py` reads the GitHub search API and READMEs by rules (no LLM, no cost), commits `data/feed.json`, and republishes GitHub Pages.

## Develop

- Refresh data: `python3 -I pipeline/build_feed.py`
- Build and check the agent network with the organizers' agentify-website skill: `node <skill>/scripts/build_network.mjs fresh_catch.hocon --manifest agent-manifest.json --check`
- Tests: `node --test "tests/*.test.mjs"`
- Serve locally: `node <skill>/scripts/serve_site.mjs . --port 8080`

See `DESIGN.md` for the design notes.

## License

MIT for this project's own code (`LICENSE`). `runtime/` is the organizers' browser runtime and keeps its own license (`runtime/LICENSE.txt`).
