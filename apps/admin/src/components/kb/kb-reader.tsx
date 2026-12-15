/**
 * Лёгкий показ статьи — без редактора: обычный React по документу BlockNote.
 * Чтение — самая частая операция портала, а редактор — кусок около 1 МБ;
 * здесь его нет совсем (ни BlockNote, ни ProseMirror, ни TipTap), только
 * его стили. Текст и списки — kb-reader-blocks.tsx, тут — файлы, упоминания
 * и поведение читателя: окно картинки, свои отметки чек-листа, ссылки на
 * статьи и заголовки, переход к `#id` из адреса. Показывает его
 * `KbContent` (kb-content.tsx), он же решает, когда нужен прежний редактор.
 */
import "@blocknote/shadcn/style.css";

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { FileText, Music, Video } from "lucide-react";

import { AudioCard, EmbedFrame, FileCard, MentionChip, PdfCard } from "@/components/kb/doc-parts";
import {
  KbImageLightbox,
  ZOOMABLE_IMAGES,
  type LightboxImage,
} from "@/components/kb/image-lightbox";
import { ReaderBlocks, type ReaderParts } from "@/components/kb/kb-reader-blocks";
import { documentHeadings, type KbHeading } from "@/lib/kb/document";
import { embedProvider } from "@/lib/kb/embed";
import { KbProtectContext } from "@/lib/kb/protect-context";
import { parseGalleryImages, type GalleryImage, type ReaderBlock } from "@/lib/kb/reader-doc";
import { revealKbBlock } from "@/lib/kb/reveal-block";
import { kbScrollJustRestored } from "@/lib/kb/scroll-keep";
import { useKbDarkTheme } from "@/lib/kb/theme";
import { useKbFileUrl } from "@/lib/kb/use-file-url";
import { railSectionKey } from "@/lib/nav-sections";
import { cn } from "@/lib/utils";

/** Блок по id — раскрыть свёрнутое над ним и прокрутить к нему. */
function scrollToBlock(root: ParentNode | null, id: string, smooth: boolean): boolean {
  const el = revealKbBlock(root, id);
  if (!el) return false;
  el.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
  return true;
}

const EMPTY_DOCUMENT: ReaderBlock[] = [{ type: "paragraph", props: {}, inline: [], children: [] }];

