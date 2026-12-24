/**
 * Протокол MCP поверх одного POST (Streamable HTTP, ответ — обычный JSON).
 * Чистая логика без сети и базы: разбор сообщения JSON-RPC, выбор ревизии
 * спецификации, ответы на служебные методы; инструменты отдаёт и вызывает
 * `McpHost` (lib/mcp/server.server.ts).
 *
 * Сервер «двух эпох» (MCP.md):
 * - ревизия 2026-07-28 — без сессий и `initialize`: версия идёт заголовком
 *   `MCP-Protocol-Version` и в `_meta` запроса, есть `server/discover`, в
 *   каждом ответе `resultType`, у списков — `ttlMs` и `cacheScope`;
 *   неизвестный метод — HTTP 404, расхождение заголовков с телом — 400;
 * - ревизии 2025-11-25 и старше — клиент начинает с `initialize`; сессий мы
 *   не ведём (`Mcp-Session-Id` не выдаём), ошибки — в теле с HTTP 200.
 */
export const MODERN_VERSION = "2026-07-28";
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const SUPPORTED_VERSIONS: readonly string[] = [MODERN_VERSION, ...LEGACY_VERSIONS];
/** Клиент без заголовка версии и без initialize — по спецификации 2025-03-26. */
const DEFAULT_LEGACY = "2025-03-26";

export const RPC = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  headerMismatch: -32020,
  unsupportedVersion: -32022,
} as const;

export type ToolDescriptor = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
};

export type ToolCallResult = { text: string; isError: boolean };

export type McpHost = {
  name: string;
  title: string;
  version: string;
  instructions: string;
  listTools(): ToolDescriptor[] | Promise<ToolDescriptor[]>;
  /** null — такого инструмента нет (или он закрыт этому подключению). */
  callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult | null>;
};

export type McpHeaders = {
  version?: string | null;
  method?: string | null;
  name?: string | null;
};

/** status 202 — тела нет (уведомление принято). */
export type McpReply = { status: number; body: Record<string, unknown> | null };

