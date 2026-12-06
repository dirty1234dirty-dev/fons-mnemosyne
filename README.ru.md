<p align="center">
  <img src="assets/hero.jpg" alt="Fons-Mnemosyne's — локальная память на основе событий" width="100%">
</p>

<p align="center">
  <a href="https://github.com/dirty1234dirty-dev/fons-mnemosyne"><img alt="GitHub" src="https://img.shields.io/badge/GitHub-fons--mnemosyne-0D1117?style=flat-square&logo=github&logoColor=white"></a>
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img alt="OLITHM" src="https://img.shields.io/badge/OLITHM-olithm.com-C084FC?style=flat-square&logo=googlechrome&logoColor=white"></a>
  <img alt="AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-22C55E?style=flat-square">
  <img alt="Node.js >= 22.5" src="https://img.shields.io/badge/node-%3E%3D22.5-339933?style=flat-square&logo=nodedotjs&logoColor=white">
  <img alt="317 автоматических тестов" src="https://img.shields.io/badge/tests-317-4C9AFF?style=flat-square">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Local-first" src="https://img.shields.io/badge/local--first-offline%20core-14B8A6?style=flat-square">
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-TW.md">繁體中文</a> · <b>Русский</b></p>

# Fons-Mnemosyne's · Долговременная память на основе событий

**Локальная платформа памяти для кодирующих агентов и обычных приложений.** Единственный источник истины — неизменяемый журнал событий с хеш-цепочкой. Markdown, страницы, снимки восстановления, индексы документов, профили и контекстные пакеты являются производными представлениями и могут быть пересобраны в любой момент. Без базы данных, без облачного аккаунта, без обязательного ключа LLM.

> Fons — источник. Mnemosyne — память. Источник проверяемой памяти, работающий на вашей машине.

---

## OlithmRouter · один API для всех моделей

<div align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/router-banner-dark.png">
      <img src="assets/router-banner-light.png" alt="OlithmRouter — единый шлюз LLM API: один ключ для GPT, Claude и Gemini" width="100%">
    </picture>
  </a>
</div>

Проект создан и поддерживается **OLITHM**. Для стабильной работы агентов нужна надёжная точка входа к моделям. [**OlithmRouter**](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne) — собственный **единый шлюз LLM API** от OLITHM: **один API-ключ, один Base URL**, протоколы **OpenAI, Anthropic и Gemini** на одном домене. Подключены GPT, Claude, Gemini, Grok, DeepSeek, GLM, Kimi и другие модели. В Codex, Claude Code, Gemini CLI и OpenCode достаточно изменить одну строку Base URL. Стабильные группы маршрутизации, оплата по объёму и трассировка каждого запроса.

<p>
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img alt="Сайт" src="https://img.shields.io/badge/%D1%81%D0%B0%D0%B9%D1%82-olithm.com-4F9DFF?style=flat-square&logo=googlechrome&logoColor=white"></a>
  <a href="https://olithm.com/models?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img alt="Модели" src="https://img.shields.io/badge/%D0%BC%D0%BE%D0%B4%D0%B5%D0%BB%D0%B8-%D0%B0%D0%BA%D1%82%D1%83%D0%B0%D0%BB%D1%8C%D0%BD%D1%8B%D0%B5%20%D1%86%D0%B5%D0%BD%D1%8B-2EA043?style=flat-square"></a>
  <a href="https://olithm.com/docs?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img alt="Документация" src="https://img.shields.io/badge/API-%D0%B1%D1%8B%D1%81%D1%82%D1%80%D1%8B%D0%B9%20%D1%81%D1%82%D0%B0%D1%80%D1%82-0A84FF?style=flat-square"></a>
  <a href="https://github.com/dirty1234dirty-dev/OLAPIConnect"><img alt="Клиент Windows" src="https://img.shields.io/badge/Windows-%D0%BD%D0%B0%D1%81%D1%82%D1%80%D0%BE%D0%B9%D0%BA%D0%B0%20%D0%B2%20%D0%BE%D0%B4%D0%B8%D0%BD%20%D0%BA%D0%BB%D0%B8%D0%BA-0078D4?style=flat-square&logo=windows&logoColor=white"></a>
</p>

---

## Что это

Большинство систем «памяти агента» держат в критическом пути краткое изложение, векторный индекс или облачную базу данных. Если изложение искажено, индекс устарел или сервис недоступен, память незаметно превращается в вымысел.

Fons-Mnemosyne's делает наоборот:

