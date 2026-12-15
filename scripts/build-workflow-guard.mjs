import { readFileSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join } from 'node:path';

const hooks = join(import.meta.dir, '../plugins/workflow-agents/hooks');
const bundles = ['workflow-guard', 'guard-core'];
const read = file => readFileSync(join(hooks, file), 'utf8');
const pkg = JSON.parse(read('node_modules/unbash/package.json'));
if (Bun.version !== '1.4.2' || pkg.version !== '2.2.0') throw new Error('Build with Bun 1.4.2 and unbash 2.2.0');

// The parser patch needs the very same Lexer class as parse(). Its dynamic URL lookup would
// otherwise resolve a package on the runtime machine, outside the bundle.
const loader = `    let lexer: any;
    try {
        const entry = import.meta.resolve('unbash');
        const pkg = await import(new URL('../package.json', entry).href, { with: { type: 'json' } });
        if ((pkg.default ?? pkg).version !== UNBASH_BODY_BLIND_VERSION) return;
        lexer = (await import(new URL('./lexer.js', entry).href)).Lexer;
    } catch {
        return;
    }`;
// One build per entry: building both together changes what each bundle keeps.
const build = name => Bun.build({
  root: hooks,
  entrypoints: [join(hooks, `${name}.ts`)],
  target: 'bun',
  define: { 'import.meta.main': 'false' },
  plugins: [{
    name: 'bundle-unbash-lexer',
    setup(build) {
      build.onLoad({ filter: /\/guards\/gate-card-core\.ts$/ }, ({ path }) => {
        const source = readFileSync(path, 'utf8');
        if (!source.includes(loader) || !source.includes(`const UNBASH_BODY_BLIND_VERSION = '${pkg.version}'`))
          throw new Error('Review the parser patch before bundling this lexer');
        return { loader: 'ts', contents: "import { Lexer as lexer } from '../node_modules/unbash/dist/lexer.js';\n" + source.replace(loader, '') };
      });
    },
  }],
});
const license = read('node_modules/unbash/LICENSE');
for (const name of bundles) {
  const { outputs } = await build(name);
  if (outputs.length !== 1) throw new Error(`Expected a single bundle for ${name}.ts`);
  const output = outputs[0];
  const bundle = `/* Generated with bun scripts/build-workflow-guard.mjs. Includes unbash ${pkg.version}.\n${license}*/\n` +
    (await output.text()).replaceAll('` \t\n', '` \\t\n');
  if (bundle.includes('import.meta.resolve') || bundle.includes('import.meta.main')) throw new Error('Unresolved hook entry point or dependency');
  const imports = [...bundle.matchAll(/^import\b[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1]).filter(s => !isBuiltin(s) && s !== 'bun');
  if (imports.length) throw new Error(`${name} bundle imports packages: ${imports.join(', ')}`);
  const target = join(hooks, `guards/${name}.mjs`);
  if (process.argv.includes('--check')) {
    if (readFileSync(target, 'utf8') !== bundle) throw new Error('Rebuild with bun scripts/build-workflow-guard.mjs');
  } else writeFileSync(target, bundle);
}