export function KbReader({
  nodeId,
  blocks,
  source,
  onHeadings,
  onReady,
  checks,
  inert,
}: {
  nodeId: string;
  /** Документ, разобранный `readerDocument` (lib/kb/reader-doc.ts). */
  blocks: ReaderBlock[];
  /** Тот же документ, как он лежит в базе, — для оглавления и `onReady`. */
  source: unknown[] | null;
  onHeadings?: (headings: KbHeading[]) => void;
  onReady?: (doc: unknown[]) => void;
  /** Чек-лист у читателя: свои отметки (kb_checks), а не те, что в тексте у автора. */
  checks?: { checked: Set<string>; onToggle: (blockId: string) => void };
  /**
   * Текст на месте редактора, пока его кусок грузится: без оглавления,
   * отметок и перехода к `#id` — их ведёт редактор, когда откроется.
   */
  inert?: boolean;
}) {
  const navigate = useNavigate();
  const protect = useContext(KbProtectContext);
  // Тёмная тема базы знаний — только в самой базе («Академия» и задачи — светлые).
  const [kbDark] = useKbDarkTheme();
  const inKb = useRouterState({ select: (st) => railSectionKey(st.location.pathname) === "kb" });
  const dark = kbDark && inKb;
  const [box, setBox] = useState<HTMLDivElement | null>(null);

  // Оглавление и точка отсчёта — как у редактора при открытии документа.
  const callbacks = useRef({ onHeadings, onReady });
  callbacks.current = { onHeadings, onReady };
  useEffect(() => {
    if (inert) return;
    const doc = source ?? [];
    callbacks.current.onHeadings?.(documentHeadings(doc));
    callbacks.current.onReady?.(doc);
  }, [source, inert]);

  // Адрес с #id блока (ссылка на заголовок из другой статьи или
  // присланная) — сразу к нему, когда документ нарисован.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id || !box || inert) return;
    const t = window.setTimeout(() => {
      // Вернулись из редактора на то же место — к разделу из адреса не прыгаем.
      if (!kbScrollJustRestored(nodeId)) scrollToBlock(box, id, false);
    }, 150);
    return () => window.clearTimeout(t);
  }, [box, nodeId, inert]);

  // Картинка статьи по нажатию — в окне на весь экран, а не в новой вкладке.
  const [lightbox, setLightbox] = useState<{
    images: LightboxImage[];
    index: number;
    protect: boolean;
  } | null>(null);
  const openImage = (img: HTMLImageElement) => {
    const all = [...(box?.querySelectorAll<HTMLImageElement>(ZOOMABLE_IMAGES) ?? [])].filter(
      (el) => el.currentSrc || el.src,
    );
    const index = Math.max(all.indexOf(img), 0);
    setLightbox({
      images: all.map((el) => ({ src: el.currentSrc || el.src, name: el.alt })),
      index,
      // Защита включена — без «Скачать» у всех, и у редактора.
      protect: protect || !!img.closest(".kb-no-copy"),
    });
  };

  const ownChecks = inert ? undefined : checks?.checked;
  const parts = useMemo<ReaderParts>(
    () => ({
      mention: (userId, name) => <MentionChip userId={userId} name={name} />,
      media: (block) => <Media block={block} />,
      ownChecks,
    }),
    [ownChecks],
  );

  return (
    <>
      <div
        ref={setBox}
        className={cn("kb-document kb-document-read", ownChecks && "kb-own-checks")}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          const img = target.closest<HTMLImageElement>(ZOOMABLE_IMAGES);
          if (img) {
            e.preventDefault();
            if (!inert) openImage(img);
            return;
          }
          if (checks && !inert) {
            const item = target.closest<HTMLElement>(
              '[data-content-type="checkListItem"] > div:has(> input)',
            );
            const id = item?.closest("[data-id]")?.getAttribute("data-id");
            if (id) {
              checks.onToggle(id);
              return;
            }
          }
          // Ссылки на статьи базы — переходом внутри портала, без перезагрузки;
          // на заголовок этой статьи — прокруткой к нему (адрес с #id можно
          // скопировать и прислать).
          const a = target.closest("a[data-inline-content-type='link']");
          const href = a?.getAttribute("href");
          if (!a) return;
          if (!href) {
            // Адрес не прошёл проверку (javascript: и подобное) — ссылка никуда не ведёт.
            e.preventDefault();
            return;
          }
          if (e.metaKey || e.ctrlKey) return;
          if (href.startsWith("#")) {
            e.preventDefault();
            const id = decodeURIComponent(href.slice(1));
            if (scrollToBlock(box, id, true)) window.history.replaceState(null, "", `#${id}`);
            return;
          }
          if (!href.startsWith("/kb/")) return;
          e.preventDefault();
          void navigate({ to: href });
        }}
      >
        <div
          className={cn("bn-root bn-container bn-shadcn", dark ? "dark" : "light")}
          data-color-scheme={dark ? "dark" : "light"}
        >
          <div
            className="tiptap ProseMirror bn-editor bn-default-styles"
            contentEditable={false}
            translate="no"
          >
            <ReaderBlocks blocks={blocks.length > 0 ? blocks : EMPTY_DOCUMENT} parts={parts} />
          </div>
        </div>
      </div>
      {lightbox && (
        <KbImageLightbox
          images={lightbox.images}
          index={lightbox.index}
          protect={lightbox.protect}
          onIndex={(index) => setLightbox((l) => (l ? { ...l, index } : l))}
          onClose={() => setLightbox(null)}
        />
      )}
    </>
  );
}

// --- Файлы -------------------------------------------------------------------------

const str = (v: unknown) => (typeof v === "string" ? v : "");
const previewWidth = (v: unknown) => (typeof v === "number" && v > 0 ? v : undefined);

