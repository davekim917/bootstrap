// Used by hooks/route-spawn.mjs (Claude Code PreToolUse hook on every sub-agent spawn).
// Nothing here opens a connection: a spawn's model and effort are settled from the
// call and the session's own transcript.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Lower `effort` to `cap` when it is above it; unknown values pass through. */
export function capEffort(effort, cap) {
  const e = EFFORTS.indexOf(effort);
  const c = EFFORTS.indexOf(cap);
  return e > -1 && c > -1 && e > c ? cap : effort;
}

function logPath() {
  if (process.env.ORCHESTRATE_DISPATCH_LOG) return process.env.ORCHESTRATE_DISPATCH_LOG;
  const home = os.homedir();
  const root = ['.claude', '.codex'].map((d) => path.join(home, d)).find((d) => fs.existsSync(d));
  return path.join(root ?? path.join(home, '.local', 'state'), 'orchestrate', 'dispatch-log.jsonl');
}

/** Best-effort append to the dispatch log; never throws. */
export function logDispatch(entry) {
  try {
    const p = logPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.appendFileSync(p, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
  } catch {
    // The log is observability, never a reason to fail a dispatch.
  }
}

const SHIM = /^bootstrap-orchestrate:worker-(low|medium|high|xhigh|max)$/;

/** A spawn with no role of its own. */
export function isRoleless(type) {
  return !type || type === 'general-purpose';
}

/** A named role — neither roleless nor one of this plugin's effort shims. */
export function isNamedRole(type) {
  return !isRoleless(type) && !(typeof type === 'string' && SHIM.test(type));
}

/** The effort a Claude Agent call asks for: its `effort` field, else the level its shim type names. */
function callEffort(input) {
  if (EFFORTS.includes(input.effort)) return input.effort;
  return typeof input.subagent_type === 'string' ? input.subagent_type.match(SHIM)?.[1] : undefined;
}

/**
 * Claude Agent-tool input → the input to run, given which of the call's explicit
 * fields a human asked for (`pins`, from humanPins), the parent's own effort
 * level, and the effort the human's latest invocation named (`invokedEffort`,
 * from invokedEffort).
 *
 * A model the human did not name is dropped, so the spawn runs on CLAUDE_CODE_SUBAGENT_MODEL, else its parent's.
 * The effort the call asks for stands. A call that names none takes the human's
 * invoked level, else DEFAULT_EFFORT, or the parent's level when that is lower:
 * left unset, a sub-agent on its parent's model inherits the parent's level, so
 * an xhigh parent would pass xhigh to every helper.
 * A level the human chose is never capped. An agent's own choice is capped for
 * the model that will run, the call's model else `inheritedModel` (the model
 * the sub-agent inherits): MODEL_MAX_EFFORT for that family, else
 * AGENT_MAX_EFFORT. Effort always leaves as the Agent
 * call's `effort` field: current Claude Code does not apply a shim's `effort`
 * frontmatter, so a shim type alone runs at the default level. A named role
 * (Explore, Plan, any custom or plugin agent) is never rewritten: Claude Code
 * gives a per-call `model` precedence over the role's own `model` frontmatter
 * (including `inherit`), and a role's effective definition can live where a hook
 * cannot see it (managed settings, `--agents`), so any filled model could
 * silently replace the role's installed intent
 * (code.claude.com/docs/en/sub-agents, "Choose a model"). For the same reason
 * its effort is not capped: the model it runs on is unknown here. A roleless call
 * that names no effort and no model is left without one when the level it would
 * get is `parentEffort` and `inheritsParentEffort` says the sub-agent would run
 * at that level anyway: in auto mode Claude Code refuses a call whose input a
 * hook changed after the server reviewed it, so a field that changes nothing
 * costs a resent call. Returns null when nothing changes.
 */
export function rewriteClaudeSpawn(input, pins = {}, { parentEffort, invokedEffort, inheritedModel, inheritsParentEffort = false } = {}) {
  const out = { ...input };
  const type = typeof input.subagent_type === 'string' ? input.subagent_type : '';
  const shim = SHIM.test(type);
  if (!isRoleless(type) && !shim) return null;

  if (out.model && !pins.model) delete out.model;
  let effort = callEffort(input);
  let humanChosen = Boolean(pins.effort);
  if (!effort && EFFORTS.includes(invokedEffort)) {
    effort = invokedEffort;
    humanChosen = true;
  }
  effort ??= capEffort(DEFAULT_EFFORT, parentEffort);
  if (!humanChosen) effort = capEffort(effort, MODEL_MAX_EFFORT[familyOf(out.model ?? inheritedModel)] ?? AGENT_MAX_EFFORT);
  out.effort = effort;
  if (shim) out.subagent_type = `bootstrap-orchestrate:worker-${effort}`;
  else if (inheritsParentEffort && input.effort === undefined && !('model' in out) && effort === parentEffort) delete out.effort;

  const changed = ['model', 'effort', 'subagent_type'].some((k) => out[k] !== input[k]);
  return changed ? out : null;
}

const TAIL_PIECE_BYTES = 256 * 1024;
const TAIL_MAX_BYTES = 64 * 1024 * 1024;

/** When a hook stops reading, in ms since its process started: half the 10 seconds after which Claude Code refuses the call. */
export const HOOK_DEADLINE_MS = 5000;

/**
 * The lines of a file, last first, read back piece by piece so that a long session costs no more than a short one.
 * Ends at TAIL_MAX_BYTES, leaving out the line cut there; an unreadable file has no lines. Throws once the process
 * has run for `deadline` ms, so that running out of time is never taken for having found nothing.
 */
export function* linesFromEnd(file, deadline = Infinity) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const floor = Math.max(0, size - TAIL_MAX_BYTES);
    let rest = [];
    for (let end = size; end > floor; ) {
      if (performance.now() > deadline) throw new Error(`transcript not read within ${deadline} ms`);
      const start = Math.max(floor, end - TAIL_PIECE_BYTES);
      const piece = Buffer.alloc(end - start);
      fs.readSync(fd, piece, 0, piece.length, start);
      // Cut at newline bytes before decoding: a piece may begin inside a multi-byte character.
      let stop = piece.length;
      while (stop > 0) {
        const newline = piece.lastIndexOf(10, stop - 1);
        if (newline < 0) break;
        yield Buffer.concat([piece.subarray(newline + 1, stop), ...rest]).toString('utf8');
        rest = [];
        stop = newline;
      }
      rest.unshift(piece.subarray(0, stop));
      end = start;
    }
    if (floor === 0) yield Buffer.concat(rest).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** The model of the session's latest reply in its transcript; undefined when none is known. */
export function sessionModel(transcriptPath, { deadline } = {}) {
  for (const line of linesFromEnd(transcriptPath, deadline)) {
    if (!line.includes('"type":"assistant"')) continue;
    try {
      const model = JSON.parse(line)?.message?.model;
      if (typeof model === 'string' && model && !model.startsWith('<')) return model;
    } catch {
      // A torn line is skipped.
    }
  }
  return undefined;
}

/** What the spawning agent and its sub-agent are told when the model the agent asked for was dropped. */
export function droppedModelNotice(requested, running) {
  const runs = running ? `runs on ${running}` : "runs on this session's own model";
  const name = running ? `Name ${running}, not ${requested},` : `Don't name ${requested}`;
  return (
    `Model note: this sub-agent was requested on ${requested}, and that was dropped, so it ${runs}. ` +
    `Only a model a person names in their latest message applies. ${name} in anything that says which model did this work.`
  );
}

const MODEL_FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];
const MODEL_MAX_EFFORT = { fable: 'high', opus: 'xhigh' };
const AGENT_MAX_EFFORT = 'xhigh';
const DEFAULT_EFFORT = 'high';

