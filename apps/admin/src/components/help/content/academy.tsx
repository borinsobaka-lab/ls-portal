import { useState } from "react";
import { BarChart3, BookOpen, CheckCircle2, HelpCircle, Pencil, Users } from "lucide-react";

import { Block, Demo, Facts, Faq, Steps, Tip, Variants } from "@/components/help/parts";
import type { HelpTopic } from "@/components/help/types";
import { Button } from "@/components/ui/button";
import { ChoiceCard } from "@/components/ui/choice-card";
import { StatusChip } from "@/components/ui/status-chip";
import type { AdminAccess } from "@/lib/admin-access";
import { hasAcademyRight } from "@/lib/nav-sections";
import { cn } from "@/lib/utils";

const can = (need: "create" | "review" | "team") => (a: AdminAccess) => hasAcademyRight(a, need);

const ANSWERS = [
  "Сразу предложить абонемент",
  "Поздороваться и познакомиться",
  "Попросить подождать",
];

/** Вопрос теста: ошибка видна, верный ответ — нет. */
function QuizDemo() {
  const [picked, setPicked] = useState<number | null>(null);
  const [sent, setSent] = useState(false);
  const right = picked === 1;
  return (
    <Demo title="попробуйте ответить">
      <div className="space-y-3 rounded-lg border bg-background p-4">
        <p className="text-sm font-medium">Что сделать первым, когда пришла новая гостья?</p>
        <div className="space-y-2">
          {ANSWERS.map((a, i) => (
            <ChoiceCard
              key={a}
              compact
              disabled={sent}
              aria-pressed={picked === i}
              className={cn(picked === i && "border-foreground/60 bg-muted")}
              onClick={() => setPicked(i)}
            >
              {a}
            </ChoiceCard>
          ))}
        </div>
        {sent ? (
          <div className="flex flex-wrap items-center gap-3 text-sm" aria-live="polite">
            <StatusChip tone={right ? "positive" : "negative"}>
              {right ? "Верно" : "С ошибкой"}
            </StatusChip>
            <span className="text-muted-foreground">
              {right
                ? "При пересдаче этот вопрос больше не зададут."
                : "Верный ответ не показываем — вернитесь к уроку и попробуйте ещё раз."}
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setSent(false);
                setPicked(null);
              }}
            >
              Ещё раз
            </Button>
          </div>
        ) : (
          <Button size="sm" disabled={picked === null} onClick={() => setSent(true)}>
            Ответить
          </Button>
        )}
      </div>
    </Demo>
  );
}

function Learn() {
  return (
    <>
      <Block title="Как пройти курс">
        <Steps
          items={[
            <>
              Откройте <b>«Мои курсы»</b>. Сначала стоят непройденные и просроченные, у каждого
              виден срок и ход.
            </>,
            "Слева — шаги курса: уроки и тесты. Шаг с замком откроется, когда пройдёте предыдущие.",
            "Прочитали урок — отметьте его пройденным внизу и переходите дальше.",
            "Ответьте на вопросы теста. Все шаги пройдены — курс закрыт.",
          ]}
        />
      </Block>
      <QuizDemo />
      <Block title="Какие бывают вопросы">
        <Variants
          label="Вид вопроса"
          options={[
            { value: "one", label: "Один ответ", content: <p>Выберите один вариант.</p> },
            {
              value: "many",
              label: "Несколько",
              content: (
                <p>Отметьте все верные. Засчитается, только если нет ни пропущенных, ни лишних.</p>
              ),
            },
            {
              value: "open",
              label: "Свободный",
              content: (
                <p>
                  Напишите ответ своими словами, иногда можно приложить файл. Его проверит наставник
                  — пока он смотрит, идите дальше по курсу.
                </p>
              ),
            },
          ]}
        />
      </Block>
      <Block title="Если не сдали">
        <p className="text-sm leading-relaxed">
          Ничего страшного: пересдать можно сразу, и только вопросы с ошибкой. Верные ответы
          сохраняются. Пояснение к вопросу подскажет, где в уроке искать ответ.
        </p>
      </Block>
    </>
  );
}

function Build() {
  return (
    <>
      <Block title="Собрать курс">
        <Steps
          items={[
            "«Курсы» → новый курс: название, описание, обложка, папка.",
            <>
              Добавьте шаги: <b>«Урок»</b> — свой текст, <b>«Урок из статьи»</b> — копия статьи базы
              знаний, <b>«Тест»</b> — вопросы.
            </>,
            "Порядок меняется перетаскиванием.",
            <>
              Проверьте глазами сотрудника — <b>«Как видит ученик»</b>. Ваш ход при этом не
              записывается.
            </>,
            "Опубликуйте и назначьте.",
          ]}
        />
      </Block>
      <Tip>
        У опубликованного курса нет черновика: правки в уроках ученики видят сразу. Большие
        изменения лучше готовить в новом курсе.
      </Tip>
      <Block title="Настройки курса">
        <Facts
          items={[
            ["Проходить по порядку", "Следующий шаг открывается после предыдущего"],
            ["Проходной процент", "Сколько верных ответов нужно. У теста может быть свой"],
            ["Срок по умолчанию", "Подставится, когда будете назначать курс"],
            [
              "Эталон для проверяющего",
              "У свободного вопроса: каким должен быть ответ. Ученик его не видит",
            ],
          ]}
        />
      </Block>
      <Block title="Папки и команда">
        <p className="text-sm leading-relaxed">
          В «Настройках» — папки каталога («Администраторы», «Тренеры», «Руководители»): порядок
          меняется перетаскиванием. Там же видно, кто ведёт обучение.
        </p>
        <Facts
          items={[
            ["Создаёт курсы", "Собирает курсы, назначает их и смотрит отчёт"],
            ["Проверяет ответы", "Оценивает свободные ответы учеников"],
            ["Администратор Академии", "Открыто всё"],
          ]}
        />
        <p className="text-sm leading-relaxed">Эти права выдаются ролями: «Управление» → «Роли».</p>
      </Block>
      <Block title="Статья изменилась">
        <p className="text-sm leading-relaxed">
          Если статью, из которой сделан урок, опубликовали заново, у урока появится «Статья
          изменилась». Нажмите <b>«Обновить»</b> и просмотрите вопросы теста — портал напомнит о
          них.
        </p>
      </Block>
    </>
  );
}

