import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useConfirm } from "@/components/confirm-dialog";
import { supabase } from "@/integrations/supabase/client";
import { useStaffProfile } from "@/hooks/use-staff-profile";
import { useStorageUrl } from "@/lib/storage";
import { unregisterPushDevice } from "@/lib/notifications/push-client";
import { setSignedIn } from "@/lib/query";

/**
 * Кто вошёл и выход с подтверждением — у рейки и в шторке «Меню» телефона
 * (components/mobile-nav.tsx). `confirmDialog` — отрисовать рядом с кнопкой.
 */
export function useAccountSignOut() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { confirm, confirmDialog } = useConfirm();
  const { data: profile } = useStaffProfile();
  const src = useStorageUrl("avatars", profile?.avatarUrl);
  const name = profile?.displayName ?? "";

  const handleSignOut = async () => {
    const ok = await confirm({
      title: "Выйти из аккаунта?",
      description: name ? `Вы вошли как ${name}.` : undefined,
      confirmLabel: "Выйти",
      destructive: false,
    });
    if (!ok) return;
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
      return;
    }
    // Кэш запросов — данные прошлого сотрудника; следующему он не нужен.
    queryClient.clear();
    toast.success("Вы вышли из аккаунта");
    navigate({ to: "/auth" });
  };

  return { name, src, handleSignOut, confirmDialog };
}
