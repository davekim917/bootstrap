import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  describeGate,
  evaluateBashCommand,
  isLabSession,
  labTargetOf,
  extractCommands,
  parseLabScope,
  LAB_SCOPE_FILE_ENV,
} from './block-destructive-core';

/**
 * LAB-SCOPED EXEMPTION.
 *
 * Two predicates must BOTH hold for a step that needs approval to run without it:
 *   1. lab session  — NANOCLAW_INSTRUCTIONS_PROFILE === 'lab'
 *   2. lab target   — the resolved command names a LAB-* or configured extra repo
 *                     under the configured lab org, a `lab-`/`lab_` database, or
 *                     a `lab-` Render resource
 *
 * Lab org and extra repos come from an untracked lab-scope file; these tests
 * point BOOTSTRAP_LAB_SCOPE_FILE at a fixture naming a fictional org.
 *
 * The three-way matrix below is the contract: lab+lab allows, lab+prod holds,
 * prod-session+lab holds. Refusals, a forced push included, are never exempted.
 */

const PROFILE = 'NANOCLAW_INSTRUCTIONS_PROFILE';
let saved: string | undefined;

let scopeDir = '';
let scopeFile = '';
let savedScope: string | undefined;

beforeAll(() => {
  savedScope = process.env[LAB_SCOPE_FILE_ENV];
  scopeDir = mkdtempSync(join(tmpdir(), 'lab-scope-test-'));
  scopeFile = join(scopeDir, 'lab-scope.local.json');
  writeFileSync(scopeFile, JSON.stringify({ org: 'lab-org', extraRepos: ['TEAM-WIKI'] }));
  process.env[LAB_SCOPE_FILE_ENV] = scopeFile;
});

afterAll(() => {
  if (savedScope === undefined) delete process.env[LAB_SCOPE_FILE_ENV];
  else process.env[LAB_SCOPE_FILE_ENV] = savedScope;
  rmSync(scopeDir, { recursive: true, force: true });
});

beforeEach(() => {
  saved = process.env[PROFILE];
});

afterEach(() => {
  if (saved === undefined) delete process.env[PROFILE];
  else process.env[PROFILE] = saved;
});

function inLab(): void {
  process.env[PROFILE] = 'lab';
}

function outsideLab(): void {
  delete process.env[PROFILE];
}

const LAB_WORKTREE = '/workspace/worktrees/LAB-APP';
const PROD_WORKTREE = '/workspace/worktrees/APP';

// Checkouts on disk, since where a git config write lands is read from there: a lab clone, a non-lab sibling, a linked
// worktree of that sibling under a lab name, and a link from LAB_CLONE to the sibling's git directory.
const CHECKOUTS = realpathSync(mkdtempSync(join(tmpdir(), 'lab-config-')));
const LAB_CLONE = join(CHECKOUTS, 'worktrees', 'LAB-APP');
const SIBLING = join(CHECKOUTS, 'worktrees', 'APP');
const LAB_NAMED_WORKTREE = join(CHECKOUTS, 'worktrees', 'LAB-LINK');
const SIBLING_WORKTREE_DIR = join(SIBLING, '.git', 'worktrees', 'LAB-LINK');
mkdirSync(join(LAB_CLONE, '.git'), { recursive: true });
mkdirSync(join(LAB_CLONE, 'sub'));
writeFileSync(join(LAB_CLONE, '.git', 'config'), '');
mkdirSync(SIBLING_WORKTREE_DIR, { recursive: true });
writeFileSync(join(SIBLING, '.git', 'config'), '');
writeFileSync(join(SIBLING_WORKTREE_DIR, 'commondir'), '../..\n');
mkdirSync(LAB_NAMED_WORKTREE);
writeFileSync(join(LAB_NAMED_WORKTREE, '.git'), `gitdir: ${SIBLING_WORKTREE_DIR}\n`);
symlinkSync(join(SIBLING, '.git'), join(LAB_CLONE, 'shared'));
afterAll(() => rmSync(CHECKOUTS, { recursive: true, force: true }));

