import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getSupabaseAdmin } from "@/integrations/supabase/client.server";

import { mcpEnabled, mcpOrigin, mcpResource } from "./config.server";
import {
  authorizationRedirect,
  parseAuthorizeRequest,
  redirectLabel,
  requestedAccess,
  resourceMatches,
  type AuthorizeRequest,
} from "./oauth";
import { clientAllowsRedirect, resolveClient } from "./oauth.server";
import { MCP_SECTIONS, openSections, type McpSection } from "./sections";
import { newToken, tokenHash } from "./tokens.server";

/**
 * Серверные функции страниц «ИИ-агенты» (`/agent-connections`) и «Подключить ИИ-агента»
 * (`/oauth/authorize`) — MCP.md. Права проверяет база от имени человека
 * (`mcp_status`, `access_me`) и ещё раз — в серверных RPC (`mcp_can_use`);
 * сервис-ключ — только для записи кода авторизации и ключа, которые браузеру
 * закрыты.
 */

type Supabase = {
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

async function ownAccess(supabase: Supabase): Promise<{ allowed: boolean; open: McpSection[] }> {
  const [status, me] = await Promise.all([supabase.rpc("mcp_status"), supabase.rpc("access_me")]);
  if (status.error) throw new Error(status.error.message);
  if (me.error) throw new Error(me.error.message);
  const rights = ((me.data as { rights?: string[] } | null)?.rights ?? []).filter(
    (r) => typeof r === "string",
  );
  return {
    allowed: !!(status.data as { allowed?: boolean } | null)?.allowed,
    open: openSections(rights),
  };
}

const origin = () => mcpOrigin(getRequest());

export type AgentsInfo = {
  /** Сервер настроен (SUPABASE_JWT_SECRET и сервис-ключ заданы). */
  configured: boolean;
  /** Человеку можно подключать агентов. */
  allowed: boolean;
  /** Адрес сервера MCP — его вставляют в клиент. */
  serverUrl: string;
  /** Разделы, открытые человеку в портале (из них он выбирает агенту). */
  openSections: McpSection[];
};

export const getAgentsInfo = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AgentsInfo> => {
    const access = await ownAccess(context.supabase);
    return {
      configured: mcpEnabled(),
      allowed: access.allowed,
      serverUrl: mcpResource(origin()),
      openSections: access.open,
    };
  });

const sectionsInput = z.array(z.enum(MCP_SECTIONS)).min(1).max(MCP_SECTIONS.length);

const keyInput = z.object({
  name: z.string().trim().min(1).max(80),
  sections: sectionsInput,
  canWrite: z.boolean(),
  /** «Инструменты по запросу» (lib/mcp/catalog.ts). */
  compact: z.boolean().default(false),
  /** Срок ключа в днях; null — бессрочный. */
  expiresDays: z.number().int().min(1).max(3650).nullable(),
});

/** Создать ключ доступа: сам ключ виден один раз — в ответе. */
export const createAgentKey = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => keyInput.parse(data))
  .handler(async ({ context, data }): Promise<{ key: string; connectionId: string }> => {
    if (!mcpEnabled()) throw new Error("mcp_not_configured");
    const access = await ownAccess(context.supabase);
    if (!access.allowed) throw new Error("mcp_forbidden");
    const sections = data.sections.filter((s) => access.open.includes(s));
    if (sections.length === 0) throw new Error("mcp_no_sections");
    const key = newToken("key");
    const created = await getSupabaseAdmin().rpc("mcp_key_create", {
      p_user: context.userId,
      p_name: data.name,
      p_sections: sections,
      p_can_write: data.canWrite,
      p_compact: data.compact,
      p_hash: tokenHash(key),
      p_expires_at: data.expiresDays
        ? new Date(Date.now() + data.expiresDays * 86_400_000).toISOString()
        : null,
    });
    if (created.error) throw new Error(created.error.message);
    return { key, connectionId: (created.data as { id: string }).id };
  });

// ---------------------------------------------------------------- страница согласия

const authorizeInput = z.object({ search: z.record(z.string(), z.unknown()) });

