import { MCP_SECTIONS, type McpSection } from "./sections";

/**
 * OAuth 2.1 для MCP — чистая логика (MCP.md, «Что изучено»): метаданные
 * (RFC 9728, RFC 8414), PKCE S256, адреса возврата, документ метаданных
 * клиента (Client ID Metadata Documents), разбор запроса авторизации.
 * Сеть и база — в oauth.server.ts.
 *
 * Портал — и защищённый ресурс, и сервер авторизации. Клиенты только
 * публичные (без секрета, `token_endpoint_auth_method: none`) — защита PKCE.
 */

/** Разделы — отдельными scope, плюс «write» — право действовать. */
export const WRITE_SCOPE = "write";
export const ALL_SCOPES: readonly string[] = [...MCP_SECTIONS, WRITE_SCOPE];

export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/api/mcp`,
    authorization_servers: [origin],
    scopes_supported: ALL_SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "LadyFitPro",
    resource_documentation: `${origin}/about`,
  };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    scopes_supported: ALL_SCOPES,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${origin}/about`,
  };
}

/** Заголовок ответа 401: где искать метаданные ресурса (RFC 9728). */
export function wwwAuthenticate(origin: string, invalidToken: boolean): string {
  const parts = [
    `resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp"`,
    `scope="${ALL_SCOPES.join(" ")}"`,
  ];
  if (invalidToken) {
    parts.unshift(
      'error="invalid_token"',
      'error_description="Token is invalid, expired or revoked"',
    );
  }
  return `Bearer ${parts.join(", ")}`;
}

// ---------------------------------------------------------------- PKCE

const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

/** Вид code_challenge метода S256; сама сверка — verifyPkce в tokens.server.ts. */
export function validChallenge(challenge: string): boolean {
  return CHALLENGE.test(challenge);
}

// ---------------------------------------------------------------- адреса возврата

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Схемы, которыми нельзя возвращать код: выполнят код или уведут в файл. */
const FORBIDDEN_SCHEMES = new Set([
  "javascript",
  "data",
  "vbscript",
  "file",
  "blob",
  "about",
  "ws",
  "wss",
  "ftp",
]);

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function isLoopback(uri: string): boolean {
  const url = parseUrl(uri);
  return !!url && url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Годится ли адрес возврата вообще: https, http только на этот же компьютер
 * (loopback — у Claude Code и других программ на компьютере человека) или
 * своя схема приложения (`cursor://…`). Без фрагмента.
 */
export function validRedirectUri(uri: string): boolean {
  if (!uri || uri.length > 2000 || /\s/.test(uri)) return false;
  const url = parseUrl(uri);
  if (!url || url.hash || uri.includes("#")) return false;
  if (url.username || url.password) return false;
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (scheme === "https") return !!url.hostname;
  if (scheme === "http") return LOOPBACK_HOSTS.has(url.hostname);
  return /^[a-z][a-z0-9+.-]*$/.test(scheme) && !FORBIDDEN_SCHEMES.has(scheme);
}

/**
 * Разрешён ли клиенту этот адрес возврата: точное совпадение с одним из
 * зарегистрированных; у loopback порт любой (RFC 8252 — программа слушает
 * случайный порт), `localhost` и `127.0.0.1` — одно и то же.
 */
export function redirectUriAllowed(registered: readonly string[], requested: string): boolean {
  if (!validRedirectUri(requested)) return false;
  if (registered.includes(requested)) return true;
  if (!isLoopback(requested)) return false;
  const want = new URL(requested);
  return registered.some((r) => {
    if (!isLoopback(r)) return false;
    const have = new URL(r);
    return have.pathname === want.pathname && have.search === want.search;
  });
}

/** Что показать человеку на странице согласия: куда вернётся код. */
export function redirectLabel(uri: string): string {
  const url = parseUrl(uri);
  if (!url) return uri;
  if (url.protocol === "https:") return url.host;
  if (url.protocol === "http:") return "этот компьютер (localhost)";
  return `приложение ${url.protocol}//`;
}

/** Ответ авторизации: код или ошибка в адресе возврата, с `state` и `iss` (RFC 9207). */
export function authorizationRedirect(
  redirectUri: string,
  params: Record<string, string | null | undefined>,
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== "") url.searchParams.set(key, value);
  }
  return url.toString();
}

// ---------------------------------------------------------------- клиенты

/**
 * Client ID Metadata Document: id клиента — https-адрес документа о нём
 * (с путём, без фрагмента, логина и «..»).
 */
export function isClientMetadataUrl(clientId: string): boolean {
  if (!clientId.startsWith("https://") || clientId.length > 1000) return false;
  const url = parseUrl(clientId);
  if (!url || url.protocol !== "https:" || url.hash || clientId.includes("#")) return false;
  if (url.username || url.password) return false;
  if (url.pathname === "/" || url.pathname === "") return false;
  if (/(^|\/)\.{1,2}(\/|$)/.test(url.pathname)) return false;
  return true;
}