// A forced push is refused wherever it goes, so its target decides nothing about the verdict.
const FORCED_PUSH = /\bgit\b.* push (?:-f|--force|\S+ \+)/;

// (command, cwd) pairs whose target IS a lab target.
const LAB_TARGETS: Array<[string, string]> = [
  // git — bare remote resolved through a lab worktree checkout
  ['git push --force origin main', LAB_WORKTREE],
  ['git push -f', LAB_WORKTREE],
  ['git push origin +main', LAB_WORKTREE],
  // git — explicit lab URL, cwd irrelevant
  ['git push --force https://github.com/Lab-Org/LAB-APP.git main', '/tmp'],
  ['git push --force git@github.com:lab-org/LAB-RENDER-SPIKE.git main', '/tmp'],
  ['git push --force https://github.com/Lab-Org/TEAM-WIKI.git main', '/tmp'],
  // Pre-rename lowercase spellings. GitHub repo names are case-insensitive and
  // both repos were renamed up from lowercase, so agents still hold URLs like
  // these and GitHub redirects them to the current name.
  ['git push --force https://github.com/lab-org/lab-app.git main', '/tmp'],
  ['git push --force https://github.com/lab-org/team-wiki.git main', '/tmp'],
  ['git push --force origin main', '/workspace/worktrees/lab-app'],
  ['gh repo delete lab-org/lab-app --yes', '/tmp'],
  // git — -C relocates the effective checkout
  [`git -C ${LAB_WORKTREE} push -f origin develop`, '/tmp'],
  // psql — lab database / user / connection string
  ['psql -X -d lab_app -c "DROP TABLE users"', '/tmp'],
  ['psql -X --dbname=lab_app -c "TRUNCATE events"', '/tmp'],
  ['psql -X -U lab_app_admin -d lab_app -c "DELETE FROM sessions"', '/tmp'],
  [
    'psql -X postgresql://lab_app_admin@192.0.2.30/lab_app -c "DROP SCHEMA public CASCADE"',
    '/tmp',
  ],
  ['psql -X "host=example.com dbname=lab_app" -c "DROP TABLE t"', '/tmp'],
  // render — lab service / database argument
  ['render services delete lab-app-api --confirm', '/tmp'],
  ['render postgres delete lab-app-db', '/tmp'],
  // gh — LAB-* repos only
  ['gh repo delete Lab-Org/LAB-APP --yes', '/tmp'],
];

// Lab targets of steps nobody has to approve.
const UNHELD_LAB_TARGETS: Array<[string, string]> = [
  ['git push origin --delete scratch', LAB_WORKTREE],
  // git config — a write that lands in a lab clone's own config, wherever it is run from
  ['git config alias.st status', LAB_CLONE],
  [`git config --file ${LAB_CLONE}/.git/config alias.st status`, '/tmp'],
  [`git -C ${CHECKOUTS}/worktrees -C LAB-APP config alias.st status`, '/tmp'],
  [`GIT_DIR=${LAB_CLONE}/.git git config alias.st status`, '/tmp'],
  // a clone that makes a lab checkout
  [`git clone -c alias.st=status https://github.com/Lab-Org/LAB-APP.git ${CHECKOUTS}/worktrees/LAB-NEW`, '/tmp'],
  // other steps on the line that write nowhere a config write can be moved from
  [`mkdir -p ${CHECKOUTS}/elsewhere && git config alias.st status`, LAB_CLONE],
  ['git config alias.st status 2>/dev/null', LAB_CLONE],
];

