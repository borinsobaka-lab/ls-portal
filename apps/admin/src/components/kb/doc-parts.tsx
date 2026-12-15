/**
 * Части документа статьи, одинаковые в редакторе (kb-document.tsx,
 * media-blocks.tsx) и в лёгком показе (kb-reader.tsx): карточка файла,
 * аудио, PDF, плеер видео с сервиса, упоминание. Без кода BlockNote — этот
 * файл грузится и при чтении.
 */
import { useEffect, useState } from "react";
import { Download, ExternalLink, FileText, Loader2, Music } from "lucide-react";

import { StaffAvatar } from "@/components/employee-photo";
import { PersonButton } from "@/components/people/person-card";
import { KB_EMBED_LABEL, type KbEmbedProvider } from "@/lib/kb/embed";
import { formatFileSize, resolveKbDownloadUrl } from "@/lib/kb/files";
import { usePersonShort } from "@/lib/people";

/** Подпись и цвет значка файла по расширению. */
function fileKind(name: string): { ext: string; color: string } {
  const ext = (/\.([a-z0-9]{1,6})$/i.exec(name)?.[1] ?? "").toLowerCase();
  const color =
    ext === "pdf"
      ? "#e5484d"
      : ["doc", "docx", "odt", "rtf", "txt"].includes(ext)
        ? "#3e63dd"
        : ["xls", "xlsx", "ods", "csv"].includes(ext)
          ? "#30a46c"
          : ["ppt", "pptx", "odp", "key"].includes(ext)
            ? "#f76b15"
            : ["zip", "rar", "7z"].includes(ext)
              ? "#8e8c99"
              : "#6e56cf";
  return { ext: ext ? ext.toUpperCase().slice(0, 4) : "ФАЙЛ", color };
}

/** Файл — карточкой: значок формата, имя, размер и «Скачать». */
export function FileCard({
  url,
  name,
  size,
  caption,
}: {
  url: string;
  name: string;
  size: number;
  caption: string;
}) {
  const [href, setHref] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    resolveKbDownloadUrl(url, name || "файл")
      .then((u) => alive && setHref(u))
      .catch(() => alive && setHref(null));
    return () => {
      alive = false;
    };
  }, [url, name]);
  const kind = fileKind(name);
  return (
    <div className="kb-file w-full" contentEditable={false}>
      <div className="flex items-center gap-3 rounded-lg border bg-background p-3">
        <span
          className="flex size-10 shrink-0 items-center justify-center rounded-md text-[10px] font-bold tracking-wide text-white"
          style={{ background: kind.color }}
        >
          {kind.ext}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{name || "Файл"}</span>
          <span className="block text-xs text-muted-foreground">
            {kind.ext}
            {size > 0 && ` · ${formatFileSize(size)}`}
          </span>
        </span>
        <a
          href={href ?? undefined}
          download={name || true}
          aria-disabled={!href}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-medium no-underline hover:bg-muted"
        >
          <Download className="size-4" />
          Скачать
        </a>
      </div>
      {caption && <p className="mt-1 text-sm text-muted-foreground">{caption}</p>}
    </div>
  );
}

/** Аудио — с названием над плеером; `src` null — ссылка ещё не пришла. */
export function AudioCard({ src, name }: { src: string | null; name: string }) {
  return (
    <div className="kb-audio w-full rounded-lg border bg-background p-3" contentEditable={false}>
      <div className="mb-2 flex items-center gap-2 text-sm font-medium">
        <Music className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{name || "Аудиозапись"}</span>
      </div>
      {src ? (
        <audio controls preload="metadata" src={src} className="w-full" />
      ) : (
        <div className="h-10 animate-pulse rounded bg-muted" />
      )}
    </div>
  );
}

/**
 * PDF в статье: просмотр браузера (через blob — ему не мешают заголовки
 * Storage о встраивании) и «Открыть» в новой вкладке. Высота — у блока.
 */
export function PdfCard({ href, name }: { href: string | null; name: string }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!href) return;
    let revoked = false;
    let objectUrl: string | null = null;
    fetch(href)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => {
        if (revoked) return;
        objectUrl = URL.createObjectURL(new Blob([b], { type: "application/pdf" }));
        setBlobUrl(objectUrl);
      })
      .catch(() => setBlobUrl(null));
    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [href]);

  return (
    <div
      className="kb-pdf w-full overflow-hidden rounded-lg border bg-muted/30"
      contentEditable={false}
    >
      <div className="flex items-center gap-2 border-b bg-background px-3 py-2 text-sm">
        <FileText className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium">{name || "Документ PDF"}</span>
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ExternalLink className="size-3.5" />
            Открыть
          </a>
        )}
      </div>
      {blobUrl ? (
        <iframe
          title={name || "PDF"}
          src={blobUrl}
          className="h-[70vh] max-h-[900px] w-full bg-white"
        />
      ) : (
        <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
          <Loader2 className="mr-2 size-4 animate-spin" /> Загружаем документ…
        </div>
      )}
    </div>
  );
}

/** Разрешения плеера — как в коде вставки Kinescope (им хватает и RuTube, и VK). */
const IFRAME_ALLOW =
  "autoplay; fullscreen; picture-in-picture; encrypted-media; gyroscope; accelerometer; clipboard-write; screen-wake-lock";

/** Плеер видео с сервиса (RuTube, Kinescope, VK Видео, любой iframe). */
export function EmbedFrame({
  provider,
  url,
  caption,
}: {
  provider: KbEmbedProvider;
  url: string;
  caption: string;
}) {
  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-black">
      <iframe
        src={url}
        title={caption || `Видео ${KB_EMBED_LABEL[provider]}`}
        allow={IFRAME_ALLOW}
        allowFullScreen
        loading="lazy"
        // Kinescope с разрешёнными доменами без источника страницы не играет.
        referrerPolicy="strict-origin-when-cross-origin"
        // Чужой сайт из «iframe» не уведёт портал на свою страницу.
        sandbox={
          provider === "iframe"
            ? "allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox allow-forms"
            : undefined
        }
        className="absolute inset-0 size-full border-0"
      />
    </div>
  );
}

/**
 * Упоминание сотрудника: в тексте — аватарка в кружке и имя, по нажатию —
 * карточка сотрудника. Имя и аватарка — свежие из people_cards; `name` в
 * документе — запасной (человека удалили).
 */
export function MentionChip({ userId, name }: { userId: string; name: string }) {
  const { data } = usePersonShort(userId || null);
  const label = data?.full_name || name || "Сотрудник";
  return (
    <span className="kb-mention" data-user-id={userId} contentEditable={false}>
      <PersonButton userId={userId || null} className="kb-mention-button">
        <StaffAvatar value={data?.avatar_url} name={label} className="kb-mention-avatar" />
        <span>{label}</span>
      </PersonButton>
    </span>
  );
}
