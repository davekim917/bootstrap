const SYNTAX = /^(?:\/\/+|\/\*+!?|\*+(?!\/)|#+|--+|\{#-?|[rRbBuUfF]{0,2}(?:"""|'''))\s*/;

const DIRECTIVE = new RegExp(
  `^(?:${[
    'eslint(?:-disable|-enable|-env)?\\b',
    'tslint:',
    'jshint\\b',
    '@ts-(?:expect-error|ignore|nocheck|check)\\b',
    'prettier-ignore\\b',
    'biome-ignore\\b',
    'oxlint-(?:disable|enable)',
    'deno-lint-ignore',
    '(?:istanbul|c8|v8|node:coverage)\\s+(?:ignore|disable|enable)\\b',
    'jscpd:ignore-',
    '@(?:vitest|jest)-environment\\b',
    '@jsx(?:ImportSource|Frag|Runtime)?\\b',
    '[@#]__(?:PURE|NO_SIDE_EFFECTS)__',
    '@vite-ignore\\b',
    'webpack[A-Z]\\w*\\s*:',
    '<(?:reference|amd-module)\\s',
    '[#@]\\s*source(?:Mapping)?URL=',
    '#(?:end)?region\\b',
    '@(?:license|preserve)\\b',
    'SPDX-License-Identifier:',
    '@formatter:(?:off|on)\\b',
    'NOSONAR\\b',
    'cspell:',
    'type:\\s*ignore\\b',
    'noqa\\b',
    'nosec\\b',
    'pragma:',
    'pylint:\\s*(?:disable|enable|skip)',
    'mypy:',
    'pyright:',
    'pyre-(?:ignore|fixme|strict|unsafe)',
    'fmt:\\s*(?:off|on|skip)\\b',
    'isort:\\s*(?:skip|off|on|dont-add-imports?)',
    'ruff:\\s*(?:noqa|isort)',
    '-\\*-.*coding[:=]',
    'coding[:=]',
    'doctest:\\s*[+-]',
    'shellcheck\\s+(?:disable|enable|source|shell)=',
    'sqlfluff:',
    'depends_on:',
  ].join('|')})`,
);
const OPTIMIZER_HINT = /^\/\*\+/;

const EXTERNAL = /^external:\s*\S/i;

export const commentBody = (text) => text.replace(SYNTAX, '');

export function exemptions(lines) {
  const reasons = new Map();
  let previous = null;
  let inExternal = false;
  for (const line of [...lines.keys()].sort((a, b) => a - b)) {
    const body = commentBody(lines.get(line));
    if (previous === null || line !== previous + 1) inExternal = false;
    if (EXTERNAL.test(body)) inExternal = true;
    if (DIRECTIVE.test(body) || OPTIMIZER_HINT.test(lines.get(line))) reasons.set(line, 'directive');
    else if (inExternal) reasons.set(line, 'external');
    previous = line;
  }
  return reasons;
}
