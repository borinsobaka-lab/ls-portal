/**
 * Синхронизация календаря с Google — фоновый цикл сервера портала
 * (db/migrations/2026-12-16_zz_calendar_google.sql). Раз в 15 с — кому пора
 * (`cal_google_due`):
 * - загрузка из Google (раз в 5 минут): список календарей аккаунта,
 *   события выбранных за 60 дней назад и год вперёд → `cal_google_import_store`;
 * - выгрузка в Google (события поменялись или раз в 30 минут): план по
 *   хэшам (`exportPlan`), не больше 150 действий за проход — остальное в
 *   следующий.
 * Доступ отозван — подключение «revoked», цикл его больше не трогает.
 *
 * Цикл идёт в каждом контейнере, где заданы ключи Google, и при
 * `PUSH_WORKER=off` тоже (2026-12-16: у сайта ключи есть всегда — без них не
 * подключиться, а у контейнера фоновых задач их могло не быть, и ничего не
 * синхронизировалось). Двойной работы нет: подключение берётся арендой
 * (`cal_google_claim`, 3 минуты, `skip locked`), после прохода она снимается.
 */
import { createHash } from "node:crypto";

import { getSupabaseAdmin, hasSupabaseAdmin } from "@/integrations/supabase/client.server";
import { PORTAL_NAME } from "@/lib/brand";
import { requestWorkerKick, runsBackgroundWork } from "@/lib/worker-kicks.server";

import {
  exportPlan,
  fromGoogleEvent,
  IMPORT_FUTURE_DAYS,
  IMPORT_PAST_DAYS,
  type ExportOp,
  type ExportRows,
  type GoogleCalendarInfo,
  type ImportItem,
} from "./google";
import {
  forgetAccessToken,
  GoogleError,
  googleAccessToken,
  googleCalendarConfigured,
  googleCalendars,
  googleCreateCalendar,
  googleDeleteEvent,
  googleEvents,
  googleInsertEvent,
  googleUpdateEvent,
  isRevoked,
  portalUrl,
} from "./google-api.server";

const TICK_MS = 15_000;
const IMPORT_EVERY_MS = 5 * 60_000;
const IMPORT_RETRY_MS = 15 * 60_000;
const EXPORT_RETRY_MS = 5 * 60_000;
const OPS_PER_PASS = 150;

const g = globalThis as typeof globalThis & {
  __calGoogleSync?: { started: boolean; busy: boolean; again: boolean };
};
const state = (g.__calGoogleSync ??= { started: false, busy: false, again: false });

export function startCalendarGoogleSync() {
  if (state.started || !googleCalendarConfigured()) return;
  state.started = true;
  setInterval(() => void runGoogleSync(), TICK_MS);
}

/** Будить синхронизацию: здесь же, а без ключей Google — в контейнере фоновых задач. */
export async function kickGoogleSync() {
  if (googleCalendarConfigured()) void runGoogleSync();
  else if (!runsBackgroundWork()) await requestWorkerKick("calgoogle");
}

/** Один проход по тем, кому пора (повторный вызов во время прохода — ещё один после). */
export async function runGoogleSync(): Promise<void> {
  if (!googleCalendarConfigured()) return;
  if (state.busy) {
    state.again = true;
    return;
  }
  state.busy = true;
  try {
    do {
      state.again = false;
      const { data, error } = await getSupabaseAdmin().rpc("cal_google_claim", { p_limit: 20 });
      if (error) {
        // Нет функции (миграция ещё не выполнена) — тихо до следующего прохода.
        if (!/cal_google_claim/.test(error.message))
          console.error("[google] claim:", error.message);
        return;
      }
      for (const d of (data as { user_id: string; import: boolean; export: boolean }[]) ?? []) {
        try {
          await syncAccount(d.user_id, { import: d.import, export: d.export });
        } finally {
          await getSupabaseAdmin()
            .from("cal_google_accounts")
            .update({ sync_lease_until: null })
            .eq("user_id", d.user_id);
        }
      }
    } while (state.again);
  } catch (e) {
    console.error("[google] sync:", e);
  } finally {
    state.busy = false;
  }
}

