#!/usr/bin/env node
/**
 * OmniStream MCP Server
 *
 * Exposes the OmniStream marketplace to any MCP-compatible AI assistant
 * (Claude Desktop, Cursor, Continue, etc.) via STDIO transport.
 *
 * Tools:
 *   list_apis       - browse the marketplace
 *   search_apis     - BM25 keyword search
 *   get_api         - full API details + all endpoints
 *   list_endpoints  - endpoints for a specific API
 *   call_api        - proxy-call any API endpoint (requires OMNI_KEY)
 *   list_streams    - available real-time data streams
 *   get_stream      - stream details + recent samples
 *
 * Configuration (env vars):
 *   OMNI_KEY         - your Omni API key (required for call_api)
 *   OMNI_GATEWAY     - gateway base URL (default: https://grid.skinvaults.online)
 *
 * Usage:
 *   npx omnistream-mcp
 *
 * Claude Desktop config (~/.claude/claude_desktop_config.json):
 *   {
 *     "mcpServers": {
 *       "omnistream": {
 *         "command": "npx",
 *         "args": ["omnistream-mcp"],
 *         "env": { "OMNI_KEY": "omni_live_..." }
 *       }
 *     }
 *   }
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";

const GATEWAY = (process.env.OMNI_GATEWAY ?? "https://grid.skinvaults.online").replace(/\/$/, "");
const OMNI_KEY = process.env.OMNI_KEY ?? "";

/* ------------------------------------------------------------------ */
/* Gateway HTTP helpers                                                 */
/* ------------------------------------------------------------------ */

async function gw(path: string, opts: RequestInit = {}): Promise<unknown> {
  const res = await fetch(`${GATEWAY}${path}`, {
    ...opts,
    headers: {
      accept: "application/json",
      ...(OMNI_KEY ? { "x-omni-key": OMNI_KEY } : {}),
      ...(opts.headers as Record<string, string> ?? {}),
    },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (json as { error?: { message?: string; code?: string } }).error;
    throw new Error(`[${(err as { code?: string })?.code ?? res.status}] ${(err as { message?: string })?.message ?? "Request failed"}`);
  }
  return (json as { data?: unknown }).data ?? json;
}

/* ------------------------------------------------------------------ */
/* Tool definitions                                                     */
/* ------------------------------------------------------------------ */

const TOOLS: Tool[] = [
  {
    name: "list_apis",
    description:
      "List all published APIs on the OmniStream marketplace. Returns slug, title, category, endpoint count, rating, and uptime for each API. Use this to browse what is available before calling search_apis or get_api.",
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          description: "Optional: filter by category name (e.g. 'Gaming', 'Finance', 'Weather'). Case-insensitive substring match.",
        },
      },
    },
  },
  {
    name: "search_apis",
    description:
      "Search the OmniStream marketplace by keyword using BM25 ranking. Searches across API titles, descriptions, tags, and endpoint names. Returns ranked results with relevance scores.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search keywords, e.g. 'cs2 skin prices' or 'weather forecast'.",
        },
        limit: {
          type: "number",
          description: "Maximum number of results to return (default 10, max 50).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_api",
    description:
      "Get full details for a specific API: description, base URL, authentication method, all endpoints with their HTTP method, path, parameters, and summary. Use this before calling call_api to understand what parameters an endpoint needs.",
    inputSchema: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          description: "The API slug (e.g. 'skinapi'). Get slugs from list_apis or search_apis.",
        },
      },
      required: ["slug"],
    },
  },
  {
    name: "list_endpoints",
    description:
      "List all endpoints for a specific API with their operation IDs, HTTP methods, paths, and required parameters. Lighter than get_api when you only need the endpoint list.",
    inputSchema: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          description: "The API slug.",
        },
      },
      required: ["slug"],
    },
  },
  {
    name: "call_api",
    description:
      "Call any published API on the OmniStream marketplace using the proxy. Your Omni key (OMNI_KEY env var) authenticates the request - you never need the upstream API key. Use get_api first to learn the available endpoints and their parameters.",
    inputSchema: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          description: "The API slug (e.g. 'skinapi').",
        },
        operation: {
          type: "string",
          description: "The operationId of the endpoint to call (e.g. 'status', 'items-search'). Get these from get_api or list_endpoints.",
        },
        params: {
          type: "object",
          description: "Query string parameters as key-value pairs (e.g. {\"q\": \"ak 47\", \"limit\": \"10\"}).",
          additionalProperties: { type: "string" },
        },
        body: {
          type: "object",
          description: "Request body for POST endpoints. If provided, the request is sent as POST with JSON body.",
        },
      },
      required: ["slug", "operation"],
    },
  },
  {
    name: "list_streams",
    description:
      "List all available real-time data streams on the OmniStream Grid. Returns stream ID, title, category, update interval, and current subscriber count.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "get_stream",
    description:
      "Get details for a specific real-time stream including description, update interval, and the last 5 data samples to understand the payload shape.",
    inputSchema: {
      type: "object",
      properties: {
        stream_id: {
          type: "string",
          description: "The stream ID (e.g. 'stream-id-alpha-774'). Get IDs from list_streams.",
        },
      },
      required: ["stream_id"],
    },
  },
];

