#!/usr/bin/env bash
#
# Membership + access-control checks, run against the LOCAL docker database and a
# stand-in for PayPal. Nothing here can reach the production database, real PayPal
# or real inboxes:
#   - DATABASE_URI is forced to the local docker Postgres (it overrides .env.local),
#   - PayPal calls go to tests/membership/mock-paypal.mjs on port 3199,
#   - emails go to a throw-away ethereal.email test inbox, not to real people.
#
# Usage:  pnpm test:membership
#
# Needs: Docker running with the `koblich_chronicles_postgres` container, and ports
# 3100 / 3199 free (or others: BE_PORT=3300 MOCK_PORT=3399 pnpm test:membership). Takes about two minutes. Test accounts (…@example.test) and
# everything they created are removed again at the end.

set -u
cd "$(dirname "$0")/../.."

DB_CONTAINER=koblich_chronicles_postgres
DB_NAME=koblich_chronicles_db
DB_URI="postgresql://admin:password@localhost:5432/${DB_NAME}"
BE_PORT=${BE_PORT:-3100}
MOCK_PORT=${MOCK_PORT:-3199}
export BE_PORT MOCK_PORT
LOG_DIR="${TMPDIR:-/tmp}/kc-membership-test"
mkdir -p "$LOG_DIR"

sql() { docker exec "$DB_CONTAINER" psql -U admin -d "$DB_NAME" -tAc "$1"; }
listener() { lsof -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null; }

if ! docker inspect "$DB_CONTAINER" >/dev/null 2>&1; then
  echo "Docker container '$DB_CONTAINER' not found (is Docker running?)." >&2
  exit 2
fi
for port in $BE_PORT $MOCK_PORT; do
  if [ -n "$(listener "$port")" ]; then
    echo "Port $port is already in use — stop whatever runs there and try again." >&2
    exit 2
  fi
done

STARTED_DB=0
if [ "$(docker inspect -f '{{.State.Running}}' "$DB_CONTAINER")" != "true" ]; then
  docker start "$DB_CONTAINER" >/dev/null
  STARTED_DB=1
fi
for _ in $(seq 1 30); do
  docker exec "$DB_CONTAINER" pg_isready -U admin -d "$DB_NAME" >/dev/null 2>&1 && break
  sleep 1
done

remove_test_data() {
  local ids
  ids=$(sql "select coalesce(string_agg(id::text, ','), '') from users where email like '%@example.test'")
  if [ -n "$ids" ]; then
    for table in discipline_log discipline_rules mental_check_ins mindset_journal mindset_evaluations \
      trade_submissions gym_activity member_questions session_requests session_interest; do
      sql "delete from $table where user_id in ($ids)" >/dev/null 2>&1
    done
    sql "delete from users where id in ($ids)" >/dev/null
  fi
  sql "delete from session_interest where visitor like 'test-browser-%'" >/dev/null 2>&1
  [ -n "${NOTES_BEFORE:-}" ] && sql "delete from weekly_notes where id > $NOTES_BEFORE" >/dev/null 2>&1
  [ -n "${DONATIONS_BEFORE:-}" ] && sql "delete from donations where id > $DONATIONS_BEFORE" >/dev/null 2>&1
  [ -n "${TAGS_BEFORE:-}" ] && sql "delete from tags where id > $TAGS_BEFORE and name like 'sec-test-%'" >/dev/null 2>&1
}

