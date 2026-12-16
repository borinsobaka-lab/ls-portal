import { createClient } from "@supabase/supabase-js";

import { timedFetch } from "@/lib/telemetry/boot";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./env";
import { withSchemaRetry } from "./schema-retry";

/**
 * Браузерный клиент: сессия сотрудника в localStorage, RLS действует.
 * Нетипизированный — сгенерированных типов базы пока нет (см. CLAUDE.md).
 * `timedFetch` — обычный `fetch` с замером длительности запросов к базе
 * («Скорость и ошибки», lib/telemetry/boot.ts); пока PostgREST перечитывает
 * схему после выкладки (PGRST002), запрос повторяется — `schema-retry.ts`.
 */
export const supabase = createClient(
  SUPABASE_URL || "http://localhost",
  SUPABASE_ANON_KEY || "public-anon-key",
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
    global: { fetch: withSchemaRetry(timedFetch) },
  },
);