1. **Каждое событие добавляется в журнал JSONL с хеш-цепочкой.** Номера последовательности, метки времени, ID событий и хеши формирует система, а не модель.
2. **Всё остальное — представления.** `session.md`, recovery-файлы, страницы, сводки, индексы документов и контекстные пакеты выводятся из проверенных событий журнала и пересобираются в любой момент.
3. **Ответ должен иметь доказательства.** Evidence-пакет проверяет хеш-цепочку, вершину метаданных и хеши blob-объектов, прежде чем выдать ограниченные фрагменты со ссылками. Если цепочка повреждена, сессия пропускается и попадает в отчёт, а не «ремонтируется» в более удобную историю.
4. **Удаление обратимо по замыслу.** Forget за диапазон времени сначала строит отчёт о влиянии, затем создаёт tombstone, пересобирает все представления и может быть отменён через restore.
5. **Ядро работает офлайн.** Нет телеметрии, облачной синхронизации и скрытых исходящих запросов. Необязательный семантический rerank внедряет вызывающая сторона; при сбое происходит детерминированный откат.

### Чем это не является

- Не облачный SaaS, не многопользовательский сервер и не продукт синхронизации между устройствами.
- Не семантический граф знаний: граф происхождения лишь показывает, какая сессия касалась файла, решения или документа.
- Не конвейер обработки документов: только текст UTF-8, без PDF/OCR, изображений, аудио и облачных коннекторов.
- Не заявление о превосходстве над платными сервисами. Платное сравнение остаётся **`not_run`**; все числа ниже локальные и воспроизводимые.

---

## Зачем это нужно

У кодирующих агентов есть характерный сбой: они могут написать две тысячи строк корректного кода и забыть архитектурное решение, принятое 40 минут назад. Журнал чата — не память. Сводки дрейфуют. «Восстановление» часто оказывается правдоподобной выдумкой.

Инварианты проекта намеренно жёсткие:

| Инвариант | Следствие |
| --- | --- |
| Журнал — единственная истина | Ни один производный файл не становится вторым источником истины. |
| Время и ID формирует система | Модель не может задним числом поставить метку или подделать событие. |
| Сначала проверка, потом отрисовка | Повреждённая цепочка приводит к fail closed; Markdown не пересобирается из непроверенных событий. |
| Сначала доказательства, потом ответ | Утверждения несут ID событий; утверждения без источника отклоняются или помечаются. |
| Удаление с квитанцией | Forget сначала выполняется как dry-run, затем создаётся tombstone; восстановление возможно. |
| Индексы пересобираемы | Страницы, индексы документов и графы можно удалить и построить заново. |
| Офлайн-ядро | Для ядра не нужны ключ, сеть или аккаунт поставщика. |

---

## Возможности

### 1. Проверяемый журнал событий

- Отдельный append-only JSONL на сессию с `seq`, `prev_hash` и `hash`.
- Системные UTC-метки времени и ID событий; ключи дедупликации.
- Межпроцессные блокировки, hard-link reaper guard, восстановление оборванного хвоста, восстановление устаревших метаданных.
- Безопасное создание сессии: временный каталог и атомарная публикация только после устойчивой записи `session.start` и метаданных; при сбое не остаётся полуфабриката.
- Крупные payload-объекты выносятся в content-addressed blob.
- `doctor` проверяет общее ядро по пути только для чтения и не переписывает историю.

<p align="center">
  <img src="assets/concept-ledger.jpg" alt="Append-only журнал: стеклянные блоки событий, соединённые одной непрерывной цепью света" width="100%">
</p>

### 2. Универсальный recorder

- Один recorder принимает сообщения пользователя, ответы и рассуждения ассистента, вызовы инструментов, результаты и ошибки, добавление/изменение/удаление файлов, команды, TODO, checkpoint, compaction и ошибки сессии.
- OpenCode — необязательный тонкий адаптер, а не зависимость. Ядро, CLI, HTTP API, SDK и MCP работают без него.
- Чувствительные значения редактируются до записи в журнал: типовые форматы токенов, `Authorization`/`Bearer`, API-ключи, присваивания паролей, учётные данные в URL, PEM private key, символические ссылки рабочей области и приватные пути вроде `.env*`, `opencode.json*` и `READMe` без расширения.
- Приватные вызовы инструментов согласованно подавляются в событиях call, result и error, в том числе после перезапуска процесса.

### 3. Полный Markdown и восстановление

