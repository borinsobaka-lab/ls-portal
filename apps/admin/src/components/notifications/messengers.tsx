/**
 * «Уведомления» → «Настройки» → «Мессенджеры»: подключить свой Telegram или
 * MAX — туда приходят копии уведомлений портала, как на почту
 * (db/migrations/2026-12-17_zzzz_messenger_notifications.sql).
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { ExternalLink, Loader2, Send } from "lucide-react";
import {
  messengerErrorText,
  messengerLinkStart,
  messengerStatusQuery,
  messengerTest,
  messengerUnlink,
} from "@/lib/messengers/data";
import { MESSENGER_LABEL, type Messenger, botLink } from "@/lib/messengers/logic";
import { formatDate } from "@/lib/format";
import { InfoNote } from "@/components/ui/form-field";

export function MessengerAccounts() {
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const status = useQuery(messengerStatusQuery);
  const [busy, setBusy] = useState<Messenger | "test" | null>(null);
  if (status.isPending) return <Loader2 className="size-5 animate-spin text-muted-foreground" />;
  const bots = status.data?.bots ?? [];
  if (bots.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        Боты мессенджеров пока не настроены. Их подключает администратор портала.
      </p>
    );
  const accounts = status.data?.accounts ?? [];
  const refresh = () => qc.invalidateQueries({ queryKey: ["messengers"] });
  const connect = async (m: Messenger) => {
    // Окно открываем сразу (по нажатию), адрес — когда придёт токен:
    // иначе браузер заблокирует его как всплывающее.
    const win = window.open("about:blank", "_blank");
    setBusy(m);
    try {
      const r = await messengerLinkStart(m);
      const url = botLink(m, r.username, r.token);
      if (win) win.location.href = url;
      else window.location.href = url;
      toast.success(`Откройте ${MESSENGER_LABEL[m]} и нажмите «Запустить» — бот узнает вас`);
      window.setTimeout(() => void refresh(), 15_000);
      window.setTimeout(() => void refresh(), 45_000);
    } catch (e) {
      win?.close();
      toast.error(messengerErrorText(e));
    } finally {
      setBusy(null);
    }
  };
  const unlink = async (m: Messenger) => {
    if (
      !(await confirm({
        title: `Отключить ${MESSENGER_LABEL[m]}?`,
        description: "Уведомления портала перестанут приходить в этот мессенджер.",
        confirmLabel: "Отключить",
      }))
    )
      return;
    try {
      await messengerUnlink(m);
      await refresh();
    } catch (e) {
      toast.error(messengerErrorText(e));
    }
  };
  const test = async () => {
    setBusy("test");
    try {
      await messengerTest();
      toast.success("Отправили — сообщение придёт в течение нескольких секунд");
    } catch (e) {
      toast.error(messengerErrorText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-3">
      <InfoNote variant="help">
        Как почта: бот присылает копию уведомлений портала — сообщения чатов, задачи, встречи. Пока
        вы смотрите на портал, копии не приходят; в «Не беспокоить» и тихие часы — без звука.
        Ответить можно только в портале. Какие уведомления присылать — колонка «Мессенджер» ниже.
      </InfoNote>
      {bots.map((b) => {
        const acc = accounts.find((a) => a.messenger === b.messenger);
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
                  Бот остановлен в мессенджере — напишите ему /start, чтобы уведомления снова
                  приходили.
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
      {accounts.length > 0 && (
        <Button variant="outline" disabled={busy === "test"} onClick={() => void test()}>
          {busy === "test" ? <Loader2 className="animate-spin" /> : <Send />} Прислать проверочное
        </Button>
      )}
      {confirmDialog}
      <p className="text-xs text-muted-foreground">
        В боте можно войти и без кнопки «Подключить»: почтой портала (код придёт в письме) или
        логином и паролем Platrum.
      </p>
    </div>
  );
}
