#!/usr/bin/env bash
# npm run test:ui:seed: bring up the disposable :3307 database, rebuild it and seed the UI-check state
# (uiSeed.ts). Holds /tmp/ttrpg-3307.lock while it runs. When a calling process already holds that
# lock (a browser check that wraps its whole session in flock), it runs inside that lock instead of
# taking it a second time, which would wait on itself.
set -euo pipefail

LOCK=/tmp/ttrpg-3307.lock
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"

# Whether a process in this one's ancestry holds a flock on $LOCK: 0 exclusive, 2 shared, 1 none.
caller_lock() {
  [[ -e $LOCK ]] || return 1
  local file locks pid stat mode
  file=$(printf '%02x:%02x:%s' "$(stat -c %Hd "$LOCK")" "$(stat -c %Ld "$LOCK")" "$(stat -c %i "$LOCK")")
  # /proc/locks: "N: FLOCK ADVISORY WRITE <pid> <maj>:<min>:<inode> 0 EOF"; waiters carry "->".
  locks=$(awk -v file="$file" '$2 == "FLOCK" && $6 == file { print $5, $4 }' /proc/locks)
  [[ -n $locks ]] || return 1
  pid=$$
  while :; do
    mode=$(awk -v pid="$pid" '$1 == pid { print $2; exit }' <<<"$locks")
    [[ $mode == WRITE ]] && return 0
    [[ -n $mode ]] && return 2
    (( pid > 1 )) || return 1
    # The parent PID is the second field after the command name, which may hold spaces.
    stat=$(<"/proc/$pid/stat") || return 1
    read -r _ pid _ <<<"${stat##*) }"
  done
}

held=0
caller_lock || held=$?
if (( held == 2 )); then
  # Waiting for an exclusive lock behind our own shared one would never end.
  echo "ui-seed: the caller holds $LOCK shared; seeding needs it exclusive (flock without -s)" >&2
  exit 1
fi
if (( held != 0 )); then
  # The re-run below must find the lock held; anything else is a broken lock, not a reason to wait.
  [[ ${1:-} != --locked ]] || { echo "ui-seed: $LOCK is not held; refusing to touch :3307" >&2; exit 1; }
  status=0
  flock -w 600 -E 75 "$LOCK" bash "${BASH_SOURCE[0]}" --locked || status=$?
  (( status != 75 )) || echo "ui-seed: waited 10 minutes for $LOCK; nothing changed" >&2
  exit "$status"
fi

cd "$ROOT"
npm run --silent test:db:up
cd server
exec node_modules/.bin/tsx tests/support/uiSeed.ts --shared
