/**
 * Zoom — вход OAuth и запросы Meetings API v2 (сервер портала). OAuth-клиент —
 * переменные Coolify `ZOOM_CLIENT_ID` и `ZOOM_CLIENT_SECRET` (DEPLOY.md, шаг
 * 24), адрес возврата — `ADMIN_APP_URL/api/calendar/zoom/callback`. Доступ
 * человека — в `cal_zoom_accounts` шифртекстом (ключ — ANALYTICS_SECRETS_KEY).
 *
 * Постоянный ключ (refresh token) Zoom выдаёт новый при каждом обновлении,
 * прежний использовать нельзя, поэтому обновляет его один контейнер — под
 * арендой `cal_zoom_token_lease`, а временный лежит в базе рядом.
 */
import { createHash } from "node:crypto";

import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import { decryptSecret, encryptSecret, secretsReady } from "@/lib/analytics/server/secrets.server";

import { portalUrl } from "./google-api.server";
import { zoomJoinUrl, type ZoomMeetingBody } from "./zoom";

/** Другой адрес Zoom — только для проверки на стенде. */
const origin = () => process.env.ZOOM_ORIGIN?.replace(/\/+$/, "") || null;
const oauthUrl = (path: string) => `${origin() ?? "https://zoom.us"}/oauth/${path}`;
const apiUrl = (path: string) => `${origin() ?? "https://api.zoom.us"}/v2${path}`;

function client() {
  const id = process.env.ZOOM_CLIENT_ID?.trim();
  const secret = process.env.ZOOM_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
}

/** Настроена ли интеграция на этом сервере. */
export function zoomConfigured(): boolean {
  return !!client() && !!portalUrl() && secretsReady() && hasSupabaseAdmin();
}

/** state входа хранится в базе только хэшем. */
export const zoomStateHash = (state: string) => createHash("sha256").update(state).digest("hex");

const redirectUri = () => `${portalUrl() ?? ""}/api/calendar/zoom/callback`;

export function zoomAuthorizationUrl(state: string): string {
  const c = client();
  if (!c) throw new Error("cal_zoom_disabled");
  const q = new URLSearchParams({
    response_type: "code",
    client_id: c.id,
    redirect_uri: redirectUri(),
    state,
  });
  return `${oauthUrl("authorize")}?${q.toString()}`;
}

/** Ошибка Zoom: `status` — HTTP (0 — не ответил), `code` — код из ответа. */
export class ZoomError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: number | string | null = null,
  ) {
    super(message);
  }
}

/** Доступ отозван — нужно подключить заново. */
export const isZoomRevoked = (e: unknown) => e instanceof ZoomError && e.code === "revoked";
/** Такой встречи в Zoom нет (удалили там или другой аккаунт). */
const isMissing = (e: unknown) => e instanceof ZoomError && (e.status === 404 || e.code === 3001);

