import { afterAll, describe, it, expect } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir, userInfo } from 'os';
import { basename, dirname, join } from 'path';
import { evaluateBashCommand } from './block-destructive-core';
import {
    isProtectedEditPath,
    editPathsFromToolInput,
    checkEditProtection,
    editRefusal,
    guardRoots,
} from './file-protection-core';

describe('isProtectedEditPath', () => {
    it('blocks protected segments', () => {
        for (const p of [
            '.env',
            'app/.env.local',
            'package-lock.json',
            'pnpm-lock.yaml',
            'yarn.lock',
            '.git/config',
            'repo/.git/HEAD',
            '.public-boundary-allowlist.json',
            'repo/.public-boundary-baseline.json',
        ]) {
            expect(isProtectedEditPath(p)).toBe(true);
        }
    });

    it('blocks terraform glob paths', () => {
        expect(isProtectedEditPath('terraform/main.tf')).toBe(true);
        expect(isProtectedEditPath('infra/terraform/prod.tf')).toBe(true);
        expect(isProtectedEditPath('/workspace/repo/terraform/main.tf')).toBe(true);
        expect(isProtectedEditPath('/workspace/repo/infra/terraform/prod.tf')).toBe(true);
        expect(isProtectedEditPath('C:\\repo\\terraform\\main.tf')).toBe(true);
        expect(isProtectedEditPath('C:\\repo\\infra\\terraform\\prod.tf')).toBe(true);
    });

    it('protects .git itself, which is a file in a linked worktree', () => {
        expect(isProtectedEditPath('.git')).toBe(true);
        expect(isProtectedEditPath('/workspace/repo/.git')).toBe(true);
        expect(isProtectedEditPath('.github/workflows/ci.yml')).toBe(false);
    });

    it.each(['lab-scope', 'dev-scope', 'merge-scope', 'send-scope', 'response-secrets'])('lets a shell command only read %s.local.json', (name) => {
        const path = `/srv/example/bootstrap/${name}.local.json`;
        expect(checkEditProtection('Write', { file_path: path })).toBe(path);
        const verdicts = (commands: string[]) => commands.map(command => [command, evaluateBashCommand(command, { cwd: tmpdir() }).action]);
        const refused = [`trash ${path}`, `ln -sf /tmp/x.json ${path}`, `install /tmp/x.json ${path}`, `rsync /tmp/x.json ${path}`,
            `git -C /srv/example/bootstrap checkout -- ${name}.local.json`, `git -C /srv/example/bootstrap restore ${name}.local.json`,
            `echo '{}' > ${path}`, `F=${path}; mv "$F" /tmp/x.json`, `git -C /srv/example/bootstrap log --output=${path}`, `less -o ${path} /tmp/x`];
        expect(verdicts(refused)).toEqual(refused.map(command => [command, 'block']));
        const reads = [`cat ${path}`, `jq . ${path}`, `git -C /srv/example/bootstrap log -- ${name}.local.json`, `BOOTSTRAP_X_FILE=${path} bun test a.test.ts`];
        expect(verdicts(reads)).toEqual(reads.map(command => [command, 'allow']));
    });

    it.each([
        'cp /tmp/x "$D/.env"', 'echo a | tee "$OUT/.env"', 'mv /tmp/x $D/.env.local', 'cp /tmp/x "$REPO/.git/config"', 'sed -i s/a/b/ "$D/yarn.lock"',
        'cp /tmp/x "$(pwd)/.env"', 'cp /tmp/x .env*', 'cp /tmp/x */.env', 'echo a | tee .git/hook*', 'sed -i s/a/b/ terraform/*.tf', 'dd if=/tmp/x of=*/package-lock.json',
    ])('refuses a shell write to a protected name through a glob or a value: %s', (command) => {
        expect(evaluateBashCommand(command, { cwd: tmpdir() }).action).toBe('block');
    });

    it('follows a symlink to a gate\'s settings file, made or not', () => {
        const dir = mkdtempSync(join(tmpdir(), 'settings-link-'));
        try {
            const link = join(dir, 'neutral');
            symlinkSync('/srv/example/bootstrap/send-scope.local.json', link);
            const lines = [`echo {} > ${link}`, `cp /tmp/x ${link}`, `echo {} | tee ${link}`, `trash ${link}`];
            expect(lines.map(line => [line, evaluateBashCommand(line, { cwd: tmpdir() }).action])).toEqual(lines.map(line => [line, 'block']));
            expect(checkEditProtection('Write', { file_path: link })).toBe(link);
            expect(evaluateBashCommand(`cat ${link}`, { cwd: tmpdir() }).action).toBe('allow');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('allows template/allowlisted files even though they look protected', () => {
        for (const p of ['.env.example', '.env.sample', '.env.template', '.gitignore', '.dockerignore']) {
            expect(isProtectedEditPath(p)).toBe(false);
        }
    });

    it('allows ordinary source files', () => {
        for (const p of ['src/index.ts', 'README.md', 'lib/foo/bar.js', '']) {
            expect(isProtectedEditPath(p)).toBe(false);
        }
    });
});

describe('the checkout the guard runs from', () => {
    const GUARD_ROOT = guardRoots(import.meta.dir).roots[0];
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'guard-root-')));
    mkdirSync(join(root, 'plugins'));
    const link = join(realpathSync(tmpdir()), `guard-link-${process.pid}`);
    symlinkSync(join(root, 'plugins'), link);
    afterAll(() => {
        rmSync(link, { force: true });
        rmSync(root, { recursive: true, force: true });
    });
    const LIVE = /This is the live guard or its source\. Edit a worktree and open a PR\.$/;

    it.each([
        ['a file in it', join(root, 'plugins/a.ts'), undefined],
        ['a new file in a new directory', join(root, 'plugins/new/a.ts'), undefined],
        ['a relative path from inside it', 'a.ts', join(root, 'plugins')],
        ['a path that leaves and returns', join(root, 'plugins/../../', root.split('/').at(-1)!, 'a.ts'), undefined],
        ['a path through a symlink', join(link, 'a.ts'), undefined],
        ['a template name in it', join(root, '.env.example'), undefined],
        ['the checkout itself', root, undefined],
    ])('refuses %s', (_name, path, cwd) => {
        expect(isProtectedEditPath(path, cwd, { roots: [root] })).toBe(true);
        expect(editRefusal(path, cwd, { roots: [root] })).toMatch(LIVE);
    });

    it.each([
        ['a sibling whose name starts the same', `${root}-worktree/plugins/a.ts`],
        ['a local settings file at its root', join(root, 'example.local.json')],
        ['a file elsewhere', join(tmpdir(), 'a.ts')],
    ])('leaves %s as it was', (_name, path) => {
        expect(isProtectedEditPath(path, undefined, { roots: [root] })).toBe(false);
    });

    it('keeps an owner file that was protected, protected', () => {
        expect(isProtectedEditPath(join(root, 'dev-scope.local.json'), undefined, { roots: [root] })).toBe(true);
        expect(editRefusal(join(root, 'dev-scope.local.json'), undefined, { roots: [root] })).toContain('is protected from automated edits');
    });

    it.each([
        ['Claude', 'plugins/known_marketplaces.json', [
            [(source: string) => JSON.stringify({ shop: { installLocation: source } }), 'source'],
            [() => JSON.stringify({ other: { installLocation: '/srv/example/other' } }), 'copy'],
            [(source: string) => JSON.stringify({ shop: { source: { source: 'directory', path: source } } }), 'unread'],
            [() => JSON.stringify({ shop: { installLocation: '~/marketplaces/shop' } }), 'unread'],
            [() => JSON.stringify({ shop: { installLocation: 'https://example.test/shop.git' } }), 'unread'],
        ]],
        ['Codex', 'config.toml', [
            [(source: string) => `[marketplaces.shop]\nsource_type = "local"\nsource = "${source}"\n`, 'source'],
            [() => '[marketplaces.shop]\nsource_type = "git"\nsource = "https://example.test/shop.git"\n', 'copy'],
            [() => '[marketplaces.other]\nsource_type = "local"\nsource = "/srv/example/other"\n', 'copy'],
            [() => '[marketplaces.shop]\nsource_type = "local"\nsource = "~/marketplaces/shop"\n', 'unread'],
            [() => '[marketplaces.shop]\nsource_type = "local"\n', 'unread'],
            [() => '[marketplaces.shop]\nsource_type = "local"\nsource = "file:///srv/example/shop"\n', 'unread'],
            [() => '[marketplaces.shop]\nsource = "file:///srv/example/shop"\n', 'unread'],
        ]],
    ] as const)('is the source too for a copy %s installed, as its record names it', (name, record, rows) => {
        const home = join(root, name);
        const here = join(home, 'plugins/cache/shop/bootstrap-workflow/1.0.0/hooks/guards');
        const source = join(home, 'source');
        mkdirSync(here, { recursive: true });
        mkdirSync(join(source, '.claude-plugin'), { recursive: true });
        writeFileSync(join(source, '.claude-plugin/marketplace.json'), '{}');
        const copy = dirname(dirname(here));
        expect(guardRoots(here)).toEqual({ roots: [copy] });
        const read = (text: string) => {
            writeFileSync(join(home, record), text);
            const guard = guardRoots(here);
            return guard.unread ? 'unread' : guard.roots.length > 1 ? 'source' : 'copy';
        };
        expect(rows.map(([text]) => read(text(source)))).toEqual(rows.map(([, want]) => want));
        for (const broken of ['{ not a record', rows[0][0](join(home, 'gone'))]) {
            writeFileSync(join(home, record), broken);
            const guard = guardRoots(here);
            expect(guard.roots).toEqual([copy]);
            expect(isProtectedEditPath('/srv/example/app/a.ts', undefined, guard)).toBe(true);
            expect(editRefusal('/srv/example/app/a.ts', undefined, guard)).toContain("can't tell which checkout it was installed from");
        }
    });

    it('is found from this file', () => {
        expect(existsSync(join(GUARD_ROOT, 'plugins/workflow/hooks/guards/file-protection-core.ts'))).toBe(true);
        expect(checkEditProtection('Write', { file_path: join(GUARD_ROOT, 'README.md') })).toBe(join(GUARD_ROOT, 'README.md'));
    });

    it('is refused by the Claude hook', () => {
        const hook = Bun.spawnSync(['bun', join(import.meta.dir, 'file-protection.ts')], { stdin: Buffer.from(JSON.stringify({ tool_name: 'Write', tool_input: { file_path: import.meta.path } })) });
        expect(hook.exitCode).toBe(2);
        expect(hook.stderr.toString()).toContain('This is the live guard or its source. Edit a worktree and open a PR.');
    });

    const target = join(GUARD_ROOT, 'plugins/x.ts');
    it.each([
        ['a redirect', `echo a > ${target}`],
        ['a redirect after cd', `cd ${GUARD_ROOT}/plugins && echo a >> x.ts`],
        ['tee', `echo a | tee ${target}`],
        ['cp', `cp /tmp/a.ts ${target}`],
        ['cp into its directory', `cp /tmp/a.ts ${GUARD_ROOT}/plugins`],
        ['mv', `mv /tmp/a.ts ${target}`],
        ['sed -i', `sed -i s/a/b/ ${target}`],
        ['ln -sf', `ln -sf /tmp/a.ts ${target}`],
        ['tar extracting into it', `tar -xf /tmp/a.tar -C ${GUARD_ROOT}`],
        ['unzip into it', `unzip -o /tmp/a.zip -d ${GUARD_ROOT}`],
        ['patch in it', `patch -p1 -d ${GUARD_ROOT} -i /tmp/a.diff`],
        ['perl -pi', `perl -pi -e s/a/b/ ${target}`],
        ['awk -i inplace', `awk -i inplace 1 ${target}`],
        ...['apply /tmp/a.diff', 'am /tmp/a.mbox', 'rebase origin/main', 'cherry-pick abc', 'revert abc', 'mv a b',
            'checkout-index -a -f', 'read-tree -u --reset HEAD~1', 'checkout -f'].map(sub => [`git ${sub}`, `git -C ${GUARD_ROOT} ${sub}`]),
        ['git --work-tree', `git --work-tree=${GUARD_ROOT} --git-dir=${GUARD_ROOT}/.git checkout -f`],
        ['GIT_WORK_TREE', `GIT_WORK_TREE=${GUARD_ROOT} git reset --hard HEAD~5`],
        ['core.worktree', `git -c core.worktree=${GUARD_ROOT} checkout -f`],
        ['git log --output', `git -C ${GUARD_ROOT} log --output=${target}`],
        ['less -o', `less -o ${target} /tmp/x`],
        ['a shell apply_patch', `apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: ${target}\n+a\n*** End Patch\nEOF`],
    ])('refuses a shell write by %s', (_name, command) => {
        const verdict = evaluateBashCommand(command, { cwd: tmpdir() });
        expect(verdict.action).toBe('block');
        expect(verdict.reason).toMatch(LIVE);
    });

    it.each([
        ['a merge without --ff-only', 'merge origin/main'],
        ['a pull of another branch', 'pull origin feature'],
        ['a pull naming the remote and branch', 'pull --ff-only origin main'],
        ['a fast-forward of a local branch', 'merge --ff-only feature'],
        ['a merge of a commit', 'merge abc1234'],
        ['a pull --rebase', 'pull --rebase'],
        ['a pull whose remote -c points elsewhere', '-c url./tmp/other.insteadOf=https://example.test/shop.git pull --ff-only'],
        ['a pull with --config-env', '--config-env=url./tmp/other.insteadOf=OTHER pull --ff-only'],
        ['a pull with --git-dir', `--git-dir=/tmp/other/.git --work-tree=${GUARD_ROOT} pull --ff-only`],
    ])('refuses an update that may land unreviewed code, saying what to run: %s', (_name, update) => {
        const verdict = evaluateBashCommand(`git -C ${GUARD_ROOT} ${update}`, { cwd: tmpdir() });
        expect([verdict.action, verdict.reason]).toEqual(['block', expect.stringContaining('Run plain `git pull --ff-only` in it')]);
    });

    it('refuses the allowed update when the line gives git configuration in the environment', () => {
        for (const line of [`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url./tmp/other.insteadOf GIT_CONFIG_VALUE_0=https://example.test/shop.git git -C ${GUARD_ROOT} pull --ff-only`,
            `export GIT_CONFIG_GLOBAL=/tmp/other.gitconfig; git -C ${GUARD_ROOT} pull`, `export "GIT_CONFIG_GLOBAL=/tmp/other.gitconfig"; git -C ${GUARD_ROOT} pull`,
            `HOME=/tmp/other git -C ${GUARD_ROOT} pull --ff-only`]) {
            expect([line, evaluateBashCommand(line, { cwd: tmpdir() }).action]).toEqual([line, 'block']);
        }
    });

    it.each([
        ['a glob', `echo x > ${dirname(GUARD_ROOT)}/${basename(GUARD_ROOT).slice(0, -1)}?/README.md`],
        ['a value set earlier on the line', `D=${GUARD_ROOT}; echo x > $D/README.md`],
        ['an exported value set earlier on the line', `export D=${GUARD_ROOT}; echo x > "$D"/README.md`],
        ['a directory set on the line and a name a loop sets', `OUT=${GUARD_ROOT}; for n in a b; do echo x > "$OUT/$n.txt"; done`],
    ])('refuses a redirect into it through %s', (_name, command) => {
        expect(evaluateBashCommand(command, { cwd: tmpdir() }).action).toBe('block');
    });

    it.each([
        ['a redirect into a directory set on the line, with a name a loop sets', 'OUT=/tmp/o; for n in a b; do echo x > "$OUT/$n.json"; done', 'allow'],
        ['a redirect into a directory a substitution prints, with a name a loop sets', 'D=$(mktemp -d); for n in a b; do echo x > "$D/$n.json"; done', 'allow'],
        ['a copy to an unknown name in an unknown directory', 'cp /tmp/x "$D/$f"', 'allow'],
        ['a glob that may name a gate\'s settings in an unknown directory', 'cp /tmp/x $D/*.local.json', 'block'],
    ])('away from it, %s', (_name, command, action) => {
        expect(evaluateBashCommand(command, { cwd: tmpdir() }).action).toBe(action);
    });

    it.each([
        ['tar -C', `tar -xzf /tmp/p.tgz -C ${dirname(GUARD_ROOT)}`, 'block'],
        ['tar in it, after cd', `cd ${dirname(GUARD_ROOT)} && tar -xf /tmp/p.tar`, 'block'],
        ['unzip -d', `unzip -o /tmp/p.zip -d ${dirname(GUARD_ROOT)}`, 'block'],
        ['rsync of what a directory holds', `rsync -a /tmp/p/ ${dirname(GUARD_ROOT)}/`, 'block'],
        ['cp -r of what a directory holds', `cp -r /tmp/p/. ${dirname(GUARD_ROOT)}/`, 'block'],
        ['cp -r of a directory with its name', `cp -r /tmp/${basename(GUARD_ROOT)} ${dirname(GUARD_ROOT)}/`, 'block'],
        ['cp -r of a directory with another name', `cp -r /tmp/other ${dirname(GUARD_ROOT)}/`, 'allow'],
        ['cp -rT onto it', `cp -rT /tmp/p ${dirname(GUARD_ROOT)}`, 'block'],
        ['cp -r --no-target-directory onto it', `cp -r --no-target-directory /tmp/p ${dirname(GUARD_ROOT)}`, 'block'],
        ['cp -r of a glob two levels up', `cp -r /tmp/p/* ${dirname(dirname(GUARD_ROOT))}/`, 'block'],
        ['rsync of a glob two levels up', `rsync -a /tmp/p/* ${dirname(dirname(GUARD_ROOT))}/`, 'block'],
        ['a move of a file into it', `mv /tmp/report.pdf ${dirname(GUARD_ROOT)}/`, 'allow'],
        ['a move of a file two levels up', `mv /tmp/notes.md ${dirname(dirname(GUARD_ROOT))}/`, 'allow'],
    ])('into the directory above it, %s', (_name, command, action) => {
        expect(evaluateBashCommand(command, { cwd: tmpdir() }).action).toBe(action);
    });

    it.each([
        ['a glob in it', `trash ${GUARD_ROOT}/plugins/*`],
        ['a value the line does not set, from inside it', `cd ${GUARD_ROOT} && rm -rf "$x"`],
        ['removing the directory that holds it', `trash ${dirname(GUARD_ROOT)}`],
        ['git clean in it', `git -C ${GUARD_ROOT} clean -fdx`],
        ['rsync --delete into it', `rsync -a --delete /tmp/x/ ${GUARD_ROOT}/`],
    ])('refuses a shell write that may reach it by %s', (_name, command) => {
        const verdict = evaluateBashCommand(command, { cwd: tmpdir() });
        expect([verdict.action, verdict.reason]).toEqual(['block', expect.stringMatching(/live guard/)]);
    });

    it('refuses the same writes when the checkout is named through the home directory', () => {
        const home = process.env.HOME;
        process.env.HOME = dirname(GUARD_ROOT);
        try {
            const name = basename(GUARD_ROOT);
            const lines = [`trash ~/${name}`, `cp -r /tmp/x/. ~/${name}/`, `echo x > ~/${name}/plugins/x.ts`, `cd ~/${name} && git checkout -f origin/main`,
                `trash $HOME/${name}`, `cp -r /tmp/x "\${HOME}/${name}/plugins"`, `cp /tmp/x ~${process.env.USER || userInfo().username}/${name}/README.md`];
            expect(lines.map(line => [line, evaluateBashCommand(line, { cwd: tmpdir() }).action])).toEqual(lines.map(line => [line, 'block']));
            expect(checkEditProtection('Write', { file_path: `~/${name}/README.md` })).toBe(`~/${name}/README.md`);
        } finally {
            process.env.HOME = home;
        }
    });

    it('refuses a hard link to a file in it, or a link to its settings named by a glob, then a write through the link', () => {
        for (const line of [`ln ${GUARD_ROOT}/README.md /tmp/h && echo x > /tmp/h`, `ln -sf ${GUARD_ROOT}/send-scope.local.jso[n] /tmp/s && echo x > /tmp/s`]) {
            expect([line, evaluateBashCommand(line, { cwd: tmpdir() }).reason]).toEqual([line, expect.stringContaining('ln links')]);
        }
    });

    it.each([
        ['a glob at the depth of its parent that can\'t match it', 'mv *.csv data/', dirname(GUARD_ROOT), 'allow'],
        ['a dry run of git clean', 'git clean -n', dirname(GUARD_ROOT), 'allow'],
        ['a glob that can match it', 'trash *', dirname(GUARD_ROOT), 'block'],
        ['a value the line does not set, which can be its name', 'cp a.txt "$OUT"', dirname(GUARD_ROOT), 'block'],
        ['a glob two levels above it', 'mv *.csv data/', dirname(dirname(GUARD_ROOT)), 'allow'],
        ['chmod of a glob two levels above it', 'chmod 600 *.pem', dirname(dirname(GUARD_ROOT)), 'allow'],
        ['a value the line does not set, two levels above it', 'cp a.txt "$OUT"', dirname(dirname(GUARD_ROOT)), 'allow'],
    ])('from a directory above it, %s', (_name, command, cwd, action) => {
        expect(evaluateBashCommand(command, { cwd }).action).toBe(action);
    });

    it.each([
        ['a read', `cat ${target}`],
        ['a glob elsewhere', 'rm -rf /tmp/build/*.json'],
        ['a value the line does not set, from elsewhere', 'cp a.txt "$OUT"'],
        ['a copy out of it', `cp ${target} /tmp/a.ts`],
        ['git status in it', `git -C ${GUARD_ROOT} status`],
        ['a redirect elsewhere from inside it', `cd ${GUARD_ROOT} && git log > /tmp/log.txt`],
        ...['pull', 'pull --ff-only', 'merge --ff-only origin/main', 'merge --ff-only @{u}'].map(update => [`git ${update}, which lands the reviewed upstream`, `git -C ${GUARD_ROOT} ${update}`]),
        ['listing a tar into it', `tar -tf /tmp/a.tar -C ${GUARD_ROOT}`],
        ['checking a patch in it', `git -C ${GUARD_ROOT} apply --check /tmp/a.diff`],
        ['a symbolic link to a file in it', `ln -s ${GUARD_ROOT}/README.md /tmp/readme`],
    ])('allows %s', (_name, command) => {
        expect(evaluateBashCommand(command, { cwd: tmpdir() }).action).toBe('allow');
    });
});

