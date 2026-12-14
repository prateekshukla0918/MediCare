#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 1 && ! -e "$1" ]] || { printf '%s\n' 'Usage: backup-encrypted.sh NEW_ARCHIVE' >&2; exit 2; }
: "${BACKUP_AGE_RECIPIENT:?Provide an age public recipient}"
temporary=$(mktemp "$1.tmp.XXXXXX")
trap 'rm -f -- "$temporary"' EXIT
pg_dump --format=custom --no-owner --no-privileges | age --recipient "$BACKUP_AGE_RECIPIENT" > "$temporary"
# Hard-link creation fails if a destination was created during the backup.
ln "$temporary" "$1"
