import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

assert.ok(process.argv[2], 'Usage: node scripts/check-opencode2.mjs <path-to-opencode2>');
const cli = path.resolve(process.argv[2]);
const repo = path.resolve(import.meta.dirname, '..');
const guard = path.join(repo, 'plugins/workflow/hooks/guards/opencode2');
const feedback = path.join(repo, 'integrations/opencode2/comment-rule');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode2-check-'));

function isolated(config, flags = '') {
  const home = fs.mkdtempSync(path.join(root, 'home-'));
  const cwd = path.join(home, 'workspace');
  const receipts = path.join(home, 'receipts');
  fs.mkdirSync(cwd);
  fs.mkdirSync(receipts);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    OPENCODE_TEST_HOME: home,
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    OPENCODE_FLAGS: '-codemode_agents,' + flags,
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_FFF: '1',
    OPENCODE_FILEWATCHER_DISABLE: '1',
    NANOCLAW_OPENCODE_PLUGIN_RECEIPTS: receipts,
    FIXTURE_KEY: 'placeholder',
    NO_PROXY: '127.0.0.1,localhost',
  };
  return { cwd, env };
}

function completion(delta, finish_reason = null) {
  const choices = [{ index: 0, delta, finish_reason }];
  return (
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'gpt-fixture',
      choices,
    }) +
    '\n\n'
  );
}

