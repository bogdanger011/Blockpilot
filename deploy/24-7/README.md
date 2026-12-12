# BlockPilot 24/7 — серверы без включённого компьютера

Это тот же BlockPilot, только без окна. Он работает на VPS или старом ноутбуке, а управляешь им из браузера. Внутри всё то же самое: серверы, моды, игроки, бэкапы, сон, Bedrock, туннель, Telegram-бот.

| Что нужно | |
|---|---|
| Компьютер | Linux (Ubuntu/Debian) или Windows. Память: минимум 4 ГБ на ванильный сервер или Paper, 8 ГБ на сборку модов |
| Программы | Node.js 20+. Java ставить не нужно: BlockPilot скачает нужную сам |
| Порты | Наружу только игровые: 25565 для Java (TCP), 19132 для Bedrock (TCP и UDP). Порт панели (8080) в интернет не открывается |

## Проще всего: из программы

В BlockPilot на компьютере есть кнопка **«Сервер 24/7 бесплатно»** внизу слева. Там пошаговая инструкция: регистрация в Oracle Cloud, создание бесплатного сервера и открытие портов. На последнем шаге вводишь IP и выбираешь файл ключа, а BlockPilot сам подключается к серверу, всё ставит и показывает пароль. Кнопка **«Открыть панель»** открывает её через SSH-туннель: в интернет панель не выставляется. Ниже то же самое вручную.

## VPS (Ubuntu/Debian) вручную, 5 минут

1. Загрузи архив на сервер и распакуй:
   ```bash
   scp BlockPilot-Server-*.zip root@IP_СЕРВЕРА:
   ssh root@IP_СЕРВЕРА
   apt install -y unzip && unzip BlockPilot-Server-*.zip && cd BlockPilot-Server
   ```
2. Установи:
   ```bash
   sudo bash install-linux.sh
   ```
   Скрипт ставит BlockPilot службой: она запускается вместе с системой и перезапускается при сбое. Если Node.js в системе старый, он сам скачивает официальный Node.js 22 и сверяет его контрольную сумму. Ещё он открывает игровые порты в `ufw` или `iptables` (на Oracle) и **показывает пароль**. Панель слушает только `127.0.0.1:8080`. Если прошлая версия открывала порт панели в файрволе, скрипт его закрывает.
3. На своём компьютере открой SSH-туннель:
   ```bash
   ssh -L 8080:127.0.0.1:8080 root@IP_СЕРВЕРА
   ```
   Пока это окно открыто, панель доступна по адресу `http://localhost:8080`. Трафик шифрует SSH, наружу ничего не открыто.

Если в панели был запущен сервер, после перезагрузки VPS он поднимется сам. При остановке службы (`systemctl stop blockpilot`) и при выключении машины BlockPilot сначала сохраняет миры, потом выключается.

## Старый ноутбук дома

**Linux:** установка такая же, как на VPS. Чтобы ноутбук не засыпал при закрытой крышке, в `/etc/systemd/logind.conf` поставь `HandleLidSwitch=ignore` и перезагрузи.