/** Адрес, на который сервер не пойдёт сам (SSRF): этот компьютер и частные сети. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan")) return true;
  if (!host.includes(".") && !host.includes(":")) return true;
  return isPrivateIp(host);
}

export function isPrivateIp(ip: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (!v6.includes(":")) return false;
  if (v6 === "::" || v6 === "::1") return true;
  if (v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80") || v6.startsWith("ff"))
    return true;
  const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(v6);
  return mapped ? isPrivateIp(mapped[1]) : false;
}

export type ClientInfo = {
  name: string;
  redirect_uris: string[];
  metadata: Record<string, unknown>;
};

const cleanName = (value: unknown, fallback: string) => {
  const name = typeof value === "string" ? value.replace(/\p{Cc}/gu, " ").trim() : "";
  return (name || fallback).slice(0, 120);
};

function redirectUris(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) return null;
  const uris = value.filter((u): u is string => typeof u === "string");
  if (uris.length !== value.length || !uris.every(validRedirectUri)) return null;
  return [...new Set(uris)];
}

/** Что из метаданных клиента храним (остальное не нужно и может быть большим). */
function keptMetadata(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of [
    "client_uri",
    "logo_uri",
    "tos_uri",
    "policy_uri",
    "software_id",
    "software_version",
  ]) {
    const value = doc[key];
    if (typeof value === "string" && value.length <= 500) out[key] = value;
  }
  return out;
}

/** Только публичные клиенты: секретов мы не выдаём и не проверяем. */
function authMethodProblem(doc: Record<string, unknown>): string | null {
  const method = doc.token_endpoint_auth_method;
  if (method !== undefined && method !== "none") {
    return "Поддерживаются только публичные клиенты (token_endpoint_auth_method: none)";
  }
  const grants = doc.grant_types;
  if (Array.isArray(grants) && !grants.includes("authorization_code")) {
    return "Нужен grant_type authorization_code";
  }
  const responses = doc.response_types;
  if (Array.isArray(responses) && !responses.includes("code")) return "Нужен response_type code";
  return null;
}

/** Разбор документа метаданных клиента, скачанного по адресу `url`. */
export function parseClientMetadata(url: string, doc: unknown): ClientInfo | string {
  if (!doc || typeof doc !== "object" || Array.isArray(doc))
    return "Документ клиента — не объект JSON";
  const d = doc as Record<string, unknown>;
  if (d.client_id !== url) return "client_id в документе не совпадает с его адресом";
  const uris = redirectUris(d.redirect_uris);
  if (!uris) return "В документе клиента нет допустимых redirect_uris";
  const problem = authMethodProblem(d);
  if (problem) return problem;
  return {
    name: cleanName(d.client_name, new URL(url).host),
    redirect_uris: uris,
    metadata: keptMetadata(d),
  };
}

/** Разбор запроса динамической регистрации (RFC 7591). */
export function parseRegistration(
  body: unknown,
): ClientInfo | { error: string; description: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "invalid_client_metadata", description: "Body must be a JSON object" };
  }
  const d = body as Record<string, unknown>;
  const uris = redirectUris(d.redirect_uris);
  if (!uris) {
    return {
      error: "invalid_redirect_uri",
      description:
        "redirect_uris: https URLs, http loopback URLs or app-specific schemes, without fragments",
    };
  }
  const problem = authMethodProblem(d);
  if (problem) return { error: "invalid_client_metadata", description: problem };
  return {
    name: cleanName(d.client_name, "MCP-клиент"),
    redirect_uris: uris,
    metadata: keptMetadata(d),
  };
}

// ---------------------------------------------------------------- запрос авторизации

export type AuthorizeRequest = {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  state: string | null;
  scope: string | null;
  resource: string | null;
};

/**
 * Параметры страницы согласия. Строка — что не так, по-русски: до проверки
 * клиента и адреса возврата ошибку показываем человеку, а не отправляем
 * клиенту (иначе код ошибки ушёл бы на непроверенный адрес).
 */
export function parseAuthorizeRequest(search: Record<string, unknown>): AuthorizeRequest | string {
  const str = (key: string) => {
    const value = search[key];
    return typeof value === "string" && value ? value : null;
  };
  const clientId = str("client_id");
  const redirectUri = str("redirect_uri");
  if (!clientId) return "В ссылке нет client_id — её выдал не клиент MCP.";
  if (!redirectUri) return "В ссылке нет redirect_uri.";
  if (str("response_type") !== "code") return "Поддерживается только response_type=code.";
  const challenge = str("code_challenge");
  if (!challenge || !validChallenge(challenge)) return "В ссылке нет code_challenge (PKCE).";
  if ((str("code_challenge_method") ?? "plain") !== "S256")
    return "Поддерживается только PKCE S256.";
  const state = str("state");
  if (state && state.length > 2000) return "Слишком длинный state.";
  return {
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    state,
    scope: str("scope"),
    resource: str("resource"),
  };
}

/** Адрес ресурса из запроса — наш ли это сервер MCP (RFC 8707). */
export function resourceMatches(resource: string | null | undefined, origin: string): boolean {
  if (!resource) return true;
  const trim = (v: string) => v.replace(/\/+$/, "");
  return trim(resource) === trim(`${origin}/api/mcp`) || trim(resource) === trim(origin);
}

/** Что клиент просил в `scope`: разделы и право действовать (ничего — всё). */
export function requestedAccess(scope: string | null | undefined): {
  sections: McpSection[];
  write: boolean;
} {
  const asked = (scope ?? "").split(/\s+/).filter(Boolean);
  const sections = MCP_SECTIONS.filter((s) => asked.includes(s));
  if (sections.length === 0) return { sections: [...MCP_SECTIONS], write: true };
  return { sections, write: asked.includes(WRITE_SCOPE) };
}

export function grantedScope(sections: readonly string[], write: boolean): string {
  return [...sections, ...(write ? [WRITE_SCOPE] : [])].join(" ");
}
