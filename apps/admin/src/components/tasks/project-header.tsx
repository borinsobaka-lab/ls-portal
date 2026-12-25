/**
 * Плашка проекта — один ряд: иконка, название, «Настройки» и «Чат проекта» с
 * числом новых сообщений (решение владельца 2026-12-25: владелец, условия и
 * описание занимали много места — они в «Участниках» и «Настройках»). В шапке
 * страницы — слово «Проект», поэтому название всегда здесь, целиком.
 */
import { Link } from "@tanstack/react-router";
import { MessageSquare, Settings } from "lucide-react";

import { MarkIcon } from "@/components/mark-icon";
import { Button } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import { unreadLabel } from "@/lib/chats/content";
import { useChatUnread } from "@/lib/chats/data";
import { PALETTE_TONES, paletteKeyOfHex } from "@/lib/palette";
import type { ProjectFull } from "@/lib/tasks/types";

export function ProjectHeader({
  project,
  onSettings,
}: {
  project: ProjectFull;
  onSettings: () => void;
}) {
  const [background, color] = PALETTE_TONES[paletteKeyOfHex(project.color) ?? "gray"];
  // Число — из общего запроса счётчиков каркаса: своего запроса у кнопки нет.
  const projectsUnread = useChatUnread().projects;
  const unread = (project.chat_id && projectsUnread?.[project.chat_id]) || 0;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-background px-3 py-2">
      <div className="flex min-w-0 flex-1 basis-64 items-center gap-3">
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-full"
          style={{ background, color }}
        >
          <MarkIcon icon={project.icon} className="size-5" />
        </span>
        <h2 className="min-w-0 text-xl leading-tight font-semibold wrap-anywhere">
          {project.title}
        </h2>
        {project.archived_at && <StatusChip tone="warning">В архиве</StatusChip>}
      </div>
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {project.can_manage && (
          <Button variant="outline" size="sm" onClick={onSettings}>
            <Settings className="size-4" /> Настройки
          </Button>
        )}
        {project.chat_id && project.my_role && (
          <Button size="sm" asChild>
            <Link to="/chats/$chatId" params={{ chatId: project.chat_id }}>
              <MessageSquare className="size-4" /> Чат проекта
              {unread > 0 && (
                <span
                  className="min-w-5 rounded-full bg-destructive px-1.5 text-center text-xs leading-5 font-semibold text-white tabular-nums"
                  aria-label={`Новых сообщений: ${unreadLabel(unread)}`}
                >
                  {unreadLabel(unread)}
                </span>
              )}
            </Link>
          </Button>
        )}
      </div>
    </div>
  );
}
