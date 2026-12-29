# <img src="public/mark.svg" width="32" alt=""> Gifomania

Личная библиотека GIF на своём сервере. Один контейнер с веб-интерфейсом и REST API, один том для данных.

[На телефоне](docs/mobile.png) · [Руководство](docs/guide.md) · [API](docs/api.md) · [OpenAPI](public/openapi.json) · [Подключение источников](docs/providers.md)

![Галерея Gifomania с фильтрами по тегам и вайбу](docs/gallery.png)

- Перетаскивайте GIF и MP4 пачкой. Сервис показывает прогресс, превращает видео в зацикленные гифки и предупреждает о дублях.
- Нажмите `/` для поиска по названию, описанию, тегам, вайбу и эмодзи. Перетащите оригинал в приложение, которое принимает GIF.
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
