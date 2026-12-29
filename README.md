# <img src="public/mark.svg" width="32" alt=""> Gifomania

[![CI](https://github.com/abesmon/gifomania/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/abesmon/gifomania/actions/workflows/ci.yml)
[![Security](https://github.com/abesmon/gifomania/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/abesmon/gifomania/actions/workflows/security.yml)
[![MIT](https://img.shields.io/badge/license-MIT-2f7136)](LICENSE)

Личная коллекция гифок, мемов, картинок и стикеров на своём сервере. Один контейнер с веб-интерфейсом и REST API, один том для данных.

[Android и клавиатура](android/README.md) · [Мобильный сайт](docs/mobile.png) · [Руководство](docs/guide.md) · [API](docs/api.md) · [OpenAPI](public/openapi.json) · [Подключение источников](docs/providers.md) · [Сборки и релизы](docs/ci.md)

![Gifomania с личными подборками и поиском по коллекции](docs/gallery.png)

- Бросьте файлы в окно или вставьте из буфера. Чтобы сохранить картинку как мем, перетащите её в раздел **Мемы**. Есть прогресс загрузки и проверка дублей.
- Собирайте [подборки](docs/guide.md#подборки) для разных чатов. Перетащите карточку на папку или выберите сразу несколько файлов. Один файл может входить в разные подборки без копирования.
- GIF, JPEG, PNG, WebP и AVIF хранятся в оригинале. MP4 превращается в GIF, а для стикеров TGS и WebM создаётся копия в WebP.
- Нажмите `/` для поиска по названию, описанию, тегам, вайбу и эмодзи. Перетащите находку в чат или воспользуйтесь кнопкой **Поделиться**.
- На [Android](android/README.md) сохраняйте картинки и ссылки из других приложений через **Поделиться → Gifomania**. Отправляйте реакции из клавиатуры или перетаскивайте их в соседнее окно чата.
- Ищите в Wikimedia Commons или подключите свой источник. Запросы по личной коллекции остаются на вашем сервере.

## Быстрый запуск

```sh
git clone https://github.com/abesmon/gifomania.git
cd gifomania
docker compose up -d --build --wait
docker compose exec gifomania cat /data/setup-code
```

Откройте [127.0.0.1:3000](http://127.0.0.1:3000), нажмите **Войти** и создайте аккаунт с кодом из последней команды. Регистрация для остальных закрыта, пока вы не включите `REGISTRATION_OPEN=true` в [настройках](docs/guide.md#настройки).

## Coolify

Выберите [docker-compose.yml](docker-compose.yml), укажите для сервиса `gifomania` внутренний порт `3000` и задайте `PUBLIC_URL=https://gif.example.org` со своим доменом. Код первого входа доступен в терминале контейнера по команде `cat /data/setup-code`.

SQLite, оригиналы и превью хранятся в томе `/data`. Сохраняйте его при обновлении. [Резервное копирование и восстановление →](docs/guide.md#данные-и-восстановление)