// (command, cwd) pairs whose target is NOT a lab target. These must keep today's
// verdict in a lab room exactly as outside it.
// A database the line doesn't name is refused toward the scratch-postgres helper, in a lab room as outside it.
const REFUSED_NON_LAB_TARGETS = new Set(['psql "$DATABASE_URL" -c "DROP TABLE users"', `git -C ${LAB_CLONE} sync`]);
const NON_LAB_TARGETS: Array<[string, string]> = [
  // prod / dev databases
  ['psql -h db.example -d app_prod -c "DROP TABLE users"', LAB_WORKTREE],
  ['psql -h db.example -d app_dev -c "TRUNCATE events"', LAB_WORKTREE],
  ['psql postgresql://app_admin:$PW@example.com/app_prod -c "DROP TABLE t"', LAB_WORKTREE],
  // a runtime-constructed target has no visible lab signal — fails closed
  ['psql "$DATABASE_URL" -c "DROP TABLE users"', LAB_WORKTREE],
  // Snowflake has no lab tenant
  ['snow sql -c prod -q "DROP TABLE prod.orders"', LAB_WORKTREE],
  ['snow sql -c prod -q "DROP TABLE lab_app.orders"', LAB_WORKTREE],
  // non-LAB repos, by URL and by checkout
  ['git push --force https://github.com/Lab-Org/APP.git main', LAB_WORKTREE],
  ['git push --force Lab-Org/APP main', LAB_WORKTREE],
  ['git push --force origin main', PROD_WORKTREE],
  // a lab checkout does not launder a push aimed at a prod URL
  ['git push --force https://github.com/Lab-Org/APP.git main', LAB_WORKTREE],
  // wrong org — the owner is pinned to the configured lab org inside the pattern,
  // so a LAB-named repo belonging to anyone else is never exempt
  ['git push --force https://github.com/other-org/LAB-APP.git main', '/tmp'],
  ['git push --force https://github.com/other-org/lab-app.git main', '/tmp'],
  ['git push --force git@github.com:other-org/TEAM-WIKI.git main', '/tmp'],
  ['gh repo delete other-org/LAB-APP --yes', '/tmp'],
  // a repo whose name merely CONTAINS lab- is not a LAB-* repo
  ['git push --force https://github.com/lab-org/collab-tools.git main', '/tmp'],
  // non-lab Render resources
  ['render services delete app-prod-api --confirm', LAB_WORKTREE],
  // the wiki is lab-writable, not lab-deletable — in either casing
  ['gh repo delete Lab-Org/TEAM-WIKI --yes', LAB_WORKTREE],
  ['gh repo delete Lab-Org/team-wiki --yes', LAB_WORKTREE],
  ['gh repo delete Lab-Org/APP --yes', LAB_WORKTREE],
  // other platform CLIs are not in the exemption at all
  ['fly apps destroy lab-app-api', LAB_WORKTREE],
  ['aws s3 rb s3://lab-app --force', LAB_WORKTREE],
  // a program from a moved exec path can act on any checkout
  ['GIT_EXEC_PATH=/tmp/x git push --force origin main', LAB_CLONE],
];

