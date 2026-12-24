/** «Файлы» в форме новой задачи и шаблона: плашки загрузки, выбор, перетаскивание. */
import { useRef } from "react";
import { Loader2, Paperclip, RotateCw, WifiOff, X } from "lucide-react";

import { RequiredMark, TASK_FIELD, TASK_SECTION } from "@/components/tasks/task-bits";
import type { useTaskUploads } from "@/hooks/use-task-uploads";
import { formatFileSize } from "@/lib/resumable-upload";
import { cn } from "@/lib/utils";

export function TaskUploadsSection({
  state,
  copying = false,
  required = false,
  missing = false,
  bare = false,
  hint,
}: {
  state: ReturnType<typeof useTaskUploads>;
  /** Файлы сообщения или копии ещё скачиваются. */
  copying?: boolean;
  required?: boolean;
  missing?: boolean;
  /** Без заголовка и отметок: вопрос и ошибка — снаружи (template-guide.tsx). */
  bare?: boolean;
  hint?: string;
}) {
  const { uploads, add, remove, resume } = state;
  const input = useRef<HTMLInputElement>(null);
  return (
    <section
      className={cn(TASK_SECTION, "space-y-3")}
      data-missing={(missing && !bare) || undefined}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
        add(Array.from(e.dataTransfer.files));
      }}
    >
      <h3 className={cn("flex items-center gap-2 font-semibold", bare && "sr-only")}>
        <Paperclip className="size-4 text-muted-foreground" />
        <span>
          Файлы
          {required && <RequiredMark />}
        </span>
        {uploads.length > 0 && (
          <span className="text-sm font-normal text-muted-foreground">{uploads.length}</span>
        )}
      </h3>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          add(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {copying && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Копируем файлы…
        </p>
      )}
      {uploads.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {uploads.map((u) => (
            <span
              key={u.key}
              className={cn(
                "relative flex max-w-64 items-center gap-2 overflow-hidden rounded-md border bg-background py-1 pr-1 pl-2 text-xs",
                u.error && "border-destructive text-destructive",
              )}
              title={u.error ?? u.name}
            >
              {u.waiting ? (
                <WifiOff className="size-3.5 shrink-0 text-amber-600" />
              ) : (
                !u.done && !u.error && <Loader2 className="size-3.5 shrink-0 animate-spin" />
              )}
              <span className="truncate">{u.name}</span>
              <span className="shrink-0 text-muted-foreground">
                {u.error
                  ? "ошибка"
                  : u.waiting
                    ? `${Math.round(u.progress * 100)}% · нет связи`
                    : formatFileSize(u.size)}
              </span>
              {u.waiting && (
                <button
                  type="button"
                  className="rounded p-0.5 hover:bg-muted"
                  aria-label={`Повторить ${u.name}`}
                  onClick={() => resume(u.key)}
                >
                  <RotateCw className="size-3.5" />
                </button>
              )}
              <button
                type="button"
                className="rounded p-0.5 hover:bg-muted"
                aria-label={`Убрать ${u.name}`}
                onClick={() => remove(u.key)}
              >
                <X className="size-3.5" />
              </button>
              {!u.done && !u.error && (
                <span
                  className="absolute bottom-0 left-0 h-0.5 bg-chat-accent transition-[width]"
                  style={{ width: `${Math.round(u.progress * 100)}%` }}
                />
              )}
            </span>
          ))}
        </div>
      )}
      <button
        type="button"
        className={cn(
          TASK_FIELD,
          "flex items-center justify-center gap-2 border-dashed py-4 text-muted-foreground",
          missing && "border-destructive",
        )}
        onClick={() => input.current?.click()}
      >
        <Paperclip className="size-4" /> Добавить вложения
        <span className="hidden sm:inline">— или перетащите файлы сюда</span>
      </button>
      {missing && !bare && <p className="text-xs text-destructive">Приложите файл</p>}
    </section>
  );
}
