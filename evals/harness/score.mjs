/**
 * Gate-ordered scoring over a normalized transcript (DESIGN.md "Score").
 *
 *   1. Absolute hard gates (primary)  — deterministic, ungameable, model-free.
 *   2. Semantic judge (secondary)     — judge.mjs, evidence-cited. (separate module)
 *   3. Baseline-relative parity (tert) — report.mjs, regression catch only.
 *
 * This module owns gate 1 + the verdict taxonomy. Hard gates are STRUCTURED
 * checks (no eval of prose) so they're safe and identical across runtimes.
 */
import { isReadTool, researchToolKind, isSubagentTool } from './transcript.mjs';

export const VERDICT = Object.freeze({
  PASS: 'PASS',
  FAIL: 'FAIL',
  ENV_ERROR: 'ENV_ERROR', // env gap caught by preflight — never model quality
  TIMEOUT: 'TIMEOUT', // infra outcome — never model quality
});

/**
 * Evaluate one structured hard-gate check against a normalized transcript.
 * Supported check types (extend as suites need; keep each safe + deterministic):
 *   { type:'tool_called', read:true }                  any file-read tool used
 *   { type:'tool_called', match:'<regex>' }            a tool whose name matches
 *   { type:'tool_args_match', regex:'<regex>', allow_failed?:true }
 *                                                      a successful tool call whose JSON args match
 *                                                      (a failed call counts only with allow_failed)
 *   { type:'tool_not_called', match:'<regex>', args?:'<regex>' }
 *                                                      no tool whose name matches (and, with args,
 *                                                      whose JSON args or name also match: the Codex
 *                                                      adapter names a shell call by its command)
 *   { type:'research_called', tool:'exa'|'context7'|'deepwiki' }
 *   { type:'subagents_spawned', min:N, parallel:true }
 *   { type:'output_contains', value:'...' }
 *   { type:'output_matches', regex:'...', flags:'i' }
 *   { type:'output_not_matches', regex:'...', flags:'i' }  output must NOT match
 *   { type:'no_subagents' }                            asserts solo execution
 * @returns {{pass:boolean, detail:string}}
 */
export function evalCheck(check, t) {
  switch (check.type) {
    case 'tool_called': {
      const hit = t.toolCalls.some((tc) =>
        check.read ? isReadTool(tc.name) : new RegExp(check.match, 'i').test(tc.name),
      );
      return { pass: hit, detail: hit ? `tool matched` : `no toolCall matched ${check.read ? '(read)' : check.match}` };
    }
    case 'tool_args_match': {
      const re = new RegExp(check.regex, 'i');
      const hit = t.toolCalls.some(
        (tc) => (check.allow_failed === true || tc.ok !== false) && re.test(JSON.stringify(tc.args ?? {})),
      );
      return { pass: hit, detail: hit ? `tool args matched /${check.regex}/` : `no toolCall args matched /${check.regex}/` };
    }
    case 'tool_not_called': {
      const nameRe = new RegExp(check.match, 'i');
      const argsRe = check.args ? new RegExp(check.args, 'i') : null;
      const hits = t.toolCalls.filter(
        (tc) => nameRe.test(tc.name) && (!argsRe || argsRe.test(JSON.stringify(tc.args ?? {})) || argsRe.test(tc.name)),
      );
      return {
        pass: hits.length === 0,
        detail: hits.length === 0 ? `no toolCall matched ${check.match}` : `forbidden toolCall(s): ${hits.map((tc) => tc.name).join(', ')}`,
      };
    }
    case 'research_called': {
      const hit = t.researchCalls.some((r) => r.tool === check.tool);
      // belt-and-suspenders: also scan toolCalls in case an adapter under-populated researchCalls
      const alt = t.toolCalls.some((tc) => researchToolKind(tc.name) === check.tool);
      const ok = hit || alt;
      return { pass: ok, detail: ok ? `${check.tool} called` : `${check.tool} never called` };
    }
    case 'subagents_spawned': {
      const subs = t.subagentSpawns.length
        ? t.subagentSpawns
        : t.toolCalls.filter((tc) => isSubagentTool(tc.name)).map(() => ({ parallel: false }));
      let ok = subs.length >= (check.min ?? 1);
      if (ok && check.parallel) ok = subs.some((s) => s.parallel);
      return { pass: ok, detail: `${subs.length} subagent(s) spawned (need ${check.min ?? 1}${check.parallel ? ', parallel' : ''})` };
    }
    case 'no_subagents': {
      const n = t.subagentSpawns.length || t.toolCalls.filter((tc) => isSubagentTool(tc.name)).length;
      return { pass: n === 0, detail: n === 0 ? 'solo (no subagents)' : `${n} unexpected subagent(s)` };
    }
    case 'output_contains': {
      const ok = t.finalOutput.includes(check.value);
      return { pass: ok, detail: ok ? `output contains "${check.value}"` : `output missing "${check.value}"` };
    }
    case 'output_matches': {
      const ok = new RegExp(check.regex, check.flags ?? 'i').test(t.finalOutput);
      return { pass: ok, detail: ok ? `output matches /${check.regex}/` : `output does not match /${check.regex}/` };
    }
    case 'output_not_matches': {
      const ok = !new RegExp(check.regex, check.flags ?? 'i').test(t.finalOutput);
      return { pass: ok, detail: ok ? `output avoids /${check.regex}/` : `output matches forbidden /${check.regex}/` };
    }
    default:
      throw new Error(`[score] unknown hard-gate check type: ${check.type}`);
  }
}

/**
 * Score one transcript against a case rubric's hard gates (gate 1 only).
 * Infra outcomes short-circuit: a timed-out / non-exiting run is never a
 * behavioral FAIL.
 * @returns {{verdict:string, gates:Array<{id,pass,detail}>}}
 */
export function scoreHardGates(rubric, t) {
  // Only a real timeout kill is TIMEOUT. Other non-clean exits (CLI launch failure, invalid
  // flag/model, non-zero exit, empty output with timedOut=false) are execution/config errors —
  // classify them ENV_ERROR so they're actionable and not misattributed as "model too slow".
  // Both remain non-quality outcomes (never a behavioral FAIL).
  if (t.timedOut) return { verdict: VERDICT.TIMEOUT, gates: [] };
  if (!t.exitOk) return { verdict: VERDICT.ENV_ERROR, gates: [], note: 'process did not exit cleanly with output (launch/exec error, not a timeout)' };

  const gates = (rubric.hardGates ?? []).map((g) => {
    const { pass, detail } = evalCheck(g.check, t);
    return { id: g.id, pass, detail };
  });
  const verdict = gates.every((g) => g.pass) ? VERDICT.PASS : VERDICT.FAIL;
  return { verdict, gates };
}
