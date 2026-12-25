/**
 * Плашка проекта: иконка, название заголовком, кнопки и под ними — владелец с
 * аватаркой и условия проекта. В шапке страницы — слово «Проект» (решение
 * владельца 2026-12-25), поэтому название всегда здесь, целиком.
 */
import { Link } from "@tanstack/react-router";
import { MessageSquare, Settings } from "lucide-react";

import { MarkIcon } from "@/components/mark-icon";
import { MarkdownDescription } from "@/components/markdown-description";
import { PersonChip } from "@/components/people/person-card";
import { Button } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import { PALETTE_TONES, paletteKeyOfHex } from "@/lib/palette";
import { DEADLINE_RULE_LABEL, PROJECT_KIND_LABEL, PROJECT_ROLE_LABEL } from "@/lib/tasks/logic";
import type { ProjectFull } from "@/lib/tasks/types";

/** Сколько владельцев показать; остальные — числом (все — в «Участниках»). */
const OWNERS_SHOWN = 3;

export function ProjectHeader({
  project,
  onSettings,
}: {
  project: ProjectFull;
  onSettings: () => void;
}) {
  const [background, color] = PALETTE_TONES[paletteKeyOfHex(project.color) ?? "gray"];
  const owners = project.members.filter((m) => m.role === "owner");
  return (
    <div className="space-y-3 rounded-lg border bg-background p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 basis-64 items-center gap-3">
          <span
            className="flex size-11 shrink-0 items-center justify-center rounded-full"
            style={{ background, color }}
          >
            <MarkIcon icon={project.icon} className="size-6" />
          </span>
          <h2 className="min-w-0 text-xl leading-tight font-semibold wrap-anywhere">
            {project.title}
          </h2>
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
              </Link>
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        {owners.length > 0 && (
          <span className="flex max-w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-muted-foreground">
              {owners.length > 1 ? "Владельцы:" : "Владелец:"}
            </span>
            {owners.slice(0, OWNERS_SHOWN).map((m) => (
              <PersonChip key={m.user_id} userId={m.user_id} />
            ))}
            {owners.length > OWNERS_SHOWN && (
              <span className="text-muted-foreground">и ещё {owners.length - OWNERS_SHOWN}</span>
            )}
          </span>
        )}
        {/* «Проект» уже написан в шапке страницы — вид только у отдела и города. */}
        {project.kind !== "project" && <StatusChip>{PROJECT_KIND_LABEL[project.kind]}</StatusChip>}
        <StatusChip tone={project.visibility === "open" ? "info" : "neutral"}>
          {project.visibility === "open" ? "Открытый" : "Закрытый"}
        </StatusChip>
        {project.archived_at && <StatusChip tone="warning">В архиве</StatusChip>}
        {project.my_role && project.my_role !== "owner" && (
          <span className="text-muted-foreground">
            Вы — {PROJECT_ROLE_LABEL[project.my_role].toLowerCase()}
          </span>
        )}
        <span className="text-muted-foreground">{DEADLINE_RULE_LABEL[project.deadline_rule]}</span>
      </div>
      {project.description && (
        <MarkdownDescription
          text={project.description}
          className="max-w-3xl text-muted-foreground"
        />
      )}
    </div>
  );
}
