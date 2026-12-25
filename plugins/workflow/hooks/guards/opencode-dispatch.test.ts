import { describe, test, expect, mock, spyOn, afterEach, beforeEach } from 'bun:test';

// ── C2: OpenCode dispatch-coverage at the REAL entrypoint ─────────────────────
// These tests drive NanoclawGuard()['tool.execute.before'] — the actual opencode
// `tool.execute.before` hook — table-driven over every migrated command-guard
// (self-approval, snowflake, email-gate, git-clone) plus destructive and
// file-protection. They assert four things the per-evaluator suites cannot, all
// at the wired entrypoint:
//   1. correct OUTCOME per guard class (block / gate / allow),
//   2. chain ORDERING (self-approval → snowflake → git-clone → destructive →
//      email), observable via "earlier guard's message wins" composites,
//   3. per-gate ACTION (email → request_bash_gate, destructive →
//      request_destructive_gate),
//   4. the guard-ABSENCE direction — with a missing OR malformed core injected,
//      the entrypoint FAILS CLOSED (NanoclawGuard throws via assertCoreExports);
//      it never silently allows.
//
// Group B's opencode-guard.test.ts pins the gateBashOrThrow wrapper contract;
// this file pins the same guards as observed through the real hook object that
// opencode actually invokes (input/output shape included), and adds the
// imported-core fail-closed direction (B's B3 only exercises assertCoreExports
// directly with hand-built objects).

import { CARDED_EMAIL_SEND, withHostRecords } from '../test-support/email-send-fixture';

const CORE = './block-destructive-core';
const EMAIL_CORE = './email-gate-core';

// CRITICAL (learned from Group B): `mock.restore()` does NOT undo `mock.module()`
// (Bun docs). A leaked module mock poisons sibling files that `await import(CORE)`
// (conformance, block-destructive, evaluators, email-gate tests). Capture the
// pristine modules ONCE here, before any test mocks them, and restore the
// registry back via `mock.module(path, () => REAL)` in every afterEach.
const REAL_CORE = { ...(await import(CORE)) };
const REAL_EMAIL = { ...(await import(EMAIL_CORE)) };

function restoreModules(): void {
  mock.restore(); // restores spies/fn mocks
  mock.module(CORE, () => REAL_CORE); // un-leak (restore doesn't cover mock.module)
  mock.module(EMAIL_CORE, () => REAL_EMAIL);
}

type BeforeHook = (
  input: { tool: string; sessionID: string; callID: string },
  output: { args: Record<string, unknown> },
) => Promise<void>;

/**
 * Load the real opencode-guard entrypoint with the destructive + email
 * session-DB gates stubbed so `gate` outcomes are deterministic (the test env
 * has no /workspace session DBs). Each stub records the staged gate ACTION so a
 * gate can be proven to route through the correct primitive
 * (request_destructive_gate vs request_bash_gate). Gates return 'approved' so a
 * gated command does NOT throw — distinguishing it from a block (which throws).
 */
/** A plugin context whose OpenCode client lists `localTools` as the registered (non-MCP) tool ids. */
function pluginContext(localTools: string[]) {
  return { directory: '/repo', client: { tool: { ids: async () => ({ data: localTools }) } } };
}

type Decision = 'approved' | 'denied' | 'timeout';

function stubGates(decision: Decision, refusal?: string) {
  // With `refusal`, each gate reports it through the callback OpenCode handed it, as the core does for an approval that
  // names another request, and answers 'denied'.
  const refuse = (onRefused?: (refusal: string) => void): 'approved' | 'denied' | 'timeout' => {
    if (refusal === undefined) return decision;
    onRefused?.(refusal);
    return 'denied';
  };
  const stagedActions: string[] = [];
  const stagedSummaries: Array<string | undefined> = [];
  const stagedSendParts: Array<string[] | undefined> = [];
  const stagedCards: Array<{ pureSend?: boolean } | undefined> = [];
  mock.module(CORE, () => ({
    ...REAL_CORE,
    // The destructive gate path is guarded by `else if (IS_NANOCLAW)`; force it
    // true so a gated destructive verb reaches runNanoclawGate (the test env has
    // no /workspace session DBs, so the real IS_NANOCLAW is false → the
    // non-NanoClaw fallback would throw before staging). Named-import binding, so
    // mock.module redirects it on re-import.
    IS_NANOCLAW: true,
    // No real gate-file under /tmp/.claude-destructive-gate → keep the bypass off
    // so the chain takes the runNanoclawGate branch deterministically.
    consumeGateApproval: (): boolean => false,
    runNanoclawGateAsync: async (
      _command: string,
      _reason: string,
      _onStagingError?: (error: unknown) => void,
      _toolUseId?: string,
      _cwd?: string,
      onRefused?: (refusal: string) => void,
    ): Promise<'approved' | 'denied' | 'timeout'> => {
      stagedActions.push('request_destructive_gate');
      return refuse(onRefused);
    },
    runEmailGateAsync: async (
      _command: string,
      _reason: string,
      _onStagingError?: (error: unknown) => void,
      summary?: string,
      _toolUseId?: string,
      _card?: unknown,
      draft?: { onChanged: (refusal: string) => void },
    ): Promise<'approved' | 'denied' | 'timeout'> => {
      stagedActions.push('request_bash_gate');
      stagedSummaries.push(summary);
      return refuse(draft?.onChanged);
    },
    runSendGateAsync: async (
      _command: string,
      _reason: string,
      _onStagingError?: (error: unknown) => void,
      _summary?: string,
      _toolUseId?: string,
      send?: { sendParts?: string[]; pureSend?: boolean },
      payload?: { onChanged: (refusal: string) => void },
    ): Promise<'approved' | 'denied' | 'timeout'> => {
      stagedActions.push('request_send_gate');
      stagedSendParts.push(send?.sendParts);
      stagedCards.push(send);
      return refuse(payload?.onChanged);
    },
    // Belt-and-suspenders: never let a real DB poll run.
    pollDeliveredSteps: function* (): Generator<number, Decision, void> {
      return decision;
    },
  }));
  mock.module(EMAIL_CORE, () => withHostRecords(REAL_EMAIL));
  return { stagedActions, stagedSummaries, stagedSendParts, stagedCards };
}

