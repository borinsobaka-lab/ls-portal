/**
 * Свои списки людей (решение владельца 2026-12-24) — окно выбора людей:
 * сохранить выбранных, потом взять список целиком и убрать лишних. Видит
 * только владелец. База — db/migrations/2026-12-24_zzzzzzzz_people_lists.sql.
 */
import { queryOptions, type QueryClient } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import { unwrap } from "@/lib/query";

export type PeopleList = { id: string; name: string; user_ids: string[]; updated_at: string };

export const peopleListsQuery = queryOptions({
  queryKey: ["people_lists"],
  queryFn: async () => (await unwrap<PeopleList[] | null>(supabase.rpc("people_lists_get"))) ?? [],
  staleTime: 5 * 60_000,
  meta: { errorMessage: "Не удалось загрузить списки людей" },
});

export async function savePeopleList(
  qc: QueryClient,
  list: { id: string | null; name: string; user_ids: string[] },
): Promise<string> {
  const id = await unwrap<string>(
    supabase.rpc("people_list_save", {
      p_id: list.id,
      p_name: list.name,
      p_users: list.user_ids,
    }),
  );
  await qc.invalidateQueries({ queryKey: peopleListsQuery.queryKey });
  return id;
}

export async function deletePeopleList(qc: QueryClient, id: string): Promise<void> {
  await unwrap(supabase.rpc("people_list_delete", { p_id: id }));
  await qc.invalidateQueries({ queryKey: peopleListsQuery.queryKey });
}

export function peopleListErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes("people_list_exists")) return "Список с таким названием уже есть";
  if (msg.includes("people_list_name")) return "Название — от 1 до 60 символов";
  if (msg.includes("people_list_too_long")) return "В списке — не больше 500 человек";
  if (msg.includes("people_lists_limit")) return "Не больше 100 списков";
  if (msg.includes("people_list_not_found")) return "Список уже удалён";
  return msg;
}