function familyOf(model) {
  return typeof model === 'string' ? MODEL_FAMILIES.find((f) => model.toLowerCase().includes(f)) : undefined;
}

/** Whether two model names or aliases are the same known family. */
export function sameFamily(a, b) {
  const family = familyOf(a);
  return Boolean(family) && family === familyOf(b);
}

const HARNESS_BLOCK = /<(task-notification|system|system-reminder|local-command-stdout|local-command-caveat)>[\s\S]*?<\/\1>/g;
const ENVELOPE = /<message\b([^>]*)>([\s\S]*?)<\/message>/g;
const THREAD_CONTEXT = /<thread_context\b[^>]*>[\s\S]*?<\/thread_context>/g;
const QUOTED_MESSAGE = /<quoted_message\b[^>]*>[\s\S]*?<\/quoted_message>/g;
const XML_ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&amp;': '&' };

/**
 * Bodies of the runner envelopes in `text` that people sent to the agent, outside thread context it was not addressed
 * in, as the person wrote them: a quoted reply's original (often the agent's own text) is dropped and the runner's XML
 * escaping is undone.
 */
function addressedEnvelopes(text) {
  return [...text.replace(THREAD_CONTEXT, '').matchAll(ENVELOPE)]
    .filter(([, attrs]) => !/\bsender_id="system"|\bsender_is_bot="true"|\bfrom="unknown:agent:/.test(attrs))
    .map(([, , body]) => body.replace(QUOTED_MESSAGE, '').replace(/&(?:lt|gt|quot|amp);/g, (e) => XML_ENTITIES[e]));
}

/**
 * The human-written user turns of a Claude Code transcript, latest first, read only as far back as the caller asks.
 * Skips tool results, skill loads (isMeta), sidechains, harness notices, and
 * turns left empty by that. On the host every remaining record is one turn.
 * In a NanoClaw session people only ever reach the agent as `<message>`
 * envelopes, so each envelope addressed to the agent is its own turn and
 * nothing else is: thread context the agent was not addressed in, system,
 * agent and bot senders, tasks and runner notices yield none. An unreadable transcript
 * has no turns.
 */
export function* humanTurns(transcriptPath, { container = 'NANOCLAW_ASSISTANT_NAME' in process.env, deadline } = {}) {
  for (const line of linesFromEnd(transcriptPath, deadline)) {
    if (!line.includes('"type":"user"')) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec?.type !== 'user' || rec.isMeta || rec.isSidechain) continue;
    const content = rec.message?.content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    if (blocks.some((b) => b?.type === 'tool_result')) continue;
    const text = blocks
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .replace(HARNESS_BLOCK, '');
    const human = container ? addressedEnvelopes(text) : [text];
    for (const turn of human.reverse()) if (turn.trim()) yield turn.trim();
  }
}

