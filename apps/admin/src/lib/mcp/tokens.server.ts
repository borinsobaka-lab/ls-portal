import { createHash, randomBytes } from "node:crypto";

/**
 * Токены MCP — случайные 32 байта с приставкой вида; в базе хранится только
 * SHA-256. Приставка — чтобы токен узнавали сканеры утечек и люди.
 */
export const TOKEN_PREFIX = {
  access: "lfpat_",
  refresh: "lfprt_",
  key: "lfpk_",
  code: "lfpac_",
} as const;

export function newToken(kind: keyof typeof TOKEN_PREFIX): string {
  return TOKEN_PREFIX[kind] + randomBytes(32).toString("base64url");
}

export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Похоже ли на наш токен (чужое в базе не ищем). */
export function looksLikeToken(token: string): boolean {
  return /^lfp(at|rt|k|ac)_[A-Za-z0-9_-]{40,50}$/.test(token);
}

/** Id клиента, зарегистрированного динамически (RFC 7591). */
export function newClientId(): string {
  return "lfpc_" + randomBytes(16).toString("base64url");
}

const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

/** PKCE S256: code_verifier клиента сходится с code_challenge из запроса авторизации. */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!VERIFIER.test(verifier)) return false;
  return createHash("sha256").update(verifier).digest("base64url") === challenge;
}