type Account = {
  user_id: string;
  token_cipher: string;
  import_enabled: boolean;
  import_calendar_ids: string[];
  own_calendar_id: string | null;
  google_calendars: GoogleCalendarInfo[];
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

async function update(userId: string, patch: Record<string, unknown>) {
  const { error } = await getSupabaseAdmin()
    .from("cal_google_accounts")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("user_id", userId);
  if (error) console.error("[google] account:", error.message);
}

async function markRevoked(userId: string, e: unknown) {
  forgetAccessToken(userId);
  await update(userId, { status: "revoked", last_error: errorText(e) });
}

export async function syncAccount(
  userId: string,
  what: { import: boolean; export: boolean },
): Promise<void> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("cal_google_accounts")
    .select(
      "user_id, token_cipher, import_enabled, import_calendar_ids, own_calendar_id, google_calendars",
    )
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return;
  const account = data as Account;
  let token: string;
  try {
    token = await googleAccessToken(userId, account.token_cipher);
  } catch (e) {
    if (isRevoked(e)) return markRevoked(userId, e);
    const retry = new Date(Date.now() + EXPORT_RETRY_MS).toISOString();
    await update(userId, {
      status: "error",
      last_error: errorText(e),
      import_due_at: retry,
      export_retry_at: retry,
    });
    return;
  }
  if (what.import) await importAccount(account, token);
  if (what.export) await exportAccount(account, token);
}

// ---- Из Google ---------------------------------------------------------------------------

async function importAccount(account: Account, token: string) {
  const userId = account.user_id;
  const admin = getSupabaseAdmin();
  try {
    const calendars = await googleCalendars(token, account.own_calendar_id);
    const ids = new Set(calendars.map((c) => c.id));
    if (account.import_enabled) {
      const from = new Date(Date.now() - IMPORT_PAST_DAYS * 86_400_000);
      const to = new Date(Date.now() + IMPORT_FUTURE_DAYS * 86_400_000);
      for (const gcal of account.import_calendar_ids) {
        // Календарь пропал из аккаунта — его события уходят.
        const items: ImportItem[] = ids.has(gcal)
          ? (await googleEvents(token, gcal, from, to))
              .map(fromGoogleEvent)
              .filter((x): x is ImportItem => !!x)
          : [];
        const { error } = await admin.rpc("cal_google_import_store", {
          p_user: userId,
          p_gcal: gcal,
          p_items: items,
        });
        if (error) throw new Error(error.message);
      }
    }
    await update(userId, {
      google_calendars: calendars,
      status: "ok",
      last_error: null,
      last_import_at: new Date().toISOString(),
      import_due_at: new Date(Date.now() + IMPORT_EVERY_MS).toISOString(),
    });
  } catch (e) {
    if (isRevoked(e) || (e instanceof GoogleError && e.status === 401))
      return markRevoked(userId, e);
    console.error("[google] import:", userId, errorText(e));
    await update(userId, {
      status: "error",
      last_error: errorText(e),
      import_due_at: new Date(Date.now() + IMPORT_RETRY_MS).toISOString(),
    });
  }
}

// ---- В Google ----------------------------------------------------------------------------

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

