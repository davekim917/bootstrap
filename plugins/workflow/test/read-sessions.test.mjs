import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { zstdCompressSync } from 'node:zlib';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../skills/team/scripts/read-sessions.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'read-sessions-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const APP = '/work/app';
const GONE = '/work/removed-worktree';
const WINDOW = ['--since', '2026-01-02T00:00:00Z', '--until', '2026-01-03T00:00:00Z'];
const at = (minute, day = 2) => new Date(Date.UTC(2026, 0, day, 10, minute)).toISOString();
const jsonl = (rows) => rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n') + '\n';
const put = (file, body) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
};
let homes = 0;
const newHome = () => {
  const home = path.join(root, 'home' + homes++);
  fs.mkdirSync(home);
  return home;
};
const open = new Map();
function database(file, schema) {
  if (!open.has(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec('pragma synchronous = off; begin; ' + schema);
    open.set(file, db);
  }
  return open.get(file);
}
function closeDatabases() {
  for (const db of open.values()) {
    db.exec('commit');
    db.close();
  }
  open.clear();
}
function read(home, args = [], env = {}, node = []) {
  closeDatabases();
  const run = spawnSync(process.execPath, [...node, SCRIPT, ...WINDOW, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, ...env } });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout + run.stderr;
}
const section = (out, title) => out.split(/^## /m).find((part) => part.startsWith(title)) ?? '';

const uuid = (name) => createHash('sha1').update(name).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');

// One session per harness: { say, run: { command, error } }, stored the way that harness stores it.
const stores = {
  claude(dir, name, { say, run }, { cwd = APP, time = at(1), sub = false, id = uuid(name), tool = 'Bash' } = {}) {
    const base = { sessionId: id, cwd, timestamp: time, isSidechain: sub };
    put(path.join(dir, 'projects/-work-app', name + '.jsonl'), jsonl([
      { ...base, type: 'user', uuid: id + 1, message: { role: 'user', content: say } },
      { ...base, type: 'assistant', uuid: id + 2, message: { content: [{ type: 'tool_use', id: 'tool' + id, name: tool, input: { command: run.command } }] } },
      { ...base, type: 'user', uuid: id + 3, message: { content: [{ type: 'tool_result', tool_use_id: 'tool' + id, is_error: true, content: 'Exit code 1\n' + run.error }] } },
    ]));
  },
  codex(dir, name, { say, run }, { cwd = APP, time = at(1), sub = false, zst = false } = {}) {
    const id = uuid(name);
    const body = jsonl([
      { type: 'session_meta', timestamp: time, payload: { id, cwd, source: sub ? { subagent: 'review' } : 'cli' } },
      { type: 'event_msg', timestamp: time, payload: { type: 'item_completed', item: { type: 'UserMessage', id: id + 1, content: [{ type: 'text', text: say }] } } },
      { type: 'event_msg', timestamp: time, payload: { type: 'item_started', item: { type: 'CommandExecution', command: ['/bin/bash', '-lc', run.command], cwd, status: 'inProgress' } } },
      { type: 'event_msg', timestamp: time, payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['/bin/bash', '-lc', run.command], cwd, status: 'failed', exit_code: 1, aggregated_output: run.error } } },
    ]);
    put(path.join(dir, 'sessions/2026/01/02', 'rollout-2026-01-02T10-00-00-' + name + (zst ? '.jsonl.zst' : '.jsonl')), zst ? zstdCompressSync(Buffer.from(body)) : body);
  },
  opencode(dir, name, { say, run }, { cwd = APP, time = at(1), sub = false } = {}) {
    const id = uuid(name);
    const db = database(path.join(dir, 'opencode.db'), 'create table if not exists session (id text, directory text, parent_id text); create table if not exists message (id text, session_id text, time_created integer, data text); create table if not exists part (id text, message_id text, session_id text, time_created integer, data text)');
    const ms = Date.parse(time);
    db.prepare('insert into session values (?, ?, ?)').run(id, cwd, sub ? 'parent' : null);
    for (const [n, role, part] of [
      [1, 'user', { type: 'text', text: say }],
      [2, 'assistant', { type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: run.command }, output: run.error, metadata: { exit: 1 } } }],
    ]) {
      db.prepare('insert into message values (?, ?, ?, ?)').run(id + n, id, ms, JSON.stringify({ role }));
      db.prepare('insert into part values (?, ?, ?, ?, ?)').run(id + n, id + n, id, ms, JSON.stringify(part));
    }
  },
  agy(dir, name, { say, run }, { cwd = APP, time = at(1), sub = false } = {}) {
    const id = uuid(name);
    put(path.join(dir, 'brain', id, '.system_generated/logs/transcript.jsonl'), jsonl([
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: time, content: '<USER_REQUEST>\n' + say + '\n</USER_REQUEST>\n<ADDITIONAL_METADATA>added by agy</ADDITIONAL_METADATA>' },
      { type: 'PLANNER_RESPONSE', created_at: time, tool_calls: [{ name: 'run_command', args: { CommandLine: run.command } }] },
      { type: 'GENERIC', status: 'DONE', exit_code: 1, created_at: time, content: run.error },
    ]));
    const db = database(path.join(dir, 'conversation_summaries.db'), 'create table if not exists conversation_summaries (conversation_id text, workspace_uris text, parent_conversation_id text)');
    db.prepare('insert into conversation_summaries values (?, ?, ?)').run(id, JSON.stringify(['file://' + cwd]), sub ? 'parent' : '');
  },
};
const defaults = { claude: '.claude', codex: '.codex', opencode: '.local/share/opencode', agy: '.gemini/antigravity-cli' };
const session = (word) => ({ say: 'no, use the ' + word + ' script instead', run: { command: 'pnpm run ' + word, error: word + ' suite not found' } });