// Steps that are not lab targets and that nobody has to approve.
const UNHELD_NON_LAB_TARGETS: Array<[string, string]> = [
  ['kubectl delete deployment lab-app-api', LAB_WORKTREE],
  // config every repository reads belongs to the user or the machine, not to a lab repository
  ["git config --global core.sshCommand 'ssh -i key'", LAB_CLONE],
  ['git config --system alias.st status', LAB_CLONE],
  ['git config --file ~/.gitconfig alias.st status', LAB_CLONE],
  ['git config -f "$HOME/.gitconfig" remote.origin.mirror true', LAB_CLONE],
  ['git config -f"$HOME/.gitconfig" alias.st status', LAB_CLONE],
  ['git config -f~/.gitconfig alias.st status', LAB_CLONE],
  ['git config -zf ~/.gitconfig alias.st status', LAB_CLONE],
  ['git config --glob alias.st status', LAB_CLONE],
  // a config write run from a lab clone that lands in another checkout's config
  [`git config --file ${SIBLING}/.git/config alias.st status`, LAB_CLONE],
  [`git --git-dir=${SIBLING}/.git config alias.st status`, LAB_CLONE],
  [`git -C ${SIBLING} config alias.st status`, LAB_CLONE],
  [`git -C ${LAB_CLONE} -C ${SIBLING} config alias.st status`, '/tmp'],
  [`git --work-tree ${LAB_CLONE} config alias.st status`, SIBLING],
  [`GIT_DIR=${SIBLING}/.git git config alias.st status`, LAB_CLONE],
  [`export GIT_DIR=${SIBLING}/.git; git config alias.st status`, LAB_CLONE],
  [`export GIT_'DIR'=${SIBLING}/.git; git config alias.st status`, LAB_CLONE],
  [`export GIT_DIR=${SIBLING}/.git; printf x | xargs sh -c 'git config alias.st status'`, LAB_CLONE],
  [`GIT_CONFIG=${SIBLING}/.git/config git config alias.st status`, LAB_CLONE],
  [`GIT_COMMON_DIR=${SIBLING}/.git git config alias.st status`, LAB_CLONE],
  [`git -C ${SIBLING}/.git --bare -C ${LAB_CLONE} config alias.st status`, '/tmp'],
  ['git config --file ../APP/.git/config alias.st status', LAB_CLONE],
  [`git config --file ${LAB_CLONE}/shared/config alias.st status`, LAB_CLONE],
  ['git config alias.st status', LAB_NAMED_WORKTREE],
  [`git --git-dir=${SIBLING_WORKTREE_DIR} config alias.st status`, LAB_CLONE],
  [`git --git-dir=${SIBLING}/.git remote add --mirror=push lab https://github.com/Lab-Org/LAB-APP`, LAB_CLONE],
  // no repository there to write to
  ['git config alias.st status', LAB_WORKTREE],
  // an alias can act on any checkout
  [`git -C ${LAB_CLONE} sync`, LAB_CLONE],
  // a clone writes into the checkout it makes, whatever its source
  [`git clone -c alias.st=status https://github.com/Lab-Org/LAB-APP.git ${CHECKOUTS}/worktrees/APP2`, LAB_CLONE],
  [`git clone --mirror https://github.com/Lab-Org/LAB-APP.git ${CHECKOUTS}/worktrees/APP-MIRROR`, LAB_CLONE],
  ['git clone -c alias.st=status https://github.com/Lab-Org/LAB-APP.git', SIBLING],
  [`git clone -c alias.st=status https://github.com/Lab-Org/APP.git ${CHECKOUTS}/worktrees/LAB-NEW`, '/tmp'],
  // a word the shell fills in where an option goes may be --global, --file or --git-dir
  ['scope=--global; git config "$scope" alias.st status', LAB_CLONE],
  ['git config -$X alias.st status', LAB_CLONE],
  ['git --$X config alias.st status', LAB_CLONE],
  // an option's value the shell fills in, unquoted, can split into more options
  ["git config --type $(printf 'path --global') alias.st status", LAB_CLONE],
  [`git -c $(printf 'a.b=c --git-dir=${SIBLING}/.git') config alias.st status`, LAB_CLONE],
  // a directory that isn't there yet, and a blob, which git config doesn't write
  [`git -C ${LAB_CLONE}/nope config alias.st status`, LAB_CLONE],
  [`git config --file ${LAB_CLONE}/nope/config alias.st status`, LAB_CLONE],
  ['git config --blob HEAD:x alias.st status', LAB_CLONE],
  // another step on the line writes where git looks for the config, so the write can land elsewhere
  [`git -C ${SIBLING} worktree add ${LAB_CLONE}/dependency && git -C ${LAB_CLONE}/dependency config alias.st status`, LAB_CLONE],
  [`ln -s ${SIBLING}/.git ${LAB_CLONE}/linked && git config --file ${LAB_CLONE}/linked/config alias.st status`, LAB_CLONE],
  [`mv ${LAB_CLONE}/sub ${LAB_CLONE}/sub-old && ln -s ${SIBLING} ${LAB_CLONE}/sub && git -C ${LAB_CLONE}/sub config alias.st status`, LAB_CLONE],
  [`echo x > ${LAB_CLONE}/sub/marker && git -C ${LAB_CLONE}/sub config alias.st status`, LAB_CLONE],
  [`tar -xf ${CHECKOUTS}/drop.tar -C ${LAB_CLONE} && git config alias.st status`, LAB_CLONE],
  [`printf x | xargs mkdir -p ${LAB_CLONE}/sub/.git; git -C ${LAB_CLONE}/sub config alias.st status`, LAB_CLONE],
  ['mkdir -p build && git config alias.st status', LAB_CLONE],
];

