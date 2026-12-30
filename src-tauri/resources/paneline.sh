#!/bin/sh
# paneline: hand a message to the PaneLine app, for your human to review and forward.
# Installed by PaneLine (Settings > Hosts). Run it inside a tmux session.
#
#   paneline send <friend> -f <file>     the text of a file
#   paneline send <friend> < file        or text on stdin
#   paneline who                         names you can send to
#
# This command delivers nothing. It puts a card into the PaneLine app; the human reads it,
# may edit it or change the recipient, and sends it. Until then the recipient sees nothing.
set -eu

usage() {
  echo "usage: paneline send <friend> [-f <file>]    (text on stdin without -f)" >&2
  echo "       paneline who" >&2
  exit 2
}

[ -n "${TMUX:-}" ] || { echo "paneline: not inside a tmux session" >&2; exit 1; }

case "${1:-}" in
  who)
    names=$(tmux show-options -sqv @paneline_friends 2>/dev/null || true)
    [ -n "$names" ] || { echo "paneline: the PaneLine app has not published its friend list on this host yet" >&2; exit 1; }
    printf '%s\n' "$names"
    exit 0
    ;;
  send) shift ;;
  *) usage ;;
esac

to=""
file=""
while [ $# -gt 0 ]; do
  case "$1" in
    -f) [ $# -ge 2 ] || usage; file=$2; shift 2 ;;
    -*) usage ;;
    *) [ -z "$to" ] || usage; to=$1; shift ;;
  esac
done
[ -n "$to" ] || usage

src=""
if [ -n "$file" ]; then
  [ -f "$file" ] || { echo "paneline: no such file: $file" >&2; exit 1; }
  src=$(cd "$(dirname "$file")" && pwd)/$(basename "$file")
else
  file=/dev/stdin
fi

from=$(tmux display-message -p -t "${TMUX_PANE:-}" '#{?session_group,#{session_group},#{session_name}}')
id="$(date +%s)-$$"
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
cat "$file" > "$tmp"
[ -s "$tmp" ] || { echo "paneline: nothing to send (empty text)" >&2; exit 1; }
size=$(wc -c < "$tmp")
[ "$size" -le 400000 ] || { echo "paneline: the text is too long ($size bytes; the limit is 400000)" >&2; exit 1; }

# One base64 line in a tmux buffer: the PaneLine app picks up buffers named paneline-out-*.
{
  printf 'paneline-card v1\nfrom: %s\nto: %s\nsource: %s\n\n' "$from" "$to" "$src"
  cat "$tmp"
} | base64 | tr -d '\n' | tmux load-buffer -b "paneline-out-$id" -

echo "paneline: handed to the PaneLine app as a card for \"$to\" ($size bytes). Nothing has been delivered: your human reviews and sends it there."
