/**
 * Яндекс Телемост — вход OAuth Яндекса и создание встреч (сервер портала).
 * OAuth-приложение — переменные Coolify `TELEMOST_CLIENT_ID` и
 * `TELEMOST_CLIENT_SECRET` (DEPLOY.md, шаг 25), адрес возврата —
 * `ADMIN_APP_URL/api/calendar/telemost/callback`. Доступ человека — в
 * `cal_telemost_accounts` шифртекстом (ключ — ANALYTICS_SECRETS_KEY).
 *
 * API Телемоста встречу только создаёт: названия и времени у неё нет, удалить
 * нельзя. Ключ обновления живёт столько же, сколько основной, — продлеваем
 * заранее (`refresh_at`), под арендой `cal_telemost_token_lease`.
 */
import { createHash } from "node:crypto";

import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import { decryptSecret, encryptSecret, secretsReady } from "@/lib/analytics/server/secrets.server";

import { portalUrl } from "./google-api.server";
import { telemostJoinUrl, telemostTokenTimes } from "./telemost";

/** Другой адрес Яндекса — только для проверки на стенде. */
const origin = () => process.env.TELEMOST_ORIGIN?.replace(/\/+$/, "") || null;
const oauthUrl = (path: string) => `${origin() ?? "https://oauth.yandex.ru"}/${path}`;
const conferencesUrl = () =>
  `${origin() ?? "https://cloud-api.yandex.net"}/v1/telemost-api/conferences`;
const infoUrl = () => `${origin() ?? "https://login.yandex.ru"}/info?format=json`;

function client() {
  const id = process.env.TELEMOST_CLIENT_ID?.trim();
  const secret = process.env.TELEMOST_CLIENT_SECRET?.trim();
  return id && secret ? { id, secret } : null;
}

/** Настроена ли интеграция на этом сервере. */
export function telemostConfigured(): boolean {
  return !!client() && !!portalUrl() && secretsReady() && hasSupabaseAdmin();
}

/** state входа хранится в базе только хэшем. */
export const telemostStateHash = (state: string) =>
  createHash("sha256").update(state).digest("hex");

export function telemostAuthorizationUrl(state: string): string {
  const c = client();
  if (!c) throw new Error("cal_telemost_disabled");
  const q = new URLSearchParams({
    response_type: "code",
    client_id: c.id,
    redirect_uri: `${portalUrl() ?? ""}/api/calendar/telemost/callback`,
    // Дать выбрать аккаунт: в браузере чаще открыт личный, а нужен рабочий.
    force_confirm: "yes",
    // Без «устройства» Яндекс не даёт отозвать ключ при отключении.
    device_id: `ladyfitpro-${state.slice(0, 16)}`,
    device_name: "LadyFitPro",
    state,
  });
  return `${oauthUrl("authorize")}?${q.toString()}`;
}

/** Ошибка Телемоста: `status` — HTTP (0 — не ответил), `code` — код из ответа. */
export class TelemostError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

/** Доступ отозван — нужно подключить заново. */
export const isTelemostRevoked = (e: unknown) => e instanceof TelemostError && e.code === "revoked";
/** Аккаунт не из организации Яндекс 360 — встречи через API ему не создать. */
export const isTelemostRestricted = (e: unknown) =>
  e instanceof TelemostError && e.code === "ApiRestrictedToOrganizations";

async function request(url: string, init: RequestInit) {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new TelemostError("Яндекс не отвечает.", 0);
  }
  const body = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  return { res, body };
}

async function oauthPost(path: string, values: Record<string, string>) {
  const c = client();
  if (!c) throw new TelemostError("Телемост не настроен на сервере портала.", 0);
  const { res, body } = await request(oauthUrl(path), {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${c.id}:${c.secret}`).toString("base64")}`,
    },
    body: new URLSearchParams(values).toString(),
  });
  if (!res.ok) {
    const revoked =
      res.status < 500 && values.grant_type === "refresh_token" && body.error === "invalid_grant";
    throw new TelemostError(
      revoked
        ? "Доступ к Телемосту отозван. Подключите его заново."
        : `Яндекс отклонил вход (${String(body.error ?? res.status)}).`,
      res.status,
      revoked ? "revoked" : null,
    );
  }
  return body;
}

type Tokens = { access: string; refresh: string; expiresIn: number };

function tokensOf(p: Record<string, unknown>): Tokens {
  if (typeof p.access_token !== "string" || typeof p.refresh_token !== "string")
    throw new TelemostError("Яндекс не выдал доступ.", 0);
  const ttl = Number(p.expires_in);
  return {
    access: p.access_token,
    refresh: p.refresh_token,
    expiresIn: Number.isFinite(ttl) && ttl > 0 ? ttl : 3600,
  };
}

export function telemostTokenColumns(t: Tokens) {
  const times = telemostTokenTimes(t.expiresIn);
  return {
    token_cipher: encryptSecret(t.refresh),
    access_cipher: encryptSecret(t.access),
    access_until: times.until,
    refresh_at: times.refreshAt,
  };
}

