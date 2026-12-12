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
      if (tool === 'shell' && typeof args.command !== 'string') throw new Error('BLOCKED: invalid shell command');
      if (tool === 'patch') return guardOpenCodeTool('apply_patch', { patchText: args.patchText }, directory);
      if (tool === 'edit' || tool === 'write') return guardOpenCodeTool(tool, { path: args.path }, directory);
      const name = tool === 'shell' ? 'bash' : tool === 'subagent' ? 'task' : tool;
      guardOpenCodeTool(name, args, directory, (await isRemote(ctx, event)) ? 'remote' : 'local');
    });

    // Code Mode's Bun file APIs ask for edit permission without executing a write tool.
    await ctx.permission.hook('evaluate', (event) => {
      if (event.action !== 'edit' || event.effect === 'deny' || process.env.SKIP_FILE_PROTECTION === '1') return;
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
