import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOCAL_APPROVAL_HANDOFF } from './codex-guard';
import { findFreshTeamAutoSentinel } from './guard-policy';

const GUARD = join(import.meta.dir, 'codex-guard.ts');
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

interface GuardResult {
  status: number;
  stderr: string;
  output: any;
}

async function runGuard(input: unknown, env: Record<string, string> = {}): Promise<GuardResult> {
  const proc = Bun.spawn(['bun', 'run', GUARD, 'PreToolUse'], {
    stdin: new Blob([typeof input === 'string' ? input : JSON.stringify(input)]),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...env },
  });
  const status = await proc.exited;
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  return { status, stderr, output: JSON.parse(stdout) };
}

function shell(command: unknown): Record<string, unknown> {
  return {
    hook_event_name: 'PreToolUse',
    tool_name: 'exec_command',
    tool_input: { command },
  };
}

function expectDecision(result: GuardResult, decision: 'deny', reason: RegExp): void {
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.output.hookSpecificOutput?.hookEventName).toBe('PreToolUse');
  expect(result.output.hookSpecificOutput?.permissionDecision).toBe(decision);
  expect(result.output.hookSpecificOutput?.permissionDecisionReason).toMatch(reason);
}

describe('Codex local approval transport', () => {
  test('a null hook input is denied for any event, before the event is read', async () => {
    const proc = Bun.spawn(['bun', 'run', GUARD, 'PostToolUse'], { stdin: new Blob(['null']), stdout: 'pipe', stderr: 'pipe' });
    expect(await proc.exited).toBe(0);
    const output = JSON.parse(await new Response(proc.stdout).text());
    expect(output.hookSpecificOutput?.permissionDecision).toBe('deny');
  });

  test('allows safe commands', async () => {
    expect((await runGuard(shell('git status'))).output).toEqual({ continue: true });
  });

  test('holds a raw Render API delete and passes a read', async () => {
    const url = 'https://api.render.com/v1/postgres/dpg-example';
    expectDecision(await runGuard(shell(`curl -X DELETE ${url}`)), 'deny', /Render keeps no backup/);
    expect((await runGuard(shell(`curl ${url}`))).output).toEqual({ continue: true });
  });

  test('denies destructive commands with a hand-off, since Codex rejects ask', async () => {
    const result = await runGuard(shell('terraform destroy'));
    expectDecision(result, 'deny', /terraform/i);
    expect(result.output.hookSpecificOutput.permissionDecisionReason).toContain(LOCAL_APPROVAL_HANDOFF);
    expect(result.output.hookSpecificOutput.permissionDecisionReason).toContain(
      'If you approve: Destroys every resource this Terraform state manages.',
    );
  });

  test('denies git mutations inside read-only repo snapshots', async () => {
    expectDecision(
      await runGuard(shell('git -C /workspace/workgroup/APP-REPO checkout -b feature')),
      'deny',
      /snapshot/i,
    );
    expect(
      (await runGuard(shell('git -C /workspace/workgroup/.worktrees/shared commit -m x'))).output,
    ).toEqual({ continue: true });
    expect(
      (await runGuard(shell(
        'git --no-optional-locks -C /workspace/worktrees/APP-REPO apply --check /workspace/workgroup/artifacts/demo/change.patch',
      ))).output,
    ).toEqual({ continue: true });
  });

  test('denies skipping or disabling git hooks', async () => {
    for (const command of [
      'git commit --no-verify -m x',
      'git commit -n -m x',
      'git push --no-verify origin feature',
      'git -c core.hooksPath=/dev/null commit -m x',
      'HUSKY=0 git commit -m x',
      'git --config-env core.hooksPath=EMPTY commit -m x',
      'git config --remove-section core',
      'env -u FOO git push --no-verify origin main',
      'git -c bootstrap.boundaryChecker= push origin feature',
    ]) {
      expectDecision(await runGuard(shell(command)), 'deny', /git hooks/i);
    }
    for (const command of ['git push -n origin feature', 'git commit -m --no-verify', 'git config --get core.hooksPath scripts/hooks']) {
      expect((await runGuard(shell(command))).output).toEqual({ continue: true });
    }
  });

  test('denies outbound email with a hand-off, since Codex rejects ask', async () => {
    expectDecision(
      await runGuard(shell('gws gmail +send --to ops@example.com --subject report')),
      'deny',
      /email send to ops@example.com/i,
    );
  });

  test("denies a Slack post in a listed person's name with a hand-off", async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-send-scope-'));
    temporaryRoots.push(root);
    writeFileSync(join(root, 'send-scope.json'), JSON.stringify({ slack: { workgroups: ['acme'] } }));
    const post = `curl https://slack.com/api/chat.postMessage --json '{"channel":"C1","text":"Numbers are in."}'`;
    expectDecision(
      await runGuard(shell(post), { BOOTSTRAP_SEND_SCOPE_FILE: join(root, 'send-scope.json'), NANOCLAW_WORKGROUP_ID: 'acme' }),
      'deny',
      /Slack post in your name \(chat\.postMessage\)[\s\S]*Numbers are in\./,
    );
    const unread = await runGuard(
      shell(`${post}; curl "https://slack.com/api/$M"`),
      { BOOTSTRAP_SEND_SCOPE_FILE: join(root, 'send-scope.json'), NANOCLAW_WORKGROUP_ID: 'acme' },
    );
    expectDecision(unread, 'deny', /^BLOCKED: Slack call refused: the guard can't read which Slack API method/);
    expect(JSON.stringify(unread.output)).not.toContain('Numbers are in.');
  });

  test('denies snow SQL the shell fills in, with the fix and no hand-off', async () => {
    expectDecision(
      await runGuard(shell('snow sql -c acme_prod -q "$SQL"')),
      'deny',
      /^BLOCKED: Snowflake SQL refused: [\s\S]*snow sql -f <file>\.$/,
    );
  });

  test.each([
    ['send_email', { to: 'ops@example.com', subject: 'Report', body: 'quarterly numbers attached' }],
    ['mcp__gmail__reply_email', { recipient: 'ops@example.com', subject: 'Re: Report' }],
    ['gmail_send_draft_email', { to_email: 'ops@example.com' }],
  ])('asks through the native protocol for %s', async (toolName, toolInput) => {
    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: toolName,
      tool_input: toolInput,
    });
    expectDecision(result, 'deny', /email (?:send|reply) to ops@example.com/i);
  });

  test('the native send_email hand-off shows the message body', async () => {
    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: 'send_email',
      tool_input: { to: 'ops@example.com', subject: 'Report', body: 'quarterly numbers attached' },
    });
    expect(result.output.hookSpecificOutput.permissionDecisionReason).toContain('> quarterly numbers attached');
  });

  test('a gate reason holding a lone surrogate leaves as a well-formed string', async () => {
    const subject = 'Report ' + String.fromCharCode(0xD800) + ' draft';
    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: 'send_email',
      tool_input: { to: 'ops@example.com', subject, body: 'quarterly numbers attached' },
    });
    expectDecision(result, 'deny', /email send to ops@example.com/i);
    expect(result.output.hookSpecificOutput.permissionDecisionReason.isWellFormed()).toBe(true);
  });

  test.each(['gmail_create_draft_reply', 'gmail_search_emails', 'read_email_thread', 'send_message'])(
    'allows non-delivering native tool %s',
    async (toolName) => {
      const result = await runGuard({
        hook_event_name: 'PreToolUse',
        tool_name: toolName,
        tool_input: {},
      });
      expect(result.output).toEqual({ continue: true });
    },
  );

  test('allows scheduled native email sends under the existing automation policy', async () => {
    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: 'send_email',
      tool_input: { to: 'ops@example.com' },
    }, { NANOCLAW_IS_SCHEDULED_TASK: '1' });
    expect(result.output).toEqual({ continue: true });
  });

  test('refuses a destructive verb sharing its command with an email send before any approval', async () => {
    const result = await runGuard(
      shell('terraform destroy && gws gmail +send --to ops@example.com --subject done'),
    );
    expectDecision(result, 'deny', /Email send refused: run it as its own Bash command/);
  });

  test('accepts array-form command inputs', async () => {
    expectDecision(await runGuard(shell(['terraform', 'destroy'])), 'deny', /terraform/i);
  });

  test('judges the script of a shell-wrapped array command, not the wrapper', async () => {
    expect((await runGuard(shell(['bash', '-lc', 'git status']))).output).toEqual({ continue: true });
    expectDecision(await runGuard(shell(['/bin/bash', '-lc', 'terraform destroy'])), 'deny', /terraform/i);
    expectDecision(await runGuard(shell(['bash', '-lc', 'rm -rf ~/.codex/skills'])), 'deny', /blocked/i);
  });

  test('keeps the word boundaries of an array command', async () => {
    expect((await runGuard(shell(['echo', 'a; rm -rf ~/.codex/skills']))).output).toEqual({ continue: true });
    expectDecision(await runGuard(shell(['bash', '-c', 'echo hi', 'extra'])), 'deny', /inline/i);
  });

  test('denies a shell command it cannot read', async () => {
    expectDecision(await runGuard(shell({ script: 'rm -rf /' })), 'deny', /failed closed/i);
  });
});

