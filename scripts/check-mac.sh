#!/bin/sh
# Type-check and lint the Tauri app for macOS from a Linux machine (no WebKit, no Apple SDK).
# Nothing is linked, so a dependency's Objective-C only has to "compile": stand-in cc/ar that
# write empty files are enough. Needs: rustup target add aarch64-apple-darwin.
#   scripts/check-mac.sh
set -eu
cd "$(dirname "$0")/.."
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
cat > "$T/cc" <<'CC'
#!/bin/sh
out=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; esac
  shift
done
[ -n "$out" ] && : > "$out"
exit 0
CC
cat > "$T/ar" <<'AR'
#!/bin/sh
for a in "$@"; do case "$a" in *.a) : > "$a" ;; esac; done
exit 0
AR
chmod +x "$T/cc" "$T/ar"
mkdir -p build # frontendDist must exist for the Tauri context macro
cd src-tauri
CC_aarch64_apple_darwin="$T/cc" AR_aarch64_apple_darwin="$T/ar" \
  cargo clippy --target aarch64-apple-darwin --all-targets --locked -- -D warnings
