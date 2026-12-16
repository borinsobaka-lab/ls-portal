/**
 * Google Календарь — вход OAuth и запросы Calendar API v3 (сервер портала).
 * OAuth-клиент — переменные Coolify `GOOGLE_CALENDAR_CLIENT_ID` и
 * `GOOGLE_CALENDAR_CLIENT_SECRET` (DEPLOY.md, шаг 21), адрес возврата —
 * `ADMIN_APP_URL/api/calendar/google/callback`. Постоянный доступ человека
 * (refresh token) хранится шифртекстом (`cal_google_accounts.token_cipher`,
 * ключ — ANALYTICS_SECRETS_KEY), временный — в памяти процесса.
 */
import { createHash } from "node:crypto";

import { hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import { decryptSecret, secretsReady } from "@/lib/analytics/server/secrets.server";

import type { GoogleApiEvent, GoogleCalendarInfo, GoogleEventBody } from "./google";

const SCOPE = "https://www.googleapis.com/auth/calendar";
/** Другой адрес Google — только для проверки на стенде. */
const origin = () => process.env.GOOGLE_CALENDAR_ORIGIN?.replace(/\/+$/, "") || null;
const tokenUrl = () => `${origin() ?? "https://oauth2.googleapis.com"}/token`;
const revokeUrl = () => `${origin() ?? "https://oauth2.googleapis.com"}/revoke`;
const authUrl = () => `${origin() ?? "https://accounts.google.com"}/o/oauth2/v2/auth`;
const apiUrl = (path: string) => `${origin() ?? "https://www.googleapis.com"}/calendar/v3${path}`;

function client() {
  const id = process.env.GOOGLE_CALENDAR_CLIENT_ID?.trim();
  const secret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim();
  return id && secret ? { client_id: id, client_secret: secret } : null;
}

export function portalUrl(): string | null {
  return process.env.ADMIN_APP_URL?.replace(/\/+$/, "") || null;
}

/** Настроена ли интеграция на этом сервере. */
export function googleCalendarConfigured(): boolean {
  return !!client() && !!portalUrl() && secretsReady() && hasSupabaseAdmin();
}

/** state входа хранится в базе только хэшем. */
export const googleStateHash = (state: string) => createHash("sha256").update(state).digest("hex");

export function googleRedirectUri(): string {
  const base = portalUrl();
  if (!base) throw new Error("На сервере не задан ADMIN_APP_URL.");
  return `${base}/api/calendar/google/callback`;
}

export function googleAuthorizationUrl(state: string, loginHint?: string | null): string {
  const c = client();
  if (!c) throw new Error("google_not_configured");
  const params = new URLSearchParams({
    client_id: c.client_id,
    redirect_uri: googleRedirectUri(),
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  if (loginHint) params.set("login_hint", loginHint);
  return `${authUrl()}?${params.toString()}`;
}

/** Ошибка Google: `status` — HTTP, `reason` — причина из ответа. */
export class GoogleError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason: string | null = null,
  ) {
    super(message);
  }
}

/** Доступ отозван (или OAuth-клиент сменился) — нужно подключить заново. */
export const isRevoked = (e: unknown) =>
  e instanceof GoogleError && (e.reason === "invalid_grant" || e.reason === "unauthorized_client");

async function tokenRequest(values: Record<string, string>): Promise<Record<string, unknown>> {
  const c = client();
  if (!c) throw new GoogleError("Интеграция с Google не настроена на сервере.", 0);
  let res: Response;
  try {
    res = await fetch(tokenUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...values, ...c }).toString(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new GoogleError("Google не отвечает.", 0);
  }
  const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const reason = typeof payload.error === "string" ? payload.error : null;
    throw new GoogleError(
      reason === "invalid_grant"
        ? "Доступ к Google Календарю отозван. Подключите его заново."
        : `Google отклонил вход (${reason ?? res.status}).`,
      res.status,
      reason,
    );
  }
  return payload;
}

/** Код входа → постоянный и временный доступ. */
export async function googleExchangeCode(
  code: string,
): Promise<{ refreshToken: string | null; accessToken: string }> {
  const p = await tokenRequest({
    code,
    redirect_uri: googleRedirectUri(),
    grant_type: "authorization_code",
  });
  if (typeof p.access_token !== "string") throw new GoogleError("Google не выдал доступ.", 0);
  return {
    refreshToken: typeof p.refresh_token === "string" && p.refresh_token ? p.refresh_token : null,
    accessToken: p.access_token,
  };
}

const g = globalThis as typeof globalThis & {
  __calGoogleTokens?: Map<string, { token: string; until: number }>;
};
const tokens = (g.__calGoogleTokens ??= new Map());

/** Временный доступ человека (кэш — до истечения минус минута). */
export async function googleAccessToken(userId: string, cipher: string): Promise<string> {
  const cached = tokens.get(userId);
  if (cached && cached.until > Date.now()) return cached.token;
  let refresh: string;
  try {
    refresh = decryptSecret(cipher);
  } catch {
    throw new GoogleError(
      "Сохранённый доступ к Google не расшифровать — подключите заново.",
      0,
      "invalid_grant",
    );
  }
  const p = await tokenRequest({ refresh_token: refresh, grant_type: "refresh_token" });
  if (typeof p.access_token !== "string") throw new GoogleError("Google не выдал доступ.", 0);
  const ttl = typeof p.expires_in === "number" ? p.expires_in : 3600;
  tokens.set(userId, { token: p.access_token, until: Date.now() + (ttl - 60) * 1000 });
  return p.access_token;
}

export function forgetAccessToken(userId: string) {
  tokens.delete(userId);
}

