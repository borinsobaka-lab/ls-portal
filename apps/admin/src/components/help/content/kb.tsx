import { useState } from "react";
import { BarChart3, BookOpen, Eye, FilePlus, HelpCircle, LockKeyhole, Search } from "lucide-react";

import { Block, Demo, Facts, Faq, Steps, Tip, Variants } from "@/components/help/parts";
import type { HelpTopic } from "@/components/help/types";
import { Button } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import type { AdminAccess } from "@/lib/admin-access";

const isEditor = (a: AdminAccess) => a.kbAdmin || Object.values(a.kb ?? {}).includes("edit");

function Start() {
  return (
    <>
      <Block title="Как устроена база">
        <Facts
          items={[
            [
              "База",
              "Отдельный набор знаний. Если вам открыто несколько, они вкладками под поиском",
            ],
            ["Раздел", "Папка верхнего уровня со своей иконкой — в меню слева"],
            ["Статья", "Сама инструкция. Внутри статьи могут быть вложенные статьи"],
            ["Теги", "Метки вроде #касса: собирают статьи на одну тему из разных разделов"],
          ]}
        />
      </Block>
      <Block title="Главная страница базы">
        <p className="text-sm leading-relaxed">
          Здесь разделы, теги и три быстрых списка: <b>«Избранное»</b>, <b>«Недавно открывали»</b> и{" "}
          <b>«Обновлено недавно»</b> — загляните в последний, чтобы не пропустить новые правила.
        </p>
      </Block>
      <Tip>
        Глазам тяжело читать на белом? Кнопка с солнцем в шапке включает тёмную тему базы знаний.
      </Tip>
    </>
  );
}

const ARTICLES = [
  { title: "Как открыть кассу", tag: "касса", text: "утром проверьте остаток и пробейте чек" },
  { title: "Возврат абонемента", tag: "касса", text: "заявление, паспорт, срок возврата" },
  { title: "Встреча новой гостьи", tag: "сервис", text: "поздоровайтесь и предложите воду" },
];