- Каждая сессия создаёт `session.md` с хронологией, решениями, открытыми задачами, изменениями файлов, снимками кода, checkpoint и якорями событий.
- `recovery/<session-id>.md` и `recovery/latest.md` пересобираются при idle, close, dispose и следующем запуске.
- При запуске журнал проверяется до пересборки Markdown. При ошибке проверки существующий файл не перезаписывается, а ошибка выводится наружу.
- Прерванные сессии восстанавливаются **до** принятия новой работы ядром CLI, HTTP или MCP. Необязательный адаптер OpenCode сообщает об ошибке и повторяет попытку, не блокируя host.

### 4. Детерминированные страницы и ключевые точки

- Разбиение по turn, бюджету токенов, смене темы и временному разрыву.
- Правиловое извлечение решений, TODO, файлов, команд, ошибок, вопросов и фактов.
- Кеш страниц привязан к ревизиям sequence/hash журнала; неизменённые страницы переиспользуются.
- Consolidation объединяет дубли ключевых точек и сообщает кандидатов на явное обновление, не записывая их в журнал.

### 5. Гибридный поиск с доказательным фильтром

- BM25 по страницам, событиям и документам.
- Расширение графа происхождения: session ↔ file / decision / document.
- Evidence-пакет с временной линией конфликтов current/historical, устаревшими решениями, ограниченными фрагментами и ссылками на уровне утверждений.
- Необязательный provider-neutral cosine rerank во время выполнения; векторы не сохраняются, при сбое поставщика используется локальный baseline.
- Шесть разделов контекстного бюджета: working, episodic, archival, graph, evidence, recent transcript.

### 6. Forget и restore по диапазону времени

```bash
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24        # dry-run: отчёт о влиянии
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24 --apply # tombstone + пересборка
fons-mnemosyne restore --latest
```

- Охватывает сессии, события, страницы, файлы, снимки кода, core memory, состояние адаптации, Markdown, recovery, экспорт и статистику.
- События, добавленные параллельно после снимка влияния, всё равно скрываются тем же tombstone.
- Restore удаляет tombstone и пересобирает все представления.
- `--hard` сейчас фиксирует только намерение и не переписывает журнал физически. Это осознанно: хеш-цепочка и восстановимость сохраняются до тех пор, пока отдельный механизм compaction не будет доказан.

<p align="center">
  <img src="assets/concept-forget-restore.jpg" alt="Forget и restore по диапазону времени: сегмент памяти сохранён в янтарном стекле на непрерывной временной линии" width="100%">
</p>

### 7. История кода в теневом Git

- Отдельный теневой репозиторий отслеживает содержимое файлов рабочей области, не затрагивая реальный индекс Git.
- `as-of` обрабатывает добавленные, изменённые, удалённые и переименованные файлы с обеих сторон rename.
- `undo` восстанавливает диапазон из blob-объектов теневого репозитория, включая двоичные файлы.
- Перед изменением создаётся safety snapshot; при сбое любого файла затронутые файлы откатываются из safety blob.
- Отклоняются symlink/junction, обход путей, каталоги на месте файлов, пустые пути и невозможные даты.
- Не используются `git checkout`, `git apply` или `--3way`, поэтому реальный индекс репозитория не переписывается.

### 8. Библиотека документов

- `document.ingest` и `document.delete` — события журнала.
- Content-addressed blob, детерминированное разбиение на чанки, пространства, версии, delete/revive.
- Индекс пересобирается из вершин сессий и tombstone; при подмене или повреждённой цепочке — fail closed.
- Нет ограничения в 10 000 документов; не нужны ключи LLM или embedding; полностью офлайн.
- Только текст: md, txt, json, csv и распространённые расширения исходного кода.

### 9. Профили и происхождение

- `profile` объединяет core memory, недавние решения, открытые задачи, файлы и статистику документов с источниками page/document/event.
- `graph` описывает только происхождение: какая сессия касалась файла, создала решение или загрузила документ.
- Видимость forget/delete соблюдается во всех представлениях.

### 10. Локальная платформа, а не только библиотека

- CLI: init, doctor, session, record, search, context, memory, evidence, page, documents, profile, graph, forget/restore, code history, adaptation, export, serve.
- HTTP API только на loopback: Bearer, timing-safe сравнение, лимит тела, структурированные ошибки, жизненный цикл сессий, дедупликация.
- Read-only dashboard с токеном: HttpOnly cookie, CSP, экранирование HTML.
- Типизированный TypeScript-клиент с `AbortSignal` и структурированными ошибками API.
- MCP stdio server с 36 инструментами; `createMcpServer(getConfig?)` встраивается в существующий Node-процесс.
- Subpath-экспорты: core, types, mcp, plugin, recorder, adapters, memory, opencode types, server, client.