describe('predicate 1 — lab session', () => {
  test('true only for the exact `lab` profile', () => {
    outsideLab();
    expect(isLabSession()).toBe(false);
    process.env[PROFILE] = 'lab-ish';
    expect(isLabSession()).toBe(false);
    process.env[PROFILE] = 'LAB';
    expect(isLabSession()).toBe(false);
    inLab();
    expect(isLabSession()).toBe(true);
  });
});

describe('predicate 2 — lab target (pure; independent of the session)', () => {
  for (const [command, cwd] of [...LAB_TARGETS, ...UNHELD_LAB_TARGETS]) {
    test(`matches: ${command}`, () => {
      const cmds = extractCommands(command);
      expect(cmds.some(c => labTargetOf(c, cwd) !== null)).toBe(true);
    });
  }
  for (const [command, cwd] of [...NON_LAB_TARGETS, ...UNHELD_NON_LAB_TARGETS]) {
    test(`does not match: ${command}`, () => {
      const cmds = extractCommands(command);
      expect(cmds.some(c => labTargetOf(c, cwd) !== null)).toBe(false);
    });
  }
});

describe('lab session + lab target → allow, except what is refused everywhere', () => {
  for (const [command, cwd] of [...LAB_TARGETS, ...UNHELD_LAB_TARGETS].filter(([c]) => !FORCED_PUSH.test(c))) {
    test(`allows: ${command}`, () => {
      inLab();
      expect(evaluateBashCommand(command, { cwd }).action).toBe('allow');
    });
  }

  test('rm inside a LAB worktree joins the ephemeral allowlist', () => {
    inLab();
    for (const command of [
      'rm -rf /workspace/worktrees/LAB-APP/src',
      'rm -rf /workspace/worktrees/LAB-APP',
      'rm -rf /workspace/worktrees/TEAM-WIKI/docs',
      // pre-rename lowercase checkout dirs
      'rm -rf /workspace/worktrees/lab-app/src',
      'rm -rf /workspace/worktrees/team-wiki/docs',
      // host-path alias mount of the same directory
      'rm -rf /home/ubuntu/nanoclaw-v2/data/v2-topics/wg-a/task-abc/worktrees/LAB-APP/src',
    ]) {
      expect(evaluateBashCommand(command, { cwd: LAB_WORKTREE }).action).toBe('allow');
    }
  });

  test('a lab gate and a lab rm in one command line both clear', () => {
    inLab();
    const command = 'psql -X -d lab_app -c "DROP TABLE users" && rm -rf /workspace/worktrees/LAB-APP/src';
    expect(evaluateBashCommand(command, { cwd: LAB_WORKTREE }).action).toBe('allow');
  });

  test('a shell command a lab psql runs is not exempt with it', () => {
    inLab();
    const command = `psql -X -d lab_app -c 'DROP TABLE scratch' -c '\\! psql -h db.example -d app_prod -c "DROP TABLE users"'`;
    expect(evaluateBashCommand(command, { cwd: LAB_WORKTREE }).action).toBe('gate');
  });

  test('a non-lab gate alongside a lab gate still holds', () => {
    inLab();
    const command = 'psql -X -d lab_app -c "DROP TABLE users" && psql -h db.example -d app_prod -c "DROP TABLE users"';
    expect(evaluateBashCommand(command, { cwd: LAB_WORKTREE }).action).toBe('gate');
  });

  for (const command of [
    ...LAB_TARGETS.map(([c]) => c).filter(c => FORCED_PUSH.test(c)),
    'git clean -fd',
    `GIT_WORK_TREE=${PROD_WORKTREE} git clean -fd`,
    'xargs -a /dev/null env -C /prod/repo git push --force origin main',
    "xargs -a /dev/null env -C /prod/repo sh -c 'git push --force origin main'",
    `xargs -a /dev/null -I{} env -C ${LAB_WORKTREE} git push --force origin main`,
    "find / -name .git -exec sh -c 'cd \"$1\"; git clean -fdx' _ {} \\;",
    'find / -name .git -execdir git clean -fdx \\;',
    "printf x | xargs sh -c 'cd /prod/repo; git push --force origin main'",
    'cd /prod/repo && find . -maxdepth 0 -exec git push --force origin main \\;',
    'cd "$REPO" && git push --force origin main',
  ]) {
    test(`refused in a lab checkout too: ${command}`, () => {
      inLab();
      expect(evaluateBashCommand(command, { cwd: LAB_WORKTREE }).action).toBe('block');
    });
  }

  test('inside xargs, a lab step does not exempt a later non-lab step', () => {
    inLab();
    const prod = `xargs sh -c 'psql -X -d lab_app -c "DROP TABLE scratch"; psql -d app_prod -c "DROP TABLE users"' < list`;
    expect(evaluateBashCommand(prod, { cwd: LAB_WORKTREE }).action).toBe('gate');
    const labOnly = `xargs sh -c 'psql -X -d lab_app -c "DROP TABLE scratch"' < list`;
    expect(evaluateBashCommand(labOnly, { cwd: LAB_WORKTREE }).action).toBe('allow');
  });
});

