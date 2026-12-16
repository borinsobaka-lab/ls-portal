/** Запрос чек-листов «Что тестировать» (RPC dev_tests). */
import { useQuery } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import { DEV_TESTS_KEY, type DevTestPlan } from "@/lib/dev/tests";
import { unwrap } from "@/lib/query";

export function useDevTests() {
  return useQuery({
    queryKey: DEV_TESTS_KEY,
    queryFn: () => unwrap<DevTestPlan[]>(supabase.rpc("dev_tests")),
    meta: { errorMessage: "Не удалось загрузить «Что тестировать»" },
  });
}
