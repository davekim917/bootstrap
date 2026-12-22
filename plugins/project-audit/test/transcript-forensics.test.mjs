import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REFS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../skills/project-audit/references');
const FORENSICS = path.join(REFS, 'forensics.sh');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-audit-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const HOME = path.join(root, 'home');
const REPO = path.join(root, 'repo');
const CLONE = path.join(root, 'clone');
const OTHER = path.join(root, 'other');
const GONE = path.join(root, 'deleted-worktree');
const env = { PATH: process.env.PATH, HOME, TMPDIR: path.join(root, 'tmp'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
for (const dir of [HOME, env.TMPDIR, REPO, CLONE, OTHER]) fs.mkdirSync(dir);
for (const [dir, remote] of [[REPO, 'https://git.example.com/acme/app.git'], [CLONE, 'git@git.example.com:acme/app'], [OTHER, 'https://git.example.com/acme/other.git']]) {
  execFileSync('git', ['init', '-q', dir], { env });
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', remote], { env });
}

const S = 'FAKEVALUE';
const long = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
const join = (...parts) => parts.join('');

function jq(filter, input) {
  const run = spawnSync('jq', ['-L', REFS, '-c', `include "redact"; ${filter}`], { input: JSON.stringify(input), encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

const secrets = {
  'double-quoted value with a space': `password="${S} violet" next`,
  'YAML-style quoted value with spaces': `password: "${S} horse battery staple" next`,
  'unquoted value with @ , and ;': `PASSWORD=a@b,${S};tail next`,
  'escaped quote inside a quoted value': `password="ab\\"cd ${S}" next`,
  'single-quoted value': `secret='two ${S}' next`,
  'unclosed quote': `password="${S} line one\nline two ${S}`,
  'typed assignment': `password: str = "x ${S}" next`,
  'YAML block value': `password: |\n  ${S}\n  more ${S}\nnext: 1`,
  'escaped JSON': `curl -d "{\\"password\\":\\"${S}\\",\\"api_key\\":\\"${S}\\"}" next`,
  'doubly escaped JSON': `"{\\\\\\"token\\\\\\":\\\\\\"${S} b\\\\\\"}" next`,
  '--password': `tool --password ${S} next`,
  '--token on a continued line': `tool --token \\\n  ${S} next`,
  '--api-key': `tool --api-key ${S} next`,
  '--secret quoted': `tool --secret 'a ${S}' next`,
  '--password=': `tool --password=${S} next`,
  'curl -u': `curl -u user:${S} next`,
  'curl -u quoted': `curl -su "user:a ${S}" next`,
  'Cookie=': `Cookie=session=${S}`,
  'Cookie header': `Cookie: a=1; session=${S}`,
  'Set-Cookie header': `Set-Cookie: session=${S}; Path=/`,
  'Authorization header': `Authorization: Basic ${S}`,
  'URL with an empty username': `redis://:${S}@db.example.com:6379 next`,
  'URL password containing @': `postgres://u:p@${S}@db.example.com/x next`,
  'DB_PWD': `DB_PWD=${S} next`,
  PASS: `PASS=${S} next`,
  PWD: `PWD=${S} next`,
  credentials: `credentials=${S} next`,
  credential: `credential=${S} next`,
  'shell quote splice': `password='a'\\''b ${S}' next`,
  'list value': `passwords: ["a", "b ${S}"]`,
  'call default': `DB_PASSWORD = os.getenv('DB_PASSWORD', '${S}')`,
  'command substitution': `PASSWORD=$(echo ${S})`,
  'XML element': `<password>a ${S}</password> next`,
  'storage connection string': `AccountName=x;AccountKey=${S}== next`,
  'docker login -p': `docker login -u bob -p ${S} next`,
  netrc: `machine h login bob password ${S} next`,
  'prose password': `my password is ${S} next`,
  'GitLab token': join('gl', 'pat-', S, long, ' next'),
  'npm token': join('np', 'm_', S, long, ' next'),
  'Hugging Face token': join('h', 'f_', S, long, ' next'),
  'Google client secret': join('GOC', 'SPX-', S, long, ' next'),
  'Google access token': join('ya', '29.', S, long, ' next'),
  'Slack app token': join('xa', 'pp-1-', S, long, ' next'),
  'Slack bot token': join('xo', 'xb-1-', S, long, ' next'),
  'Slack webhook': join('https://hooks.', 'slack.com/services/T0/B0/', S, ' next'),
  'sk- key': join('s', 'k-', S, long, ' next'),
  'GitHub classic token': join('gh', 'p_', S, long, ' next'),
  'GitHub OAuth token': join('gh', 'o_', S, long, ' next'),
  'GitHub fine-grained token': join('github', '_pat_', S, long, ' next'),
  'AWS access key': { text: join('AK', 'IAFAKEFAKEFAKEFAKE next'), leak: 'FAKEFAKE' },
  'Bearer token': `Bearer ${S}${long} next`,
  'PEM private key': join('-----BEGIN RSA PRIVATE', ` KEY-----\n${S}\n-----END RSA PRIVATE KEY----- next`),
  'PGP private key block': join('-----BEGIN PGP PRIVATE', ` KEY BLOCK-----\n${S}\n-----END PGP PRIVATE KEY BLOCK----- next`),
  'truncated private key': join('-----BEGIN PRIVATE', ` KEY-----\n${S}\n${S}`),
};

for (const [name, row] of Object.entries(secrets)) {
  test(`redacts: ${name}`, () => {
    const { text, leak } = typeof row === 'string' ? { text: row, leak: S } : row;
    const out = jq('redact', text);
    assert.ok(text.includes(leak));
    assert.ok(!out.includes(leak), out);
    assert.match(out, /\[REDACTED:[a-z-]+\]/);
    if (text.endsWith(' next')) assert.ok(out.endsWith(' next'), `redaction ran past the value: ${out}`);
  });
}

test('ordinary text survives redaction', () => {
  for (const text of [
    'tests pass; the token limit was hit',
    'git clone git@github.com:acme/app.git',
    'python -u script.py && npm run task-with-a-long-name-here',
    'session 01a27fc6-67aa-7bbb-8ccc-0123456789ab in src/pages/index.ts',
    'https://unpkg.com/@scope/pkg@1.2.3/file',
  ]) assert.equal(jq('redact', text), text);
});

test('excerpts drop pasted, code, env and heredoc blocks, and are withheld when a credential may remain', () => {
  const user = jq('safe_excerpt("user"; 300)', `fix this\n<pasted_content id="1">\n${S}\n</pasted_content>\n\`\`\`\n${S}\n\`\`\`\nFOO=${S}\nthanks`);
  assert.equal(user.text, 'fix this ⏎ [pasted block omitted] ⏎ [code block omitted] ⏎ [env line omitted] ⏎ thanks');
  assert.equal(jq('safe_excerpt("command"; 300)', `cat > x <<'EOF'\n${S}\nEOF\nls`).text, 'cat > x [heredoc omitted] ⏎ ls');
  assert.deepEqual(jq('safe_excerpt("command"; 300)', `echo ${S} | docker login --password-stdin`), { withheld: 'possible-unredacted-credential' });
  assert.deepEqual(jq('safe_excerpt("user"; 300)', Array(30).fill(S).join('\n')), { withheld: 'large-inline-block' });
});

// Window: [2026-01-02T00:00:00Z, 2026-01-03T00:00:00Z)
const IN = '2026-01-02T10:00:00.000Z';
const OUT = '2026-01-01T10:00:00.000Z';
let uid = 0;
const claudeUser = (text, extra = {}) => ({ type: 'user', uuid: `u${++uid}`, sessionId: 'c1', timestamp: IN, cwd: REPO, message: { role: 'user', content: text }, ...extra });
const meta = (id, extra = {}) => ({ type: 'session_meta', timestamp: IN, payload: { id, session_id: id, cwd: REPO, source: 'cli', ...extra } });
const event = (text, timestamp = IN) => ({ type: 'event_msg', timestamp, payload: { type: 'user_message', message: text } });
const item = (text, timestamp = IN) => ({ type: 'response_item', timestamp, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
const call = (id, cmd, timestamp = IN) => ({ type: 'response_item', timestamp, payload: { type: 'function_call', name: 'shell', call_id: id, arguments: JSON.stringify({ command: ['npm', 'test', '--', cmd] }) } });
const output = (id, text, timestamp = IN) => ({ type: 'response_item', timestamp, payload: { type: 'function_call_output', call_id: id, output: text } });

function write(file, records) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}\n`);
}
const claudeFile = (name) => path.join(HOME, '.claude/projects/slug', `${name}.jsonl`);
const codexFile = (id) => path.join(HOME, '.codex/sessions/2026/01/02', `rollout-2026-01-02T00-00-00-${id}.jsonl`);

let lib;
function forensics(args, extraEnv = {}) {
  const run = spawnSync('bash', ['-c', `. "$LIB" && forensics ${args}`], { env: { ...env, LIB: lib, ...extraEnv }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}
function setup() {
  const run = spawnSync('bash', [FORENSICS, 'setup', REPO, '2026-01-02T00:00:00Z', '2026-01-03T00:00:00Z'], { env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  lib = run.stdout.trim();
}
function extracted(harness) {
  setup();
  forensics(`discover ${harness}`);
  const report = forensics(`extract ${harness}`);
  const read = (name) => fs.readFileSync(path.join(path.dirname(lib), `${harness}-${name}`), 'utf8').split('\n').filter(Boolean);
  return { report, events: read('events').map((l) => JSON.parse(l)), coverage: read('coverage').map((l) => JSON.parse(l)), read };
}
const users = (events, s) => events.filter((e) => e.kind === 'user' && (!s || e.s === s)).map((e) => e.excerpt);

test('commands refuse to run without a window', () => {
  const run = spawnSync('bash', [FORENSICS, 'extract', 'claude'], { env, encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /source lib\.sh first/);
});

test('Claude: window, offsets, per-record scope, harness records, malformed lines and tool errors', () => {
  write(claudeFile('c1'), [
    claudeUser('lower bound', { timestamp: '2026-01-02T00:00:00Z' }),
    claudeUser('100 ms after the lower bound', { timestamp: '2026-01-02T00:00:00.100Z' }),
    claudeUser('just before the lower bound', { timestamp: '2026-01-01T23:59:59.900Z' }),
    claudeUser('last instant', { timestamp: '2026-01-02T23:59:59.999Z' }),
    claudeUser('after the upper bound', { timestamp: '2026-01-03T00:00:00.900Z' }),
    claudeUser('plus five inside', { timestamp: '2026-01-03T04:59:59.5+05:00' }),
    claudeUser('plus five before', { timestamp: '2026-01-02T04:59:59.5+05:00' }),
    claudeUser('minus five inside', { timestamp: '2026-01-01T19:00:00.5-05:00' }),
    claudeUser('minus five after', { timestamp: '2026-01-02T19:00:00.5-05:00' }),
    claudeUser('no usable timestamp', { timestamp: '2026-01-02 10:00' }),
    claudeUser('turn in another directory', { cwd: OTHER }),
    claudeUser('subdirectory turn', { cwd: path.join(REPO, 'src') }),
    claudeUser('sibling prefix directory', { cwd: `${REPO}-old` }),
    claudeUser('<task-notification>done</task-notification>'),
    claudeUser('peer message', { origin: { kind: 'peer' } }),
    claudeUser('meta', { isMeta: true }),
    claudeUser('sidechain prompt', { isSidechain: true }),
    '{"type":"user","cwd":',
    'not json',
    { type: 'assistant', uuid: 'a1', sessionId: 'c1', timestamp: IN, cwd: REPO, message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: `tool --token ${S}` } }] } },
    { type: 'user', uuid: 'r1', sessionId: 'c1', timestamp: IN, cwd: REPO, message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: `Exit code 1\nfailed with password="${S} x"` }] } },
  ]);
  write(claudeFile('unrelated'), [claudeUser('unrelated project', { cwd: OTHER })]);
  write(claudeFile('no-cwd'), [{ type: 'summary' }]);

  const { report, events, coverage, read } = extracted('claude');
  assert.deepEqual(users(events).sort(), ['100 ms after the lower bound', 'last instant', 'lower bound', 'minus five inside', 'plus five inside', 'subdirectory turn']);
  assert.equal(events.find((e) => e.kind === 'tool_call').excerpt, 'tool --token [REDACTED:secret]');
  assert.deepEqual(events.filter((e) => e.kind === 'tool_error').map((e) => [e.tool, e.excerpt]), [['Bash', 'Exit code 1 ⏎ failed with password=[REDACTED:secret]']]);
  assert.equal(coverage.length, 1);
  assert.deepEqual([coverage[0].malformed, coverage[0].untimed, coverage[0].other_cwd], [2, 1, 2]);
  assert.match(report, /malformed lines 2 /);
  assert.deepEqual(read('no-cwd'), [claudeFile('no-cwd')]);
  assert.ok(read('unmatched-cwds').some((l) => l.endsWith(OTHER)));
});

test('a file over the cap is reported by date and name', () => {
  setup();
  const report = forensics('discover claude', { MAX_BYTES: '10' });
  assert.match(report, new RegExp(`\\d{4}-\\d\\d-\\d\\dT[^\\n]*bytes\\t${claudeFile('c1')}`));
});

test('Codex: clones, sub-agents, in-window fallback, arguments and failures', () => {
  write(codexFile('old-event'), [meta('old-event', { cwd: CLONE }), event('historical event', OUT), item('historical event', OUT), item('in-window fallback'), item('<environment_context>x</environment_context>')]);
  write(codexFile('both'), [meta('both', { cwd: GONE, git: { repository_url: 'https://git.example.com/acme/app' } }), event('typed once'), item('typed once')]);
  write(codexFile('sub-source'), [meta('sub-source', { source: { subagent: { other: 'guardian' } } }), item('sub-agent prompt')]);
  write(codexFile('sub-parent'), [meta('sub-parent', { session_id: 'both' }), item('sub-agent prompt')]);
  write(codexFile('moved'), [meta('moved'), event('before the move'), { type: 'turn_context', timestamp: IN, payload: { cwd: OTHER } }, event('after the move')]);
  write(codexFile('retry'), [
    meta('retry'),
    ...[1, 2, 3].flatMap((n) => [call(`x${n}`, `--seed=${n} --token ${S}`), output(`x${n}`, `Exit code: 1\nWall time: 0.1 seconds\nOutput:\nfailed token=${S}`)]),
    call('ok', 'fine'),
    output('ok', 'Exit code: 0\nOutput:\nExit code: 1 appears in this log'),
  ]);

  const { report, events } = extracted('codex');
  assert.deepEqual(users(events, 'old-event'), ['in-window fallback']);
  assert.deepEqual(users(events, 'both'), ['typed once']);
  assert.deepEqual(users(events, 'moved'), ['before the move']);
  assert.ok(!events.some((e) => e.s.startsWith('sub-')));
  assert.match(report, /2 sub-agent rollouts skipped/);
  assert.deepEqual(events.filter((e) => e.kind === 'tool_error').map((e) => [e.tool, e.status]), Array(3).fill(['shell', 'exit 1']));
  assert.match(forensics('retries'), /^3 calls, 3 failures\tcodex:retry .*npm test -- --seed=1 --token \[REDACTED:secret\]/);
  assert.ok(!JSON.stringify(events).includes(S));
});

test('prompt history is windowed, scoped to the project and redacted', () => {
  const at = Date.parse(IN);
  write(path.join(HOME, '.claude/history.jsonl'), [
    { display: `use --token ${S} now`, project: REPO, sessionId: 'c1', timestamp: at, pastedContents: { 1: { content: S } } },
    { display: 'other project', project: OTHER, sessionId: 'c2', timestamp: at },
    { display: 'too old', project: REPO, sessionId: 'c1', timestamp: Date.parse(OUT) },
  ]);
  write(path.join(HOME, '.codex/history.jsonl'), [
    { session_id: 'both', ts: at / 1000, text: 'codex prompt' },
    { session_id: 'elsewhere', ts: at / 1000, text: 'other session' },
  ]);
  extracted('claude');
  assert.equal(forensics('history claude'), 'claude:c1 2026-01-02T10:00:00Z [other] use --token [REDACTED:secret] now\n');
  extracted('codex');
  assert.equal(forensics('history codex'), 'codex:both 2026-01-02T10:00:00Z [other] codex prompt\n');
});

test('every bash block in the references parses', () => {
  for (const name of fs.readdirSync(REFS).filter((f) => f.endsWith('.md'))) {
    for (const [, block] of fs.readFileSync(path.join(REFS, name), 'utf8').matchAll(/```bash\n([\s\S]*?)```/g)) {
      const run = spawnSync('bash', ['-n'], { input: block, encoding: 'utf8', env });
      assert.equal(run.status, 0, `${name}: ${run.stderr}\n${block}`);
    }
  }
});
