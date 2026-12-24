/**
 * Картинка шаблона задачи: в карточке, в списке «Из шаблона», в форме шаблона.
 * Без картинки — цветная плашка с первыми буквами названия (цвет — от названия,
 * как у аватарок): шаблоны отличаются с первого взгляда и без неё.
 */
import { avatarStyle } from "@/lib/avatar-color";
import { initials } from "@/lib/format";
import { useSignedFileUrl } from "@/lib/resumable-upload";
import { TASK_BUCKET } from "@/lib/tasks/data";
import { cn } from "@/lib/utils";

export function TemplateImage({
  path,
  name,
  className,
}: {
  path: string | null;
  name: string;
  className?: string;
}) {
  const { data: url } = useSignedFileUrl(TASK_BUCKET, path);
  const box = cn("size-16 shrink-0 rounded-lg text-xl", className);
  if (path && url)
    return <img src={url} alt="" loading="lazy" className={cn(box, "object-cover")} />;
  // Пока ссылка не пришла — плашка того же размера: текст рядом не прыгает.
  if (path) return <span className={cn(box, "bg-muted")} />;
  return (
    <span
      aria-hidden
      className={cn(box, "flex items-center justify-center font-semibold")}
      style={avatarStyle(name)}
    >
      {initials(name)}
    </span>
  );
}