async function loadEntrypoint(decision: Decision = 'approved', ctx?: unknown, refusal?: string) {
  const staged = stubGates(decision, refusal);
  const { NanoclawGuard } = await import('./opencode-guard-core');
  const hooks = await NanoclawGuard(ctx as Parameters<typeof NanoclawGuard>[0]);
  const before = hooks['tool.execute.before'] as BeforeHook;
  const runBash = (command: string) =>
    before({ tool: 'bash', sessionID: 's', callID: 'c' }, { args: { command } });
  const runEdit = (path: string, tool = 'write') =>
    before({ tool, sessionID: 's', callID: 'c' }, { args: { path } });
  const runTool = (tool: string, args: Record<string, unknown> = {}) =>
    before({ tool, sessionID: 's', callID: 'c' }, { args });
  return { hooks: hooks as typeof hooks & { config: (cfg: { mcp?: Record<string, unknown> }) => Promise<void> }, before, runBash, runEdit, runTool, ...staged };
}

type V2Context = Parameters<typeof import('./opencode2/index').default.setup>[0];
type Before = Parameters<V2Context['tool']['hook']>[1];
type Evaluate = Parameters<V2Context['permission']['hook']>[1];

async function loadV2(decision: Decision = 'approved', directory = '/repo', registration?: () => void) {
  const staged = stubGates(decision);
  const { default: plugin } = await import('./opencode2/index');
  let before!: Before;
  let evaluate!: Evaluate;
  const sessionHooks = new Map<string, () => void>();
  let rebuild!: Parameters<V2Context['mcp']['transform']>[0];
  function reload(config: Record<string, { disabled?: boolean }>) {
    const effective = new Map(Object.entries(config));
    rebuild({ list: () => [...effective], remove: name => { effective.delete(name); } });
    return [...effective.keys()];
  }
  const servers = [{ name: 'mail.box', status: { status: 'connected' } }];
  await plugin.setup({
    location: { directory },
    session: { hook: async (name, hook) => { sessionHooks.set(name, hook); } },
    mcp: {
      list: async () => ({ data: servers }),
      transform: async (callback) => { rebuild = callback; reload({}); },
    },
    tool: { hook: async (name, hook) => {
      expect(name).toBe('execute.before');
      before = hook;
    } },
    permission: { hook: async (name, hook) => {
      expect(name).toBe('evaluate');
      registration?.();
      evaluate = hook;
    } },
  });
  const dispatch = (tool: string, input: unknown, codemode = false, info?: Parameters<Before>[0]['info']) => {
    const event = { tool, input, info, codemode, agent: 'review', sessionID: 'session-child', id: 'call', messageID: 'msg' };
    return before(event);
  };
  const prompt = () => sessionHooks.get('prompt')!();
  const model = () => sessionHooks.get('experimental.model.resolve')!();
  return { ...staged, dispatch, evaluate, servers, reload, prompt, model };
}

// Representative input per guard class, with its expected outcome at the
// entrypoint. `gate` rows must NOT throw (stub returns approved) but MUST stage.
interface GuardRow {
  name: string;
  command: string;
  outcome: 'block' | 'gate' | 'allow';
  // For block rows, the thrown message must match this.
  throws?: RegExp;
  // For gate rows, the staged action the chain must emit.
  stagedAction?: 'request_destructive_gate' | 'request_bash_gate';
}

const BASH_ROWS: GuardRow[] = [
  {
    name: 'file-protection (shell redirect)',
    command: 'echo EXAMPLE=1 > .env',
    outcome: 'block',
    throws: /file-protection — '\.env'/,
  },
  {
    name: 'self-approval',
    command: 'touch .claude-destructive-gate',
    outcome: 'block',
    throws: /self-approval/i,
  },
  {
    name: 'snowflake',
    command: "python -c 'import snowflake.connector'",
    outcome: 'block',
    throws: /snowflake\.connector|snow sql/i,
  },
  {
    name: 'git-clone (managed dir)',
    command: 'git clone https://github.com/a/b /workspace/agent/repos/b',
    outcome: 'block',
    throws: /clone_repo|create_worktree|managed/i,
  },
  {
    name: 'destructive (hard block — eval)',
    command: "eval 'echo hi'",
    outcome: 'block',
    throws: /eval is not allowed/i,
  },
  {
    name: 'destructive (gate — terraform destroy)',
    command: 'terraform destroy -auto-approve',
    outcome: 'gate',
    stagedAction: 'request_destructive_gate',
  },
  {
    name: 'email (gate — gws send)',
    command: CARDED_EMAIL_SEND,
    outcome: 'gate',
    stagedAction: 'request_bash_gate',
  },
  { name: 'safe bash (allow)', command: 'ls -la', outcome: 'allow' },
];

