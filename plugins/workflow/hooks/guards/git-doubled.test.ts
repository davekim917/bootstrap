import { expect, test } from 'bun:test';

import { evaluateBashCommand } from './block-destructive-core';

// `git git` is a typo: git runs an alias or git-git program by that name, so it is refused with the fix rather than
// sent to a person, while any other command git doesn't know keeps its card.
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

test.each(['git -c alias.rg=push rg', 'git config alias.rg "push --force" && git status', 'git rgx'])('an alias being set, or a word like it, still goes to a person: %s', (command) => {
    expect(evaluateBashCommand(command, { cwd: '/tmp' }).action).toBe('gate');
});

test('another word git does not know still goes to a person', () => {
    expect(evaluateBashCommand('git -C /tmp/repo shipit', { cwd: '/tmp' }).action).toBe('gate');
});
