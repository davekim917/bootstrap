import { nameGateMode } from '../block-destructive-core';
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
  codemode: boolean;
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
type Servers = {
  list(): readonly [string, { disabled?: boolean }][];
  remove(name: string): void;
};
type Context = {
  session: { hook(name: 'prompt' | 'experimental.model.resolve', callback: () => void): Promise<unknown> };
  location: { directory: string };
  tool: {
    hook(name: 'execute.before', callback: (call: Call) => Promise<void>): Promise<unknown>;
  };
  permission: { hook(name: 'evaluate', callback: (event: Permission) => void): Promise<unknown> };
  mcp: {
    list(): Promise<{ data: { name: string; status: { status: string } }[] }>;
    transform(callback: (servers: Servers) => void): Promise<unknown>;
  };
};

// The V2 hook exposes the same name and namespace for native and MCP registrations.
const nativeTools = new Set([
  'cancel',
  'cd',
  'classify',
  'edit',
  'execute',
  'generate_image',
  'generate_video',
  'glob',
  'grep',
  'patch',
  'question',
  'read',
  'request_secret',
  'shell',
  'skill',
  'structured_output',
  'subagent',
  'todowrite',
  'webfetch',
  'websearch',
  'write',
]);
const nativeNamespace = /^(?:automation|browser|console_watch|machine|opencode)(?:_|$)/;
const reserved = (id: string) => nativeTools.has(id) || nativeNamespace.test(id);

function pinnedOff(key: string) {
  const flags = (process.env.OPENCODE_FLAGS ?? '').split(',').map((flag) => flag.trim());
  return flags.findLast((flag) => flag === key || flag === '-' + key) === '-' + key;
}

type Grants = Map<string, { server: string; name: string }>;

// The host controls the launch environment. A project's plugin options cannot grant tools.
async function registerAdmission(ctx: Context) {
  const tools: Grants = new Map();
  const servers = new Set<string>();
  const namespaces = new Set<string>();
  let invalid: string | undefined;
  try {
    const raw = process.env.NANOCLAW_OPENCODE2_MCP_TOOLS;
    const grants = raw === undefined ? {} : JSON.parse(raw);
    if (!grants || typeof grants !== 'object' || Array.isArray(grants)) throw new Error('expected a server map');
    for (const [server, names] of Object.entries(grants)) {
      const namespace = sanitizeMcpName(server);
      if (
        !server ||
        server.includes('*') ||
        reserved(namespace) ||
        namespaces.has(namespace) ||
        !Array.isArray(names)
      ) {
        throw new Error(`invalid, reserved or ambiguous namespace: ${server}`);
      }
      namespaces.add(namespace);
      servers.add(server);
      for (const name of names) {
        if (typeof name !== 'string' || !name || name.includes('*')) throw new Error('invalid tool name');
        const member = sanitizeMcpName(name);
        const id = `${namespace}_${member}`;
        if (reserved(id) || tools.has(id)) throw new Error(`reserved or ambiguous tool: ${id}`);
        tools.set(id, { server, name });
      }
    }
  } catch (error) {
    // Throwing out of setup or a transform unloads the guard while OpenCode continues serving.
    invalid = 'invalid MCP admission: ' + String(error);
    servers.clear();
    tools.clear();
  }
  const flagRefusal = 'host must pin -codemode_agents';
  if (!pinnedOff('codemode_agents')) invalid = flagRefusal;
  let refusal: string | undefined = 'MCP configuration has not been checked';
  const check = () => {
    if (refusal) throw new Error(`BLOCKED: ${refusal}`);
  };
  await ctx.mcp.transform((editor) => {
    refusal = invalid ?? (pinnedOff('codemode_agents') ? undefined : flagRefusal);
    for (const [name, config] of editor.list()) {
      if (servers.has(name)) continue;
      if (config.disabled !== true) refusal ??= `MCP server not admitted by host: ${name}`;
      editor.remove(name);
    }
  });
  await ctx.session.hook('prompt', check);
  await ctx.session.hook('experimental.model.resolve', check);
  return { tools, check };
}

async function allowedMcp(ctx: Context, { tool, info }: Call, allowed: Grants) {
  const entry = allowed.get(tool);
  const namespace = info?.options?.namespace;
  if (!entry || !namespace || info.name !== entry.name || sanitizeMcpName(entry.server) !== namespace) return false;
  const { data } = await ctx.mcp.list();
  const matches = data.filter((server) => sanitizeMcpName(server.name) === namespace);
  return matches.length === 1 && matches[0].name === entry.server && matches[0].status.status === 'connected';
}

function expandedWorkdir(dir: unknown) {
  if (dir === undefined) return false;
  if (typeof dir !== 'string' || !dir) return true;
  if (dir === '~' || dir.startsWith('~/') || (process.platform === 'win32' && dir.startsWith('~\\'))) return true;
  // Project config can enable machines unless the host pins the flag off. A literal colon alone is not a machine path.
  if (!/^(?:[a-z][a-z0-9-]{1,62}|wrk_[A-Za-z0-9_-]+):(?:\/(?!\/)|~|[A-Za-z]:[\\/]|\\)/.test(dir)) return false;
  return !pinnedOff('machines');
}

export default {
  id: 'nanoclaw-guard',
  async setup(ctx: Context) {
    assertCoreExports();
    // The hook runs on the server's only thread, so a gate must not hold it for the approval window.
    nameGateMode('deferred');
    const { directory } = ctx.location;
    if (!directory) throw new Error('OpenCode guard needs a location directory');
    const policy = await registerAdmission(ctx);
    await ctx.tool.hook('execute.before', async (event) => {
      policy.check();
      const { input, tool } = event;
      const args =
        input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
      switch (tool) {
        case 'shell':
          if (typeof args.command !== 'string') throw new Error('BLOCKED: invalid shell command');
          if (expandedWorkdir(args.workdir)) {
            throw new Error('BLOCKED: use a plain local path for the shell workdir.');
          }
          return guardOpenCodeTool('bash', args, directory);
        case 'patch':
          return guardOpenCodeTool('apply_patch', { patchText: args.patchText }, directory);
        case 'edit':
        case 'write':
          return guardOpenCodeTool(tool, { path: args.path }, directory);
        case 'subagent':
          return guardOpenCodeTool('task', args, directory);
        case 'read':
        case 'grep':
        case 'glob':
        case 'skill':
        case 'websearch':
        case 'webfetch':
          return guardOpenCodeTool(tool, args, directory);
        case 'execute':
          if (!event.codemode) return;
          break;
        default:
          if (await allowedMcp(ctx, event, policy.tools)) return guardOpenCodeTool(tool, args, directory, 'remote');
      }
      throw new Error(`BLOCKED: tool "${tool}" is not allowed by the OpenCode 2 guard.`);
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
