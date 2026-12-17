/**
 * Скриншоты и видео к «Сообщить об ошибке» (решение владельца 2026-12-16):
 * `useBugReportUploads` (hooks/use-bug-report-uploads.ts) + `BugReportUploads` — выбор и загрузка в окне
 * сообщения (components/bug-report-form.tsx), `BugReportAttachments` —
 * просмотр в окне заявки «Разработки» (components/dev/dev-board.tsx).
 * Правила — lib/bug-reports/files.ts.
 */
import { useRef, useState } from "react";
import { Download, ImagePlus, Loader2, Play, RotateCw, Video, WifiOff, X } from "lucide-react";
import { toast } from "sonner";

import { KbImageLightbox, type LightboxImage } from "@/components/kb/image-lightbox";
import { Button } from "@/components/ui/button";
import type { BugReportUploadsState } from "@/hooks/use-bug-report-uploads";
import {
  BUG_REPORT_ACCEPT,
  BUG_REPORT_BUCKET,
  BUG_REPORT_MAX_FILES,
  bugReportFileKind,
  type BugReportFile,
} from "@/lib/bug-reports/files";
import {
  downloadStorageFile,
  formatFileSize,
  signedFileUrl,
  useSignedFileUrl,
  useTileUrl,
} from "@/lib/resumable-upload";
import { cn } from "@/lib/utils";

/** Блок «Скриншот или видео» в окне сообщения. */
export function BugReportUploads({
  uploads,
  disabled,
}: {
  uploads: BugReportUploadsState;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const full = uploads.items.length >= BUG_REPORT_MAX_FILES;
  return (
    <div className="space-y-2">
      <input
        ref={input}
        type="file"
        accept={BUG_REPORT_ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          void uploads.add(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {uploads.items.length > 0 && (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {uploads.items.map((u) => (
            <div
              key={u.key}
              className={cn(
                "relative aspect-square overflow-hidden rounded-lg border bg-muted/40",
                u.error && "border-destructive",
              )}
              title={u.error ?? `${u.name} · ${formatFileSize(u.size)}`}
            >
              {u.preview ? (
                <img src={u.preview} alt={u.name} className="size-full object-cover" />
              ) : (
                <span className="flex size-full flex-col items-center justify-center gap-1 p-1 text-center">
                  <Video className="size-6 text-muted-foreground" />
                  <span className="line-clamp-2 text-[11px] max-md:text-[0.8125rem] leading-tight break-all text-muted-foreground">
                    {u.name}
                  </span>
                </span>
              )}
              {!u.file && (
                <span className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-background/85 px-1.5 py-0.5 text-[11px] max-md:text-[0.8125rem]">
                  {u.error ? (
                    <span className="truncate text-destructive">Не загрузилось</span>
                  ) : u.waiting ? (
                    <>
                      <WifiOff className="size-3 shrink-0 text-amber-600" /> нет связи
                    </>
                  ) : (
                    <>
                      <Loader2 className="size-3 shrink-0 animate-spin" />
                      {Math.round(u.progress * 100)}%
                    </>
                  )}
                </span>
              )}
              <span className="absolute top-1 right-1 flex gap-0.5">
                {u.waiting && (
                  <button
                    type="button"
                    aria-label={`Повторить «${u.name}»`}
                    className="rounded-full bg-background/90 p-0.5 shadow-xs"
                    onClick={() => uploads.resume(u.key)}
                  >
                    <RotateCw className="size-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Убрать «${u.name}»`}
                  className="rounded-full bg-background/90 p-0.5 shadow-xs"
                  onClick={() => uploads.remove(u.key)}
                >
                  <X className="size-3.5" />
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
      {!full && (
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => input.current?.click()}
        >
          <ImagePlus />
          Приложить скриншот или видео
        </Button>
      )}
      <p className="text-xs text-muted-foreground">
        До {BUG_REPORT_MAX_FILES} файлов, до 200 МБ каждый. Скриншот можно вставить в поле сообщения
        (Ctrl+V) или перетащить в окно.
      </p>
    </div>
  );
}

/** Вложения сообщения в «Сообщениях об ошибках»: картинки плиткой, видео — плеером. */
export function BugReportAttachments({ files }: { files: BugReportFile[] }) {
  const images = files.filter((f) => bugReportFileKind(f.mime, f.name) === "image");
  const videos = files.filter((f) => bugReportFileKind(f.mime, f.name) === "video");
  const others = files.filter((f) => !images.includes(f) && !videos.includes(f));
  const [lightbox, setLightbox] = useState<{ images: LightboxImage[]; index: number } | null>(null);

  const open = async (index: number) => {
    try {
      const urls = await Promise.all(images.map((f) => signedFileUrl(BUG_REPORT_BUCKET, f.path)));
      setLightbox({ images: urls.map((src, i) => ({ src, name: images[i].name })), index });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (files.length === 0) return null;
  return (
    <div className="space-y-2">
      {images.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {images.map((f, i) => (
            <ImageTile key={f.path} file={f} onOpen={() => void open(i)} />
          ))}
        </div>
      )}
      {videos.map((f) => (
        <VideoPlayer key={f.path} file={f} />
      ))}
      {others.map((f) => (
        <DownloadLink key={f.path} file={f} />
      ))}
      <KbImageLightbox
        images={lightbox?.images ?? []}
        index={lightbox?.index ?? null}
        protect={false}
        onIndex={(index) => setLightbox((l) => (l ? { ...l, index } : l))}
        onClose={() => setLightbox(null)}
      />
    </div>
  );
}

function ImageTile({ file, onOpen }: { file: BugReportFile; onOpen: () => void }) {
  const url = useTileUrl(BUG_REPORT_BUCKET, file);
  return (
    <button
      type="button"
      onClick={onOpen}
      title={`Открыть «${file.name}»`}
      className="relative aspect-video overflow-hidden rounded-lg border bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {url ? (
        <img src={url} alt={file.name} loading="lazy" className="size-full object-cover" />
      ) : (
        <Loader2 className="absolute inset-0 m-auto size-5 animate-spin text-muted-foreground" />
      )}
    </button>
  );
}

function VideoPlayer({ file }: { file: BugReportFile }) {
  const [play, setPlay] = useState(false);
  const url = useSignedFileUrl(BUG_REPORT_BUCKET, play ? file.path : null);
  return (
    <div className="space-y-1">
      {play && url.data ? (
        <video
          src={url.data}
          controls
          autoPlay
          playsInline
          className="max-h-[60vh] w-full rounded-lg border bg-black"
        />
      ) : (
        <button
          type="button"
          onClick={() => setPlay(true)}
          className="flex aspect-video w-full items-center justify-center rounded-lg border bg-black/85 text-white focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {play ? (
            <Loader2 className="size-8 animate-spin" />
          ) : (
            <span className="flex flex-col items-center gap-2 text-sm">
              <span className="flex size-12 items-center justify-center rounded-full bg-white/15">
                <Play className="size-6" />
              </span>
              Смотреть видео
            </span>
          )}
        </button>
      )}
      <DownloadLink file={file} />
    </div>
  );
}

function DownloadLink({ file }: { file: BugReportFile }) {
  return (
    <button
      type="button"
      onClick={() =>
        void downloadStorageFile(BUG_REPORT_BUCKET, file).catch((e) =>
          toast.error((e as Error).message),
        )
      }
      className="inline-flex max-w-full items-center gap-1.5 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
    >
      <Download className="size-3.5 shrink-0" />
      <span className="truncate">{file.name}</span>
      {file.size != null && <span className="shrink-0">· {formatFileSize(file.size)}</span>}
    </button>
  );
}