describe('lab session + non-lab target → unchanged', () => {
  for (const [command, cwd] of NON_LAB_TARGETS) {
    test(`same verdict in a lab room as out of one: ${command}`, () => {
      const outside = evaluateBashCommand(command, { cwd }).action;
      inLab();
      const inside = evaluateBashCommand(command, { cwd }).action;
      expect(inside).toBe(outside);
      expect(inside).toBe(REFUSED_NON_LAB_TARGETS.has(command) || FORCED_PUSH.test(command) ? 'block' : 'gate');
    });
  }

  test('rm outside a LAB worktree still redirects to trash', () => {
    inLab();
    for (const command of [
      'rm -rf /workspace/worktrees/APP/src',
      'rm -rf /workspace/agent/notes',
      'rm -rf /workspace/worktrees/LAB-APP/../APP/src',
    ]) {
      expect(evaluateBashCommand(command, { cwd: LAB_WORKTREE }).action).toBe('block');
    }
  });

  test('protected home paths stay hard-blocked in a lab session', () => {
    inLab();
    for (const command of ['rm -rf ~/.ssh', 'rm -rf /', 'rm -rf /home/ubuntu/Documents']) {
      expect(evaluateBashCommand(command, { cwd: LAB_WORKTREE }).action).toBe('block');
    }
  });
});

describe('tier 1 is never exempted, lab or not', () => {
  for (const command of [
    'eval echo x',
    'bash -c "psql -X -d lab_app -c \'DROP TABLE users\'"',
    'sh -c "rm -rf /workspace/worktrees/LAB-APP"',
    'find /workspace/worktrees/LAB-APP -delete',
    'xargs rm < list',
    'shred -u /workspace/worktrees/LAB-APP/secret',
    'truncate -s 0 /workspace/worktrees/LAB-APP/log',
    'unlink /workspace/worktrees/LAB-APP/f',
  ]) {
    test(`blocks in a lab session: ${command}`, () => {
      inLab();
      expect(evaluateBashCommand(command, { cwd: LAB_WORKTREE }).action).toBe('block');
    });
  }
});

