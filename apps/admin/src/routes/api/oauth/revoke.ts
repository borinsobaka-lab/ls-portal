import { createFileRoute } from "@tanstack/react-router";

import { handleRevoke, oauthPreflight } from "@/lib/mcp/oauth.server";

// OAuth 2.1 для подключения ИИ-агентов по MCP (MCP.md, lib/mcp/oauth.server.ts).
export const Route = createFileRoute("/api/oauth/revoke")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          return await handleRevoke(request);
        } catch (e) {
          console.error("[mcp] /api/oauth/revoke:", e);
          return new Response(JSON.stringify({ error: "server_error" }), {
            status: 500,
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
          });
        }
      },
      OPTIONS: () => oauthPreflight(),
    },
  },
});
