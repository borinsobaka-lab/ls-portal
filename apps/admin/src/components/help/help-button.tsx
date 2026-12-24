import { lazy, Suspense, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { HelpCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { helpSectionOf, helpTitle } from "@/lib/help";

// Окно и инструкции — отдельными чанками: каркас портала держим лёгким.
const loadHelp = () => import("@/components/help/help-dialog");
const HelpDialogBody = lazy(() => loadHelp().then((m) => ({ default: m.HelpDialogBody })));

/**
 * «Справка» в шапке раздела (решение владельца 2026-12-24): синяя кнопка
 * слева от «Обновить», на телефоне — кружок со знаком вопроса. Открывает
 * большое окно с инструкцией сразу на теме текущей страницы. У раздела без
 * справки (lib/help.ts) кнопки нет.
 */
export function HelpButton({ compact = false }: { compact?: boolean }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [open, setOpen] = useState(false);
  const section = helpSectionOf(pathname);
  if (!section) return null;
  const label = `Справка: ${helpTitle(section)}`;
  return (
    <>
      <Button
        variant="help"
        size={compact ? "icon-sm" : "default"}
        className="shrink-0"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        onPointerEnter={() => void loadHelp()}
        onFocus={() => void loadHelp()}
      >
        <HelpCircle />
        {!compact && "Справка"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="h-[92dvh] sm:h-[85dvh] sm:max-w-5xl" aria-describedby={undefined}>
          <DialogTitle className="sr-only">{label}</DialogTitle>
          {open && (
            <Suspense fallback={null}>
              <HelpDialogBody
                section={section}
                pathname={pathname}
                onClose={() => setOpen(false)}
              />
            </Suspense>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