function Media({ block }: { block: ReaderBlock }) {
  const { props } = block;
  const url = str(props.url);
  const name = str(props.name);
  const caption = str(props.caption);
  switch (block.type) {
    case "image":
      return (
        <ImageMedia
          url={url}
          name={name}
          caption={caption}
          width={previewWidth(props.previewWidth)}
          preview={props.showPreview !== false}
        />
      );
    case "video":
      if (!url) return <EmptyFile icon={<Video className="size-6" />} text="Добавить видео" />;
      return (
        <FileFrame
          caption={caption}
          preview={props.showPreview !== false}
          name={name}
          style={{ width: previewWidth(props.previewWidth) ?? "fit-content" }}
        >
          <VideoMedia url={url} width={previewWidth(props.previewWidth)} />
        </FileFrame>
      );
    case "audio":
      if (!url) return <EmptyFile icon={<Music className="size-6" />} text="Добавить аудио" />;
      return (
        <FileFrame caption={caption} preview={props.showPreview !== false} name={name}>
          <AudioMedia url={url} name={name} />
        </FileFrame>
      );
    case "pdf":
      if (!url) return <EmptyFile icon={<FileText className="size-6" />} text="Добавить PDF" />;
      return (
        <FileFrame caption={caption} preview={props.showPreview !== false} name={name}>
          <PdfMedia url={url} name={name} />
        </FileFrame>
      );
    case "file":
      if (!url) return <EmptyFile icon={<FileIcon />} text="Добавить файл" />;
      return (
        <FileCard
          url={url}
          name={name}
          size={typeof props.size === "number" ? props.size : 0}
          caption={caption}
        />
      );
    case "gallery":
      return <Gallery images={parseGalleryImages(props.images)} />;
    case "embed":
      // Блок без ссылки (автор не вставил видео) читателю не показываем.
      if (!url) return null;
      return (
        <div className="kb-embed w-full" contentEditable={false}>
          <EmbedFrame provider={embedProvider(props.provider)} url={url} caption={caption} />
          {caption && <p className="mt-1 text-sm text-muted-foreground">{caption}</p>}
        </div>
      );
    default:
      return null;
  }
}

/** Значок файла редактора (блок без превью и пустой блок). */
function FileIcon() {
  return (
    <svg
      stroke="currentColor"
      fill="currentColor"
      strokeWidth="0"
      viewBox="0 0 24 24"
      height="24"
      width="24"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M3 8L9.00319 2H19.9978C20.5513 2 21 2.45531 21 2.9918V21.0082C21 21.556 20.5551 22 20.0066 22H3.9934C3.44476 22 3 21.5501 3 20.9932V8ZM10 4V9H5V20H19V4H10Z" />
    </svg>
  );
}

/** Блок, в который автор не положил файл: у редактора тут «Добавить…». */
function EmptyFile({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div className="bn-file-block-content-wrapper">
      <div className="bn-add-file-button">
        <div className="bn-add-file-button-icon">{icon}</div>
        <div className="bn-add-file-button-text">{text}</div>
      </div>
    </div>
  );
}

function FileName({ name }: { name: string }) {
  return (
    <div className="bn-file-name-with-icon" contentEditable={false} draggable={false}>
      <div className="bn-file-icon">
        <FileIcon />
      </div>
      <p className="bn-file-name">{name}</p>
    </div>
  );
}

