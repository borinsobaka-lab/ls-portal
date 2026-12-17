import * as React from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { UnsavedFormContext, type UnsavedGuard } from "@/hooks/use-unsaved-changes";

/**
 * «Сохранить изменения?» при закрытии окна с формой (решение владельца
 * 2026-12-17, по ТЗ портала XFIT). Окно `DialogContent` с `DialogForm`
 * внутри помнит, правил ли человек форму, и если правил — крестик, Esc и
 * нажатие мимо окна не закрывают его молча, а спрашивают: «Сохранить» (как
 * главная кнопка формы), «Не сохранять» (закрыть), «Отмена» (вернуться к
 * правке). «Отмена» в подвале самой формы — явный отказ, без вопроса.
 *
 * «Правил» — человек что-то ввёл (событие input: поля, текст, редакторы,
 * выбор файла), переключил флажок, переключатель или сегмент, выбрал пункт
 * списка или день в календаре, бросил файл. Поиск внутри списков выбора
 * (`type="search"`, `cmdk-input`) правкой не считается, как и всё внутри
 * `data-unsaved-ignore`. Окну, где вопрос не нужен, — `DialogForm
 * confirmClose={false}`.
 */

export function UnsavedFormProvider({
  guard,
  children,
}: {
  guard: UnsavedGuard;
  children: React.ReactNode;
}) {
  return (
    <UnsavedFormContext.Provider value={guard.context}>{children}</UnsavedFormContext.Provider>
  );
}

/** Окно «Сохранить изменения?». `close` — закрыть окно с формой без вопроса. */
export function UnsavedChangesDialog({ guard, close }: { guard: UnsavedGuard; close: () => void }) {
  return (
    <AlertDialog open={guard.asking} onOpenChange={guard.setAsking}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Сохранить изменения?</AlertDialogTitle>
          <AlertDialogDescription>
            В окне есть несохранённые правки. Без сохранения они пропадут.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Отмена</AlertDialogCancel>
          <Button
            variant="outline"
            onClick={() => {
              guard.setAsking(false);
              guard.allowClose();
              close();
            }}
          >
            Не сохранять
          </Button>
          <Button
            onClick={() => {
              guard.setAsking(false);
              // Как нажать главную кнопку формы: проверки и сохранение — её
              // обработчика; не прошло — окно остаётся открытым с ошибкой.
              guard.submit();
            }}
          >
            Сохранить
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
