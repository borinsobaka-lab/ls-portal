import { createFileRoute } from "@tanstack/react-router";

import { AboutPortal } from "@/components/legal/about-portal";
import { LegalLayout } from "@/components/legal/legal-layout";
import { LegalPageSkeleton } from "@/components/page-skeletons";
import { PORTAL_NAME } from "@/lib/brand";

/** «О портале» — главная страница приложения для Google, открыта без входа. */
export const Route = createFileRoute("/about")({
  head: () => ({
    meta: [
      { title: `О портале — ${PORTAL_NAME}` },
      {
        name: "description",
        content: `${PORTAL_NAME} — рабочий портал сети студий Lady Stretch и Lady Jump.`,
      },
    ],
  }),
  pendingComponent: LegalPageSkeleton,
  component: () => (
    <LegalLayout title={`О портале ${PORTAL_NAME}`}>
      <AboutPortal />
    </LegalLayout>
  ),
});
