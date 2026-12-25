import { useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BugReportUploads } from "@/components/bug-report-files";
import { useBugReportUploads } from "@/hooks/use-bug-report-uploads";
import { FormField, InfoNote } from "@/components/ui/form-field";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { runningVersion } from "@/lib/running-version";

/** Ошибки RPC portal_bug_report_submit — понятным текстом. */
function submitErrorText(message: string): string {
  if (message.includes("bug_report_rate_limit"))
    return "Слишком много сообщений за последний час — попробуйте позже";
  if (message.includes("bug_report_empty")) return "Опишите, что не так";
  return "Не удалось отправить сообщение: " + message;
}

/**
 * Окно «Сообщить об ошибке» (components/bug-report.tsx): страница
 * запоминается сама — путь с параметрами и заголовок вкладки, — человек
 * пишет, что не так. Версия портала, браузер и размер окна уходят с
 * сообщением: по ним проще повторить ошибку. К сообщению — до 5 скриншотов
 * и видео (components/bug-report-files.tsx; кнопкой, вставкой Ctrl+V в поле,
 * перетаскиванием в окно), без текста с файлом — тоже можно. Разбирает суперадминистратор —
 * «Разработка» → «Доработки». `idea` — из кнопки фокус-группы «Идея или
 * ошибка»: то же окно, но зовёт писать и предложения.
 */
export default function BugReportForm({
  onDone,
  idea = false,
}: {
  onDone: () => void;
  idea?: boolean;
}) {
  // Страница — на момент открытия окна.
  const location = useRouterState({ select: (s) => s.location });
  const [page] = useState(() => ({
    path: `${location.pathname}${location.searchStr ?? ""}${location.hash ? `#${location.hash}` : ""}`,
    title: typeof document === "undefined" ? "" : document.title,
  }));
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const uploads = useBugReportUploads();

  const submit = async () => {
    if (!message.trim() && uploads.files.length === 0) {
      setError(
        idea
          ? "Опишите идею или ошибку либо приложите скриншот"
          : "Опишите, что не так, или приложите скриншот",
      );
      return;
    }
    if (uploads.failed) {
      toast.error("Файл не загрузился — уберите его или приложите снова");
      return;
    }
    if (uploads.busy) {
      toast.error("Дождитесь, пока загрузятся файлы");
      return;
    }
    setSaving(true);
    try {
      const { error: rpcError } = await supabase.rpc("portal_bug_report_submit", {
        p_page_path: page.path,
        p_page_title: page.title,
        p_message: message.trim(),
        p_app_version: runningVersion(),
        p_user_agent: navigator.userAgent,
        p_viewport: `${window.innerWidth}×${window.innerHeight}`,
        p_attachments: uploads.files,
      });
      if (rpcError) {
        toast.error(submitErrorText(rpcError.message));
        return;
      }
      toast.success("Спасибо! Сообщение отправлено");
      onDone();
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{idea ? "Идея или ошибка" : "Сообщить об ошибке"}</DialogTitle>
        <DialogDescription>
          {idea
            ? "Расскажите, что улучшить или что не работает, и приложите скриншот или видео."
            : "Опишите, что не работает или что нужно исправить, и приложите скриншот или видео."}{" "}
          Страницу мы запомнили сами.
        </DialogDescription>
      </DialogHeader>
      <DialogForm onSubmit={() => void submit()}>
        <DialogBody>
          <div
            className="space-y-4"
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("Files")) e.preventDefault();
            }}
            onDrop={(e) => {
              if (!e.dataTransfer.files.length) return;
              e.preventDefault();
              void uploads.add(Array.from(e.dataTransfer.files));
            }}
          >
            <InfoNote>
              <span className="block font-medium text-foreground">
                {page.title || "Страница портала"}
              </span>
              <span className="block break-all">{page.path}</span>
            </InfoNote>
            <FormField
              label={idea ? "Ваша идея или что случилось" : "Что случилось"}
              required={uploads.items.length === 0}
              error={error}
            >
              <Textarea
                autoFocus
                rows={6}
                maxLength={5000}
                value={message}
                onChange={(e) => {
                  setMessage(e.target.value);
                  if (error) setError(null);
                }}
                onPaste={(e) => {
                  const files = Array.from(e.clipboardData.files);
                  if (files.length === 0) return;
                  e.preventDefault();
                  if (error) setError(null);
                  void uploads.add(files);
                }}
                placeholder={
                  idea
                    ? "Например: хочу видеть срок задачи прямо в списке"
                    : "Например: нажимаю «Опубликовать», а статья остаётся черновиком"
                }
              />
            </FormField>
            <FormField label="Скриншот или видео">
              <BugReportUploads uploads={uploads} disabled={saving} />
            </FormField>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onDone} disabled={saving}>
            Отмена
          </Button>
          <Button type="submit" disabled={saving || uploads.busy}>
            {(saving || uploads.busy) && <Loader2 className="animate-spin" />}
            {uploads.busy ? "Загружаем файлы…" : "Отправить"}
          </Button>
        </DialogFooter>
      </DialogForm>
    </>
  );
}