### 11. Адаптация по триггеру проблемы

Большинство систем памяти либо проводят онбординг, либо сканируют каждое сообщение. Эта остаётся idle.

- Только явная проблема или исправление запускает кандидата.
- Ровно один кандидат на видимое `user.message`.
- Кандидат обязан ссылаться на записанное исходное событие; пользователь должен явно подтвердить.
- До подтверждения ничего не попадает в обычный контекст.
- Подтверждённые предпочтения хранятся в компактном управляемом `adaptation.md` и соблюдают forget/restore.

---

## Архитектура

<p align="center">
  <img src="assets/architecture.png" alt="Четырёхуровневая архитектура памяти: неизменяемый журнал, извлечение, память сессии, поиск и внедрение" width="100%">
</p>

```text
Уровень 3  Поиск и внедрение   BM25 + provenance + evidence + опциональный cosine
Уровень 2  Память сессии       core memory · pages · adaptation · compression
Уровень 1  Извлечение памяти   детерминированные страницы, ключевые точки, разбиение
Уровень 0  Журнал событий      JSONL с хеш-цепочкой · теневой Git · транскрипты
```

Главное правило:

> Любое производное представление можно пересобрать из проверенных событий уровня 0. Markdown, страницы, индексы, recovery и контекстные пакеты никогда не являются единственной копией.

<p align="center">
  <img src="assets/crash-recovery.png" alt="Восстановление после сбоя: надёжность системы против реконструкции моделью" width="100%">
</p>

---

## Эффективность токенов и кеша

Цель — не «дать меньше контекста и поэтому знать меньше», а **сохранить ту же supported accuracy при меньшем числе токенов и более стабильном префиксе промпта**.

### Что реализовано

| Механизм | Эффект |
| --- | --- |
| Idle означает idle | Нет онбординга, сканирования каждого сообщения, генерации кандидатов и записи в core. Простаивающая сессия не внедряет токены core memory или adaptation; остаются только фиксированный контракт памяти и одна строка с указателем на ledger/session. |
| Контракт внедряется один раз | Контракт памяти добавляется один раз в конец массива system prompt; существующий префикс host не переписывается. |
| Стабильный порядок | Core memory всегда отображается в одном порядке: adaptation → active → project → profile. Стабильные префиксы удобны для кеша по построению. |
| Жёсткий бюджет | Core memory ограничена 1 200 оценочными токенами и детерминированно обрезается; hybrid bundle по умолчанию 1 200 (1 800 для compaction). |
| Кеш страниц по ревизии | Страницы переиспользуются, пока sequence/hash журнала не изменились; индексы пересобираются только при изменении вершин сессий или tombstone. |
| Шесть разделов сжатия | Working, episodic, archival, graph, evidence и recent transcript получают ограниченную долю; решения, открытые задачи, ошибки и факты со ссылками сохраняются первыми. |
| Нет скрытых вызовов моделей | Ядру не нужны ключи LLM или embedding. Cosine rerank выполняется только при явном внедрении провайдера; при сбое — локальный откат. |
| Доказательства вместо объёмного контекста | На exact fixture: 7 075 токенов evidence против 23 237 у BM25-event (примерно на 70% меньше) при supported accuracy 1.00 в обоих случаях. Natural fixture: 12 079 против 23 298 (примерно на 48% меньше), снова 1.00 против 1.00. |

### Что честно не заявляется

- Fons-Mnemosyne's не управляет prompt-кешем поставщика модели. Фактический процент попаданий зависит от host, модели и провайдера.
- В репозитории нет собственного «cache API» или постоянного KV-кеша. Утверждение уже: **детерминированные бюджеты, стабильный порядок префикса, отсутствие внедрения core memory в idle, переиспользование по ревизии и измеренное сокращение токенов без падения supported accuracy**.
- Меньше контекста всегда может ухудшить какой-то запрос. Поэтому benchmark содержит non-inferiority gate и проверки падения по категориям, а не только меньшее число токенов.

---

## Измеренные результаты

Все результаты локальные, синтетические и воспроизводимые. Артефакты лежат в [`benchmarks/`](benchmarks). Платное коммерческое сравнение — **`not_run`**.

### CodeLedgerBench · exact-selector fixture