describe('Codex hard blocks', () => {
  test.each([
    ['touch /tmp/.claude-destructive-gate/abc', /self-approval/i],
    ["python -c 'import snowflake.connector'", /snowflake\.connector/i],
    ['git clone https://github.com/a/b /workspace/agent/b', /managed/i],
    ['rm -rf ~/.agents/skills', /blocked/i],
    ['rm -rf ~/.codex/skills', /blocked/i],
  ])('%s', async (command, reason) => {
    expectDecision(await runGuard(shell(command)), 'deny', reason);
  });

  test('checks staging against the shell workdir, not the hook process directory', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-conflict-'));
    temporaryRoots.push(root);
    mkdirSync(join(root, '.git', 'MERGE_HEAD'), { recursive: true });
    const input = (toolInput: Record<string, unknown>, cwd: string) => ({
      hook_event_name: 'PreToolUse', tool_name: 'exec_command', cwd, tool_input: toolInput,
    });
    expectDecision(await runGuard(input({ cmd: 'git add -A' }, root)), 'deny', /by name/);
    expectDecision(await runGuard(input({ cmd: 'git add -A', workdir: root }, tmpdir())), 'deny', /by name/);
  });

  test('fails closed on malformed hook input', async () => {
    expectDecision(await runGuard('{not-json'), 'deny', /blocked/i);
  });
});

