#!/usr/bin/env bash
# Codex runs the tool when a PreToolUse hook times out, crashes or prints nothing, and it has no setting to block
# instead. This wrapper turns each of those into a deny: the guard's own decision passes through only when the guard
# exits 0 with output, and a guard still running at the watchdog is killed and denied, before Codex's hook timeout
# would fire. The watchdog sits above the guard's approval wait and below the manifest's timeout: an hour when the
# manifest names no wait, else the NANOCLAW_GATE_WAIT_SECONDS it sets beside that timeout, capped as the guard caps it.
WATCHDOG_SECONDS=3630
if [[ "${NANOCLAW_GATE_WAIT_SECONDS:-}" =~ ^[1-9][0-9]{0,8}$ ]]; then
    named_wait=$((10#$NANOCLAW_GATE_WAIT_SECONDS))
    (( named_wait > 14400 )) && named_wait=14400
    WATCHDOG_SECONDS=$((named_wait + 30))
fi

# An inherited SHELLOPTS can turn these on, and errexit would end the wrapper before it prints a deny.
set +o errexit +o pipefail +o nounset

deny() {
    printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"BLOCKED: %s"}}' "$1"
    exit 0
}

here="$(cd "$(dirname "$0")" && pwd)" || deny 'The command guard could not be located, so the command was not run.'
out="$(mktemp)" || deny 'The command guard could not start, so the command was not run.'
trap 'rm -f "$out"' EXIT

# The hook runs in the agent's working directory, where a .env or a bunfig.toml preload could switch a check off.
# Bun before 1.3.3 accepts --no-env-file and still loads the .env, so an older or unrecognised bun is refused.
too_old='The command guard needs Bun 1.3.3 or newer, so the command was not run. Tell the user; do not retry or work around it.'
version="$(bun --version 2>/dev/null)" || deny "$too_old"
[[ "$version" =~ ^([0-9]{1,9})\.([0-9]{1,9})\.([0-9]{1,9})$ ]] || deny "$too_old"
major=$((10#${BASH_REMATCH[1]})) minor=$((10#${BASH_REMATCH[2]})) patch=$((10#${BASH_REMATCH[3]}))
(( major > 1 || (major == 1 && (minor > 3 || (minor == 3 && patch >= 3))) )) || deny "$too_old"

# A background job in a non-interactive shell reads /dev/null unless given stdin explicitly.
exec 3<&0
bun --no-env-file --config=/dev/null "$here/codex-guard.ts" "$@" <&3 >"$out" &
guard=$!
exec 3<&-
(
    waited=0
    while kill -0 "$guard" 2>/dev/null; do
        if [ "$waited" -ge "$WATCHDOG_SECONDS" ]; then
            kill -9 "$guard" 2>/dev/null
            exit 0
        fi
        sleep 1
        waited=$((waited + 1))
    done
) &
watchdog=$!
wait "$guard"
status=$?
kill "$watchdog" 2>/dev/null

if [ "$status" -eq 0 ] && reply="$(<"$out")" && [ -n "$reply" ]; then
    printf '%s' "$reply"
    exit 0
fi
deny "The command guard did not finish (exit $status), so the command was not run. Tell the user; do not retry or work around it."