for (const harness of Object.keys(stores)) {
  test(harness + ': reads what the user said and the call that failed, in the default home', () => {
    const home = newHome();
    stores[harness](path.join(home, defaults[harness]), 'aaaa1111', session('lint'));
    const out = read(home);
    assert.ok(section(out, 'User messages').includes('- 2026-01-02T10:01Z ' + harness + ':' + uuid('aaaa1111').slice(-12) + ' /work/app "no, use the lint script instead"'), out);
    assert.match(section(out, 'Failing calls'), /pnpm run lint: failed 1 of 1, 1 session \(not found 1\)/);
    assert.match(out, new RegExp('^' + harness + ': 1 file in the window, 1 read', 'm'));
    assert.doesNotMatch(out, /added by agy/);
  });

  test(harness + ': a sub-agent prompt is not a user message, but its failed call counts', () => {
    const home = newHome();
    stores[harness](path.join(home, defaults[harness]), 'bbbb2222', session('build'), { sub: true });
    const out = read(home);
    assert.match(section(out, 'User messages'), /^User messages: 0/);
    assert.match(section(out, 'Failing calls'), /pnpm run build: failed 1 of 1/);
  });

  test(harness + ': a removed worktree is found by its recorded folder', () => {
    const home = newHome();
    stores[harness](path.join(home, defaults[harness]), 'cccc3333', session('lint'), { cwd: GONE });
    assert.match(section(read(home), 'Folders:'), /\/work\/removed-worktree: 1 session/);
    assert.match(read(home, ['--cwd', GONE]), /use the lint script/);
    const other = read(home, ['--cwd', '/work/app']);
    assert.doesNotMatch(other, /use the lint script/);
    assert.match(section(other, 'Folders left out'), /\/work\/removed-worktree: 1 session/);
  });

  test(harness + ': --cwd takes a folder and what is inside it, never another project whose name starts the same', () => {
    const home = newHome();
    for (const [name, cwd] of [['cart', '/work/cart'], ['inside', '/work/cart/src'], ['archive', '/work/cart-archive'], ['nested', '/old/work/cart']]) {
      stores[harness](path.join(home, defaults[harness]), name, session(name), { cwd });
    }
    for (const given of ['/work/cart', '/work/cart/']) {
      const out = read(home, ['--cwd', given]);
      assert.deepEqual([...section(out, 'User messages').matchAll(/use the (\w+) script/g)].map(([, name]) => name).sort(), ['cart', 'inside'], out);
      assert.deepEqual([...section(out, 'Failing calls').matchAll(/pnpm run (\w+)/g)].map(([, name]) => name).sort(), ['cart', 'inside'], out);
    }
  });

  test(harness + ': records outside the window are not read', () => {
    const home = newHome();
    stores[harness](path.join(home, defaults[harness]), 'dddd4444', session('early'), { time: at(1, 1) });
    stores[harness](path.join(home, defaults[harness]), 'eeee5555', session('late'), { time: at(0, 4) });
    assert.doesNotMatch(read(home), /early|late/);
  });
}

test('alternate homes come from the environment and sibling Codex homes', () => {
  const home = newHome();
  const elsewhere = path.join(root, 'elsewhere');
  stores.claude(path.join(elsewhere, 'claude'), 'aa1', session('one'));
  stores.codex(path.join(elsewhere, 'codex'), 'aa2', session('two'), { zst: true });
  stores.codex(path.join(home, '.codex-second'), 'aa3', session('three'));
  stores.opencode(path.join(elsewhere, 'data/opencode'), 'aa4', session('four'));
  closeDatabases();
  fs.renameSync(path.join(elsewhere, 'data/opencode/opencode.db'), path.join(elsewhere, 'sessions.sqlite'));
  const out = read(home, [], {
    CLAUDE_CONFIG_DIR: path.join(elsewhere, 'claude'), CODEX_HOME: path.join(elsewhere, 'codex'), OPENCODE_DB: path.join(elsewhere, 'sessions.sqlite'),
  });
  for (const word of ['one', 'two', 'three', 'four']) assert.match(out, new RegExp('use the ' + word + ' script'));
});

test('--root reads the places it names and no other, whatever the environment names', () => {
  const home = newHome();
  const elsewhere = path.join(root, 'named');
  stores.claude(path.join(home, '.claude'), 'bb1', session('one'));
  stores.claude(path.join(elsewhere, 'claude'), 'bb2', session('two'));
  stores.codex(path.join(elsewhere, 'codex'), 'bb3', session('three'));
  stores.opencode(path.join(elsewhere, 'data/opencode'), 'bb4', session('four'));
  stores.claude(path.join(elsewhere, 'mounted/sess-1/.claude-projects'), 'bb5', session('five'));
  stores.agy(path.join(elsewhere, 'mounted/brain/sess-2/agy/antigravity-cli'), 'bb6', session('six'));
  const out = read(home, ['--root', path.join(elsewhere, 'mounted')], {
    CLAUDE_CONFIG_DIR: path.join(elsewhere, 'claude'), CODEX_HOME: path.join(elsewhere, 'codex'), OPENCODE_DB: path.join(elsewhere, 'data/opencode/opencode.db'), XDG_DATA_HOME: path.join(elsewhere, 'data'),
  });
  assert.deepEqual([...section(out, 'User messages').matchAll(/use the (\w+) script/g)].map(([, name]) => name).sort(), ['five', 'six'], out);
});

test('XDG_DATA_HOME is read, and a data folder that is not a folder stops nothing', () => {
  const home = newHome();
  stores.opencode(path.join(home, 'data/opencode'), 'xdg', session('four'));
  put(path.join(home, '.local/share'), 'a file');
  assert.match(read(home, [], { XDG_DATA_HOME: path.join(home, 'data') }), /use the four script/);
});

test('rotated Claude transcripts are read, and a record copied into a resumed session counts once', () => {
  const home = newHome();
  const dir = path.join(home, '.claude');
  stores.claude(dir, 'ffff6666', session('lint'));
  const file = path.join(dir, 'projects/-work-app/ffff6666.jsonl');
  fs.copyFileSync(file, path.join(dir, 'projects/-work-app/copy.jsonl'));
  fs.renameSync(file, file + '.rotated-1767348000000');
  const out = read(home);
  assert.match(section(out, 'User messages'), /^User messages: 1\b/);
  assert.match(section(out, 'Failing calls'), /failed 1 of 1/);
});

