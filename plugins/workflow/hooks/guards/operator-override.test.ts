import { describe, test, expect } from 'bun:test';
import { evaluateBashCommand } from './block-destructive-core';

const ALLOWED = [
  'python load_records.py run-42',
  './sync.sh',
  'node migrate.js',
  'npm run deploy',
  './publish.sh',
  'git commit -m "mention --accept-drop"',
  'git commit -m --accept-drop',
  'git commit --message=--skip-guard',
  'echo "rerun with --accept-drop once reviewed"',
  'python load_records.py --accept-dropped-rows run-42',
  'grep -rn -e --accept-drop scripts/',
  'rg -- --skip-guard src/',
  'FLAG=--verbose; python load_records.py $FLAG run-42',
  'FLAG=--accept-drop; echo "mention $FLAG in docs"',
];

describe('a line with more expansions than the guard traces', () => {
  const many = Array.from({ length: 300 }, () => '$X').join(' ');

  test('runs', () => {
    expect(evaluateBashCommand(`X=ok; python load_records.py ${many}`, { cwd: '/tmp' }).action).toBe('allow');
  });
});

describe('a command that names no override flag, or only mentions one, runs', () => {
  for (const command of ALLOWED) {
    test(`allows: ${command}`, () => {
      expect(evaluateBashCommand(command, { cwd: '/tmp' }).action).toBe('allow');
    });
  }
});

describe('an override flag beside a destructive step', () => {
  test('leaves the step held by its own rule', () => {
    const verdict = evaluateBashCommand('terraform destroy --skip-guard', { cwd: '/tmp' });
    expect(verdict.action).toBe('gate');
    expect(verdict.reason).toBe('Destructive Terraform command (destroy).');
  });
});
