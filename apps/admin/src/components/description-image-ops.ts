/**
 * Вставка картинок в описание задачи — без React (кнопка и показ —
 * `description-images.tsx`). Часть чанка редактора описания.
 */
import { Extension, type Editor, type EditorOptions } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { toast } from "sonner";

import { KbFileTooLarge, uploadKbFile } from "@/lib/kb/files";
import { addPendingImage, finishPendingImage } from "@/lib/rich-text/pending-images";

/** Куда класть картинки: папка `kb-media` (карточка задачи) или «потом» (постановка). */
export type ImageTarget = { folder: string } | "deferred";

const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i;
const isImage = (f: File) => IMAGE_TYPES.test(f.type);

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

/** Ширина картинки в тексте — как у неё, но не шире колонки описания. */
async function previewWidth(file: File): Promise<number> {
  try {
    const bmp = await createImageBitmap(file);
    const w = bmp.width;
    bmp.close();
    return Math.min(w, 720);
  } catch {
    return 512;
  }
}

/** Поставить у блока-картинки новый адрес (после загрузки), не трогая историю правок. */
function setImageUrl(ed: Editor, blockId: string, url: string): boolean {
  if (ed.isDestroyed) return false;
  let found = false;
  const tr = ed.state.tr;
  ed.state.doc.descendants((node, pos) => {
    if (found || node.type.name !== "bnBlock") return !found;
    const block = node.attrs.block as { id?: string; props?: Record<string, unknown> } | null;
    if (block?.id !== blockId) return false;
    tr.setNodeMarkup(pos, undefined, { block: { ...block, props: { ...block.props, url } } });
    found = true;
    return false;
  });
  if (found) ed.view.dispatch(tr.setMeta("addToHistory", false));
  return found;
}

function removeImage(ed: Editor, blockId: string) {
  if (ed.isDestroyed) return;
  ed.state.doc.descendants((node, pos) => {
    if (node.type.name !== "bnBlock") return true;
    if ((node.attrs.block as { id?: string } | null)?.id === blockId) {
      ed.view.dispatch(ed.state.tr.delete(pos, pos + node.nodeSize).setMeta("addToHistory", false));
    }
    return false;
  });
}

/** Вставить картинки (на место курсора или в `pos`) и загрузить их. */
export async function insertImages(
  ed: Editor | null,
  files: File[],
  target: ImageTarget,
  pos?: number,
): Promise<void> {
  if (!ed) return;
  let at = pos;
  for (const file of files) {
    if (!isImage(file)) {
      toast.info(`«${file.name}» — не картинка. Файлы прикрепляйте в «Файлах» задачи.`);
      continue;
    }
    const id = newId();
    const width = await previewWidth(file);
    if (ed.isDestroyed) return;
    const node = {
      type: "bnBlock",
      attrs: {
        block: {
          id,
          type: "image",
          props: {
            backgroundColor: "default",
            textAlignment: "left",
            name: file.name,
            url: addPendingImage(id, file, target === "deferred"),
            caption: "",
            showPreview: true,
            previewWidth: width,
          },
          children: [],
        },
      },
    };
    if (at !== undefined) {
      ed.chain().insertContentAt(at, node).run();
      at = undefined;
    } else {
      ed.chain().focus().insertContent(node).run();
    }
    if (target === "deferred") continue;
    uploadKbFile(target.folder, file)
      .then((url) => {
        setImageUrl(ed, id, url);
        finishPendingImage(id);
      })
      .catch((e: unknown) => {
        finishPendingImage(id, true);
        removeImage(ed, id);
        toast.error(
          e instanceof KbFileTooLarge
            ? e.message
            : `Не удалось загрузить «${file.name}»: ${e instanceof Error ? e.message : String(e)}`,
        );
      });
  }
}

/** Вставка картинок из буфера и перетаскиванием (для `editorProps`). */
export function imagePasteDrop(
  getEditor: () => Editor | null,
  getTarget: () => ImageTarget | undefined,
): Pick<NonNullable<EditorOptions["editorProps"]>, "handlePaste" | "handleDrop"> {
  const images = (list: FileList | undefined | null) => Array.from(list ?? []).filter(isImage);
  return {
    handlePaste: (_view, event) => {
      const target = getTarget();
      const files = images(event.clipboardData?.files);
      if (!target || files.length === 0) return false;
      event.preventDefault();
      void insertImages(getEditor(), files, target);
      return true;
    },
    handleDrop: (view, event, _slice, moved) => {
      const target = getTarget();
      if (moved || !target) return false;
      const files = images(event.dataTransfer?.files);
      if (files.length === 0) return false;
      event.preventDefault();
      const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
      void insertImages(getEditor(), files, target, pos);
      return true;
    },
  };
}

/** После картинки в самом конце — пустой абзац: было куда писать дальше. */
export const TrailingParagraph = Extension.create({
  name: "trailingParagraph",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("trailingParagraph"),
        appendTransaction: (_trs, _old, state) => {
          const last = state.doc.lastChild;
          if (!last || last.type.name !== "bnBlock") return null;
          return state.tr.insert(state.doc.content.size, state.schema.nodes.paragraph.create());
        },
      }),
    ];
  },
});