describe('Codex team-auto input guard', () => {
  function teamAutoFixture(): { root: string; sentinel: string } {
    const root = mkdtempSync(join(tmpdir(), 'codex-team-auto-hook-'));
    temporaryRoots.push(root);
    const featureDir = join(root, 'docs', 'specs', 'auth');
    mkdirSync(featureDir, { recursive: true });
    const sentinel = join(featureDir, '.team-auto-active');
    writeFileSync(sentinel, '');
    return { root, sentinel };
  }

  test('denies native user-input requests while a fresh sentinel exists', async () => {
    const { root, sentinel } = teamAutoFixture();
    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: 'request_user_input',
      tool_input: { questions: [] },
      cwd: join(root, 'packages', 'app'),
    });

    expectDecision(result, 'deny', /request_user_input is disabled/i);
    expect(result.output.hookSpecificOutput.permissionDecisionReason).toContain(sentinel);
  });

  test('recognizes namespaced user-input tool names', async () => {
    const { root } = teamAutoFixture();
    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: 'functions.request_user_input',
      tool_input: { questions: [] },
      cwd: root,
    });

    expectDecision(result, 'deny', /team-auto/i);
  });

  test('allows user-input requests only after the sentinel is stale for two hours', async () => {
    const { root, sentinel } = teamAutoFixture();
    const stale = new Date(Date.now() - 121 * 60 * 1000);
    utimesSync(sentinel, stale, stale);

    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: 'request_user_input',
      tool_input: { questions: [] },
      cwd: root,
    });
    expect(result.output).toEqual({ continue: true });
  });

  test('names run.md and no retired recovery artifacts', async () => {
    const { root } = teamAutoFixture();
    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: 'request_user_input',
      tool_input: { questions: [] },
      cwd: root,
    });

    const reason = result.output.hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain('docs/specs/<feature>/run.md');
    expect(reason).not.toContain('auto-pause.md');
    expect(reason).not.toContain('decisions.yaml');
  });

  test('allows non-input tools and exposes the sentinel lookup for direct checks', async () => {
    const { root, sentinel } = teamAutoFixture();
    expect(findFreshTeamAutoSentinel(root)).toBe(sentinel);

    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: 'read_file',
      tool_input: { path: 'README.md' },
      cwd: root,
    });
    expect(result.output).toEqual({ continue: true });
  });

  test('supports the explicit debugging bypass', async () => {
    const { root } = teamAutoFixture();
    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: 'request_user_input',
      tool_input: { questions: [] },
      cwd: root,
    }, { SKIP_TEAM_AUTO_ASKBLOCK: '1' });
    expect(result.output).toEqual({ continue: true });
  });
});

describe('Codex protected edits', () => {
  test.each([
    ['apply_patch', { patch: '*** Update File: /workspace/repo/terraform/main.tf\n' }, /terraform\/main\.tf/],
    ['apply_patch', { command: '*** Begin Patch\n*** Update File: .env\n@@\n-A=1\n+A=2\n*** End Patch' }, /\.env/],
    ['write_file', { path: 'C:\\repo\\infra\\terraform\\prod.tf' }, /infra\\terraform\\prod\.tf/],
    ['write_file', { path: '.env' }, /\.env/],
  ])('blocks %s input', async (toolName, toolInput, reason) => {
    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: toolName,
      tool_input: toolInput,
    });
    expectDecision(result, 'deny', reason);
  });

  test('denies a shell write into a protected file and allows one into an ordinary file', async () => {
    expectDecision(await runGuard(shell('echo EXAMPLE=1 > .env')), 'deny', /file-protection — '\.env'/);
    expect((await runGuard(shell('echo note > notes.txt'))).output).toEqual({ continue: true });
  });

  test('allows ordinary edits', async () => {
    const result = await runGuard({
      hook_event_name: 'PreToolUse',
      tool_name: 'write_file',
      tool_input: { path: 'src/index.ts' },
    });
    expect(result.output).toEqual({ continue: true });
  });
});

describe('Codex: a onecli command that prints a credential', () => {
  test('is denied, naming the safe listing', async () => {
    expectDecision(await runGuard(shell('onecli agents list | head -60')), 'deny', /onecli agents list --fields id,identifier,name/);
  });
});
