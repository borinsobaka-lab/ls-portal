import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, Loader2, RefreshCw, Send } from "lucide-react";
import { toast } from "sonner";

import { AdminShell } from "@/components/admin-shell";
import { useConfirm } from "@/components/confirm-dialog";
import { MessengersPageSkeleton } from "@/components/page-skeletons";
import { PersonChip } from "@/components/people/person-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, InfoNote, SwitchRow } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/ui/status-chip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PORTAL_NAME } from "@/lib/brand";
import {
  checkChatBridgeBot,
  getChatBridgeConfig,
  saveChatBridgeBot,
} from "@/lib/chats/bridge/bridge.functions";
import {
  type BridgeAdminBot,
  bridgeAdminQuery,
  bridgeAdminUnlink,
  bridgeErrorText,
} from "@/lib/chats/bridge/data";
import { MESSENGER_LABEL, type Messenger, botLink } from "@/lib/chats/bridge/logic";
import { formatDateTime } from "@/lib/format";

/**
 * «Управление» → «Портал» → «Мессенджеры» (суперадминистратор, решение
 * владельца 2026-12-17): боты Telegram и MAX для чатов портала. Токен
 * шифрует сервер, страница видит только «задан / не задан».
 */
export const Route = createFileRoute("/_authenticated/messengers")({
  head: () => ({ meta: [{ title: `Мессенджеры — ${PORTAL_NAME}` }] }),
  pendingComponent: MessengersPageSkeleton,
  component: MessengersPage,
});

const VIA_LABEL = {
  link: "Ссылка из портала",
  email: "Почта и код",
  login: "Логин Platrum",
} as const;

const TIPS = {
  token:
    "Выдаёт @BotFather (Telegram) или платформа для партнёров MAX при создании бота. Хранится зашифрованным, на странице не показывается.",
  gateway:
    "Если сервер портала не достаёт до api.telegram.org, запросы идут через шлюз Cloudflare (deploy/telegram-bot-proxy). Пусто — напрямую.",
  gatewaySecret: "Тот же секрет, что в переменной GATEWAY_SECRET шлюза.",
};

