import { firstProtectedPath, UNREADABLE_EDIT_TARGET } from '../file-protection-core';
import {
  assertCoreExports,
  fileProtectionMessage,
  guardOpenCodeTool,
  sanitizeMcpName,
  writeLoadReceipt,
} from '../opencode-guard-core';

type Call = {
  tool: string;
  input: unknown;
  info?: { name: string; options?: { namespace?: string } };
};
type Permission = {
  action: string;
  resources: readonly string[];
  metadata?: Record<string, unknown>;
  effect: 'allow' | 'ask' | 'deny';
  message?: string;
};
type Context = {
  location: { directory: string };
  tool: { hook(name: 'execute.before', callback: (call: Call) => Promise<void>): Promise<unknown> };
  permission: { hook(name: 'evaluate', callback: (event: Permission) => void): Promise<unknown> };
  mcp: { list(): Promise<{ data: { name: string; status: { status: string } }[] }> };
};

async function isRemote(ctx: Context, { tool, info }: Call) {
  const namespace = info?.options?.namespace;
  if (!namespace || tool !== `${namespace}_${sanitizeMcpName(info.name)}`) return false;
  const { data } = await ctx.mcp.list();
  return data.some((server) => server.status.status === 'connected' && sanitizeMcpName(server.name) === namespace);
}

export default {
  id: 'nanoclaw-guard',
  async setup(ctx: Context) {
    assertCoreExports();
    const { directory } = ctx.location;
    if (!directory) throw new Error('OpenCode guard needs a location directory');
    await ctx.tool.hook('execute.before', async (event) => {
      const { input, tool } = event;
      const args =
        input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
      if (tool === 'opencode_worktree_remove' || tool === 'opencode.worktree_remove') {
        throw new Error('BLOCKED: native worktree removal is disabled. Use the managed removal gate.');
      }
      // Scheduled shell jobs run without a new tool call or approval on each execution.
      if (tool === 'automation_create' || tool === 'automation.create') {
        const action = args.action;
        if (action && typeof action === 'object' && 'type' in action && action.type === 'shell') {
          throw new Error('BLOCKED: scheduled shell commands cannot be approved per run.');
        }
      }
      // A session cd changes the base of relative permission resources without moving the plugin location.
      if (tool === 'cd' && args.path !== null) {
        throw new Error('BLOCKED: keep the session directory fixed. Use the shell workdir argument instead.');
      }
      if (tool === 'shell') {
        if (typeof args.command !== 'string') throw new Error('BLOCKED: invalid shell command');
        // OpenCode expands home and machine paths before execution. The shared shell guard resolves plain paths.
        const dir = args.workdir;
        if (dir !== undefined && (typeof dir !== 'string' || !dir || /^(?:~|[^/]+:)|\\/.test(dir))) {
          throw new Error('BLOCKED: use a plain local path for the shell workdir.');
        }
      }
      if (tool === 'patch') return guardOpenCodeTool('apply_patch', { patchText: args.patchText }, directory);
      if (tool === 'edit' || tool === 'write') return guardOpenCodeTool(tool, { path: args.path }, directory);
      const name = tool === 'shell' ? 'bash' : tool === 'subagent' ? 'task' : tool;
      guardOpenCodeTool(name, args, directory, (await isRemote(ctx, event)) ? 'remote' : 'local');
    });

    // Code Mode's Bun file APIs ask for edit permission without executing a write tool.
    await ctx.permission.hook('evaluate', (event) => {
      if (event.effect === 'deny') return;
      // The native read-only webfetch tool supplies a decoded format. Code Mode fetch supplies a method instead.
      if (event.action === 'webfetch') {
        const meta = event.metadata;
        if (meta && !('method' in meta) && ['text', 'html', 'markdown'].includes(String(meta.format))) return;
        event.effect = 'deny';
        event.message = 'BLOCKED: Code Mode fetch is disabled. Use the read-only webfetch tool.';
        return;
      }
      if (event.action === 'shell' && event.resources.some((resource) => /^opencode api(?:\s|$)/.test(resource))) {
        event.effect = 'deny';
        event.message = 'BLOCKED: the OpenCode API transport is disabled.';
        return;
      }
      if (event.action !== 'edit' || process.env.SKIP_FILE_PROTECTION === '1') return;
      const blocked =
        event.resources.length && event.resources.every((path) => typeof path === 'string' && path)
          ? firstProtectedPath([...event.resources], directory)
          : UNREADABLE_EDIT_TARGET;
      if (!blocked) return;
      event.effect = 'deny';
      event.message = fileProtectionMessage(blocked, 'edit', directory);
    });
    writeLoadReceipt();
  },
};
