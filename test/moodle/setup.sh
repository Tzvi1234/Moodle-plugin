#!/usr/bin/env bash
# (Re)creates one disposable local Moodle: setup.sh <moodle-dir> <db-name> <port> <data-dir> <seed-output.json>
# Needs a local PostgreSQL with role moodle/moodle that may create databases. Drops <db-name>.
set -euo pipefail
dir=$1 db=$2 port=$3 data=$4 out=$5
here=$(cd "$(dirname "$0")" && pwd)
export PGPASSWORD=moodle
q() { psql -qh localhost -U moodle -d postgres -c "$1"; }
q "drop database if exists $db with (force)"
if psql -h localhost -U moodle -lqt | cut -d'|' -f1 | grep -qw "${db}_base"; then
  q "create database $db template ${db}_base"
else
  q "create database $db"
  rm -f "$dir/config.php"
  mkdir -p "$data"
  php -d max_input_vars=5000 "$dir/admin/cli/install.php" --non-interactive --agree-license \
    --wwwroot="http://localhost:$port" --dataroot="$data" --dbtype=pgsql --dbhost=localhost --dbname="$db" \
    --dbuser=moodle --dbpass=moodle --fullname="Test Campus" --shortname=TC --adminpass='Admin#12345' \
    --adminemail=admin@example.com > /dev/null
  chmod 644 "$dir/config.php"
  q "create database ${db}_base template $db"
fi
php "$dir/admin/cli/purge_caches.php"
php "$here/seed.php" "$dir" > "$out"