type RpcId = string | number | null;

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export function rpcError(
  id: RpcId,
  code: number,
  message: string,
  data?: unknown,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

const rpcResult = (id: RpcId, result: Record<string, unknown>) => ({ jsonrpc: "2.0", id, result });

/** `Mcp-Name` с не-ASCII приходит как `=?base64?…?=`. */
export function decodeHeaderValue(value: string): string {
  const m = /^=\?base64\?([A-Za-z0-9+/=_-]*)\?=$/.exec(value.trim());
  if (!m) return value.trim();
  try {
    return Buffer.from(m[1], "base64").toString("utf8");
  } catch {
    return value.trim();
  }
}

const META_VERSION = "io.modelcontextprotocol/protocolVersion";

function metaVersion(params: unknown): string | null {
  if (!isObject(params) || !isObject(params._meta)) return null;
  const v = params._meta[META_VERSION];
  return typeof v === "string" ? v : null;
}

type Era = { modern: boolean; version: string };

/** Какая ревизия у запроса; строка — версия, которую мы не знаем. */
export function pickEra(method: string, params: unknown, headers: McpHeaders): Era | string {
  if (method === "initialize") {
    const asked =
      isObject(params) && typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const version = (LEGACY_VERSIONS as readonly string[]).includes(asked)
      ? asked
      : LEGACY_VERSIONS[0];
    return { modern: false, version };
  }
  const asked = headers.version?.trim() || metaVersion(params);
  if (!asked) return { modern: false, version: DEFAULT_LEGACY };
  if (asked === MODERN_VERSION) return { modern: true, version: asked };
  if ((LEGACY_VERSIONS as readonly string[]).includes(asked))
    return { modern: false, version: asked };
  return asked;
}

/**
 * Ответ на одно сообщение JSON-RPC. `raw` — разобранное тело запроса
 * (undefined — тело не разобралось).
 */
export async function handleMcpMessage(
  raw: unknown,
  headers: McpHeaders,
  host: McpHost,
): Promise<McpReply> {
  if (raw === undefined) {
    return { status: 400, body: rpcError(null, RPC.parse, "Тело запроса — не JSON") };
  }
  if (Array.isArray(raw)) {
    return {
      status: 400,
      body: rpcError(
        null,
        RPC.invalidRequest,
        "Пакеты запросов не поддерживаются: один запрос — один POST",
      ),
    };
  }
  if (!isObject(raw) || raw.jsonrpc !== "2.0") {
    return {
      status: 400,
      body: rpcError(null, RPC.invalidRequest, "Ожидается сообщение JSON-RPC 2.0"),
    };
  }
  // Ответ клиента на наш запрос (мы их не шлём) и уведомления — принять молча.
  if (typeof raw.method !== "string") {
    if ("result" in raw || "error" in raw) return { status: 202, body: null };
    return { status: 400, body: rpcError(null, RPC.invalidRequest, "Нет поля method") };
  }
  const method = raw.method;
  const hasId = typeof raw.id === "string" || typeof raw.id === "number";
  if (!hasId) return { status: 202, body: null };
  const id = raw.id as string | number;
  const params = raw.params;

  const era = pickEra(method, params, headers);
  if (typeof era === "string") {
    return {
      status: 400,
      body: rpcError(id, RPC.unsupportedVersion, `Версия протокола ${era} не поддерживается`, {
        supported: SUPPORTED_VERSIONS,
        requested: era,
      }),
    };
  }
  if (era.modern) {
    // Заголовки дублируют тело, чтобы прокси решали без разбора JSON;
    // расхождение — признак подмены, запрос отклоняется.
    if (headers.method && headers.method.trim() !== method) {
      return {
        status: 400,
        body: rpcError(
          id,
          RPC.headerMismatch,
          "Заголовок Mcp-Method не совпадает с методом запроса",
        ),
      };
    }
    const fromMeta = metaVersion(params);
    if (fromMeta && fromMeta !== era.version) {
      return {
        status: 400,
        body: rpcError(
          id,
          RPC.headerMismatch,
          "MCP-Protocol-Version не совпадает с версией в _meta",
        ),
      };
    }
  }
  const done = (result: Record<string, unknown>): McpReply => ({
    status: 200,
    body: rpcResult(id, era.modern ? { resultType: "complete", ...result } : result),
  });
  const serverInfo = { name: host.name, title: host.title, version: host.version };

  switch (method) {
    case "initialize":
      return done({
        protocolVersion: era.version,
        capabilities: { tools: { listChanged: false } },
        serverInfo,
        instructions: host.instructions,
      });
    case "server/discover":
      return done({
        supportedVersions: SUPPORTED_VERSIONS,
        capabilities: { tools: {} },
        instructions: host.instructions,
        ttlMs: 60 * 60 * 1000,
        cacheScope: "private",
        _meta: { "io.modelcontextprotocol/serverInfo": serverInfo },
      });
    case "ping":
      return done({});
    case "tools/list": {
      const tools = await host.listTools();
      // Список зависит от подключения (разделы, режим) — кэш только у клиента и ненадолго.
      return done(era.modern ? { tools, ttlMs: 60 * 1000, cacheScope: "private" } : { tools });
    }
    case "tools/call": {
      if (!isObject(params) || typeof params.name !== "string" || !params.name) {
        return {
          status: era.modern ? 400 : 200,
          body: rpcError(id, RPC.invalidParams, "Не указан инструмент (params.name)"),
        };
      }
      if (era.modern && headers.name && decodeHeaderValue(headers.name) !== params.name) {
        return {
          status: 400,
          body: rpcError(
            id,
            RPC.headerMismatch,
            "Заголовок Mcp-Name не совпадает с именем инструмента",
          ),
        };
      }
      const args =
        params.arguments === undefined || params.arguments === null ? {} : params.arguments;
      if (!isObject(args)) {
        return {
          status: era.modern ? 400 : 200,
          body: rpcError(id, RPC.invalidParams, "params.arguments — объект"),
        };
      }
      const result = await host.callTool(params.name, args);
      if (!result) {
        return {
          status: era.modern ? 400 : 200,
          body: rpcError(id, RPC.invalidParams, `Unknown tool: ${params.name}`),
        };
      }
      return done({ content: [{ type: "text", text: result.text }], isError: result.isError });
    }
    // Ресурсов и подсказок у сервера нет; часть клиентов всё равно спрашивает.
    case "resources/list":
      return done(
        era.modern ? { resources: [], ttlMs: 3600_000, cacheScope: "private" } : { resources: [] },
      );
    case "resources/templates/list":
      return done(
        era.modern
          ? { resourceTemplates: [], ttlMs: 3600_000, cacheScope: "private" }
          : { resourceTemplates: [] },
      );
    case "prompts/list":
      return done(
        era.modern ? { prompts: [], ttlMs: 3600_000, cacheScope: "private" } : { prompts: [] },
      );
    default:
      return {
        status: era.modern ? 404 : 200,
        body: rpcError(id, RPC.methodNotFound, `Метод ${method} не поддерживается`),
      };
  }
}
