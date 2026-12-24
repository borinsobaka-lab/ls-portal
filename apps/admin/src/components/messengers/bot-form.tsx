import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormField, InfoNote, SwitchRow } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { saveBot } from "@/lib/messengers/bots.functions";
import { type BotRecord, invalidateBots, messengerErrorText } from "@/lib/messengers/data";
import { MESSENGERS, MESSENGER_LABEL, type Messenger } from "@/lib/messengers/types";

const TIPS = {
  title: "Так бота видят на портале — в этом списке и при выборе в настройках группы или канала.",
  token:
    "Секретный ключ бота, выдаётся при его создании. Хранится зашифрованным, на портале не показывается.",
  notifications:
    "Через этого бота люди получают копии своих уведомлений: задачи, встречи, упоминания. Такой бот один на мессенджер.",
  gateway:
    "Если сервер портала не достаёт до api.telegram.org, запросы идут через шлюз Cloudflare (deploy/telegram-bot-proxy). Пусто — напрямую.",
  gatewaySecret: "Тот же секрет, что в переменной GATEWAY_SECRET шлюза.",
};

/** Новый бот или настройки прежнего (`bot`). */
export function BotForm({
  bot,
  taken,
  gatewayField,
  onDone,
}: {
  bot: BotRecord | null;
  /** Кто сейчас шлёт личные уведомления — по мессенджерам. */
  taken: Partial<Record<Messenger, BotRecord>>;
  /** Показать шлюз Telegram: суперадминистратору — у прежнего бота и у самого первого. */
  gatewayField: boolean;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [messenger, setMessenger] = useState<Messenger>(bot?.messenger ?? "telegram");
  const [title, setTitle] = useState(bot?.title ?? "");
  const [token, setToken] = useState("");
  const [forNotifications, setForNotifications] = useState(bot?.for_notifications ?? false);
  const [gatewayUrl, setGatewayUrl] = useState(bot?.gateway_url ?? "");
  const [gatewaySecret, setGatewaySecret] = useState("");
  const [saving, setSaving] = useState(false);
  const other = taken[messenger];
  const showGateway = gatewayField && messenger === "telegram";

  const save = async () => {
    if (!title.trim()) return void toast.error("Укажите название");
    if (!bot?.has_token && !token.trim()) return void toast.error("Вставьте токен бота");
    setSaving(true);
    try {
      const r = await saveBot({
        data: {
          id: bot?.id ?? null,
          messenger,
          title: title.trim(),
          enabled: bot?.enabled ?? true,
          forNotifications,
          ...(token.trim() ? { token: token.trim() } : {}),
          ...(showGateway && gatewayUrl !== (bot?.gateway_url ?? "") ? { gatewayUrl } : {}),
          ...(showGateway && gatewaySecret ? { gatewaySecret } : {}),
        },
      });
      toast.success(bot ? "Сохранено" : `Бот @${r.username} добавлен и работает`);
      await invalidateBots(qc);
      onDone();
    } catch (e) {
      toast.error(messengerErrorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{bot ? "Настройки бота" : "Новый бот"}</DialogTitle>
        <DialogDescription>
          {bot
            ? `${MESSENGER_LABEL[messenger]}${bot.username ? ` · @${bot.username}` : ""}`
            : "Сначала создайте бота в мессенджере, затем вставьте его токен сюда."}
        </DialogDescription>
      </DialogHeader>
      <DialogForm onSubmit={save}>
        <DialogBody>
          <div className="space-y-4">
            {!bot && (
              <>
                <FormField label="Мессенджер" htmlFor={null}>
                  <SegmentedControl
                    aria-label="Мессенджер"
                    fullWidth
                    value={messenger}
                    onChange={setMessenger}
                    options={MESSENGERS.map((m) => ({ value: m, label: MESSENGER_LABEL[m] }))}
                  />
                </FormField>
                <HowTo messenger={messenger} />
              </>
            )}
            <FormField label="Название" required tip={TIPS.title}>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={100}
                placeholder="Например, «Собственники — Сибирь»"
              />
            </FormField>
            <FormField label="Токен бота" required={!bot?.has_token} tip={TIPS.token}>
              <Input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={
                  bot?.has_token ? "Задан — введите новый, чтобы заменить" : "Вставьте токен"
                }
              />
            </FormField>
            <SwitchRow
              title="Личные уведомления"
              tip={TIPS.notifications}
              hint={
                forNotifications && other && other.id !== bot?.id
                  ? `Сейчас их шлёт «${other.title}» — после сохранения перейдут сюда, и людям нужно будет войти в этого бота`
                  : "Для групп и каналов включать не нужно"
              }
              checked={forNotifications}
              onCheckedChange={setForNotifications}
            />
            {showGateway && (
              <>
                <FormField label="Шлюз Telegram" optional tip={TIPS.gateway}>
                  <Input
                    value={gatewayUrl}
                    onChange={(e) => setGatewayUrl(e.target.value)}
                    placeholder="https://tg-proxy.example.workers.dev"
                  />
                </FormField>
                {gatewayUrl && (
                  <FormField label="Секрет шлюза" optional tip={TIPS.gatewaySecret}>
                    <Input
                      type="password"
                      autoComplete="off"
                      value={gatewaySecret}
                      onChange={(e) => setGatewaySecret(e.target.value)}
                      placeholder={
                        bot?.has_gateway_secret ? "Задан — введите новый, чтобы заменить" : ""
                      }
                    />
                  </FormField>
                )}
              </>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onDone} disabled={saving}>
            Отмена
          </Button>
          <Button type="submit" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            {bot ? "Сохранить" : "Добавить бота"}
          </Button>
        </DialogFooter>
      </DialogForm>
    </>
  );
}

/** Где взять токен. */
function HowTo({ messenger }: { messenger: Messenger }) {
  return messenger === "telegram" ? (
    <InfoNote>
      Откройте в Telegram <HowToLink href="https://t.me/BotFather">@BotFather</HowToLink>, отправьте
      ему <b>/newbot</b>, задайте имя и адрес бота — в ответ придёт токен.
    </InfoNote>
  ) : (
    <InfoNote>
      Бота создают в <HowToLink href="https://business.max.ru/">MAX для бизнеса</HowToLink>: профиль
      организации → «Чат-боты». Токен появится, когда MAX проверит бота — до 48 часов. У одной
      организации может быть не больше 5 ботов.
    </InfoNote>
  );
}

function HowToLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-2"
    >
      {children} <ExternalLink className="size-3" />
    </a>
  );
}
