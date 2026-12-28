#!/usr/bin/env bash
# Runs a command until the action's deadline, and fails with a clear error once it's past. Composite actions can't
# set timeout-minutes on their steps, so the action keeps its own: DEADLINE, in seconds since the epoch, and
# TIMEOUT_MINUTES, what the workflow asked for.
set -uo pipefail

timed_out() {
  echo "::error title=Regression testing timed out::It took over $TIMEOUT_MINUTES minutes. Raise the action's timeout-minutes to give it longer."
  exit 124
}

left=$((DEADLINE - $(date +%s)))
if ((left <= 0)); then timed_out; fi

if ! limit=$(command -v timeout || command -v gtimeout); then
  echo "::warning title=Regression testing timeout::This runner has no timeout command, so timeout-minutes isn't kept. Set the job's timeout-minutes instead."
  exec "$@"
fi

# timeout signals the command's whole process group, so builds it started stop too, and kills what's left 30
# seconds later.
"$limit" --kill-after=30 "$left" "$@"
status=$?
if ((status != 0 && $(date +%s) >= DEADLINE)); then timed_out; fi
exit "$status"
