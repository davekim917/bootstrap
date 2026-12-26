import { afterAll, beforeAll } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// One temporary folder for the whole run, so nothing a test leaves behind stays in /tmp. `bun test` never fires the
// process's exit event, so the folder is removed after the last test, or after each file where a worker runs several.
const root = mkdtempSync(join(tmpdir(), 'bst-'));
process.env.TMPDIR = root;
beforeAll(() => void mkdirSync(root, { recursive: true }));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// A gws login in the machine's own config directory, or an access token in the environment, makes the email gate refuse
// every send that names a credentials file, so the suite runs as on a machine with neither: a config directory that
// does not exist. Tests of those refusals set their own.
process.env.GOOGLE_WORKSPACE_CLI_CONFIG_DIR = join(root, 'gws');
delete process.env.GOOGLE_WORKSPACE_CLI_TOKEN;
