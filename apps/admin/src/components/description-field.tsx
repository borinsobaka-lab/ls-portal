/**
 * Поле «Описание» с форматированием для форм: редактор грузится отдельным
 * чанком (`description-editor.tsx`), пока грузится — болванка его высоты.
 */
import { lazy, Suspense, type ComponentProps } from "react";

import { loadDescriptionEditor } from "@/lib/rich-text/editor-chunk";

const DescriptionEditor = lazy(loadDescriptionEditor);

export function DescriptionField(props: ComponentProps<typeof DescriptionEditor>) {
  const h = props.size === "compact" ? "h-[7rem]" : "h-[9.5rem]";
  return (
    <Suspense fallback={<div className={`${h} rounded-md border border-input bg-field`} />}>
      <DescriptionEditor {...props} />
    </Suspense>
  );
}
