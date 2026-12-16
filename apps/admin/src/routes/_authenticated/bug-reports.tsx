import { createFileRoute, redirect } from "@tanstack/react-router";

import { DevPageSkeleton } from "@/components/page-skeletons";

/**
 * Прежние «Управление» → «Сообщения об ошибках» (до 2026-12-16) — теперь
 * раздел рейки «Разработка» (/dev). Адрес оставлен для старых ссылок.
 */
export const Route = createFileRoute("/_authenticated/bug-reports")({
  pendingComponent: DevPageSkeleton,
  beforeLoad: () => {
    throw redirect({ to: "/dev", replace: true });
  },
});
