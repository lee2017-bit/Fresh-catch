# Fresh Catch MCP server

Live endpoint: https://fresh-catch-mcp.jaewon-lee2017.workers.dev/mcp (Streamable HTTP, no key, CORS open).

A read-only MCP server (Streamable HTTP, stateless JSON-RPC) for the Fresh Catch feed, as a Cloudflare Worker on the free plan.
No key is needed, and CORS is open, so agents and browser pages can call it.

- Tools: `search_new_repos`, `get_repo_requirements`, `get_fit_rules` (returns the address of `js/fit.js`; agents match the owner's machine on their own side and never send it).
- Deploy: `npx wrangler deploy` in this folder, after setting `SITE_URL` and `FEED_URL` in `wrangler.toml`.
- Registry entry: `server.json` (publish with `mcp-publisher publish` only when the owner decides to).
