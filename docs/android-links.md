# Обработчики ссылок в Android

Входящие ссылки и ручная вставка используют один [LinkResolver](../android/app/src/main/java/io/github/abesmon/gifomania/links/LinkResolver.kt). Обработчики лежат в [пакете links](../android/app/src/main/java/io/github/abesmon/gifomania/links). Для прямых картинок и страниц с `og:image` или `twitter:image` уже есть [WebLink](../android/app/src/main/java/io/github/abesmon/gifomania/links/WebLink.kt).

## Добавить сайт

Создайте файл `AlbumLink.kt` рядом с [RedditLink.kt](../android/app/src/main/java/io/github/abesmon/gifomania/links/RedditLink.kt). Например, у вымышленного сайта оригинал указан в атрибуте `data-full` главной фотографии.

```kotlin
package io.github.abesmon.gifomania.links

import okhttp3.HttpUrl
import org.jsoup.nodes.Document

internal object AlbumLink : LinkHandler {
    override fun accepts(url: HttpUrl) = url.host == "album.example"

    override fun image(url: HttpUrl, page: Document): HttpUrl? {
        val photo = page.selectFirst("figure[data-full]") ?: return null
        return url.resolve(photo.attr("data-full"))
    }
}
```

Добавьте `AlbumLink` в список `handlers` конструктора `LinkResolver` рядом с `RedditLink`. При каждом переходе выбирается первый подходящий обработчик. Если ни один не подошёл, используется `WebLink`. Возврат `null` из обработчика означает, что нужного изображения на этой странице нет. Это важно для комментариев, рядом с которыми могут быть чужие картинки.

При необходимости переопределите дополнительные методы.

| Метод | Назначение |
| --- | --- |
| `candidates` | Задать адреса в порядке предпочтения, например оригинал и подписанное превью. |
| `followRedirect` | Остановить переход, при котором потеряется выбранный комментарий или объект. |
| `label` | Подписать источник файла на экране подтверждения. |
| `unavailable` | Подсказать пользователю, как получить картинку, если страница недоступна. |

## Проверить

Добавьте примеры разметки и переходов в [LinkResolverTest.kt](../android/app/src/test/java/io/github/abesmon/gifomania/links/LinkResolverTest.kt). В тесте `registryCanHandleANewSourceAfterARedirect` подменён только `LinkReader`. Он возвращает перенаправление, HTML и картинку. Проверьте также пустую страницу и неподходящий домен.

```sh
cd android
./gradlew :app:testDebugUnitTest --tests '*LinkResolverTest'
```

[PublicWeb](../android/app/src/main/java/io/github/abesmon/gifomania/links/PublicWeb.kt) выполняет сетевые запросы без ключей и cookies. Для импорта используются публичные HTTPS-адреса на порту 443. У одной ссылки общий предел в 9 запросов и 2 разобранные страницы. Размер страницы ограничен 1,5 МБ, файла — 100 МБ. Ваш сервер может установить меньший лимит.

[PublicDns](../android/app/src/main/java/io/github/abesmon/gifomania/links/PublicDns.kt) использует только системную сеть Android. Если адрес не найден, на Android 10+ приложение один раз повторяет запрос через системный DNS без кеша, с ожиданием до 2 секунд. Оно не переключает сеть и не передаёт ссылки другому DNS-сервису или серверу Gifomania для разбора.

Предпросмотр и отправка используют одну временную копию в закрытом кеше приложения. Для нового сайта менять экран, схему БД или серверный API не требуется. [Серверные источники поиска](providers.md) настраиваются отдельно.