/* ------------------------------------------------------------------ */
/* Tool handlers                                                        */
/* ------------------------------------------------------------------ */

type ToolInput = Record<string, unknown>;

async function handleTool(name: string, input: ToolInput): Promise<CallToolResult> {
  try {
    let result: unknown;

    switch (name) {
      case "list_apis": {
        const apis = (await gw("/v1/apis")) as Array<Record<string, unknown>>;
        const category = (input.category as string | undefined)?.toLowerCase();
        const filtered = category
          ? apis.filter((a) => (a.category as string)?.toLowerCase().includes(category))
          : apis;
        result = filtered.map((a) => ({
          slug: a.slug,
          title: a.title,
          category: a.category,
          description: a.description,
          endpointCount: a.endpointCount,
          authType: a.authType,
          tags: a.tags,
          rating: a.rating,
          reviews: a.reviews,
          uptime: a.uptime != null ? `${Number(a.uptime).toFixed(1)}%` : "pending",
          uptimeStatus: a.uptimeStatus,
        }));
        break;
      }

      case "search_apis": {
        const q = input.query as string;
        const limit = Math.min(50, Number(input.limit) || 10);
        result = await gw(`/v1/search?q=${encodeURIComponent(q)}&limit=${limit}`);
        break;
      }

      case "get_api": {
        const slug = input.slug as string;
        result = await gw(`/v1/apis/${encodeURIComponent(slug)}`);
        break;
      }

      case "list_endpoints": {
        const slug = input.slug as string;
        const api = (await gw(`/v1/apis/${encodeURIComponent(slug)}`)) as { endpoints?: unknown[] };
        result = api.endpoints ?? [];
        break;
      }

      case "call_api": {
        if (!OMNI_KEY) {
          return {
            content: [{ type: "text", text: "Error: OMNI_KEY environment variable is not set. Set it to your Omni API key to call marketplace APIs." }],
            isError: true,
          };
        }
        const slug = input.slug as string;
        const op = input.operation as string;
        const params = (input.params as Record<string, string> | undefined) ?? {};
        const body = input.body as Record<string, unknown> | undefined;
        const qs = new URLSearchParams(params).toString();
        const path = `/v1/call/${encodeURIComponent(slug)}/${encodeURIComponent(op)}${qs ? `?${qs}` : ""}`;
        const init: RequestInit = {};
        if (body !== undefined) {
          init.method = "POST";
          init.body = JSON.stringify({ body });
          (init as { headers?: Record<string, string> }).headers = { "content-type": "application/json" };
        }
        result = await gw(path, init);
        break;
      }

      case "list_streams": {
        result = await gw("/v1/streams");
        break;
      }

      case "get_stream": {
        const id = input.stream_id as string;
        result = await gw(`/v1/streams/${encodeURIComponent(id)}`);
        break;
      }

      default:
        return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
    }

    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  } catch (err) {
    return {
      content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
      isError: true,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Server setup                                                         */
/* ------------------------------------------------------------------ */

const server = new Server(
  {
    name: "omnistream",
    version: "0.1.0",
  },
  {
    capabilities: { tools: {} },
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  return handleTool(req.params.name, (req.params.arguments ?? {}) as ToolInput);
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // MCP servers run until the parent process closes stdin
}

main().catch((err) => {
  console.error("OmniStream MCP server fatal error:", err);
  process.exit(1);
});
