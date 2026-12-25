/** Запросы «Что тестировать»: чек-листы (RPC dev_tests) и вся переписка под одним. */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import { DEV_TESTS_KEY, type DevTestCommentsPage, type DevTestPlan } from "@/lib/dev/tests";
import { unwrap } from "@/lib/query";

export function useDevTests() {
  return useQuery({
    queryKey: DEV_TESTS_KEY,
    queryFn: () => unwrap<DevTestPlan[]>(supabase.rpc("dev_tests")),
    // Новые комментарии приносит событие Realtime (`dev_tests`), опрос — страховка.
    refetchInterval: 5 * 60_000,
    meta: { errorMessage: "Не удалось загрузить «Что тестировать»" },
  });
}

/** Все комментарии чек-листа: последние 50, раньше — `fetchNextPage`. От старых к новым. */
export function useDevTestComments(planId: string, enabled: boolean) {
  const q = useInfiniteQuery({
    queryKey: [...DEV_TESTS_KEY, "comments", planId],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      unwrap<DevTestCommentsPage>(
        supabase.rpc("dev_test_comments_list", { p_plan: planId, p_before: pageParam }),
      ),
    getNextPageParam: (last) => (last.has_more ? (last.items[0]?.created_at ?? null) : null),
    meta: { errorMessage: "Не удалось загрузить комментарии" },
  });
  const items = q.data?.pages
    .slice()
    .reverse()
    .flatMap((p) => p.items);
  return { ...q, items };
}
