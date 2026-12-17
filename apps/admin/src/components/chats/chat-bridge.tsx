/**
 * Чаты ↔ Telegram и MAX в интерфейсе портала: отметка «через Telegram» у
 * сообщения, переключатель бота в настройках группы, значки участников,
 * вошедших в бота, и карточка «Мессенджеры» в личных настройках
 * (db/migrations/2026-12-17_zzz_chat_bridge.sql).
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { SwitchRow } from "@/components/ui/form-field";
import { StatusChip } from "@/components/ui/status-chip";
import { Send, ExternalLink, Loader2 } from "lucide-react";
import {
  bridgeErrorText,
  bridgeLinkStart,
  bridgeSet,
  bridgeStatusQuery,
  bridgeUnlink,
} from "@/lib/chats/bridge/data";
import { MESSENGER_LABEL, type Messenger, botLink } from "@/lib/chats/bridge/logic";
import type { ChatRow } from "@/lib/chats/types";
import { formatDate } from "@/lib/format";

/** «через Telegram» у сообщения, пришедшего из мессенджера. */
export function ViaMark({ via }: { via: Messenger | null | undefined }) {
  if (!via) return null;
  return (
    <span
      className="inline-flex items-center gap-0.5"
      title={`Отправлено через бота ${MESSENGER_LABEL[via]}`}
    >
      <Send className="size-3" /> через {MESSENGER_LABEL[via]}
    </span>
  );
}

/** Переключатель «Бот Telegram и MAX» в настройках группы (владелец и админы). */
export function BridgeSettings({
  chat,
  onSaved,
}: {
  chat: ChatRow;
  onSaved: () => Promise<unknown> | void;
}) {
  const qc = useQueryClient();
  const status = useQuery(bridgeStatusQuery);
  const [busy, setBusy] = useState(false);
  const on = !!chat.settings?.bridge;
  const bots = status.data?.bots ?? [];
  if (!on && bots.length === 0) return null;
  const run = async (v: boolean) => {
    setBusy(true);
    try {
      await bridgeSet(chat.id, v);
      await onSaved();
      await qc.invalidateQueries({ queryKey: ["chat-bridge"] });
      toast.success(
        v ? "Бот подключён: участники с ботом получат сообщения в мессенджер" : "Бот отключён",
      );
    } catch (e) {
      toast.error(bridgeErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SwitchRow
      title="Бот Telegram и MAX"
      hint={`Участники, вошедшие в бота (${bots.map((b) => MESSENGER_LABEL[b.messenger]).join(", ") || "мессенджеры"}), получают сообщения группы в мессенджер и отвечают оттуда`}
      checked={on}
      disabled={busy}
      onCheckedChange={(v) => void run(v)}
    />
  );
}

export function MemberMessengers({ list }: { list: Messenger[] | undefined }) {
  if (!list?.length) return null;
  return (
    <StatusChip tone="info" size="sm">
      <Send className="size-3" /> {list.map((m) => MESSENGER_LABEL[m]).join(", ")}
    </StatusChip>
  );
}

/** «Уведомления» → «Настройки» → «Мессенджеры»: подключить бота к себе. */
export function MessengerAccounts() {
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const status = useQuery(bridgeStatusQuery);
  const [busy, setBusy] = useState<Messenger | null>(null);
  if (status.isPending) return <Loader2 className="size-5 animate-spin text-muted-foreground" />;
  const bots = status.data?.bots ?? [];
  if (bots.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        Боты мессенджеров пока не настроены. Их подключает администратор портала.
      </p>
    );
  const connect = async (m: Messenger) => {
    // Окно открываем сразу (по нажатию), адрес — когда придёт токен:
    // иначе браузер заблокирует его как всплывающее.
    const win = window.open("about:blank", "_blank");
    setBusy(m);
    try {
      const r = await bridgeLinkStart(m);
      const url = botLink(m, r.username, r.token);
      if (win) win.location.href = url;
      else window.location.href = url;
      toast.success(`Откройте ${MESSENGER_LABEL[m]} и нажмите «Запустить» — бот узнает вас`);
      window.setTimeout(() => void qc.invalidateQueries({ queryKey: ["chat-bridge"] }), 15_000);
    } catch (e) {
      win?.close();
      toast.error(bridgeErrorText(e));
    } finally {
      setBusy(null);
    }
  };
  const unlink = async (m: Messenger) => {
    if (
      !(await confirm({
        title: `Отключить ${MESSENGER_LABEL[m]}?`,
        description: "Сообщения из чатов портала перестанут приходить в мессенджер.",
        confirmLabel: "Отключить",
      }))
    )
      return;
    try {
      await bridgeUnlink(m);
      await qc.invalidateQueries({ queryKey: ["chat-bridge"] });
    } catch (e) {
      toast.error(bridgeErrorText(e));
    }
  };
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Сообщения из чатов портала, где подключён бот, придут в мессенджер с подписью, кто и где
        написал; ответ в мессенджере уйдёт в чат от вашего имени.
      </p>
      {bots.map((b) => {
        const acc = status.data?.accounts.find((a) => a.messenger === b.messenger);
        return (
          <div
            key={b.messenger}
            className="flex flex-wrap items-center gap-3 rounded-lg border p-3"
          >
            <div className="min-w-0 flex-1">
              <div className="font-medium">{MESSENGER_LABEL[b.messenger]}</div>
              <div className="text-sm text-muted-foreground">
                {acc
                  ? `Подключено${acc.display_name ? ` — ${acc.display_name}` : ""}${acc.username ? ` (@${acc.username})` : ""}, ${formatDate(acc.linked_at)}`
                  : `Бот @${b.username}`}
              </div>
              {acc?.blocked && (
                <div className="text-sm text-destructive">
                  Бот остановлен в мессенджере — напишите ему, чтобы сообщения снова приходили.
                </div>
              )}
            </div>
            {acc ? (
              <>
                <Button variant="outline" asChild>
                  <a href={botLink(b.messenger, b.username)} target="_blank" rel="noreferrer">
                    <ExternalLink /> Открыть бота
                  </a>
                </Button>
                <Button variant="ghost" onClick={() => void unlink(b.messenger)}>
                  Отключить
                </Button>
              </>
            ) : (
              <Button disabled={busy === b.messenger} onClick={() => void connect(b.messenger)}>
                {busy === b.messenger ? <Loader2 className="animate-spin" /> : <Send />} Подключить
              </Button>
            )}
          </div>
        );
      })}
      {confirmDialog}
      <p className="text-xs text-muted-foreground">
        В боте можно войти и без этой кнопки: почтой портала (код придёт в письме) или логином и
        паролем Platrum.
      </p>
    </div>
  );
}