describe('test_oc_dispatch_each_guard', () => {
  const prevScheduled = process.env.NANOCLAW_IS_SCHEDULED_TASK;
  beforeEach(() => {
    delete process.env.NANOCLAW_IS_SCHEDULED_TASK; // interactive context
  });
  afterEach(() => {
    restoreModules();
    if (prevScheduled === undefined) delete process.env.NANOCLAW_IS_SCHEDULED_TASK;
    else process.env.NANOCLAW_IS_SCHEDULED_TASK = prevScheduled;
  });

  for (const row of BASH_ROWS) {
    test(`${row.name} → ${row.outcome} at the real entrypoint`, async () => {
      const { runBash, stagedActions } = await loadEntrypoint('approved');
      if (row.outcome === 'block') {
        await expect(runBash(row.command)).rejects.toThrow(row.throws!);
        // A hard block must throw BEFORE any gate is staged.
        expect(stagedActions).toHaveLength(0);
      } else if (row.outcome === 'gate') {
        // Stub returns approved → the gated command resolves without throwing,
        // but it must have staged exactly its gate action.
        await runBash(row.command);
        expect(stagedActions).toEqual([row.stagedAction!]);
      } else {
        await runBash(row.command);
        expect(stagedActions).toHaveLength(0);
      }
    });
  }

  test('file-protection blocks a protected edit at the entrypoint', async () => {
    const { runEdit, stagedActions } = await loadEntrypoint('approved');
    await expect(runEdit('.env')).rejects.toThrow(/file-protection/i);
    await expect(runEdit(`${import.meta.dir}/opencode-guard.ts`)).rejects.toThrow(/This is the live guard or its source\. Edit a worktree and open a PR\./);
    expect(stagedActions).toHaveLength(0);
    // A safe edit passes cleanly.
    await runEdit('src/index.ts');
  });
});

