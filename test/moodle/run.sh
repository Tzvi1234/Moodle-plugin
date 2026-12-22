#!/usr/bin/env bash
# Resets one local site and runs the integration tests on it, both files at the same time.
# run.sh <moodle-dir> <db-name> <port> <data-dir> <kampus-port>   (PHPUNIT_AUTOLOAD must be set)
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); cd "$here/../.."
export MOODLE_SEED; MOODLE_SEED=$(mktemp)
"$here/setup.sh" "$1" "$2" "$3" "$4" "$MOODLE_SEED" || exit 1
KAMPUS_PORT=$5 npx vitest run test/integration/kampus.test.ts --reporter=dot & a=$!
KAMPUS_PORT=$(($5 + 10)) npx vitest run test/integration/pages.test.ts --reporter=dot & b=$!
wait $a; x=$?; wait $b; y=$?
rm -f "$MOODLE_SEED"; exit $((x + y))
