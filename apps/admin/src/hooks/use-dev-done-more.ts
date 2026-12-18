import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { DEV_BOARD_KEY } from "@/components/dev/dev-board";
import { supabase } from "@/integrations/supabase/client";
import type { DevReport } from "@/lib/dev/board";
import { unwrap } from "@/lib/query";

/** Сделанные заявки сверх первых 50 (`dev_board_done`) — по 100. */
export function useDevDoneMore(firstDone: number) {
  const [extra, setExtra] = useState(0);
  const q = useQuery({
    queryKey: [...DEV_BOARD_KEY, "done", extra],
    queryFn: () =>
      unwrap<DevReport[]>(supabase.rpc("dev_board_done", { p_offset: 50, p_limit: extra })),
    enabled: extra > 0,
    placeholderData: keepPreviousData,
    meta: { errorMessage: "Не удалось загрузить заявки" },
  });
  const rows = extra > 0 ? (q.data ?? []) : [];
  const hasMore = extra === 0 ? firstDone >= 50 : rows.length >= extra;
  const onLoadMore = () => {
    if (!q.isFetching && hasMore) setExtra((n) => n + 100);
  };
  return { rows, hasMore, onLoadMore };
}
