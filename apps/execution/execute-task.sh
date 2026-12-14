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
# Only the plan's verify task pushes a branch and opens the pull request, and
# droid allows git push only at high. The Board labels do not carry the kind of
# task, so the planner's title for it decides. DROID_AUTO overrides for every task.
auto="${DROID_AUTO:-medium}"
if [ -z "${DROID_AUTO:-}" ] && vercel board read "$BOARD_TASK" --json 2>/dev/null |
  grep -qE '^\{"message":\{"id":"[^"]*","channel":"[^"]*","text":"Verify '; then
  auto=high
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
