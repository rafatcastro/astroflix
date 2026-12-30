#!/usr/bin/env bash
# Depois do `vite build --mode safari`: embrulha dist-safari/ num app do macOS (o
# Safari só carrega extensão que vem dentro de um app) com o conversor da Apple e
# compila. Precisa do Xcode completo (o Command Line Tools não traz o conversor).
# Põe na pasta a chave do app desta máquina (astroflix.json, a mesma que o app grava
# na extensão do Chrome), para o popup conectar sozinho; o --copy-resources a leva
# para dentro do app gerado, que fica só nesta máquina (safari/ é ignorado pelo git).
set -euo pipefail
cd "$(dirname "$0")"

APP_NAME="Astroflix para Safari"
# O conversor deriva o id do app do nome; o passado tem de coincidir, senão o id da
# extensão (<app>.Extension) não fica prefixado pelo do app e o xcodebuild falha. Não é
# "Astroflix" puro para não se confundir com o app desktop (io.github.rafatcastro.astroflix).
BUNDLE_ID="io.github.rafatcastro.Astroflix-para-Safari"

DADOS="${DATA_DIR:-$HOME/.astroflix}"
if [ -f "$DADOS/extensao/astroflix.json" ]; then
  cp "$DADOS/extensao/astroflix.json" dist-safari/astroflix.json
else
  echo "Sem a chave do app (abra o Astroflix uma vez): a extensão do Safari não vai conectar sozinha." >&2
fi

if ! xcrun --find safari-web-extension-converter >/dev/null 2>&1; then
  cat >&2 <<'MSG'
A extensão do Safari foi gerada em extension/dist-safari/, mas falta o Xcode completo
para embrulhá-la num app:
  1. Instale o Xcode pela App Store (gratuito).
  2. sudo xcode-select -s /Applications/Xcode.app
  3. Abra o Xcode uma vez para aceitar a licença e rode de novo: pnpm --filter extension build:safari
MSG
  exit 1
fi

xcrun safari-web-extension-converter dist-safari \
  --project-location safari \
  --app-name "$APP_NAME" \
  --bundle-identifier "$BUNDLE_ID" \
  --swift --macos-only --copy-resources --no-open --force

xcodebuild \
  -project "safari/$APP_NAME/$APP_NAME.xcodeproj" \
  -scheme "$APP_NAME" \
  -configuration Debug \
  -derivedDataPath safari/build \
  build

APP="safari/build/Build/Products/Debug/$APP_NAME.app"
echo
echo "Safari: extension/$APP"
echo "  Abra o app uma vez; no Safari: Ajustes → Avançado → Mostrar recursos para desenvolvedores,"
echo "  Desenvolvedor → Permitir extensões não assinadas, e Ajustes → Extensões → ative o Astroflix."
