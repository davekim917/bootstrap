#!/usr/bin/env bash
# Codex runs the tool when a PreToolUse hook times out, crashes or prints nothing, unless the registration sets
# onFailure: block, as this manifest does; a Codex home whose trust rows predate it doesn't run this hook at all. This
# wrapper also turns each of those into a deny of its own: the guard's own decision passes through only when the guard exits 0 with output, and a
# guard still running at the watchdog is killed and denied, before Codex's hook timeout would fire. The manifest passes
# its own timeout as --hook-timeout, so the watchdog and the guard's approval wait follow whichever manifest Codex
# loaded; without one, the watchdog sits under the 3660 s timeout older manifests set and the guard waits the hour.
# The watchdog counts wall-clock seconds, since a loop of sleeps drifts past its count over hours.
WATCHDOG_SECONDS=3630
MAX_GATE_WAIT_SECONDS=14400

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

unset NANOCLAW_GATE_WAIT_SECONDS
if [ "${2:-}" = "--hook-timeout" ] && [[ "${3:-}" =~ ^[1-9][0-9]{0,8}$ ]]; then
    WATCHDOG_SECONDS=$(( $3 > 31 ? $3 - 30 : 1 ))
    wait_seconds=$(( $3 > 61 ? $3 - 60 : 1 ))
    export NANOCLAW_GATE_WAIT_SECONDS=$(( wait_seconds < MAX_GATE_WAIT_SECONDS ? wait_seconds : MAX_GATE_WAIT_SECONDS ))
fi

# A background job in a non-interactive shell reads /dev/null unless given stdin explicitly.
exec 3<&0
bun --no-env-file --config=/dev/null "$here/guards/workflow-guard.mjs" "$1" <&3 >"$out" &
guard=$!
exec 3<&-
(
    started=$SECONDS
    while kill -0 "$guard" 2>/dev/null; do
        if [ $((SECONDS - started)) -ge "$WATCHDOG_SECONDS" ]; then
            kill -9 "$guard" 2>/dev/null
            exit 0
        fi
        sleep 1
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
