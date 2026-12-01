import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createCpfFaqMcpServer } from "./mcp";
import { getCorpusInfo } from "./search";

const MAX_BODY_BYTES = 128 * 1024; // 128 KiB ceiling for MCP JSON-RPC requests

const BASE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
};

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return Response.json(data, {
    status,
    headers: {
      ...BASE_HEADERS,
      ...(extraHeaders || {}),
    },
  });
}

async function readBoundedText(req: Request, maxBytes: number): Promise<string> {
  const contentLength = req.headers.get("Content-Length");
  if (contentLength && Number(contentLength) > maxBytes) {
    throw new PayloadTooLargeError();
  }
  const reader = req.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new PayloadTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(out);
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("payload_too_large");
  }
}

function applyHeaders(response: Response, env: Env): Response {
  const next = new Response(response.body, response);
  for (const [k, v] of Object.entries(BASE_HEADERS)) {
    next.headers.set(k, v);
  }
  if (env.PUBLIC_ORIGIN === "https://cpf-faq.vocs.io") {
    next.headers.set("Strict-Transport-Security", "max-age=31536000");
  }
  return next;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;

    // CORS preflight for browser-based MCP inspectors & cloud connectors
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: BASE_HEADERS });
    }

    // Health check with live D1 stats
    if (path === "/health" && req.method === "GET") {
      try {
        const info = await getCorpusInfo(env.DB);
        return applyHeaders(
          jsonResponse({
            service: "cpf-faq-mcp",
            status: "ok",
            transport: "streamable-http",
            mcp_endpoint: `${env.PUBLIC_ORIGIN}/mcp`,
            total_documents: info.total_documents,
            counts_by_type: info.counts_by_type,
            last_synced: info.last_synced,
          }),
          env,
        );
      } catch {
        return applyHeaders(jsonResponse({ service: "cpf-faq-mcp", status: "degraded" }, 503), env);
      }
    }

    // Pure headless Streamable HTTP MCP endpoint at /mcp (and /mcp/)
    if (path === "/mcp" || path === "/mcp/") {
      if (req.method !== "POST") {
        return applyHeaders(
          jsonResponse(
            {
              jsonrpc: "2.0",
              error: {
                code: -32000,
                message: "Method not allowed. Send MCP JSON-RPC requests via HTTP POST to /mcp.",
              },
              id: null,
            },
            405,
            { Allow: "POST, OPTIONS" },
          ),
          env,
        );
      }

      let rawBody: string;
      try {
        rawBody = await readBoundedText(req, MAX_BODY_BYTES);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          return applyHeaders(jsonResponse({ error: "payload_too_large" }, 413), env);
        }
        return applyHeaders(jsonResponse({ error: "invalid_request" }, 400), env);
      }

      const mcp = createCpfFaqMcpServer(env);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      // Normalize Accept header so strict SDK checks succeed even with minimal clients
      const headers = new Headers(req.headers);
      const accept = headers.get("Accept") || "";
      if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
        headers.set("Accept", "application/json, text/event-stream");
      }

      await mcp.connect(transport);
      try {
        const result = await transport.handleRequest(
          new Request(req.url, {
            method: "POST",
            headers,
            body: rawBody,
          }),
        );
        return applyHeaders(result, env);
      } catch (err) {
        console.error("MCP request error:", err);
        return applyHeaders(
          jsonResponse(
            {
              jsonrpc: "2.0",
              error: { code: -32603, message: "Internal MCP server error" },
              id: null,
            },
            500,
          ),
          env,
        );
      } finally {
        await mcp.close();
      }
    }

    return applyHeaders(
      jsonResponse(
        {
          error: "not_found",
          service: "cpf-faq-mcp",
          mcp_endpoint: `${env.PUBLIC_ORIGIN}/mcp`,
          health_endpoint: `${env.PUBLIC_ORIGIN}/health`,
        },
        404,
      ),
      env,
    );
  },
} satisfies ExportedHandler<Env>;
