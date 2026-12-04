#!/bin/sh
# The `luminous-money` command, end to end, against images built here (`pnpm build`): install a
# deployment from this checkout into a scratch directory, under its own project and port, then
# its health, a sign-up, a backup, a restore (what came after the backup is gone), an encrypted
# backup and restoring it with its key (age: this machine's, or one in a throwaway image), an
# upgrade, upgrading by itself (against a stand-in crontab), the report (its secrets hidden), the
# settings check, a private instance, bank feeds on demand, and remote access turned on and off.
# Cleans up after itself. Run by
# `pnpm e2e`; on its own, `pnpm test:cli`.
set -eu
cd "$(dirname "$0")/.."

project=luminous-money-clitest
port=${CLI_TEST_PORT:-18080}
base="http://127.0.0.1:$port"
work=$(mktemp -d)
home="$work/home"
cli="$home/luminous-money"
images="gateway auth ledger app ai shops mcp lu remote"

cleanup() {
  docker compose -p "$project" -f compose.yaml down --volumes --remove-orphans >/dev/null 2>&1 || true
  for s in $images; do docker image rm "luminous-money/$s:clitest" >/dev/null 2>&1 || true; done
  docker image rm luminous-money-clitest-age >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
fail() {
  echo "cli-test: $*" >&2
  exit 1
}
step() { echo "cli-test: $*"; }

step "install"
scripts/luminous-money install --dir "$home" --from . --name "$project" --port "$port" --bind 127.0.0.1 --yes
[ -x "$cli" ] || fail "install didn't copy the command into the deployment"
[ "$(stat -c %a "$home/.env" 2>/dev/null || stat -f %Lp "$home/.env")" = 600 ] || fail ".env isn't private"
# No outside calls in a test: breached-password checks off.
echo "AUTH_BREACHED_PASSWORDS=false" >>"$home/.env"
"$cli" up >/dev/null

step "health"
curl -fsS "$base/api/health" | grep -q '"status":"ok"' || fail "the stack isn't healthy"
"$cli" status | grep -q "ledger   up" || fail "status doesn't show the services' health"

step "sign up, and a book"
token=$(curl -fsS -H 'content-type: application/json' "$base/api/auth/v1/signup" \
  -d '{"name":"Cli Test","email":"cli@test.local","password":"a long enough test passphrase","delivery":"body"}' |
  sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')
[ -n "$token" ] || fail "couldn't sign up"
book() {
  curl -fsS -H "authorization: Bearer $token" -H 'content-type: application/json' \
    "$base/api/ledger/v1/books" -d "{\"name\":\"$1\"}" >/dev/null
}
books() { curl -fsS -H "authorization: Bearer $token" "$base/api/ledger/v1/books"; }
book Before

step "backup"
"$cli" backup --keep 5 >/dev/null
backup=$(ls -1 "$home"/backups/luminous-money-*.tar.gz | tail -1)
[ -f "$backup" ] || fail "no backup"
gzip -dc "$backup" | tar -tf - | grep -q '^data/ledger.sqlite$' || fail "the backup has no ledger"
gzip -dc "$backup" | tar -tf - | grep -q '^\.env$' || fail "the backup has no settings"

step "restore"
book After
books | grep -q '"After"' || fail "the second book wasn't made"
"$cli" restore "$backup" --yes >/dev/null
books | grep -q '"Before"' || fail "restoring lost what the backup had"
if books | grep -q '"After"'; then fail "restoring kept what came after the backup"; fi

step "an encrypted backup, and restoring it with its key"
if ! command -v age >/dev/null; then
  printf 'FROM alpine:3\nRUN apk add --no-cache age\n' |
    docker build -q -t luminous-money-clitest-age - >/dev/null
  mkdir -p "$work/bin"
  for tool in age age-keygen; do
    printf '#!/bin/sh\nexec docker run --rm -i -u %s -v %s:%s --entrypoint %s luminous-money-clitest-age "$@"\n' \
      "$(id -u):$(id -g)" "$work" "$work" "$tool" >"$work/bin/$tool"
    chmod +x "$work/bin/$tool"
  done
  PATH="$work/bin:$PATH"
fi
age-keygen -o "$work/backup.key" 2>/dev/null
"$cli" backup --keep 5 --encrypt-to "$(age-keygen -y "$work/backup.key")" >/dev/null
sealed=$(ls -1 "$home"/backups/luminous-money-*.tar.gz.age | tail -1)
[ -f "$sealed" ] || fail "no encrypted backup"
if gzip -t "$sealed" 2>/dev/null; then fail "the encrypted backup isn't encrypted"; fi
if ls "$home"/backups/*.partial >/dev/null 2>&1; then fail "encrypting left a partial file"; fi
book Sealed
if "$cli" restore "$sealed" --yes >/dev/null 2>&1; then fail "restored without the key"; fi
books | grep -q '"Sealed"' || fail "a restore refused for want of the key changed something"
"$cli" restore "$sealed" --identity "$work/backup.key" --yes >/dev/null
books | grep -q '"Before"' || fail "restoring the encrypted backup lost what it had"
if books | grep -q '"Sealed"'; then fail "restoring the encrypted backup kept what came after"; fi
if ls "$home"/backups/.restoring.* >/dev/null 2>&1; then fail "restoring left the opened backup"; fi

step "upgrade"
"$cli" upgrade dev --from . | grep -q "Now on dev" || fail "upgrade didn't finish"
[ "$(ls -1 "$home"/backups/luminous-money-*.tar.gz | wc -l | tr -d ' ')" = 2 ] || fail "upgrade didn't back up first"

step "an upgrade stopped part way"
"$cli" upgrade dev | grep -q "Already on dev" || fail "upgrading to what runs didn't say it's already on it"
# Pinned to a version the services don't run yet (an upgrade stopped while pulling once left
# Emmer so): upgrading to it again finishes it, rather than saying it's already on it.
for s in $images; do docker tag "luminous-money/$s:dev" "luminous-money/$s:clitest"; done
sed 's/^LUMINOUS_MONEY_VERSION=.*/LUMINOUS_MONEY_VERSION=clitest/' "$home/.env" >"$work/env"
cat "$work/env" >"$home/.env"
"$cli" upgrade clitest | grep -q "Now on clitest" || fail "upgrade didn't finish one stopped part way"
"$cli" upgrade clitest | grep -q "Already on clitest" || fail "a finished upgrade isn't already on its version"

step "auto-upgrade"
LUMINOUS_MONEY_CRONTAB="$work/crontab" # a stand-in: never this machine's crontab
export LUMINOUS_MONEY_CRONTAB
"$cli" auto-upgrade on --at 04:15 >/dev/null
grep -F "# luminous-money auto-upgrade: $home" "$work/crontab" | grep -q '^15 4 \* \* \* .* upgrade --auto ' ||
  fail "auto-upgrade didn't add its daily line"
grep -q '^LUMINOUS_MONEY_UPDATES=auto$' "$home/.env" || fail "auto-upgrade didn't set the policy"
[ "$("$cli" auto-upgrade status)" = "on: daily at 04:15" ] || fail "auto-upgrade status is wrong"
"$cli" auto-upgrade off >/dev/null
if grep -q 'auto-upgrade' "$work/crontab"; then fail "auto-upgrade off left its line"; fi
unset LUMINOUS_MONEY_CRONTAB

step "report and config"
(cd "$home" && ./luminous-money report --since 1h >/dev/null)
report=$(ls -1 "$home"/luminous-money-report-*.tar.gz | tail -1)
key=$(awk -F= '$1 == "SIMPLEFIN_ENCRYPTION_KEY" { sub(/^[^=]*=/, ""); print }' "$home/.env")
gzip -dc "$report" | tar -xOf - ./settings.txt | grep -q 'SIMPLEFIN_ENCRYPTION_KEY=(set, hidden)' ||
  fail "the report's settings don't hide the key"
if gzip -dc "$report" | grep -aqF "$key"; then fail "the report has a secret in it"; fi
"$cli" config >/dev/null || fail "config found a problem with a fresh install"
cp "$home/.env" "$work/env"
echo "LUMINOUS_MONEY_SERVICE_MODE=secret" >>"$home/.env"
if "$cli" config >/dev/null 2>&1; then fail "config took a service mode that isn't one"; fi
cp "$work/env" "$home/.env"

step "a private instance"
printf 'LUMINOUS_MONEY_SERVICE_MODE=private\nLUMINOUS_MONEY_ALLOWED_EMAILS=Friend@Test.local\n' >>"$home/.env"
"$cli" up >/dev/null
signups() { curl -fsS "$base/api/auth/v1/config" | sed -n 's/.*"signups_open":\([a-z]*\).*/\1/p'; }
curl -fsS "$base/api/auth/v1/config" | grep -q '"service_mode":"private"' ||
  fail "auth didn't get LUMINOUS_MONEY_SERVICE_MODE from .env"
[ "$(signups)" = true ] || fail "a private instance with an allowed email to come isn't open"
join() {
  curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' "$base/api/auth/v1/signup" \
    -d "{\"name\":\"Someone\",\"email\":\"$1\",\"password\":\"a long enough test passphrase\"}"
}
[ "$(join stranger@test.local)" = 403 ] || fail "a private instance let a stranger sign up"
[ "$(join friend@test.local)" = 201 ] || fail "a private instance didn't let an allowed email sign up"
[ "$(signups)" = false ] || fail "sign-ups stayed open once every allowed email had an account"

step "bank feeds on demand"
echo "LUMINOUS_MONEY_SIMPLEFIN_MODE=weekly" >>"$home/.env"
if "$cli" config >/dev/null 2>&1; then fail "config took a SimpleFIN mode that isn't one"; fi
sed -i.bak 's/^LUMINOUS_MONEY_SIMPLEFIN_MODE=weekly$/LUMINOUS_MONEY_SIMPLEFIN_MODE=on-demand/' "$home/.env"
"$cli" up >/dev/null
"$cli" logs app --since 2m | grep -q "LUMINOUS_MONEY_SIMPLEFIN_MODE is on-demand" ||
  fail "app didn't get LUMINOUS_MONEY_SIMPLEFIN_MODE from .env"

step "remote access"
# A relay nobody answers at: the endpoint comes up all the same, its tunnel retrying.
"$cli" remote on --relay http://127.0.0.1:9 >/dev/null
grep -q '^COMPOSE_PROFILES=remote$' "$home/.env" || fail "remote on didn't add its profile"
grep -q '^LUMINOUS_MONEY_REMOTE_RELAY=http://127.0.0.1:9$' "$home/.env" || fail "remote on didn't keep the relay"
"$cli" status | grep -q "Remote access:" || fail "status doesn't show remote access"
"$cli" remote status | grep -Eq "^Tunnel: +(connecting|offline)" || fail "remote status doesn't show the tunnel"
"$cli" remote devices | grep -q "No paired devices" || fail "remote devices isn't empty at first"
"$cli" backup >/dev/null
latest=$(ls -1 "$home"/backups/luminous-money-*.tar.gz | sort | tail -1)
gzip -dc "$latest" | tar -tf - | grep -q '^data/remote/instance-key.pem$' ||
  fail "the backup doesn't have remote access's key"
"$cli" remote off >/dev/null
grep -q '^COMPOSE_PROFILES=$' "$home/.env" || fail "remote off left its profile"
[ -z "$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=remote)" ] ||
  fail "remote off left it running"

echo "cli-test: passed"
