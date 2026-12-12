# BlockPilot: разработка

Документ для тех, кто собирает BlockPilot из исходников или ведёт проект. Пользователям нужен [README](../README.md).

## 1. Сборка из исходников (Windows, пошагово)

1. **Установите Node.js 22 LTS** — https://nodejs.org (при установке оставьте галочку «Add to PATH»).
2. **Java ставить не нужно.** BlockPilot сам определит нужную версию по метаданным Mojang (8 / 17 / 21 / 25) и, если подходящей нет, скачает Eclipse Temurin в свою папку `%APPDATA%\BlockPilot\runtimes`.
3. **Скачайте исходники**: `git clone https://github.com/bogdanger011/Blockpilot.git` или архив «Code → Download ZIP», и распакуйте.
4. Откройте терминал в папке проекта (там, где `package.json`): в Проводнике зайдите в неё, кликните по адресной строке, введите `cmd` и нажмите Enter.
5. Установите зависимости (один раз, ~1–2 минуты):
   ```bat
   npm install
   ```
6. Запустите приложение в режиме разработки:
   ```bat
   npm run dev
   ```
7. Соберите установщик `.exe` (по желанию):
   ```bat
   npm run dist:win
   ```
   Готовый установщик появится в `release\BlockPilot Setup 1.0.0.exe`. Сборка не подписана, поэтому Windows SmartScreen может показать «Неизвестный издатель»: нажмите «Подробнее» → «Выполнить в любом случае».

> macOS / Linux: те же команды, сборка — `npm run dist:mac` / `npm run dist:linux`.
> Просмотр интерфейса в браузере без Electron (демо-данные): `npm run demo`.

## 2. Архитектура

