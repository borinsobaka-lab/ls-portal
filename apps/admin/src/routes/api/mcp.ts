import { createFileRoute } from "@tanstack/react-router";

import { handleMcpRequest } from "@/lib/mcp/server.server";

// Сервер MCP портала (MCP.md): ИИ-агент сотрудника работает от его имени.
// Один адрес, один POST на запрос JSON-RPC, ответ — обычный JSON; сессий и
// потока событий нет (GET и DELETE — 405). Граница — токен подключения.
const handle = ({ request }: { request: Request }) => handleMcpRequest(request);

export const Route = createFileRoute("/api/mcp")({
  server: {
    handlers: { POST: handle, GET: handle, DELETE: handle, OPTIONS: handle },
  },
});
