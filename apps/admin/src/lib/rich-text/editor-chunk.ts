/** Кусок редактора описания (`components/description-editor.tsx`). */
export const loadDescriptionEditor = () => import("@/components/description-editor");

/** Загрузить редактор заранее (наведение на «Изменить»). */
export function preloadDescriptionEditor() {
  void loadDescriptionEditor();
}