test('a broken, oversized or left-out file is counted and named, and the rest is still read', () => {
  const home = newHome();
  const dir = path.join(home, '.claude/projects/-work-app');
  stores.claude(path.join(home, '.claude'), 'aaaa1111', session('lint'));
  fs.appendFileSync(path.join(dir, 'aaaa1111.jsonl'), '{"type":"user","mess\nnull\n' + jsonl([{ type: 'user', sessionId: 'x', cwd: APP, message: { content: 'undated' } }]));
  put(path.join(dir, 'big.jsonl'), jsonl([{ type: 'user', timestamp: at(1), message: { content: 'x'.repeat(2e6) } }]));
  stores.codex(path.join(home, '.codex'), 'whole-one', session('whole'));
  const codexDir = path.join(home, '.codex/sessions/2026/01/02');
  put(path.join(codexDir, 'rollout-cut-short.jsonl.zst'), zstdCompressSync(Buffer.from('x'.repeat(5000))).subarray(0, 12));
  put(path.join(codexDir, 'rollout-expands.jsonl.zst'), zstdCompressSync(Buffer.from('x'.repeat(3e6))));
  put(path.join(home, '.local/share/opencode/opencode.db'), 'not a database');
  const out = read(home, ['--max-file-mb', '1']);
  assert.match(out, /^claude: 2 files in the window, 1 read, 0 over the file limit, 1 too large, 0 unreadable, 2 bad lines, 1 undated record/m);
  assert.match(out, /^codex: 3 files in the window, 1 read, 0 over the file limit, 1 too large, 1 unreadable/m);
  assert.match(out, /^opencode: 1 file in the window, 0 read, 0 over the file limit, 0 too large, 1 unreadable/m);
  assert.match(out, /^agy: no session files found/m);
  assert.match(section(out, 'Not read in full'), /aaaa1111\.jsonl \(2 bad lines, the rest was read\)/);
  for (const name of ['big.jsonl', 'rollout-cut-short', 'rollout-expands', 'opencode.db']) assert.ok(section(out, 'Not read in full').includes(name), name);
  assert.match(out, /use the lint script/);
  assert.match(out, /use the whole script/);
});

test('one malformed field does not lose the records around it', () => {
  const home = newHome();
  for (const harness of Object.keys(stores)) stores[harness](path.join(home, defaults[harness]), 'odd', session(harness));
  fs.appendFileSync(path.join(home, '.claude/projects/-work-app/odd.jsonl'), jsonl([
    { type: 'user', timestamp: at(2), message: { content: [null] } },
    { type: 'user', timestamp: at(3), sessionId: uuid('odd'), message: { content: 'first without an id' } },
    { type: 'user', timestamp: at(4), sessionId: uuid('odd'), message: { content: 'second without an id' } },
  ]));
  fs.appendFileSync(path.join(home, '.codex/sessions/2026/01/02/rollout-2026-01-02T10-00-00-odd.jsonl'), jsonl([{ type: 'event_msg', timestamp: at(2), payload: null }]));
  fs.appendFileSync(path.join(home, '.gemini/antigravity-cli/brain', uuid('odd'), '.system_generated/logs/transcript.jsonl'), jsonl([
    { type: 'PLANNER_RESPONSE', created_at: at(2), tool_calls: [null] },
    { type: 'PLANNER_RESPONSE', created_at: at(2), tool_calls: [{ name: 'view_page', args: {} }] },
    { type: 'GENERIC', status: 'ERROR', created_at: at(2), error: { message: 'page not found' } },
  ]));
  closeDatabases();
  const db = new DatabaseSync(path.join(home, '.local/share/opencode/opencode.db'));
  for (const [n, data] of ['{cut', 'null', '{"type":"text","text":12345}'].entries()) db.prepare('insert into part values (?, ?, ?, ?, ?)').run('bad' + n, uuid('odd') + 1, uuid('odd'), Date.parse(at(1)), data);
  db.close();
  const out = read(home);
  for (const harness of Object.keys(stores)) assert.match(out, new RegExp('use the ' + harness + ' script'));
  assert.match(out, /first without an id/);
  assert.match(out, /second without an id/);
  assert.match(out, /view_page: failed 1 of 1/);
  assert.match(out, /^opencode: .* 1 bad line/m);
});

test('a call made before the window still names its failure', () => {
  const home = newHome();
  const base = { sessionId: uuid('late'), cwd: APP };
  put(path.join(home, '.claude/projects/-work-app/late.jsonl'), jsonl([
    { ...base, type: 'assistant', timestamp: '2026-01-01T23:59:00Z', message: { content: [{ type: 'tool_use', id: 'early', name: 'Bash', input: { command: 'pnpm run slow' } }] } },
    { ...base, type: 'user', timestamp: '2026-01-02T00:01:00Z', message: { content: [{ type: 'tool_result', tool_use_id: 'early', is_error: true, content: 'timed out' }] } },
  ]));
  assert.match(read(home), /pnpm run slow: failed 1 of 0/);
});

test('long hostile text does not slow a run down', () => {
  const home = newHome();
  const long = ['--pass-', 'a1', 'http ', 'a:', '| ', '<a', '\\', 'key ', 'eyJ-', '</system-reminder', '"', "a'", '<message sender=', '<message sender="a">', 'a.', '1 '].map((part) => part.repeat(50_000 / part.length));
  for (const [n, text] of long.entries()) {
    stores.claude(path.join(home, '.claude'), 'plain' + n, { say: text, run: { command: 'ls', error: text } });
    stores.claude(path.join(home, '.claude'), 'long' + n, { say: '<system-reminder>' + text, run: { command: text, error: 'Error ' + text } }, { cwd: '/' + text });
  }
  const run = spawnSync(process.execPath, [SCRIPT, ...WINDOW], { encoding: 'utf8', timeout: 10_000, env: { PATH: process.env.PATH, HOME: home } });
  assert.equal(run.status, 0, String(run.error ?? run.stderr));
  assert.match(run.stdout, /^claude: 32 files in the window, 32 read/m);
});

