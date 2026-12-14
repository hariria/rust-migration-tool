#!/usr/bin/env bash
# Opens the pull request for a finished port: the Cargo workspace goes in as rust/
# on the branch rust-port/<plan_id>, against the repository the Board task names.
# execute-task.sh calls it after cargo passes on the plan's verify task.
# By hand: BOARD_TASK=<id> apps/execution/open-pr.sh   (DRY_RUN=1 stops before the push)
# PR_REPO=owner/name sends the pull request to another repository, such as a fork.
set -euo pipefail
: "${BOARD_TASK:?BOARD_TASK is not set}"
here="$(cd "$(dirname "$0")" && pwd)"
work="${EXECUTION_WORKDIR:-$here/work/current}"
repo="$work/repo"
rust="$work/rust"
[ -d "$repo/.git" ] || { echo "No clone at $repo" >&2; exit 1; }
[ -f "$rust/Cargo.toml" ] || { echo "No Cargo workspace at $rust" >&2; exit 1; }

# gh may be logged out while git push works; reuse git's stored GitHub credential.
if [ -z "${GH_TOKEN:-}" ] && ! gh auth status >/dev/null 2>&1; then
  GH_TOKEN="$(printf 'protocol=https\nhost=github.com\n\n' | git credential fill 2>/dev/null | sed -n 's/^password=//p')"
  [ -n "$GH_TOKEN" ] || { echo "gh is logged out and git has no GitHub credential; run: gh auth login" >&2; exit 1; }
  export GH_TOKEN
fi

task_json="$(vercel board read "$BOARD_TASK" --json 2>/dev/null)"
label() {
  printf '%s' "$task_json" | python3 -c '
import json, sys
m = json.load(sys.stdin)
m = m.get("message") or (m.get("messages") or [m])[0]
key = sys.argv[1]
print(m.get("text", "").splitlines()[0] if key == "title" else (m.get("labels") or {}).get(key, ""))' "$1"
}
plan_id="$(label plan_id)"
repo_url="$(label repo_url)"
title="$(label title)"
[ -n "$plan_id" ] && [ -n "$repo_url" ] || { echo "Task $BOARD_TASK has no plan_id or repo_url label" >&2; exit 1; }

slug="${PR_REPO:-$(printf '%s' "$repo_url" | sed -E 's#^https://github\.com/##; s#\.git$##; s#/$##')}"
branch="rust-port/${plan_id:0:8}"
commit="$(git -C "$repo" rev-parse HEAD)"
me="$(gh api user -q .login)"
default_branch="$(gh api "repos/$slug" -q .default_branch)"

# Build the branch in a separate worktree so the worker's clone is left as it is.
tree="$(mktemp -d)"
trap 'git -C "$repo" worktree remove --force "$tree" >/dev/null 2>&1 || true' EXIT
git -C "$repo" worktree add --quiet --detach "$tree" "$commit"
mkdir -p "$tree/rust"
rsync -a --delete --exclude target --exclude .git "$rust/" "$tree/rust/"
git -C "$tree" add -f rust
if git -C "$tree" diff --cached --quiet; then
  echo "Nothing to publish: rust/ matches the plan's commit" >&2
  exit 1
fi
test_result="$(cd "$rust" && cargo test 2>&1 | grep -E '^test result:' | sort | uniq -c | sed 's/^ *//' || true)"
git -C "$tree" commit --quiet -m "Add the Rust port for plan ${plan_id:0:8}"
files="$(git -C "$tree" show --stat --format= HEAD | tail -1)"

if [ -n "${DRY_RUN:-}" ]; then
  echo "DRY_RUN: would push $branch and open a pull request on $slug ($default_branch) as $me"
  git -C "$tree" show --stat --format='%h %s' HEAD
  exit 0
fi

head="$branch"
push_url="https://github.com/$slug.git"
if [ "$(gh api "repos/$slug" -q .permissions.push)" != "true" ]; then
  gh repo fork "$slug" --clone=false >/dev/null 2>&1 || true
  push_url="https://github.com/$me/${slug#*/}.git"
  head="$me:$branch"
fi
# The branch belongs to this script, so a rerun replaces it.
git -C "$tree" push --quiet --force "$push_url" "HEAD:refs/heads/$branch"

body="Rust port produced by the migration pipeline for plan \`$plan_id\`.

- Source commit: \`$commit\`
- Board task: $title
- Adds only \`rust/\` ($files); no existing file is changed.
- \`cargo build\` and \`cargo test\` passed before this was opened:

\`\`\`
$test_result
\`\`\`

An AI agent (Factory Droid) wrote this port. A person should review it before merging."

url="$(gh pr list --repo "$slug" --head "$branch" --state open --json url -q '.[0].url' 2>/dev/null || true)"
if [ -z "$url" ]; then
  url="$(gh pr create --repo "$slug" --base "$default_branch" --head "$head" \
    --title "Rust port for plan ${plan_id:0:8}" --body "$body")"
fi
echo "Pull request: $url"
vercel board reply "$BOARD_TASK" "Pull request with the Rust port: $url" >/dev/null 2>&1 ||
  echo "Could not post the link on the board" >&2
