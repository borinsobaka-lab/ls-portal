/**
 * Меню раздела «Чаты» в боковой панели (бриф 2.6, боль № 27): блок «Чаты»
 * — «Все чаты», «Личные», «Группы»… (виды чатов), блок «Папки» — свои
 * папки и «Новая папка». У пункта — число чатов с непрочитанным; правой
 * кнопкой — «Прочитать всё» (Д.3), у своей папки — «Изменить» и «Удалить».
 * Блоки не сворачиваются. Выбранное — в адресе `?f=`.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { FolderDialog } from "@/components/chats/dialogs";
import { useConfirm } from "@/components/confirm-dialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Calendar,
  ChatRoundDots,
  ClipboardCheck,
  UserSpeakRounded,
  UsersGroupRounded,
} from "@/components/nav-icons";
import { AddCircle, Folder, FolderOpen, User } from "@/components/nav-icons-more";
import {
  SidebarNavButton,
  SidebarNavContent,
  SidebarNavGroup,
  SIDEBAR_NAV_LINK_CLASS,
} from "@/components/sidebar-nav";
import { SidebarContent, SidebarMenuItem } from "@/components/ui/sidebar";
import {
  chatErrorText,
  chatFoldersQuery,
  chatRpc,
  markAllRead,
  useChatList,
} from "@/lib/chats/data";
import {
  folderFilter,
  folderUnread,
  isChannel,
  SYSTEM_FOLDERS,
  type FolderKey,
} from "@/lib/chats/folders";
import { mergeTopics } from "@/lib/chats/topics";
import type { ChatFolder } from "@/lib/chats/types";
import { ActiveIndicator } from "@/components/ui/active-indicator";
import { tabsListClass, tabsTriggerClass } from "@/components/ui/tabs-styles";
import { useActiveIndicator } from "@/hooks/use-active-indicator";
import { cn } from "@/lib/utils";

// Иконки — Solar, как во всех меню второго уровня (`sidebar-nav.tsx`).
const ICONS = {
  all: ChatRoundDots,
  direct: User,
  channel: UserSpeakRounded,
  group: UsersGroupRounded,
  project: FolderOpen,
  event: Calendar,
  task: ClipboardCheck,
} as const;

type FolderItem = { key: FolderKey; title: string; folder?: ChatFolder };

/**
 * Папки раздела «Чаты» — виды чатов (пустые виды скрыты) и свои папки; общие
 * у меню раздела и строки папок над списком на телефоне (`ChatFolderChips`).
 */
function useChatFolderItems() {
  const { data: all = [] } = useChatList();
  // Темы — в строке своей группы: папки и счётчики считают группу один раз.
  const chats = useMemo(() => mergeTopics(all), [all]);
  const { data: folders = [] } = useQuery(chatFoldersQuery);
  const location = useRouterState({ select: (s) => s.location });
  const current = ((location.search as { f?: string }).f ?? "all") as FolderKey;
  const chatPath = location.pathname.startsWith("/chats/") ? location.pathname : "/chats";

  const hasProjectChats = chats.some((c) => c.kind === "project");
  const hasChannels = chats.some(isChannel);
  const kinds: FolderItem[] = SYSTEM_FOLDERS.filter(
    (f) =>
      (f.key !== "project" || hasProjectChats || current === "project") &&
      (f.key !== "channel" || hasChannels || current === "channel"),
  );
  const own: FolderItem[] = folders.map((f) => ({ key: f.id, title: f.title, folder: f }));
  const unreadOf = (key: FolderKey) => folderUnread(chats, folderFilter(key, folders));
  return { all, chats, folders, current, chatPath, kinds, own, unreadOf };
}

/**
 * Папки строкой над списком чатов на телефоне (решение владельца 2026-12-17:
 * переключать папки — не открывая меню раздела, как вкладки в мессенджерах).
 * Вид — как у табов во всех разделах (`ui/tabs-styles.ts`), строка листается вбок; у папки — число чатов с
 * новым. Создать и править папки — в меню раздела (повторное нажатие на
 * «Чаты» внизу).
 */
