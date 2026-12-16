#!/usr/bin/env bash
# Проверка готового macOS-установщика: ровно то, что получит пользователь, а не папка сборки.
#   scripts/verify-mac-package.sh release/InnerLight-0.7.1-arm64.dmg
# Монтирует DMG, копирует приложение как при перетаскивании в «Программы», проверяет подпись Apple
# (codesign --verify --deep --strict), содержимое (scripts/verify-mac-app.mjs) и — если архитектура
# DMG совпадает с машиной — запускает это приложение и ждёт главное окно (tests/e2e/packaged.e2e.ts).
# Только macOS (hdiutil, codesign).
set -euo pipefail

dmg="${1:?Использование: $0 <InnerLight-версия-arm64|x64.dmg>}"
case "$dmg" in
  *-arm64.dmg) arch=arm64 ;;
  *-x64.dmg) arch=x64 ;;
  *) echo "Не вижу архитектуру в имени файла: $dmg" >&2; exit 2 ;;
esac
here="$(cd "$(dirname "$0")/.." && pwd)"
mnt="$(mktemp -d)"
dest="$(mktemp -d)"
cleanup() { hdiutil detach "$mnt" -force >/dev/null 2>&1 || true; rm -rf "$dest"; }
trap cleanup EXIT

echo "== $dmg ($arch)"
hdiutil attach -nobrowse -readonly -noverify -mountpoint "$mnt" "$dmg" >/dev/null
[ -d "$mnt/InnerLight.app" ] || { echo "В DMG нет InnerLight.app" >&2; ls -la "$mnt" >&2; exit 1; }
ditto "$mnt/InnerLight.app" "$dest/InnerLight.app"
app="$dest/InnerLight.app"

echo "-- состав приложения"
node "$here/scripts/verify-mac-app.mjs" "$app" "$arch"

echo "-- подпись Apple"
codesign --verify --deep --strict --verbose=2 "$app"
info="$(codesign -dvv "$app" 2>&1)"
echo "$info" | grep -E 'Identifier=|Signature=|Sealed Resources|Info.plist' || true
echo "$info" | grep -q 'Sealed Resources' || { echo "У приложения нет запечатанных ресурсов" >&2; exit 1; }

machine="$(uname -m)"; [ "$machine" = "x86_64" ] && machine=x64
if [ "$arch" = "$machine" ]; then
  echo "-- запуск на этой машине ($machine)"
  INNERLIGHT_EXPECT_ARCH="$arch" INNERLIGHT_EXE="$app/Contents/MacOS/InnerLight" npx vitest run --config "$here/vitest.e2e.config.ts" tests/e2e/packaged.e2e.ts tests/e2e/preview-frames.e2e.ts
else
  echo "-- запуск пропущен: DMG для $arch, машина — $machine"
fi
echo "OK: $dmg"
