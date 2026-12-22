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
  'Cookie header with several pairs': `Cookie: a=${S}1; b=${S}2; c=${S}3`,
  'Cookie= with several pairs': `Cookie=a=${S}1; b=${S}2; c=${S}3`,
  'Set-Cookie header with several pairs': `Set-Cookie: a=${S}1; Path=/; b=${S}2`,
  'quoted Cookie header argument': `curl -H 'Cookie: a=${S}1; b=${S}2' https://example.com`,
  'curl --cookie quoted': `curl --cookie "a=${S}1; b=${S}2" next`,
  'curl --cookie unquoted': `curl --cookie a=${S}1; b=${S}2 next`,
  'curl -b quoted': `curl -b 'a=${S}1; b=${S}2' next`,
  'curl -b after a quoted header containing a semicolon': `curl -H 'Accept: text/html; q=0.9' -b session=${S} https://example.com`,
  '--password with a flag-shaped value': `tool --password --x${S} next`,
  'password value starting with a dash and a credential word': `tool --password -token${S} next`,
  'redis-cli -a after --no-auth-warning': `redis-cli --no-auth-warning -a ${S}`,
  'mysql -p after --no-auth': `mysql --no-auth -p ${S}`,
  'curl -b on a continued line': `curl -H \"a\" \\\n  -b session=${S} https://example.com`,
  'curl -b after a quoted header containing a pipe': `curl -H 'a|b' -b session=${S} https://example.com`,
  'cookie as a call argument': `headers.set("Cookie", "a=${S}1; b=${S}2")`,
  'cookie object over several lines': `cookies = {\n  "a": "${S}1",\n  "b": "${S}2"\n}`,
  'prose cookie': `the cookie is a=${S}1; b=${S}2 next`,
  '--password multiword double-quoted': `tool --password "orange ${S}" next`,
  '--token multiword single-quoted': `tool --token 'a ${S}' next`,
  'curl -u multiword double-quoted': `curl -u "user:my ${S}" next`,
  'redis-cli -a': `redis-cli -h cache -a ${S} next`,
  'redis-cli -a quoted': `redis-cli -a "a ${S}" next`,
  '?key= in a URL': `https://maps.example.com/v1?key=${S} next`,
  '&key= in a URL': `https://maps.example.com/v1?q=a&key=${S}&z=1 next`,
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
  'private key cut off at the start': join(`${S}\n${S}\n-----END PRIVATE`, ' KEY----- next'),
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

