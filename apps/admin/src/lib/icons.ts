/**
 * Иконки Hugeicons под именами lucide-react.
 *
 * Alias в vite.config превращает каждый `from "lucide-react"` в этот файл,
 * поэтому имена в компонентах менять не пришлось — включая вендоренные
 * components/ui/*, которые лучше держать близко к upstream shadcn.
 *
 * Hugeicons именует иконки по-своему (Search01Icon, Delete02Icon), но заодно
 * отдаёт псевдонимы под именами lucide — по ним и импортируем. Часть
 * псевдонимов оказались неточными (AlertTriangle рисовался кружком,
 * RefreshCwOff не отличался от RefreshCw, Send был конвертом) — для них
 * иконка выбрана вручную, см. MANUAL в scripts/gen-icons.ts.
 *
 * Каждая картинка — своим файлом пакета: его индекс — один модуль, и всё
 * взятое из него попадает в один чанк (а `import * as` увёз бы весь пакет).
 *
 * Сами иконки — в icons/shell.tsx (каркас, с первой страницей) и
 * icons/more.tsx (остальные), их пишет `bun run scripts/gen-icons.ts` по
 * импортам в коде: появилась новая иконка — запусти его.
 */
export * from "./icons/shell";
export * from "./icons/more";
