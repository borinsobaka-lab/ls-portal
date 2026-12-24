import { createFileRoute } from "@tanstack/react-router";

import { mcpOrigin } from "@/lib/mcp/config.server";
import { authorizationServerMetadata, protectedResourceMetadata } from "@/lib/mcp/oauth";
import { oauthJson, oauthPreflight } from "@/lib/mcp/oauth.server";

// Метаданные OAuth для клиентов MCP (MCP.md): по ним клиент, которому дали
// только адрес сервера, сам находит, где авторизоваться.
//   /.well-known/oauth-protected-resource[/api/mcp] — RFC 9728
//   /.well-known/oauth-authorization-server         — RFC 8414
// (`openid-configuration` — тот же документ: часть клиентов ищет его там.)
export const Route = createFileRoute("/.well-known/$")({
  server: {
    handlers: {
      GET: ({ request, params }) => {
        const path = (params._splat ?? "").replace(/\/+$/, "");
        const origin = mcpOrigin(request);
        const cache = { "Cache-Control": "public, max-age=300" };
        if (path === "oauth-protected-resource" || path === "oauth-protected-resource/api/mcp") {
          return oauthJson(protectedResourceMetadata(origin), 200, cache);
        }
        if (
          path === "oauth-authorization-server" ||
          path === "oauth-authorization-server/api/mcp" ||
          path === "openid-configuration"
        ) {
          return oauthJson(authorizationServerMetadata(origin), 200, cache);
        }
        return oauthJson({ error: "not_found" }, 404);
      },
      OPTIONS: () => oauthPreflight(),
    },
  },
});