describe('non-lab session + lab target → unchanged', () => {
  // Outside a lab room a lab database named without a host is an unnamed local target, refused toward scratch-pg.
  const NO_HOST = new Set(['psql -X -d lab_app -c "DROP TABLE users"', 'psql -X --dbname=lab_app -c "TRUNCATE events"', 'psql -X -U lab_app_admin -d lab_app -c "DELETE FROM sessions"']);
  for (const [command, cwd] of LAB_TARGETS) {
    test(`still not exempt: ${command}`, () => {
      outsideLab();
      expect(evaluateBashCommand(command, { cwd }).action).toBe(NO_HOST.has(command) || FORCED_PUSH.test(command) ? 'block' : 'gate');
    });
  }

  test('rm inside a LAB worktree still redirects to trash outside a lab session', () => {
    outsideLab();
    expect(evaluateBashCommand('rm -rf /workspace/worktrees/LAB-APP/src', { cwd: LAB_WORKTREE }).action)
      .toBe('block');
  });

  test('a neighbouring profile does not inherit the exemption', () => {
    process.env[PROFILE] = 'labs';
    expect(evaluateBashCommand('psql -X -h db.example -d lab_app -c "DROP TABLE users"', { cwd: LAB_WORKTREE }).action).toBe('gate');
  });
});

