#!/bin/sh
# Build PaneLine for macOS (universal: Apple silicon + Intel, ad-hoc signed), package it
# into dist/ (zip + dmg), install it to /Applications, and remove the copy left in the
# build folder so Launchpad/Spotlight show a single PaneLine.
#   scripts/build-mac.sh            build, package, install
#   scripts/build-mac.sh --no-install
set -eu
cd "$(dirname "$0")/.."
INSTALL=1; [ "${1:-}" = "--no-install" ] && INSTALL=0

VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' src-tauri/tauri.conf.json | head -1)
TARGET_DIR=src-tauri/target.noindex
APP="$TARGET_DIR/universal-apple-darwin/release/bundle/macos/PaneLine.app"
LSR=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

echo "== building PaneLine $VERSION (universal)"
# The project-local Tauri CLI (devDependency), so CI needs no `cargo install tauri-cli`.
npx tauri build --target universal-apple-darwin
codesign --verify --deep --strict "$APP"

echo "== packaging into dist/"
mkdir -p dist
rm -f "dist/PaneLine-$VERSION-universal.zip" "dist/PaneLine-$VERSION-universal.dmg"
ditto -c -k --keepParent "$APP" "dist/PaneLine-$VERSION-universal.zip"
STAGE=$(mktemp -d)
ditto "$APP" "$STAGE/PaneLine.app"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname PaneLine -srcfolder "$STAGE" -ov -format UDZO \
  "dist/PaneLine-$VERSION-universal.dmg" 2>&1 | grep -v -i deprecated || true
rm -rf "$STAGE"

if [ "$INSTALL" = 1 ]; then
  echo "== installing to /Applications"
  osascript -e 'tell application "PaneLine" to quit' 2>/dev/null || true
  i=0; while pgrep -f "PaneLine.app/Contents/MacOS/paneline" >/dev/null && [ $i -lt 10 ]; do sleep 1; i=$((i+1)); done
  rm -rf /Applications/PaneLine.app
  ditto "$APP" /Applications/PaneLine.app
fi

# Drop the build-folder copy: it would show up as a second PaneLine in Launchpad.
"$LSR" -u "$APP" 2>/dev/null || true
rm -rf "$APP"

ls -la dist
if [ "$INSTALL" = 1 ]; then echo "installed: /Applications/PaneLine.app"; fi
