/**
 * Картинки прямо в описании задачи (решение владельца 2026-12-18, по
 * образцу его таск-трекера): кнопка «Картинка» на панели редактора, вставка
 * из буфера (Ctrl+V — скриншот) и перетаскивание. Картинка сразу видна в
 * тексте (пока грузится — с колёсиком), по нажатию — на весь экран, крестик
 * убирает её из описания. Хранится блоком BlockNote `image` — так же, как
 * картинки описаний из прежнего редактора, их карточка задачи и показывает.
 * Куда грузить — `ImageTarget` (папка задачи или «после создания задачи»,
 * `lib/rich-text/pending-images.ts`). Часть чанка редактора описания.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { NodeViewWrapper, type Editor, type NodeViewProps } from "@tiptap/react";
import { ImageIcon, Loader2, X } from "lucide-react";

import { insertImages, type ImageTarget } from "@/components/description-image-ops";
import { KbImageLightbox } from "@/components/kb/image-lightbox";
import { isKbFile, resolveKbFileUrl } from "@/lib/kb/files";
import {
  PENDING_IMAGE_PREFIX,
  pendingImage,
  subscribePendingImages,
} from "@/lib/rich-text/pending-images";
import { embedLabel } from "@/lib/rich-text/blocknote";

/** Кнопка «Картинка» панели форматирования: выбор с компьютера или телефона. */
export function ImageButton({ editor, target }: { editor: Editor; target: ImageTarget }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        title="Картинка (или вставьте скриншот — Ctrl+V)"
        aria-label="Картинка"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => input.current?.click()}
        className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors max-md:w-auto max-md:min-w-0 max-md:flex-1 hover:bg-background hover:text-foreground"
      >
        <ImageIcon className="size-4" />
      </button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = e.currentTarget.files ? Array.from(e.currentTarget.files) : [];
          e.currentTarget.value = "";
          if (files.length) void insertImages(editor, files, target);
        }}
      />
    </>
  );
}

type ImageBlock = { id?: string; type?: string; props?: Record<string, unknown> };

/** Как редактор рисует блок BlockNote: картинку — картинкой, прочее — плашкой. */
export function BnBlockView({ node, selected, deleteNode, editor }: NodeViewProps) {
  const block = (node.attrs.block ?? {}) as ImageBlock;
  if (block.type === "image" && typeof block.props?.url === "string") {
    return (
      <ImageView
        block={block}
        selected={selected}
        editable={editor.isEditable}
        onRemove={deleteNode}
      />
    );
  }
  return (
    <NodeViewWrapper
      className="md-embed"
      data-drag-handle=""
      contentEditable={false}
      title="Правится в редакторе базы знаний — здесь можно передвинуть или удалить"
    >
      {embedLabel(block)}
    </NodeViewWrapper>
  );
}

function ImageView({
  block,
  selected,
  editable,
  onRemove,
}: {
  block: ImageBlock;
  selected: boolean;
  editable: boolean;
  onRemove: () => void;
}) {
  const url = String(block.props?.url ?? "");
  const name = String(block.props?.name ?? "");
  const width = Number(block.props?.previewWidth) || undefined;
  const pendingKey = url.startsWith(PENDING_IMAGE_PREFIX)
    ? url.slice(PENDING_IMAGE_PREFIX.length)
    : (block.id ?? "");
  const pend = useSyncExternalStore(
    subscribePendingImages,
    () => pendingImage(pendingKey),
    () => undefined,
  );
  // Временный адрес картинки этой вкладки: пока грузится и после загрузки
  // (до подписанной ссылки) — без мигания.
  const [local] = useState(() => pendingImage(pendingKey)?.url ?? null);
  const [remote, setRemote] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(false);

  useEffect(() => {
    if (url.startsWith(PENDING_IMAGE_PREFIX)) return;
    if (!isKbFile(url)) {
      setRemote(url);
      return;
    }
    let alive = true;
    resolveKbFileUrl(url)
      .then((u) => alive && setRemote(u))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [url]);

  const src = remote ?? pend?.url ?? local;
  // В окне новой задачи картинка просто ждёт её создания — колёсика нет.
  const uploading = url.startsWith(PENDING_IMAGE_PREFIX) && !!pend && !pend.failed && !pend.waiting;

  return (
    <NodeViewWrapper
      className="group/img relative my-2 w-fit max-w-full"
      data-drag-handle=""
      contentEditable={false}
    >
      <div
        role="button"
        tabIndex={-1}
        title={name}
        onClick={() => src && setZoom(true)}
        className={
          "relative overflow-hidden rounded-md bg-muted " +
          (selected ? "ring-2 ring-ring ring-offset-1" : "")
        }
        style={{ width, maxWidth: "100%" }}
      >
        {src ? (
          <img
            src={src}
            alt={name}
            draggable={false}
            className={"block h-auto w-full cursor-zoom-in" + (uploading ? " opacity-70" : "")}
          />
        ) : (
          <span className="block px-3 py-6 text-center text-sm text-muted-foreground">
            {failed ? "Не удалось загрузить картинку" : "Картинка загружается…"}
          </span>
        )}
        {uploading && (
          <span className="absolute inset-0 grid place-items-center">
            <Loader2 className="size-6 animate-spin text-white drop-shadow" />
          </span>
        )}
        {editable && (
          <button
            type="button"
            title="Убрать из описания"
            aria-label="Убрать из описания"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            className="absolute top-1.5 right-1.5 inline-flex size-7 items-center justify-center rounded-full bg-black/60 text-white opacity-0 transition-opacity group-hover/img:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
          >
            <X className="size-4" />
          </button>
        )}
      </div>
      {zoom && src && (
        <KbImageLightbox
          images={[{ src, name }]}
          index={0}
          protect={false}
          onIndex={() => {}}
          onClose={() => setZoom(false)}
        />
      )}
    </NodeViewWrapper>
  );
}
