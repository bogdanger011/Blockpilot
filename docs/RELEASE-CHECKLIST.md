# Чек-лист выпуска BlockPilot

Порядок важен: сначала облако и бот (из них берутся данные для сборки), потом GitHub и тег.

## 1. GitHub
- [ ] Аккаунт на github.com. Новый репозиторий `blockpilot`, **Public**: автообновления работают только из публичных релизов.
- [ ] Залить проект: GitHub Desktop → File → Add local repository (папка проекта) → Publish. Или в консоли:
  ```bash
  git init && git add . && git commit -m "BlockPilot 1.2.0"
  git branch -M main
  git remote add origin https://github.com/НИК/blockpilot.git
  git push -u origin main
  ```
  `.env`, `server/data`, `node_modules` в репозиторий не попадут: они в `.gitignore`.
- [x] `electron-builder.yml`: `owner` и `repo` указывают на `bogdanger011/Blockpilot`. Без этого автообновление не найдёт релизы.
- [ ] Settings → Actions → General → Workflow permissions → **Read and write** (чтобы релиз мог прикрепить файлы).
- [ ] После первого push проверить вкладку Actions: CI должен быть зелёным на Windows, macOS и Linux.

## 2. Облако и Telegram-бот (продажа слотов за Stars) — подробно в docs/CLOUD.md
- [ ] Бот: @BotFather → `/newbot` → имя и username → сохранить **токен**. `/setcommands` — список в docs/CLOUD.md.
- [ ] Свой Telegram ID (@userinfobot) → в `ADMIN_TELEGRAM_IDS`.
- [ ] VPS для облака (хватит 512 МБ; можно на том же бесплатном Oracle) + домен или поддомен с A-записью на IP (бесплатно, например, DuckDNS).
- [ ] `server/.env` из `server/.env.example`: `PUBLIC_URL`, `ADMIN_PASSWORD` (20+ случайных символов), `BOT_TOKEN`, `BOT_USERNAME`, `ADMIN_TELEGRAM_IDS`, `SUPPORT_CONTACT`, `FREE_SERVERS`, `PACKS`.
- [ ] Запуск (Docker или systemd) + HTTPS через Caddy. Проверка: `https://домен/health` → `{"ok":true}`.
- [ ] Из лога сервера взять **публичный ключ** (или `https://домен/api/v1/public-key`).
- [ ] GitHub → Settings → Secrets and variables → Actions → **Variables**: `BLOCKPILOT_CLOUD_URL`, `BLOCKPILOT_CLOUD_PUBLIC_KEY`, `BLOCKPILOT_TELEGRAM_BOT` (без @).
- [ ] ⚠ **Бэкап папки `server/data`** (база + `server-key.json`). Потеряешь ключ — все выпущенные сборки перестанут доверять облаку, придётся выпускать новую версию.
- [ ] Проверить покупку: привязать Telegram в приложении → `/buy` в боте → купить самый дешёвый пакет → лимит вырос → вернуть Stars из админки (`/admin` → Платежи → Возврат).

## 3. Выпуск
- [ ] Версия в `package.json` (сейчас 1.2.0) совпадает с тегом.
- [ ] `git tag v1.2.0 && git push origin v1.2.0` → Actions соберёт `.exe`, `.dmg`, `.AppImage` и `BlockPilot-Server-1.2.0.zip` и приложит их к Release.
- [ ] Скачать `.exe` из релиза и поставить на **настоящий Windows** — главный непроверенный риск.

## 4. Проверить руками до анонса (вживую это ещё не запускалось)
- [ ] Windows: установка, SmartScreen («Подробнее» → «Выполнить в любом случае»), создание сервера, вход с другого ПК.
- [ ] Туннель playit.gg: окно «Друзьям» → «Подключить playit.gg».
- [ ] Личный Telegram-бот уведомлений (Настройки → Telegram) со своим токеном.
- [ ] Bedrock с настоящего телефона.
- [ ] Мастер «Сервер 24/7» на настоящем Oracle Cloud.
- [ ] macOS: сборка не подписана — Gatekeeper ругается («правый клик → Открыть»). Если Mac не в приоритете, можно пока не рекламировать.

## 5. Не забыть
- [ ] Контакт поддержки: Telegram-канал или чат, указать в `SUPPORT_CONTACT` и в описании релиза.
- [ ] Условия покупки в боте (`/terms`) прочитать и поправить под себя: продавец, возвраты. Аудитория — подростки: платёж за них часто делают родители.
- [ ] Вывод Stars — через Fragment по правилам Telegram. Условия и доступность для твоей страны проверить заранее.
- [ ] User-Agent для Modrinth: после создания репозитория дописать ссылку на него в `userAgent` (`src/main/index.ts` и `src/headless/main.ts`). Modrinth просит указывать контакт.
- [ ] Подпись кода (убирает «Неизвестный издатель»): бесплатно для open-source — SignPath Foundation, условия на их сайте.
- [ ] Название BlockPilot: проверить, что не занято (магазины, GitHub, домен).
