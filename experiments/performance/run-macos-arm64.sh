#!/usr/bin/env bash
# Замер на Mac с Apple Silicon. Все параметры уходят в run.mjs и перекрывают значения ниже:
#   bash experiments/performance/run-macos-arm64.sh                       — этот checkout, профиль full
#   bash experiments/performance/run-macos-arm64.sh --profile 4k
#   bash experiments/performance/run-macos-arm64.sh --exe /Applications/InnerLight.app/Contents/MacOS/InnerLight --label mac-release
set -euo pipefail
cd "$(dirname "$0")/../.."

die() { echo "ОСТАНОВКА: $*" >&2; exit 2; }
[ "$(uname -s)" = Darwin ] || die "это сценарий для macOS"
[ "$(sysctl -in sysctl.proc_translated 2>/dev/null || true)" != 1 ] || die "терминал запущен через Rosetta — замер был бы неверным"
[ "$(uname -m)" = arm64 ] || die "нужен Mac на arm64, а здесь $(uname -m)"
command -v node >/dev/null || die "нет Node.js (нужен 22 или новее, arm64)"
[ "$(node -p process.arch)" = arm64 ] || die "Node.js не arm64, а $(node -p process.arch)"
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || die "нужен Node.js 22 или новее, а здесь $(node -v)"
if pmset -g batt 2>/dev/null | grep -q "'Battery Power'"; then echo "ВНИМАНИЕ: Mac работает от батареи — подключите питание" >&2; fi

build=1
tag="$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"
for x in "$@"; do
  case "$x" in
    --exe|--exe=*) build=0; tag=installed ;;
    --app|--app=*) build=0; tag=other ;;
    --help) build=0 ;;
  esac
done

[ -d node_modules ] || npm ci
[ "$build" = 0 ] || npm run app:build

# caffeinate: экран и система не засыпают, пока идёт замер
exec caffeinate -dimsu node experiments/performance/run.mjs --profile full --label "mac-arm64-$tag-$(date +%m%d-%H%M)" "$@"
