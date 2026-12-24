import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { unregisterPushDevice } from "@/lib/notifications/push-client";
import { setSignedIn } from "@/lib/query";

/** Выход из аккаунта — кнопка окна «Мой аккаунт» (components/account-dialog.tsx). */
export function useAccountSignOut() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  /** Выйти без вопроса; false — не вышло. */
  const signOut = async (): Promise<boolean> => {
    // Этот браузер больше не получает пуши ушедшего (не дольше 3 с).
    await unregisterPushDevice();
    // scope local: учётная запись у сотрудника-клиента общая с клиентским
    // приложением, глобальный выход (по умолчанию) выкинул бы и оттуда.
    // Ещё до выхода: запросы страницы, не успевшие закончиться, ответят
    // отказом без сессии — тостов «Не удалось загрузить…» не будет.
    setSignedIn(false);
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (error) {
      setSignedIn(true);
      toast.error(error.message);
      return false;
    }
    // Кэш запросов — данные прошлого сотрудника; следующему он не нужен.
    queryClient.clear();
    toast.success("Вы вышли из аккаунта");
    void navigate({ to: "/auth" });
    return true;
  };

  return { signOut };
}