test('files and rows are capped, newest first, and the rest is counted', () => {
  const home = newHome();
  for (const [n, word] of ['first', 'second', 'third', 'fourth', 'fifth'].entries()) {
    stores.claude(path.join(home, '.claude'), 'capped' + n, session(word), { time: at(n) });
    const written = new Date(Date.UTC(2026, 0, 2, 11, n));
    fs.utimesSync(path.join(home, '.claude/projects/-work-app/capped' + n + '.jsonl'), written, written);
  }
  const out = read(home, ['--max-files', '3', '--rows', '2']);
  assert.match(out, /^claude: 5 files in the window, 3 read, 2 over the file limit/m);
  const said = section(out, 'User messages');
  assert.match(said, /^User messages: 3, first 2 shown/);
  assert.deepEqual([...said.matchAll(/the (\w+) script/g)].map((m) => m[1]), ['fifth', 'fourth']);
});

test('a file that disappears during the search is counted and named', () => {
  const home = newHome();
  stores.claude(path.join(home, '.claude'), 'stays', session('lint'));
  stores.claude(path.join(home, '.claude'), 'vanishes', session('build'));
  const preload = path.join(home, 'preload.mjs');
  put(preload, "import fs from 'node:fs'; const { lstatSync } = fs; fs.lstatSync = (file, ...rest) => { if (file.endsWith('vanishes.jsonl')) fs.existsSync(file) && fs.unlinkSync(file); return lstatSync(file, ...rest); };");
  const out = read(home, [], {}, ['--import', preload]);
  assert.match(out, /^claude: 2 files in the window, 1 read, .* 1 unreadable/m);
  assert.match(section(out, 'Not read in full'), /vanishes\.jsonl \(ENOENT\)/);
});

test('only a person\'s own envelopes count as their words in a relayed session', () => {
  const envelope = (attrs, text) => '<message from="team" sender="Kai" ' + attrs + ' time="10:00">' + text + '</message>';
  const said = [
    '<context timezone="UTC" />\n<system>runner notice here</system>',
    '<thread_context note="not for you">' + envelope('sender_id="u2"', 'other people talking here') + '</thread_context>',
    envelope('sender_id="b1" sender_is_bot="true"', 'a bot said so'),
    envelope('sender_id="system"', 'the system said so'),
    envelope('', 'a program that only names a sender said so'),
    '<message from="unknown:agent:x" sender="Peer" time="10:00">an agent said so</message>',
    envelope('sender_id="u1"', '[Thread context]\nassistant: an earlier turn here\n[Latest message]\n<quoted_message from="Bot">the words it answers</quoted_message>don\'t stop &amp; wait. Finish the review first'),
    envelope('sender_id="u1"', 'use the other branch<quoted_message from="Bot">[Thread context]\n[Latest message]\na forwarded line here</quoted_message>'),
  ].join('\n');
  const home = newHome();
  stores.claude(path.join(home, '.claude'), 'relayed', { say: said, run: { command: 'ls', error: 'e' } });
  stores.codex(path.join(home, '.codex'), 'notice', { say: 'a task with no envelope', run: { command: 'ls', error: 'e' } }, { cwd: '/workspace/agent' });
  stores.claude(path.join(home, '.claude'), 'long', { say: '<context timezone="UTC" />\n' + 'a long task prompt '.repeat(2000), run: { command: 'ls', error: 'e' } }, { cwd: '/workspace/agent' });
  const shown = section(read(home), 'User messages');
  assert.match(shown, /^User messages: 1\n/);
  assert.match(shown, /"don't stop … wait\. Finish the review first use the other branch"/);
});

test('a copied record counts once, for the person who wrote it, in whichever order the files are read', () => {
  for (const newest of ['parent', 'fork']) {
    for (const copy of [{ sub: true }, { cwd: '/work/elsewhere' }, {}, { idless: true }]) {
      const home = newHome();
      const said = copy.idless ? { type: 'user_message', message: 'use the lint script' } : { type: 'item_completed', item: { type: 'UserMessage', id: uuid('one message'), content: [{ type: 'text', text: 'use the lint script' }] } };
      const row = (sub) => ({ sessionId: uuid(sub ? 'fork' : 'parent'), type: 'user', uuid: uuid('one record'), timestamp: at(1), message: { content: 'use the build script' } });
      for (const [name, { sub = false, cwd = APP }] of [['parent', {}], ['fork', copy]]) {
        const files = [path.join(home, '.claude/projects/-work-app', name + '.jsonl'), path.join(home, '.codex/sessions', 'rollout-' + name + '.jsonl')];
        put(files[0], jsonl([{ ...row(name === 'fork'), cwd, isSidechain: sub }]));
        put(files[1], jsonl([{ type: 'session_meta', timestamp: at(1), payload: { id: uuid(name), cwd, source: sub ? { subagent: 'review' } : 'cli' } }, { type: 'event_msg', timestamp: at(name === 'fork' && !copy.idless ? 3 : 1), payload: said }]));
        for (const file of files) fs.utimesSync(file, new Date(at(5)), new Date(at(name === newest ? 9 : 5)));
      }
      const shown = section(read(home, ['--cwd', APP]), 'User messages');
      assert.match(shown, /^User messages: 2\n/, newest + JSON.stringify(copy));
      assert.match(shown, /use the lint script/);
      assert.match(shown, /use the build script/);
    }
  }
});

test('an agy session with no record of who started it counts as started by an agent', () => {
  const home = newHome();
  stores.agy(path.join(home, defaults.agy), 'orphan', session('lint'));
  closeDatabases();
  fs.rmSync(path.join(home, defaults.agy, 'conversation_summaries.db'));
  const out = read(home);
  assert.match(out, /^agy: 1 file in the window, 1 read, .*, 1 with no record of who started them, counted as started by an agent$/m);
  assert.match(section(out, 'User messages'), /^User messages: 0/);
  assert.match(section(out, 'Failing calls'), /pnpm run lint: failed 1 of 1/);
});

test('an error class outside the list prints as other', () => {
  const home = newHome();
  for (const [name, error] of [['known', 'KeyError: 3'], ['unknown', 'OrangewalnutError: 3']]) stores.claude(path.join(home, '.claude'), name, { say: 'ok', run: { command: 'pnpm run ' + name, error } });
  const out = read(home);
  assert.match(out, /pnpm run known: .*\(KeyError 1\)/);
  assert.match(out, /pnpm run unknown: .*\(other 1\)/);
});

