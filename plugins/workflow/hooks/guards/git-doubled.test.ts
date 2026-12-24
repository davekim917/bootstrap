import { expect, test } from 'bun:test';

import { evaluateBashCommand } from './block-destructive-core';

// A word git doesn't know is an alias, a git-<name> program or a typo. It is refused rather than sent to a person, since a
// refusal runs nothing; only programs known by name, a word read when the line runs, and setting an alias keep their card.
test('a doubled git is refused with the fix, not sent for approval', () => {
    const result = evaluateBashCommand('git -C /tmp/repo show HEAD:README.md | head -3; git -C /tmp/repo git', { cwd: '/tmp' });
    expect(result.action).toBe('block');
    expect(result.reason).toContain('Drop the extra');
});

test.each(['git rg -n TODO src', 'cd /tmp/repo && git -C . --no-pager rg "a b" | head -3'])('a search with a program that is not git is refused with the one to use: %s', (command) => {
    const result = evaluateBashCommand(command, { cwd: '/tmp' });
    expect(result.action).toBe('block');
    expect(result.reason).toContain('git grep');
});

test.each(['git -c alias.rg=push rg', 'git config alias.rg "push --force" && git status', 'git lfs prune', 'xargs git < words'])('an alias being set, a known program, or a word read when the line runs still goes to a person: %s', (command) => {
    expect(evaluateBashCommand(command, { cwd: '/tmp' }).action).toBe('gate');
});

test.each(['git -C /tmp/repo shipit', 'git -C /tmp/repo git-dir', 'git sync.dev', 'git log -1; git ls src | head -3'])('another word git does not know is refused with what to write: %s', (command) => {
    const result = evaluateBashCommand(command, { cwd: '/tmp' });
    expect(result.action).toBe('block');
    expect(result.reason).toContain('write out the command it stands for');
});
