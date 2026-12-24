import { describe, expect, it } from 'bun:test';
import { tmpdir } from 'os';
import { PLATFORM_DESTRUCTIVE, evaluateBashCommand as evaluateBash } from './block-destructive-core';

// Away from the guard's own checkout, where every write is refused.
const evaluateBashCommand = (command: string) => evaluateBash(command, { cwd: tmpdir() });

// The last word of each is the target; the words before it write the operation out.
const HELD: string[][] = [
    ['psql', '-c', 'DROP TABLE users', '-h', 'db.example'],
    ['snow', 'sql', '-q', 'DROP TABLE prod.orders', '-c', 'prod'],
    ['mongosh', '--eval', 'db.users.drop()', 'mongodb://db.example/app'],
    ['redis-cli', 'FLUSHALL', 'SYNC'],
    ['aws', 's3', 'rm', 's3://prod/x'],
    ['aws', 'ec2', 'terminate-instances', '--instance-ids', 'i-1'],
    ['gcloud', 'compute', 'instances', 'delete', 'vm-1'],
    ['gsutil', 'rm', 'gs://prod/x'],
    ['az', 'group', 'delete', '--name', 'rg'],
    ['doctl', 'compute', 'droplet', 'delete', 'web'],
    ['terraform', 'destroy', '-target=aws_s3_bucket.logs'],
    ['pulumi', 'destroy', '--stack', 'prod'],
    ['cdk', 'destroy', 'app'],
    // `render delete x` and the like are not Render CLI commands, so the guard refuses them outright; render's rule is
    // exercised with a command the CLI has.
    ...Object.entries(PLATFORM_DESTRUCTIVE).filter(([cli]) => cli !== 'render').flatMap(([cli, verbs]) => [...verbs].map(verb => [cli, verb, 'x'])),
    ['render', 'services', 'delete', 'x'],
    ['heroku', 'pg:reset', 'DATABASE_URL'],
    ['vercel', 'remove', 'app'],
    ['netlify', 'sites:delete', 'site-1'],
    ['supabase', 'projects', 'delete', 'my-proj'],
    ['gh', 'repo', 'delete', 'org/app'],
    ['wrangler', 'delete', 'worker'],
    ['cf', 'r2', 'bucket', 'delete', 'logs'],
    ['firebase', 'firestore:delete', '/users'],
    ['dbt', 'run', '--target', 'prod', '--full-refresh', '--select', 'orders'],
];
const REFUSED: string[][] = [
    ['git', 'push', '--force', 'origin', 'main'],
    ['git', 'push', '--mirror', 'origin'],
];

const quote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;
const line = (words: string[]) => words.map(quote).join(' ');

describe('a loss written out is held or refused when xargs supplies only its target', () => {
    for (const [action, rows] of [['gate', HELD], ['block', REFUSED]] as const) {
        for (const words of rows) {
            it(words.join(' '), () => {
                expect(evaluateBashCommand(line(words)).action).toBe(action);
                const operation = words.slice(0, -1);
                const target = words[words.length - 1];
                const half = Math.ceil(target.length / 2);
                const commands = [
                    `xargs ${line(operation)} < list`,
                    // In place of the target, or of part of it, either side of the written text.
                    ...['{}', `${target.slice(0, half)}{}`, `{}${target.slice(half)}`].map(word => `xargs -I{} ${line([...operation, word])} < list`),
                ];
                for (const command of commands) expect([command, evaluateBashCommand(command).action]).toEqual([command, action]);
            });
        }
    }
});