test('calls repeated across sessions are listed; calls within one session are not', () => {
  const home = newHome();
  for (const id of ['r1', 'r2']) stores.codex(path.join(home, '.codex'), id, { say: 'ok', run: { command: 'cd /x && gh pr checks 12 --watch', error: 'e' } });
  stores.codex(path.join(home, '.codex'), 'wrapped', { say: 'ok', run: { command: 'CI=1 timeout 30 gh pr checks 12', error: 'e' } });
  stores.codex(path.join(home, '.codex'), 'r3', { say: 'ok', run: { command: 'make lonely', error: 'e' } });
  const repeated = section(read(home), 'Same subcommand or script in several sessions');
  assert.match(repeated, /gh pr checks: 3 sessions, 3 calls/);
  assert.doesNotMatch(repeated, /lonely/);
});

test('reading changes nothing on disk, live write-ahead logs included', () => {
  const home = newHome();
  for (const harness of Object.keys(stores)) stores[harness](path.join(home, defaults[harness]), 'abcd1234', session('lint'));
  closeDatabases();
  const live = new DatabaseSync(path.join(home, '.local/share/opencode/opencode.db'));
  live.exec('pragma journal_mode=wal; create table touched (x)');
  const list = () => fs.readdirSync(home, { recursive: true }).sort().map((name) => {
    const { size, mtimeMs } = fs.statSync(path.join(home, name));
    return [name, size, mtimeMs].join(' ');
  });
  const before = list();
  const out = read(home);
  assert.deepEqual(list(), before);
  assert.match(section(out, 'User messages'), /^User messages: 4\b/);
  live.close();
});