async function exportAccount(account: Account, token: string) {
  const userId = account.user_id;
  const admin = getSupabaseAdmin();
  const started = new Date().toISOString();
  try {
    const { data, error } = await admin.rpc("cal_google_export_rows", { p_user: userId });
    if (error) throw new Error(error.message);
    const rows = data as ExportRows | null;
    if (!rows) return;

    let target: string | null = null;
    if (rows.export_enabled) {
      if (rows.export_target === "primary") target = "primary";
      else {
        target = rows.own_calendar_id;
        if (!target) {
          target = await googleCreateCalendar(token, PORTAL_NAME, rows.tz);
          await update(userId, { own_calendar_id: target });
        }
      }
    }
    const ops = exportPlan(rows, target, { name: PORTAL_NAME, url: portalUrl() }, sha256);
    const done = await runOps(userId, token, ops.slice(0, OPS_PER_PASS));
    const finished = done === "ok" && ops.length <= OPS_PER_PASS;
    await update(userId, {
      last_export_at: new Date().toISOString(),
      export_checked_at: new Date().toISOString(),
      ...(done === "calendar_gone"
        ? // Календарь «LadyFitPro» удалили в Google — создадим заново.
          { own_calendar_id: null }
        : {}),
      ...(done === "ok" ? { status: "ok", last_error: null } : {}),
    });
    if (finished) {
      // Пока шли запросы, события могли поменяться снова — тогда метка новее.
      await admin
        .from("cal_google_accounts")
        .update({ export_dirty_at: null, export_retry_at: null })
        .eq("user_id", userId)
        .lte("export_dirty_at", started);
    } else if (done === "limited") {
      await update(userId, {
        export_retry_at: new Date(Date.now() + EXPORT_RETRY_MS).toISOString(),
      });
    }
  } catch (e) {
    if (isRevoked(e) || (e instanceof GoogleError && e.status === 401))
      return markRevoked(userId, e);
    console.error("[google] export:", userId, errorText(e));
    await update(userId, {
      status: "error",
      last_error: errorText(e),
      export_retry_at: new Date(Date.now() + EXPORT_RETRY_MS).toISOString(),
    });
  }
}

/** Выполнить план. «limited» — Google просит подождать, «calendar_gone» — нет календаря. */
async function runOps(
  userId: string,
  token: string,
  ops: ExportOp[],
): Promise<"ok" | "limited" | "calendar_gone"> {
  const admin = getSupabaseAdmin();
  for (const op of ops) {
    try {
      if (op.kind === "delete") {
        await googleDeleteEvent(token, op.gcalId, op.geventId);
        await admin
          .from("cal_google_links")
          .delete()
          .eq("user_id", userId)
          .eq("event_id", op.eventId)
          .eq("gcal_id", op.gcalId);
        continue;
      }
      let geventId: string;
      if (op.kind === "update") {
        try {
          geventId = await googleUpdateEvent(token, op.gcalId, op.geventId, op.body);
        } catch (e) {
          // Удалили в Google навсегда — создадим заново.
          if (!(e instanceof GoogleError && (e.status === 404 || e.status === 410))) throw e;
          geventId = await googleInsertEvent(token, op.gcalId, op.body);
        }
      } else {
        try {
          geventId = await googleInsertEvent(token, op.gcalId, op.body);
        } catch (e) {
          // Уже есть с нашим id (связь не успела записаться, или удалено в
          // Google) — заменяем целиком.
          if (!(e instanceof GoogleError && e.status === 409)) throw e;
          geventId = await googleUpdateEvent(token, op.gcalId, op.body.id, op.body);
        }
      }
      const { error } = await admin.from("cal_google_links").upsert(
        {
          user_id: userId,
          event_id: op.eventId,
          gcal_id: op.gcalId,
          gevent_id: geventId,
          hash: op.sign,
          synced_at: new Date().toISOString(),
        },
        { onConflict: "user_id,event_id" },
      );
      if (error) throw new Error(error.message);
    } catch (e) {
      if (e instanceof GoogleError) {
        if (
          e.status === 429 ||
          e.reason === "rateLimitExceeded" ||
          e.reason === "userRateLimitExceeded"
        ) {
          return "limited";
        }
        if (e.status === 404 && op.kind !== "delete" && op.gcalId !== "primary")
          return "calendar_gone";
        // Одно событие Google не принял (например, необычный повтор) — пропускаем, остальные идут.
        if (e.status === 400) {
          console.error("[google] event:", op.eventId, e.message);
          continue;
        }
      }
      throw e;
    }
  }
  return "ok";
}
