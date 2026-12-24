import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Loader2, Pencil, Plus, RefreshCw, Trash2, Users } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { useConfirm } from "@/components/confirm-dialog";
import { BotForm } from "@/components/messengers/bot-form";
import { BotPeople } from "@/components/messengers/bot-people";
import { MessengersPageSkeleton } from "@/components/page-skeletons";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { InfoNote } from "@/components/ui/form-field";
import { ListItemButton } from "@/components/ui/list-item-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusChip } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { useAdminAccess } from "@/hooks/use-admin-access";
import { hasRight } from "@/lib/admin-access";
import { PORTAL_NAME } from "@/lib/brand";
import { formatDateTime } from "@/lib/format";
import { checkBot, deleteBot, getBotsConfig, saveBot } from "@/lib/messengers/bots.functions";
import {
  type BotRecord,
  botsOverviewQuery,
  invalidateBots,
  messengerErrorText,
} from "@/lib/messengers/data";
import { MESSENGER_LABEL, botLink } from "@/lib/messengers/types";

/**
 * «Управление» → «Портал» → «Чат-боты» (право «Управляет чат-ботами»,
 * решение владельца 2026-12-24): боты Telegram и MAX сколько угодно — токен,
 * включить / выключить, кто вошёл. К группе или каналу бота подключают в
 * сведениях чата (components/chats/chat-bots.tsx).
 */
export const Route = createFileRoute("/_authenticated/messengers")({
  head: () => ({ meta: [{ title: `Чат-боты — ${PORTAL_NAME}` }] }),
  pendingComponent: MessengersPageSkeleton,
  component: BotsPage,
});

type Opened = { kind: "new" } | { kind: "edit" | "people"; id: string };