const S = 'Fk7Zq';
const WORDY = 'orangewalnut';
const SECRETS = {
  'assigned API key': 'EXAMPLE_API_KEY=' + S + 'ab12',
  'unlabelled random run': 'try ' + S + '9xYt2LmPq8Rv4Wn6Bs3Hd0Jc5',
  'unlabelled hex key': { text: 'try 9f8e7d6c5b4a39281706f5e4d3c2b1a0', leak: '9f8e7d6c' },
  'bearer header': 'curl -H "Authorization: Bearer ' + S + '" https://api.example.com',
  'bearer in prose': 'send bearer ' + S,
  'connection string URL': 'postgres://app:' + S + '@db.example.com/x',
  'password holding @ in a URL': 'postgres://app:p@' + S + '@db.example.com/x',
  'key/value connection string': 'Server=db;User Id=app;Password=' + S + ';',
  'user and password before a host': 'connect with app:' + S + '@db.example.com',
  'cookie header': 'Cookie: theme=1; session=' + S,
  'cookie argument': 'headers.set("Cookie", "a=' + S + '")',
  'curl cookie flag': 'curl -b sid=' + S + ' https://example.com',
  'curl user flag': 'curl -su app:' + S + ' https://example.com',
  'private key block': '-----BEGIN RSA PRIVATE' + ' KEY-----\n' + S + '\n-----END RSA PRIVATE' + ' KEY-----',
  'private key with its start cut off': S + '\n-----END PRIVATE' + ' KEY-----',
  'private key body alone': 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj\n' + S + '=',
  'quoted JSON password': '{"user":"app","password":"' + S + '"}',
  'JSON inside JSON': JSON.stringify({ body: JSON.stringify({ password: S }) }),
  'JSON three deep': JSON.stringify(JSON.stringify(JSON.stringify({ apiKey: S }))),
  'JSON with escaped code points': JSON.stringify({ password: S }).replaceAll('"', '\\' + 'u0022'),
  'percent-encoded pair': 'token%3D' + S,
  'HTML-escaped JSON': '{&quot;token&quot;:&quot;' + S + '&quot;}',
  'YAML block value': 'password: |\n  ' + S,
  'value on the next line': 'api_key:\n' + S,
  'XML element': '<password>' + S + '</password>',
  'long flag': 'tool --token ' + S,
  'flag on a continued line': 'tool --api-key \\\n  ' + S,
  'one-word flag': 'tool --pass ' + S,
  'login flag': 'cf login -u app ' + S,
  'piped to a login': 'echo ' + S + ' | cf login --stdin',
  'percent-encoded short label': 'key%3D' + S,
  'escaped short label': '{\\"key\\":\\"' + S + '\\"}',
  'short database flag': 'mysql -u app -p' + S,
  'redis flag': 'redis-cli -a ' + S,
  'docker login flag': 'docker login -u app -p ' + S,
  'piped to stdin': 'echo ' + S + ' | docker login --password-stdin',
  'password with no digits in prose': { text: 'the password is correcthorse', leak: 'correcthorse' },
  'password with no separator': { text: 'log in with password correcthorse', leak: 'correcthorse' },
  'token in prose': 'my token is ' + S,
  'camelCase key': 'clientSecret: ' + S,
  'joined key name': 'PGPASSWORD=' + S + ' psql',
  'signed URL': 'https://files.example.com/a?sig=' + S,
  'webhook URL': 'https://hooks.example.com/services/T0/B0/' + S,
  'strong password with no label': 'try ' + S + '$m2!',
  'fallback argument': "getenv('DB_PASSWORD', '" + S + "')",

  // From here on: rows the reviewer wrote.
  'storage key with no label': { text: 'use wJalrXUtnFEMI/K7MDENG/bPxRfiCYfakeKey123 in us-east-1', leak: 'wJalr' },
  'shared access string': 'sr=sb://ex.servicebus.example.net&se=1700000000&skn=Root&s=' + S + '88',
  'pgpass line': 'db.example.com:5432:appdb:appuser:' + S + 'pg',
  'pgpass line, plain word': { text: 'db.example.com:5432:appdb:appuser:' + WORDY, leak: WORDY },
  'SQL identified by': "CREATE USER 'app'@'%' IDENTIFIED BY '" + S + "';",
  'ODBC string': 'Driver={PostgreSQL};Server=db;UID=app;PWD=' + S + ';',
  'chat bot token': { text: 'bot 123456789:AAH' + WORDY + ' failed', leak: WORDY },
  'webhook with no scheme': 'post to hooks.example.com/services/T0/B0/' + S + 'hook',
  'mail key in parts': { text: 'mail SG.' + WORDY + '.' + WORDY, leak: WORDY },
  'XML tag with attributes': '<token type="api">' + S + '</token>',
  'XML tag, plain word': { text: '<token id="a">' + WORDY + '</token>', leak: WORDY },
  'XML attribute': '<entry name="api_token" value="' + S + '"/>',
  'property list': '<key>ApiToken</key>\n<string>' + S + '</string>',
  'YAML name and value': '- name: STRIPE_API_KEY\n  value: ' + S,
  'YAML block, plain word': { text: 'data:\n  x_auth:\n    ' + WORDY, leak: WORDY },
  'container registry login': { text: '{"auths":{"ghcr.io":{"auth":"dXNlcjpGazda"}}}', leak: 'dXNlcjpG' },
  'npm config line': '//registry.example.org/:_authToken=' + S,
  'salt variable': 'HMAC_SALT=' + S,
  'basic value with no header name': { text: 'sent Basic YXBwOkZrN1px to api', leak: 'YXBwOkZr' },
  'openssl key flag': 'openssl enc -aes-256-cbc -k ' + S + ' -in a -out b',
  'conninfo string': 'psql "host=db.example.com user=app pass=' + S + '"',
  'htpasswd argument': 'htpasswd -nb alice ' + S,
  'here-string': 'gh auth login --with-token <<< ' + S,
  'one-time code': { text: 'the 2FA code is 849201 right now', leak: '849201' },
  'short PIN': { text: 'my PIN is 7391 for the vault', leak: '7391' },
  'token, plain word': { text: 'use token ' + WORDY + ' for staging', leak: WORDY },
  'label far from its value': { text: 'the api key for staging environment is ' + WORDY, leak: WORDY },
  'bearer, plain word': { text: 'send bearer ' + WORDY + ' in header', leak: WORDY },
  'auth argument': "requests.get('https://api.example.com', auth=('alice', '" + S + "'))",
  'basic auth call': 'req.SetBasicAuth("alice", "' + S + 'go")',
  'hmac call': "crypto.createHmac('sha256', '" + S + "hm').update(body)",
  'client constructor': "new Stripe('" + S + "st')",
  'name and value object': '{"name":"API_KEY","value":"' + S + '"}',
  'entity for equals': { text: 'api_key&#61;' + WORDY, leak: WORDY },
  'entity for a colon': { text: 'token&colon; ' + WORDY, leak: WORDY },
  'percent-encoded pair, lower-case hex': { text: 'curl -d "api_key%3dfakeval" https://api.example.com', leak: 'fakeval' },
  'percent-encoded user and password': { text: 'app%3A' + WORDY + '%40db.example.com', leak: WORDY },
  'camelCase password': 'const dbPass = "' + S + '";',
  'camelCase key': { text: 'stripeKey: "' + WORDY + '"', leak: WORDY },
  'camelCase PIN': { text: 'userPin = 7391', leak: '7391' },
  'camelCase DSN': 'dbDsn = "host=db ' + S + '"',
  'one-time-code seed': { text: 'TOTP_SEED=JBSWYADPEHPKBPXP', leak: 'JBSWYADP' },
  'label pushed past the limit by tags': '<span data-x="' + 'a'.repeat(700) + '"></span>' + S + ' ' + 'word '.repeat(50) + 'password=end',
  'redis AUTH command': 'AUTH default ' + S,
  'SQL with pass': "ALTER USER app WITH PASS '" + S + "'",
  'quoted string with spaces': "CONN='host=db " + S + "' ./run",
  'variable name in prose': 'the STRIPE_API_KEY one is ' + S,
  'setting on its own line': 'stripe: ' + S,
  'plain XML element': '<value>' + S + '</value>',
  'label on a later line': 'we found ' + S + ' here\nit is the password',
  'aligned assignment': 'auth    = "' + S + '"',
  'aligned key and colon': 'key     : ' + S,
  ...Object.fromEntries(['DBPASS', 'APPKEY', 'REFRESHTOKEN', 'PRIVKEY', 'DBPW', 'TOTP', 'AUTH_HEADER', 'OAUTH_CODE', 'PIN_CODE', 'KEY_VALUE'].map((name) => [name + ' variable', name + '=' + S])),
  'container env list': '- name: DB_PASS\n  value: ' + S,
  'hyphenated XML element': '<auth-header>' + S + '</auth-header>',
  'netrc lines': 'machine api.example.com\n  login alice\n  pass ' + S,
  'curl user on a continued line': 'curl https://api.example.com \\\n  -u alice:' + S,
  'curl cookie on a continued line': 'curl https://api.example.com \\\n  -b theme=' + S,
  'mysql flag on a continued line': 'mysql -h db.example.com \\\n  -u app -p' + S,
  'redis flag on a continued line': 'redis-cli -h cache.example.com \\\n  -a ' + S,
  'HTTPie flag': 'http -a alice:' + S + ' https://api.example.com',
  'cargo login argument': 'cargo login ' + S,
  'docker login argument': 'docker login ' + S,
  'vault login argument': 'vault login hvs.' + S,
  'zip flag': 'zip -P ' + S + ' archive.zip file.txt',
  'archive flag': '7z a -p' + S + ' archive.7z file.txt',
  'share user and password': 'smbclient //host/share -U alice%' + S,
  'joined flag': 'mycli --dbpass=' + S,
  'flag with a suffix': 'mycli --auth-header ' + S,
  'flag and two spaces': 'mycli --pass  ' + S,
  'words between label and value': 'the auth for staging is ' + S,
  'words between PIN and value': { text: 'my PIN for the vault is 7394', leak: '7394' },
  'four-digit code': { text: 'my verification code is 7396', leak: '7396' },
  'backup code': { text: 'my backup code is ABCD-EFGH-IJKL-MNOP', leak: 'EFGH' },
  'jwt with no separator': 'use jwt ' + S + ' for staging',
  'key for something': 'the key for stripe is ' + S,
  'product key': { text: 'activate with QWER-TYUI-OPAS-DFGH', leak: 'TYUI' },
  'auth call': 'client.auth("alice", "' + S + '")',
  'login call': 'smtp.login("alice", "' + S + '")',
  'header by name': "headers['X-Auth-Val'] = '" + S + "'",
  'code point escape': 'key\\u{3d}' + S,
  'deeply indented value': 'key:\n' + ' '.repeat(24) + S,
  'label after spaces': 'ok' + ' '.repeat(850) + S + ' '.repeat(100) + 'password=end',
  'label after empty tags': '<span></span>'.repeat(72) + ' ' + S + ' is the password=end',
  'YAML value and comment': 'stripeKey: ' + S + ' # live mode',
  'YAML block scalar': 'stripe:\n  val: |\n    ' + S,
  'YAML folded scalar': 'signing: >-\n  ' + S,
  'YAML value of several words': 'signing: |\n  correct ' + S + ' battery staple',
  'TOML multi-line string': 'stripe = """\n' + S + '\n"""',
  'spaces inside quotes': 'stripe = " ' + S + ' "',
  'heredoc value': 'stripe_val = <<EOF\n' + S + '\nEOF',
  'XML words': '<string>correct ' + S + ' staple</string>',
  'header in a sentence': 'rejected header X-Stripe-Key: ' + S + ' from client',
  'flag value on the next line': 'zip -P \\\n  ' + S + ' archive.zip file.txt',
  'value after two dashes': 'mycli --stripe -- ' + S,
  'piped to gpg': 'echo ' + S + ' | gpg --symmetric --batch',
  'pipe on a continued line': 'echo ' + S + ' | \\\n  cf login --stdin',
  'fenced block': '```\n' + S + '\n```',
  'value before its key': 'use ' + S + ' as the key for staging',
  'pass on a later line': 'we found ' + S + ' here\nit is the pass',
  'curly double quotes': 'use “correct ' + S + ' staple” for staging',
  'curly single quotes': 'use ‘correct ' + S + ' staple’ for staging',
  'apostrophe inside quotes': 'try "for alice\'s ' + S + ' value" here',
  'words in an object': "const cfg = {stripe:'foo " + S + " bar'};",
  'quotes inside quotes': 'run("echo \'hi\' ' + S + ' now")',
  'nested pretty JSON': '{"body": "{\\"stripe\\": \\"foo ' + S + ' bar\\"}"}',
  'HTML-escaped words': '{&quot;stripe&quot;: &quot;correct ' + S + ' staple&quot;}',
  'reply to a question': '<quoted_message>what is the staging password?</quoted_message> ' + S,
  'hyphenated label': 'the db-pass for staging is ' + S,
  'slashed label': 'the user/pass for staging is ' + S,
  'creds': 'use TWILIO_SID and creds ' + S + ' for messages',
  'access variable': 'set GH_PAT to ' + S + ' for CI',
  'variable, then its value': 'the AWS_SESSION_VAL is ' + S,
  'wallet seed': 'my wallet seed is abandon ability able ' + S + ' absent absorb',
  'card code': { text: 'the test card cvv is 482 and that is all', leak: '482' },
  'recovery code in three groups': { text: 'enter WXYZ-MNOP-QRST to unlock', leak: 'MNOP' },
  'spaced code': { text: 'the number is 849 201 right now', leak: '849' },
  'password with a mark': { text: 'try Winter2026! now', leak: 'Winter2026' },
  'password with marks inside': { text: 'try Blue!Moon#2026 now', leak: 'Moon' },
  'passphrase in hyphens': { text: 'try correct-horse-battery-staple now', leak: 'horse' },
  ...Object.fromEntries(['cfat_', 'dop_v1_', 'fo1_', 'tskey-auth-', 'hvs.', 'ops_', 'dckr_pat_', 'pypi-', 'CCIPAT_', 'bkua_', 'sntryu_', 'glsa_', 'dp.st.prd.', 'lin_api_', 'vcp_', 'nfp_', 'PMAK-', 'figd_', 'ntn_', 'gsk_', 'pplx-', 'xai-', 'r8_', 'sbp_', 'napi_', 're_', 'whsec_', 'sq0atp-', 'shpat_', 'access-production-', 'pscale_pw_', 'rnd_', 'fm2_', 'glrt-', 'squ_', 'pul-', 'rubygems_', 'NRAK-', 'SG.', 'key-', 'xkeysib-', 'syt_alice_', 'sk_live_', 'shpss_', 'access-sandbox-', 'user.atlasv1.']
    .flatMap((prefix) => [[prefix + ' mixed', 'use ' + prefix + S + 'ab now'], [prefix + ' plain word', { text: 'use ' + prefix + WORDY + ' now', leak: WORDY }]])),
};

