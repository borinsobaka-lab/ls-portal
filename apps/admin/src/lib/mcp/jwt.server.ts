import { createHmac } from "node:crypto";

import { USER_JWT_SECONDS } from "./config.server";

const b64 = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/**
 * Токен Supabase на сотрудника — тем же секретом, которым их подписывает
 * GoTrue (HS256). С ним PostgREST выполняет запрос ролью `authenticated`, а
 * `auth.uid()` — этот сотрудник: действуют RLS и проверки RPC, как у него в
 * портале. Живёт две минуты — на один вызов инструмента; наружу не уходит.
 * `mcp_connection` — отметка, что запрос сделал агент (каким подключением).
 */
export function signUserJwt(
  secret: string,
  userId: string,
  connectionId: string,
  nowMs: number = Date.now(),
): string {
  const iat = Math.floor(nowMs / 1000);
  const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64(
    JSON.stringify({
      iss: "supabase",
      aud: "authenticated",
      role: "authenticated",
      sub: userId,
      iat,
      exp: iat + USER_JWT_SECONDS,
      mcp_connection: connectionId,
    }),
  );
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest();
  return `${header}.${payload}.${b64(signature)}`;
}