/** Код входа → доступ. */
export async function telemostExchangeCode(code: string): Promise<Tokens> {
  return tokensOf(await oauthPost("token", { grant_type: "authorization_code", code }));
}

/** Отозвать доступ у Яндекса (при отключении; ошибки не важны). */
export async function telemostRevoke(access: string): Promise<void> {
  await oauthPost("revoke_token", { access_token: access }).catch(() => {});
}

function decrypt(cipher: string): string {
  try {
    return decryptSecret(cipher);
  } catch {
    throw new TelemostError(
      "Сохранённый доступ к Телемосту не прочитать — подключите заново.",
      0,
      "revoked",
    );
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Доступ человека; пора продлить или Яндекс его не принял (`stale`) — новый. */
export async function telemostAccessToken(userId: string, stale?: string): Promise<string> {
  const admin = getSupabaseAdmin();
  for (let i = 0; i < 30; i++) {
    const { data, error } = await admin
      .from("cal_telemost_accounts")
      .select("access_cipher, access_until, refresh_at, status")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw new TelemostError(error.message, 0);
    const row = data as {
      access_cipher: string;
      access_until: string;
      refresh_at: string;
      status: string;
    } | null;
    if (!row || row.status !== "ok")
      throw new TelemostError("Телемост не подключён. Подключите его заново.", 0, "revoked");
    const alive = Date.parse(row.access_until) > Date.now();
    const access = alive ? decrypt(row.access_cipher) : null;
    if (access && access !== stale && Date.parse(row.refresh_at) > Date.now()) return access;

    const { data: cipher, error: leaseError } = await admin.rpc("cal_telemost_token_lease", {
      p_user: userId,
    });
    if (leaseError) throw new TelemostError(leaseError.message, 0);
    if (typeof cipher !== "string") {
      // Продлевает другой контейнер: прежний ключ ещё годится — берём его.
      if (access && access !== stale) return access;
      await sleep(700);
      continue;
    }
    let patch: Record<string, unknown> = {};
    try {
      const t = tokensOf(
        await oauthPost("token", { grant_type: "refresh_token", refresh_token: decrypt(cipher) }),
      );
      patch = { ...telemostTokenColumns(t), last_error: null };
      return t.access;
    } catch (e) {
      if (isTelemostRevoked(e)) {
        patch = { status: "revoked", last_error: (e as Error).message };
        throw e;
      }
      // Яндекс не ответил — продлим через час, пока действует прежний ключ.
      patch = { refresh_at: new Date(Date.now() + 3_600_000).toISOString() };
      if (access && access !== stale) return access;
      throw e;
    } finally {
      const { error: saveError } = await admin
        .from("cal_telemost_accounts")
        .update({ ...patch, token_lease_until: null, updated_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("token_cipher", cipher);
      if (saveError) console.error("[telemost] сохранить доступ:", saveError.message);
    }
  }
  throw new TelemostError("Доступ к Телемосту обновляется слишком долго.", 0);
}

/** Аккаунт Яндекса — чтобы в «Интеграции» было видно, какой подключён. */
export async function telemostMe(
  access: string,
): Promise<{ id: string | null; login: string | null }> {
  const { res, body } = await request(infoUrl(), {
    headers: { Authorization: `OAuth ${access}` },
  });
  // Сведения не критичны: встречи создаются и без них.
  if (!res.ok) return { id: null, login: null };
  const text = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 200) : null);
  return { id: text(body.id), login: text(body.default_email) ?? text(body.login) };
}

export type TelemostMeeting = { id: string; url: string };

/** Создать встречу ключом `access`; входят все по ссылке, без комнаты ожидания. */
export async function telemostCreateWith(access: string): Promise<TelemostMeeting> {
  const { res, body } = await request(conferencesUrl(), {
    method: "POST",
    headers: { Authorization: `OAuth ${access}`, "Content-Type": "application/json" },
    body: JSON.stringify({ waiting_room_level: "PUBLIC" }),
  });
  if (!res.ok) {
    const code = typeof body.error === "string" ? body.error : null;
    const reason = typeof body.message === "string" ? body.message : (code ?? `HTTP ${res.status}`);
    throw new TelemostError(
      code === "ApiRestrictedToOrganizations"
        ? "Яндекс создаёт встречи из портала только аккаунтам организации в Яндекс 360 для бизнеса."
        : res.status === 429
          ? "Телемост временно ограничил число запросов — попробуем позже."
          : `Телемост: ${reason}`,
      res.status,
      code,
    );
  }
  const url = telemostJoinUrl(body.join_url);
  if (!body.id || !url) throw new TelemostError("Телемост не создал встречу.", 0);
  return { id: String(body.id), url };
}

/** Создать встречу от имени человека; ключ не подошёл — продлить и повторить один раз. */
export async function telemostCreate(userId: string): Promise<TelemostMeeting> {
  const access = await telemostAccessToken(userId);
  try {
    return await telemostCreateWith(access);
  } catch (e) {
    if (!(e instanceof TelemostError) || e.status !== 401) throw e;
    return telemostCreateWith(await telemostAccessToken(userId, access));
  }
}