function Assign() {
  return (
    <>
      <Block title="Кому назначить">
        <Variants
          label="Кому назначить"
          options={[
            {
              value: "person",
              label: "Человеку",
              content: <p>Конкретным сотрудникам — например, на время стажировки.</p>,
            },
            {
              value: "rule",
              label: "Правилом",
              content: (
                <p>
                  Роли, должности или подразделению. Новый сотрудник, который подходит под правило,
                  получит курс <b>сам</b> — назначать заново не нужно.
                </p>
              ),
            },
          ]}
        />
      </Block>
      <Block title="Срок">
        <Facts
          items={[
            ["До даты", "Один день для всех: «до 1 марта»"],
            ["Дней", "Своё время каждому: «14 дней с назначения». Удобно для новичков"],
            ["Без срока", "Курс висит в «Моих курсах», пока его не пройдут"],
          ]}
        />
      </Block>
      <p className="text-sm leading-relaxed">
        Назначение — вкладка <b>«Ученики»</b> в курсе, кнопка <b>«Назначить»</b>. Там же виден ход
        каждого.
      </p>
    </>
  );
}

function Review() {
  return (
    <>
      <Block title="Проверить ответ">
        <Steps
          items={[
            "Откройте «Проверка»: в списке — попытки со свободными ответами. Их число — на значке раздела.",
            "Прочитайте ответ. Рядом — эталон, если автор курса его написал.",
            <>
              Поставьте <b>«Верно»</b> или <b>«Неверно»</b> и напишите, что поправить: сотрудник
              увидит комментарий.
            </>,
            "Отправьте. С ошибкой — он пересдаст только эти вопросы.",
          ]}
        />
      </Block>
      <Tip>Свои собственные ответы проверить нельзя — это сделает другой наставник.</Tip>
    </>
  );
}

function Report() {
  return (
    <Facts
      items={[
        ["Курсы", "Сколько учеников прошли, проходят, не начали и просрочили"],
        ["Сотрудники", "Курсы каждого и последнее действие. Нажмите на строку — его попытки"],
        [
          "Ошибки",
          "Вкладка внутри курса: доля неверных ответов по каждому вопросу, вместе с пересдачами. Много ошибок — повод переписать урок или сам вопрос",
        ],
      ]}
    />
  );
}

function Questions() {
  return (
    <Faq
      items={[
        [
          "Почему шаг закрыт?",
          "Курс проходят по порядку: сначала нужен предыдущий урок или тест. Тест, который ждёт проверки наставника, следующие шаги не держит.",
        ],
        [
          "Как узнать правильный ответ?",
          "Портал показывает, где ошибка, но не верный вариант — иначе тест теряет смысл. Ответ есть в уроках курса.",
        ],
        [
          "Курса нет в «Моих курсах»",
          "Его вам не назначили. Спросите руководителя или автора курса.",
        ],
        [
          "Можно пройти курс ещё раз?",
          "Уроки остаются открытыми — перечитывайте когда угодно, даже после завершения.",
        ],
      ]}
    />
  );
}

export const topics: HelpTopic[] = [
  {
    id: "learn",
    title: "Пройти курс",
    lead: "Короткие уроки и тесты: учитесь в своём темпе, главное — успеть к сроку.",
    icon: BookOpen,
    pages: ["/academy", "/academy/my"],
    Body: Learn,
  },
  {
    id: "build",
    title: "Создать курс",
    lead: "Уроки, тесты и порядок прохождения.",
    icon: Pencil,
    pages: ["/academy/courses", "/academy/settings"],
    audience: "Авторам курсов",
    visible: can("create"),
    Body: Build,
  },
  {
    id: "assign",
    title: "Назначить курс",
    lead: "Людям по имени или правилом — чтобы новички получали курс сами.",
    icon: Users,
    audience: "Авторам курсов",
    visible: can("create"),
    Body: Assign,
  },
  {
    id: "review",
    title: "Проверить ответы",
    lead: "Свободные ответы оценивает человек.",
    icon: CheckCircle2,
    pages: ["/academy/review", "/academy/attempts"],
    audience: "Наставникам",
    visible: can("review"),
    Body: Review,
  },
  {
    id: "report",
    title: "Отчёт",
    lead: "Кто прошёл обучение, а кому пора напомнить.",
    icon: BarChart3,
    pages: ["/academy/report"],
    audience: "Авторам и наставникам",
    visible: can("team"),
    Body: Report,
  },
  {
    id: "faq",
    title: "Вопросы и ответы",
    lead: "О чём спрашивают чаще всего.",
    icon: HelpCircle,
    Body: Questions,
  },
];