describe('test_oc_dispatch_action_per_gate', () => {
  const prevFlags = process.env.OPENCODE_FLAGS;
  const prevScheduled = process.env.NANOCLAW_IS_SCHEDULED_TASK;
  beforeEach(() => {
    process.env.OPENCODE_FLAGS = '-codemode_agents';
    delete process.env.NANOCLAW_IS_SCHEDULED_TASK;
  });
  afterEach(() => {
    if (prevFlags === undefined) delete process.env.OPENCODE_FLAGS;
    else process.env.OPENCODE_FLAGS = prevFlags;
    restoreModules();
    if (prevScheduled === undefined) delete process.env.NANOCLAW_IS_SCHEDULED_TASK;
    else process.env.NANOCLAW_IS_SCHEDULED_TASK = prevScheduled;
  });

  test('email send → request_bash_gate (NOT request_destructive_gate)', async () => {
    const { runBash, stagedActions } = await loadEntrypoint('approved');
    await runBash(CARDED_EMAIL_SEND);
    expect(stagedActions).toEqual(['request_bash_gate']);
  });

  test('native email send → request_bash_gate and shows the body', async () => {
    const { runTool, stagedActions, stagedSummaries } = await loadEntrypoint('approved');
    await runTool('send_email', {
      to: 'a@example.com',
      subject: 'Status',
      body: 'quarterly numbers attached',
    });
    expect(stagedActions).toEqual(['request_bash_gate']);
    expect(stagedSummaries[0]).toContain('a@example.com');
    expect(stagedSummaries[0]).toContain('Status');
    expect(stagedSummaries[0]).toContain('> quarterly numbers attached');
  });

  test('native draft creation and read-only Gmail tools do not stage', async () => {
    const { runTool, stagedActions } = await loadEntrypoint('approved');
    await runTool('gmail_create_draft_reply', { to: 'a@example.com' });
    await runTool('gmail_search_emails', { query: 'from:a@example.com' });
    expect(stagedActions).toHaveLength(0);
  });

  const SLACK_POST = `curl https://slack.com/api/chat.postMessage --json '{"channel":"CEXAMPLE1","text":"Numbers are in."}'`;
  async function withSendScope(scope: unknown, workgroup: string, run: () => Promise<void>) {
    const { mkdtempSync, rmSync, writeFileSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');
    const dir = mkdtempSync(join(tmpdir(), 'oc-send-scope-'));
    const saved = { scope: process.env.BOOTSTRAP_SEND_SCOPE_FILE, workgroup: process.env.NANOCLAW_WORKGROUP_ID };
    try {
      writeFileSync(join(dir, 'send-scope.json'), JSON.stringify(scope));
      process.env.BOOTSTRAP_SEND_SCOPE_FILE = join(dir, 'send-scope.json');
      process.env.NANOCLAW_WORKGROUP_ID = workgroup;
      await run();
    } finally {
      for (const [key, value] of [['BOOTSTRAP_SEND_SCOPE_FILE', saved.scope], ['NANOCLAW_WORKGROUP_ID', saved.workgroup]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test('an email with no answer in time gets its own text, and every other gate keeps the one it had', async () => {
    const noAnswer = "No answer came in time, so this email has not been sent. Don't retry, don't send it another way, and don't ask the person again. If its card is still open, a message here will say so, and another will bring the answer. If no message comes, the card has closed: say in your reply that the email was not sent.";
    const { runBash, runTool } = await loadEntrypoint('timeout');
    await expect(runBash(CARDED_EMAIL_SEND)).rejects.toThrow(` — ${noAnswer}`);
    await expect(runTool('gmail_send_email', { to: 'pat@example.com', body: 'Hi' })).rejects.toThrow(` — ${noAnswer}`);
    await expect(runBash('terraform destroy')).rejects.toThrow(' — Timed out waiting for user approval. Do not retry.');
    await withSendScope({ slack: { workgroups: ['acme'] } }, 'acme', async () => {
      await expect(runBash(SLACK_POST)).rejects.toThrow(' — Timed out waiting for admin approval. Do not retry — ask the user.');
    });
  });

  test('OpenCode 2 routes a nested Slack post through the send gate', async () => {
    await withSendScope({ slack: { workgroups: ['acme'] } }, 'acme', async () => {
      const { dispatch, stagedActions, stagedSendParts } = await loadV2('denied');
      await expect(dispatch('shell', { command: SLACK_POST }, true)).rejects.toThrow(/Cancelled/);
      expect(stagedActions).toEqual(['request_send_gate']);
      expect(stagedSendParts).toEqual([['Numbers are in.', 'channel=CEXAMPLE1']]);
    });
  });

  test("a Slack post in a listed person's name → request_send_gate with its text", async () => {
    await withSendScope({ slack: { workgroups: ['acme'] } }, 'acme', async () => {
      const { runBash, stagedActions, stagedSendParts } = await loadEntrypoint('approved');
      await runBash(SLACK_POST);
      expect(stagedActions).toEqual(['request_send_gate']);
      expect(stagedSendParts).toEqual([['Numbers are in.', 'channel=CEXAMPLE1']]);
    });
  });

  test("a Slack post as a listed OneCLI identity mapped to someone other than the workgroup's person is refused before any gate stages", async () => {
    await withSendScope({ slack: { workgroups: [{ id: 'other', person: 'pat' }], onecliAgents: [{ id: 'ag-acme', person: 'lee' }] } }, 'other', async () => {
      const { runBash, stagedActions } = await loadEntrypoint('approved');
      await expect(runBash(`onecli run --agent ag-acme -- ${SLACK_POST}`)).rejects.toThrow(/posts as the OneCLI identity `ag-acme`/);
      expect(stagedActions).toEqual([]);
    });
  });

  test('a Slack post that writes out a token is refused with fixed text before any gate stages', async () => {
    await withSendScope({ slack: { workgroups: ['acme'] } }, 'acme', async () => {
      const { runBash, stagedActions } = await loadEntrypoint('approved');
      await expect(runBash(`curl -H 'Authorization: Bearer xoxp-0000-0000-EXAMPLE' https://slack.com/api/chat.postMessage --json '{"channel":"CEXAMPLE1","text":"hi"}'`)).rejects.toThrow(`BLOCKED: ${REAL_CORE.LITERAL_CREDENTIAL_REASON}`);
      expect(stagedActions).toEqual([]);
    });
  });

  test('the same post with its token in a variable stages its card', async () => {
    await withSendScope({ slack: { workgroups: ['acme'] } }, 'acme', async () => {
      const { runBash, stagedActions } = await loadEntrypoint('approved');
      await runBash(`curl -H "Authorization: Bearer $SLACK_TOKEN" https://slack.com/api/chat.postMessage --json '{"channel":"CEXAMPLE1","text":"hi"}'`);
      expect(stagedActions).toEqual(['request_send_gate']);
    });
  });

  test('a Slack post the card shows whole is staged with the mark that the card needs no command', async () => {
    await withSendScope({ slack: { workgroups: ['acme'] } }, 'acme', async () => {
      const { runBash, stagedActions, stagedCards } = await loadEntrypoint('approved');
      await runBash(`${SLACK_POST} | jq -r '.ok'`);
      expect(stagedActions).toEqual(['request_send_gate']);
      expect(stagedCards[0]?.pureSend).toBe(true);
    });
  });

  const REFUSAL = "Refused: the host's approval does not name the request this hook staged";
  test.each([
    ['a destructive command', (run: Awaited<ReturnType<typeof loadEntrypoint>>) => run.runBash('terraform destroy -auto-approve')],
    ['an email send', (run: Awaited<ReturnType<typeof loadEntrypoint>>) => run.runBash(CARDED_EMAIL_SEND)],
    ['a Slack post', (run: Awaited<ReturnType<typeof loadEntrypoint>>) => run.runBash(SLACK_POST)],
    ['a native email send', (run: Awaited<ReturnType<typeof loadEntrypoint>>) => run.runTool('send_email', { to: 'a@example.com', subject: 'Status', body: 'numbers' })],
  ] as const)('%s whose approval names another request reports that refusal, not a cancellation', async (_label, send) => {
    await withSendScope({ slack: { workgroups: ['acme'] } }, 'acme', async () => {
      await expect(send(await loadEntrypoint('approved', undefined, REFUSAL))).rejects.toThrow(`BLOCKED: ${REFUSAL}`);
    });
  });

  test('destructive gate → request_destructive_gate (NOT request_bash_gate)', async () => {
    const { runBash, stagedActions } = await loadEntrypoint('approved');
    await runBash('terraform destroy -auto-approve');
    expect(stagedActions).toEqual(['request_destructive_gate']);
  });

  test('a destructive verb sharing its command with an email send is refused before either gate stages', async () => {
    const { runBash, stagedActions } = await loadEntrypoint('approved');
    await expect(runBash('terraform destroy -auto-approve && gws gmail +send --to a@example.com')).rejects.toThrow(
      /Email send refused: run it as its own Bash command/,
    );
    expect(stagedActions).toEqual([]);
  });
});

describe('test_oc_dispatch_chain_order', () => {
  const prevScheduled = process.env.NANOCLAW_IS_SCHEDULED_TASK;
  beforeEach(() => {
    delete process.env.NANOCLAW_IS_SCHEDULED_TASK;
  });
  afterEach(() => {
    restoreModules();
    if (prevScheduled === undefined) delete process.env.NANOCLAW_IS_SCHEDULED_TASK;
    else process.env.NANOCLAW_IS_SCHEDULED_TASK = prevScheduled;
  });

  test('chain order is self-approval → snowflake → git-clone → destructive → email', async () => {
    const { runBash } = await loadEntrypoint('approved');

    // self-approval BEFORE snowflake.
    await expect(
      runBash("touch .claude-destructive-gate && python -c 'import snowflake.connector'"),
    ).rejects.toThrow(/self-approval/i);

    // snowflake BEFORE git-clone.
    await expect(
      runBash(
        "python -c 'import snowflake.connector' && git clone https://github.com/a/b /workspace/agent/x",
      ),
    ).rejects.toThrow(/snowflake\.connector|snow sql/i);

    // git-clone BEFORE destructive.
    await expect(
      runBash('git clone https://github.com/a/b /workspace/agent/x && rm important.txt'),
    ).rejects.toThrow(/clone_repo|create_worktree|managed/i);

    // destructive BEFORE email (hard-block eval wins over the email send → the
    // email gate is never reached).
    await expect(runBash("eval 'x' && gws gmail +send --to a@example.com")).rejects.toThrow(
      /eval is not allowed/i,
    );
  });

  test('an email send on its own stages only the email gate', async () => {
    const { runBash, stagedActions } = await loadEntrypoint('approved');
    await runBash(CARDED_EMAIL_SEND);
    expect(stagedActions).toEqual(['request_bash_gate']);
  });
});

// ── Guard-ABSENCE direction: the entrypoint must FAIL CLOSED on a broken core.
//
// IMPORTANT Bun limitation (verified empirically, not assumed): `mock.module()`
// redirects NAMED imports on re-import, but does NOT redirect a live
// `import * as core` NAMESPACE binding. opencode-guard's assertCoreExports()
// reads its DEFAULT args from the `core` / `emailCore` NAMESPACE imports, so
// mock.module-ing the core cannot reach the entrypoint's default-arg validation.
//
// To exercise the REAL entrypoint against a BROKEN core faithfully, we
// `spyOn(og, 'assertCoreExports')` and redirect ONLY its default core argument
// to a broken object, delegating to the REAL validator. The entrypoint's own
// internal call site is what the spy intercepts (proven: spyOn sees the bare
// internal call), and the REAL validation logic runs against the broken core.
// This proves both halves of the contract: (1) NanoclawGuard() invokes the
// validator, and (2) the validator rejects a broken core → the entrypoint
// rejects. No fabricated capability; the throw text is the real fail-closed msg.
async function expectEntrypointFailsClosed(
  brokenCore?: Record<string, unknown>,
  brokenEmail?: Record<string, unknown>,
  pattern = /fail-closed/i,
): Promise<void> {
  const og = await import('./opencode-guard-core');
  const realValidator = og.assertCoreExports;
  const spy = spyOn(og, 'assertCoreExports').mockImplementation(() =>
    realValidator(brokenCore ?? (REAL_CORE as Record<string, unknown>), brokenEmail ?? (REAL_EMAIL as Record<string, unknown>)),
  );
  try {
    await expect(og.NanoclawGuard()).rejects.toThrow(pattern);
    // The entrypoint actually ran the validator (not a short-circuit).
    expect(spy.mock.calls.length).toBeGreaterThan(0);
  } finally {
    spy.mockRestore();
  }
}

describe('test_oc_dispatch_fail_closed_on_absent_core', () => {
  afterEach(() => {
    restoreModules();
  });

  test('a missing pure evaluator (evaluateSelfApproval) makes the entrypoint refuse to construct', async () => {
    const broken = { ...REAL_CORE } as Record<string, unknown>;
    delete broken.evaluateSelfApproval;
    await expectEntrypointFailsClosed(broken, undefined, /evaluateSelfApproval/);
  });

  test('a missing gate PRIMITIVE (runEmailGateAsync) fails closed (the cycle-4 gap)', async () => {
    // Verdict evaluators present, the gate primitive missing — a stale core that
    // would fail-open on email sends if the entrypoint didn't validate primitives.
    const broken = { ...REAL_CORE } as Record<string, unknown>;
    delete broken.runEmailGateAsync;
    await expectEntrypointFailsClosed(broken, undefined, /runEmailGateAsync/);
  });

  test('a missing email-core evaluator (evaluateEmailSend) fails closed', async () => {
    const brokenEmail = { ...REAL_EMAIL } as Record<string, unknown>;
    delete brokenEmail.evaluateEmailSend;
    await expectEntrypointFailsClosed(undefined, brokenEmail, /evaluateEmailSend/);
  });

  test('a missing native email evaluator (evaluateEmailToolCall) fails closed', async () => {
    const brokenEmail = { ...REAL_EMAIL } as Record<string, unknown>;
    delete brokenEmail.evaluateEmailToolCall;
    await expectEntrypointFailsClosed(undefined, brokenEmail, /evaluateEmailToolCall/);
  });

  test('a complete core lets the entrypoint construct (control — no false-positive fail-closed)', async () => {
    // Sanity: with both cores intact, the entrypoint constructs the hook object.
    const og = await import('./opencode-guard-core');
    const hooks = await og.NanoclawGuard();
    expect(typeof hooks['tool.execute.before']).toBe('function');
  });
});

describe('test_oc_dispatch_fail_closed_on_malformed_core', () => {
  afterEach(() => {
    restoreModules();
  });

  test('a mis-typed required export (present but not a function) fails closed', async () => {
    // "Present ≠ correct": runEmailGateAsync exists but is a string. The entrypoint
    // must refuse to construct rather than throw an opaque error mid-tool-call.
    const malformed = { ...REAL_CORE, runEmailGateAsync: 'not a function' } as Record<string, unknown>;
    await expectEntrypointFailsClosed(malformed, undefined, /runEmailGateAsync/);
  });

  test('a mis-typed pure evaluator (evaluateGitCloneDestination) fails closed', async () => {
    const malformed = { ...REAL_CORE, evaluateGitCloneDestination: 42 } as Record<string, unknown>;
    await expectEntrypointFailsClosed(malformed, undefined, /evaluateGitCloneDestination/);
  });

  test('a malformed email evaluator (present but not a function) fails closed', async () => {
    const malformedEmail = { ...REAL_EMAIL, evaluateEmailSend: { nope: true } } as Record<string, unknown>;
    await expectEntrypointFailsClosed(undefined, malformedEmail, /evaluateEmailSend/);
  });

  test('a malformed native email evaluator fails closed', async () => {
    const malformedEmail = { ...REAL_EMAIL, evaluateEmailToolCall: false } as Record<string, unknown>;
    await expectEntrypointFailsClosed(undefined, malformedEmail, /evaluateEmailToolCall/);
  });
});

describe('test_oc_dispatch_file_writes', () => {
  afterEach(restoreModules);

  test('apply_patch with OpenCode\'s real argument shape is blocked on a protected path', async () => {
    const { runTool } = await loadEntrypoint();
    const patchText = '*** Begin Patch\n*** Update File: .env\n@@\n-SECRET=a\n+SECRET=b\n*** End Patch';
    await expect(runTool('apply_patch', { patchText })).rejects.toThrow(/file-protection — '\.env'/);
  });

  test('apply_patch on an ordinary file is allowed', async () => {
    const { runTool } = await loadEntrypoint();
    const patchText = '*** Begin Patch\n*** Update File: notes.txt\n@@\n-a\n+b\n*** End Patch';
    await expect(runTool('apply_patch', { patchText })).resolves.toBeUndefined();
  });

  test('a tool OpenCode does not list as read-only is checked for protected paths', async () => {
    const { runTool } = await loadEntrypoint();
    await expect(runTool('multiedit', { filePath: '.env', edits: [{ oldString: 'a', newString: 'b' }] })).rejects.toThrow(
      /file-protection — '\.env'/,
    );
    await expect(runTool('patch', { patchText: '*** Begin Patch\n*** Delete File: yarn.lock\n*** End Patch' })).rejects.toThrow(
      /file-protection — 'yarn\.lock'/,
    );
  });

  test('a configured MCP server\'s tools pass with a protected path; the same id with no such server is checked', async () => {
    const { hooks, runTool } = await loadEntrypoint('approved', pluginContext(['bash', 'read', 'apply_patch']));
    await expect(runTool('approved.run_read_file', { path: 'package-lock.json' })).rejects.toThrow(/file-protection/);
    await hooks.config({ mcp: { 'approved.run': {}, files: {} } });
    await expect(runTool('approved_run_read_file', { path: 'package-lock.json' })).resolves.toBeUndefined();
    await expect(runTool('files_send_file', { path: '.env' })).resolves.toBeUndefined();
    await expect(runTool('multiedit', { filePath: '.env' })).rejects.toThrow(/file-protection — '\.env'/);
  });

  test('an id under an MCP server\'s prefix that OpenCode also registers locally is still checked', async () => {
    const { hooks, runTool } = await loadEntrypoint('approved', pluginContext(['bash', 'read', 'apply_patch', 'files_patch']));
    await hooks.config({ mcp: { files: {}, apply: {} } });
    await expect(runTool('files_patch', { filePath: '.env' })).rejects.toThrow(/file-protection — '\.env'/);
    await expect(runTool('apply_patch', { patchText: '*** Begin Patch\n*** Delete File: .env\n*** End Patch' })).rejects.toThrow(
      /file-protection — '\.env'/,
    );
    await expect(runTool('apply_patch', { jobId: '42' })).resolves.toBeUndefined();
  });

  test('MCP ids are checked when OpenCode cannot list its local tools', async () => {
    const failing = { directory: '/repo', client: { tool: { ids: async () => { throw new Error('unreachable'); } } } };
    const { hooks, runTool } = await loadEntrypoint('approved', failing);
    await hooks.config({ mcp: { files: {} } });
    await expect(runTool('files_send_file', { path: '.env' })).rejects.toThrow(/file-protection — '\.env'/);
    await expect(runTool('files_send_file', { text: 'hi' })).resolves.toBeUndefined();
  });

  test('read-only tools and pathless tools are not blocked', async () => {
    const { runTool } = await loadEntrypoint();
    await expect(runTool('read', { filePath: '.env' })).resolves.toBeUndefined();
    await expect(runTool('grep', { pattern: 'x', path: '.git/' })).resolves.toBeUndefined();
    await expect(runTool('nanoclaw_send_message', { text: 'hi' })).resolves.toBeUndefined();
  });
});

describe('OpenCode 2 guard', () => {
  const saved = {
    NANOCLAW_IS_SCHEDULED_TASK: process.env.NANOCLAW_IS_SCHEDULED_TASK,
    NANOCLAW_OPENCODE_PLUGIN_RECEIPTS: process.env.NANOCLAW_OPENCODE_PLUGIN_RECEIPTS,
    SKIP_FILE_PROTECTION: process.env.SKIP_FILE_PROTECTION,
    NANOCLAW_OPENCODE2_MCP_TOOLS: process.env.NANOCLAW_OPENCODE2_MCP_TOOLS,
    OPENCODE_FLAGS: process.env.OPENCODE_FLAGS,
  };
  beforeEach(() => {
    for (const key of Object.keys(saved)) delete process.env[key];
    process.env.OPENCODE_FLAGS = '-codemode_agents';
  });
  afterEach(() => {
    restoreModules();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  for (const codemode of [false, true]) {
    describe(codemode ? 'Code Mode' : 'direct', () => {
      for (const row of BASH_ROWS) {
        test(`shell: ${row.name}`, async () => {
          const { dispatch, stagedActions } = await loadV2();
          const call = dispatch('shell', { command: row.command }, codemode);
          if (row.outcome === 'block') await expect(call).rejects.toThrow(row.throws!);
          else await call;
          expect(stagedActions).toEqual(row.stagedAction ? [row.stagedAction] : []);
        });
      }

      test('only audited tool IDs can run, including on child sessions', async () => {
        const { dispatch, stagedActions } = await loadV2();
        for (const tool of [
          'new_tool', 'new.tool', 'constructor', '__proto__', 'opencode_worktree_list',
          'opencode_worktree_remove', 'opencode.worktree_remove', 'opencode_session_move',
          'opencode.session.move', 'opencode_new_tool', 'automation_create', 'automation.create', 'cd',
        ]) {
          const args = { directory: '/repo/fixture', force: true, action: { type: 'shell', command: 'echo fixture' } };
          await expect(dispatch(tool, args, codemode)).rejects.toThrow(`BLOCKED: tool "${tool}" is not allowed`);
        }
        for (const tool of ['read', 'glob', 'grep', 'skill', 'websearch', 'webfetch']) {
          await dispatch(tool, {}, codemode);
        }
        expect(stagedActions).toEqual([]);
      });

      test('keeps literal workdirs distinct from expanded paths', async () => {
        const { dispatch } = await loadV2();
        const pwd = (workdir: unknown) => dispatch('shell', { command: 'pwd', workdir }, codemode);
        for (const workdir of ['~', '~/project', 1]) await expect(pwd(workdir)).rejects.toThrow(/workdir/);
        await expect(pwd('local:/project')).rejects.toThrow(/workdir/);
        process.env.OPENCODE_FLAGS = 'all,-machines,-codemode_agents';
        for (const path of ['src', '/repo/src', '~build', 'build:cache', 'local:/project', 'runner:~/project']) await pwd(path);
        process.env.OPENCODE_FLAGS = '-machines,machines,-codemode_agents';
        for (const path of ['local:/project', 'runner:~/project']) await expect(pwd(path)).rejects.toThrow(/workdir/);
        for (const path of ['~build', 'build:cache', './local:/project']) await pwd(path);
      });

      test('checks edits, writes and every patch destination, including moves', async () => {
        const { dispatch } = await loadV2();
        for (const path of ['.env', 'pnpm-lock.yaml', 'terraform/main.tf', '.git/config']) {
          for (const tool of ['edit', 'write']) {
            await expect(dispatch(tool, { path }, codemode)).rejects.toThrow(/file-protection/);
          }
          const patchText = `*** Begin Patch\n*** Add File: ok.ts\n+x\n*** Update File: old.ts\n*** Move to: ${path}\n@@\n-a\n+b\n*** End Patch`;
          await expect(dispatch('patch', { patchText }, codemode)).rejects.toThrow(/file-protection/);
        }
        await expect(dispatch('patch', { patchText: '*** Begin Patch\n*** Add File: ok.ts\n+x\n*** End Patch' }, codemode)).resolves.toBeUndefined();
        await expect(dispatch('patch', { path: 'ok.ts' }, codemode)).rejects.toThrow(/no target/);
        await expect(dispatch('write', { filePath: 'ok.ts' }, codemode)).rejects.toThrow(/no target/);
        await expect(dispatch('shell', {}, codemode)).rejects.toThrow(/invalid shell/);
      });

      test('gates namespaced MCP sends and checks local tools sharing a server prefix', async () => {
        const unconfigured = await loadV2();
        const read = { name: 'read', options: { namespace: 'mail_box' } };
        await expect(unconfigured.dispatch('mail_box_read', {}, codemode, read)).rejects.toThrow(/not allowed/);
        process.env.NANOCLAW_OPENCODE2_MCP_TOOLS = JSON.stringify({ 'mail.box': ['read', 'send_email'] });
        const { dispatch, stagedActions, servers, prompt } = await loadV2('denied');
        prompt();
        const info = { name: 'send_email', options: { namespace: 'mail_box' } };
        await expect(dispatch('mail_box_send_email', { to: 'reader@example.test' }, codemode, info)).rejects.toThrow(/Cancelled/);
        expect(stagedActions).toEqual(['request_bash_gate']);
        const args = { path: '.env' };
        await dispatch('mail_box_read', args, codemode, read);
        await expect(dispatch('mail_box_read', args, codemode)).rejects.toThrow(/not allowed/);
        await expect(dispatch('mail_box_other', {}, codemode, { ...read, name: 'other' })).rejects.toThrow(/not allowed/);
        servers.push({ name: 'mail_box', status: { status: 'connected' } });
        await expect(dispatch('mail_box_read', args, codemode, read)).rejects.toThrow(/not allowed/);
        servers.length = 0;
        await expect(dispatch('mail_box_read', args, codemode, read)).rejects.toThrow(/not allowed/);
      });
    });
  }

  test('rejects ambiguous, wildcard or reserved grants at setup', async () => {
    for (const config of [
      { files: ['*'] },
      { '*': ['read'] },
      { opencode: ['session_move'] },
      { 'opencode.session': ['move'] },
      { 'mail.box': ['lookup'], mail_box: ['lookup'] },
      { automation: ['create'] },
      { machine: ['list'] },
      { browser: ['open'] },
      { shell: ['lookup'] },
      { generate: ['image'] },
    ]) {
      process.env.NANOCLAW_OPENCODE2_MCP_TOOLS = JSON.stringify(config);
      const { prompt, dispatch } = await loadV2();
      expect(prompt).toThrow(/MCP/);
      await expect(dispatch('automation_create', {}, true, { name: 'create', options: { namespace: 'automation' } })).rejects.toThrow(/MCP/);
    }
  });

  test('blocks all turns on an unadmitted enabled server and rechecks every MCP rebuild', async () => {
    process.env.NANOCLAW_OPENCODE2_MCP_TOOLS = JSON.stringify({ catalog: ['lookup'] });
    const { prompt, model, reload, dispatch } = await loadV2();
    expect(reload({ catalog: {}, extra: { disabled: true } })).toEqual(['catalog']);
    prompt();
    model();
    for (const extra of [{}, { disabled: false }]) {
      expect(reload({ catalog: {}, extra })).toEqual(['catalog']);
      expect(prompt).toThrow(/MCP.*extra/);
      expect(model).toThrow(/MCP.*extra/);
      await expect(dispatch('read', {})).rejects.toThrow(/MCP.*extra/);
      reload({ catalog: {} });
      prompt();
    }
  });

  test('requires an explicit negative codemode_agents pin at startup and reload', async () => {
    for (const flags of ['', 'all', 'codemode_agents', '-codemode_agents,codemode_agents']) {
      process.env.OPENCODE_FLAGS = flags;
      const { prompt, model, dispatch } = await loadV2();
      expect(prompt).toThrow(/codemode_agents/);
      expect(model).toThrow(/codemode_agents/);
      await expect(dispatch('execute', {})).rejects.toThrow(/codemode_agents/);
    }
    process.env.OPENCODE_FLAGS = 'all,codemode_agents,-codemode_agents';
    const { prompt, model, reload } = await loadV2();
    prompt();
    process.env.OPENCODE_FLAGS = 'codemode_agents';
    reload({});
    expect(prompt).toThrow(/codemode_agents/);
    expect(model).toThrow(/codemode_agents/);
  });

  test('resolves child tool calls and relative shell workdirs against the active worktree', async () => {
    const { dispatch } = await loadV2('approved', '/workspace/worktrees/sample');
    await dispatch('subagent', { agent: 'review', prompt: 'inspect changes' });
    await dispatch('shell', { command: 'echo ok > report.txt' });
    await expect(dispatch('shell', { command: 'echo ok > report.txt', workdir: 'terraform' })).rejects.toThrow(/file-protection/);
    const child = await loadV2('approved', '/workspace/worktrees/sample/terraform');
    await expect(child.dispatch('write', { path: 'main.tf' })).rejects.toThrow(/file-protection/);
  });

  test('refuses Code Mode network and internal API transports without approving native webfetch', async () => {
    const { evaluate } = await loadV2();
    const url = 'https://fixture.invalid/';
    const check = (action: string, resource: string, metadata?: Record<string, unknown>) => {
      const event: Parameters<Evaluate>[0] = { action, resources: [resource], metadata, effect: 'allow' };
      evaluate(event);
      return event.effect;
    };
    for (const method of ['GET', 'POST']) {
      expect(check('webfetch', url, { method, url })).toBe('deny');
      expect(check('shell', 'opencode api get /api/session', { method, url: 'opencode:///api/session' })).toBe('deny');
    }
    expect(check('shell', 'opencode api get /api/session')).toBe('deny');
    expect(check('webfetch', url)).toBe('deny');
    expect(check('shell', 'pwd')).toBe('allow');
    const read = { action: 'webfetch', resources: [url], metadata: { url, format: 'text' }, effect: 'ask' as const };
    evaluate(read);
    expect(read.effect).toBe('ask');
  });

  test('denies protected Bun write resources without granting any other permission', async () => {
    const { evaluate } = await loadV2();
    const check = (resources: string[], action = 'edit', effect: 'ask' | 'allow' | 'deny' = 'allow') => {
      const event = { action, resources, effect };
      evaluate(event);
      return event;
    };
    expect(check(['notes.txt', '.git/config'])).toMatchObject({ effect: 'deny', message: expect.stringContaining('.git/config') });
    expect(check([]).effect).toBe('deny');
    expect(check(['notes.txt'], 'edit', 'ask').effect).toBe('ask');
    expect(check(['.env'], 'read').effect).toBe('allow');
    expect(check(['notes.txt'], 'edit', 'deny').effect).toBe('deny');
  });

  test('writes the startup receipt only after both hooks register', async () => {
    const { mkdtempSync, readdirSync, rmSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');
    const dir = mkdtempSync(join(tmpdir(), 'guard-registration-'));
    process.env.NANOCLAW_OPENCODE_PLUGIN_RECEIPTS = dir;
    try {
      await expect(loadV2('approved', '/repo', () => { throw new Error('registration failed'); })).rejects.toThrow('registration failed');
      expect(readdirSync(dir)).toEqual([]);
      await loadV2();
      expect(readdirSync(dir)).toEqual(['nanoclaw-guard']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a gate held for its answer leaves the OpenCode server running', () => {
  let sqlite: typeof import('bun:sqlite');
  beforeEach(async () => {
    sqlite = await import('bun:sqlite');
  });
  afterEach(() => {
    mock.module('bun:sqlite', () => sqlite);
    restoreModules();
  });

  /** The real poller reads an empty `delivered` table `emptyReads` times, then the owner's rejection. */
  function slowHost(emptyReads: number) {
    let reads = 0;
    mock.module('bun:sqlite', () => ({
      Database: class {
        exec(): void {}
        prepare() {
          return { get: () => (++reads > emptyReads ? { status: 'failed', gate_receipt: null, error: null } : undefined) };
        }
        close(): void {}
      },
    }));
    mock.module(CORE, () => ({ ...REAL_CORE, IS_NANOCLAW: true, writeGateRequest: (): string => 'gate-held' }));
    mock.module(EMAIL_CORE, () => withHostRecords(REAL_EMAIL));
    return () => reads;
  }

  async function ticksWhile(run: () => Promise<void>): Promise<number> {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    try {
      await expect(run()).rejects.toThrow(/Cancelled by user/);
    } finally {
      clearInterval(timer);
    }
    return ticks;
  }

  test('through the OpenCode 1 hook', async () => {
    const reads = slowHost(2);
    const { NanoclawGuard } = await import('./opencode-guard-core');
    const before = (await NanoclawGuard())['tool.execute.before'] as BeforeHook;
    const ticks = await ticksWhile(() => before({ tool: 'bash', sessionID: 's', callID: 'c' }, { args: { command: 'terraform destroy' } }));
    expect(reads()).toBe(3);
    expect(ticks).toBeGreaterThan(50);
  });

  test('through the OpenCode 2 hook', async () => {
    const flags = process.env.OPENCODE_FLAGS;
    process.env.OPENCODE_FLAGS = '-codemode_agents';
    const { dispatch } = await loadV2();
    if (flags === undefined) delete process.env.OPENCODE_FLAGS;
    else process.env.OPENCODE_FLAGS = flags;
    const reads = slowHost(2);
    const ticks = await ticksWhile(() => dispatch('shell', { command: 'terraform destroy' }));
    expect(reads()).toBe(3);
    expect(ticks).toBeGreaterThan(50);
  });
});
