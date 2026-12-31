#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

export PATH="/opt/homebrew/opt/node@24/bin:$HOME/.bun/bin:$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"
if [ -d "/Applications/Xcode.app/Contents/Developer" ]; then
  export DEVELOPER_DIR="/Applications/Xcode.app/Contents/Developer"
fi

# Auto-use local ClashX proxy (127.0.0.1:7890) when available for fast Electron/GitHub downloads
if [ -z "${HTTPS_PROXY:-}" ] && nc -z 127.0.0.1 7890 >/dev/null 2>&1; then
  export HTTP_PROXY="http://127.0.0.1:7890"
  export HTTPS_PROXY="http://127.0.0.1:7890"
  export NO_PROXY="127.0.0.1,localhost,::1"
fi
export ELECTRON_MIRROR="${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}"
export ELECTRON_CUSTOM_DIR="${ELECTRON_CUSTOM_DIR:-v{{ version }}}"

echo "[local-install-mac] Toolchain:"
echo "  node  : $(node -v)"
echo "  pnpm  : $(pnpm -v)"
echo "  bun   : $(bun -v)"
echo "  cargo : $(cargo -V)"

if [ ! -d "$REPO_ROOT/node_modules" ]; then
  echo "[local-install-mac] Installing root dependencies..."
  pnpm install:release
fi

if [ ! -d "$REPO_ROOT/mobile/node_modules" ]; then
  echo "[local-install-mac] Installing mobile-web dependencies..."
  pnpm -C mobile install --frozen-lockfile
fi

if [[ "${1:-}" == "--from-release" ]]; then
  DMG_URL="${ORCA_FORK_DMG_URL:-https://github.com/MaskVulcan/orca/releases/latest/download/orca-macos-arm64.dmg}"
  TMP_DMG="$(mktemp /tmp/orca-macos-arm64.XXXXXX.dmg)"
  MOUNT_DIR="$(mktemp -d /tmp/orca-dmg-mount.XXXXXX)"
  trap 'hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1 || true; rm -rf "$TMP_DMG" "$MOUNT_DIR"' EXIT
  echo "[local-install-mac] Downloading latest fork release DMG from $DMG_URL ..."
  curl -fL -o "$TMP_DMG" "$DMG_URL"
  hdiutil attach "$TMP_DMG" -nobrowse -readonly -mountpoint "$MOUNT_DIR" -quiet
  if pgrep -x "Orca" >/dev/null 2>&1; then
    osascript -e 'tell application "Orca" to quit' >/dev/null 2>&1 || true
    sleep 2
  fi
  rm -rf /Applications/Orca.app
  ditto "$MOUNT_DIR/Orca.app" /Applications/Orca.app
  xattr -dr com.apple.quarantine /Applications/Orca.app >/dev/null 2>&1 || true
  ln -sf "/Applications/Orca.app/Contents/Resources/bin/orca" /opt/homebrew/bin/orca
  echo "[local-install-mac] Installed from fork GitHub Release! Version: $(/opt/homebrew/bin/orca --version)"
  exit 0
fi

# Pull prebuilt cross-platform SSH orcad-template from MaskVulcan/orca releases when missing locally
if [ ! -f "$REPO_ROOT/out/orcad-template/orcad-template.json" ]; then
  TEMPLATE_URL="https://github.com/MaskVulcan/orca/releases/latest/download/orcad-template.tar.gz"
  TMP_TPL="$(mktemp /tmp/orcad-template.XXXXXX.tar.gz)"
  if curl -fsSL -o "$TMP_TPL" "$TEMPLATE_URL" 2>/dev/null; then
    echo "[local-install-mac] Extracted cross-platform SSH orcad-template from MaskVulcan/orca release."
    mkdir -p "$REPO_ROOT/out/orcad-template"
    tar -xzf "$TMP_TPL" -C "$REPO_ROOT/out/orcad-template"
  fi
  rm -f "$TMP_TPL"
fi

TARGET_ARGS=(--arm64 --dir)
if [[ "${1:-}" == "--dmg" ]]; then
  TARGET_ARGS=(dmg --arm64)
fi

export ORCA_FORK_RELEASE="1"
if [ -z "${ORCA_LOCAL_BUILD_VERSION:-}" ]; then
  LATEST_TAG="$(git tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | head -n1 || true)"
  if [[ "$LATEST_TAG" =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
    NEXT_PATCH=$(( BASH_REMATCH[3] + 1 ))
    SHORT_SHA="$(git rev-parse --short=12 HEAD)"
    export ORCA_LOCAL_BUILD_VERSION="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.${NEXT_PATCH}-local.$(date +%s)000.${SHORT_SHA}"
  fi
fi
echo "[local-install-mac] Building Orca from fork ($REPO_ROOT) with args: ${TARGET_ARGS[*]} (version=${ORCA_LOCAL_BUILD_VERSION:-auto}) ..."
pnpm run build:mac "${TARGET_ARGS[@]}"

BUILT_APP="$REPO_ROOT/dist/mac-arm64/Orca.app"
if [ ! -d "$BUILT_APP" ]; then
  echo "[local-install-mac] ERROR: Expected built app at $BUILT_APP not found." >&2
  exit 1
fi

if command -v brew >/dev/null 2>&1 && brew list --cask orca >/dev/null 2>&1; then
  echo "[local-install-mac] Removing official Homebrew cask tracking (stablyai/orca/orca) so brew never overwrites fork builds..."
  HOMEBREW_NO_AUTO_UPDATE=1 brew uninstall --cask orca || true
fi

if pgrep -x "Orca" >/dev/null 2>&1; then
  echo "[local-install-mac] Quitting running Orca.app..."
  osascript -e 'tell application "Orca" to quit' >/dev/null 2>&1 || true
  sleep 2
fi

echo "[local-install-mac] Installing $BUILT_APP -> /Applications/Orca.app ..."
rm -rf /Applications/Orca.app
ditto "$BUILT_APP" /Applications/Orca.app
xattr -dr com.apple.quarantine /Applications/Orca.app >/dev/null 2>&1 || true

ln -sf "/Applications/Orca.app/Contents/Resources/bin/orca" /opt/homebrew/bin/orca

echo "[local-install-mac] Done! Installed version: $(/opt/homebrew/bin/orca --version)"
