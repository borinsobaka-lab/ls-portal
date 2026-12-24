import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { PersonChip } from "@/components/people/person-card";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusChip } from "@/components/ui/status-chip";
import {
  type BotDetails,
  type BotRecord,
  botDetailsQuery,
  invalidateBots,
  messengerErrorText,
  unlinkBotAccount,
} from "@/lib/messengers/data";
import { MESSENGER_LABEL } from "@/lib/messengers/types";
import { formatDate } from "@/lib/format";

type Person = BotDetails["people"][number];
const VIA_LABEL = {
  link: "по ссылке из портала",
  email: "почтой и кодом",
  login: "логином Platrum",
} as const;
const STATE = {
  on: { label: "Вошёл", tone: "positive" },
  blocked: { label: "Остановил бота", tone: "warning" },
  no_access: { label: "Нет доступа к порталу", tone: "negative" },
  none: { label: "Не вошёл", tone: "neutral" },
} as const;

/** Чаты бота и кто из людей в нём вошёл. */
export function BotPeople({ bot }: { bot: BotRecord }) {
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const { data, isPending } = useQuery(botDetailsQuery(bot.id));
  const unlink = async (p: Person) => {
    const ok = await confirm({
      title: `Отключить ${p.name}?`,
      description: "Бот перестанет присылать сообщения этому человеку, пока он не войдёт снова.",
      confirmLabel: "Отключить",
    });
    if (!ok || !p.account_id) return;
    try {
      await unlinkBotAccount(p.account_id);
      await invalidateBots(qc);
    } catch (e) {
      toast.error(messengerErrorText(e));
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{bot.title}</DialogTitle>
        <DialogDescription>
          {MESSENGER_LABEL[bot.messenger]}
          {bot.username ? ` · @${bot.username}` : ""}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        {isPending ? (
          <Loader2 className="mx-auto my-8 size-5 animate-spin text-muted-foreground" />
        ) : (
          <div className="space-y-5">
            <section>
              <h3 className="mb-1 text-sm font-semibold">Группы и каналы</h3>
              {data?.chats.length ? (
                <ul className="divide-y">
                  {data.chats.map((c) => (
                    <li key={c.chat_id} className="flex items-baseline gap-3 py-2 text-sm">
                      <span className="min-w-0 flex-1">
                        {c.title}
                        {c.channel && <span className="text-muted-foreground"> · канал</span>}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        вошли {c.linked} из {c.members}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Бот пока не выбран ни в одном чате: откройте группу или канал → «Сведения о чате»
                  → «Чат-боты».
                </p>
              )}
            </section>
            <section>
              <h3 className="mb-1 text-sm font-semibold">Кто вошёл в бота</h3>
              {data?.people.length ? (
                <ul className="divide-y">
                  {data.people.map((p) => (
                    <li
                      key={p.user_id}
                      className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2"
                    >
                      <span className="min-w-0 flex-1 basis-48">
                        <PersonChip userId={p.user_id} />
                        {p.linked_at && (
                          <span className="block text-xs text-muted-foreground">
                            {[
                              p.username ? `@${p.username}` : p.display_name,
                              `${formatDate(p.linked_at)} ${p.linked_via ? VIA_LABEL[p.linked_via] : ""}`,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-2">
                        <StatusChip tone={STATE[p.state].tone} size="sm">
                          {STATE[p.state].label}
                        </StatusChip>
                        {p.account_id && (
                          <Button variant="ghost" size="sm" onClick={() => void unlink(p)}>
                            Отключить
                          </Button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">Пока никто не вошёл.</p>
              )}
            </section>
          </div>
        )}
      </DialogBody>
      {confirmDialog}
    </>
  );
}