function SearchDemo() {
  const [q, setQ] = useState("касса");
  const word = q.replace("#", "");
  const found = ARTICLES.filter((a) =>
    `${a.title} ${a.tag} ${a.text}`.toLowerCase().includes(word.slice(0, 4)),
  );
  return (
    <Demo title="что найдётся по разным запросам">
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {["касса", "#касса", "гостья"].map((x) => (
            <Button
              key={x}
              size="sm"
              variant={q === x ? "default" : "outline"}
              onClick={() => setQ(x)}
            >
              {x}
            </Button>
          ))}
        </div>
        <ul className="divide-y rounded-lg border bg-background" aria-live="polite">
          {found.map((a) => (
            <li key={a.title} className="px-4 py-3 text-sm">
              <p className="font-medium">{a.title}</p>
              <p className="text-muted-foreground">
                #{a.tag} · {a.text}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </Demo>
  );
}

function Find() {
  return (
    <>
      <Block title="Поиск">
        <Steps
          items={[
            "Начните печатать в поле вверху: ищем по названиям, тексту и тегам, понимаем разные окончания слов.",
            <>
              Открыли папку — можно искать только в ней: <b>«Только в …»</b> под полем поиска.
            </>,
            "По результатам двигайтесь стрелками ↓ и ↑, открыть — Enter.",
          ]}
        />
      </Block>
      <SearchDemo />
      <Block title="Другие способы">
        <Facts
          items={[
            ["Теги", "Нажмите на тег у статьи или на главной — откроются все статьи с ним"],
            ["Избранное", "Звёздочка у статьи. Список — на главной базы, видите его только вы"],
            ["Ссылка", "Кнопка со ссылкой у статьи копирует адрес — отправьте его коллеге"],
          ]}
        />
      </Block>
    </>
  );
}

function Read() {
  return (
    <>
      <Block title="В статье">
        <Facts
          items={[
            ["Содержание", "На широком экране справа: нажмите на заголовок, чтобы перейти к нему"],
            ["Чек-лист", "Отмечайте пункты прямо в статье. Отметки ваши, другие их не видят"],
            ["Спойлер", "Свёрнутый текст — нажмите, чтобы раскрыть"],
            ["Картинки", "По нажатию открываются на весь экран, листаются стрелками"],
            ["Имя с аватаркой", "Нажмите — откроется карточка сотрудника с контактами"],
            ["Назад / Дальше", "Внизу статьи: соседние статьи по порядку"],
          ]}
        />
      </Block>
      <Block title="Была ли статья полезной?">
        <p className="text-sm leading-relaxed">
          Внизу три смайлика. Поставьте оценку: редакторы увидят, что стоит переписать. Когда статью
          обновят, её можно оценить снова.
        </p>
      </Block>
      <Tip>
        Редакторы видят, кто прочитал статью и какую версию. Если её обновили после вас, вы
        значитесь как «читал прежнюю версию» — откройте её ещё раз.
      </Tip>
    </>
  );
}

/** Черновик и публикация: что видит читатель. */
function PublishDemo() {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const text = {
    old: "Клуб открываем в 9:00.",
    next: "Клуб открываем в 8:30.",
  };
  return (
    <Demo title="что видит читатель, пока вы правите">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-3 rounded-lg border bg-background p-4 text-sm">
          <div className="flex items-center justify-between gap-2">
            <p className="font-medium">Редактор</p>
            {step === 1 && <StatusChip tone="warning">Есть правки</StatusChip>}
          </div>
          <p>{step === 0 ? text.old : text.next}</p>
          {step === 0 && (
            <Button size="sm" variant="outline" onClick={() => setStep(1)}>
              Изменить время
            </Button>
          )}
          {step === 1 && (
            <Button size="sm" onClick={() => setStep(2)}>
              Опубликовать
            </Button>
          )}
          {step === 2 && (
            <Button size="sm" variant="outline" onClick={() => setStep(0)}>
              Показать сначала
            </Button>
          )}
        </div>
        <div className="space-y-3 rounded-lg border bg-background p-4 text-sm">
          <p className="font-medium">Читатель</p>
          <p aria-live="polite">{step === 2 ? text.next : text.old}</p>
        </div>
      </div>
    </Demo>
  );
}

function Write() {
  return (
    <>
      <Block title="Новая статья">
        <Steps
          items={[
            "Откройте раздел и нажмите «Статья» внизу справа. Можно взять шаблон.",
            "Напишите название и текст. Всё сохраняется само — черновиком.",
            <>
              Нажмите <b>«Опубликовать…»</b> и подтвердите. До этого статью видят только редакторы.
            </>,
          ]}
        />
      </Block>
      <PublishDemo />
      <Block title="Что можно вставить">
        <p className="text-sm leading-relaxed">
          Нажмите <b>/</b> на пустой строке — откроется меню блоков.
        </p>
        <Variants
          label="Вид блока"
          options={[
            {
              value: "text",
              label: "Текст",
              content: (
                <p>Заголовки, списки, цитаты, таблицы, две и три колонки, спойлер, чек-лист.</p>
              ),
            },
            {
              value: "media",
              label: "Файлы и видео",
              content: (
                <p>
                  Картинки, в том числе в ряд, видео, PDF, любые файлы до 200 МБ. Видео с RuTube,
                  Kinescope и VK — вставьте ссылку.
                </p>
              ),
            },
            {
              value: "links",
              label: "Связи",
              content: (
                <p>
                  Ссылка на другую статью или на заголовок. <b>@</b> и имя — упомянуть сотрудника.
                </p>
              ),
            },
          ]}
        />
      </Block>
      <Block title="Навести порядок">
        <Facts
          items={[
            [
              "Переставить",
              "Перетащите строку в меню слева: на линию — рядом, внутрь папки — в неё",
            ],
            ["Версии", "«⋯» → «Версии…»: что изменилось, и вернуть прежний текст в черновик"],
            ["Шаблоны", "«⋯» → «Сохранить как шаблон…» — для похожих статей, общие для всех баз"],
            ["В архив", "Статья уходит от читателей, но не удаляется"],
            ["Корзина", "Удалённое хранится 30 дней, потом стирается совсем"],
          ]}
        />
      </Block>
    </>
  );
}

function Access() {
  return (
    <>
      <Block title="Кто видит раздел или статью">
        <p className="text-sm leading-relaxed">
          Откройте «⋯» → <b>«Кто видит…»</b>. По умолчанию действует правило уровнем выше: статью
          видят те же, кто видит раздел, раздел — кто видит базу.
        </p>
        <Variants
          label="Кто видит"
          options={[
            {
              value: "up",
              label: "Как выше",
              content: <p>Обычный случай: ничего настраивать не нужно.</p>,
            },
            {
              value: "own",
              label: "Свой список",
              content: (
                <p>
                  Выберите должности, подразделения, роли или отдельных людей. Свой список{" "}
                  <b>заменяет</b> правило выше, а не дополняет его. В меню у такой строки — замок.
                </p>
              ),
            },
          ]}
        />
      </Block>
      <Tip>
        Пустой свой список означает «видят только редакторы». Редакторы базы видят всё всегда.
      </Tip>
      <Block title="Защита содержимого">
        <p className="text-sm leading-relaxed">
          Для важных документов включите «⋯» → <b>«Защита содержимого…»</b>: поверх текста появится
          водяной знак с почтой читателя, а копирование, печать и скачивание закроются. Для всей
          базы — переключатель в её настройках.
        </p>
      </Block>
    </>
  );
}

function Analytics() {
  return (
    <>
      <Facts
        items={[
          ["Обзор", "Сколько прочитали, что популярно, какие статьи прочитали не все"],
          ["Сотрудники", "Кто сколько прочитал и когда заходил. Нажмите на строку — подробности"],
          ["Статьи", "По каждой: кто прочитал, кто читал прежнюю версию, кто не открывал"],
          ["Оценки", "Какие статьи помогли, а какие нет"],
          ["Поиск", "Что ищут и не находят — готовые темы для новых статей"],
        ]}
      />
      <Tip>
        Период — 7, 30 или 90 дней. В отчёт не входят администраторы баз знаний, а у статьи — и её
        авторы.
      </Tip>
    </>
  );
}

function Questions() {
  return (
    <Faq
      items={[
        [
          "Коллега не открывает мою ссылку",
          "У него нет доступа к этому разделу. Редактор базы может добавить его через «Кто видит…», доступ к базе целиком выдаётся ролью в «Управлении».",
        ],
        ["Мои отметки в чек-листе видят другие?", "Нет, они только ваши. Коллеги отмечают свои."],
        [
          "Нашли ошибку в статье",
          "Вверху статьи указан автор: нажмите на имя и напишите ему. Ошибку в самом портале отправляйте через «Сообщить об ошибке».",
        ],
        [
          "Почему не получается скопировать текст?",
          "У статьи включена защита содержимого. Нужен текст — попросите редактора.",
        ],
      ]}
    />
  );
}

export const topics: HelpTopic[] = [
  {
    id: "start",
    title: "Главное за минуту",
    lead: "Правила, инструкции и стандарты сети — в одном месте и всегда в свежей версии.",
    icon: BookOpen,
    pages: ["/kb"],
    Body: Start,
  },
  {
    id: "find",
    title: "Найти нужное",
    lead: "Поиск, теги и избранное.",
    icon: Search,
    Body: Find,
  },
  {
    id: "read",
    title: "Читать статью",
    lead: "Что есть на странице статьи.",
    icon: Eye,
    pages: ["/kb/:/:"],
    Body: Read,
  },
  {
    id: "write",
    title: "Писать и публиковать",
    lead: "От черновика до статьи, которую видят все.",
    icon: FilePlus,
    pages: ["/kb/:/templates", "/kb/:/trash"],
    audience: "Редакторам базы",
    visible: isEditor,
    Body: Write,
  },
  {
    id: "access",
    title: "Кто что видит",
    lead: "Открыть статью одной должности, отделу или человеку.",
    icon: LockKeyhole,
    audience: "Редакторам базы",
    visible: isEditor,
    Body: Access,
  },
  {
    id: "analytics",
    title: "Аналитика чтения",
    lead: "Кто прочитал, что ищут и какие статьи пора переписать.",
    icon: BarChart3,
    pages: ["/kb/:/analytics"],
    audience: "Редакторам базы",
    visible: isEditor,
    Body: Analytics,
  },
  {
    id: "faq",
    title: "Вопросы и ответы",
    lead: "О чём спрашивают чаще всего.",
    icon: HelpCircle,
    Body: Questions,
  },
];
