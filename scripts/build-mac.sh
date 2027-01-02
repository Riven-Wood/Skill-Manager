#!/bin/bash
set -euo pipefail
project_dir="$(cd "$(dirname "$0")/.." && pwd)"
app_dir="${SKILLMANAGER_BUILD_APP:-$(dirname "$project_dir")/Skill Manager.app}"
version="$(node -p 'require(process.argv[1]).version' "$project_dir/package.json")"
mkdir -p "$app_dir/Contents/MacOS" "$app_dir/Contents/Resources/app"
swiftc "$project_dir/native/App.swift" -o "$app_dir/Contents/MacOS/SkillManager" -framework Cocoa -framework WebKit -framework Carbon -target arm64-apple-macosx14.0 -O
cp "$(command -v node)" "$app_dir/Contents/Resources/node"
cp "$project_dir/assets/SkillManager.icns" "$app_dir/Contents/Resources/SkillManager.icns"
for part in src web node_modules; do
  rsync -a --delete "$project_dir/$part/" "$app_dir/Contents/Resources/app/$part/"
done
cp "$project_dir/package.json" "$app_dir/Contents/Resources/app/package.json"
cat > "$app_dir/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>local.skillmanager.desktop</string><key>CFBundleName</key><string>Skill Manager</string><key>CFBundleDisplayName</key><string>Skill Manager</string><key>CFBundleExecutable</key><string>SkillManager</string><key>CFBundleIconFile</key><string>SkillManager</string><key>CFBundleShortVersionString</key><string>$version</string><key>CFBundleVersion</key><string>35</string><key>LSMinimumSystemVersion</key><string>14.0</string><key>NSHighResolutionCapable</key><true/><key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict></dict></plist>
PLIST
node "$project_dir/scripts/generate-integrations.mjs" "$app_dir" "${SKILLMANAGER_RUNTIME_APP:-$app_dir}"
codesign --force --deep --sign - "$app_dir"
codesign --verify --deep --strict "$app_dir"
printf '%s\n' "$app_dir"