export type AuthorizeView =
  | { ok: false; error: string }
  | {
      ok: true;
      clientName: string;
      /** Куда вернётся ответ — показать человеку. */
      returnsTo: string;
      /** Клиент задан адресом своего документа (его домен — кто он). */
      clientHost: string | null;
      requested: { sections: McpSection[]; write: boolean };
      openSections: McpSection[];
    };

type Checked =
  | { ok: false; error: string }
  | { ok: true; request: AuthorizeRequest; clientName: string; clientId: string };

/** Проверка запроса авторизации: клиент известен, адрес возврата — его, ресурс — наш. */
async function checkRequest(search: Record<string, unknown>): Promise<Checked> {
  if (!mcpEnabled()) {
    return { ok: false, error: "Подключение ИИ-агентов на портале не настроено." };
  }
  const parsed = parseAuthorizeRequest(search);
  if (typeof parsed === "string") return { ok: false, error: parsed };
  const client = await resolveClient(parsed.client_id);
  if (typeof client === "string") return { ok: false, error: client };
  if (!clientAllowsRedirect(client, parsed.redirect_uri)) {
    return {
      ok: false,
      error: "Адрес возврата в ссылке не принадлежит этому клиенту — подключение остановлено.",
    };
  }
  if (!resourceMatches(parsed.resource, origin())) {
    return { ok: false, error: "Ссылка выдана для другого сервера, не для этого портала." };
  }
  return { ok: true, request: parsed, clientName: client.name, clientId: client.id };
}

export const describeAuthorization = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => authorizeInput.parse(data))
  .handler(async ({ context, data }): Promise<AuthorizeView> => {
    const checked = await checkRequest(data.search);
    if (!checked.ok) return checked;
    const access = await ownAccess(context.supabase);
    if (!access.allowed) {
      return {
        ok: false,
        error:
          "Подключать ИИ-агентов могут сотрудники управляющей компании и те, кому это право выдано в ролях. Обратитесь к администратору портала.",
      };
    }
    const requested = requestedAccess(checked.request.scope);
    return {
      ok: true,
      clientName: checked.clientName,
      returnsTo: redirectLabel(checked.request.redirect_uri),
      clientHost: checked.clientId.startsWith("https://") ? new URL(checked.clientId).host : null,
      requested: {
        sections: requested.sections.filter((s) => access.open.includes(s)),
        write: requested.write,
      },
      openSections: access.open,
    };
  });

const decideInput = z.object({
  search: z.record(z.string(), z.unknown()),
  approve: z.boolean(),
  sections: z.array(z.enum(MCP_SECTIONS)).max(MCP_SECTIONS.length),
  canWrite: z.boolean(),
  compact: z.boolean().default(false),
});

/**
 * «Разрешить» / «Отказать»: адрес, на который браузер вернёт человека в
 * клиент, — с кодом авторизации или с отказом.
 */
export const decideAuthorization = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => decideInput.parse(data))
  .handler(async ({ context, data }): Promise<{ redirect: string } | { error: string }> => {
    const checked = await checkRequest(data.search);
    if (!checked.ok) return { error: checked.error };
    const { request } = checked;
    const iss = origin();
    if (!data.approve) {
      return {
        redirect: authorizationRedirect(request.redirect_uri, {
          error: "access_denied",
          error_description: "The user denied the request",
          state: request.state,
          iss,
        }),
      };
    }
    const access = await ownAccess(context.supabase);
    if (!access.allowed) return { error: "Вам нельзя подключать ИИ-агентов." };
    const sections = data.sections.filter((s) => access.open.includes(s));
    if (sections.length === 0) return { error: "Выберите хотя бы один раздел." };
    const code = newToken("code");
    const { error } = await getSupabaseAdmin().rpc("mcp_code_create", {
      p_user: context.userId,
      p_client: checked.clientId,
      p_redirect_uri: request.redirect_uri,
      p_challenge: request.code_challenge,
      p_resource: request.resource,
      p_sections: sections,
      p_can_write: data.canWrite,
      p_compact: data.compact,
      p_code_hash: tokenHash(code),
    });
    if (error) {
      console.error("[mcp] код авторизации:", error.message);
      return { error: "Не удалось подключить — попробуйте ещё раз." };
    }
    return {
      redirect: authorizationRedirect(request.redirect_uri, { code, state: request.state, iss }),
    };
  });