function BotsPage() {
  const access = useAdminAccess();
  const { data, error } = useQuery(botsOverviewQuery);
  const config = useQuery({
    queryKey: ["messengers", "config"],
    queryFn: () => getBotsConfig(),
    staleTime: 60_000,
  });
  const [opened, setOpened] = useState<Opened | null>(null);

  if (!data && !error) return <MessengersPageSkeleton />;
  const bots = data?.bots ?? [];
  const current =
    opened && opened.kind !== "new" ? (bots.find((b) => b.id === opened.id) ?? null) : null;
  const taken = Object.fromEntries(
    bots.filter((b) => b.for_notifications).map((b) => [b.messenger, b]),
  );

  return (
    <AdminShell
      title="Чат-боты"
      actions={
        <Button onClick={() => setOpened({ kind: "new" })}>
          <Plus /> Добавить бота
        </Button>
      }
    >
      <div className="mx-auto max-w-3xl space-y-3">
        <InfoNote variant="help">
          Бот пересылает сообщения группы или канала в Telegram и MAX, а ответы из группы — обратно
          на портал. Добавьте бота здесь, затем выберите его в сведениях группы или канала. Лучше
          один чат — один бот.
        </InfoNote>
        {config.data && !config.data.ready && (
          <InfoNote variant="warning">
            {config.data.problems.map((p) => (
              <div key={p}>{p}</div>
            ))}
          </InfoNote>
        )}
        {error && !data ? (
          <InfoNote variant="warning">{messengerErrorText(error)}</InfoNote>
        ) : bots.length === 0 ? (
          <div className="rounded-lg border bg-background p-6 text-center text-sm text-muted-foreground sm:p-8">
            Ботов пока нет. Создайте бота в Telegram или MAX и добавьте его сюда.
          </div>
        ) : (
          <ul className="divide-y rounded-lg border bg-background">
            {bots.map((b) => (
              <BotRow
                key={b.id}
                bot={b}
                onEdit={() => setOpened({ kind: "edit", id: b.id })}
                onPeople={() => setOpened({ kind: "people", id: b.id })}
              />
            ))}
          </ul>
        )}
        {data && data.failed_7d > 0 && (
          <p className="text-sm text-muted-foreground">
            Не доставлено сообщений за 7 дней: {data.failed_7d}
          </p>
        )}
      </div>
      <Dialog open={!!opened} onOpenChange={(o) => !o && setOpened(null)}>
        <DialogContent className="max-w-lg">
          {opened?.kind === "people" && current ? (
            <BotPeople bot={current} />
          ) : opened ? (
            <BotForm
              key={opened.kind === "edit" ? opened.id : "new"}
              bot={current}
              taken={taken}
              gatewayField={
                hasRight(access, "portal.admin") &&
                (!!current || !bots.some((b) => b.messenger === "telegram"))
              }
              onDone={() => setOpened(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </AdminShell>
  );
}

function BotRow({
  bot,
  onEdit,
  onPeople,
}: {
  bot: BotRecord;
  onEdit: () => void;
  onPeople: () => void;
}) {
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      toast.error(messengerErrorText(e));
    } finally {
      await invalidateBots(qc);
      setBusy(false);
    }
  };
  const toggle = async (enabled: boolean) => {
    if (!enabled) {
      const ok = await confirm({
        title: `Выключить бота «${bot.title}»?`,
        description:
          "Он перестанет присылать и принимать сообщения. Чаты и вошедшие люди сохранятся — включить можно в любой момент.",
        confirmLabel: "Выключить",
      });
      if (!ok) return;
    }
    await run(async () => {
      await saveBot({
        data: {
          id: bot.id,
          messenger: bot.messenger,
          title: bot.title,
          enabled,
          forNotifications: bot.for_notifications,
        },
      });
      toast.success(enabled ? "Бот включён" : "Бот выключен");
    });
  };
  const check = () =>
    run(async () => {
      const r = await checkBot({ data: { id: bot.id } });
      if (r.ok) toast.success(`Бот @${bot.username} отвечает`);
      else toast.error(messengerErrorText(r.error ?? "Бот не ответил"));
    });
  const remove = async () => {
    const ok = await confirm({
      title: `Удалить бота «${bot.title}»?`,
      description:
        "Он отключится от всех чатов, и всем, кто в него вошёл, придётся входить заново. Переписка на портале останется. Чтобы остановить бота на время, выключите его.",
      confirmLabel: "Удалить бота",
    });
    if (ok)
      await run(async () => {
        await deleteBot({ data: { id: bot.id } });
        toast.success("Бот удалён");
      });
  };
  const item = (action: () => void) => () => {
    setMenuOpen(false);
    action();
  };

  return (
    <li className="p-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium break-words">{bot.title}</span>
            {bot.for_notifications && (
              <StatusChip tone="info" size="sm">
                Личные уведомления
              </StatusChip>
            )}
            {!bot.enabled && <StatusChip size="sm">Выключен</StatusChip>}
          </div>
          <div className="text-sm text-muted-foreground">
            {MESSENGER_LABEL[bot.messenger]}
            {bot.username && (
              <>
                {" · "}
                <a
                  className="underline-offset-2 hover:underline"
                  href={botLink(bot.messenger, bot.username)}
                  target="_blank"
                  rel="noreferrer"
                >
                  @{bot.username}
                </a>
              </>
            )}
          </div>
        </div>
        {busy && <Loader2 className="mt-1 size-4 animate-spin text-muted-foreground" />}
        <Switch
          className="mt-0.5"
          aria-label={`Бот «${bot.title}» включён`}
          checked={bot.enabled}
          disabled={busy}
          onCheckedChange={(v) => void toggle(v)}
        />
        <Popover open={menuOpen} onOpenChange={setMenuOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0"
              aria-label={`Бот «${bot.title}»: действия`}
            >
              <Ellipsis />
            </Button>
          </PopoverTrigger>
          <PopoverContent mobileSheet align="end" className="w-56 p-1">
            <ListItemButton onClick={item(onEdit)}>
              <Pencil className="text-muted-foreground" /> Настройки бота
            </ListItemButton>
            <ListItemButton onClick={item(() => void check())}>
              <RefreshCw className="text-muted-foreground" /> Проверить связь
            </ListItemButton>
            <ListItemButton
              className="text-destructive hover:text-destructive"
              onClick={item(() => void remove())}
            >
              <Trash2 /> Удалить бота
            </ListItemButton>
          </PopoverContent>
        </Popover>
      </div>
      <Button variant="outline" size="sm" className="mt-2" onClick={onPeople}>
        <Users /> Чатов: {bot.chats} · вошли: {bot.accounts}
      </Button>
      {bot.enabled && bot.last_error && (
        <InfoNote variant="warning" className="mt-2">
          {bot.last_error_at ? `${formatDateTime(bot.last_error_at)}: ` : ""}
          {messengerErrorText(`messenger_check_failed: ${bot.last_error}`)}
        </InfoNote>
      )}
      {confirmDialog}
    </li>
  );
}
