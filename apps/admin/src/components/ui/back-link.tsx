import * as React from "react";
import { createLink } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";

import { cn } from "@/lib/utils";

const BackLinkAnchor = React.forwardRef<
  HTMLAnchorElement,
  React.AnchorHTMLAttributes<HTMLAnchorElement>
>(({ className, children, ...props }, ref) => (
  <a
    ref={ref}
    className={cn(
      "tap-area relative inline-flex max-w-full items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground",
      className,
    )}
    {...props}
  >
    <ArrowLeft className="size-4 shrink-0" />
    <span className="min-w-0 truncate">{children}</span>
  </a>
));
BackLinkAnchor.displayName = "BackLinkAnchor";

/**
 * Возврат к списку над содержимым страницы («Все роли», «Мои курсы»): стрелка
 * и название раздела. Одна на весь портал; пропсы — как у Link. Возврат
 * действием страницы — обычная кнопка в `actions` у AdminShell.
 */
export const BackLink = createLink(BackLinkAnchor);