test('no secret reaches the output through a tool, script, folder or session name', () => {
  const random = S + '9xYt2LmPq8Rv4Wn6Bs3Hd0Jc5';
  const cases = {
    tool: [{ tool: 'mcp__svc__' + random }, random],
    'hex tool': [{ tool: 'mcp__db__9f8e7d6c5b4a39281706f5e4d3c2b1a0' }, '9f8e7d6c'],
    script: [{ command: 'node ' + random + '.js' }, random],
    'folder with no digits': [{ cwd: '/work/app/AbCdEfGhIjKlMnOpQrStUvWxYz' }, 'AbCdEf'],
    'folder with its label cut off': [{ cwd: '/work/app/' + 'a/'.repeat(20) + 'key=faketoken/' + 'b/'.repeat(75) }, 'faketoken'],
    'folder under a label': [{ cwd: '/work/token/' + S + 'dir' }, S],
    'session id with a prefix': [{ id: 's' + 'k-ant-api03-' + S + '1234567' }, S],
    'session id shaped like an OpenCode one': [{ id: 'ses_api_key_' + S + '123456' }, S],
    'plain word under a label': [{ cwd: '/work/secret/' + WORDY }, WORDY],
    'session id with a plain word': [{ id: 'token-' + WORDY }, WORDY],
    'tool with an assignment': [{ tool: 'mcp__db__dbpass=' + WORDY }, WORDY],
    'folder with an assignment': [{ cwd: '/work/app/auth_header=' + WORDY }, WORDY],
    'session id with a label': [{ id: 'api_key=' + S + 'sess123' }, S],
  };
  for (const [name, [{ command = 'ls', ...options }, leak]] of Object.entries(cases)) {
    const home = newHome();
    stores.claude(path.join(home, '.claude'), 'carrier', { say: 'plain words', run: { command, error: 'plain failure' } }, options);
    const out = read(home);
    assert.ok(!out.includes(leak), name + ': ' + out);
    assert.match(out, /failed 1 of 1/, name);
  }
});

