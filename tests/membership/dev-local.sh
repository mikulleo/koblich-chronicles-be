#!/usr/bin/env bash
#
# Starts the backend for trying things out by hand, safely:
#   - on http://localhost:3100, against the LOCAL docker database (never production),
#   - emails go to a throw-away ethereal.email inbox, never to real people. To receive
#     them for real, put  TEST_EMAIL_TO=you@example.com  into `.env.test.local`: then every
#     email is delivered through the real mail account, but only ever to that address.
#
# Usage:  pnpm dev:local        (then, in the frontend folder:  npm run dev:local)
#
# PayPal: by default the keys in .env.local are used, which are the LIVE ones — so do
# not press the PayPal button unless you mean it. To try payments without real money,
# create sandbox keys at developer.paypal.com and put them in a file `.env.test.local`
# next to package.json (it is git-ignored):
#     PAYPAL_ENV=sandbox
#     PAYPAL_CLIENT_ID=<sandbox client id>
#     PAYPAL_CLIENT_SECRET=<sandbox secret>
# and then run  pnpm paypal:create-plans:local  once to create sandbox plans.

set -u
cd "$(dirname "$0")/../.."

DB_CONTAINER=koblich_chronicles_postgres
if [ "$(docker inspect -f '{{.State.Running}}' "$DB_CONTAINER" 2>/dev/null)" != "true" ]; then
  docker start "$DB_CONTAINER" >/dev/null || { echo "Could not start the '$DB_CONTAINER' docker container." >&2; exit 2; }
  sleep 3
fi

set -a
[ -f .env.test.local ] && . ./.env.test.local
set +a

export DATABASE_URI='postgresql://admin:password@localhost:5432/koblich_chronicles_db'
if [ -n "${TEST_EMAIL_TO:-}" ]; then
  # Real delivery through the SMTP account in .env.local, but EVERY email goes only to
  # this one address, whoever it was meant for (the local database holds real users).
  export EMAIL_OVERRIDE_TO="$TEST_EMAIL_TO"
  EMAIL_MODE="real delivery, all mail redirected to $TEST_EMAIL_TO"
else
  export SMTP_HOST=''
  EMAIL_MODE="test inbox only (set TEST_EMAIL_TO in .env.test.local for real delivery to yourself)"
fi
export ADMIN_NOTIFICATION_EMAIL='admin-test@example.test'
export EXTRA_CORS_ORIGINS='http://localhost:3101'
export SITE_URL='http://localhost:3101'
export PAYLOAD_PUBLIC_SERVER_URL='http://localhost:3100'
export NEXT_PUBLIC_SERVER_URL='http://localhost:3100'
export PORT=3100

if [ "${1:-}" = "create-plans" ]; then
  if [ "${PAYPAL_ENV:-}" != "sandbox" ]; then
    echo "Refusing: PAYPAL_ENV is not 'sandbox'. This command is only for sandbox plans in the local database." >&2
    exit 2
  fi
  exec pnpm paypal:create-plans
fi

echo "Backend: http://localhost:3100/admin   (local database, PayPal: ${PAYPAL_ENV:-LIVE keys from .env.local})"
echo "Email:   $EMAIL_MODE"
exec pnpm dev
