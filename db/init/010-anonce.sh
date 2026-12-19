#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
set -eu

# Resolve a role password from NAME or NAME_FILE (exclusive) into the exported
# variable NAME. Values reach psql through its environment and \getenv, never argv.
load_secret() {
  name=$1
  eval "plain=\${$name-}"
  eval "file=\${${name}_FILE-}"
  eval "plain_set=\${$name+set}"
  eval "file_set=\${${name}_FILE+set}"
  if [ -n "$plain_set" ] && [ -n "$file_set" ]; then
    echo "Set only one of $name and ${name}_FILE" >&2
    exit 1
  fi
  if [ -n "$file_set" ]; then
    [ -n "$file" ] && [ -f "$file" ] && [ ! -L "$file" ] || { echo "${name}_FILE must name a regular file" >&2; exit 1; }
    [ "$(wc -c <"$file")" -le 4096 ] || { echo "${name}_FILE is larger than 4096 bytes" >&2; exit 1; }
    plain=
    IFS= read -r plain <"$file" || [ -n "$plain" ] || true
  fi
  [ -n "$plain" ] || { echo "$name or ${name}_FILE is required" >&2; exit 1; }
  eval "$name=\$plain"
  export "$name"
}
load_secret ANONCE_ANON_DB_PASSWORD
load_secret ANONCE_MEMBER_DB_PASSWORD
unset ANONCE_ANON_DB_PASSWORD_FILE ANONCE_MEMBER_DB_PASSWORD_FILE

# \getenv copies the values into psql variables; quoted expansion is SQL-literal safe,
# including apostrophes.
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=ON_ERROR_STOP=1 <<'SQL'
\getenv anon_password ANONCE_ANON_DB_PASSWORD
\getenv member_password ANONCE_MEMBER_DB_PASSWORD
CREATE ROLE anonce_anon LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD :'anon_password';
CREATE ROLE anonce_member LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD :'member_password';
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CREATE, USAGE ON SCHEMA public TO anonce_member;
SQL
# Database identifier is quoted by PostgreSQL's format(), not by the shell.
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=ON_ERROR_STOP=1 --set=db="$POSTGRES_DB" <<'SQL'
SELECT format('GRANT CREATE ON DATABASE %I TO anonce_member', :'db') \gexec
SQL