test('a credential-like flag without a value does not hide the credential flag after it', () => {
  assert.ok(!jq('redact', 'curl --anyauth -u bob:' + S).includes(S));
  for (const text of [
    'curl --anyauth --user bob:' + S,
    'curl --anyauth -s --user bob:' + S,
    'curl --proxy-anyauth --proxy-user bob:' + S,
    'tool --no-auth --token ' + S,
    'tool --no-auth -v --token ' + S,
    'tool --no-auth -password ' + S,
    'keytool -storepasswd -storepass ' + S,
    'deploy --skip-auth --api-key ' + S,
    'tool --password -fakeu next',
    'tool --password -b-' + S + ' next',
    'curl --cookie "a=' + S + '1; b=' + S + '2" \\\n  -b session=' + S + '3 https://example.com',
    'curl --cookie a=' + S + '1; b=' + S + '2 \\\n  -b session=' + S + '3 https://example.com',
    "bash -c 'curl -b session=" + S + " https://example.com'",
    "Don't run tool --token " + S + ", and don't leak",
    "the users' tool --token " + S + " failed",
    'docker exec db mysql -uroot -p' + S,
    'kubectl exec pod -- redis-cli -a ' + S + ' ping',
    'ssh host mysql -p' + S,
    'timeout 10 curl -b session=' + S + ' https://example.com',
    'sudo -u app curl -b session=' + S + ' https://example.com',
    '2026-01-02T10:00:00Z redis-cli -a ' + S + ' ping',
    'X=$(curl -b session=' + S + ' https://example.com)',
    '(curl -b session=' + S + ' https://example.com)',
    'tool --token $(printf ' + S + ')',
    JSON.stringify({ command: "curl -u bob:" + S + " https://example.com" }),
    JSON.stringify({ cmd: "tool --token " + S, other: 42 }),
    '("tool --token ' + S + '")',
    '"tool --token ' + S + '".',
    'echo "hi --token ' + S,
    'tool --with-credentials --token ' + S,
    'tool --require-auth --token ' + S,
    'tool --show-secrets --password ' + S,
    'tool --password --token ' + S,
    'tool --require-auth --user bob:' + S,
    'tool --password-stdin -u bob:' + S,
    'tool --notion-token ' + S,
    'tool --node-auth-token ' + S,
    'tool --user-token ' + S,
    'tool --user-password ' + S,
    'tool --user-api-key ' + S,
    'tool --use-token ' + S,
    'tool --with-api-key ' + S,
    'mysql -p' + S + 'u -h db',
    'redis-cli -a' + S + 'u ping',
    'bash -c "curl -H \'x: y\' -b session=' + S + ' https://example.com"',
    "bash -c 'curl -u \"bob:" + S + "\" https://example.com'",
    JSON.stringify({ cmd: "curl -H 'x: y' -b session=" + S + " https://example.com" }),
    'bash -c "echo $(date); curl -b session=' + S + ' https://example.com"',
    JSON.stringify({ cmd: 'curl -b "a=1; ' + S + '" https://example.com' }),
    'run `tool --token ' + S + '` now',
  ]) {
    const out = jq('redact', text);
    assert.ok(!out.includes(S), out);
    assert.ok(!out.includes('-fakeu'), out);
    if (text.endsWith(' next')) assert.ok(out.endsWith(' next'), out);
  }
  const argv = jq('include "forensics"; {command: ["tool", "--password", "--foo=x --bar ' + S + '"]} | call_text | redact', null);
  assert.ok(!String(argv).includes(S), String(argv));
});

test('ordinary text survives redaction', () => {
  for (const text of [
    'tests pass; the token limit was hit',
    'git clone git@github.com:acme/app.git',
    'python -u script.py && npm run task-with-a-long-name-here',
    'session 01a27fc6-67aa-7bbb-8ccc-0123456789ab in src/pages/index.ts',
    'https://unpkg.com/@scope/pkg@1.2.3/file',
    'accept the cookie banner, then run redis-cli -h cache ping',
    'https://example.com/list?sort=key&monkey=1',
    'curl https://example.com && git checkout -b feature',
    'curl https://example.com | git checkout -b feature',
    'curl https://example.com; git checkout -b feature',
  ]) assert.equal(jq('redact', text), text);
});

test('redacts CLI secrets across URLs, ampersands, line breaks, apostrophes, auth flags and argv arrays', () => {
  for (const text of [
    `curl https://example.com/login -b session=${S}`,
    `curl https://example.com/login -b session=${S} && git checkout -b feat`,
    `curl -s https://example.com/api?a=1&b=2 -b session=${S}`,
    `curl 2>&1 -b session=${S} https://example.com`,
    `tool --token\n  ${S}`,
    `tool --token abc'def ${S}' next`,
    `tool --digest-auth bob:${S}`,
    `tool --basic-auth bob:${S}`,
    JSON.stringify(['curl', '-u', `bob:${S}`]),
    JSON.stringify(['tool', '--token', S]),
    `tool --token $(echo $(cat x) ${S}) next`,
    `{\\"cmd\\": \\"tool --token \\\\"a ${S}\\\\\\"\\"}`,
  ]) {
    const out = jq('redact', text);
    assert.ok(!out.includes(S), out);
  }
  for (const text of ['curl https://example.com/login -b session=' + S + ' && git checkout -b feat', 'curl https://example.com/login & git checkout -b feat']) {
    assert.ok(jq('redact', text).endsWith('git checkout -b feat'), text);
  }
  assert.equal(jq('redact', 'tool --token\nnext prose'), 'tool --token\nnext prose');
});

