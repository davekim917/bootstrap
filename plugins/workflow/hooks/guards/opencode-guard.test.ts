import { describe, test, expect, mock, afterEach, beforeEach, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { gateBashOrThrow, assertCoreExports, bashCwdOf, NanoclawGuard } from './opencode-guard-core';

// Regression guard for the OpenCode plugin's bash gate wrapper. The full
// decision matrix is covered by block-destructive.test.ts (shared core); these
// lock the wrapper's throw/allow contract that opencode's tool.execute.before
// relies on, plus the cross-provider chain order, the email gate wiring, and the
// fail-closed core-export validation. The destructive session-DB approval-gate
// path (runNanoclawGate) needs the session DBs and is exercised by the
// in-container integration test, not here.

describe('opencode-guard gateBashOrThrow — destructive/git-clone (existing contract)', () => {
  test('throws on a hard-blocked command (eval)', async () => {
    await expect(gateBashOrThrow("eval 'echo hi'")).rejects.toThrow(/eval is not allowed/);
  });

  test('throws on a hard-blocked deletion (find -delete)', async () => {
    await expect(gateBashOrThrow('find . -delete')).rejects.toThrow(/find -delete/);
  });

  test('throws on rm of a non-ephemeral path (trash redirect)', async () => {
    await expect(gateBashOrThrow('rm important.txt', tmpdir())).rejects.toThrow(/trash/);
  });

  test('refuses a raw Render API delete and passes a read', async () => {
    const url = 'https://api.render.com/v1/postgres/dpg-example';
    await expect(gateBashOrThrow(`curl -X DELETE ${url}`)).rejects.toThrow(/propose_render_change/);
    await expect(gateBashOrThrow(`curl ${url}`)).resolves.toBeUndefined();
  });

  test('allows a safe command (no throw)', async () => {
    await expect(gateBashOrThrow('ls -la')).resolves.toBeUndefined();
  });

  test('allows rm of an ephemeral path (no throw)', async () => {
    await expect(gateBashOrThrow('rm -rf node_modules', tmpdir())).resolves.toBeUndefined();
  });

  test('empty command is a no-op', async () => {
    await expect(gateBashOrThrow('')).resolves.toBeUndefined();
  });

  test('throws on git clone into a managed dir (parity with Claude/Codex)', async () => {
    await expect(gateBashOrThrow('git clone https://github.com/a/b /workspace/agent/repos/b')).rejects.toThrow(
      /blocked|clone_repo|create_worktree/,
    );
  });

  test('allows git clone into /tmp (no throw)', async () => {
    await expect(gateBashOrThrow('git clone https://github.com/a/b /tmp/scratch')).resolves.toBeUndefined();
  });
});

// ── B1: self-approval + snowflake wired into the bash chain ──
describe('B1 self-approval + snowflake + chain order', () => {
  test('test_oc_blocks_self_approval', async () => {
    // Writing the .claude-destructive-gate marker yourself is a block.
    await expect(gateBashOrThrow('touch .claude-destructive-gate')).rejects.toThrow(/self-approval/i);
    await expect(gateBashOrThrow('echo ok > .claude-destructive-gate')).rejects.toThrow(/self-approval/i);
  });

  test('test_oc_blocks_snowflake_connector', async () => {
    await expect(gateBashOrThrow("python -c 'import snowflake.connector'")).rejects.toThrow(
      /snowflake\.connector|snow sql/i,
    );
    await expect(gateBashOrThrow('python3 -c "from snowflake.connector import connect"')).rejects.toThrow(
      /snowflake\.connector|snow sql/i,
    );
  });

  test('test_oc_allows_plain_bash', async () => {
    for (const cmd of ['ls -la', 'git status', 'echo hello', 'cat file.txt']) {
      await expect(gateBashOrThrow(cmd)).resolves.toBeUndefined();
    }
  });

  test('test_oc_chain_order', async () => {
    // The chain is self-approval → snowflake → git-clone → destructive → email.
    // Each assertion crafts a command that trips an EARLIER guard AND a later
    // one; the earlier guard's message must win, proving ordering.

    // self-approval BEFORE snowflake: a python snowflake.connector line that
    // also touches the gate marker → self-approval fires first.
    await expect(gateBashOrThrow("touch .claude-destructive-gate && python -c 'import snowflake.connector'")).rejects.toThrow(/self-approval/i);

    // snowflake BEFORE git-clone: a snowflake.connector line that also clones
    // into a managed dir → snowflake fires first.
    await expect(gateBashOrThrow(
        "python -c 'import snowflake.connector' && git clone https://github.com/a/b /workspace/agent/x",
      )).rejects.toThrow(/snowflake\.connector|snow sql/i);

    // git-clone BEFORE destructive: a managed-dir clone that also runs an rm of
    // a protected path → git-clone fires first.
    await expect(gateBashOrThrow('git clone https://github.com/a/b /workspace/agent/x && rm important.txt')).rejects.toThrow(/clone_repo|create_worktree|managed/i);

    // destructive BEFORE email: a hard-blocked eval combined with an email send
    // → destructive (eval) fires first, never reaching the email gate.
    await expect(gateBashOrThrow("eval 'x' && gws gmail +send --to a@example.com")).rejects.toThrow(
      /eval is not allowed/,
    );
  });
});

// ── B2: email gate wired via runEmailGate (request_bash_gate) ──
// The email VERDICT comes from the real email-gate-core (no OpenCode-local
// policy). Only the gate I/O (runEmailGate / pollDeliveredTable) is stubbed so
// the test never touches the /workspace session DBs. Bun's mock.module
// redirects intra-module references, so opencode-guard's runEmailGate import is
// the stub after a fresh re-import.
const CORE = './block-destructive-core';

// CRITICAL: `mock.restore()` does NOT undo `mock.module()` (Bun docs). A leaked
// module mock poisons OTHER test files that `await import(CORE)` (e.g. Group A's
// evaluators test captures the "real" core via import). So we capture the
// pristine module ONCE here, before any test mocks it, and restore the registry
// back to it in every afterEach via `mock.module(CORE, () => REAL_CORE)`.
const REAL_CORE = { ...(await import(CORE)) };

function restoreCore(): void {
  mock.restore(); // restores spies/fn mocks
  mock.module(CORE, () => REAL_CORE); // un-leak the module mock (restore doesn't)
}

interface EmailStage {
  command: string;
  reason: string;
}

async function loadGuardWithEmailStub(decision: 'approved' | 'denied' | 'timeout') {
  const stages: EmailStage[] = [];
  // Records every staged gate-request action so the email path can be proven to
  // emit request_bash_gate (via runEmailGate) and NOT request_destructive_gate.
  const stagedActions: string[] = [];
  mock.module(CORE, () => ({
    ...REAL_CORE,
    runEmailGateAsync: async (command: string, reason: string): Promise<'approved' | 'denied' | 'timeout'> => {
      stages.push({ command, reason });
      stagedActions.push('request_bash_gate');
      return decision;
    },
    // If the destructive path were (wrongly) taken for an email send, this fires.
    runNanoclawGateAsync: async (): Promise<'approved' | 'denied' | 'timeout'> => {
      stagedActions.push('request_destructive_gate');
      return decision;
    },
    // Guard against the test accidentally hitting a real DB poll.
    pollDeliveredSteps: function* (): Generator<number, 'approved' | 'denied' | 'timeout', void> {
      return decision;
    },
  }));
  const guard = await import('./opencode-guard-core');
  return { guard, stages, stagedActions };
}

describe('B2 email gate', () => {
  const prevScheduled = process.env.NANOCLAW_IS_SCHEDULED_TASK;
  beforeEach(() => {
    // Interactive (non-scheduled) context so the email gate is exercised.
    delete process.env.NANOCLAW_IS_SCHEDULED_TASK;
  });
  afterEach(() => {
    restoreCore();
    if (prevScheduled === undefined) delete process.env.NANOCLAW_IS_SCHEDULED_TASK;
    else process.env.NANOCLAW_IS_SCHEDULED_TASK = prevScheduled;
  });

  test('test_oc_email_gates_with_bash_gate_action', async () => {
    const { guard, stages, stagedActions } = await loadGuardWithEmailStub('approved');
    await guard.gateBashOrThrow('gws gmail +send --to a@example.com --subject hi');
    // The email send routed through runEmailGate (which stages request_bash_gate),
    // NOT the destructive runNanoclawGate path (request_destructive_gate).
    expect(stages).toHaveLength(1);
    expect(stages[0].command).toContain('gws gmail +send');
    expect(stagedActions).toEqual(['request_bash_gate']);
    // Card content comes from the shared evaluateEmailSend verdict (label).
    expect(stages[0].reason).toContain('a@example.com');
  });

  test('test_oc_email_denied_throws', async () => {
    const { guard } = await loadGuardWithEmailStub('denied');
    await expect(guard.gateBashOrThrow('gws gmail +send --to a@example.com')).rejects.toThrow(/BLOCKED/);
  });

  test('test_oc_email_timeout_throws', async () => {
    const { guard } = await loadGuardWithEmailStub('timeout');
    await expect(guard.gateBashOrThrow('gws gmail +send --to a@example.com')).rejects.toThrow(/BLOCKED/);
  });

  test('test_oc_email_approved_proceeds', async () => {
    const { guard } = await loadGuardWithEmailStub('approved');
    await expect(guard.gateBashOrThrow('gws gmail +send --to a@example.com')).resolves.toBeUndefined();
  });

  test('test_oc_non_email_no_gate', async () => {
    const { guard, stages } = await loadGuardWithEmailStub('approved');
    // A plain, safe command never reaches runEmailGate.
    await guard.gateBashOrThrow('ls -la');
    expect(stages).toHaveLength(0);
  });

  test('scheduled tasks bypass the email gate (faithful to shared policy)', async () => {
    process.env.NANOCLAW_IS_SCHEDULED_TASK = '1';
    const { guard, stages } = await loadGuardWithEmailStub('denied');
    // Even with a denying gate, a scheduled task must not gate (evaluateEmailSend
    // returns allow), so it does not throw and never stages.
    await expect(guard.gateBashOrThrow('gws gmail +send --to a@example.com')).resolves.toBeUndefined();
    expect(stages).toHaveLength(0);
  });
});

// ── B3: fail-closed core-export validation ──
describe('B3 export validation (present ≠ correct)', () => {
  const completeCore = (): Record<string, unknown> => ({
    commandLineOf: () => '',
    evaluateBashCommand: () => ({ action: 'allow' }),
    evaluateSelfApproval: () => ({ action: 'allow' }),
    evaluateSnowflakeConnector: () => ({ action: 'allow' }),
    evaluateGitCloneDestination: () => ({ action: 'allow' }),
    evaluateSlackPost: () => ({ action: 'allow' }),
    runEmailGateAsync: async () => 'approved',
    runSendGateAsync: async () => 'approved',
    runNanoclawGateAsync: async () => 'approved',
    gateRequestSteps: () => undefined,
    pollDeliveredSteps: () => undefined,
  });
  const completeEmail = (): Record<string, unknown> => ({
    evaluateEmailSend: () => ({ action: 'allow' }),
    evaluateEmailToolCall: () => ({ action: 'allow' }),
  });

  test('test_oc_export_validation_throws_on_missing_evaluator', async () => {
    const broken = completeCore();
    delete broken.evaluateSelfApproval; // a pure evaluator goes missing
    expect(() => assertCoreExports(broken, completeEmail())).toThrow(/evaluateSelfApproval/);

    // evaluateEmailSend living in email-gate-core is also covered.
    expect(() => assertCoreExports(completeCore(), {})).toThrow(/evaluateEmailSend/);
    const missingNative = completeEmail();
    delete missingNative.evaluateEmailToolCall;
    expect(() => assertCoreExports(completeCore(), missingNative)).toThrow(/evaluateEmailToolCall/);

    const noCommandReader = completeCore();
    delete noCommandReader.commandLineOf;
    expect(() => assertCoreExports(noCommandReader, completeEmail())).toThrow(/commandLineOf/);
  });

  test('test_oc_export_validation_throws_on_missing_gate_wrapper', async () => {
    // The cycle-4 gap: verdict evaluator present, gate PRIMITIVE missing.
    for (const wrapper of ['runEmailGateAsync', 'runNanoclawGateAsync', 'gateRequestSteps', 'pollDeliveredSteps']) {
      const broken = completeCore();
      delete broken[wrapper];
      expect(() => assertCoreExports(broken, completeEmail())).toThrow(new RegExp(wrapper));
    }
  });

  test('mis-typed export (present but not a function) throws', async () => {
    const broken = completeCore();
    broken.runEmailGateAsync = 'not a function' as unknown;
    expect(() => assertCoreExports(broken, completeEmail())).toThrow(/runEmailGateAsync/);
  });

  test('test_oc_export_validation_passes_on_complete_core', async () => {
    expect(() => assertCoreExports(completeCore(), completeEmail())).not.toThrow();
  });

  test('the REAL imported core passes validation (no default-arg drift)', async () => {
    // Calling with no args validates the actually-imported modules.
    expect(() => assertCoreExports()).not.toThrow();
  });
});

// ── B4: full-chain composition at the real entrypoint ──
// Drives NanoclawGuard()['tool.execute.before'] with one representative case per
// guard class to prove each fires at the real opencode hook entrypoint (no
// wiring regression). The destructive session-DB gate and email gate are stubbed
// so the assertions stay deterministic; what matters is that the entrypoint
// routes each class to its guard.
describe('B4 full-chain composition', () => {
  const prevScheduled = process.env.NANOCLAW_IS_SCHEDULED_TASK;
  afterEach(() => {
    restoreCore();
    if (prevScheduled === undefined) delete process.env.NANOCLAW_IS_SCHEDULED_TASK;
    else process.env.NANOCLAW_IS_SCHEDULED_TASK = prevScheduled;
  });

  test('test_oc_full_chain_composition', async () => {
    delete process.env.NANOCLAW_IS_SCHEDULED_TASK;
    const emailStages: string[] = [];
    mock.module(CORE, () => ({
      ...REAL_CORE,
      runEmailGateAsync: async (command: string): Promise<'approved'> => {
        emailStages.push(command);
        return 'approved';
      },
      runNanoclawGateAsync: async (): Promise<'approved'> => 'approved',
      pollDeliveredSteps: function* (): Generator<number, 'approved', void> {
        return 'approved';
      },
    }));
    const { NanoclawGuard } = await import('./opencode-guard-core');
    const hooks = await NanoclawGuard();
    const before = hooks['tool.execute.before'];

    const runBash = (command: string) =>
      before(
        { tool: 'bash', sessionID: 's', callID: 'c' },
        { args: { command } },
      );
    const runEdit = (path: string) =>
      before(
        { tool: 'write', sessionID: 's', callID: 'c' },
        { args: { path } },
      );

    // 1. self-approval
    await expect(runBash('touch .claude-destructive-gate')).rejects.toThrow(/self-approval/i);
    // 2. snowflake
    await expect(runBash("python -c 'import snowflake.connector'")).rejects.toThrow(
      /snowflake\.connector|snow sql/i,
    );
    // 3. git-clone
    await expect(runBash('git clone https://github.com/a/b /workspace/agent/x')).rejects.toThrow(
      /clone_repo|create_worktree|managed/i,
    );
    // 4. destructive (hard block)
    await expect(runBash("eval 'echo hi'")).rejects.toThrow(/eval is not allowed/);
    // 5. email — gates via the stubbed runEmailGate (approved → no throw, but staged)
    await runBash('gws gmail +send --to a@example.com');
    expect(emailStages).toHaveLength(1);
    expect(emailStages[0]).toContain('gws gmail +send');
    // 6. file-protection — an edit to a protected path is blocked at the entrypoint
    await expect(runEdit('.env')).rejects.toThrow(/file-protection/);

    // A safe bash command and a safe edit both pass cleanly.
    await runBash('ls -la');
    await runEdit('src/index.ts');
  });
});

describe('opencode-guard checks bash against its execution directory', () => {
  test('resolves workdir against the session directory and blocks staging everything mid-merge there', async () => {
    const root = mkdtempSync(join(tmpdir(), 'opencode-conflict-'));
    try {
      mkdirSync(join(root, '.git', 'MERGE_HEAD'), { recursive: true });
      expect(bashCwdOf({ command: 'x' }, root)).toBe(root);
      expect(bashCwdOf({ command: 'x', workdir: '.' }, root)).toBe(root);
      expect(bashCwdOf({ command: 'x', workdir: root }, '/')).toBe(root);
      await expect(gateBashOrThrow('git add -A', bashCwdOf({ workdir: root }, '/'))).rejects.toThrow(/by name/);
      await expect(gateBashOrThrow('git add src/a.ts', root)).resolves.toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('opencode-guard reads a non-string bash command through the shared core', () => {
  const runBash = async (command: unknown) => {
    const hooks = await NanoclawGuard();
    return hooks['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: 'c' }, { args: { command } });
  };

  test('evaluates an array, and fails closed on a value it cannot read', async () => {
    await expect(runBash(['rm', '-rf', '/etc'])).rejects.toThrow(/protected path/);
    await expect(runBash({ script: 'rm -rf /etc' })).rejects.toThrow(/failed closed/i);
  });
});

describe('opencode-guard leaves a load receipt for the NanoClaw runner', () => {
  const saved = process.env.NANOCLAW_OPENCODE_PLUGIN_RECEIPTS;
  afterEach(() => {
    if (saved === undefined) delete process.env.NANOCLAW_OPENCODE_PLUGIN_RECEIPTS;
    else process.env.NANOCLAW_OPENCODE_PLUGIN_RECEIPTS = saved;
  });

  test('building the hooks writes nanoclaw-guard into the receipt directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-receipts-'));
    process.env.NANOCLAW_OPENCODE_PLUGIN_RECEIPTS = dir;
    await NanoclawGuard();
    expect(readdirSync(dir)).toEqual(['nanoclaw-guard']);
    rmSync(dir, { recursive: true, force: true });
  });

  test('a core that fails its check leaves no receipt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-receipts-'));
    process.env.NANOCLAW_OPENCODE_PLUGIN_RECEIPTS = dir;
    const og = await import('./opencode-guard-core');
    const real = og.assertCoreExports;
    const spy = spyOn(og, 'assertCoreExports').mockImplementation(() => real({}));
    try {
      await expect(og.NanoclawGuard()).rejects.toThrow(/fail-closed/);
    } finally {
      spy.mockRestore();
    }
    expect(readdirSync(dir)).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('opencode-guard: a onecli command that prints a credential', () => {
  test('throws, naming the safe listing', async () => {
    await expect(gateBashOrThrow('onecli agents list | head -60')).rejects.toThrow(/onecli agents list --fields id,identifier,name/);
  });
});