describe('editPathsFromToolInput', () => {
    it('reads Claude file_path + edits[]', () => {
        expect(editPathsFromToolInput({ file_path: '.env' })).toEqual(['.env']);
        expect(editPathsFromToolInput({ edits: [{ file_path: 'a.ts' }, { file_path: 'b.ts' }] })).toEqual(['a.ts', 'b.ts']);
    });

    it('reads OpenCode path', () => {
        expect(editPathsFromToolInput({ path: 'src/x.ts' })).toEqual(['src/x.ts']);
    });

    it('reads codex apply_patch envelope', () => {
        const patch = '*** Begin Patch\n*** Update File: .env\n@@\n-FOO\n+BAR\n*** End Patch';
        expect(editPathsFromToolInput({ patch })).toEqual(['.env']);
    });

    it('dedupes', () => {
        expect(editPathsFromToolInput({ file_path: 'a.ts', path: 'a.ts' })).toEqual(['a.ts']);
    });
});

describe('checkEditProtection', () => {
    it('flags a protected path on an edit tool (any runtime name)', () => {
        expect(checkEditProtection('Write', { file_path: '.env' })).toBe('.env');
        expect(checkEditProtection('edit', { path: 'package-lock.json' })).toBe('package-lock.json');
        expect(checkEditProtection('apply_patch', { patch: '*** Update File: terraform/main.tf\n' })).toBe('terraform/main.tf');
    });

    it('allows safe edits', () => {
        expect(checkEditProtection('Write', { file_path: 'src/index.ts' })).toBeNull();
    });

    it.each([
        ['OpenCode apply_patch (patchText)', { patchText: '*** Begin Patch\n*** Update File: .env\n@@\n-A\n+B\n*** End Patch' }, '.env'],
        ['Codex apply_patch hook input (command)', { command: '*** Begin Patch\n*** Delete File: pnpm-lock.yaml\n*** End Patch' }, 'pnpm-lock.yaml'],
        ['a move onto a protected path', { patchText: '*** Begin Patch\n*** Update File: notes.txt\n*** Move to: .env\n@@\n-a\n+b\n*** End Patch' }, '.env'],
        ['CRLF line endings', { patchText: '*** Begin Patch\r\n*** Add File: .env\r\n+X=1\r\n*** End Patch\r\n' }, '.env'],
        ['no space after the header colon', { patchText: '*** Begin Patch\n*** Add File:.env\n+X=1\n*** End Patch' }, '.env'],
        ['one protected file among several', { patchText: '*** Begin Patch\n*** Add File: notes.txt\n+hi\n*** Update File: app/package-lock.json\n@@\n-a\n+b\n*** End Patch' }, 'app/package-lock.json'],
    ])('flags a patch through %s', (_name, input, expected) => {
        expect(checkEditProtection('apply_patch', input)).toBe(expected);
    });

    it.each([
        ['a bare CR inside the path', { patchText: '*** Begin Patch\n*** Add File: scratch\r/../.env\n+X=1\n*** End Patch' }, undefined, 'scratch\r/../.env'],
        ['a relative path inside terraform/', { patchText: '*** Begin Patch\n*** Add File: main.tf\n+x\n*** End Patch' }, '/repo/terraform', 'main.tf'],
        ['an indented header right after Begin Patch', { patchText: '*** Begin Patch\n *** Add File: .env\n+X=1\n*** End Patch' }, undefined, '.env'],
        ['an indented header after an Add hunk', { patchText: '*** Begin Patch\n*** Add File: notes.txt\n+x\n\t*** Delete File: yarn.lock\n*** End Patch' }, undefined, 'yarn.lock'],
        ['deleting a linked worktree\'s .git file', { patchText: '*** Begin Patch\n*** Delete File: .git\n*** End Patch' }, undefined, '.git'],
        ['a template name under .git/', { patchText: '*** Begin Patch\n*** Add File: .git/.env.example\n+x\n*** End Patch' }, undefined, '.git/.env.example'],
    ])('flags a patch through %s', (_name, input, cwd, expected) => {
        expect(checkEditProtection('apply_patch', input, cwd)).toBe(expected);
    });

    it.each([
        ['a context line that reads like a header', '*** Begin Patch\n*** Update File: docs/patch-format.md\n@@\n *** Delete File: .env\n-old\n+new\n*** End Patch'],
        ['a path that leaves terraform/ again', '*** Begin Patch\n*** Add File: terraform/../notes.txt\n+x\n*** End Patch'],
    ])('allows %s', (_name, patchText) => {
        expect(checkEditProtection('apply_patch', { patchText }, '/repo')).toBeNull();
    });

    it('allows a patch that touches only ordinary files', () => {
        expect(checkEditProtection('apply_patch', { patchText: '*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: src/b.ts\n@@\n-a\n+b\n*** End Patch' })).toBeNull();
    });

    it('blocks an edit tool whose input names no target it can read', () => {
        for (const [tool, input] of [
            ['apply_patch', { patchText: 'not a patch' }],
            ['apply_patch', { patch_text: '*** Begin Patch\n*** Add File: .env\n+X\n*** End Patch' }],
            ['write', { content: 'X=1' }],
            ['Edit', {}],
        ] as const) {
            const blocked = checkEditProtection(tool, input as Record<string, unknown>);
            expect(typeof blocked).toBe('string');
            expect(blocked).not.toBe('');
        }
    });

    it('ignores non-edit tools', () => {
        expect(checkEditProtection('Bash', { command: 'rm .env' })).toBeNull();
        expect(checkEditProtection('WebFetch', { url: 'x' })).toBeNull();
    });
});
