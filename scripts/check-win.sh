#!/bin/sh
# Type-check and lint the Tauri app for Windows from a Linux machine. Nothing is linked, so the
# resource compiler the build script calls only has to leave an (empty) output file.
# Needs: rustup target add x86_64-pc-windows-msvc.
#   scripts/check-win.sh
set -eu
cd "$(dirname "$0")/.."
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
cat > "$T/llvm-rc" <<'RC'
#!/bin/sh
prev=""
for a in "$@"; do
  case "$prev" in /fo | -fo | /FO | -FO) : > "$a" ;; esac
  prev="$a"
done
exit 0
RC
chmod +x "$T/llvm-rc"
mkdir -p build # frontendDist must exist for the Tauri context macro
cd src-tauri
PATH="$T:$PATH" cargo clippy --target x86_64-pc-windows-msvc --locked -- -D warnings
