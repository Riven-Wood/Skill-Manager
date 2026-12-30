#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -m)" == arm64 ]] || { echo '请在 Apple Silicon Mac 上构建。'; exit 1; }
out="${1:-$PWD/../release}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
stage="$(mktemp -d "$out/.image-XXXXXX")"
app="$stage/Skill Manager.app"
version="$(node -p 'require("./package.json").version')"
name="Skill-Manager-$version-macOS-arm64.dmg"
license="$(node -p 'require("node:path").resolve(process.execPath,"../../LICENSE")')"
[[ -f "$license" ]] || { echo '请使用包含 LICENSE 的官方 Node.js 发行包。'; exit 1; }
SKILLMANAGER_BUILD_APP="$app" SKILLMANAGER_RUNTIME_APP="/Applications/Skill Manager.app" bash scripts/build-mac.sh
cp "$license" "$app/Contents/Resources/Node-LICENSE.txt"
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"
ln -s /Applications "$stage/Applications"
hdiutil create -quiet -volname "Skill Manager $version" -fs HFS+ -srcfolder "$stage" -format UDZO "$out/$name"
cd "$out"
hdiutil verify "$name"
shasum -a 256 "$name" > "$name.sha256"
