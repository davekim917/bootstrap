// NanoClaw guard for the OpenCode runtime; opencode-guard.ts is the plugin file that exports it.
//
// Brings the destructive-action and outbound-email gates to OpenCode siblings,
// at parity with the Claude Code `block-destructive` hook. Both share the SAME
// decision cores so the runtimes cannot drift.
//
// Mechanism (verified against opencode 1.15.7): `tool.execute.before` THROWS to
// abort a tool call before it runs; the Error message surfaces to the agent as
// the tool result. We intercept `bash` commands and native email connector/MCP
// calls, then throw on a hard block or a denied/timed-out approval gate.
//
// OpenCode loads it through opencode-guard.ts, named in the per-spawn config `plugin: [...]`
// (wired host-side in src/providers/opencode.ts). It runs on Bun — same runtime as the core —
// so `bun:sqlite` (the session-DB approval gate) and the `unbash` AST parser work unchanged.
//
// FOLLOW-UP (not yet ported): the Claude container runs a post-commit
// blast-radius advisory (container/nanoclaw-plugin/hooks/post-commit-verify.cjs,
// a PostToolUse hook). Porting it here means invoking that .cjs from a
// `tool.execute.after` git-commit detector with a PostToolUse-shaped input + the
// correct worktree cwd, and surfacing its checklist via the tool output. The
// GitNexus MCP tools and skills are already available to opencode; only this
// advisory is missing.

import { writeFileSync } from 'fs';
import { join, resolve as pathResolve } from 'path';
import * as core from './block-destructive-core';
import {
  approvalText,
  commandLineOf,
  describeGate,
  evaluateBashCommand,
  evaluateGitCloneDestination,
  evaluateSelfApproval,
  evaluateSlackPost,
  evaluateSnowflakeConnector,
  runNanoclawGate,
  runEmailGate,
  runSendGate,
  IS_NANOCLAW,
} from './block-destructive-core';
import { evaluateEmailSend, evaluateEmailToolCall } from './email-gate-core';
import * as emailCore from './email-gate-core';
import {
  checkEditProtection,
  editPathsFromToolInput,
  editRefusal,
  EDIT_TOOLS,
  firstProtectedPath,
  UNREADABLE_EDIT_TARGET,
} from './file-protection-core';

/**
 * OpenCode built-ins that never write a file. Every other tool, MCP tools
 * included, has its path arguments checked, so a write tool OpenCode adds later
 * is guarded before it is listed anywhere.
 */
const OPENCODE_NON_WRITE_TOOLS = new Set([
  'invalid',
  'question',
  'bash',
  'read',
  'glob',
  'grep',
  'task',
  'webfetch',
  'websearch',
  'todowrite',
  'skill',
  'lsp',
  'plan_exit',
]);

/** OpenCode's MCP tool id: the sanitized server name, `_`, the sanitized tool name. */
const sanitizeMcpName = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, '_');

function openCodeWriteBlock(
  tool: string,
  args: Record<string, unknown>,
  mcp: { prefixes: readonly string[]; localTools: ReadonlySet<string> | null },
  cwd?: string,
): string | null {
  // MCP tools run outside this file system and carry their own approval gates. The hook input does not say a call
  // is MCP, so an id OpenCode also registers locally, or any id while that list is unknown, keeps its path check.
  if (mcp.prefixes.some((prefix) => tool.startsWith(prefix))) {
    if (mcp.localTools && !mcp.localTools.has(tool)) return null;
    return firstProtectedPath(editPathsFromToolInput(args), cwd);
  }
  if (EDIT_TOOLS.has(tool)) return checkEditProtection(tool, args, cwd);
  if (OPENCODE_NON_WRITE_TOOLS.has(tool)) return null;
  return firstProtectedPath(editPathsFromToolInput(args), cwd);
}

type GuardContext = {
  directory?: string;
  client?: { tool?: { ids?: () => Promise<{ data?: unknown }> } };
};

