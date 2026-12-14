#!/usr/bin/env bash
set -euo pipefail
[[ $# == 1 && -r "$1" ]] || { printf '%s\n' 'Usage: restore-encrypted.sh READABLE_ARCHIVE' >&2; exit 2; }
: "${PGDATABASE:?Set PGDATABASE to a new empty recovery database}"
: "${RESTORE_AGE_IDENTITY_FILE:?Provide a protected age private identity file}"
count=$(psql -X -At -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND c.relkind IN ('r','p','v','m','S')")
[[ "$count" == 0 ]] || { printf '%s\n' 'Recovery target is not empty' >&2; exit 3; }
# Authenticate the entire stream before restoring. The second pass avoids a plaintext archive on disk.
age --decrypt --identity "$RESTORE_AGE_IDENTITY_FILE" "$1" > /dev/null
age --decrypt --identity "$RESTORE_AGE_IDENTITY_FILE" "$1" |
  pg_restore --dbname="$PGDATABASE" --single-transaction --exit-on-error --no-owner --no-privileges