// One sample per shape in the script's issued-token rule, joined at run time so no scanner reads this file as a leak.
const LONG = S + '0123456789abcdefghijABCDEFGHIJ';
const ISSUED = {
  'Anthropic or OpenAI key': 's' + 'k-' + LONG,
  'Anthropic key': 's' + 'k-ant-' + LONG,
  'Stripe live key': 's' + 'k_live_' + S + 'abcdefg',
  'Stripe restricted key': 'r' + 'k_test_' + S + 'abcdefg',
  'Slack bot token': 'x' + 'oxb-' + S,
  'Slack app token': 'x' + 'app-' + S,
  'GitHub classic token': 'g' + 'hp_' + S,
  'GitHub app token': 'g' + 'hs_' + LONG,
  'GitHub fine-grained token': 'git' + 'hub_pat_' + S,
  'GitLab token': 'gl' + 'pat-' + S,
  'AWS access key id': 'AK' + 'IA' + 'FAKE'.repeat(4),
  'AWS temporary key id': 'AS' + 'IA' + 'FAKE'.repeat(4),
  'Google key': 'AI' + 'za' + LONG,
  'npm token': 'np' + 'm_' + LONG.padEnd(36, 'x'),
  'Hugging Face token': 'h' + 'f_' + LONG,
  JWT: 'ey' + 'J' + S + 'abcdefgh.' + S + '.' + S,
};

test('a message holding any issued-token shape is withheld whole', () => {
  const home = newHome();
  for (const [name, token] of Object.entries(ISSUED)) stores.claude(path.join(home, '.claude'), name, { say: 'please use ' + token + ' here', run: { command: 'ls', error: 'e' } });
  const said = section(read(home), 'User messages').split('\n');
  for (const name of Object.keys(ISSUED)) assert.match(said.find((line) => line.includes(uuid(name).slice(-12))), /\(withheld\)$/, name);
});

test('no secret reaches the output, wherever a session holds it', () => {
  const home = newHome();
  const rows = Object.entries(SECRETS).flatMap(([name, row]) => {
    if (typeof row !== 'string') return { name, ...row };
    const plain = { name: name + ', as a plain word', text: row.replaceAll(S, WORDY), leak: WORDY };
    return [{ name, text: row, leak: S }, plain];
  });
  for (const [n, { name, text, leak }] of rows.entries()) {
    assert.ok(text.includes(leak), name);
    for (const harness of n < 20 ? Object.keys(stores) : ['claude']) {
      const dir = path.join(home, defaults[harness]);
      stores[harness](dir, harness + n + 'said', { say: 'no, ' + text, run: { command: 'node run-' + n + '.js', error: 'Error: ' + text } });
      stores[harness](dir, harness + n + 'ran', { say: 'plain words', run: { command: text, error: 'plain failure' } });
    }
  }
  const out = read(home, ['--rows', '100000', '--max-files', '100000']);
  const leaks = [...new Set(rows.map(({ leak }) => leak))];
  const lines = out.replace(/(claude|codex|opencode|agy):[0-9a-f]{12} /g, '$1 ').split('\n');
  assert.deepEqual(lines.filter((line) => leaks.some((leak) => line.includes(leak))), []);
  assert.match(section(out, 'User messages'), new RegExp('^User messages: ' + (rows.length + 3 * 20) * 2 + '\\b'));
  assert.equal(out.match(/^- node run-\d+\.js: failed (?:1 of 1|4 of 4), /gm).length, rows.length);
});

test('a secret that crosses the excerpt limit withholds the message', () => {
  const home = newHome();
  for (let pad = 200; pad < 250; pad++) {
    stores.claude(path.join(home, '.claude'), 'pad' + pad, { say: 'a'.repeat(pad % 10 + 1) + ' word'.repeat(pad / 5) + ' s' + 'k-ant-' + WORDY + WORDY, run: { command: 'ls', error: 'e' } });
  }
  const said = section(read(home), 'User messages');
  assert.equal(said.match(/\(withheld\)$/gm)?.length, 50);
  assert.ok(!said.includes(WORDY.slice(0, 4)));
});

test('ordinary corrections stay readable, with contact details and ids masked', () => {
  const home = newHome();
  const lines = {
    k1: ['still broken, you forgot the read-only check again. Don’t touch README.md!', 'still broken, you forgot the read-only check again. Don’t touch README.md!'],
    k2: ['No. I said 3 rounds, not 12: stop after that round', 'No. I said 3 rounds, not 12: stop after that round'],
    k3: ['why did you email dana@example.com about run 0a1b2c3d-1111-4222-8333-944445555666 in /home/dana/app?', 'why did you email … about run … in …'],
    k4: ['use the helper. npm run fix --workspace web MODE=fast. Then stop and show me', 'use the helper. … Then stop and show me'],
    k5: ['"on by default" was never my call, and \'off for now\' was', '… was never my call, and … was'],
  };
  for (const [id, [say]] of Object.entries(lines)) stores.claude(path.join(home, '.claude'), id, { say, run: { command: 'ls', error: 'TypeError: cannot read the value "x9" of item' } });
  const out = read(home);
  for (const [, shown] of Object.values(lines)) assert.ok(out.includes(' "' + shown + '"\n'), shown + '\n' + out);
  assert.match(out, /^- ls: failed 5 of 5, 5 sessions \(TypeError 5\)$/m);
});

test('a mistyped option fails instead of reading the wrong sessions', () => {
  for (const args of [['--since', 'yesterdayish'], ['--cwd', 'cart'], ['--sicne', '1d'], ['--rows'], ['--rows=-1'], ['--max-files='], ['--rows', 'Infinity'], ['--since', '0d'], ['--since', '2026-01-05T00:00:00Z', '--until', '2026-01-02T00:00:00Z']]) {
    const run = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: newHome() } });
    assert.equal(run.status, 2, args.join(' '));
  }
});