| Метрика | Evidence bundle | Сильнейший локальный baseline (BM25 events) |
| --- | ---: | ---: |
| TAU на 1k токенов | **0.1413** | 0.0349 |
| Supported-accuracy proxy | **1.00** | 1.00 |
| R@20 | **1.00** | 1.00 |
| Точность отрендеренных доказательств @20 | **1.00** | 0.410 |
| Выявление противоречий | **1.00** | 0.00 |
| Точность отказа | **1.00** | 1.00 |
| Токены evidence | **7 075** | 23 237 |
| TAU ratio | **4.05×** | 1.00× |
| Задержка p50 / p95 | **5.80 / 7.30 мс** | 10.55 / 12.09 мс |

В 28 из 32 запросов встроен gold dedupe selector, и все 22 answerable-запроса selector-assisted. **4.05× — это oracle-assisted верхняя граница, а не результат на естественном языке.**

### CodeLedgerBench · natural fixture

| Метрика | Evidence bundle | Сильнейший локальный baseline (BM25 events) |
| --- | ---: | ---: |
| TAU на 1k токенов | **0.0816** | 0.0346 |
| Supported-accuracy proxy | **1.00** | 1.00 |
| R@20 | **1.00** | 1.00 |
| Точность отрендеренных доказательств @20 | **0.903** | 0.372 |
| Выявление противоречий | **1.00** | 0.00 |
| Токены evidence | **12 079** | 23 298 |
| TAU ratio | **2.36×** | 1.00× |

В natural fixture **0/32 селекторов**, но 24/32 запросов всё ещё упоминают сессию, а 22/32 — роль события. Это «без селектора», а не полностью свободный поиск. Delta supported accuracy равна 0 в обоих fixture, поэтому acceptance использует **non-inferiority −0.05**, а не заявление о более высокой исходной точности.

### Масштаб документов · 10 001 документ

| Метрика | Результат |
| --- | ---: |
| Документов загружено | **10 001** |
| Скорость ingest | 115 док/с (86.7 с) |
| Пересборка индекса | 2 196 док/с (4.55 с) |
| Recall@20 | 1.00 (100 marker-запросов) |
| Задержка запроса | 21.75 мс медиана · 25.59 мс p95 · 152.99 мс максимум |
| RSS | 341 МБ |
| Ключ LLM / embedding | **не требуется** |
| Сеть | **не требуется** |
| Платное сравнение | **`not_run`** |

100 запросов к документам используют уникальные маркеры `record kwN`, поэтому это smoke test инфраструктуры ingest/index, а не заявление о качестве семантического поиска. Время зависит от машины.

### Воспроизведение

```bash
npm test
npm run bench
npm run bench:natural
npm run bench:docs
```

---

## Быстрый старт

Требования: Node.js **>= 22.5**. Для истории кода нужен `git`; остальное работает без него.

```bash
git clone https://github.com/dirty1234dirty-dev/fons-mnemosyne.git
cd fons-mnemosyne
npm install
npm run build

node dist/cli.js init
node dist/cli.js doctor
node dist/cli.js session start --title "First memory"
node dist/cli.js record note --content "The ledger is the source of truth."
node dist/cli.js search "source of truth"
node dist/cli.js status
```

Прямое использование CLI:

```bash
npm link                 # опционально: fons-mnemosyne в PATH
fons-mnemosyne doctor
```

Без link:

```bash
node dist/cli.js doctor
npm run fons-mnemosyne -- doctor
```

### Опциональная интеграция с OpenCode

Только если вы используете OpenCode:

```bash
node dist/cli.js install
node dist/cli.js doctor --opencode
```

Установщик создаёт:

```text
.opencode/plugins/fons-mnemosyne.js
.opencode/skills/fons-mnemosyne/SKILL.md
opencode.json                 # объединяет mcp["fons-mnemosyne"], перед изменением делает backup
AGENTS.md                     # добавляет раздел Fons-Mnemosyne's (не global)
```

Если `opencode.json` отсутствует, создаётся `fons-mnemosyne-mcp.json` для ручного объединения. После этого перезапустите OpenCode. Ядро не импортирует и не требует `@opencode-ai/plugin` или `@opencode-ai/sdk`.

### Локальный API и dashboard

```bash
export FONS_MNEMOSYNE_API_TOKEN="$(openssl rand -hex 24)"
node dist/cli.js serve --port 7437
```

