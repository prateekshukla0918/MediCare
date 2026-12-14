#!/bin/sh
set -eu
umask 077
[ "$#" -eq 1 ] || { printf '%s\n' 'Usage: backup.sh NEW_ARCHIVE' >&2; exit 2; }
[ ! -e "$1" ] || { printf '%s\n' 'Destination already exists' >&2; exit 2; }
(
  set -C
  pg_dump --format=custom --no-owner --no-privileges > "$1"
)
pg_restore --list "$1" > /dev/null
