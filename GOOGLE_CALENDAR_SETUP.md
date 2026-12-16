# Подключение Google Календаря к порталу

Инструкция для браузерного агента (решение владельца 2026-12-16). Цель —
чтобы в портале работала кнопка «Календарь» → «Интеграция» → «Подключить»
(Google Календарь). Код уже на сервере (портал 2.19). Не хватает
OAuth-клиента Google и двух переменных в Coolify. Кратко то же самое —
DEPLOY.md, шаг 21.

| Что                       | Где                                                        |
| ------------------------- | ---------------------------------------------------------- |
| Портал                    | `https://portal.ladyfitpro.ru`                             |
| Coolify                   | `https://coolify.ladyfitpro.ru`                            |
| Google Cloud              | `https://console.cloud.google.com` (Google-аккаунт владельца) |
| Адрес возврата (redirect) | `https://portal.ladyfitpro.ru/api/calendar/google/callback` |
| Доступ (scope)            | `https://www.googleapis.com/auth/calendar`                 |

**Правила**

- Секрет клиента (Client secret) вставлять только в Coolify и в менеджер
  паролей владельца. В отчёт, чат и файлы — только имена переменных.
- Другие переменные в Coolify не трогать. Особенно `ANALYTICS_SECRETS_KEY`:
  им зашифрованы ключи «Аналитики» и доступ сотрудников к Google, новый
  сделал бы их нечитаемыми.
- Приложение публикуется сразу, без режима «Testing» и Test users (решение
  владельца 2026-12-16), — шаг 6. Подтверждения владельца перед «Publish
  app» не нужно; платить Google за проверку не нужно — попросит оплату,
  остановиться.
- Перед каждым шагом проверить, не сделан ли он уже. Если шаг не получается,
  экран выглядит иначе, чем описано, или Google просит оплату или привязку
  карты — остановиться и написать владельцу, что видно на экране.
- Названия пунктов в Google Cloud меняются: «OAuth consent screen» может
  называться «Google Auth Platform» → «Branding / Audience / Data access /
  Clients». Ищите по смыслу.

---

## Перед началом — спросить у владельца

1. В какой Google-аккаунт входить в Google Cloud (лучше общий рабочий
   аккаунт компании, а не личный).
2. Список почт сотрудников, которые будут подключать Google Календарь
   (пока приложение не опубликовано, подключиться могут только они, до 100
   почт). Как минимум — почта самого владельца для проверки.

## Шаг 1. Проект и Calendar API

1. Открыть `https://console.cloud.google.com`, войти в аккаунт из списка выше.
2. Вверху — выбор проекта. Если есть проект «LadyFitPro» (или проект
   «Аналитики» портала) — выбрать его. Иначе «New project» → название
   `LadyFitPro` → Create → выбрать созданный проект.
3. Меню ☰ → «APIs & Services» → «Library» → найти **Google Calendar API** →
   «Enable». Если кнопка «Manage» — уже включено.

## Шаг 2. Экран согласия (OAuth consent screen)

1. Меню ☰ → «APIs & Services» → «OAuth consent screen» (или «Google Auth
   Platform»). Если просит «Get started» — пройти мастер:
   - App name: `LadyFitPro`
   - User support email: почта владельца из выбора
   - Audience / User type: **External**
   - Contact information: та же почта
   - Согласиться с условиями → Create.
2. «Branding» (если есть): Authorized domains → добавить `ladyfitpro.ru`;
   Application home page — `https://portal.ladyfitpro.ru/about`; Application
   privacy policy link — `https://portal.ladyfitpro.ru/privacy` (обе
   страницы открыты без входа) → Save.
3. «Data access» (или «Scopes») → «Add or remove scopes» → в поле ручного
   ввода вставить `https://www.googleapis.com/auth/calendar` → «Add to
   table» → отметить → Update → Save.
4. Test users не нужны: приложение публикуется сразу (шаг 6).

## Шаг 3. OAuth-клиент

1. «Clients» (или «APIs & Services» → «Credentials» → «Create credentials» →
   «OAuth client ID»).
2. Application type: **Web application**, Name: `LadyFitPro portal`.
3. Authorized JavaScript origins — не нужно (оставить пустым).
4. Authorized redirect URIs → «Add URI» → ровно
   `https://portal.ladyfitpro.ru/api/calendar/google/callback`
   (без пробелов и слэша в конце).
5. Create. Откроется окно с **Client ID** и **Client secret** — скопировать
   оба (Client secret потом может быть не виден; если потерян — в клиенте
   «Add secret» и взять новый). Сохранить в менеджер паролей владельца.

## Шаг 4. Переменные в Coolify

1. Открыть `https://coolify.ladyfitpro.ru` → проект портала → ресурс портала
   (Dockerfile `apps/admin/Dockerfile`, домен `portal.ladyfitpro.ru`) →
   «Environment Variables».
2. Добавить (обычные runtime-переменные, **не** «Build Variable»):
   - `GOOGLE_CALENDAR_CLIENT_ID` = Client ID из шага 3
   - `GOOGLE_CALENDAR_CLIENT_SECRET` = Client secret из шага 3