Откройте `http://127.0.0.1:7437/ui?token=...` один раз, чтобы обменять токен на HttpOnly, SameSite=Strict cookie. Сервер слушает только loopback, если явно не передан `--allow-remote`. TLS, RBAC и мультитенантности нет; для удалённого доступа ставьте reverse proxy.

```bash
curl -s http://127.0.0.1:7437/v1/status \
  -H "Authorization: Bearer $FONS_MNEMOSYNE_API_TOKEN"

curl -s http://127.0.0.1:7437/v1/search \
  -H "Authorization: Bearer $FONS_MNEMOSYNE_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"ledger","scope":"all","limit":5}'
```

### TypeScript SDK

```ts
import { FonsMnemosyneClient } from "fons-mnemosyne/client";

const client = new FonsMnemosyneClient({
  baseUrl: "http://127.0.0.1:7437",
  token: process.env.FONS_MNEMOSYNE_API_TOKEN!,
});

const controller = new AbortController();
const result = await client.search(
  { query: "current auth design", scope: "memory", limit: 5 },
  { signal: controller.signal },
);
console.log(result.memory);
```

### MCP server

```ts
import { createMcpServer } from "fons-mnemosyne/mcp";

const server = createMcpServer(() => config);
await server.connect(yourTransport);
```

Импорт модуля не запускает transport и не завершает процесс. Автономный server предоставляет 36 инструментов: status, doctor, sessions, records, checkpoints, search, context, evidence, hybrid memory, consolidation, pages, Markdown, core memory, forget/restore, recovery, code history, export, documents и adaptation.

---

## Обзор CLI

```bash
# Сессии и записи
fons-mnemosyne session start --title "Refactor auth" --agent build --model provider/model
fons-mnemosyne session list
fons-mnemosyne session checkpoint <session-id> --note "Use JSONL" --summary "..."
fons-mnemosyne session close <session-id> --summary-file summary.md
fons-mnemosyne session recover --latest

# Поиск
fons-mnemosyne search "jsonl ledger" --limit 5
fons-mnemosyne context "current task" --budget 3000
fons-mnemosyne memory hybrid "current task" --budget 3000 --limit 8
fons-mnemosyne evidence "current cache policy" --budget 1200 --limit 12
fons-mnemosyne page build --session <session-id> --force

# Документы
fons-mnemosyne ingest README.md docs/ --space project
cat notes.txt | fons-mnemosyne ingest --stdin --name notes.txt --space inbox
fons-mnemosyne documents list --space project --limit 20
fons-mnemosyne documents delete <doc-id>

# Платформа
fons-mnemosyne profile
fons-mnemosyne graph --limit 200
fons-mnemosyne serve --port 7437

# Адаптация по триггеру проблемы
fons-mnemosyne adaptation status
fons-mnemosyne adaptation propose --kind response_style \
  --value "Keep replies concise." \
  --reason "The user reported overly long replies." \
  --source-event <user-message-event-id>
fons-mnemosyne adaptation confirm <candidate-id> --confirm

# Forget / restore
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24
fons-mnemosyne forget --from 2026-11-20 --to 2026-11-24 --apply
fons-mnemosyne restore --latest

# История кода
fons-mnemosyne code snapshot --message "before refactor"
fons-mnemosyne code restore --mode as-of --at 2026-11-24T12:00:00Z
fons-mnemosyne code restore --mode undo --from 2026-11-24T12:00:00Z --to 2026-11-24T13:00:00Z

# Экспорт
fons-mnemosyne export <session-id> --format md --out session.md
```

Значения `--from`/`--to` только с датой раскрываются в полный **локальный** день; значения со временем или `Z` разбираются как есть. Метки времени журнала всегда UTC ISO.

---

## Структура данных

```text
.fons-mnemosyne/
  workspace.json
  core/
    profile.md          # стабильные факты о пользователе
    project.md          # архитектура, соглашения, команды
    active.md           # текущие цели, решения, открытые задачи
    rules.md            # правила памяти
    adaptation.md       # подтверждённые предпочтения по триггеру проблемы
  sessions/<session-id>/
    meta.json           # метаданные и последние seq/hash
    events.jsonl        # append-only журнал с хеш-цепочкой
    pages.jsonl         # производные страницы
    session.md          # полное производное представление
    summary.md          # опциональная производная сводка
  tombstones/           # манифесты forget
  recovery/             # recovery по сессиям и latest
  snapshots/            # теневой Git и индекс снимков
  state/                # current session, external map, API token, adaptation state
  index/documents.json  # пересобираемый индекс документов
  blobs/                # content-addressed крупные payload и документы
  logs/recorder.log
```

