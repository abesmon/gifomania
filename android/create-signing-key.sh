#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
if [ -e signing/local.properties ] || [ -e signing/gifomania.p12 ]; then
  echo 'A signing key or password already exists. Keep it for future updates.' >&2
  exit 1
fi
mkdir -p signing
GIFOMANIA_STORE_PASS=$(openssl rand -hex 32)
export GIFOMANIA_STORE_PASS
keytool -genkeypair -alias gifomania -storetype PKCS12 -keystore signing/gifomania.p12 \
  -storepass:env GIFOMANIA_STORE_PASS -keypass:env GIFOMANIA_STORE_PASS \
  -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=Gifomania Android' -noprompt
printf 'password=%s\n' "$GIFOMANIA_STORE_PASS" > signing/local.properties
unset GIFOMANIA_STORE_PASS
echo 'Back up android/signing/ privately. Gradle will use it for release builds.'
