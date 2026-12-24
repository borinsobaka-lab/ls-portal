/**
 * Чат-боты группы или канала — блок в сведениях чата: владелец и админы
 * выбирают бота Telegram и бота MAX, участник подключается сам, все видят,
 * кто из участников получает сообщения в мессенджер. Права и состав — у базы
 * (db/migrations/2026-12-25_chat_bots.sql).
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Send } from "lucide-react";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { PersonChip } from "@/components/people/person-card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusChip } from "@/components/ui/status-chip";
import { useBotConnect } from "@/hooks/use-bot-connect";
import { chatMembersQuery } from "@/lib/chats/data";
import type { ChatRow } from "@/lib/chats/types";
import {
  type ChatBotMember,
  type ChatBots,
  chatBotMembersQuery,
  chatBotsQuery,
  invalidateBots,
  messengerErrorText,
  setChatBot,
  unlinkChatMember,
} from "@/lib/messengers/data";
import { MESSENGERS, MESSENGER_LABEL, type Messenger, botLink } from "@/lib/messengers/types";

const NONE = "none";
const TIPS = {
  bot: "Сообщения чата приходят участникам в мессенджер — тем, кто вошёл в бота. Лучше один чат — один бот: тогда человек просто пишет боту, и сообщение сразу попадает в чат.",
};

type ChatBot = ChatBots["bots"][number];
/** Участник чата и его вход в бота. */
type Row = Pick<ChatBotMember, "user_id" | "account_id"> & {
  state: ChatBotMember["state"] | "none";
};