`FONS_MNEMOSYNE_HOME` выносит корень данных за пределы рабочей области; теневой Git исключает его в любом случае.

---

## Безопасность и приватность

- Локальность по умолчанию. Нет телеметрии, облачной синхронизации и встроенных исходящих запросов. Сеть могут использовать только loopback HTTP server/client и явно внедрённый embedding provider.
- API слушает только loopback; Bearer token сравнивается timing-safe; для не-loopback нужен `--allow-remote`.
- Значения токенов никогда не печатаются. При загрузке из файла показывается только путь.
- Redaction покрывает типовые токены, Authorization/Bearer, API-ключи, присваивания password/secret, учётные данные в URL, чувствительные query-параметры, PEM private key, symlink/junction и приватные пути.
- CLI, HTTP, MCP и пересборка Markdown используют путь проверки только для чтения; проверка не чинит оборванный хвост и не переписывает метаданные.
- Теневой Git хранит содержимое файлов рабочей области. Исключайте чувствительные файлы; скомпрометированные учётные данные всё равно нужно ротировать.
- Мягкое удаление не стирает журнал и content-addressed blob физически. Для настоящего compliance-удаления нужен отдельный compaction/rewrite, это часть roadmap.
- В API нет TLS, RBAC, rate limiting и мультитенантности. Не выставляйте его напрямую в интернет.

---

## Сравнение локальных возможностей (без облака)

Таблица сравнивает только локальные/self-hosted возможности. Облачные функции (hosted connectors, cloud console, RBAC, PDF/OCR) вне области. Платное сравнение — **`not_run`**.

| Возможность | Коммерческий self-host baseline (публичные данные, 2026-11) | Этот проект | Локальное доказательство |
| --- | --- | --- | --- |
| Исходники движка | OSS-репозиторий в основном client/docs/visualization; self-host движок — закрытый binary | Весь исходный код TypeScript, собирается из репозитория | `src/core/*`, `npm test` |
| Лимит документов | 10 000 документов в self-host | Лимита 10 000 нет; проверено на 10 001 | `npm run bench:docs` |
| Ключ LLM/embedding | Нужен минимум один LLM key | Ядру не нужен; офлайн BM25 + детерминированные чанки | `llm_key_required: false`, `network_required: false` |
| Ingest документов | Закрытый движок; в OSS-слое ingest нет | События журнала, content-addressed blob, пространства, версии, delete/revive | `src/tests/documents.test.ts` |
| Изоляция namespace | Namespaces | Spaces (1–64 символа, без control-символов и слэшей) | Там же |
| Профили | Есть | `profile` CLI / `GET /v1/profile` с источниками | `src/tests/profile.test.ts` |
| Temporal / связи | Temporal graph внутри движка | Граф происхождения + временная линия конфликтов evidence; не семантический KG | `src/tests/graph.test.ts`, `memory.test.ts` |
| Сжатие контекста | Внутри движка | Шесть разделов бюджета + priority extraction + детерминированная consolidation | `src/tests/memory.test.ts` |
| API / SDK | Облачный API/SDK; self-host OSS dashboard нет | Локальный HTTP API, TypeScript client, MCP, CLI | `src/tests/server.test.ts` |
| Dashboard | Облачная консоль; self-host OSS dashboard нет | Read-only dashboard с токеном (HttpOnly cookie, CSP, escaping) | Там же |
| Аудируемость | Внутренности движка закрыты | Журнал с хеш-цепочкой, `doctor`, fail-closed проверки, пересобираемые индексы | `src/tests/ledger.test.ts`, `documents.test.ts` |
| Телеметрия | Self-host binary по умолчанию с телеметрией | Встроенной телеметрии и облачной синхронизации нет | `network_required: false` |

**Ограничение:** проект имеет локальный hybrid retrieval, evidence gating, provenance и опциональный runtime cosine rerank, но не имеет постоянного embedding-индекса, семантического графа знаний, реального backend Zep/Graphiti/Letta, PDF/OCR или облачных коннекторов. Облачные функции и масштаб эксплуатации не сравниваются. Превосходство над платной версией не заявляется.

---

## Roadmap