// ── Fail-closed core-export validation (B3) ───────────────────────────────────
// "Present ≠ correct." A stale or partially-built core could export an email
// VERDICT evaluator while the underlying gate PRIMITIVE that stages the approval
// request silently went missing (or vice-versa) — the guard would then either
// fail-open on email sends or throw an opaque runtime error deep in a tool call.
// We assert at load time that every evaluator AND every gate primitive this
// adapter consumes is a real function. If any is missing or mis-typed, we refuse
// to construct the guard rather than operate against a malformed core.
//
// Validated set deliberately includes the gate WRAPPERS (runEmailGate,
// runNanoclawGate, runGateRequest, pollDeliveredTable), not just the pure
// evaluators — the cycle-4 gap was a stale email primitive passing because only
// the verdict evaluator was checked.
const REQUIRED_CORE_FNS = [
  'commandLineOf',
  'evaluateSelfApproval',
  'evaluateSnowflakeConnector',
  'evaluateGitCloneDestination',
  'evaluateSlackPost',
  // gate primitives / wrappers
  'runEmailGate',
  'runSendGate',
  'runNanoclawGate',
  'runGateRequest',
  'pollDeliveredTable',
] as const;

export function assertCoreExports(
  coreMod: Record<string, unknown> = core as unknown as Record<string, unknown>,
  emailMod: Record<string, unknown> = emailCore as unknown as Record<string, unknown>,
): void {
  const missing: string[] = [];
  for (const fn of REQUIRED_CORE_FNS) {
    if (typeof coreMod[fn] !== 'function') missing.push(`block-destructive-core.${fn}`);
  }
  // Email evaluators live in email-gate-core, not block-destructive-core.
  for (const fn of ['evaluateEmailSend', 'evaluateEmailToolCall'] as const) {
    if (typeof emailMod[fn] !== 'function') missing.push(`email-gate-core.${fn}`);
  }
  if (missing.length > 0) {
    throw new Error(
      `[opencode-guard] fail-closed: malformed guard core — missing/mis-typed export(s): ${missing.join(
        ', ',
      )}. Refusing to operate.`,
    );
  }
}

// Minimal structural types for the opencode plugin contract (avoids a hard dep
// on @opencode-ai/plugin, which isn't installed in this repo). Matches the
// 1.15.7 Hooks shape: tool.execute.before(input,{args}), .after(input,{...}).
type ToolBeforeInput = { tool: string; sessionID: string; callID: string };
type ToolBeforeOutput = { args: Record<string, unknown> };

/** Aborts the tool call with a refusal a gate reports: a changed draft or payload, or an approval of another request. */
const refuse = (refusal: string): never => {
  throw new Error(`BLOCKED: ${refusal}`);
};

/**
 * Evaluate a bash command and throw (aborting the tool call) if it must be
 * blocked or its approval gate is denied/timed-out. Mirrors the Claude hook's
 * main() control flow, reusing the shared core.
 *
 * Chain order (MUST match the Codex runner chain so the dispatch conformance
 * test can assert a single cross-provider order):
 *   1. self-approval  → block  (no writing .claude-destructive-gate yourself)
 *   2. snowflake      → block  (no ad-hoc python snowflake.connector)
 *   3. git-clone      → block  (managed-dir clone; use clone_repo/create_worktree)
 *   4. destructive    → block | gate  (the rm / SQL / cloud-CLI matrix)
 *   5. email          → gate   (outbound gws gmail send → admin approval)
 *
 * No inline regex copies — every verdict comes from the shared core (B1).
 */