```
blockpilot/
├── electron.vite.config.ts      сборка main / preload / renderer
├── vite.demo.config.ts          браузерная демо-сборка UI (mock backend)
├── electron-builder.yml         установщики Win / macOS / Linux
├── src/
│   ├── shared/                  общий код main ↔ renderer
│   │   ├── types.ts             доменные типы
│   │   ├── api.ts               типизированный контракт IPC (namespace.method)
│   │   ├── minecraft.ts         версии, Java, флаги Aikar, форматирование
│   │   ├── propertiesSchema.ts  схема server.properties для редактора
│   │   ├── i18n.ts              t("Русский текст") → перевод на язык интерфейса
│   │   └── i18n.en.ts           английский словарь (ключи — русские строки)
│   ├── main/                    процесс Electron (Node.js)
│   │   ├── index.ts             окно, жизненный цикл, корректная остановка при выходе
│   │   ├── ipc.ts               реализация API + диалоги и shell Electron
│   │   ├── security.ts          проверка, что IPC пришёл от своей страницы
│   │   ├── lang.ts              язык main-процесса (настройка или язык системы)
│   │   ├── CraftCore.ts         связывает модули (без зависимости от Electron, легко тестировать)
│   │   └── core/
│   │       ├── ServerProcessManager.ts  spawn java, stdin/stdout, статусы, RCON, stop / force stop
│   │       ├── RconClient.ts            Source RCON с учётом особенностей ванильной реализации
│   │       ├── LogParser.ts             разбор логов Vanilla / Paper / Forge, события
│   │       ├── PlayerTracker.ts         игроки: лог + RCON + json + stats + NBT
│   │       ├── NbtReader.ts             NBT-парсер (gzip/zlib)
│   │       ├── ModManager.ts            моды и плагины, метаданные jar, Modrinth
│   │       ├── BackupManager.ts         авто- и ручные бэкапы, ротация, восстановление
│   │       ├── ResourceMonitor.ts       CPU / RAM / TPS / MSPT / сущности / чанки
│   │       ├── ConfigParser.ts          .properties с сохранением комментариев
│   │       ├── FileManager.ts           файловый менеджер в «песочнице»
│   │       ├── ServerDetector.ts        автоопределение ядра и версии в папке
│   │       ├── ServerCatalog.ts         скачивание Vanilla / Paper / Purpur / Fabric / Forge / NeoForge
│   │       ├── JavaDetector.ts          поиск установленных Java
│   │       ├── JavaInstaller.ts         автоскачивание Java (Adoptium Temurin) под версию Minecraft
│   │       ├── NetworkHelper.ts         UPnP (SSDP+SOAP), CGNAT/двойной NAT/VPN, брандмауэр Windows, проверка из интернета
│   │       ├── NetworkService.ts        «Друзьям»: диагностика и авто-открытие порта при запуске
│   │       ├── CloudClient.ts           облако: ключ установки, подписанные запросы, проверка лимитов и банов
│   │       ├── safeZip.ts               безопасные zip (защита от zip-slip и симлинков)
│   │       ├── Logger.ts                журнал в %APPDATA%\BlockPilot\logs
│   │       ├── GeoIp.ts, http.ts, zip.ts, Store.ts, env.ts
│   ├── preload/index.ts         contextBridge: window.craft (sandbox, contextIsolation)
│   └── renderer/                React UI
│       └── src/
│           ├── App.tsx, store.ts (zustand), api.ts
│           ├── components/      ui-кит, сайдбар, шапка, консоль, sparkline, drag-and-drop
│           ├── tabs/            Обзор, Консоль, Игроки, Моды, Файлы, Свойства, Админ, Бэкапы
│           ├── players/         карточка игрока, действия, инвентарь
│           ├── dialogs/         добавление сервера, настройки, EULA, подтверждения
│           └── mock/mockApi.ts  демо-бэкенд для `npm run demo`
├── server/                      BlockPilot Cloud: API лимитов, Telegram-бот (Stars), админ-панель (см. CLOUD.md)
│   ├── src/                     protocol.ts (подписи), service.ts, bot.ts, main.ts (HTTP + админ-API), db.ts (SQLite)
│   ├── public/                  админ-панель (HTML/CSS/JS без зависимостей)
│   └── Dockerfile
└── tests/
    ├── core.test.ts             юнит-тесты ядра и защиты (пути, zip, HTTPS)
    ├── cloud.test.ts            облако: подписи, подмена токена, replay, бан, лимиты, оплата Stars, админка
    ├── i18n.test.ts             словарь: все строки переведены, плейсхолдеры совпадают
    ├── installs.test.ts         e2e: установка «в один клик» 9 комбинаций ядро/версия + автопочинка Java
    ├── network.test.ts          UPnP против поддельного роутера, NAT-классификация, живая проверка mcstatus.io
    ├── realserver.test.ts       e2e: реальный сервер 1.21.1, RCON, TPS, бэкапы, ротация, restore
    └── realplayers.test.ts      e2e: реальный сервер + бот-игрок (mineflayer)
```

**Безопасность:** `contextIsolation` + `sandbox`. Renderer обращается к системе только через типизированный `window.craft`. Ники, IP, предметы и координаты проходят валидацию перед подстановкой в команды (защита от инъекций вроде `ник; stop`). Пути файлового менеджера не выходят за папку сервера. RCON-пароль генерируется случайно. Подробности (Electron Fuses, проверка целостности ASAR, безопасная распаковка, подписи облака) и как сообщить об уязвимости — в [SECURITY.md](../SECURITY.md).