// Codex logs argv as an array. Joined with bare spaces, only the first word of a value would be redacted.
const argvSecrets = {
  '--password': [['tool', '--password', `orange ${S}`, 'next'], 'tool --password [REDACTED:secret] next'],
  '--password with quotes inside': [['tool', '--password', `it's "orange" ${S}`, 'next'], 'tool --password [REDACTED:secret] next'],
  '--token=': [['tool', `--token=a ${S}`, 'next'], 'tool --token=[REDACTED:secret] next'],
  '--password= holding a flag': [['tool', `--password=a --b ${S}`, 'next'], 'tool --password=[REDACTED:secret] next'],
  'environment assignment': [['env', `DB_PASSWORD=a ${S}`, 'next'], 'env DB_PASSWORD=[REDACTED:secret] next'],
  'curl -u': [['curl', '-u', `user:my ${S}`, 'next'], 'curl -u [REDACTED:user-credentials] next'],
  'curl --cookie': [['curl', '--cookie', `a=${S}; b=${S}`, 'next'], 'curl --cookie [REDACTED:cookie] next'],
  'mysql -p': [['mysql', `-pa ${S}`, 'next'], 'mysql -p [REDACTED:secret] next'],
  'redis-cli -a': [['redis-cli', '-a', `a ${S}`, 'next'], 'redis-cli -a [REDACTED:secret] next'],
  'shell script': [['bash', '-lc', `tool --password "a ${S}" next`], 'bash -lc tool --password [REDACTED:secret] next'],
  'shell script curl -b': [['bash', '-lc', `curl -b session=${S} https://example.com`], 'bash -lc curl -b [REDACTED:cookie] https://example.com'],
  'shell script redis-cli -a': [['bash', '-lc', `redis-cli -a ${S} ping`], 'bash -lc redis-cli -a [REDACTED:secret] ping'],
  'value with shell separator': [['tool', '--token', `abc&${S}`, 'next'], 'tool --token [REDACTED:secret] next'],
};
for (const [name, [argv, expected]] of Object.entries(argvSecrets)) {
  test(`redacts a multiword argv value: ${name}`, () => {
    const run = spawnSync('jq', ['-L', REFS, '-r', 'include "redact"; include "forensics"; call_text | safe_excerpt("command"; 300) | .text'], { input: JSON.stringify({ command: argv }), encoding: 'utf8', env });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, `${expected}\n`);
  });
}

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
  assert.match(forensics('retries'), /^3 calls, 3 failures\tcodex:retry .*npm test -- --seed="1 --token \[REDACTED:secret\]/);
  assert.ok(!JSON.stringify(events).includes(S));
});

