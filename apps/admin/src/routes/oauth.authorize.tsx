import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { AgentAccessFields, type AgentAccess } from "@/components/agents/access-fields";
import { AgentAuthorizePageSkeleton } from "@/components/page-skeletons";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoNote } from "@/components/ui/form-field";
import { supabase } from "@/integrations/supabase/client";
import { PORTAL_NAME, PORTAL_TITLE } from "@/lib/brand";
import {
  decideAuthorization,
  describeAuthorization,
  type AuthorizeView,
} from "@/lib/mcp/agents.functions";

/**
 * «Подключить ИИ-агента» — страница согласия OAuth (MCP.md): сюда приложение
 * (Claude, ChatGPT, Claude Code…) отправляет человека, когда тот подключает
 * портал. Человек видит, кто просит доступ, выбирает разделы и режим и
 * нажимает «Разрешить» — браузер возвращается в приложение с кодом. Без входа
 * — сначала экран входа, потом обратно сюда. Страница без каркаса портала.
 */
export const Route = createFileRoute("/oauth/authorize")({
  head: () => ({ meta: [{ title: `Подключить ИИ-агента — ${PORTAL_NAME}` }] }),
  validateSearch: (search: Record<string, unknown>): Record<string, unknown> => search,
  pendingComponent: AgentAuthorizePageSkeleton,
  component: AuthorizePage,
});

function AuthorizePage() {
  const navigate = useNavigate();
  const search = Route.useSearch();
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let alive = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (!alive) return;
      if (data.session) setSignedIn(true);
      else
        void navigate({
          to: "/auth",
          search: { redirect: window.location.pathname + window.location.search },
          replace: true,
        });
    });
    return () => {
      alive = false;
    };
  }, [navigate]);

  const view = useQuery({
    queryKey: ["mcp", "authorize", search],
    queryFn: () => describeAuthorization({ data: { search } }),
    enabled: signedIn,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  if (!signedIn || view.isPending) return <AgentAuthorizePageSkeleton />;
  return (
    <div className="flex min-h-screen flex-col items-center justify-center soft-backdrop px-4 py-6">
      <Card className="w-full max-w-lg">
        {view.data?.ok ? (
          <Consent view={view.data} search={search} />
        ) : (
          <Problem
            text={
              view.data && !view.data.ok
                ? view.data.error
                : "Не удалось проверить запрос на подключение. Вернитесь в приложение и попробуйте ещё раз."
            }
          />
        )}
      </Card>
    </div>
  );
}

function Problem({ text }: { text: string }) {
  return (
    <>
      <CardHeader className="text-center">
        <CardTitle className="text-xl">
          <h1>Подключение не выполнено</h1>
        </CardTitle>
        <CardDescription>{PORTAL_TITLE}</CardDescription>
      </CardHeader>
      <CardContent>
        <InfoNote variant="warning">{text}</InfoNote>
      </CardContent>
    </>
  );
}

function Consent({
  view,
  search,
}: {
  view: Extract<AuthorizeView, { ok: true }>;
  search: Record<string, unknown>;
}) {
  const [access, setAccess] = useState<AgentAccess>({
    // «Управление» (пользователи, роли, оргструктура) по умолчанию не отмечено,
    // даже если приложение просит всё: агент читает тексты, написанные другими
    // людьми, и такое право ему дают только осознанно.
    sections: (view.requested.sections.length > 0
      ? view.requested.sections
      : view.openSections
    ).filter((s) => s !== "manage"),
    canWrite: view.requested.write,
    compact: true,
  });
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = async (approve: boolean) => {
    if (approve && access.sections.length === 0) return setError("Выберите хотя бы один раздел.");
    setError(null);
    setBusy(approve ? "allow" : "deny");
    try {
      const result = await decideAuthorization({
        data: {
          search,
          approve,
          sections: access.sections,
          canWrite: access.canWrite,
          compact: access.compact,
        },
      });
      if ("redirect" in result) {
        // Возврат в приложение: его адрес проверен сервером (адреса возврата клиента).
        window.location.assign(result.redirect);
        return;
      }
      setError(result.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не получилось — попробуйте ещё раз.");
    }
    setBusy(null);
  };

  return (
    <>
      <CardHeader className="text-center">
        <CardTitle className="text-xl">
          <h1>Подключить «{view.clientName}» к порталу?</h1>
        </CardTitle>
        <CardDescription>
          {PORTAL_TITLE}. Приложение будет работать с порталом от вашего имени: видеть и делать то
          же, что можете вы, — в разделах, которые вы выберете.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <AgentAccessFields
          open={view.openSections}
          value={access}
          onChange={setAccess}
          disabled={!!busy}
        />
        <p className="text-sm text-muted-foreground">
          После подтверждения вы вернётесь в приложение: <b>{view.returnsTo}</b>
          {view.clientHost && view.clientHost !== view.returnsTo
            ? ` (приложение представилось как ${view.clientHost})`
            : ""}
          . Разрешайте, только если сами начали подключение. Отключить агента можно в любой момент:
          «Мой аккаунт» → «ИИ-агенты».
        </p>
        {error && <InfoNote variant="warning">{error}</InfoNote>}
        <div className="flex flex-wrap justify-end gap-2 max-sm:[&>*]:flex-1">
          <Button variant="outline" disabled={!!busy} onClick={() => void decide(false)}>
            {busy === "deny" && <Loader2 className="animate-spin" />}
            Отказать
          </Button>
          <Button disabled={!!busy} onClick={() => void decide(true)}>
            {busy === "allow" && <Loader2 className="animate-spin" />}
            Разрешить
          </Button>
        </div>
      </CardContent>
    </>
  );
}