const FAMILY = MODEL_FAMILIES.join('|');
const LEVEL = EFFORTS.join('|');
// The skill's two documented invocations; leading chat mentions (`@bot`) are allowed before the slash form, and the
// model token may carry a version (`claude-opus-5`).
const TOKEN_END = `(?=\\s|$|[.,;:!?)\\]]+(?:\\s|$))`;
const MODEL_TOKEN = `(?:claude-)?(${FAMILY})(?:-\\d+(?:\\.\\d+)*)*${TOKEN_END}`;
const EFFORT_TOKEN = `(${LEVEL})${TOKEN_END}`;
const SLASH_INVOCATION = new RegExp(`(?:^|\\n)[ \\t]*(?:@\\S+\\s+)*/orchestrate\\s+(?:${MODEL_TOKEN}\\s*)?(?:${EFFORT_TOKEN})?`, 'g');
const PROSE_INVOCATION = new RegExp(`\\buse\\s+an?\\s+${MODEL_TOKEN}\\s+sub-?agent(?:\\s+at\\s+${EFFORT_TOKEN})?`, 'g');
const NEGATED = /\b(?:not|never|cannot)\b|n't\b/;
const CLAUSE_BREAK = /[.!?;:\n\u2014]|,\s*(?:but|and|so|then|yet)\b/;
// Chat markup may wrap a mention: quotes, backticks, Slack bold/italic/strike, an ellipsis or a dash.
const MARKUP = `\\s"'\`*_~\u2026\u2014/,`;
const MODEL_MENTION = new RegExp(
  `(?<![a-z0-9-])(?:claude-)?(${FAMILY})(?:-\\d+(?:\\.\\d+)*)*(?:'s)?(?=[${MARKUP}]|$|[.,;:!?)\\]]+(?:[${MARKUP}]|$))`,
  'g',
);

/** The model families `t` names. */
function namedFamilies(t) {
  return new Set([...t.matchAll(MODEL_MENTION)].map((m) => m[1]));
}

/**
 * Which of a spawn's explicit fields (model, effort) a human chose in
 * `text`, the human's latest turn, so an earlier turn's choice does not carry
 * over. When the turn holds one of the skill's invocations, the latest one
 * alone decides both fields, except that one naming no model ("/orchestrate
 * have fable review it") takes the model from its task text by the plain-words
 * rule. Outside an invocation the model is pinned when the turn names the
 * family the spawn asks for ("I'd like fable to take a look"), one of several
 * included ("compare Opus and Sonnet"), since an unpinned model is dropped and
 * the comparison would run on one. Whether a mention is a request at all ("not opus", "a haiku") is the
 * coordinator's reading: the hook parses no wording beyond the invocations.
 * Effort is never read from plain wording ("failed at high effort").
 */
export function humanPins(input, text) {
  const t = normalizeTurn(text);
  const family = familyOf(input.model);
  const effort = callEffort(input);
  const latest = latestInvocation(t);
  if (latest === undefined) return { model: Boolean(family) && namedFamilies(t).has(family), effort: false };
  if (latest === null) return { model: false, effort: false };
  const chosen = latest[1] ? new Set([latest[1]]) : namedFamilies(t.slice(latest.index + latest[0].length));
  return {
    model: Boolean(family) && chosen.has(family),
    effort: Boolean(effort) && latest[2] === effort,
  };
}

/** The effort level the latest invocation in `text`, the human's latest turn, names; undefined when none does. */
export function invokedEffort(text) {
  return latestInvocation(normalizeTurn(text))?.[2];
}

function normalizeTurn(text) {
  return text.toLowerCase().replace(/\u2019/g, "'").replace(/<command-name>\s*\/(?:bootstrap-orchestrate:)?(\S+?)\s*<\/command-name>[\s\S]*?<command-args>/g, '\n/$1 ');
}

/** The latest of the skill's invocations in a normalized turn: undefined when there is none, null when it is negated. */
function latestInvocation(t) {
  const prose = [...t.matchAll(PROSE_INVOCATION)];
  const latest = [...t.matchAll(SLASH_INVOCATION), ...prose].sort((a, b) => b.index - a.index)[0];
  if (!latest) return undefined;
  const negated = prose.includes(latest) && NEGATED.test(t.slice(0, latest.index).split(CLAUSE_BREAK).at(-1));
  return negated ? null : latest;
}
