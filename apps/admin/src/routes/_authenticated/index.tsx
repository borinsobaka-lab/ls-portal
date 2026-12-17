import { createFileRoute, redirect } from "@tanstack/react-router";

import { KB_URL } from "@/lib/nav-sections";

// Главная — база знаний (дашборда на портале нет, lib/launch.ts); закрытую
// AccessGate сменит на первую открытую страницу.
export const Route = createFileRoute("/_authenticated/")({
  beforeLoad: () => {
    throw redirect({ to: KB_URL });
  },
});
