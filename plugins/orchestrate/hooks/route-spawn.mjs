#!/usr/bin/env node
// Claude Code PreToolUse hook on Agent/Task: settle every sub-agent spawn,
// autonomous or via /orchestrate. A model no human named is dropped so the spawn
// runs on CLAUDE_CODE_SUBAGENT_MODEL, else its parent's, and the agent and the sub-agent are told which model runs.
// The effort the call names stands; an agent's own choice is capped for the model that will run. A call that names none gets one,
// unless it is the level the sub-agent would inherit anyway.
// Never blocks, never opens a connection. A named role is never rewritten.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const lib = await import(path.join(here, '..', 'skills', 'orchestrate', 'scripts', 'dispatch-lib.mjs'));
const deadline = lib.HOOK_DEADLINE_MS;

try {
  const event = JSON.parse(fs.readFileSync(0, 'utf8'));
  const input = event?.tool_input;
  if (!input || typeof input !== 'object' || !['Agent', 'Task'].includes(event.tool_name)) process.exit(0);
  const task = [input.description, input.prompt].filter((s) => typeof s === 'string').join('\n\n');
  // A named role keeps its installed model intent: no rewrite.
  const named = lib.isNamedRole(input.subagent_type);
  const contested = !named && (input.model || input.effort || !lib.isRoleless(input.subagent_type));
  const turn = contested || (!named && !input.effort) ? lib.humanTurns(event.transcript_path, { deadline }).next().value ?? '' : '';
  const pins = contested ? lib.humanPins(input, turn) : undefined;
  const parentEffort = typeof event.effort?.level === 'string' ? event.effort.level : undefined;
  const session = named ? undefined : lib.sessionModel(event.transcript_path, { deadline });
  const inheritedModel = process.env.CLAUDE_CODE_SUBAGENT_MODEL || session;
  // Claude Code runs a sub-agent with no effort of its own at the session's level only on the session's model; on
  // another it takes that model's saved level or default. Inside a sub-agent the event's level is that sub-agent's.
  const inheritsParentEffort = !event.agent_id && !process.env.CLAUDE_CODE_SUBAGENT_EFFORT && lib.sameFamily(inheritedModel, session);
  const updated = lib.rewriteClaudeSpawn(input, pins, { parentEffort, invokedEffort: lib.invokedEffort(turn), inheritedModel, inheritsParentEffort });
  const dropped = Boolean(updated && input.model && !('model' in updated));
  const notice = dropped ? lib.droppedModelNotice(input.model, inheritedModel) : undefined;
  lib.logDispatch({
    source: 'spawn-hook',
    task: task.slice(0, 2000),
    before: { model: input.model ?? null, effort: input.effort ?? null, subagent_type: input.subagent_type ?? null },
    after: updated ? { model: updated.model ?? null, effort: updated.effort ?? null, subagent_type: updated.subagent_type ?? null } : null,
    parentEffort: parentEffort ?? null,
    ...(named ? { decision: 'named-role' } : {}),
    ...(pins ? { humanPins: pins } : {}),
    ...(notice ? { notice } : {}),
  });
  if (updated) {
    // The spawning agent hears it through the tool call's context, the sub-agent as its prompt's first line.
    const updatedInput = notice ? { ...updated, prompt: `${notice}\n\n${updated.prompt ?? ''}` } : updated;
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput, ...(notice ? { additionalContext: notice } : {}) },
    }));
  }
} catch (err) {
  // The spawn proceeds unchanged.
  lib.logDispatch({ source: 'spawn-hook', decision: 'unchanged', error: String(err) });
}