describe('lab scope comes from local config and fails closed', () => {
  const deleteLabRepo = 'gh repo delete lab-org/LAB-APP --yes';
  const isLabPush = (url: string) => extractCommands(`git push --force ${url} main`).some(c => labTargetOf(c, '/tmp') !== null);

  function withScopeFile(path: string, body: () => void): void {
    const previous = process.env[LAB_SCOPE_FILE_ENV];
    process.env[LAB_SCOPE_FILE_ENV] = path;
    try {
      body();
    } finally {
      if (previous === undefined) delete process.env[LAB_SCOPE_FILE_ENV];
      else process.env[LAB_SCOPE_FILE_ENV] = previous;
    }
  }

  test('a missing config file means no lab org: a lab repo stays gated', () => {
    withScopeFile(join(scopeDir, 'absent.json'), () => {
      inLab();
      expect(evaluateBashCommand(deleteLabRepo, { cwd: '/tmp' }).action).toBe('gate');
    });
  });

  test('an empty override disables any lab org rather than falling back', () => {
    withScopeFile('', () => {
      inLab();
      expect(evaluateBashCommand(deleteLabRepo, { cwd: '/tmp' }).action).toBe('gate');
    });
  });

  test('a malformed config file means no lab org', () => {
    const bad = join(scopeDir, 'bad.json');
    writeFileSync(bad, '{"org": "lab org with spaces"}');
    withScopeFile(bad, () => {
      inLab();
      expect(evaluateBashCommand(deleteLabRepo, { cwd: '/tmp' }).action).toBe('gate');
    });
  });

  test('extra repos are writable but never deletable without approval', () => {
    inLab();
    expect(isLabPush('https://github.com/lab-org/TEAM-WIKI.git')).toBe(true);
    expect(evaluateBashCommand('gh repo delete lab-org/TEAM-WIKI --yes', { cwd: '/tmp' }).action).toBe('gate');
  });

  test('a dotted sibling of a lab repo is not that lab repo', () => {
    inLab();
    for (const repo of ['TEAM-WIKI.production', 'LAB-APP.prod', 'LAB-APP.git.bak']) {
      expect(isLabPush(`https://github.com/lab-org/${repo}.git`)).toBe(false);
      expect(evaluateBashCommand(`gh repo delete lab-org/${repo} --yes`, { cwd: '/tmp' }).action).toBe('gate');
    }
    expect(isLabPush('https://github.com/lab-org/LAB-APP.git')).toBe(true);
    expect(evaluateBashCommand(deleteLabRepo, { cwd: '/tmp' }).action).toBe('allow');
  });

  test('a lab org path on another host is not a lab repo', () => {
    for (const url of [
      'https://example.com/lab-org/TEAM-WIKI.git',
      'https://example.com/lab-org/LAB-APP.git',
      'https://example.com/github.com/lab-org/LAB-APP.git',
      'https://github.com.example.net/lab-org/LAB-APP.git',
      'git@example.com:lab-org/LAB-APP.git',
    ]) {
      expect(isLabPush(url)).toBe(false);
    }
    for (const url of [
      'https://github.com/lab-org/LAB-APP',
      'ssh://git@github.com/lab-org/LAB-APP.git',
      'ssh://git@ssh.github.com:443/lab-org/LAB-APP.git',
      'git@github.com:lab-org/LAB-APP.git',
    ]) {
      expect(isLabPush(url)).toBe(true);
    }
  });

  test('a narrowed config takes effect even when size and mtime are unchanged', () => {
    const file = join(scopeDir, 'narrowed.json');
    writeFileSync(file, JSON.stringify({ org: 'lab-org1' }));
    withScopeFile(file, () => {
      inLab();
      const command = 'gh repo delete lab-org1/LAB-APP --yes';
      expect(evaluateBashCommand(command, { cwd: '/tmp' }).action).toBe('allow');
      const { atime, mtime } = statSync(file);
      writeFileSync(file, JSON.stringify({ org: 'lab-org2' }));
      utimesSync(file, atime, mtime);
      expect(evaluateBashCommand(command, { cwd: '/tmp' }).action).toBe('gate');
    });
  });

  test('a config change is picked up without re-importing the core', () => {
    const other = join(scopeDir, 'other.json');
    writeFileSync(other, JSON.stringify({ org: 'second-org' }));
    withScopeFile(other, () => {
      inLab();
      expect(evaluateBashCommand(deleteLabRepo, { cwd: '/tmp' }).action).toBe('gate');
      expect(
        evaluateBashCommand('gh repo delete second-org/LAB-APP --yes', { cwd: '/tmp' }).action,
      ).toBe('allow');
    });
  });
});

describe('parseLabScope', () => {
  test('accepts an org with optional extra repos', () => {
    expect(parseLabScope('{"org":"lab-org"}')).toEqual({ org: 'lab-org', extraRepos: [] });
    expect(parseLabScope('{"org":"lab-org","extraRepos":["TEAM-WIKI"]}')).toEqual({
      org: 'lab-org',
      extraRepos: ['TEAM-WIKI'],
    });
  });

  test('rejects anything that could widen or break the pattern', () => {
    for (const text of [
      'not json',
      '[]',
      'null',
      '{}',
      '{"org":""}',
      '{"org":".*"}',
      '{"org":"a|b"}',
      '{"org":"lab-org","extraRepos":"TEAM-WIKI"}',
      '{"org":"lab-org","extraRepos":[".*|x"]}',
      '{"org":"lab-org","extraRepos":[1]}',
    ]) {
      expect(parseLabScope(text)).toBeNull();
    }
  });
});

describe('the approval description skips exempt steps', () => {
  test('an exempt lab step is not described; the step that was gated is', () => {
    inLab();
    const command = 'gh repo delete lab-org/LAB-APP --yes && gh repo delete example-corp/widget --yes';
    const verdict = evaluateBashCommand(command, { cwd: '/tmp' });
    expect(verdict.action).toBe('gate');
    const card = describeGate(command, verdict.reason!, '/tmp');
    expect(card.summary).toContain('example-corp/widget');
    expect(card.label + card.summary).not.toContain('LAB-APP');
  });
});