async function oauthPost(path: string, values: Record<string, string>) {
  const c = client();
  if (!c) throw new ZoomError("Zoom не настроен на сервере портала.", 0);
  let res: Response;
  try {
    res = await fetch(oauthUrl(path), {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(`${c.id}:${c.secret}`).toString("base64")}`,
      },
      body: new URLSearchParams(values).toString(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ZoomError("Zoom не отвечает.", 0);
  }
  const p = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    // Отозванный ключ: invalid_grant или «Invalid Token!»; прочее (не те ключи
    // приложения, сбой Zoom) подключение человека не портит.
    const revoked =
      res.status < 500 &&
      values.grant_type === "refresh_token" &&
      (p.error === "invalid_grant" || /invalid token/i.test(String(p.reason ?? "")));
    throw new ZoomError(
      revoked
        ? "Доступ к Zoom отозван. Подключите его заново."
        : `Zoom отклонил вход (${String(p.error ?? res.status)}).`,
      res.status,
      revoked ? "revoked" : null,
    );
  }
  return p;
}

type Tokens = { access: string; refresh: string; until: string };

function tokensOf(p: Record<string, unknown>): Tokens {
  if (typeof p.access_token !== "string" || typeof p.refresh_token !== "string")
    throw new ZoomError("Zoom не выдал доступ.", 0);
  const ttl = typeof p.expires_in === "number" ? p.expires_in : 3600;
  return {
    access: p.access_token,
    refresh: p.refresh_token,
    until: new Date(Date.now() + Math.max(60, ttl - 120) * 1000).toISOString(),
  };
}

export const zoomTokenColumns = (t: Tokens) => ({
  token_cipher: encryptSecret(t.refresh),
  access_cipher: encryptSecret(t.access),
  access_until: t.until,
});

/** Код входа → доступ. */
export async function zoomExchangeCode(code: string): Promise<Tokens> {
  return tokensOf(
    await oauthPost("token", {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(),
    }),
  );
}

/** Отозвать доступ у Zoom (при отключении; ошибки не важны). */
export async function zoomRevoke(access: string): Promise<void> {
  await oauthPost("revoke", { token: access }).catch(() => {});
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Временный доступ человека; `stale` — этот Zoom уже не принял, нужен новый. */
export async function zoomAccessToken(userId: string, stale?: string): Promise<string> {
  const admin = getSupabaseAdmin();
  for (let i = 0; i < 30; i++) {
    const { data, error } = await admin
      .from("cal_zoom_accounts")
      .select("access_cipher, access_until, status")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw new ZoomError(error.message, 0);
    const row = data as {
      access_cipher: string | null;
      access_until: string | null;
      status: string;
    } | null;
    if (!row || row.status !== "ok")
      throw new ZoomError("Zoom не подключён. Подключите его заново.", 0, "revoked");
    if (row.access_cipher && row.access_until && Date.parse(row.access_until) > Date.now()) {
      const access = decrypt(row.access_cipher);
      if (access !== stale) return access;
    }
    const { data: cipher, error: leaseError } = await admin.rpc("cal_zoom_token_lease", {
      p_user: userId,
    });
    if (leaseError) throw new ZoomError(leaseError.message, 0);
    if (typeof cipher !== "string") {
      // Обновляет другой контейнер — ждём его ответа.
      await sleep(700);
      continue;
    }
    let patch: Record<string, unknown> = {};
    try {
      const t = tokensOf(
        await oauthPost("token", { grant_type: "refresh_token", refresh_token: decrypt(cipher) }),
      );
      patch = { ...zoomTokenColumns(t), last_error: null };
      return t.access;
    } catch (e) {
      if (isZoomRevoked(e)) patch = { status: "revoked", last_error: (e as Error).message };
      throw e;
    } finally {
      const { error: saveError } = await admin
        .from("cal_zoom_accounts")
        .update({ ...patch, token_lease_until: null, updated_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("token_cipher", cipher);
      if (saveError) console.error("[zoom] сохранить доступ:", saveError.message);
    }
  }
  throw new ZoomError("Доступ к Zoom обновляется слишком долго.", 0);
}

function decrypt(cipher: string): string {
  try {
    return decryptSecret(cipher);
  } catch {
    throw new ZoomError(
      "Сохранённый доступ к Zoom не прочитать — подключите заново.",
      0,
      "revoked",
    );
  }
}

async function api<T>(
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<T | null> {
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ZoomError("Zoom не отвечает.", 0);
  }
  if (res.status === 204) return null;
  const p = (await res.json().catch(() => null)) as
    | (T & { code?: number; message?: string })
    | null;
  if (!res.ok) {
    throw new ZoomError(
      res.status === 429
        ? "Zoom временно ограничил число запросов — попробуем позже."
        : `Zoom: ${p?.message ?? `HTTP ${res.status}`}`,
      res.status,
      p?.code ?? null,
    );
  }
  return p;
}

/** Запрос от имени человека; ключ не подошёл — обновить и повторить один раз. */
async function userApi<T>(userId: string, method: string, path: string, body?: unknown) {
  const token = await zoomAccessToken(userId);
  try {
    return await api<T>(token, method, path, body);
  } catch (e) {
    if (!(e instanceof ZoomError) || e.status !== 401) throw e;
    return api<T>(await zoomAccessToken(userId, token), method, path, body);
  }
}

export async function zoomMe(access: string): Promise<{ id: string; email: string | null }> {
  const r = await api<{ id?: string; email?: string }>(access, "GET", "/users/me");
  if (!r?.id) throw new ZoomError("Zoom не отдал сведения об аккаунте.", 0);
  return { id: r.id, email: r.email ?? null };
}

export type ZoomMeeting = { id: string; url: string };

async function createMeeting(userId: string, body: ZoomMeetingBody): Promise<ZoomMeeting> {
  const r = await userApi<{ id?: number | string; join_url?: string }>(
    userId,
    "POST",
    "/users/me/meetings",
    body,
  );
  const url = zoomJoinUrl(r?.join_url);
  if (!r?.id || !url) throw new ZoomError("Zoom не создал встречу.", 0);
  return { id: String(r.id), url };
}

/** Создать встречу или обновить прежнюю; прежней в Zoom нет — новая (null — ссылка та же). */
export async function zoomSaveMeeting(
  userId: string,
  meetingId: string | null,
  body: ZoomMeetingBody,
): Promise<ZoomMeeting | null> {
  if (meetingId) {
    try {
      await userApi(userId, "PATCH", `/meetings/${encodeURIComponent(meetingId)}`, body);
      return null;
    } catch (e) {
      if (!isMissing(e)) throw e;
    }
  }
  return createMeeting(userId, body);
}

/** Удалить встречу; уже удалённая — не ошибка. */
export async function zoomDeleteMeeting(userId: string, meetingId: string): Promise<void> {
  try {
    await userApi(userId, "DELETE", `/meetings/${encodeURIComponent(meetingId)}`);
  } catch (e) {
    if (!isMissing(e)) throw e;
  }
}