function MessengersPage() {
  const overview = useQuery(bridgeAdminQuery);
  const config = useQuery({
    queryKey: ["chat-bridge", "config"],
    queryFn: () => getChatBridgeConfig(),
    staleTime: 60_000,
  });
  const qc = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const data = overview.data;

  if (!data) return <MessengersPageSkeleton />;

  const unlink = async (id: string, name: string) => {
    if (!(await confirm({ title: `Отключить мессенджер у ${name}?`, confirmLabel: "Отключить" })))
      return;
    try {
      await bridgeAdminUnlink(id);
      await qc.invalidateQueries({ queryKey: ["chat-bridge"] });
    } catch (e) {
      toast.error(bridgeErrorText(e));
    }
  };

  return (
    <AdminShell title="Мессенджеры">
      <div className="mx-auto max-w-4xl space-y-4">
        <InfoNote>
          Один бот на мессенджер. Сотрудник или собственник входит в бота (кнопкой «Подключить» в
          своих настройках уведомлений, почтой портала с кодом из письма или логином и паролем
          Platrum). В группе чатов владелец или админ включает «Бот Telegram и MAX» в настройках
          группы — сообщения группы приходят вошедшим в бота с подписью, кто и где написал, их
          ответы появляются в группе с пометкой «через Telegram» / «через MAX».
        </InfoNote>
        {config.data && !config.data.ready && (
          <InfoNote variant="warning">
            {config.data.problems.map((p) => (
              <div key={p}>{p}</div>
            ))}
          </InfoNote>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          {data.bots.map((b) => (
            <BotCard key={b.messenger} bot={b} webhookUrl={config.data?.webhookUrl ?? null} />
          ))}
        </div>
        <div className="flex flex-wrap gap-2 text-sm text-muted-foreground">
          <span>Групп с ботом: {data.chats}</span>
          <span>·</span>
          <span>В очереди отправки: {data.outbox_pending}</span>
          {data.outbox_failed > 0 && (
            <StatusChip tone="negative" size="sm">
              Не отправлено за 7 дней: {data.outbox_failed}
            </StatusChip>
          )}
          {data.inbox_failed > 0 && (
            <StatusChip tone="negative" size="sm">
              Не разобрано входящих за 7 дней: {data.inbox_failed}
            </StatusChip>
          )}
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Кто вошёл в ботов</CardTitle>
            <CardDescription>
              Отключить — бот перестанет присылать человеку сообщения, пока он не войдёт снова.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data.accounts.length === 0 ? (
              <p className="text-sm text-muted-foreground">Пока никто не вошёл.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Сотрудник</TableHead>
                    <TableHead>Мессенджер</TableHead>
                    <TableHead>Как вошёл</TableHead>
                    <TableHead>Был</TableHead>
                    <TableHead className="w-28" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.accounts.map((a) => (
                    <TableRow key={a.id}>
                      <TableCell>
                        <PersonChip userId={a.user_id} />
                      </TableCell>
                      <TableCell>
                        {MESSENGER_LABEL[a.messenger]}
                        {a.username
                          ? ` · @${a.username}`
                          : a.display_name
                            ? ` · ${a.display_name}`
                            : ""}
                        {a.blocked && (
                          <StatusChip tone="warning" size="sm" className="ml-2">
                            Бот остановлен
                          </StatusChip>
                        )}
                      </TableCell>
                      <TableCell>
                        {VIA_LABEL[a.linked_via]}, {formatDateTime(a.linked_at)}
                      </TableCell>
                      <TableCell>{a.last_seen_at ? formatDateTime(a.last_seen_at) : "—"}</TableCell>
                      <TableCell className="text-right">
                        <Button variant="ghost" size="sm" onClick={() => void unlink(a.id, a.name)}>
                          Отключить
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
        {confirmDialog}
      </div>
    </AdminShell>
  );
}

function BotCard({ bot, webhookUrl }: { bot: BridgeAdminBot; webhookUrl: string | null }) {
  const qc = useQueryClient();
  const m: Messenger = bot.messenger;
  const [token, setToken] = useState("");
  const [gatewayUrl, setGatewayUrl] = useState(bot.gateway_url ?? "");
  const [gatewaySecret, setGatewaySecret] = useState("");
  const [enabled, setEnabled] = useState(bot.enabled);
  const [busy, setBusy] = useState<"save" | "check" | null>(null);

  const dirty =
    token !== "" ||
    gatewaySecret !== "" ||
    enabled !== bot.enabled ||
    (m === "telegram" && gatewayUrl !== (bot.gateway_url ?? ""));

  const save = async () => {
    setBusy("save");
    try {
      const r = await saveChatBridgeBot({
        data: {
          messenger: m,
          enabled,
          ...(token ? { token } : {}),
          ...(m === "telegram" ? { gatewayUrl } : {}),
          ...(m === "telegram" && gatewaySecret ? { gatewaySecret } : {}),
        },
      });
      setToken("");
      setGatewaySecret("");
      toast.success(r.username ? `Сохранено: бот @${r.username}` : "Сохранено");
      await qc.invalidateQueries({ queryKey: ["chat-bridge"] });
    } catch (e) {
      toast.error(bridgeErrorText(e));
    } finally {
      setBusy(null);
    }
  };

  const check = async () => {
    setBusy("check");
    try {
      const r = await checkChatBridgeBot({ data: { messenger: m } });
      if (r.ok) toast.success(`Бот @${r.username} отвечает`);
      else toast.error(r.error ?? "Бот не ответил");
      await qc.invalidateQueries({ queryKey: ["chat-bridge"] });
    } catch (e) {
      toast.error(bridgeErrorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Send className="size-5" /> {MESSENGER_LABEL[m]}
          {bot.enabled ? (
            <StatusChip tone="positive" size="sm">
              Включён
            </StatusChip>
          ) : (
            <StatusChip size="sm">Выключен</StatusChip>
          )}
        </CardTitle>
        <CardDescription>
          {bot.username ? (
            <a
              className="inline-flex items-center gap-1 underline-offset-2 hover:underline"
              href={botLink(m, bot.username)}
              target="_blank"
              rel="noreferrer"
            >
              @{bot.username} <ExternalLink className="size-3" />
            </a>
          ) : (
            "Бот не подключён"
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {bot.last_error && (
          <InfoNote variant="warning">
            Ошибка {bot.last_error_at ? formatDateTime(bot.last_error_at) : ""}: {bot.last_error}
          </InfoNote>
        )}
        {bot.last_ok_at && !bot.last_error && (
          <p className="flex items-center gap-1 text-sm text-muted-foreground">
            <CheckCircle2 className="size-4 text-emerald-600" /> На связи{" "}
            {formatDateTime(bot.last_ok_at)}
          </p>
        )}
        <FormField label="Токен бота" tip={TIPS.token}>
          <Input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={bot.has_token ? "Задан — введите новый, чтобы заменить" : "Вставьте токен"}
          />
        </FormField>
        {m === "telegram" && (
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
                    bot.has_gateway_secret ? "Задан — введите новый, чтобы заменить" : ""
                  }
                />
              </FormField>
            )}
          </>
        )}
        {m === "max" && (
          <p className="text-sm text-muted-foreground">
            MAX присылает сообщения на адрес портала{" "}
            <span className="font-mono text-xs">{webhookUrl ?? "(ADMIN_APP_URL не задан)"}</span> —
            подписка оформляется сама при сохранении.
          </p>
        )}
        <SwitchRow
          title="Бот включён"
          hint="Выключенный бот не принимает и не отправляет сообщения"
          checked={enabled}
          onCheckedChange={setEnabled}
        />
        <div className="flex flex-wrap gap-2">
          <Button disabled={!dirty || busy !== null} onClick={() => void save()}>
            {busy === "save" && <Loader2 className="animate-spin" />} Сохранить
          </Button>
          <Button
            variant="outline"
            disabled={!bot.has_token || busy !== null}
            onClick={() => void check()}
          >
            {busy === "check" ? <Loader2 className="animate-spin" /> : <RefreshCw />} Проверить
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
