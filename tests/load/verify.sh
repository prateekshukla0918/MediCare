#!/usr/bin/env bash
set -euo pipefail

: "${PG_BIN_DIR:?Set PG_BIN_DIR to the PostgreSQL bin directory}"
npm --prefix server run prisma:generate
npm run verify:load
trap 'npm --prefix server run prisma:generate' EXIT
npm --prefix server run prisma:postgres:generate
(cd server && node --test tests/postgres-rehearsal.cjs)
