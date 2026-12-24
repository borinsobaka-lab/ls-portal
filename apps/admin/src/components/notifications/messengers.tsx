/**
 * «Уведомления» → «Настройки» → «Мессенджеры»: свои боты Telegram и MAX —
 * бот личных уведомлений (копии, как на почту) и боты групп и каналов, где
 * человек участник (db/migrations/2026-12-25_chat_bots.sql).
 */
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Send } from "lucide-react";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { InfoNote } from "@/components/ui/form-field";
import { useBotConnect } from "@/hooks/use-bot-connect";
import {
  type BotState,
  invalidateBots,
  messengerErrorText,
  messengerStatusQuery,
  messengerTest,
  messengerUnlink,
} from "@/lib/messengers/data";
import { MESSENGER_LABEL, type Messenger, botLink } from "@/lib/messengers/types";
import { formatDate } from "@/lib/format";

export function MessengerAccounts() {
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const { connect, connecting } = useBotConnect();
  const { data } = useQuery(messengerStatusQuery);
  const [testing, setTesting] = useState(false);
  if (!data) return <Loader2 className="size-5 animate-spin text-muted-foreground" />;

  const unlink = async (bot: Omit<RowBot, "state">) => {
    const ok = await confirm({
      title: `Отключить бота ${bot.name ?? `@${bot.username}`}?`,
      description: `В ${MESSENGER_LABEL[bot.messenger]} от него больше ничего не придёт, пока вы не подключитесь снова.`,
      confirmLabel: "Отключить",
    });
    if (!ok) return;
    try {
      await messengerUnlink(bot.bot_id);
      await invalidateBots(qc);
    } catch (e) {
      toast.error(messengerErrorText(e));
    }
  };
  const test = async () => {
    setTesting(true);
    try {
      await messengerTest();
      toast.success("Отправили — сообщение придёт в течение нескольких секунд");
    } catch (e) {
      toast.error(messengerErrorText(e));
    } finally {
      setTesting(false);
    }
  };
  const row = (bot: RowBot, about: ReactNode) => (
    <BotRow
      key={bot.bot_id}
      bot={bot}
      about={about}
      busy={connecting === bot.bot_id}
      onConnect={() => void connect(bot.bot_id)}
      onUnlink={() => void unlink(bot)}
    />
  );

  return (
    <div className="space-y-5">
      {data.bots.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold">Личные уведомления</h3>
          <InfoNote variant="help">
            Бот присылает копии уведомлений портала — задачи, встречи, упоминания. Пока вы смотрите
            на портал, копии не приходят; в «Не беспокоить» и тихие часы — без звука. Что присылать
            — колонка «Мессенджер» ниже.
          </InfoNote>
          {data.bots.map((b) => {
            const acc = data.accounts.find((a) => a.bot_id === b.bot_id);
            return row(
              { ...b, state: acc ? (acc.blocked ? "blocked" : "on") : "none" },
              acc
                ? `Подключено${acc.display_name ? ` — ${acc.display_name}` : ""}, ${formatDate(acc.linked_at)}`
                : `Бот @${b.username}`,
            );
          })}
          {data.bots.some((b) => data.accounts.some((a) => a.bot_id === b.bot_id)) && (
            <Button variant="outline" disabled={testing} onClick={() => void test()}>
              {testing ? <Loader2 className="animate-spin" /> : <Send />} Прислать проверочное
            </Button>
          )}
        </div>
      )}
      {data.chat_bots.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-semibold">Группы и каналы</h3>
          <InfoNote variant="help">
            К этим чатам подключён бот: их сообщения приходят в мессенджер, а ответить в группу
            можно прямо оттуда.
          </InfoNote>
          {data.chat_bots.map((b) => row(b, b.chats.map((t) => `«${t}»`).join(", ")))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Войти можно и в самом боте: почтой портала (код придёт в письме) или логином и паролем
        Platrum.
      </p>
      {confirmDialog}
    </div>
  );
}

type RowBot = {
  bot_id: string;
  messenger: Messenger;
  username: string;
  name: string | null;
  state: BotState;
};

function BotRow({
  bot,
  about,
  busy,
  onConnect,
  onUnlink,
}: {
  bot: RowBot;
  about: ReactNode;
  busy: boolean;
  onConnect: () => void;
  onUnlink: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
      <div className="min-w-0 flex-1 basis-56">
        <div className="font-medium">
          {MESSENGER_LABEL[bot.messenger]}
          {bot.name && <span className="text-muted-foreground"> · {bot.name}</span>}
        </div>
        <div className="text-sm break-words text-muted-foreground">{about}</div>
        {bot.state === "blocked" && (
          <div className="text-sm text-destructive">
            Вы остановили этого бота — откройте его и нажмите «Запустить».
          </div>
        )}
      </div>
      {bot.state === "none" ? (
        <Button disabled={busy} onClick={onConnect}>
          {busy ? <Loader2 className="animate-spin" /> : <Send />} Подключиться
        </Button>
      ) : (
        <div className="flex items-center gap-1">
          <Button variant="outline" asChild>
            <a href={botLink(bot.messenger, bot.username)} target="_blank" rel="noreferrer">
              <ExternalLink /> Открыть бота
            </a>
          </Button>
          <Button variant="ghost" onClick={onUnlink}>
            Отключить
          </Button>
        </div>
      )}
    </div>
  );
}