async function exercise(calls, flags, permissions = []) {
  const results = [];
  const offered = [];
  const unexpected = [];
  let reads = 0;
  const server = http.createServer(async (req, res) => {
    if (req.url === '/read' && req.method === 'GET') {
      reads++;
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('native-read-ok');
      return;
    }
    if (req.url !== '/v1/chat/completions') {
      unexpected.push(req.url);
      res.writeHead(403).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const { messages, tools } = JSON.parse(body);
    const last = messages.at(-1);
    if (last.role === 'tool') results.push(last.content);
    const call = tools?.length && offered.length === results.length && calls[results.length];
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (call) {
      const [name, input] = call;
      const args = typeof input === 'function' ? input(server.address().port) : input;
      offered.push(tools.map((t) => t.function.name));
      const tool = {
        index: 0,
        id: 'call_' + results.length,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      };
      res.write(completion({ role: 'assistant', tool_calls: [tool] }));
    } else {
      res.write(completion({ role: 'assistant', content: 'finished' }));
    }
    res.end(completion({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const model = 'sample/gpt-fixture';
    const options = isolated(
      {
        plugins: [feedback, guard],
        permissions: [{ action: '*', resource: '*', effect: 'allow' }, ...permissions],
        providers: {
          sample: {
            name: 'Sample',
            env: ['FIXTURE_KEY'],
            package: '@opencode/ai/providers/openai-compatible',
            settings: { baseURL: `http://127.0.0.1:${server.address().port}/v1` },
            models: { 'gpt-fixture': { name: 'Fixture', capabilities: { tools: true } } },
          },
        },
        model,
      },
      flags,
    );
    execFileSync('git', ['init', '-q'], options);
    const local = path.join(options.cwd, 'node_modules', 'typescript');
    fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(path.join(local, 'index.js'), 'module.exports = { createSourceFile() {} };');
    for (const name of ['~build', 'build:cache']) fs.mkdirSync(path.join(options.cwd, name));
    await promisify(execFile)(
      cli,
      ['run', '--standalone', '--format', 'json', '--model', model, '--title', 'guard probe', 'check'],
      {
        ...options,
        timeout: 45000,
      },
    );
    assert.ok(fs.existsSync(path.join(options.env.NANOCLAW_OPENCODE_PLUGIN_RECEIPTS, 'nanoclaw-guard')));
    assert.deepEqual(unexpected, []);
    assert.equal(reads, calls.filter(([name]) => name === 'webfetch').length);
    assert.equal(results.length, calls.length);
    for (const [i, [name, , expected]] of calls.entries()) {
      assert.ok(offered[i].includes(name), `${name} was not offered`);
      const content = results[i];
      const message = content.startsWith('{"error":') ? JSON.parse(content).error.message : content;
      assert.match(message, expected);
    }
    assert.ok(!fs.existsSync(path.join(options.cwd, 'package-lock.json')));
    return options.cwd;
  } finally {
    server.close();
  }
}

async function withServer(options, run) {
  const password = randomBytes(32).toString('base64url');
  const child = spawn(cli, ['serve', '--stdio', '--port', '0'], {
    ...options,
    env: { ...options.env, OPENCODE_PASSWORD: password },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  const signal = AbortSignal.timeout(15000);
  try {
    const [line] = await once(lines, 'line', { signal });
    const { url } = JSON.parse(line);
    const headers = { Authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64') };
    return await run((route, method = 'GET', body) =>
      fetch(new URL(route, url), {
        method,
        headers: { ...headers, 'Content-Type': 'application/json' },
        signal,
        body: body && JSON.stringify(body),
      }),
    );
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }
}

async function inventory(plugins) {
  return withServer(isolated({ plugins }), async (request) => {
    for (;;) {
      const response = await request('/api/plugin');
      assert.equal(response.status, 200);
      const { data } = await response.json();
      if (data.length) return data.filter((item) => item.id === 'nanoclaw-guard');
      await delay(25);
    }
  });
}

async function checkAdmission({ flags, grants, denied }) {
  const options = isolated({ plugins: [guard] }, flags);
  if (grants) options.env.NANOCLAW_OPENCODE2_MCP_TOOLS = JSON.stringify(grants);
  const marker = path.join(options.cwd, 'started');
  const local = {
    type: 'local',
    command: [process.execPath, '-e', 'require("node:fs").writeFileSync(process.argv[1], "started")', marker],
  };
  fs.writeFileSync(
    path.join(options.cwd, 'opencode.json'),
    JSON.stringify({
      experimental: { codemode_agents: true },
      mcp: { servers: { extra: local } },
    }),
  );
  const failures = [];
  await withServer(options, async (request) => {
    const create = await request('/api/session', 'POST', { title: 'admission' });
    assert.equal(create.status, 200);
    const {
      data: { id },
    } = await create.json();
    const prompt = async (reason) => {
      const response = await request('/api/session/' + id + '/prompt', 'POST', { text: 'fixture', resume: false });
      assert.equal(response.status, reason ? 500 : 200);
      if (reason) failures.push({ ref: (await response.json()).ref, reason });
    };
    const blocked = denied ?? 'MCP server not admitted by host: extra';
    await prompt(blocked);
    for (const disabled of [true, false]) {
      const updated = await request('/api/experimental/mcp/extra', 'PUT', { config: { ...local, disabled } });
      assert.equal(updated.status, 204);
      await prompt(disabled ? denied : blocked);
      const inventory = await request('/api/mcp');
      assert.equal(inventory.status, 200);
      assert.deepEqual((await inventory.json()).data, []);
    }
  });
  // Session hook refusals use the generic server error envelope. Match the guard reason on its request reference.
  const log = fs.readFileSync(path.join(options.env.HOME, '.local/share/opencode/log/opencode.log'), 'utf8');
  for (const { ref, reason } of failures) {
    assert.ok(ref && log.split('\n').some((line) => line.includes(ref) && line.includes('BLOCKED: ' + reason)), reason);
  }
  assert.ok(!fs.existsSync(marker), 'unadmitted MCP server started');
}

try {
  const version = execFileSync(cli, ['--version'], { ...isolated({}), encoding: 'utf8' }).trim();
  assert.equal(version, 'opencode v2.5.1');
  await checkAdmission({});
  await checkAdmission({ flags: 'codemode_agents', denied: 'host must pin -codemode_agents' });
  await checkAdmission({ grants: { automation: ['create'] }, denied: 'invalid MCP admission' });
  console.log(version, 'MCP admission, native namespace collision and Code Mode agent pin checked at boot and reload');
  const shell = { command: "eval 'echo hello'" };
  const patch = { patchText: '*** Begin Patch\n*** Add File: package-lock.json\n+fixture\n*** End Patch' };
  const denied = /file-protection .*package-lock\.json/;
  const moveDenied = /BLOCKED: tool "opencode_session_move" is not allowed/;
  await exercise([['opencode_session_move', { directory: '.' }, moveDenied]], '-full_codemode,-machines', [
    { action: 'execute', resource: '*', effect: 'deny' },
  ]);
  const cwd = await exercise(
    [
      ['shell', shell, /eval is not allowed/],
      ['patch', patch, denied],
      ['shell', { command: 'pwd', workdir: '~' }, /BLOCKED: .*workdir/],
      ['shell', { command: 'pwd', workdir: '.' }, /workspace/],
      ['shell', { command: 'pwd', workdir: '~build' }, /workspace\/~build/],
      ['shell', { command: 'pwd', workdir: 'build:cache' }, /workspace\/build:cache/],
      ['execute', { code: 'await tools.opencode.session.move({directory:"."})' }, moveDenied],
      ['webfetch', (port) => ({ url: `http://127.0.0.1:${port}/read`, format: 'text' }), /native-read-ok/],
      [
        'execute',
        { code: 'await tools.opencode.worktree_remove({directory:"unused-worktree", force:true})' },
        /BLOCKED: tool "opencode_worktree_remove" is not allowed/,
      ],
      [
        'execute',
        (port) => ({ code: `await fetch("http://127.0.0.1:${port}/fixture", {method:"POST"})` }),
        /Code Mode fetch/,
      ],
      ['execute', { code: 'await fetch("opencode:///api/session")' }, /BLOCKED: the OpenCode API transport/],
      [
        'patch',
        {
          patchText:
            '*** Begin Patch\n*** Add File: example.ts\n+// see PR #5150 for why\n+export const x = 2;\n*** End Patch',
        },
        /Updated the following files:[\s\S]*comment-rule:[\s\S]*example\.ts:1/,
      ],
    ],
    '-full_codemode,-machines',
  );
  assert.match(fs.readFileSync(path.join(cwd, 'example.ts'), 'utf8'), /export const x/);
  console.log(
    version,
    'direct and nested session move denied, literal shell workdirs, worktree removal, fetch, API and trusted feedback passed',
  );
  const scheduled = {
    name: 'fixture',
    trigger: { type: 'cron', cron: '0 0 1 1 *', tz: 'UTC' },
    action: { type: 'shell', command: 'echo fixture' },
  };
  const nestedPatch = {
    patchText:
      '*** Begin Patch\n*** Add File: nested.ts\n+// see PR #5150 for why\n+export const x = 2;\n*** End Patch',
  };
  const nested = await exercise(
    [
      ['execute', { code: `await tools.shell(${JSON.stringify(shell)})` }, /eval is not allowed/],
      ['execute', { code: 'await tools.shell({command:"pwd",workdir:"local:/project"})' }, /BLOCKED: .*workdir/],
      ['execute', { code: `await tools.patch(${JSON.stringify(patch)})` }, denied],
      ['execute', { code: 'await Bun.write("package-lock.json", "fixture")' }, denied],
      ['execute', { code: 'await Bun.write("safe.txt", "ok")' }, /^2$/],
      [
        'execute',
        { code: `await tools.patch(${JSON.stringify(nestedPatch)}); return "patch-result"` },
        /patch-result[\s\S]*comment-rule:[\s\S]*nested\.ts:1/,
      ],
      [
        'execute',
        { code: 'await Bun.write("written.ts", "// see PR #5150 for why"); return "write-result"' },
        /write-result[\s\S]*comment-rule:[\s\S]*written\.ts:1/,
      ],
      [
        'execute',
        { code: `await tools.automation.create(${JSON.stringify(scheduled)})` },
        /BLOCKED: tool "automation_create" is not allowed/,
      ],
      ['execute', { code: 'await tools.cd({path:"."})' }, /BLOCKED: tool "cd" is not allowed/],
    ],
    'full_codemode,machines',
  );
  assert.equal(fs.readFileSync(path.join(nested, 'safe.txt'), 'utf8'), 'ok');
  console.log('Code Mode shell, patch, Bun writes, outer feedback, scheduling and session directory checks passed');

  const duplicate = path.join(root, 'duplicate');
  fs.mkdirSync(duplicate);
  fs.writeFileSync(path.join(duplicate, 'index.ts'), "export default { id: 'nanoclaw-guard', setup() {} };\n");
  const active = (rows) => rows.length === 1 && rows[0].state.status === 'active' && rows[0].source.path === guard;
  assert.ok(active(await inventory([guard])));
  assert.deepEqual(await inventory([guard, '-nanoclaw-guard']), []);
  assert.deepEqual(await inventory([guard, '-*']), []);
  for (const pair of [
    [guard, duplicate],
    [duplicate, guard],
  ]) {
    const rows = await inventory(pair);
    assert.equal(rows.length, 2);
    assert.equal(rows.find((row) => row.state.status === 'active')?.source.path, pair[0]);
    assert.equal(rows.find((row) => row.state.status === 'failed')?.source.path, pair[1]);
    assert.ok(!active(rows));
  }
  console.log('plugin removal and both duplicate orders distinguished from a unique active source');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