**Windows:**
1. Поставь Node.js с [nodejs.org](https://nodejs.org) (вариант LTS).
2. Распакуй архив, например, в `C:\BlockPilot-Server`, и запусти `start-windows.cmd`. В окне появятся адрес панели и пароль.
3. Чтобы BlockPilot запускался сам: «Планировщик заданий» → «Создать простую задачу» → «При входе в Windows» → программа `C:\BlockPilot-Server\start-windows.cmd`.
4. В «Электропитании» выключи сон и действие при закрытии крышки.

По умолчанию панель открывается только на самом ноутбуке. Чтобы зайти с телефона или другого компьютера в той же Wi-Fi, разреши это явно:
- Windows: `start-windows.cmd --host 0.0.0.0 --allow-http`
- Linux: `sudo BLOCKPILOT_HOST=0.0.0.0 BLOCKPILOT_ALLOW_HTTP=1 bash install-linux.sh`

Тогда панель откроется по адресу `http://192.168.x.x:8080`. На VPS так не делай: пароль пойдёт по сети открытым текстом. Друзья из интернета подключаются к игре, как обычно: через открытый порт или туннель в окне «Друзьям».

## Безопасность

- Пароль случайный, длиной ~100 бит. После 5 неверных попыток с одного адреса вход блокируется на 5 минут.
- Новый случайный пароль: `--reset-password`. Свой пароль: `--set-password`. Смена пароля разлогинивает все браузеры. Перезапускать службу не нужно.
  ```bash
  sudo blockpilot-server --reset-password
  ```
- **Панель по умолчанию слушает только `127.0.0.1`.** На сетевом адресе без HTTPS она не запустится, пока ты явно не добавишь `--allow-http`. Способы зайти:
  - **SSH-туннель** (основной способ, домен не нужен): `ssh -L 8080:127.0.0.1:8080 user@IP_СЕРВЕРА`, затем `http://localhost:8080`. Программа на компьютере делает это сама кнопкой «Открыть панель».
  - **HTTPS через Caddy** (нужен домен, направленный на VPS). Поставь Caddy (`apt install caddy`) и запиши в `/etc/caddy/Caddyfile`:
    ```
    panel.example.com {
        reverse_proxy 127.0.0.1:8080
    }
    ```
    Затем в `/etc/systemd/system/blockpilot.service` замени строку `ExecStart` на `ExecStart=/usr/bin/env node /opt/blockpilot/blockpilot-server.cjs --trust-proxy` (панель остаётся на `127.0.0.1`), выполни `systemctl daemon-reload && systemctl restart blockpilot && systemctl reload caddy` и открой в файрволе порты 80 и 443. Сертификат Caddy получит сам. Заголовкам `X-Forwarded-*` панель верит только от прокси на этой же машине, а cookie сессии получает флаг `Secure`.
  - **Свой сертификат:** `--host 0.0.0.0 --tls-cert cert.pem --tls-key key.pem`. При запуске панель проверяет, что файлы читаются, ключ подходит к сертификату и срок действия не истёк.

## Чем веб-режим отличается от программы

- Файлы с твоего компьютера (моды `.jar`, сборки `.mrpack`, миры `.zip`) загружаются через браузер. Перетаскивание в окно тоже работает.
- Готовые файлы (мир в `.zip`, бэкап, сборка для друга) скачиваются браузером.
- Проводника нет. Если нужно указать папку на сервере, панель просит ввести путь, а файлы сервера доступны во вкладке «Файлы».
- Обновляется вручную: скачай новый архив и снова запусти `install-linux.sh`. Данные и серверы останутся.

## Параметры запуска

```
node blockpilot-server.cjs [--port 8080] [--host 127.0.0.1] [--data ~/.blockpilot] [--servers ~/BlockPilot\ Servers]
                           [--tls-cert f --tls-key f] [--trust-proxy] [--allow-http] [--reset-password] [--set-password]
```
То же можно задать переменными окружения: `BLOCKPILOT_PORT`, `BLOCKPILOT_HOST`, `BLOCKPILOT_DATA`, `BLOCKPILOT_SERVERS`, `BLOCKPILOT_ALLOW_HTTP=1`.

---

**English, in short:** BlockPilot without a window, controlled from a browser. Requires Node.js 20+; Java is downloaded automatically. On Ubuntu/Debian, run `sudo bash install-linux.sh`: it installs a systemd service, prints the password and opens only the game ports. On Windows, run `start-windows.cmd`. The panel listens on 127.0.0.1 only: open it through an SSH tunnel (`ssh -L 8080:127.0.0.1:8080 user@IP`, then `http://localhost:8080`; the desktop app does this itself) or put HTTPS in front (Caddy with `--trust-proxy`, or `--tls-cert`/`--tls-key`). Plain HTTP on a network address needs an explicit `--allow-http` (home LAN only). Servers that were running start again after a reboot. Reset the password with `--reset-password`.
