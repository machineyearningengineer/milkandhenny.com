#!/usr/bin/env bash
# Throwaway Postgres and Redis for CI. Postgres keeps nothing on disk, which makes it much faster.
set -euo pipefail
docker run -d --name test-redis -p 127.0.0.1:56379:6379 redis:7-alpine
docker run -d --name test-postgres -p 127.0.0.1:55432:5432 \
  --tmpfs /var/lib/postgresql \
  -e POSTGRES_PASSWORD=test -e POSTGRES_DB=mah_test \
  postgres:18-alpine -c fsync=off -c synchronous_commit=off -c full_page_writes=off
# Over TCP: the image also runs a socket-only server while it sets itself up.
timeout 60 bash -c \
  'until docker exec test-postgres pg_isready -q -h 127.0.0.1 -U postgres -d mah_test; do sleep 0.5; done'
