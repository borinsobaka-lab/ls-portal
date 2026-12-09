/**
 * Меню раздела «Чаты» в боковой панели (бриф 2.6, боль № 27): блок «Чаты»
 * — «Все чаты», «Личные», «Группы»… (виды чатов), блок «Папки» — свои
 * папки и «Новая папка». У пункта — число чатов с непрочитанным; правой
 * кнопкой — «Прочитать всё» (Д.3), у своей папки — «Изменить» и «Удалить».
 * Блоки не сворачиваются. Выбранное — в адресе `?f=`.
 */
import { useMemo, useState } from "react";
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
  AddCircle,
  Calendar,
  ChatRoundDots,
  ClipboardCheck,
  Folder,
  FolderOpen,
  User,
  UserSpeakRounded,
  UsersGroupRounded,
} from "@/components/nav-icons";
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

export function ChatFoldersMenu({ onNavigate }: { onNavigate?: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: all = [] } = useChatList();
  // Темы — в строке своей группы: папки и счётчики считают группу один раз.
  const chats = useMemo(() => mergeTopics(all), [all]);
  const { data: folders = [] } = useQuery(chatFoldersQuery);
  const { confirm, confirmDialog } = useConfirm();
  const [editing, setEditing] = useState<Partial<ChatFolder> | null>(null);
  const location = useRouterState({ select: (s) => s.location });
  const current = ((location.search as { f?: string }).f ?? "all") as FolderKey;
  const chatPath = location.pathname.startsWith("/chats/") ? location.pathname : "/chats";

  // «Задачи» — когда есть хоть одно обсуждение задачи.
  const hasTaskChats = chats.some((c) => c.kind === "task");
  const hasProjectChats = chats.some((c) => c.kind === "project");
  const hasEventChats = chats.some((c) => c.kind === "event");
  const hasChannels = chats.some(isChannel);
  type Item = { key: FolderKey; title: string; folder?: ChatFolder };
  const kinds: Item[] = SYSTEM_FOLDERS.filter(
    (f) =>
      (f.key !== "task" || hasTaskChats || current === "task") &&
      (f.key !== "project" || hasProjectChats || current === "project") &&
      (f.key !== "event" || hasEventChats || current === "event") &&
      (f.key !== "channel" || hasChannels || current === "channel"),
  );
  const own: Item[] = folders.map((f) => ({ key: f.id, title: f.title, folder: f }));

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
    const unread = folderUnread(chats, folderFilter(it.key, folders));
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
