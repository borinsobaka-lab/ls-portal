import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { CheckCheck, Loader2, Settings } from "lucide-react";

import { AdminShell } from "@/components/admin-shell";
import { TableToolbar } from "@/components/table-toolbar";
import { NotificationsPageSkeleton } from "@/components/page-skeletons";
import { NotifRow } from "@/components/notifications/notif-row";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PORTAL_NAME } from "@/lib/brand";
import {
  useMarkNotifRead,
  useNotifFeed,
  useNotifUnread,
  type NotifItem,
} from "@/lib/notifications/data";
import { groupByDay } from "@/lib/notifications/present";
import { normalizeNotifKindFilter, notifKindFilterGroups } from "@/lib/notifications/filter";
import { NOTIFICATIONS_SETTINGS_URL, NOTIFICATIONS_URL } from "@/lib/nav-sections";
import { openTaskLink } from "@/lib/tasks/task-window";
import { useRememberedState } from "@/hooks/use-remembered-state";

/**
 * Все уведомления человека (TASKS_CHATS_PLAN.md, «Уведомления»): лента за 90
 * дней по дням («Сегодня», «Вчера»…), «Непрочитанные», фильтр по видам
 * (раздел или один вид — lib/notifications/filter.ts), «Прочитать все».
 * Уведомление — строка списка (NotifRow) с кнопками «Прочитано» и «Перейти»;
 * нажатие на строку — то же, что «Перейти».
 */
export const Route = createFileRoute("/_authenticated/notifications/")({
  head: () => ({ meta: [{ title: `Уведомления — ${PORTAL_NAME}` }] }),
  pendingComponent: NotificationsPageSkeleton,
  component: NotificationsPage,
});

type Filter = "all" | "unread";

/** У пункта Select не бывает пустого значения — «все виды» так. */
const ALL_KINDS = "all";
const KIND_GROUPS = notifKindFilterGroups();

function NotificationsPage() {
  const [filter, setFilter] = useRememberedState<Filter>("notifications", "filter", "all");
  const [savedKind, setKind] = useRememberedState<string>("notifications", "kind", "");
  const kind = normalizeNotifKindFilter(savedKind, KIND_GROUPS);
  const feed = useNotifFeed(filter === "unread", kind);
  const unread = useNotifUnread();
  const markRead = useMarkNotifRead();
  const navigate = useNavigate();
  const items = feed.data?.pages.flat() ?? [];

  const openItem = (item: NotifItem) => {
    if (!item.read_at) void markRead([item.id]);
    // Задача — окном, как в «Задачах»; остальное — переходом.
    if (openTaskLink(item.url)) return;
    if (item.url && item.url !== NOTIFICATIONS_URL) void navigate({ to: item.url });
  };

  return (
    <AdminShell title="Уведомления">
      <div className="mx-auto max-w-3xl space-y-4">
        <TableToolbar
          sticky
          tabs={
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl
                aria-label="Какие уведомления показать"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "all", label: "Все" },
                  {
                    value: "unread",
                    label: unread ? `Непрочитанные · ${unread}` : "Непрочитанные",
                  },
                ]}
              />
              <Select
                value={kind || ALL_KINDS}
                onValueChange={(v) => setKind(v === ALL_KINDS ? "" : v)}
              >
                <SelectTrigger
                  aria-label="Вид уведомлений"
                  className="w-auto min-w-40 max-w-72 max-sm:order-last max-sm:w-full max-sm:max-w-none"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_KINDS}>Все виды</SelectItem>
                  {KIND_GROUPS.map((g) => (
                    <SelectGroup key={g.value}>
                      <SelectSeparator />
                      <SelectLabel className="text-xs font-medium text-muted-foreground">
                        {g.label}
                      </SelectLabel>
                      <SelectItem value={g.value}>Все: {g.label.toLowerCase()}</SelectItem>
                      {g.kinds.map((k) => (
                        <SelectItem key={k.value} value={k.value}>
                          {k.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
              <div className="ml-auto flex items-center gap-2">
                {unread > 0 && (
                  <Button
                    variant="outline"
                    className="max-sm:w-9 max-sm:px-0"
                    title="Прочитать все"
                    onClick={() => void markRead()}
                  >
                    <CheckCheck />
                    <span className="max-sm:sr-only">Прочитать все</span>
                  </Button>
                )}
                <Button
                  variant="outline"
                  className="max-sm:w-9 max-sm:px-0"
                  title="Настройки"
                  asChild
                >
                  <Link to={NOTIFICATIONS_SETTINGS_URL}>
                    <Settings />
                    <span className="max-sm:sr-only">Настройки</span>
                  </Link>
                </Button>
              </div>
            </div>
          }
        />

        {feed.isLoading ? (
          <div className="flex h-40 items-center justify-center rounded-xl border bg-background text-sm text-muted-foreground">
            <Loader2 className="mr-2 size-4 animate-spin" /> Загружаем…
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-xl border bg-background px-6 py-12 text-center text-sm text-muted-foreground">
            {kind
              ? filter === "unread"
                ? "Непрочитанных этого вида нет."
                : "Уведомлений этого вида нет."
              : filter === "unread"
                ? "Непрочитанных нет."
                : "Пока уведомлений нет. Здесь появятся упоминания и ответы в чатах, задачи, сроки и встречи. Сами сообщения чатов — в «Чатах»."}
          </div>
        ) : (
          <div className="space-y-5">
            {groupByDay(items).map((group) => (
              <section key={group.label} aria-label={group.label} className="space-y-2">
                <h2 className="px-1 text-xs font-semibold text-muted-foreground">{group.label}</h2>
                <ul className="divide-y overflow-hidden rounded-xl border bg-background">
                  {group.items.map((item) => (
                    <NotifRow
                      key={item.id}
                      item={item}
                      onOpen={openItem}
                      onRead={(it) => void markRead([it.id])}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}

        {feed.hasNextPage && (
          <div className="flex justify-center">
            <Button
              variant="outline"
              disabled={feed.isFetchingNextPage}
              onClick={() => void feed.fetchNextPage()}
            >
              {feed.isFetchingNextPage && <Loader2 className="animate-spin" />} Показать ещё
            </Button>
          </div>
        )}
      </div>
    </AdminShell>
  );
}
