import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { invalidateBots, messengerErrorText, messengerLinkStart } from "@/lib/messengers/data";
import { MESSENGER_LABEL, botLink } from "@/lib/messengers/types";

/**
 * «Подключиться» к чат-боту: открывает бота в мессенджере со ссылкой, по
 * которой он сразу узнаёт человека. `connecting` — id бота, пока идёт запрос.
 */
export function useBotConnect() {
  const qc = useQueryClient();
  const [connecting, setConnecting] = useState<string | null>(null);
  const connect = async (botId: string) => {
    // Окно открываем сразу (по нажатию), адрес — когда придёт токен:
    // иначе браузер заблокирует его как всплывающее.
    const win = window.open("about:blank", "_blank");
    setConnecting(botId);
    try {
      const r = await messengerLinkStart(botId);
      const url = botLink(r.messenger, r.username, r.token);
      if (win) win.location.href = url;
      else window.location.href = url;
      toast.success(`Откройте ${MESSENGER_LABEL[r.messenger]} и нажмите «Запустить»`);
      for (const ms of [8_000, 20_000, 45_000])
        window.setTimeout(() => void invalidateBots(qc), ms);
    } catch (e) {
      win?.close();
      toast.error(messengerErrorText(e));
    } finally {
      setConnecting(null);
    }
  };
  return { connect, connecting };
}
