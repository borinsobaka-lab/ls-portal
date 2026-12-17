import { createFileRoute, redirect } from "@tanstack/react-router";

import { DevBoardPageSkeleton } from "@/components/page-skeletons";

/**
 * Прежние «Управление» → «Сообщения об ошибках» (до 2026-12-16) — теперь
 * раздел рейки «Разработка» → «Доработки» (/dev/board). Адрес оставлен для старых ссылок.
 */
export const Route = createFileRoute("/_authenticated/bug-reports")({
  pendingComponent: DevBoardPageSkeleton,
  beforeLoad: () => {
    throw redirect({ to: "/dev/board", replace: true });
  },
});