export function ChatBotsBlock({ chat, open }: { chat: ChatRow; open: boolean }) {
  const { data } = useQuery({ ...chatBotsQuery(chat.id), enabled: open });
  const members = useQuery({
    ...chatBotMembersQuery(chat.id),
    enabled: open && !!data?.bots.length,
  });
  const people = useQuery({ ...chatMembersQuery(chat.id), enabled: open && !!data?.bots.length });
  const [shown, setShown] = useState<Messenger | null>(null);
  // Участнику без ботов показывать нечего; админу — подсказка, где их взять.
  if (!data || (data.bots.length === 0 && !data.options)) return null;
  const channel = !!chat.settings?.channel;
  const rows = (m: Messenger): Row[] =>
    (people.data ?? []).map((p) => {
      const r = members.data?.find((x) => x.messenger === m && x.user_id === p.user_id);
      return { user_id: p.user_id, state: r?.state ?? "none", account_id: r?.account_id ?? null };
    });
  const listed = data.bots.find((b) => b.messenger === shown);
  return (
    <div className="space-y-3 border-b p-4">
      <div>
        <h3 className="text-sm font-semibold">Чат-боты</h3>
        <p className="text-sm text-muted-foreground">
          {channel
            ? "Посты канала приходят и в мессенджер. Написать в канал оттуда нельзя."
            : "Сообщения группы приходят и в мессенджер, а ответы оттуда — в группу."}
        </p>
      </div>
      {data.options &&
        (data.options.length === 0 && data.bots.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Ботов пока нет — их добавляют в «Управление» → «Чат-боты».
          </p>
        ) : (
          MESSENGERS.map((m) => (
            <BotSelect
              key={m}
              chatId={chat.id}
              messenger={m}
              bot={data.bots.find((b) => b.messenger === m)}
              options={(data.options ?? []).filter((o) => o.messenger === m)}
            />
          ))
        ))}
      {data.bots.map((b) => (
        <BotRow
          key={b.bot_id}
          bot={b}
          members={rows(b.messenger)}
          onShow={() => setShown(b.messenger)}
        />
      ))}
      <Dialog open={!!listed} onOpenChange={(o) => !o && setShown(null)}>
        <DialogContent className="max-w-lg">
          {listed && (
            <MembersDialog chatId={chat.id} bot={listed} members={rows(listed.messenger)} />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function BotSelect({
  chatId,
  messenger,
  bot,
  options,
}: {
  chatId: string;
  messenger: Messenger;
  bot: ChatBot | undefined;
  options: NonNullable<ChatBots["options"]>;
}) {
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  if (!bot && options.length === 0) return null;
  const change = async (value: string) => {
    const next = value === NONE ? null : value;
    if (next === (bot?.bot_id ?? null)) return;
    if (bot) {
      const ok = await confirm({
        title: next ? "Сменить бота?" : `Отключить бота «${bot.title}»?`,
        description: next
          ? `Участникам придётся войти в нового бота, прежний «${bot.title}» замолчит в этом чате.`
          : `Сообщения этого чата перестанут приходить в ${MESSENGER_LABEL[messenger]}.`,
        confirmLabel: next ? "Сменить" : "Отключить",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await setChatBot(chatId, messenger, next);
      toast.success(next ? "Бот подключён — участникам осталось войти в него" : "Бот отключён");
    } catch (e) {
      toast.error(messengerErrorText(e));
    } finally {
      await invalidateBots(qc);
      setBusy(false);
    }
  };
  return (
    <FormField label={`Бот ${MESSENGER_LABEL[messenger]}`} tip={TIPS.bot}>
      <Select value={bot?.bot_id ?? NONE} disabled={busy} onValueChange={(v) => void change(v)}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>Без бота</SelectItem>
          {bot && !options.some((o) => o.bot_id === bot.bot_id) && (
            <SelectItem value={bot.bot_id}>{bot.title} — выключен</SelectItem>
          )}
          {options.map((o) => (
            <SelectItem key={o.bot_id} value={o.bot_id}>
              {o.title}
              {o.other_chats > 0 && (
                <span className="text-muted-foreground">
                  {" "}
                  · уже в других чатах: {o.other_chats}
                </span>
              )}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {confirmDialog}
    </FormField>
  );
}

function BotRow({ bot, members, onShow }: { bot: ChatBot; members: Row[]; onShow: () => void }) {
  const { connect, connecting } = useBotConnect();
  const label = MESSENGER_LABEL[bot.messenger];
  const on = members.filter((m) => m.state === "on" || m.state === "off").length;
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center gap-2 text-sm">
        <span className="min-w-0 flex-1 truncate font-medium">
          {label} · {bot.title}
        </span>
        {!bot.enabled ? (
          <StatusChip size="sm">Бот выключен</StatusChip>
        ) : bot.my_state === "on" ? (
          <StatusChip tone="positive" size="sm">
            Вы подключены
          </StatusChip>
        ) : null}
      </div>
      {bot.enabled && bot.my_state === "blocked" && (
        <p className="text-sm text-destructive">
          Вы остановили этого бота — откройте его и нажмите «Запустить».
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {bot.enabled && bot.username && bot.my_state === "none" && (
          <Button
            size="sm"
            disabled={connecting === bot.bot_id}
            onClick={() => void connect(bot.bot_id)}
          >
            {connecting === bot.bot_id ? <Loader2 className="animate-spin" /> : <Send />}
            Получать в {label}
          </Button>
        )}
        {bot.enabled && bot.username && bot.my_state !== "none" && (
          <Button size="sm" variant="outline" asChild>
            <a href={botLink(bot.messenger, bot.username)} target="_blank" rel="noreferrer">
              <ExternalLink /> Открыть бота
            </a>
          </Button>
        )}
        {members.length > 0 && (
          <Button size="sm" variant="outline" onClick={onShow}>
            Вошли: {on} из {members.length}
          </Button>
        )}
      </div>
    </div>
  );
}

const STATES = [
  { state: "on", label: "Вошёл", tone: "positive" },
  { state: "off", label: "Вошёл, чат без уведомлений", tone: "neutral" },
  { state: "blocked", label: "Остановил бота", tone: "warning" },
  { state: "none", label: "Не вошёл", tone: "neutral" },
] as const;

/** Кто из участников чата вошёл в бота. */
function MembersDialog({ chatId, bot, members }: { chatId: string; bot: ChatBot; members: Row[] }) {
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const unlink = async (accountId: string) => {
    const ok = await confirm({
      title: "Отключить человека от бота?",
      description:
        "Бот перестанет присылать ему сообщения всех своих чатов, пока человек не войдёт снова. Из чата на портале он не пропадёт.",
      confirmLabel: "Отключить",
    });
    if (!ok) return;
    try {
      await unlinkChatMember(chatId, accountId);
      await invalidateBots(qc);
    } catch (e) {
      toast.error(messengerErrorText(e));
    }
  };
  const rows = STATES.flatMap((s) =>
    members.filter((m) => m.state === s.state).map((m) => ({ ...m, ...s })),
  );
  return (
    <>
      <DialogHeader>
        <DialogTitle>Кто получает в {MESSENGER_LABEL[bot.messenger]}</DialogTitle>
        <DialogDescription>
          Сообщения приходят только тем, кто вошёл в бота «{bot.title}».
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <ul className="divide-y">
          {rows.map((m) => (
            <li key={m.user_id} className="flex min-h-12 items-center gap-2 py-1.5">
              <PersonChip userId={m.user_id} className="flex-1" />
              <span className="flex items-center gap-2">
                <StatusChip tone={m.tone} size="sm">
                  {m.label}
                </StatusChip>
                {m.account_id && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void unlink(m.account_id as string)}
                  >
                    Отключить
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      </DialogBody>
      {confirmDialog}
    </>
  );
}