cleanup() {
  for port in $BE_PORT $MOCK_PORT; do
    pid=$(listener "$port")
    [ -n "$pid" ] && kill $pid 2>/dev/null
  done
  remove_test_data
  # Put the membership settings back exactly as they were
  if [ -n "${CONFIG_BEFORE:-}" ]; then
    IFS='|' read -r enabled monthly yearly mode f_active f_monthly f_yearly f_monthly_plan f_yearly_plan <<<"$CONFIG_BEFORE"
    # psql prints booleans as t / f
    sql "update membership_config set enabled=('${enabled:-f}'::boolean), paypal_monthly_plan_id=nullif('${monthly}',''), paypal_yearly_plan_id=nullif('${yearly}',''), one_on_one_mode='${mode:-survey}', founding_active=('${f_active:-t}'::boolean), founding_monthly_price=nullif('${f_monthly}','')::numeric, founding_yearly_price=nullif('${f_yearly}','')::numeric, paypal_founding_monthly_plan_id=nullif('${f_monthly_plan}',''), paypal_founding_yearly_plan_id=nullif('${f_yearly_plan}','')" >/dev/null 2>&1
  else
    sql "update membership_config set enabled=false, paypal_monthly_plan_id=null, paypal_yearly_plan_id=null, paypal_founding_monthly_plan_id=null, paypal_founding_yearly_plan_id=null" >/dev/null 2>&1
  fi
  [ "$STARTED_DB" = "1" ] && docker stop "$DB_CONTAINER" >/dev/null
}
trap cleanup EXIT

echo "Starting stand-in PayPal and a local backend (logs in $LOG_DIR)…"
node tests/membership/mock-paypal.mjs >"$LOG_DIR/mock-paypal.log" 2>&1 &

DATABASE_URI="$DB_URI" \
SMTP_HOST='' \
ADMIN_NOTIFICATION_EMAIL='admin-test@example.test' \
PAYPAL_API_BASE="http://localhost:${MOCK_PORT}" \
PAYPAL_CLIENT_ID='test' PAYPAL_CLIENT_SECRET='test' \
SITE_URL='http://localhost:3101' \
PAYLOAD_PUBLIC_SERVER_URL="http://localhost:${BE_PORT}" \
NEXT_PUBLIC_SERVER_URL="http://localhost:${BE_PORT}" \
PORT=$BE_PORT \
  pnpm dev >"$LOG_DIR/backend.log" 2>&1 &

for _ in $(seq 1 90); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:${BE_PORT}/api/membership/config")" = "200" ] && break
  sleep 2
done
if [ "$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:${BE_PORT}/api/membership/config")" != "200" ]; then
  echo "The local backend did not come up — see $LOG_DIR/backend.log" >&2
  exit 2
fi

CONFIG_BEFORE=$(sql "select enabled, coalesce(paypal_monthly_plan_id,''), coalesce(paypal_yearly_plan_id,''), one_on_one_mode, coalesce(founding_active,true), coalesce(founding_monthly_price::text,''), coalesce(founding_yearly_price::text,''), coalesce(paypal_founding_monthly_plan_id,''), coalesce(paypal_founding_yearly_plan_id,'') from membership_config limit 1")
NOTES_BEFORE=$(sql "select coalesce(max(id), 0) from weekly_notes")
DONATIONS_BEFORE=$(sql "select coalesce(max(id), 0) from donations")
TAGS_BEFORE=$(sql "select coalesce(max(id), 0) from tags")
remove_test_data # leftovers of an interrupted earlier run would skew the counts

FAILED=0
# Order matters: the security suite expects an untouched stand-in PayPal, and the
# contract suite uses the plan IDs the membership suite puts into the settings (and the
# 1-on-1 "requests" mode it switches on).
for suite in api-security api-membership api-contract; do
  echo
  echo "=== $suite ==="
  node "tests/membership/$suite.mjs" >"$LOG_DIR/$suite.out" 2>&1 || FAILED=1
  passed=$(grep -c '^PASS' "$LOG_DIR/$suite.out")
  failed=$(grep -c '^FAIL' "$LOG_DIR/$suite.out")
  echo "$passed passed, $failed failed"
  grep '^FAIL' "$LOG_DIR/$suite.out"
  [ "$passed" -gt 0 ] || { echo "(no checks ran — see $LOG_DIR/$suite.out)"; FAILED=1; }
  [ "$failed" -eq 0 ] || FAILED=1
done

echo
if [ "$FAILED" = "0" ]; then echo "ALL CHECKS PASSED"; else echo "SOME CHECKS FAILED — details in $LOG_DIR"; fi
exit $FAILED
