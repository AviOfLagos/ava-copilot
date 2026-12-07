#!/usr/bin/env bash
# Opens one GitHub issue when a check on feat/restyle goes red, adds a comment while it stays red, and closes it when it
# is green again. GitHub emails the repository's owner about each, so a red branch is never found by hand (#172, #173).
#
#   red-alert.sh "<issue title>" red|green "<what failed, markdown>"
#
# Needs GH_TOKEN (the workflow's own token with issues: write) and the usual GITHUB_* variables.
set -euo pipefail

title="$1"
state="$2"
details="${3:-}"
run_url="${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}"
sha="${GITHUB_SHA:0:8}"

open=$(gh issue list --repo "$GITHUB_REPOSITORY" --state open --search "in:title \"$title\"" --json number,title \
  | jq -r --arg title "$title" '[.[] | select(.title == $title)][0].number // empty')

if [ "$state" = red ]; then
  if [ -n "$open" ]; then
    gh issue comment "$open" --repo "$GITHUB_REPOSITORY" --body "$(printf 'Still red at %s.\n\n%s\n\nRun: %s' "$sha" "$details" "$run_url")"
  else
    gh issue create --repo "$GITHUB_REPOSITORY" --title "$title" \
      --body "$(printf 'First red commit: %s.\n\n%s\n\nRun: %s\n\nThis issue closes by itself when the check is green again.' "$sha" "$details" "$run_url")"
  fi
elif [ -n "$open" ]; then
  gh issue close "$open" --repo "$GITHUB_REPOSITORY" --comment "Green again at ${sha}: ${run_url}"
fi
