/**
 * Скопировать текст в буфер. Текст может прийти с сервера (Promise): Safari
 * разрешает запись, только если она началась в самом нажатии, поэтому обещание
 * отдаём буферу сразу (ClipboardItem). Буфер закрыт — false: страница
 * показывает текст, чтобы его скопировали руками.
 */
export async function copyText(source: string | Promise<string>): Promise<boolean> {
  const text = Promise.resolve(source);
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
      // Отказ сервера вернём ошибкой ниже (await text), а не «необработанным».
      blob.catch(() => {});
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return true;
    } catch {
      // Обещание в ClipboardItem умеют не все браузеры — пробуем обычным способом.
    }
  }
  const value = await text;
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}
