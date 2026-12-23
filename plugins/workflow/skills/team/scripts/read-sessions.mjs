#!/usr/bin/env node
/**
 * Lists what people told agents, which calls failed and which calls repeat across sessions, from the transcripts Claude
 * Code, Codex, OpenCode and agy keep on this machine. Reads only: no file is written and nothing leaves the machine.
 *
 *   node read-sessions.mjs [--since 14d|<ISO time>] [--until <ISO time>] [--cwd <dir>]... [--session <id>]
 *                          [--root <dir>]... [--rows 80] [--max-files 500] [--max-file-mb 256]
 *
 * --cwd is a full path: it takes the sessions recorded in that folder or inside it, whether or not it still exists.
 * Paths are compared as written, so sessions recorded through a symlink, or under /private/var for /var, can be missed.
 * --root reads the places it names instead of the usual homes. Per harness, the newest --max-files are read; a larger,
 * broken or left-out file is counted. --rows caps each list.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';

const SHOWN = 240;

// ── What may be shown ────────────────────────────────────────────────────────
// Of a call: its name and the kind of failure, from fixed lists. Of a person's message: plain prose, or nothing when it
// mentions a credential. Recognising secrets by their looks always misses one, so whatever is not prose is left out.

// Issued-token shapes, copied from TOKEN_SHAPE_PATTERNS in NanoClaw's src/secret-scrubber.ts. Each has a sample in the test.
const ISSUED = /\bsk-(?:ant-)?[\w-]{20,}|\b(?:sk|rk|pk)_(?:live|test)_|\bxox[abeprs]-|\bxapp-|\bgh[pousr]_|\bgithub_pat_|\bglpat-|\b(?:AKIA|ASIA)[0-9A-Z]{16}|\bAIza[\w-]{35}|\bnpm_\w{36}|\bhf_\w{30,}|(?<![\w-])eyJ[\w-]{10,}\./;
const MENTIONS = [
  /passw|passphrase|pass[ -]?(?:code|key)|pwd|secret|credential|\bcreds\b|cookie|bearer|token|auth(?!or(?!i[sz]))|jwt|otp\b|2fa|mfa|\bpins?\b|\bcv[vc]\b|hmac|mnemonic|\bseed\b|\bsalt\b|signature|identified by|connection ?string|private|session ?id|\bdsn\b|\blogin\b|\bkeys?\b|apikey|privkey|appkey|-----/i,
  /(?:verification|backup|recovery|security|access|one-time|sms) codes?\b|\w(?<!\b(?:by|com|tres|sur))pass\b|(?:[-/]|\b(?:the|my|user|with|db) )pass\b|^\s*pass\b|\w{2}pw\b|\bpw\b/im,
  ISSUED,
];
const mentionsCredential = (text) => [text, text.replace(/(\p{Ll}|\d)(?=\p{Lu})|[_-]+/gu, '$1 ')].some((form) => MENTIONS.some((sign) => sign.test(form)));

const WORD = /^(?:\p{Lu}?\p{Ll}{1,17}|\p{Lu}{1,6}s?|\p{Lo}{1,20})$/u;
const SHORT_NUMBER = /^[$#~+]?\d{1,3}(?:[.,]\d{1,3})?(?:%|\p{Ll}{1,2})?$/u;
const FILE_NAME = /^[a-z]{1,12}(?:-[a-z]{1,12}){0,2}\.(?:[cm]?[jt]sx?|py|sh|md|json|ya?ml|sql|toml|css|html)$/i;
const FENCED_OR_QUOTED = /(\x60{3}|~{3})[^]*?(?:\1|$)|"[^"]*"|“[^”]*”|‘[^’]*’|\x60[^\x60]*\x60|(?<!\p{L})'[^']*'(?!\p{L})/gu;
const CODE = /[=|\\{}<>"“”\x60^]|\$(?!\d)|(?<!\d)%|(?:^|\s)(?:--?\w|--|#)(?:\s|\w|$)|&(?:\w|#)|&&/;
const RUNS_ON = /(?:[:|>\\-]|<<\s*\S+)\s*$/;

function isProse(core) {
  if (core === '' || SHORT_NUMBER.test(core) || FILE_NAME.test(core)) return true;
  const joined = core.split(/[-/]/);
  if (joined.length > 1) return joined.length < 4 && joined.every((part, n) => /^\p{L}?\p{Ll}{0,7}$/u.test(part) || (n === 0 && /^\p{Lu}{1,6}$/u.test(part)));
  return core.split(/['’]/).every((part) => WORD.test(part));
}

/** One sentence with no code in it. What follows a colon or a name is hidden when it could be that name's value. */
function sentence(words) {
  const shown = [];
  for (const [index, word] of words.entries()) {
    const core = word.replace(/^[("'‘[*]{1,3}|[)"'’\]*.,;:!?…]{1,4}$/g, '');
    const inGroups = /^\d{2,}$/.test(core) && [words[index - 1], words[index + 1]].some((near) => /^\d{2,}/.test(near ?? ''));
    const plain = isProse(core) && !inGroups;
    shown.push(plain ? word : '…');
    const left = words.length - index - 1;
    if (left && (/:$/.test(word) ? !plain || left < 4 : !plain && /^(?:is|was|to)$/i.test(words[index + 1]))) return [...shown, '…'];
  }
  return shown;
}

function prose(text) {
  const shown = [];
  let hidden = '';
  for (const line of text.replace(FENCED_OR_QUOTED, ' … ').split(/\n|(?<=[.!?])[ \t]+/)) {
    const words = line.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const isValue = hidden && (words.length < 4 || (hidden !== 'prose' && RUNS_ON.test(hidden)));
    const code = CODE.test(line);
    shown.push(...(code || isValue ? ['…'] : sentence(words)));
    hidden = code || isValue ? line : RUNS_ON.test(line) ? 'prose' : '';
  }
  return shown.join(' ').replace(/…(?: …)+/g, '…');
}

let withheld = 0;

/** The start of what a person said, or null when the message mentions a credential, is too long to judge or has no prose. */
function excerpt(message, own) {
  const text = message.length > 20_000 || mentionsCredential(message) ? '' : prose(own);
  if (!/\p{L}|\p{N}/u.test(text)) {
    withheld++;
    return null;
  }
  return text.length > SHOWN ? text.slice(0, SHOWN).replace(/\S+$/, '…') : text;
}

const EXCEPTIONS = /\b(?:Assertion|Attribute|Connection|FileNotFound|Import|Indentation|Index|JSONDecode|Key|ModuleNotFound|Name|Operational|OS|Permission|Range|Reference|Runtime|Syntax|Timeout|Type|UnicodeDecode|Value)Error\b/;
const PHRASES = /no such file or directory|command not found|permission denied|not allowed|blocked|connection refused|timed? ?out|already exists|syntax error|conflict|not found|denied|rejected|usage:|assertion|does not exist|not been read/i;

/** The kind of failure an error text names, in words from the two lists above. */
function failureKind(text) {
  const start = text.slice(0, 20_000);
  return EXCEPTIONS.exec(start)?.[0] ?? PHRASES.exec(start)?.[0].toLowerCase() ?? 'other';
}

const NAME_PART = /^(?:\p{Lu}?\p{Ll}{1,13}(?:\p{Lu}\p{Ll}{2,13}){0,4}|\p{Lu}{1,6}|\p{Lo}{1,20}|\p{L}{0,2}\d{1,4}\p{L}?|\p{Ll}{1,8}\d{1,4})$/u;

/** A folder, file, tool or script name: a part not made of words and short numbers, or under a credential's name, is replaced. */
function label(name) {
  if (name.length > 2000 || ISSUED.test(name)) return '(withheld)';
  return name.split('/').map((part, n, parts) => (/[=:%]/.test(part) || (n && mentionsCredential(parts[n - 1])) || !part.split(/[-_.@+ ]+/).every((word) => word === '' || NAME_PART.test(word)) ? '<id>' : part)).join('/').slice(-160);
}

const KNOWN_TOOLS = /^(?:git|gh|npm|pnpm|yarn|bun|npx|cargo|go|docker|kubectl|make|dbt|uv|terraform|systemctl|ncl)$/;
const INTERPRETERS = /^(?:node|bun|deno|tsx|python[\d.]*|bash|sh)$/;
const WRAPPERS = /^\s*(?:(?:sudo|env|nice|time|nohup)\s+|timeout\s+(?:-\S+\s+)*\S+\s+|\w+=\S*\s+)+/;
const NOT_THE_POINT = /^(?:cd|export|echo|printf|sleep|set|source|true|exit|for|do|done|if|then|while|until|test)$/;

/**
 * The program, its subcommand for a tool known to have them, or the script it runs. Never another argument. A command
 * that mentions a credential is named only by a program known here: what stands in its place could be the credential.
 */
function signature(command) {
  const text = string(command).slice(0, 4000);
  const doubtful = mentionsCredential(text);
  const steps = text.replace(/<<[^]*/, '').replace(/'[^']*'|"(?:\\[^]|[^"\\])*"/g, ' ').split(/['"\x60]/)[0].split(/&&|\|\||[;|\n&()]/);
  for (const step of steps) {
    const [program = '', first = '', second = ''] = step.replace(WRAPPERS, '').trim().split(/\s+/);
    const name = program.includes('://') ? '' : program.split('/').pop();
    if (NOT_THE_POINT.test(name) || !/^\w/.test(name)) continue;
    if (!/^[a-z][a-z0-9.+-]{0,20}$/.test(name)) return 'shell';
    if (doubtful && !KNOWN_TOOLS.test(name) && !INTERPRETERS.test(name)) continue;
    if (doubtful) return name;
    const script = INTERPRETERS.test(name) && first.match(/[\w.-]+\.(?:[cm]?[jt]s|py|sh)$/)?.[0];
    if (script) return name + ' ' + script;
    if (!KNOWN_TOOLS.test(name) || !/^[a-z][a-z-]{1,15}$/.test(first)) return name;
    return name + ' ' + first + ((name === 'gh' || /^(?:run|exec)$/.test(first)) && /^[a-z][a-z:-]{1,20}$/.test(second) ? ' ' + second : '');
  }
  return 'shell';
}

// ── What each harness records ────────────────────────────────────────────────
// Each reader yields { at, cwd, session, sub, key } plus one of: said, call { id, tool, command }, failed { id, text }.
// 'sub' marks a session another agent or a script started, so its prompts are not a person's words.

const textOf = (content) => (typeof content === 'string' ? content : (Array.isArray(content) ? content : []).map((part) => part?.text ?? '').join('\n'));
const string = (value) => (typeof value === 'string' ? value : JSON.stringify(value ?? ''));
const shell = (command) => (!Array.isArray(command) ? command : /^-\w*c$/.test(command[1]) ? command[2] : command.join(' ')) ?? '';

async function* lines(file, stats, { maxBytes }) {
  const raw = fs.createReadStream(file);
  const input = file.endsWith('.zst') ? raw.pipe(zlib.createZstdDecompress()) : raw;
  raw.on('error', (error) => input.destroy(error));
  let failure, bytes = 0, rows = 0;
  input.on('error', (error) => { failure = error; });
  input.on('data', (chunk) => { if ((bytes += chunk.length) > maxBytes) input.destroy(new RangeError('too large')); });
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let row = null;
    try {
      row = JSON.parse(line);
    } catch {}
    if (row === null || typeof row !== 'object') {
      stats.bad++;
      continue;
    }
    rows++;
    yield row;
  }
  if (failure) throw failure;
  if (!rows && raw.bytesRead) throw Object.assign(new Error(), { code: 'NO_RECORDS' });
}

async function* claude(file, stats, opts) {
  for await (const row of lines(file, stats, opts)) {
    const queued = row.type === 'attachment' && row.attachment?.type === 'queued_command' ? row.attachment : null;
    if (!queued && row.type !== 'user' && row.type !== 'assistant') continue;
    const base = { at: row.timestamp, cwd: row.cwd, session: row.sessionId, sub: row.isSidechain || row.entrypoint === 'sdk-cli' || file.includes('/subagents/'), relayed: row.entrypoint === 'sdk-ts' };
    const content = queued ? queued.prompt : row.message?.content;
    const parts = Array.isArray(content) ? content : [];
    for (const part of parts.filter(Boolean)) {
      if (part.type === 'tool_use') yield { ...base, key: part.id, call: { id: part.id, tool: part.name, command: part.name === 'Bash' ? part.input?.command : null } };
      if (part.type === 'tool_result' && part.is_error) yield { ...base, key: 'e' + part.tool_use_id, failed: { id: part.tool_use_id, text: textOf(part.content) } };
    }
    const from = (queued ?? row).origin?.kind ?? 'human';
    const said = row.type === 'assistant' || row.isMeta || queued?.isMeta || row.isCompactSummary || from !== 'human' ? '' : textOf(content);
    if (said) yield { ...base, key: queued?.source_uuid ?? row.uuid ?? row.timestamp + said, said };
  }
}

async function* codex(file, stats, opts) {
  const base = {};
  let count = 0;
  // A fork copies its parent's items with their ids; an id with no UUID in it is only a position in one session.
  const unique = (id) => (/[0-9a-f]{8}-[0-9a-f]{4}-/.test(id) ? id : base.session + id);
  for await (const row of lines(file, stats, opts)) {
    const payload = row.payload ?? {};
    if (row.type === 'session_meta') Object.assign(base, { session: payload.id, cwd: payload.cwd, sub: payload.source === 'exec' || Boolean(payload.source?.subagent) });
    if (row.type === 'turn_context' && payload.cwd) base.cwd = payload.cwd;
    if (row.type !== 'event_msg' || payload.type === 'item_started') continue;
    const at = row.timestamp;
    const item = payload.item ?? {};
    if (item.type === 'UserMessage' || payload.type === 'user_message') {
      const said = string(payload.message ?? textOf(item.content));
      yield { ...base, at, key: item.id ? unique(item.id) : at + said, said };
    }
    count++;
    const run = item.type === 'CommandExecution' ? item : payload.type === 'exec_command_end' ? payload : null;
    if (!run && item.type !== 'McpToolCall') continue;
    const id = run?.id ?? run?.call_id ?? item.id ?? String(count);
    yield { ...base, at, key: unique(id), call: { id, tool: run ? 'shell' : item.server + '.' + item.tool, command: run && shell(run.command) } };
    if (run?.exit_code || (run ?? item).status === 'failed') yield { ...base, at, key: 'e' + unique(id), failed: { id, text: string(run ? run.aggregated_output : item.result) } };
  }
}

/** A live database is read through its existing shared-memory file; one with an orphaned log can't be read without writing. */
async function openDatabase(file) {
  process.removeAllListeners('warning');
  const { DatabaseSync } = await import('node:sqlite');
  const live = fs.existsSync(file + '-wal') && fs.statSync(file + '-wal').size > 0;
  const url = pathToFileURL(file);
  url.search = live ? '?mode=ro&readonly_shm=1' : '?immutable=1';
  return new DatabaseSync(url, { readOnly: true });
}

async function* opencode(file, stats, { since, until }) {
  const db = await openDatabase(file);
  try {
    const rows = db.prepare('select p.id, p.data, p.time_created as ms, m.data as message, s.id as session, s.directory, s.parent_id from part p join message m on m.id = p.message_id join session s on s.id = p.session_id where p.time_created >= ? and p.time_created < ?');
    for (const row of rows.iterate(since, until)) {
      let part, role;
      try {
        part = Object(JSON.parse(row.data));
        role = JSON.parse(row.message).role;
      } catch {
        stats.bad++;
        continue;
      }
      const base = { at: new Date(row.ms).toISOString(), cwd: row.directory, session: row.session, sub: Boolean(row.parent_id) };
      if (part.type === 'text' && !part.synthetic && role === 'user') yield { ...base, key: row.id, said: string(part.text) };
      if (part.type !== 'tool') continue;
      const { status, input, error, output, metadata } = part.state ?? {};
      yield { ...base, key: row.id, call: { id: row.id, tool: part.tool, command: part.tool === 'bash' ? input?.command : null } };
      if (status === 'error' || metadata?.exit) yield { ...base, key: 'e' + row.id, failed: { id: row.id, text: string(error ?? output) } };
    }
  } finally {
    db.close();
  }
}

async function agySummaries(file) {
  const db = await openDatabase(file);
  try {
    return new Map(db.prepare('select conversation_id as id, workspace_uris as uris, parent_conversation_id as parent from conversation_summaries').all().map((row) => [row.id, row]));
  } finally {
    db.close();
  }
}

const summaries = new Map();
async function* agy(file, stats, opts) {
  const [home, session] = [file.slice(0, file.lastIndexOf('/brain/')), file.slice(file.lastIndexOf('/brain/') + 7).split('/')[0]];
  if (!summaries.has(home)) {
    summaries.set(home, await agySummaries(path.join(home, 'conversation_summaries.db')).catch((error) => {
      opts.problems.push(label(home) + '/conversation_summaries.db (' + (error.code ?? error.name) + '): folders unknown');
      return new Map();
    }));
  }
  const summary = summaries.get(home).get(session);
  if (!summary) stats.unknown++;
  const base = { session, sub: !summary || Boolean(summary.parent), cwd: summary?.uris?.match(/file:\/\/([^"]*)/)?.[1].replace(/%20/g, ' ') };
  let waiting = [], step = 0;
  for await (const row of lines(file, stats, opts)) {
    const at = row.created_at;
    const key = session + step++;
    if (row.type === 'USER_INPUT') yield { ...base, at, key, said: string(row.content) };
    if (row.type === 'PLANNER_RESPONSE') waiting = (Array.isArray(row.tool_calls) ? row.tool_calls : []).filter(Boolean).map((call, n) => ({ id: key + '.' + n, tool: call.name, command: call.name === 'run_command' ? call.args?.CommandLine : null }));
    for (const call of row.type === 'PLANNER_RESPONSE' ? waiting : []) yield { ...base, at, key: call.id, call };
    const call = row.type === 'GENERIC' ? waiting.shift() : null;
    if (call && (row.exit_code || row.status === 'ERROR')) yield { ...base, at, key: 'e' + call.id, failed: { id: call.id, text: string(row.error ?? row.content) } };
  }
}

// ── Where the sessions are ───────────────────────────────────────────────────

function harnessOf(file) {
  const name = path.basename(file);
  if (/^rollout-.*\.jsonl(?:\.zst)?$/.test(name)) return 'codex';
  if (/^opencode[\w-]*\.db$/.test(name)) return 'opencode';
  if (/\/brain\/[^/]+\/\.system_generated\/logs\/transcript\.jsonl$/.test(file)) return 'agy';
  return /\/(?:\.claude-)?projects\/.*\.jsonl(?:\.rotated-\d+)?$/.test(file) ? 'claude' : null;
}

function defaultRoots(env, home, problems) {
  const names = (dir) => {
    try {
      return fs.readdirSync(dir);
    } catch (error) {
      if (!/^(?:ENOENT|ENOTDIR)$/.test(error.code)) problems.push(label(dir) + ' (' + error.code + ')');
      return [];
    }
  };
  const siblings = (dir, name) => names(dir).filter((entry) => entry === name || entry.startsWith(name + '-')).map((entry) => path.join(dir, entry));
  return [
    ...[env.CLAUDE_CONFIG_DIR, path.join(home, '.claude')].filter(Boolean).map((dir) => path.join(dir, 'projects')),
    ...[env.CODEX_HOME, ...siblings(home, '.codex')].filter(Boolean).flatMap((dir) => [path.join(dir, 'sessions'), path.join(dir, 'archived_sessions')]),
    ...[env.OPENCODE_DB, env.XDG_DATA_HOME && path.join(env.XDG_DATA_HOME, 'opencode'), ...siblings(path.join(home, '.local/share'), 'opencode')].filter(Boolean),
    path.join(home, '.gemini/antigravity-cli/brain'),
  ];
}

const NO_SESSIONS_INSIDE = /^(?:node_modules|\.git|snapshot|repos|storage|tool-output|tool-results|steps|messages|tasks|scratch|chunks|\.user_uploaded)$/;

function findSessions(roots, since, problems) {
  const found = new Map();
  const visit = (entry, isRoot) => {
    try {
      const stat = isRoot ? fs.statSync(entry) : fs.lstatSync(entry);
      if (stat.isDirectory()) {
        if (isRoot || !NO_SESSIONS_INSIDE.test(path.basename(entry))) for (const name of fs.readdirSync(entry)) visit(path.join(entry, name));
      } else if (stat.isFile() && (harnessOf(entry) || isRoot)) {
        const wal = fs.statSync(entry + '-wal', { throwIfNoEntry: false });
        const mtime = Math.max(stat.mtimeMs, wal?.mtimeMs ?? 0);
        if (mtime >= since) found.set(fs.realpathSync(entry), { file: entry, harness: harnessOf(entry) ?? 'opencode', size: stat.size, mtime });
      }
    } catch (error) {
      if (error.code === 'ENOENT' && harnessOf(entry)) found.set(entry, { file: entry, harness: harnessOf(entry), size: 0, mtime: Infinity });
      else if (!/^(?:ENOENT|ENOTDIR)$/.test(error.code)) problems.push(label(entry) + ' (' + error.code + ')');
    }
  };
  for (const dir of roots) visit(path.resolve(dir), true);
  return [...found.values()].sort((a, b) => b.mtime - a.mtime);
}

// ── Report ───────────────────────────────────────────────────────────────────

const HARNESS_BLOCKS = /<(system-reminder|system|thread_context|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|task-notification|cross-session-message|agent-message|local-command-[a-z]+|command-[a-z]+|environment_context|user_instructions|INSTRUCTIONS)\b/;
const OTHERS_WORDS = /<(quoted_message|pasted_content)\b/;

function withoutBlocks(text, opening) {
  const kept = [];
  for (let rest = text; ;) {
    const block = rest.match(opening);
    if (!block) return [...kept, rest].join(' ').trim();
    kept.push(rest.slice(0, block.index));
    const close = rest.indexOf('</' + block[1], block.index);
    const end = close < 0 ? -1 : rest.indexOf('>', close);
    rest = end < 0 ? '' : rest.slice(end + 1);
  }
}

/**
 * What a person wrote to the agent. NanoClaw relays people as <message> envelopes, so there nothing else is theirs, nor is
 * an envelope from a bot, the system or an agent. The rule is addressedEnvelopes in plugins/orchestrate's dispatch-lib.mjs,
 * and stricter: an envelope with no sender id came from a program, and earlier turns of a thread precede [Latest message].
 */
function personsWords({ said, cwd, relayed }) {
  const text = withoutBlocks(said, HARNESS_BLOCKS).replace(/<\/?USER_REQUEST>/g, '\n');
  const [before, ...envelopes] = text.split(/<message\b(?=[^<>]{0,2000}\bsender=)/);
  if (!envelopes.length && !relayed && !('NANOCLAW_ASSISTANT_NAME' in process.env) && !cwd?.startsWith('/workspace/')) return before;
  return envelopes
    .map((envelope) => envelope.split('</message>')[0].match(/^([^>]*)>([^]*)$/) ?? [])
    .filter(([, sender = '']) => /\bsender_id="(?!system")/.test(sender) && !/\bsender_is_bot="true"|\bfrom="unknown:agent:/.test(sender))
    .map(([, , body]) => body.replace(/<quoted_message\b[^]*?<\/quoted_message>/g, (quote) => quote.replaceAll('[Latest message]\n', '')).split('[Latest message]\n').at(-1).replace(/&(lt|gt|quot|amp);/g, (_, name) => ({ lt: '<', gt: '>', quot: '"', amp: '&' })[name]))
    .join('\n');
}

const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

function options(argv) {
  const { values } = parseArgs({ args: argv, options: {
    since: { type: 'string', default: '14d' }, until: { type: 'string' }, cwd: { type: 'string', multiple: true, default: [] }, session: { type: 'string' },
    root: { type: 'string', multiple: true, default: [] }, rows: { type: 'string', default: '80' }, 'max-files': { type: 'string', default: '500' }, 'max-file-mb': { type: 'string', default: '256' },
  } });
  const until = values.until ? Date.parse(values.until) : Date.now();
  const days = values.since.match(/^(\d+)d$/)?.[1];
  const parsed = { ...values, cwd: values.cwd.map((dir) => dir.replace(/\/*$/, '/')), until, since: days ? until - days * 864e5 : Date.parse(values.since), rows: Number(values.rows), maxFiles: Number(values['max-files']), maxBytes: Number(values['max-file-mb']) * 2 ** 20 };
  if (!(parsed.since < until)) throw new Error('--since and --until need times, the first before the second');
  if (!values.cwd.every(path.isAbsolute)) throw new Error('--cwd needs a full path');
  if (![parsed.rows, parsed.maxFiles, parsed.maxBytes].every((limit) => limit >= 1 && Number.isFinite(limit))) throw new Error('--rows, --max-files and --max-file-mb need a number above zero');
  return parsed;
}

const SESSION_ID = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|ses_[0-9a-f]{8,12}[0-9A-Za-z]{14})$/;

/** Adds one file's events to the totals. */
function collect(events, harness, names, opts, totals) {
  for (const event of events) {
    const id = String(event.session);
    const session = harness + ':' + (SESSION_ID.test(id) ? id.slice(-12) : mentionsCredential(id) ? '(withheld)' : label(id));
    if (opts.session && !id.includes(opts.session)) continue;
    const folder = label(event.cwd || 'not recorded');
    const kept = !opts.cwd.length || opts.cwd.some((dir) => (event.cwd + '/').startsWith(dir));
    const folders = kept ? totals.folders : totals.leftOut;
    folders.set(folder, (folders.get(folder) ?? new Set()).add(session));
    if (!kept || (event.said !== undefined && event.sub) || totals.seen.has(harness + event.key)) continue;
    totals.seen.add(harness + event.key);
    const time = Date.parse(event.at);
    if (event.said !== undefined) {
      const message = personsWords(event);
      const own = withoutBlocks(message, OTHERS_WORDS);
      if (own) totals.said.push({ time, session, folder, shown: excerpt(message, own) });
      continue;
    }
    const name = names.get((event.call ?? event.failed).id) ?? 'unknown call';
    const group = totals.calls.get(name) ?? totals.calls.set(name, { name, calls: 0, failed: 0, sessions: new Set(), failedIn: new Set(), kinds: new Map() }).get(name);
    if (event.call) {
      group.calls++;
      group.sessions.add(session);
      continue;
    }
    group.failed++;
    group.failedIn.add(session);
    const kind = failureKind(event.failed.text);
    group.kinds.set(kind, (group.kinds.get(kind) ?? 0) + 1);
  }
}

async function main(argv) {
  const problems = [];
  const opts = { ...options(argv), problems };
  const list = (title, rows, show) => {
    console.log('\n## ' + title + ': ' + rows.length + (rows.length > opts.rows ? ', first ' + opts.rows + ' shown' : ''));
    for (const row of rows.slice(0, opts.rows)) console.log('- ' + show(row));
  };
  const files = findSessions(opts.root.length ? opts.root : defaultRoots(process.env, os.homedir(), problems), opts.since, problems);
  const totals = { said: [], calls: new Map(), folders: new Map(), leftOut: new Map(), seen: new Set() };
  console.log('# Agent sessions, ' + new Date(opts.since).toISOString() + ' to ' + new Date(opts.until).toISOString() + '\n');

  for (const [harness, reader] of Object.entries({ claude, codex, opencode, agy })) {
    const mine = files.filter((file) => file.harness === harness);
    const stats = { read: 0, large: 0, broken: 0, bad: 0, undated: 0, unknown: 0 };
    for (const { file, size } of mine.slice(0, opts.maxFiles)) {
      const badBefore = stats.bad;
      try {
        if (size > opts.maxBytes) throw new RangeError('too large');
        const events = [];
        const names = new Map();
        for await (const event of reader(file, stats, opts)) {
          const time = Date.parse(event.at);
          if (Number.isNaN(time)) stats.undated++;
          if (event.call) names.set(event.call.id, label(event.call.command ? signature(event.call.command) : event.call.tool ?? ''));
          if (time >= opts.since && time < opts.until) events.push(event);
        }
        collect(events, harness, names, opts, totals);
        stats.read++;
        if (stats.bad > badBefore) problems.push(label(file) + ' (' + count(stats.bad - badBefore, 'bad line') + ', the rest was read)');
      } catch (error) {
        stats[error instanceof RangeError ? 'large' : 'broken']++;
        problems.push(label(file) + ' (' + (error instanceof RangeError ? 'too large' : error.code ?? error.name) + ')');
      }
    }
    console.log(harness + ': ' + (mine.length ? count(mine.length, 'file') + ' in the window, ' + stats.read + ' read, ' + Math.max(0, mine.length - opts.maxFiles) + ' over the file limit, ' + stats.large + ' too large, ' + stats.broken + ' unreadable, ' + count(stats.bad, 'bad line') + ', ' + count(stats.undated, 'undated record') + (stats.unknown ? ', ' + stats.unknown + ' with no record of who started them, counted as started by an agent' : '') : 'no session files found'));
  }

  const bySessions = ([, a], [, b]) => b.size - a.size;
  const folder = ([name, sessions]) => name + ': ' + count(sessions.size, 'session');
  const calls = [...totals.calls.values()];
  if (problems.length) list('Not read in full', problems, String);
  list('Folders', [...totals.folders].sort(bySessions), folder);
  if (totals.leftOut.size) list('Folders left out by --cwd', [...totals.leftOut].sort(bySessions), folder);
  list('User messages', totals.said.sort((a, b) => b.time - a.time), (row) =>
    new Date(row.time).toISOString().slice(0, 16) + 'Z ' + row.session + ' ' + row.folder + ' ' + (row.shown === null ? '(withheld)' : '"' + row.shown + '"'));
  list('Failing calls', calls.filter((row) => row.failed).sort((a, b) => b.failedIn.size - a.failedIn.size || b.failed - a.failed), (row) =>
    row.name + ': failed ' + row.failed + ' of ' + row.calls + ', ' + count(row.failedIn.size, 'session') + ' (' + [...row.kinds].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([kind, n]) => kind + ' ' + n).join(', ') + ')');
  list('Same subcommand or script in several sessions', calls.filter((row) => row.sessions.size > 1 && row.name.includes(' ')).sort((a, b) => b.sessions.size - a.sessions.size), (row) =>
    row.name + ': ' + row.sessions.size + ' sessions, ' + row.calls + ' calls');
  console.log('\nUser messages withheld, because they mention a credential or hold no plain prose: ' + withheld);
}

main(process.argv.slice(2)).catch((error) => {
  console.error('read-sessions: ' + (error.code?.startsWith('ERR_PARSE_ARGS') || /^--/.test(error.message) ? error.message : error.name));
  process.exitCode = 2;
});