export function ChatFolderChips({ className }: { className?: string }) {
  const { current, chatPath, kinds, own, unreadOf } = useChatFolderItems();
  const items = [...kinds, ...own];
  const rowRef = useRef<HTMLElement>(null);
  // Выбранная папка — в видимой части строки (листаем только саму строку).
  useEffect(() => {
    const row = rowRef.current;
    const el = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !el) return;
    if (
      el.offsetLeft < row.scrollLeft ||
      el.offsetLeft + el.offsetWidth > row.scrollLeft + row.clientWidth
    )
      row.scrollLeft = el.offsetLeft - 8;
  }, [current, items.length]);
  const indicator = useActiveIndicator(
    rowRef,
    "a",
    '[aria-current="page"]',
    "aria-current",
    "chat-folders",
  );
  if (items.length < 2) return null;
  return (
    <div className={cn("shrink-0 border-b p-2", className)}>
      <nav
        ref={rowRef}
        aria-label="Папки чатов"
        className={cn(tabsListClass, "flex justify-start")}
      >
        <ActiveIndicator indicator={indicator} />
        {items.map((it) => {
          const active = current === it.key;
          const unread = unreadOf(it.key);
          return (
            <Link
              key={it.key}
              to={chatPath}
              search={it.key === "all" ? {} : { f: it.key }}
              aria-current={active ? "page" : undefined}
              className={cn(
                tabsTriggerClass,
                "h-full shrink-0 gap-1.5",
                active && "text-selected-foreground",
              )}
            >
              {it.title}
              {unread > 0 && (
                <span
                  className={cn(
                    "min-w-5 rounded-full px-1.5 text-center text-xs leading-5 tabular-nums",
                    active ? "bg-white/20" : "bg-foreground/10",
                  )}
                >
                  {unread}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

export function ChatFoldersMenu({ onNavigate }: { onNavigate?: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { all, chats, folders, current, chatPath, kinds, own, unreadOf } = useChatFolderItems();
  const { confirm, confirmDialog } = useConfirm();
  const [editing, setEditing] = useState<Partial<ChatFolder> | null>(null);
  type Item = FolderItem;

  const readAll = (key: FolderKey) => {
    const groups = new Set(chats.filter(folderFilter(key, folders)).map((c) => c.id));
    const ids = all
      .filter((c) => groups.has(c.id) || (c.parent_id && groups.has(c.parent_id)))
      .map((c) => c.id);
    void markAllRead(qc, ids).catch((e) => toast.error(chatErrorText(e)));
  };

  const remove = async (f: ChatFolder) => {
    const ok = await confirm({
      title: `Удалить папку «${f.title}»?`,
      description: "Чаты останутся — пропадёт только папка.",
      confirmLabel: "Удалить",
    });
    if (!ok) return;
    try {
      await chatRpc("chat_folder_delete", { p_id: f.id });
      await qc.invalidateQueries({ queryKey: ["chat_folders"] });
    } catch (e) {
      toast.error(chatErrorText(e));
    }
  };

  const row = (it: Item) => {
    const unread = unreadOf(it.key);
    const icon = ICONS[it.key as keyof typeof ICONS] ?? Folder;
    const active = current === it.key;
    return (
      <ContextMenu key={it.key}>
        <ContextMenuTrigger asChild>
          <SidebarMenuItem>
            <SidebarNavButton active={active}>
              <Link
                to={chatPath}
                search={it.key === "all" ? {} : { f: it.key }}
                onClick={onNavigate}
                className={SIDEBAR_NAV_LINK_CLASS}
              >
                <SidebarNavContent icon={icon} active={active} title={it.title} badge={unread} />
              </Link>
            </SidebarNavButton>
          </SidebarMenuItem>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-48">
          <ContextMenuItem onSelect={() => readAll(it.key)}>Прочитать всё</ContextMenuItem>
          {it.folder && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => setEditing(it.folder!)}>Изменить</ContextMenuItem>
              <ContextMenuItem
                className="text-destructive"
                onSelect={() => void remove(it.folder!)}
              >
                Удалить папку
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  return (
    <SidebarContent aria-label="Чаты и папки" className="sidebar-scroll gap-1">
      <SidebarNavGroup id="chats-folders" label="Чаты" collapsible={false}>
        {kinds.map(row)}
      </SidebarNavGroup>
      <SidebarNavGroup id="chats-own-folders" label="Папки" collapsible={false}>
        {own.map(row)}
        <SidebarMenuItem>
          {/* Кнопка, а не папка: плюс, пунктирная рамка и «Создать…». */}
          <SidebarNavButton
            active={false}
            className="mt-1 border border-dashed border-white/25 text-white/70"
          >
            <button type="button" onClick={() => setEditing({})}>
              <SidebarNavContent icon={AddCircle} active={false} title="Создать папку" />
            </button>
          </SidebarNavButton>
        </SidebarMenuItem>
      </SidebarNavGroup>
      <FolderDialog
        folder={editing}
        onClose={() => setEditing(null)}
        onCreated={(id) => {
          void navigate({ to: chatPath, search: { f: id } });
          onNavigate?.();
        }}
      />
      {confirmDialog}
    </SidebarContent>
  );
}
