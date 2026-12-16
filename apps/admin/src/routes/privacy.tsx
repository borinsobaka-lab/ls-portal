import { createFileRoute } from "@tanstack/react-router";

import { LegalLayout } from "@/components/legal/legal-layout";
import { PrivacyPolicy } from "@/components/legal/privacy-policy";
import { LegalPageSkeleton } from "@/components/page-skeletons";
import { PORTAL_NAME } from "@/lib/brand";

/** Политика конфиденциальности портала — открыта без входа (`lib/legal.ts`). */
export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: `Политика конфиденциальности — ${PORTAL_NAME}` },
      {
        name: "description",
        content: `Как портал ${PORTAL_NAME} обрабатывает персональные данные и данные Google Календаря.`,
      },
    ],
  }),
  pendingComponent: LegalPageSkeleton,
  component: () => (
    <LegalLayout title="Политика конфиденциальности">
      <PrivacyPolicy />
    </LegalLayout>
  ),
});