/** Обёртка файлового блока: содержимое (или только имя — «без превью») и подпись. */
function FileFrame({
  caption,
  preview,
  name,
  style,
  children,
}: {
  caption: string;
  preview: boolean;
  name: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  const Frame = caption ? "figure" : "div";
  return (
    <Frame className="bn-file-block-content-wrapper" style={preview ? style : undefined}>
      {preview ? children : <FileName name={name} />}
      {caption && <figcaption className="bn-file-caption">{caption}</figcaption>}
    </Frame>
  );
}

function ImageMedia({
  url,
  name,
  caption,
  width,
  preview,
}: {
  url: string;
  name: string;
  caption: string;
  width: number | undefined;
  preview: boolean;
}) {
  const src = useKbFileUrl(url);
  if (!url) {
    return (
      <div className="bn-file-block-content-wrapper" style={{ position: "relative" }}>
        <div className="bn-add-file-button">
          <div className="bn-add-file-button-icon">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
              <path d="M5 11.1005L7 9.1005L12.5 14.6005L16 11.1005L19 14.1005V5H5V11.1005ZM4 3H20C20.5523 3 21 3.44772 21 4V20C21 20.5523 20.5523 21 20 21H4C3.44772 21 3 20.5523 3 20V4C3 3.44772 3.44772 3 4 3ZM15.5 10C14.6716 10 14 9.32843 14 8.5C14 7.67157 14.6716 7 15.5 7C16.3284 7 17 7.67157 17 8.5C17 9.32843 16.3284 10 15.5 10Z" />
            </svg>
          </div>
          <p className="bn-add-file-button-text">Добавить изображение</p>
        </div>
      </div>
    );
  }
  const Frame = caption ? "figure" : "div";
  return (
    <Frame
      className="bn-file-block-content-wrapper"
      style={
        preview ? { position: "relative", width: width ?? "fit-content" } : { position: "relative" }
      }
    >
      {preview ? (
        <div className="bn-visual-media-wrapper">
          {/* У читателя нажатие открывает картинку в окне (KbImageLightbox). */}
          <img
            className="bn-visual-media"
            src={src ?? undefined}
            alt={name || caption || "Картинка"}
            width={width}
            // Картинки ниже экрана не качаются, пока до них не долистали.
            loading="lazy"
            decoding="async"
            contentEditable={false}
            draggable={false}
          />
        </div>
      ) : (
        <div className="bn-file-name-with-icon">
          <div className="bn-file-icon">
            <FileIcon />
          </div>
          <p className="bn-file-name">{name}</p>
        </div>
      )}
      {caption && <figcaption className="bn-file-caption">{caption}</figcaption>}
    </Frame>
  );
}

/**
 * Своё видео: в защищённой статье плеер без «Скачать» (controlsList) и
 * «Картинки в картинке», без меню по правой кнопке.
 */
function VideoMedia({ url, width }: { url: string; width: number | undefined }) {
  const src = useKbFileUrl(url);
  const protect = useContext(KbProtectContext);
  return (
    <div className="bn-visual-media-wrapper" style={{ position: "relative" }}>
      <video
        // Защиту включили при открытой статье — плеер пересоздаётся.
        key={protect ? "protected" : "open"}
        className="bn-visual-media"
        src={src ?? undefined}
        controls
        controlsList={protect ? "nodownload noplaybackrate" : undefined}
        disablePictureInPicture={protect}
        onContextMenu={protect ? (e) => e.preventDefault() : undefined}
        width={width}
        contentEditable={false}
        draggable={false}
      />
    </div>
  );
}

function AudioMedia({ url, name }: { url: string; name: string }) {
  return <AudioCard src={useKbFileUrl(url)} name={name} />;
}

function PdfMedia({ url, name }: { url: string; name: string }) {
  return <PdfCard href={useKbFileUrl(url)} name={name} />;
}

/** «Картинки в ряд»: колонок — сколько картинок, до четырёх; на телефоне — по две. */
function Gallery({ images }: { images: GalleryImage[] }) {
  const cols = Math.min(Math.max(images.length, 1), 4);
  return (
    <div className="kb-gallery w-full" contentEditable={false}>
      {images.length > 0 && (
        <div
          className="grid gap-2 max-sm:!grid-cols-2"
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        >
          {images.map((image, i) => (
            <GalleryItem key={`${image.url}-${i}`} image={image} />
          ))}
        </div>
      )}
    </div>
  );
}

function GalleryItem({ image }: { image: GalleryImage }) {
  const src = useKbFileUrl(image.url);
  return (
    <figure className="group/gi relative overflow-hidden rounded-md bg-muted/40">
      {src ? (
        <img
          src={src}
          alt={image.name}
          loading="lazy"
          decoding="async"
          className="h-full max-h-[420px] w-full object-cover"
        />
      ) : (
        <div className="aspect-[4/3] animate-pulse" />
      )}
    </figure>
  );
}