3. Если в том же проекте есть второй ресурс из того же репозитория —
   контейнер фоновых задач (у портала тогда стоит `PUSH_WORKER=off`, DEPLOY.md
   шаг 19), — добавить эти же две переменные и ему.
4. Проверить, что у портала есть переменная `ANALYTICS_SECRETS_KEY`
   (значение не смотреть и не менять). Если её нет — остановиться и
   написать владельцу.
5. Save → «Redeploy» (или «Restart») портала, и фонового контейнера, если
   он есть. Дождаться статуса «Running / Healthy».

## Шаг 5. Проверка

1. Войти в портал `https://portal.ladyfitpro.ru` учётной записью владельца
   (вход — по логину и паролю или по коду из почты; код просить у владельца).
2. Раздел «Календарь» → в меню слева «Интеграция». Надписи «Интеграция с
   Google ещё не настроена на сервере портала» быть не должно, кнопка
   «Подключить» — активная. Если раздела «Календарь» нет — у пользователя
   нет права тестового раздела; написать владельцу.
3. «Подключить» → вход в Google своей почтой. Пока Google не закончил
   проверку, он может показать «Google hasn’t verified this app» → «Continue»
   (или «Дополнительно» → «Перейти на сайт») → разрешить доступ к календарю.
4. Вернуться на портал с сообщением «Google Календарь подключён».
5. Через 1–2 минуты:
   - в меню календаря появилась группа «Google Календарь» с календарями
     Google, на сетке видны их события;
   - создать на портале тестовое событие на завтра «Проверка Google» →
     в Google Календаре (`https://calendar.google.com`) появился календарь
     «LadyFitPro» и в нём это событие (подождать до минуты, обновить);
   - удалить тестовое событие на портале — через минуту оно пропало и в
     Google.

Возможные ошибки:

| Что видно                                            | Что сделать                                                                  |
| ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| Google: «Error 400: redirect_uri_mismatch»           | Сверить адрес в шаге 3.4 буква в букву, сохранить, подождать 5 минут.         |
| Google: «Access blocked … has not completed the Google verification» | Приложение не опубликовано — «Publish app» (шаг 6).                |
| Портал: «Google не выдал постоянный доступ»          | myaccount.google.com → «Безопасность» → «Сторонние приложения» → убрать LadyFitPro → «Подключить» снова. |
| Портал: «Не удалось подключить Google Календарь»     | Проверить переменные шага 4 (нет пробелов), Redeploy, попробовать снова; в логах Coolify портала — строки `[google]`. |

## Шаг 6. Публикация и проверка Google

Доступ к календарю (`…/auth/calendar`) Google считает «чувствительным»:
после публикации подключиться может любой аккаунт Google, но до конца
проверки Google показывает предупреждение «Google hasn’t verified this
app» (его проходят через «Дополнительно» → «Перейти») и пускает не больше
100 человек. Ключ доступа опубликованного приложения не истекает (в режиме
«Testing» — через 7 дней).

1. «Audience» → «Publish app» → Confirm. Статус — **In production**.
2. Подтвердить владение доменом: Google Search Console
   (`https://search.google.com/search-console`) → ресурс «Домен»
   `ladyfitpro.ru` → Google даёт TXT-запись. Её добавляет владелец в DNS
   reg.ru (или агент, если владелец дал доступ) → «Подтвердить». Аккаунт
   Search Console — тот же, что у проекта Google Cloud.
3. Видео для проверки (Google требует, ссылка на YouTube, доступ «по
   ссылке»): запись экрана 1–3 минуты — страница входа портала с адресом в
   строке браузера, «Календарь» → «Интеграция» → «Подключить», экран
   согласия Google (видно название LadyFitPro и запрашиваемый доступ),
   возврат на портал, события Google на сетке портала, событие портала в
   Google Календаре, отключение. Записывать может владелец; без видео —
   написать владельцу.
4. «Verification center» → «Prepare for verification» / «Submit»:
   - зачем нужен доступ (по-английски, можно так): «LadyFitPro is an
     internal portal for employees of the Lady Stretch / Lady Jump studio
     network. A user can optionally connect their own Google Calendar to
     see their Google events in the portal calendar and to export portal
     meetings to a separate “LadyFitPro” calendar in their Google account.
     The app reads calendar lists and events and creates, updates and
     deletes only events it created. Full calendar scope is needed to create
     the “LadyFitPro” calendar and to write events to the calendar the
     user chooses.»;
   - ссылка на видео; страницы — `/about` и `/privacy` (уже в «Branding»).
5. Письма Google о проверке приходят на почту поддержки из шага 2 —
   ответы на них пишет владелец (или агент по его просьбе). Обычно проверка
   идёт от нескольких дней до нескольких недель.

## Отчёт владельцу

Коротко: какой проект Google Cloud использован, что Calendar API включён,
что приложение опубликовано, подтверждён ли домен и отправлена ли проверка, что переменные
`GOOGLE_CALENDAR_CLIENT_ID` и `GOOGLE_CALENDAR_CLIENT_SECRET` заданы (в
каком ресурсе или двух), результат проверки шага 5. Значения ключей в отчёт
не писать.

Напомнить владельцу: до конца проверки Google сотрудники видят
предупреждение о непроверенном приложении (проходится через
«Дополнительно»), а подключиться могут не больше 100 человек.