/** Отозвать доступ у Google (при отключении; ошибки не важны). */
export async function googleRevoke(cipher: string): Promise<void> {
  try {
    const token = decryptSecret(cipher);
    await fetch(revokeUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // доступ всё равно удаляется у нас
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
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new GoogleError("Google Календарь не отвечает.", 0);
  }
  if (res.status === 204) return null;
  const payload = (await res.json().catch(() => null)) as
    | (T & { error?: { message?: string; errors?: { reason?: string }[] } })
    | null;
  if (!res.ok) {
    const reason = payload?.error?.errors?.[0]?.reason ?? null;
    throw new GoogleError(
      `Google Календарь: ${payload?.error?.message ?? `HTTP ${res.status}`}`,
      res.status,
      reason,
    );
  }
  return payload;
}

type CalendarListItem = {
  id: string;
  summary?: string;
  summaryOverride?: string;
  backgroundColor?: string;
  primary?: boolean;
  accessRole?: string;
  deleted?: boolean;
};

/** Календари аккаунта (свои и подписки, кроме удалённых). */
export async function googleCalendars(
  token: string,
  ownId: string | null,
): Promise<GoogleCalendarInfo[]> {
  const out: GoogleCalendarInfo[] = [];
  let page: string | undefined;
  for (let i = 0; i < 10; i++) {
    const q = new URLSearchParams({
      minAccessRole: "reader",
      maxResults: "250",
      fields:
        "nextPageToken,items(id,summary,summaryOverride,backgroundColor,primary,accessRole,deleted)",
    });
    if (page) q.set("pageToken", page);
    const r = await api<{ items?: CalendarListItem[]; nextPageToken?: string }>(
      token,
      "GET",
      `/users/me/calendarList?${q.toString()}`,
    );
    for (const c of r?.items ?? []) {
      if (c.deleted) continue;
      out.push({
        id: c.id,
        name: (c.summaryOverride || c.summary || c.id).slice(0, 200),
        color: c.backgroundColor ?? null,
        primary: !!c.primary,
        own: !!ownId && c.id === ownId,
        writable: c.accessRole === "owner" || c.accessRole === "writer",
      });
    }
    page = r?.nextPageToken;
    if (!page) break;
  }
  return out.sort(
    (a, b) => Number(!!b.primary) - Number(!!a.primary) || a.name.localeCompare(b.name, "ru"),
  );
}

/** События календаря за период (повторы развёрнуты). */
export async function googleEvents(
  token: string,
  calendarId: string,
  from: Date,
  to: Date,
): Promise<GoogleApiEvent[]> {
  const out: GoogleApiEvent[] = [];
  let page: string | undefined;
  for (let i = 0; i < 4 && out.length < 5000; i++) {
    const q = new URLSearchParams({
      singleEvents: "true",
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
      maxResults: "2500",
      fields:
        "nextPageToken,items(id,status,summary,description,location,htmlLink,hangoutLink,eventType,start,end,attendees(self,responseStatus),extendedProperties)",
    });
    if (page) q.set("pageToken", page);
    const r = await api<{ items?: GoogleApiEvent[]; nextPageToken?: string }>(
      token,
      "GET",
      `/calendars/${encodeURIComponent(calendarId)}/events?${q.toString()}`,
    );
    out.push(...(r?.items ?? []));
    page = r?.nextPageToken;
    if (!page) break;
  }
  return out;
}

const eventPath = (calendarId: string, eventId?: string) =>
  `/calendars/${encodeURIComponent(calendarId)}/events${eventId ? `/${encodeURIComponent(eventId)}` : ""}`;

/** Создать событие (без писем участникам). */
export async function googleInsertEvent(
  token: string,
  calendarId: string,
  body: GoogleEventBody,
): Promise<string> {
  const r = await api<{ id: string }>(
    token,
    "POST",
    `${eventPath(calendarId)}?sendUpdates=none`,
    body,
  );
  return r?.id ?? body.id;
}

/** Заменить событие целиком (и вернуть удалённое — status confirmed). */
export async function googleUpdateEvent(
  token: string,
  calendarId: string,
  eventId: string,
  body: GoogleEventBody,
): Promise<string> {
  const { id: _id, ...rest } = body;
  void _id;
  const r = await api<{ id: string }>(
    token,
    "PUT",
    `${eventPath(calendarId, eventId)}?sendUpdates=none`,
    rest,
  );
  return r?.id ?? eventId;
}

/** Удалить событие; уже удалённое — не ошибка. */
export async function googleDeleteEvent(
  token: string,
  calendarId: string,
  eventId: string,
): Promise<void> {
  try {
    await api(token, "DELETE", `${eventPath(calendarId, eventId)}?sendUpdates=none`);
  } catch (e) {
    if (e instanceof GoogleError && (e.status === 404 || e.status === 410)) return;
    throw e;
  }
}

/** Новый календарь в Google (для выгрузки портала). */
export async function googleCreateCalendar(
  token: string,
  name: string,
  tz: string,
): Promise<string> {
  const r = await api<{ id: string }>(token, "POST", "/calendars", {
    summary: name,
    description: `События из ${name}. Создан порталом — правки делайте в портале.`,
    timeZone: tz,
  });
  if (!r?.id) throw new GoogleError("Google не создал календарь.", 0);
  return r.id;
}

export async function googleDeleteCalendar(token: string, calendarId: string): Promise<void> {
  try {
    await api(token, "DELETE", `/calendars/${encodeURIComponent(calendarId)}`);
  } catch (e) {
    if (e instanceof GoogleError && (e.status === 404 || e.status === 410)) return;
    throw e;
  }
}
