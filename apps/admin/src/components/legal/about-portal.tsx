import { Link } from "@tanstack/react-router";

import { LegalHeading, LegalList } from "@/components/legal/legal-layout";
import { Button } from "@/components/ui/button";
import { PORTAL_NAME } from "@/lib/brand";
import { OPERATOR, PRIVACY_PATH } from "@/lib/legal";

/**
 * Страница «О портале» (`/about`) — главная страница приложения для Google:
 * что это за портал и зачем ему Google Календарь.
 */
export function AboutPortal() {
  return (
    <>
      <p>
        {PORTAL_NAME} — закрытый рабочий портал сети студий растяжки Lady Stretch и студий Lady
        Jump. Им пользуются сотрудники студий, партнёры-франчайзи и управляющая компания сети.
        Доступ выдаёт администратор портала; самостоятельной регистрации нет.
      </p>

      <LegalHeading>Что есть на портале</LegalHeading>
      <LegalList>
        <li>
          <b>База знаний</b> — стандарты, инструкции и регламенты сети.
        </li>
        <li>
          <b>Академия</b> — курсы и тесты для обучения сотрудников.
        </li>
        <li>
          <b>Аналитика</b> — отчёты о работе студий и маркетинге.
        </li>
        <li>
          <b>Задачи, чаты и календарь</b> — совместная работа команды: поручения, переписка,
          видеозвонки и встречи.
        </li>
      </LegalList>

      <LegalHeading>Зачем порталу Google Календарь</LegalHeading>
      <p>
        В разделе «Календарь» сотрудник может по желанию подключить свой Google Календарь
        («Календарь» → «Интеграция»):
      </p>
      <LegalList>
        <li>
          события из выбранных календарей Google показываются в его календаре на портале — чтобы
          видеть всё расписание в одном месте и не назначать встречи на занятое время;
        </li>
        <li>
          встречи и события портала (где он участник) появляются в его Google Календаре — на
          телефоне, с напоминаниями Google.
        </li>
      </LegalList>
      <p>
        Сотрудник сам выбирает направления и календари, видит события Google только он, а отключить
        интеграцию можно в любой момент. Как портал обращается с данными Google — в{" "}
        <Link to={PRIVACY_PATH} className="underline underline-offset-4">
          политике конфиденциальности
        </Link>
        .
      </p>

      <LegalHeading>Владелец портала</LegalHeading>
      <p>
        {OPERATOR.name}, ИНН {OPERATOR.inn}, ОГРНИП {OPERATOR.ogrnip}, {OPERATOR.address},{" "}
        {OPERATOR.email}.
      </p>

      <div className="flex flex-wrap gap-3 pt-4">
        <Button asChild>
          <Link to="/auth">Войти на портал</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to={PRIVACY_PATH}>Политика конфиденциальности</Link>
        </Button>
      </div>
    </>
  );
}
