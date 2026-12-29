# Сборки и релизы

[CI](https://github.com/abesmon/gifomania/actions/workflows/ci.yml) · [Security](https://github.com/abesmon/gifomania/actions/workflows/security.yml) · [Release](https://github.com/abesmon/gifomania/actions/workflows/release.yml)

## Где взять сборку

В **Actions → CI** выберите успешный запуск для ветки `main` и откройте **Artifacts**. В течение семи дней доступны веб-клиент `web-dist`, тестовый APK `gifomania-android-debug` и отчёты Android. Для скачивания войдите в GitHub. APK для разработки устанавливается отдельно. Подпись debug может меняться между сборками.

Подписанные обновления Android выходят в [GitHub Releases](https://github.com/abesmon/gifomania/releases) только после публикации тега. Docker-образ для amd64 и arm64 получает теги `ghcr.io/abesmon/gifomania:vX.Y.Z` и `latest`. Сборка не подключается к вашему серверу, не обновляет Coolify и не затрагивает данные.

## Что проверяет pull request

| Проверка | Что выполняется |
| --- | --- |
| Web and API | Установка по lockfile, npm audit, TypeScript, Vite и тесты сервера с FFmpeg |
| Browser | Пользовательские сценарии в Chromium на Linux и WebKit на macOS на собранном сайте |
| Docker | Сборка и запуск Compose на amd64 и arm64 с отдельным томом, проверка SQLite, закрытой регистрации, FFmpeg и статики |
| Android and keyboard | Проверка Gradle Wrapper, lint, unit-тесты, сборка debug и release, вход и поиск на эмуляторе Android 14 с временным сервером |
| Workflow lint | actionlint и ShellCheck |
| Security | CodeQL для TypeScript, Kotlin и Actions. Для PR дополнительно проверяются изменённые зависимости |

`Required checks` собирает результаты всех задач CI. Внешним PR не выдаются ключи релиза. Ветки и PR не публикуют образы и не создают релизы. Dependabot раз в неделю предлагает обновления npm, Gradle, Docker и Actions. Слияние остаётся за сопровождающим.

## Выпуск версии

1. В корне проекта обновите версию командой `npm version patch --no-git-tag-version` или выберите `minor` либо `major`. Закоммитьте оба файла `package*.json`. Для первой версии `1.0.0` этот шаг можно пропустить.
2. Дождитесь успешных проверок в `main`. Используйте стабильную версию `MAJOR.MINOR.PATCH`. Android вычисляет `versionCode` как `major × 1 000 000 + minor × 1 000 + patch`. Допустимы major до 2099, minor и patch до 999.
3. Из чистой локальной ветки `main` отправьте тег только когда готовы опубликовать версию.

```sh
git pull --ff-only
tag="v$(node -p "require('./package.json').version")"
git tag -a "$tag" -m "Gifomania $tag"
git push origin "refs/tags/$tag"
```

[Release](../.github/workflows/release.yml) сверяет тег с версией и историей `main`, повторяет CI, подписывает проверенный APK и сверяет сертификат. Затем публикует образ с перечнем компонентов (SBOM) и сведениями о сборке, создаёт релиз с APK, `SHA256SUMS`, дайджестом образа и списком изменений. Теги старых версий не должны сдвигать `latest` назад.

При первой публикации [GHCR по умолчанию делает пакет приватным](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry). Для анонимного скачивания образа владелец пакета может открыть **Package settings → Change visibility → Public**.

## Проверка скачанных файлов

Положите APK и `SHA256SUMS` в одну папку. Замените номер на фактическую версию релиза. Для [проверки происхождения](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations) нужен GitHub CLI.

```sh
shasum -a 256 -c SHA256SUMS
gh attestation verify Gifomania-1.0.0.apk --repo abesmon/gifomania
gh attestation verify oci://ghcr.io/abesmon/gifomania:v1.0.0 --repo abesmon/gifomania
```

## Подпись в своём форке

Создайте в **Settings → Environments** окружение `android-release`. В **Deployment branches and tags** разрешите только теги `v*.*.*`. Для первой сборки подготовьте [ключ](../android/README.md#сборка) и сделайте его закрытую резервную копию. Для обновления используйте существующий ключ. Никогда не добавляйте `android/signing/` в Git.

Из корня своего форка через [GitHub CLI](https://cli.github.com/manual/gh_secret_set) сохраните два секрета и публичный отпечаток. Проверьте целевой репозиторий командой `gh repo view` до записи.

```sh
base64 < android/signing/gifomania.p12 | tr -d '\n' | gh secret set ANDROID_KEYSTORE_BASE64 --env android-release
sed -n 's/^password=//p' android/signing/local.properties | gh secret set ANDROID_KEYSTORE_PASSWORD --env android-release
keytool -exportcert -keystore android/signing/gifomania.p12 -alias gifomania \
  | shasum -a 256 | cut -d' ' -f1 | gh variable set ANDROID_CERT_SHA256 --env android-release
```

Укажите пароль хранилища в запросе `keytool`. Gradle в CI собирает неподписанный файл. Ключ доступен только шагу подписи в отдельной задаче с ограничением по тегам.