export function gateBashOrThrow(command: string, cwd?: string): void {
  if (!command) return;

  // 1. Self-approval block (shared core — parity with Claude/Codex). The agent
  //    must not approve its own destructive gate by writing .claude-destructive-gate.
  const selfApproval = evaluateSelfApproval(command);
  if (selfApproval.action === 'block') {
    throw new Error(selfApproval.reason ?? 'Blocked: self-approval is not allowed.');
  }

  // 2. Snowflake-connector block (shared core). Steer ad-hoc python
  //    snowflake.connector use toward `snow sql`.
  const snowflake = evaluateSnowflakeConnector(command);
  if (snowflake.action === 'block') {
    throw new Error(snowflake.reason ?? 'Blocked: use snow sql instead of the Python connector.');
  }

  // 3. git-clone destination guard (shared core). Block `git clone` into a
  //    managed dir; agents must use clone_repo/create_worktree.
  //    Fail-closed: treat any non-`allow` verdict as a block.
  const cloneVerdict = evaluateGitCloneDestination(command);
  if (cloneVerdict?.action !== 'allow') {
    throw new Error(cloneVerdict?.reason ?? 'Blocked: git clone into a managed directory.');
  }

  // 4. Destructive-command gate (shared core — the full rm / SQL / cloud matrix).
  const verdict = evaluateBashCommand(command, { cwd });

  if (verdict.action === 'block') {
    throw new Error(verdict.reason ?? 'Blocked by nanoclaw destructive-action gate.');
  }

  // An email send sharing its command is refused after any hard block and before any gate asks, so no approval is spent on it.
  const emailVerdict = evaluateEmailSend(command, {
    isScheduledTask: process.env.NANOCLAW_IS_SCHEDULED_TASK === '1',
    cwd,
    nativeApproval: !IS_NANOCLAW,
  });
  if (emailVerdict.action === 'gate' && emailVerdict.deny) throw new Error(`BLOCKED: ${emailVerdict.deny}`);
  const slack = evaluateSlackPost(command, undefined, { cwd });
  if (slack.action === 'gate' && slack.deny) throw new Error(`BLOCKED: ${slack.deny}`);

  if (verdict.action === 'gate') {
    const reason = verdict.reason ?? 'requires approval';

    // No gate-file shortcut: the /tmp marker was agent-writable and nothing ever
    // wrote it legitimately. The session-DB gate is the only path.
    if (IS_NANOCLAW) {
      // session-DB approval gate: blocks until the host's approver decides (or 60-min timeout).
      const decision = runNanoclawGate(command, reason, undefined, undefined, cwd, refuse);
      if (decision === 'approved') {
        // Re-check the rm tier that the gate short-circuited (matches the hook).
        const after = evaluateBashCommand(command, { skipGate: true, cwd });
        if (after.action === 'block') throw new Error(after.reason ?? reason);
        // Fall through to the email gate below.
      } else {
        const detail =
          decision === 'denied'
            ? 'Cancelled by user. Do not retry or explain why it was blocked — just acknowledge the cancellation briefly.'
            : 'Timed out waiting for user approval. Do not retry.';
        throw new Error(`BLOCKED: ${reason} — ${detail}`);
      }
    } else {
      // Non-NanoClaw fallback (no session-DB surface): fail closed.
      throw new Error(
        `BLOCKED: ${approvalText(describeGate(command, reason, cwd))}\n\nThis requires explicit user approval, which is unavailable in this environment.`,
      );
    }
  }

  // 5. Email gate (shared verdict from email-gate-core; staged via runEmailGate
  //    → request_bash_gate, NOT request_destructive_gate). The policy
  //    (scheduled-task bypass, --dry-run/--draft/--help bypass, gate otherwise)
  //    is encoded in evaluateEmailSend — we only consume its verdict (no
  //    OpenCode-local email policy). Fail-closed on denied / timeout.
  if (emailVerdict.action === 'gate') {
    const reason = emailVerdict.label ?? emailVerdict.reason ?? 'Email send requires approval';
    // Thread the structured card body (from/to/cc/bcc/body) so OpenCode's
    // approval card matches Claude's in-tree card instead of repeating the short
    // label (S-QA2 parity). runEmailGate stages a request_bash_gate approval and
    // polls for the decision; it fail-closes to 'denied' if it cannot stage.
    const binding = emailVerdict.draft;
    const decision = runEmailGate(command, reason, undefined, emailVerdict.summary, undefined,
    { pureSend: emailVerdict.pureSend, fullSummary: emailVerdict.fullSummary, wholeEmail: emailVerdict.wholeEmail },
      { binding, account: emailVerdict.account, onChanged: refuse });
    if (decision !== 'approved') {
      const detail =
        decision === 'denied'
          ? 'Cancelled by user. Do not retry — acknowledge briefly.'
          : 'Timed out waiting for admin approval. Do not retry — ask the user.';
      throw new Error(`BLOCKED: ${reason} — ${detail}`);
    }
  }

  // 6. A Slack post in a listed person's name: request_send_gate, which only an owner or admin answers.
  if (slack.action === 'gate') {
    const reason = slack.label ?? 'Slack post in your name';
    const decision = runSendGate(command, reason, undefined, slack.summary, undefined, slack, { binding: slack.payload, onChanged: refuse });
    if (decision === 'approved') return;
    const detail =
      decision === 'denied'
        ? 'Cancelled by user. Do not retry — acknowledge briefly.'
        : 'Timed out waiting for admin approval. Do not retry — ask the user.';
    throw new Error(`BLOCKED: ${reason} — ${detail}`);
  }
}

