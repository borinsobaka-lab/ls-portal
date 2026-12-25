/**
 * Поле «Описание» с форматированием для форм: редактор грузится отдельным
 * чанком (`description-editor.tsx`), пока грузится и пока выезжает окно с
 * формой — болванка его высоты (редактор тяжёлый, держал бы первый кадр).
 */
import { lazy, Suspense, type ComponentProps } from "react";

import { useWindowReady } from "@/hooks/use-window-stage";
import { loadDescriptionEditor } from "@/lib/rich-text/editor-chunk";

const DescriptionEditor = lazy(loadDescriptionEditor);

export function DescriptionField(props: ComponentProps<typeof DescriptionEditor>) {
  const h = props.size === "compact" ? "h-[7rem]" : "h-[9.5rem]";
  const blank = <div className={`${h} rounded-md border border-input bg-field`} />;
  if (!useWindowReady()) return blank;
  return (
    <Suspense fallback={blank}>
      <DescriptionEditor {...props} />
    </Suspense>
  );
}
