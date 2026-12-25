import { lookup } from "node:dns/promises";

import { getSupabaseAdmin } from "@/integrations/supabase/client.server";

import {
  ACCESS_TOKEN_SECONDS,
  mcpEnabled,
  mcpOrigin,
  REFRESH_TOKEN_SECONDS,
} from "./config.server";
import {
  grantedScope,
  isClientMetadataUrl,
  isPrivateHost,
  isPrivateIp,
  parseClientMetadata,
  parseRegistration,
  redirectUriAllowed,
  resourceMatches,
  type ClientInfo,
} from "./oauth";
import { MCP_CORS } from "./server.server";
import { looksLikeToken, newClientId, newToken, tokenHash, verifyPkce } from "./tokens.server";

/**
 * Сервер авторизации OAuth 2.1 для MCP (MCP.md): регистрация клиента,
 * обмен кода на токены, обновление и отзыв. Страница согласия —
 * `/oauth/authorize` (lib/mcp/authorize.functions.ts). Клиенты публичные:
 * секрета нет, код защищён PKCE, refresh-токен меняется при каждом обновлении.
 */
const CORS = { ...MCP_CORS, "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };

export function oauthJson(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      ...CORS,
      ...headers,
    },
  });
}

export const oauthPreflight = () => new Response(null, { status: 204, headers: CORS });

const oauthError = (error: string, description: string, status = 400) =>
  oauthJson({ error, error_description: description }, status);

const disabled = () =>
  oauthError("temporarily_unavailable", "MCP is not configured on this server", 503);

// ---- Частота: регистрация и обмен токенов с одного адреса (в памяти процесса).
const hits = new Map<string, number[]>();

function tooOften(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) {
    for (const [k, list] of hits) if (list.every((t) => now - t >= windowMs)) hits.delete(k);
  }
  return recent.length > limit;
}

function clientAddress(request: Request): string {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown"
  );
}

async function readStream(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<string | null> {
  const reader = stream?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const readBody = (request: Request, maxBytes: number) => readStream(request.body, maxBytes);

/** Параметры запроса токена: по стандарту — форма, но JSON тоже принимаем. */
async function readParams(request: Request): Promise<Record<string, string> | null> {
  const text = await readBody(request, 64 * 1024);
  if (text === null) return null;
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  const out: Record<string, string> = {};
  if (type.includes("application/json")) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      for (const [k, v] of Object.entries(parsed ?? {})) if (typeof v === "string") out[k] = v;
    } catch {
      return null;
    }
    return out;
  }
  for (const [k, v] of new URLSearchParams(text)) out[k] = v;
  return out;
}

// ---------------------------------------------------------------- клиенты

export type OAuthClient = {
  id: string;
  kind: "dcr" | "cimd";
  name: string;
  redirect_uris: string[];
};

type ClientRow = OAuthClient & { fetched_at: string | null };

async function loadClient(id: string): Promise<ClientRow | null> {
  const { data, error } = await getSupabaseAdmin().rpc("mcp_client_get", { p_id: id });
  if (error) throw new Error(`mcp_client_get: ${error.message}`);
  return (data as ClientRow | null) ?? null;
}

async function saveClient(id: string, kind: "dcr" | "cimd", info: ClientInfo): Promise<void> {
  const { error } = await getSupabaseAdmin().rpc("mcp_client_save", {
    p_id: id,
    p_kind: kind,
    p_name: info.name,
    p_redirect_uris: info.redirect_uris,
    p_metadata: info.metadata,
  });
  if (error) throw new Error(`mcp_client_save: ${error.message}`);
}

const CIMD_FRESH_MS = 24 * 60 * 60 * 1000;
const CIMD_MAX_BYTES = 64 * 1024;

/**
 * Документ метаданных клиента по его адресу. Сервер сам идёт по адресу из
 * запроса — поэтому только https, только публичные адреса (и по имени, и
 * после разрешения DNS), без переадресаций, с пределом времени и размера.
 */
async function fetchClientMetadata(url: string): Promise<ClientInfo | string> {
  const host = new URL(url).hostname;
  if (isPrivateHost(host)) return "Адрес клиента недоступен с сервера портала";
  try {
    const addresses = await lookup(host, { all: true });
    if (addresses.length === 0 || addresses.some((a) => isPrivateIp(a.address))) {
      return "Адрес клиента недоступен с сервера портала";
    }
  } catch {
    return "Адрес клиента не найден";
  }
  let response: Response;
  try {
    response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { Accept: "application/json", "User-Agent": "LadyFitPro-MCP/1.0" },
    });
  } catch {
    return "Не удалось получить документ клиента";
  }
  if (!response.ok) return `Документ клиента не получен (HTTP ${response.status})`;
  const text = await readStream(response.body, CIMD_MAX_BYTES).catch(() => null);
  if (text === null) return "Документ клиента слишком большой";
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return "Документ клиента — не JSON";
  }
  return parseClientMetadata(url, doc);
}

/** Клиент по id: зарегистрированный (DCR) или по адресу документа (CIMD). Строка — отказ словами. */
export async function resolveClient(clientId: string): Promise<OAuthClient | string> {
  if (clientId.length > 1000) return "Неизвестный клиент";
  const saved = await loadClient(clientId);
  if (!isClientMetadataUrl(clientId)) return saved ?? "Клиент не зарегистрирован на портале";
  const fresh = saved?.fetched_at && Date.now() - Date.parse(saved.fetched_at) < CIMD_FRESH_MS;
  if (saved && fresh) return saved;
  const fetched = await fetchClientMetadata(clientId);
  if (typeof fetched === "string") {
    // Документ временно недоступен — работаем по сохранённой копии.
    if (saved) return saved;
    return fetched;
  }
  await saveClient(clientId, "cimd", fetched);
  return { id: clientId, kind: "cimd", name: fetched.name, redirect_uris: fetched.redirect_uris };
}

