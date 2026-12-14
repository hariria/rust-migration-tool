#!/usr/bin/env bash
# Runs one Board task: a Factory Droid does the work, then cargo decides whether it is done.
# Start it through: vercel board tasks run ... -- apps/execution/execute-task.sh
set -euo pipefail
: "${BOARD_TASK:?BOARD_TASK is not set; run this through 'vercel board tasks run'}"
here="$(cd "$(dirname "$0")" && pwd)"
export BOARD_PROFILE="${BOARD_PROFILE:-droid-1}"
export EXECUTION_WORKDIR="${EXECUTION_WORKDIR:-$here/work/current}"
mkdir -p "$EXECUTION_WORKDIR"

model_args=()
if [ -n "${DROID_MODEL:-}" ]; then model_args=(-m "$DROID_MODEL"); fi
# The plan's verify task ends with the pull request, which open-pr.sh opens once
# cargo passes; the Droid itself never pushes, so medium is enough for every task.
# The Board labels do not carry the kind of task, so the planner's title decides.
auto="${DROID_AUTO:-medium}"
verify=""
if vercel board read "$BOARD_TASK" --json 2>/dev/null |
  grep -qE '^\{"message":\{"id":"[^"]*","channel":"[^"]*","text":"Verify '; then
  verify=1
fi
droid exec --auto "$auto" ${model_args[@]+"${model_args[@]}"} \
  --cwd "$EXECUTION_WORKDIR" -f "$here/worker.md"

# The command settles the task, not the Droid's own claim.
if [ -f "$EXECUTION_WORKDIR/rust/Cargo.toml" ]; then
  (cd "$EXECUTION_WORKDIR/rust" && cargo build && cargo test)
else
  echo "No Cargo workspace at $EXECUTION_WORKDIR/rust" >&2
  exit 1
fi

# A failed pull request fails the task, so the board shows it instead of a silent pass.
if [ -n "$verify" ] && [ -z "${SKIP_PR:-}" ]; then
  "$here/open-pr.sh"
fi
