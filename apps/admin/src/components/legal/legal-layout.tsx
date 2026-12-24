import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { PORTAL_NAME } from "@/lib/brand";
import { ABOUT_PATH, OPERATOR, PRIVACY_PATH } from "@/lib/legal";

/**
 * Каркас открытых страниц без входа («О портале», «Политика
 * конфиденциальности», `lib/legal.ts`): белый лист на канве, сверху — название
 * портала и ссылки, снизу — оператор. Каркаса портала (рейка, меню) здесь
 * нет: страницы читают и те, у кого входа нет (проверка Google).
 */
export function LegalLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-canvas px-4 py-6 sm:py-10">
      <div className="mx-auto w-full max-w-3xl">
        <header className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <Link to={ABOUT_PATH} className="text-lg font-semibold">
            {PORTAL_NAME}
          </Link>
          <nav className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <LegalLink to={ABOUT_PATH}>О портале</LegalLink>
            <LegalLink to={PRIVACY_PATH}>Политика конфиденциальности</LegalLink>
            <LegalLink to="/auth">Войти</LegalLink>
          </nav>
        </header>
        <main className="rounded-xl border bg-background px-5 py-6 sm:px-10 sm:py-10">
          <h1 className="text-2xl font-semibold sm:text-3xl">{title}</h1>
          <div className="legal-text mt-6 space-y-4 text-[0.9375rem] leading-relaxed">
            {children}
          </div>
        </main>
        <footer className="mt-4 text-center text-xs text-muted-foreground">
          © {OPERATOR.short}, ИНН {OPERATOR.inn}
        </footer>
      </div>
    </div>
  );
}

function LegalLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      activeProps={{ className: "text-foreground font-medium" }}
    >
      {children}
    </Link>
  );
}

/** Заголовок раздела текста. */
export function LegalHeading({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <h2 id={id} className="scroll-mt-6 pt-4 text-lg font-semibold">
      {children}
    </h2>
  );
}

/** Маркированный список текста. */
export function LegalList({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-1.5 pl-5">{children}</ul>;
}

/** Внешняя ссылка в тексте. */
export function LegalExternal({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-brand-on-light underline underline-offset-4"
    >
      {children}
    </a>
  );
}
