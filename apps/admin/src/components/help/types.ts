import type { ComponentType } from "react";

import type { AdminAccess } from "@/lib/admin-access";

/** Тема справки раздела. */
export type HelpTopic = {
  id: string;
  title: string;
  /** Одно предложение под заголовком: о чём тема. */
  lead: string;
  icon: ComponentType<{ className?: string }>;
  /** Страницы, с которых справка открывается на этой теме (lib/help.ts). */
  pages?: string[];
  /** Кому тема («Редакторам базы») — меткой над заголовком. */
  audience?: string;
  /** Показывать только тем, у кого есть это право; нет — всем. */
  visible?: (access: AdminAccess) => boolean;
  Body: ComponentType;
};