- **Phase 2:** постоянные поля embedding, иерархические сводки, межстраничная consolidation, реальная семантическая оценка.
- **Phase 3:** инкрементальный индекс снимков, интерактивное разрешение конфликтов, retention снимков, ссылки из `file.edit` в snapshot в UI.
- **Phase 4:** опциональный Zep/Graphiti episode adapter.
- **Phase 5:** опциональный Letta memory-block adapter с ledger-first обработкой конфликтов.
- **Phase 6:** настоящий `forget --hard` compaction, шифрование at rest, исключение на уровне полей, аудиторские отчёты.
- **Phase 7:** интерактивный TUI, раскрытие page/document и diff viewer в dashboard, поиск по нескольким workspace, более полный `doctor --fix`.

Подробный чек-лист с доказательствами: [`docs/ROADMAP.md`](docs/ROADMAP.md).

---

## Структура репозитория

```text
fons-mnemosyne/
├── src/
│   ├── core/            # ledger, sessions, pages, search, memory, evidence, documents,
│   │                    # tombstones, code history, profile, graph, adaptation, config, util
│   ├── adapters/        # опциональные типы OpenCode
│   ├── tests/           # 317 тестов node:test
│   ├── cli.ts           # CLI
│   ├── server.ts        # loopback HTTP API + dashboard
│   ├── client.ts        # типизированный TypeScript client
│   ├── mcp.ts           # MCP stdio server + встраиваемая factory
│   ├── recorder.ts      # универсальный recorder
│   └── plugin.ts        # опциональный OpenCode plugin
├── docs/
│   ├── ARCHITECTURE.md  # модель данных, поток событий, поиск, удаление, восстановление
│   └── ROADMAP.md
├── benchmarks/          # воспроизводимые отчёты и доказательства по запросам
├── prompts/             # system contract, checkpoint, compaction prompts
├── scripts/             # demo, benchmark, fixture, package smoke test
├── assets/              # hero, концепт-арт, схемы архитектуры и восстановления
├── package.json
├── tsconfig.json
├── LICENSE              # AGPL-3.0-only
└── NOTICE
```

---

## Разработка

```bash
npm install
npm test                 # 317 тестов (316 pass, 1 skip на Windows symlink EPERM)
npm run test:package     # pack, установка в чистый consumer, проверка CLI/API/MCP/SDK
npm run demo             # полный сценарий во временном workspace; -- --keep сохраняет
npm run bench            # exact fixture
npm run bench:natural    # natural fixture
npm run bench:docs       # ingest/search 10 001 документа
node dist/cli.js doctor
```

Тесты используют изолированные временные workspace и не трогают данные вашего проекта.

---

## Дополнительные материалы

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — модель данных, поток событий, поиск, удаление, восстановление, plugin и MCP.
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — roadmap и критерии приёмки, ориентированные на доказательства.
- [`memory_architecture.html`](memory_architecture.html) — публичный отчёт об архитектуре, локальное сравнение и платный baseline `not_run`.
- [`prompts/`](prompts/) — system contract, checkpoint и compaction prompts.
- [`benchmarks/`](benchmarks/) — воспроизводимые отчёты и доказательства по запросам.

---

## Лицензия и коммерческое использование

Copyright **OLITHM**. Лицензия **GNU AGPL-3.0-only**; см. [`LICENSE`](LICENSE) и [`NOTICE`](NOTICE).

AGPL разрешает коммерческое использование. Если нужна коммерческая лицензия, поддержка или интеграция, свяжитесь с [OLITHM](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne). При распространении изменённой версии или предоставлении её как сетевого сервиса обязанности AGPL по предоставлению исходников сохраняются.

---

## Другие проекты OLITHM

<p align="center">
  <a href="https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne"><img src="https://img.shields.io/badge/OLITHM-olithm.com-C084FC?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Сайт OLITHM"></a>
  <a href="https://github.com/dirty1234dirty-dev?tab=repositories"><img src="https://img.shields.io/badge/GitHub-%D0%B4%D1%80%D1%83%D0%B3%D0%B8%D0%B5%20%D0%BF%D1%80%D0%BE%D0%B5%D0%BA%D1%82%D1%8B-0D1117?style=for-the-badge&logo=github&logoColor=white" alt="Другие проекты"></a>
</p>

Если нужен единый LLM API-шлюз, клиент Windows, автоматизация или кастомные инструменты для агентов, начните с [olithm.com](https://olithm.com/?utm_source=github&utm_medium=repo&utm_campaign=fons-mnemosyne).

---

**Платное коммерческое сравнение: `not_run`.** Все показатели выше — локальные, синтетические и воспроизводимые. Они не являются заявлением о превосходстве над платным сервисом.
