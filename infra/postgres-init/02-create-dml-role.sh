#!/bin/sh
# Least-privilege database account for the running app (pen-test hardening,
# 15 December 2026).
#
# The API, workers and collab service connect as APP_DB_USER (default
# gals_app). That account may only read and write ROWS: SELECT, INSERT,
# UPDATE, DELETE on the app's tables, and use its sequences. It cannot
# create, alter, drop or truncate tables, create schemas or roles, and it
# owns nothing. Migrations keep running as the owner account POSTGRES_USER
# (deploy/scripts/migrate.sh), never as the app account.
#
# Access per GALS user (students only their own data, teachers their own
# courses) is enforced in the API, not by database roles: every request uses
# this one connection account.
#
# Idempotent. Run on an existing database (as the deploy does):
#   ./deploy/scripts/twodoor.sh l40 exec -T \
#     -e APP_DB_USER=gals_app -e APP_DB_PASSWORD=... postgres \
#     sh -s < infra/postgres-init/02-create-dml-role.sh
# On a fresh volume the postgres image runs it automatically when
# APP_DB_PASSWORD is set in the postgres service environment.
#
# Sourced by the postgres entrypoint on first boot: no `set -e` or `exit`.

APP_DB_USER="${APP_DB_USER:-gals_app}"

if [ -z "$APP_DB_PASSWORD" ]; then
  echo "02-create-dml-role.sh: APP_DB_PASSWORD not set; skipping (app keeps the owner account)." >&2
else

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_user="$APP_DB_USER" -v app_pw="$APP_DB_PASSWORD" -v owner="$POSTGRES_USER" -v db="$POSTGRES_DB" <<'EOSQL'
SELECT format('CREATE ROLE %I LOGIN', :'app_user')
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT',
              :'app_user', :'app_pw') \gexec

-- Connect and look up objects, but create nothing.
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'db', :'app_user') \gexec
SELECT format('REVOKE CREATE ON DATABASE %I FROM %I', :'db', :'app_user') \gexec
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SELECT format('GRANT USAGE ON SCHEMA public TO %I', :'app_user') \gexec

-- Row access to every existing table and sequence; nothing else.
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO %I', :'app_user') \gexec
SELECT format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO %I', :'app_user') \gexec
-- Prisma's own bookkeeping table: read only.
SELECT format('REVOKE INSERT, UPDATE, DELETE ON TABLE public._prisma_migrations FROM %I', :'app_user')
  WHERE EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = '_prisma_migrations') \gexec

-- Tables created later by migrations (run as the owner) get the same rights.
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'owner', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO %I', :'owner', :'app_user') \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO %I', :'owner', :'app_user') \gexec
EOSQL

echo "02-create-dml-role.sh: $APP_DB_USER can read and write rows only."

fi