/** POST /api/oauth/register — динамическая регистрация клиента (RFC 7591). */
export async function handleRegister(request: Request): Promise<Response> {
  if (!mcpEnabled()) return disabled();
  if (tooOften(`reg:${clientAddress(request)}`, 100, 60 * 60 * 1000)) {
    return oauthError("temporarily_unavailable", "Too many registrations, try again later", 429);
  }
  const text = await readBody(request, 64 * 1024);
  let body: unknown;
  try {
    body = text === null ? null : JSON.parse(text);
  } catch {
    body = null;
  }
  const info = parseRegistration(body);
  if ("error" in info) return oauthError(info.error, info.description);
  const id = newClientId();
  await saveClient(id, "dcr", info);
  return oauthJson(
    {
      client_id: id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: info.name,
      redirect_uris: info.redirect_uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...info.metadata,
    },
    201,
  );
}

// ---------------------------------------------------------------- токены

type Issued = { connection_id: string; sections: string[]; can_write: boolean };

function tokenResponse(access: string, refresh: string, issued: Issued): Response {
  return oauthJson({
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_SECONDS,
    refresh_token: refresh,
    scope: grantedScope(issued.sections, issued.can_write),
  });
}

type CodeRow = {
  user_id: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  resource: string | null;
};

/** POST /api/oauth/token — код → токены, refresh → новая пара. */
export async function handleToken(request: Request): Promise<Response> {
  if (!mcpEnabled()) return disabled();
  if (tooOften(`tok:${clientAddress(request)}`, 300, 60 * 1000)) {
    return oauthError("temporarily_unavailable", "Too many requests", 429);
  }
  const p = await readParams(request);
  if (!p) return oauthError("invalid_request", "Body must be application/x-www-form-urlencoded");
  const admin = getSupabaseAdmin();
  const origin = mcpOrigin(request);
  if (p.client_secret) {
    return oauthError(
      "invalid_client",
      "Only public clients are supported (no client_secret)",
      401,
    );
  }

  if (p.grant_type === "authorization_code") {
    if (!p.code || !p.code_verifier || !p.client_id || !p.redirect_uri) {
      return oauthError(
        "invalid_request",
        "code, code_verifier, client_id and redirect_uri are required",
      );
    }
    if (!looksLikeToken(p.code))
      return oauthError("invalid_grant", "Authorization code is invalid");
    const codeHash = tokenHash(p.code);
    const taken = await admin.rpc("mcp_code_take", { p_code_hash: codeHash });
    if (taken.error) throw new Error(`mcp_code_take: ${taken.error.message}`);
    const code = taken.data as CodeRow | null;
    // Одна причина на все отказы: чужому клиенту незачем знать, что именно не сошлось.
    const bad = () =>
      oauthError("invalid_grant", "Authorization code is invalid, expired or already used");
    if (!code) return bad();
    if (code.client_id !== p.client_id || code.redirect_uri !== p.redirect_uri) return bad();
    if (!verifyPkce(p.code_verifier, code.code_challenge)) return bad();
    if (p.resource && !resourceMatches(p.resource, origin)) {
      return oauthError("invalid_target", "Unknown resource");
    }
    const access = newToken("access");
    const refresh = newToken("refresh");
    const created = await admin.rpc("mcp_connection_create", {
      p_code_hash: codeHash,
      p_access_hash: tokenHash(access),
      p_refresh_hash: tokenHash(refresh),
      p_access_seconds: ACCESS_TOKEN_SECONDS,
      p_refresh_seconds: REFRESH_TOKEN_SECONDS,
    });
    if (created.error) {
      if (/mcp_forbidden|mcp_bad_code/.test(created.error.message)) return bad();
      throw new Error(`mcp_connection_create: ${created.error.message}`);
    }
    return tokenResponse(access, refresh, created.data as Issued);
  }

  if (p.grant_type === "refresh_token") {
    if (!p.refresh_token || !p.client_id) {
      return oauthError("invalid_request", "refresh_token and client_id are required");
    }
    const bad = () => oauthError("invalid_grant", "Refresh token is invalid, expired or revoked");
    if (!looksLikeToken(p.refresh_token)) return bad();
    const access = newToken("access");
    const refresh = newToken("refresh");
    const rotated = await admin.rpc("mcp_refresh_take", {
      p_refresh_hash: tokenHash(p.refresh_token),
      p_client: p.client_id,
      p_access_hash: tokenHash(access),
      p_new_refresh_hash: tokenHash(refresh),
      p_access_seconds: ACCESS_TOKEN_SECONDS,
      p_refresh_seconds: REFRESH_TOKEN_SECONDS,
    });
    if (rotated.error) throw new Error(`mcp_refresh_take: ${rotated.error.message}`);
    if (!rotated.data) return bad();
    return tokenResponse(access, refresh, rotated.data as Issued);
  }

  return oauthError("unsupported_grant_type", "Supported: authorization_code, refresh_token");
}

/** POST /api/oauth/revoke — отзыв токена (RFC 7009): всегда 200. */
export async function handleRevoke(request: Request): Promise<Response> {
  if (!mcpEnabled()) return disabled();
  const p = await readParams(request);
  if (p?.token && looksLikeToken(p.token)) {
    const { error } = await getSupabaseAdmin().rpc("mcp_token_revoke", {
      p_hash: tokenHash(p.token),
    });
    if (error) console.error("[mcp] отзыв токена:", error.message);
  }
  return oauthJson({});
}

/** Клиенту разрешён этот адрес возврата. */
export function clientAllowsRedirect(client: OAuthClient, redirectUri: string): boolean {
  return redirectUriAllowed(client.redirect_uris, redirectUri);
}
