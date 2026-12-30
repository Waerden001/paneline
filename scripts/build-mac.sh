#!/bin/sh
# Produce a verified ad-hoc signed application, disk image and archive.
set -eu
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Darwin ] || { echo "Run on macOS with Xcode Command Line Tools." >&2; exit 1; }
case "${1:-}" in
  --universal) target=universal-apple-darwin; arch=universal ;;
  ""|--no-install) target=$(rustc -vV | sed -n 's/^host: //p'); arch=${target%%-*} ;;
  *) echo "Usage: scripts/build-mac.sh [--universal]" >&2; exit 1 ;;
esac
version=$(node scripts/version.mjs)
export CARGO_TARGET_DIR="$PWD/src-tauri/target.noindex"
app="$CARGO_TARGET_DIR/$target/release/bundle/macos/PaneLine Chat.app"
out="$PWD/dist/PaneLine-Chat-$version-macOS-$arch"
npm run tauri -- build --target "$target" --bundles app
codesign --verify --deep --strict "$app"
plist="$app/Contents/Info.plist"
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist")" = dev.waerden.paneline.chat
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist")" = "$version"
/usr/libexec/PlistBuddy -c 'Print :NSMicrophoneUsageDescription' "$plist" >/dev/null
/usr/libexec/PlistBuddy -c 'Print :NSSpeechRecognitionUsageDescription' "$plist" >/dev/null
if [ "$arch" = universal ]; then
  executable=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$plist")
  lipo "$app/Contents/MacOS/$executable" -verify_arch arm64 x86_64
fi
mkdir -p dist
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
ditto -c -k --keepParent "$app" "$out.zip"
unzip -tq "$out.zip"
ditto "$app" "$stage/PaneLine Chat.app"
ln -s /Applications "$stage/Applications"
hdiutil create -volname "PaneLine Chat" -srcfolder "$stage" -ov -format UDZO "$out.dmg"
hdiutil verify "$out.dmg"
shasum -a 256 "$out.dmg" "$out.zip"
