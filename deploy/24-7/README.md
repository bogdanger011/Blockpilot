# BlockPilot 24/7 — серверы без включённого компьютера

Это тот же BlockPilot, только без окна. Он работает на VPS или старом ноутбуке, а управляешь им из браузера с любого устройства, хоть с телефона. Внутри всё то же самое: серверы, моды, игроки, бэкапы, сон, Bedrock, туннель, Telegram-бот.

| Что нужно | |
|---|---|
| Компьютер | Linux (Ubuntu/Debian) или Windows. Память: минимум 4 ГБ на ванильный сервер или Paper, 8 ГБ на сборку модов |
| Программы | Node.js 20+. Java ставить не нужно: BlockPilot скачает нужную сам |
| Порты | 8080 для панели (TCP), 25565 для Java (TCP), 19132 для Bedrock (TCP и UDP) |

## Проще всего: из программы

В BlockPilot на компьютере есть кнопка **«Сервер 24/7 бесплатно»** внизу слева. Там пошаговая инструкция: регистрация в Oracle Cloud, создание бесплатного сервера и открытие портов. На последнем шаге вводишь IP и выбираешь файл ключа, а BlockPilot сам подключается к серверу, всё ставит и показывает ссылку на панель и пароль. Ниже то же самое вручную.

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
   Скрипт ставит BlockPilot службой: она запускается вместе с системой и перезапускается при сбое. Если Node.js в системе старый, он сам скачивает официальный Node.js 22 и сверяет его контрольную сумму. Ещё он открывает порты в `ufw` или `iptables` (на Oracle) и **показывает пароль**.
3. Открой `http://IP_СЕРВЕРА:8080` и введи пароль.

Если в панели был запущен сервер, после перезагрузки VPS он поднимется сам. При остановке службы (`systemctl stop blockpilot`) и при выключении машины BlockPilot сначала сохраняет миры, потом выключается.

## Старый ноутбук дома

**Linux:** установка такая же, как на VPS. Чтобы ноутбук не засыпал при закрытой крышке, в `/etc/systemd/logind.conf` поставь `HandleLidSwitch=ignore` и перезагрузи.

**Windows:**
1. Поставь Node.js с [nodejs.org](https://nodejs.org) (вариант LTS).
2. Распакуй архив, например, в `C:\BlockPilot-Server`, и запусти `start-windows.cmd`. В окне появятся адрес панели и пароль.
3. Чтобы BlockPilot запускался сам: «Планировщик заданий» → «Создать простую задачу» → «При входе в Windows» → программа `C:\BlockPilot-Server\start-windows.cmd`.
4. В «Электропитании» выключи сон и действие при закрытии крышки.

Панель открывается с любого устройства в той же Wi-Fi: `http://192.168.x.x:8080`. Друзья из интернета подключаются, как обычно: через открытый порт или туннель в окне «Друзьям».

## Безопасность

- Пароль случайный, длиной ~100 бит. После 5 неверных попыток с одного адреса вход блокируется на 5 минут.
- Новый случайный пароль: `--reset-password`. Свой пароль: `--set-password`. Смена пароля разлогинивает все браузеры. Перезапускать службу не нужно.
  ```bash
  sudo blockpilot-server --reset-password
  ```
- **Панель работает по обычному HTTP.** Дома или через VPN это нормально. На открытом VPS лучше одно из трёх:
  - **HTTPS через Caddy** (нужен домен, направленный на VPS). Поставь Caddy (`apt install caddy`) и запиши в `/etc/caddy/Caddyfile`:
    ```
    panel.example.com {
        reverse_proxy 127.0.0.1:8080
    }
    ```
    Затем в `/etc/systemd/system/blockpilot.service` замени строку `ExecStart` на `ExecStart=/usr/bin/env node /opt/blockpilot/blockpilot-server.cjs --host 127.0.0.1 --trust-proxy` и выполни `systemctl daemon-reload && systemctl restart blockpilot && systemctl reload caddy`. Сертификат Caddy получит сам. Порт 8080 после этого в `ufw` можно закрыть.
  - **SSH-туннель без домена:** запусти с `--host 127.0.0.1`, а на своём компьютере выполни `ssh -L 8080:127.0.0.1:8080 root@IP_СЕРВЕРА` и открой `http://localhost:8080`.
  - **Свой сертификат:** `--tls-cert cert.pem --tls-key key.pem`.

## Чем веб-режим отличается от программы

- Файлы с твоего компьютера (моды `.jar`, сборки `.mrpack`, миры `.zip`) загружаются через браузер. Перетаскивание в окно тоже работает.
- Готовые файлы (мир в `.zip`, бэкап, сборка для друга) скачиваются браузером.
- Проводника нет. Если нужно указать папку на сервере, панель просит ввести путь, а файлы сервера доступны во вкладке «Файлы».
- Обновляется вручную: скачай новый архив и снова запусти `install-linux.sh`. Данные и серверы останутся.

## Параметры запуска

```
node blockpilot-server.cjs [--port 8080] [--host 0.0.0.0] [--data ~/.blockpilot] [--servers ~/BlockPilot\ Servers]
                           [--tls-cert f --tls-key f] [--trust-proxy] [--reset-password] [--set-password]
```
То же можно задать переменными окружения: `BLOCKPILOT_PORT`, `BLOCKPILOT_HOST`, `BLOCKPILOT_DATA`, `BLOCKPILOT_SERVERS`.

---

**English, in short:** BlockPilot without a window, controlled from a browser. Requires Node.js 20+; Java is downloaded automatically. On Ubuntu/Debian, run `sudo bash install-linux.sh`: it installs a systemd service, prints the password and opens ports in ufw. On Windows, run `start-windows.cmd`. Panel: `http://IP:8080`. Servers that were running start again after a reboot. On a public VPS, put HTTPS in front (Caddy example above) or use an SSH tunnel. Reset the password with `--reset-password`.