test('Codex: empty, image-only and null tool outputs keep the rest of the session', () => {
  const image = [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA' }];
  write(codexFile('empty-output'), [
    meta('empty-output'),
    ...['', [], image, null].flatMap((value, n) => [call(`e${n}`, 'x'), output(`e${n}`, value)]),
    call('bad', 'x'),
    output('bad', [...image, { type: 'input_text', text: 'Exit code: 2\nOutput:\nboom' }]),
    event('no, use the other file'),
  ]);
  const { report, events } = extracted('codex');
  assert.match(report, / 0 failed to parse/);
  assert.deepEqual(users(events, 'empty-output'), ['no, use the other file']);
  assert.deepEqual(events.filter((e) => e.s === 'empty-output' && e.kind === 'tool_error').map((e) => e.status), ['exit 2']);
});

test('Codex: a turn logged only as a fallback item survives beside logged events', () => {
  const at = (time) => `2026-01-02T${time}Z`;
  write(codexFile('mixed-tiers'), [
    meta('mixed-tiers'),
    item('only a fallback', at('10:00:00.000')),
    event('both shapes', at('10:01:00.010')),
    item('both shapes\n', at('10:01:00.000')),
    event('continue', at('10:02:00.000')),
    item('continue', at('10:02:00.050')),
    item('continue', at('10:09:00.000')),
    ...['user_action', 'turn_aborted', 'codex_internal_context', 'multi_agent_mode'].map((tag) => item(`<${tag}>\ninjected\n</${tag}>`, at('10:10:00.000'))),
  ]);
  const { events } = extracted('codex');
  assert.deepEqual(events.filter((e) => e.s === 'mixed-tiers').map((e) => [e.ts, e.excerpt]), [
    [at('10:00:00.000'), 'only a fallback'],
    [at('10:01:00.010'), 'both shapes'],
    [at('10:02:00.000'), 'continue'],
    [at('10:09:00.000'), 'continue'],
  ]);
});

test('withheld excerpts are counted, and none are reported when nothing is withheld', () => {
  write(codexFile('nothing-withheld'), [meta('nothing-withheld'), event('plain turn')]);
  write(codexFile('one-withheld'), [meta('one-withheld'), event(Array(30).fill('line').join('\n')), event('plain turn')]);
  const { coverage } = extracted('codex');
  const withheld = (s) => coverage.find((c) => c.s === s).withheld;
  assert.equal(withheld('nothing-withheld'), 0);
  assert.equal(withheld('one-withheld'), 1);
});

test('retries attribute a failure to the call that failed, not to the latest one', () => {
  const at = (second) => `2026-01-02T11:00:${String(second).padStart(2, '0')}.000Z`;
  const run = (id, command, second) => ({ type: 'response_item', timestamp: at(second), payload: { type: 'function_call', name: 'shell', call_id: id, arguments: JSON.stringify({ command }) } });
  const failed = 'Exit code: 1\nOutput:\nfailed';
  const passed = 'Exit code: 0\nOutput:\nok';
  // A slow build fails while three healthy polls run.
  write(codexFile('polling'), [
    meta('polling'), run('build', 'make build', 1),
    run('p1', 'gh run view', 2), output('p1', passed, at(3)), run('p2', 'gh run view', 4), output('build', failed, at(5)),
    output('p2', passed, at(6)), run('p3', 'gh run view', 7), output('p3', passed, at(8)),
  ]);
  // Three real failures, the last two arriving after an unrelated call has started.
  write(codexFile('late-failures'), [
    meta('late-failures'), run('f1', 'npm run lint', 1), output('f1', failed, at(2)), run('f2', 'npm run lint', 3), run('f3', 'npm run lint', 4),
    run('other', 'ls', 5), output('f2', failed, at(6)), output('f3', failed, at(7)), output('other', passed, at(8)),
  ]);
  write(claudeFile('parallel'), [
    { type: 'assistant', uuid: 'pa', sessionId: 'parallel', timestamp: at(1), cwd: REPO, message: { content: [{ type: 'tool_use', id: 'slow', name: 'Bash', input: { command: 'make build' } }] } },
    ...[2, 3, 5].map((s) => ({ type: 'assistant', uuid: `pb${s}`, sessionId: 'parallel', timestamp: at(s), cwd: REPO, message: { content: [{ type: 'tool_use', id: `poll${s}`, name: 'Bash', input: { command: 'gh run view' } }] } })),
    { type: 'user', uuid: 'pr', sessionId: 'parallel', timestamp: at(4), cwd: REPO, message: { content: [{ type: 'tool_result', tool_use_id: 'slow', is_error: true, content: 'Exit code 2' }] } },
  ]);
  extracted('claude');
  assert.deepEqual(forensics('retries').split('\n').filter((r) => r.includes('claude:parallel')), []);
  extracted('codex');
  const rows = forensics('retries').split('\n');
  assert.deepEqual(rows.filter((r) => r.includes('codex:polling')), []);
  assert.deepEqual(rows.filter((r) => r.includes('codex:late-failures')).map((r) => r.split('\t')[0]), ['3 calls, 3 failures']);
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

test('Codex prompt history follows the session out of the project and back', () => {
  const at = (time) => `2026-01-02T${time}Z`;
  const seconds = (time) => Math.floor(Date.parse(at(time)) / 1000);
  const turn = (cwd, time) => ({ type: 'turn_context', timestamp: at(time), payload: { cwd } });
  write(codexFile('wanders'), [
    meta('wanders', {}), turn(REPO, '12:00:00.500'), event('in the project', at('12:00:00.600')),
    turn(OTHER, '12:10:00.500'), event('elsewhere', at('12:10:00.600')),
    turn(REPO, '12:20:00.500'), event('back', at('12:20:00.600')),
  ]);
  write(path.join(HOME, '.codex/history.jsonl'), [
    ['12:00:00', 'in the project'], ['12:05:00', 'still in the project'], ['12:10:00', 'first prompt elsewhere'],
    ['12:15:00', 'second prompt elsewhere'], ['12:19:55', 'prompt elsewhere just before returning'], ['12:19:58.500', 'prompt elsewhere 1.5 s before returning'], ['12:20:00', 'back in the project'],
  ].map(([time, text]) => ({ session_id: 'wanders', ts: seconds(time), text })));
  extracted('codex');
  assert.deepEqual(forensics('history codex').trim().split('\n').map((l) => l.split('] ')[1]), ['in the project', 'still in the project', 'back in the project']);
});

test('project-local logs are capped, windowed and redacted', () => {
  setup();
  const log = path.join(REPO, 'logs/agent.log');
  const inWindow = new Date('2026-01-02T12:00:00Z');
  const put = (lines, mtime = inWindow) => { write(log, lines); fs.utimesSync(log, mtime, mtime); };
  const body = (args = '', extraEnv) => forensics(`local "${log}" ${args}`, extraEnv).trim().split('\n').slice(1);

  put([
    '2026-01-01T23:59:59Z before the window', '  continuation of the old entry',
    `2026-01-02T10:00:00Z login --password "a ${S}"`, '  its continuation',
    '[INFO] 2026-01-03T00:00:00Z prefixed and after the window', 'INFO 2026-01-03T00:00:01Z prefixed too',
    '[worker-1] 2026-01-03T00:00:02Z bracketed worker prefix', 'next retry: 2026-01-02T10:00:00Z prose inside the old entry',
    'worker-1 2026-01-03T00:00:03Z bare worker prefix',
    '[INFO] [worker] 2026-01-03T00:00:04Z double bracket prefix',
    '  2026-01-03T00:00:05Z indented timestamp after window',
    'retry: 2026-01-02T10:00:00Z prose label inside old entry',
    JSON.stringify({ timestamp: IN, message: 'json entry' }),
    '[2026-01-02 05:00:00,250-05:00] offset entry',
    '2026-01-02 11:00:00 no offset',
    '2026-01-03T00:00:00Z at the upper bound',
  ]);
  const [counts, ...entries] = body();
  assert.match(counts, /^ {2}3 entries in the window, last 3 shown · 8 outside it · 1 not shown because their time has no offset/);
  assert.deepEqual(entries, [
    '2026-01-02T10:00:00Z 2026-01-02T10:00:00Z login --password [REDACTED:secret] ⏎   its continuation',
    `2026-01-02T10:00:00Z ${JSON.stringify({ timestamp: IN, message: 'json entry' })}`,
    '2026-01-02T10:00:00Z [2026-01-02 05:00:00,250-05:00] offset entry',
  ]);
  assert.equal(body('+00:00').at(-1), '2026-01-02T11:00:00Z 2026-01-02 11:00:00 no offset');

  put(['2026-01-02T10:00:00Z older than the cap', '2026-01-02T10:00:01Z newest']);
  assert.deepEqual(body('', { LOCAL_BYTES: '40' }).slice(1), ['2026-01-02T10:00:01Z 2026-01-02T10:00:01Z newest']);

  put(['no times here']);
  assert.deepEqual(body(), ["  no line times: placed only by the file's last write, so older lines may be included", 'no times here']);
  put(['no times here'], new Date('2026-01-04T00:00:00Z'));
  assert.deepEqual(body(), ['  no line times, and the file was written after the window: nothing shown']);
  put(['2026-01-02T10:00:00Z x'], new Date('2026-01-01T00:00:00Z'));
  assert.match(forensics(`local "${log}"`), /before the window; not read\n$/);
});

test('the documented disposable copy of a linked worktree has no path back to the repo', () => {
  const skill = fs.readFileSync(path.join(REFS, '../SKILL.md'), 'utf8');
  const [, recipe] = skill.match(/```bash\n([^`]*\$SCRATCH\/copy[^`]*)```/) ?? [];
  assert.ok(recipe, 'SKILL.md documents a copy recipe');
  const main = path.join(root, 'main-checkout');
  const linked = path.join(root, 'linked-worktree');
  const scratch = path.join(root, 'copy-scratch');
  fs.mkdirSync(scratch);
  const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { env, encoding: 'utf8' });
  execFileSync('git', ['init', '-q', main], { env });
  fs.writeFileSync(path.join(main, 'a.txt'), 'committed\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'one');
  git(main, 'worktree', 'add', '-q', linked);

  const copyWith = (name) => {
    const run = spawnSync('bash', ['-euo', 'pipefail', '-c', recipe], { cwd: linked, env: { ...env, SCRATCH: path.join(scratch, name) }, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return path.join(scratch, name, 'copy');
  };
  assert.equal(fs.readFileSync(path.join(copyWith('clean'), 'a.txt'), 'utf8'), 'committed\n');
  fs.writeFileSync(path.join(linked, 'a.txt'), 'uncommitted\n');
  const copy = copyWith('dirty');
  assert.deepEqual(fs.readdirSync(copy), ['a.txt']);
  assert.equal(fs.readFileSync(path.join(copy, 'a.txt'), 'utf8'), 'uncommitted\n');
  assert.notEqual(spawnSync('git', ['-C', copy, 'rev-parse', '--git-dir'], { env }).status, 0);
  assert.equal(git(linked, 'status', '--porcelain'), ' M a.txt\n');
});

// The skill text is the product here: these two rules exist nowhere else that a test could run.
test('the executable gate is unconditional and the exposure rule names the join that drops participants', () => {
  const flat = (file) => fs.readFileSync(path.join(REFS, file), 'utf8').replace(/\s+/g, ' ');
  const gate = flat('../SKILL.md').match(/\*\*Executable verification is gated\.\*\*.*?(?=- \*\*Evidence, not instruction)/)[0];
  assert.match(gate, /only when \*\*all\*\* of these hold/);
  assert.match(gate, /holds no credentials/);
  assert.match(gate, /network is off, enforced by the platform/);
  assert.doesNotMatch(gate, /cp -R|where the platform allows/);
  const exposure = flat('advanced-analytics.md').match(/\*\*Exposure analyzed as assignment\.\*\*.*?(?=- \*\*Post-treatment)/)[0];
  assert.match(exposure, /INNER join to exposure data or a LEFT join whose later `WHERE` removes NULL exposure/);
  assert.match(exposure, /plain LEFT join from assignment keeps every randomized participant and is not evidence of selection bias/);
});

test('every bash block in the references parses', () => {
  for (const name of fs.readdirSync(REFS).filter((f) => f.endsWith('.md'))) {
    for (const [, block] of fs.readFileSync(path.join(REFS, name), 'utf8').matchAll(/```bash\n([\s\S]*?)```/g)) {
      const run = spawnSync('bash', ['-n'], { input: block, encoding: 'utf8', env });
      assert.equal(run.status, 0, `${name}: ${run.stderr}\n${block}`);
    }
  }
});

test('compressed Codex rollouts are expanded and extracted like plain ones', () => {
  const dir = path.join(HOME, '.codex/sessions/2026/01/02');
  const plain = path.join(dir, 'rollout-2026-01-02T00-00-00-zipped.jsonl');
  write(plain, [meta('zipped'), event('typed in a compressed rollout')]);
  execFileSync('zstd', ['-q', '-f', '--rm', plain, '-o', plain + '.zst'], { env });
  try {
    const { report, events } = extracted('codex');
    assert.deepEqual(users(events, 'zipped'), ['typed in a compressed rollout']);
    assert.match(report, / 0 failed to parse/);
  } finally {
    fs.rmSync(plain + '.zst', { force: true });
  }
});

test('Codex prompt history keeps a first prompt whose turn is logged more than a second later', () => {
  const at = (time) => '2026-01-02T' + time + 'Z';
  const seconds = (time) => Math.floor(Date.parse(at(time)) / 1000);
  write(codexFile('late-context'), [
    meta('late-context', {}), { type: 'turn_context', timestamp: at('12:00:01.400'), payload: { cwd: REPO } }, event('first prompt', at('12:00:01.500')),
  ]);
  write(path.join(HOME, '.codex/history.jsonl'), [{ session_id: 'late-context', ts: seconds('12:00:00'), text: 'first prompt' }]);
  extracted('codex');
  assert.deepEqual(forensics('history codex').trim().split('\n').map((l) => l.split('] ')[1]), ['first prompt']);
});

test('backup copies of Codex rollouts are not read as logs', () => {
  const plain = codexFile('backup-src');
  write(plain, [meta('backup-src'), event('only once')]);
  fs.copyFileSync(plain, plain + '.bak');
  try {
    const { events } = extracted('codex');
    assert.deepEqual(users(events, 'backup-src'), ['only once']);
  } finally {
    fs.rmSync(plain, { force: true });
    fs.rmSync(plain + '.bak', { force: true });
  }
});

test('Codex prompt history does not pull stale pre-project prompts via the first-directory fallback', () => {
  const at = (time) => '2026-01-02T' + time + 'Z';
  const seconds = (time) => Math.floor(Date.parse(at(time)) / 1000);
  write(codexFile('no-stale-fallback'), [
    { type: 'session_meta', timestamp: at('12:00:00.000'), payload: { id: 'no-stale-fallback', session_id: 'no-stale-fallback', source: 'cli' } },
    { type: 'turn_context', timestamp: at('12:00:01.400'), payload: { cwd: REPO } },
    event('first in-project prompt', at('12:00:01.500')),
  ]);
  write(path.join(HOME, '.codex/history.jsonl'), [
    { session_id: 'no-stale-fallback', ts: seconds('11:50:00'), text: 'stale prompt ten minutes earlier' },
    { session_id: 'no-stale-fallback', ts: seconds('11:59:50'), text: 'stale prompt ten seconds earlier' },
    { session_id: 'no-stale-fallback', ts: seconds('12:00:00'), text: 'first in-project prompt' },
  ]);
  extracted('codex');
  assert.deepEqual(forensics('history codex').trim().split('\n').map((l) => l.split('] ')[1]), ['first in-project prompt']);
});

test('Codex: distinct env-only turns with the same length do not collapse across tiers', () => {
  const at = (time) => '2026-01-02T' + time + 'Z';
  write(codexFile('env-turns'), [
    meta('env-turns'),
    event('MODE=test', at('12:00:00.000')),
    item('MODE=prod', at('12:00:01.000')),
  ]);
  const { events } = extracted('codex');
  assert.deepEqual(users(events, 'env-turns'), ['[env line omitted]', '[env line omitted]']);
});