**Где хранятся данные приложения:** `%APPDATA%\BlockPilot\` — `servers.json`, `settings.json`, `players\<id>.json` (история игроков: последний IP, первый и последний вход), `backups\`.

---

## 3. Команды

| Команда | Что делает |
|---|---|
| `npm run dev` | запуск с hot-reload |
| `npm run build` | production-сборка в `out/` |
| `npm start` | запуск собранной версии |
| `npm run dist:win` / `dist:mac` / `dist:linux` | установщик в `release/` |
| `npm run demo` | UI в браузере с демо-данными |
| `npm run typecheck` | проверка TypeScript |
| `npm test` | юнит-тесты |
| `npm run i18n:check` | какие строки ещё не переведены на английский |

Интеграционные тесты на реальном сервере (нужны Java 21 и интернет):
```bash
CC_REAL_SERVER=1 CC_TEST_DIR=/tmp/cc-it npx vitest run tests/realserver.test.ts
```

## 4. Откуда берутся данные об игроках

Таблица источников — в [README, раздел 6](../README.md#6-откуда-берутся-данные-об-игроках).

## 5. Выпуск версии

1. После каждого пуша GitHub Actions (`.github/workflows/ci.yml`) проверяет проект на Windows, macOS и Linux, а на Windows дополнительно запускает настоящие серверы Minecraft (жизненный цикл, RCON, бэкапы, установка «в один клик» с автоскачиванием Java).
2. Облако встраивается в релиз через переменные репозитория (Settings → Secrets and variables → Actions → **Variables**): `BLOCKPILOT_CLOUD_URL`, `BLOCKPILOT_CLOUD_PUBLIC_KEY`, `BLOCKPILOT_TELEGRAM_BOT`. Без них релиз соберётся без облака и лимитов.
3. Чтобы выпустить версию, поднимите `version` в `package.json` и отправьте тег:
   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```
   Workflow `release.yml` соберёт установщики для всех систем в черновик релиза и опубликует его, только когда загружены файлы всех платформ (`latest*.yml` тоже). Установленные копии найдут обновление сами (`publish` в `electron-builder.yml`). Если сборка одной из систем упала, релиз остаётся черновиком — клиенты его не увидят.
4. Сайт из папки `site/` выкладывается на GitHub Pages workflow `pages.yml` при изменениях в `site/`.

Сборки не подписаны, поэтому Windows SmartScreen показывает «Неизвестный издатель». Для open-source проектов существует бесплатная подпись кода (например, SignPath Foundation, условия нужно проверить на их сайте).

## 6. Облако: лимиты серверов, баны и Telegram Stars

Официальные сборки подключаются к **BlockPilot Cloud** (папка `server/`):

- бесплатно доступно **3 сервера** (`FREE_SERVERS`);
- больше слотов пользователь покупает за **⭐ Telegram Stars** в вашем боте, и они действуют на всех его установках, привязанных к Telegram;
- в **админ-панели** (`https://ваш-домен/admin`) видны все установки (ОС, версия, язык, число серверов, лимит, Telegram, последняя активность) и платежи. Можно банить установку или Telegram-аккаунт с указанием причины, выдавать бонусные слоты, делать возврат Stars, смотреть журнал действий.

Пошаговая инструкция: VPS, Docker или systemd, HTTPS через Caddy, создание бота в @BotFather, `.env` и встраивание публичного ключа в сборку. Всё это в **[CLOUD.md](CLOUD.md)**.

Сборка **без** переменных `MAIN_VITE_CLOUD_*` (например, `npm run dev` или форк) работает без облака: лимитов нет и ничего не отправляется.

### Что отправляет приложение

При первом запуске официальной сборки показывается экран согласия, без него программа не работает.

- **Отправляется:** случайный ID установки, версия программы, ОС, язык системы, количество серверов, а также Telegram ID и @username, если пользователь сам привязал Telegram.
- **Не отправляется:** миры, файлы, логи и настройки серверов, ники и IP игроков, пароли и ключи RCON. IP компьютера облако не хранит.

## 7. Перевод интерфейса

Все строки в коде пишутся по-русски через `t("…")`, английский перевод лежит в `src/shared/i18n.en.ts`. Если одно русское слово переводится по-разному, к ключу добавляется контекст: `t("Обновить@@mod")` (в интерфейсе он не виден). Команда `npm run i18n:check` (она же запускается в CI и тестах) показывает непереведённые строки.
