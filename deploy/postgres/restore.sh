#!/bin/sh
set -eu
[ "$#" -eq 1 ] && [ -r "$1" ] || { printf '%s\n' 'Usage: restore.sh READABLE_ARCHIVE' >&2; exit 2; }
: "${PGDATABASE:?Set PGDATABASE to a new empty recovery database}"
pg_restore --list "$1" > /dev/null
count=$(psql -X -At -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND c.relkind IN ('r','p','v','m','S')")
[ "$count" -eq 0 ] || { printf '%s\n' 'Recovery target is not empty' >&2; exit 3; }
pg_restore --dbname="$PGDATABASE" --single-transaction --exit-on-error --no-owner --no-privileges "$1"
