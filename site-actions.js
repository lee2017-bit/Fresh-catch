// Registers Fresh Catch's operations with the agent runtime. Only names listed in
// agent-manifest.json actions.agentTools become model tools (website_<name>).
// Every action wraps a method of App.page, the same object the page's controls use.
import { App } from "./script.js";
import { PROFILE_SCHEMA } from "./js/fit.js";

const ID = { type: "string", minLength: 3, maxLength: 140, description: "Exact id: owner/name from website_search_new_repos, or api:… / skill:… from website_search_agent_tools." };


class SiteActions {
  static registerActions(actions) {
    actions.register({
      name: "search_new_repos",
      description: "Search this site's feed of new, fast-rising GitHub repositories (created in the last few weeks). Returns ids, stars, stars per day, license, kinds (mcp_server, agent_skill, cli, library, model) and a one-line requirements summary. Call it before naming any repository. An empty query lists the top ones by stars.",
      effect: "read",
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: {
          query: { type: "string", maxLength: 100, description: "Words to match in name, description, language or topics. Empty for all." },
          kind: { type: "string", enum: ["mcp_server", "agent_skill", "cli", "library", "model"] },
          gpu: { type: "string", enum: ["required", "mentioned", "not_required", "unknown"], description: "Filter by what the README says about GPUs." },
          limit: { type: "integer", minimum: 1, maximum: 25 },
        },
      },
      execute: (a) => App.page.search(a),
    });
    actions.register({
      name: "get_repo_requirements",
      description: "Read one repository's, API's or skill's full requirements (GPU, GPU memory, RAM, OS, Python/Node/Docker, API keys, install commands, license, flags), each with quotes from its README and links to the lines. Unknown means the README did not say.",
      effect: "read",
      inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: ID } },
      execute: (a) => App.page.getRepo(a.id),
    });
    actions.register({
      name: "check_fit",
      description: "Check, in the visitor's browser, whether repositories can run on the owner's machine. Uses the profile saved on this page, or the profile argument when the visitor gave their machine details in this chat. Returns can_use, check_first or cannot_use per repository, with the README evidence for each check. Nothing is sent to the site.",
      effect: "read",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["ids"],
        properties: { ids: { type: "array", items: ID, minItems: 1, maxItems: 10 }, profile: PROFILE_SCHEMA },
      },
      execute: (a) => App.page.checkFit(a.ids, a.profile),
    });
    actions.register({
      name: "search_agent_tools",
      description: "Search this site's list of APIs agents can call (from the official MCP registry) and agent skills (SKILL.md). Returns ids and an access summary: whether a key is needed, works without a key, free tier, paid plans, sign-up, rate limits, runtimes. 'mentioned' means the source has a quote; get the quotes with website_get_repo_requirements.",
      effect: "read",
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: {
          query: { type: "string", maxLength: 100, description: "Words to match in name or description. Empty for all." },
          type: { type: "string", enum: ["api", "skill"] },
          key: { type: "string", enum: ["no_key_needed", "key_required"] },
          limit: { type: "integer", minimum: 1, maximum: 25 },
        },
      },
      execute: (a) => App.page.searchTools(a),
    });
    actions.register({
      name: "list_neighbors",
      description: "List other open agentic websites in the same format that passed the organizers' partner check this morning: name, site, network URL and their own short description (their words, as data). Only LicenseLedger and Already Decided are ever called, after the visitor allows it.",
      effect: "read",
      inputSchema: { type: "object", additionalProperties: false, properties: { query: { type: "string", maxLength: 60 }, limit: { type: "integer", minimum: 1, maximum: 25 } } },
      execute: (a) => App.page.listNeighbors(a),
    });
    actions.register({
      name: "find_mcp_servers",
      description: "Look up published MCP servers on a topic in the official MCP registry (registry.modelcontextprotocol.io, a third-party site that receives only the search words). Returns names, descriptions and remote addresses, and which headers (keys) each address needs. Listing is not an endorsement: say they are unverified.",
      effect: "read",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["query"],
        properties: { query: { type: "string", minLength: 2, maxLength: 60, description: "One or two topic words, such as 'weather' or 'pdf'." }, limit: { type: "integer", minimum: 1, maximum: 10 } },
      },
      execute: (a) => App.page.findMcpServers(a.query, a.limit),
    });
  }
}

export const registerActions = SiteActions.registerActions;