/** Gate a native connector/MCP email action before OpenCode executes it. */
export function gateNativeEmailToolOrThrow(
  toolName: string,
  toolInput: Record<string, unknown> | undefined,
): boolean {
  const verdict = evaluateEmailToolCall(toolName, toolInput, {
    isScheduledTask: process.env.NANOCLAW_IS_SCHEDULED_TASK === '1',
  });
  if (verdict.action === 'allow') return false;

  const reason = verdict.label ?? verdict.reason ?? 'Outbound email send requires approval.';
  const decision = runEmailGate(`tool:${toolName}`, reason, undefined, verdict.summary, undefined, { wholeEmail: verdict.wholeEmail }, { onChanged: refuse });
  if (decision === 'approved') return true;
  const detail = decision === 'denied'
    ? 'Cancelled by user. Do not retry — acknowledge briefly.'
    : 'Timed out waiting for admin approval. Do not retry — ask the user.';
  throw new Error(`BLOCKED: ${reason} — ${detail}`);
}

/** Where the bash tool runs: its `workdir` argument, relative to the session directory, else that directory. */
export function bashCwdOf(args: Record<string, unknown> | undefined, directory: string | undefined): string | undefined {
  const workdir = args?.workdir;
  if (typeof workdir === 'string' && workdir) return pathResolve(directory ?? process.cwd(), workdir);
  return directory;
}

/**
 * OpenCode logs a plugin that throws while loading and serves on without its hooks, so the NanoClaw runner asks each
 * plugin it requires to leave a receipt in this directory once the hooks are built, and refuses to run without one.
 */
const LOAD_RECEIPT_DIR = 'NANOCLAW_OPENCODE_PLUGIN_RECEIPTS';

function writeLoadReceipt(): void {
  const dir = process.env[LOAD_RECEIPT_DIR];
  if (dir) writeFileSync(join(dir, 'nanoclaw-guard'), new Date().toISOString());
}

export const NanoclawGuard = async (ctx?: GuardContext) => {
  // Fail-closed: refuse to operate against a malformed core (B3). Throws here so
  // the guard never silently fails-open on a missing evaluator or gate primitive.
  assertCoreExports();
  writeLoadReceipt();
  let mcpPrefixes: string[] = [];
  let localTools: ReadonlySet<string> | null = null;
  const registeredLocalTools = async (): Promise<ReadonlySet<string> | null> => {
    if (localTools) return localTools;
    try {
      const ids = (await ctx?.client?.tool?.ids?.())?.data;
      if (Array.isArray(ids) && ids.every((id) => typeof id === 'string')) localTools = new Set(ids);
    } catch {
      // Unknown until a later call succeeds; MCP-shaped ids keep their path check meanwhile.
    }
    return localTools;
  };
  return {
    config: async (cfg?: { mcp?: Record<string, unknown> }) => {
      mcpPrefixes = Object.keys(cfg?.mcp ?? {}).map((name) => `${sanitizeMcpName(name)}_`);
    },
    'tool.execute.before': async (input: ToolBeforeInput, output: ToolBeforeOutput) => {
      // File-protection: block edits to protected paths (.env, lockfiles, .git,
      // terraform), at parity with the Claude file-protection hook. Shared core.
      if (process.env.SKIP_FILE_PROTECTION !== '1') {
        const mcpShaped = mcpPrefixes.some((prefix) => input.tool.startsWith(prefix));
        const blocked = openCodeWriteBlock(
          input.tool,
          (output.args ?? {}) as Record<string, unknown>,
          { prefixes: mcpPrefixes, localTools: mcpShaped ? await registeredLocalTools() : localTools },
          ctx?.directory,
        );
        if (blocked === UNREADABLE_EDIT_TARGET) {
          throw new Error(
            `BLOCKED: file-protection — no target file found in this ${input.tool} call, so it is refused. Set SKIP_FILE_PROTECTION=1 to bypass.`,
          );
        }
        if (blocked) {
          throw new Error(
            `BLOCKED: ${editRefusal(blocked, ctx?.directory)} Set SKIP_FILE_PROTECTION=1 to bypass.`,
          );
        }
      }
      if (EDIT_TOOLS.has(input.tool)) return;
      if (gateNativeEmailToolOrThrow(input.tool, output.args ?? {})) return;
      // Destructive-command gate (bash).
      if (input.tool !== 'bash') return;
      gateBashOrThrow(commandLineOf(output.args?.command), bashCwdOf(output.args, ctx?.directory));
    },
  };
};
