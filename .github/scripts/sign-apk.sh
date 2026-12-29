#!/usr/bin/env bash
# Sign only the APK built by the read-only CI job. Gradle never sees these secrets.
set -euo pipefail
umask 077

: "${ANDROID_KEYSTORE_BASE64:?Missing Android keystore}"
: "${ANDROID_KEYSTORE_PASSWORD:?Missing keystore password}"
: "${ANDROID_CERT_SHA256:?Missing expected certificate fingerprint}"
input=${1:?Expected path to unsigned APK}
output=${2:?Expected output path}
version=${3:?Expected Android version}
sdk="${ANDROID_HOME:?}/build-tools/36.0.0"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 -d > "$temp/key.p12"
unset ANDROID_KEYSTORE_BASE64

"$sdk/apksigner" sign --ks "$temp/key.p12" --ks-type PKCS12 --ks-key-alias gifomania \
  --ks-pass env:ANDROID_KEYSTORE_PASSWORD --key-pass env:ANDROID_KEYSTORE_PASSWORD \
  --out "$temp/signed.apk" "$input"
unset ANDROID_KEYSTORE_PASSWORD
"$sdk/apksigner" verify --verbose --print-certs "$temp/signed.apk" > "$temp/cert.txt"
grep -Fxq "Signer #1 certificate SHA-256 digest: $ANDROID_CERT_SHA256" "$temp/cert.txt"
grep -Fxq 'Number of signers: 1' "$temp/cert.txt"
"$sdk/aapt" dump badging "$temp/signed.apk" > "$temp/info.txt"
grep -Fq "package: name='io.github.abesmon.gifomania' " "$temp/info.txt"
grep -Fq "versionName='$version'" "$temp/info.txt"
if grep -q '^application-debuggable' "$temp/info.txt"; then
  echo 'Refusing to release a debuggable APK' >&2
  exit 1
fi
mv "$temp/signed.apk" "$output"
echo "Verified Gifomania $version ($ANDROID_CERT_SHA256)"
