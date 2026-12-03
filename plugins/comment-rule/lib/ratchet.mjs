import { lineOf, lineStarts } from './lines.mjs';

const SYNTAX = /^(?:\/\/+|\/\*+!?|\*+(?!\/)|#+|--+|\{#-?|[rRbBuUfF]{0,2}(?:"""|'''))\s*/;

const DIRECTIVE = new RegExp(
  `^(?:${[
    'eslint-(?:disable|enable)(?:-next-line|-line)?(?:\\s|\\*\\/|$)',
    'eslint-env\\s',
    'eslint\\s+[@\\w/-]+\\s*:',
    'tslint:(?:disable|enable)',
    '@ts-(?:expect-error|ignore|nocheck|check)\\b',
    'prettier-ignore\\b',
    'biome-ignore\\b',
    'oxlint-(?:disable|enable)',
    'deno-lint-ignore',
    '(?:istanbul|c8|v8|node:coverage)\\s+(?:ignore|disable|enable)\\b',
    'jscpd:ignore-',
    '@(?:vitest|jest)-environment\\b',
    '@jsx(?:ImportSource|Frag|Runtime)?\\s',
    '[@#]__(?:PURE|NO_SIDE_EFFECTS)__',
    '@vite-ignore\\b',
    'webpack(?:ChunkName|Mode|Prefetch|Preload|Include|Exclude|Exports|Ignore)\\s*:',
    '<(?:reference|amd-module)\\s',
    '[#@]\\s*source(?:Mapping)?URL=',
    '#(?:end)?region\\b',
    '@(?:license|preserve)\\b',
    'SPDX-License-Identifier:',
    '@formatter:(?:off|on)\\b',
    'NOSONAR\\b',
    'cspell:\\s*(?:disable|enable|ignore|words)',
    'type:\\s*ignore\\b',
    'noqa\\b',
    'nosec\\b',
    'pragma:\\s*no\\s*(?:cover|branch)\\b',
    'pylint:\\s*(?:disable|enable|skip-file)',
    'mypy:\\s*(?:ignore-errors|disable-error-code|enable-error-code|strict)',
    'pyright:\\s*(?:ignore|basic|standard|strict|report\\w+)',
    'pyre-(?:ignore|fixme|strict|unsafe)',
    'fmt:\\s*(?:off|on|skip)\\b',
    'isort:\\s*(?:skip|off|on|dont-add-imports?)',
    'ruff:\\s*(?:noqa|isort)',
    '-\\*-.*coding[:=]',
    'coding[:=]\\s*[-\\w.]+\\s*$',
    'doctest:\\s*[+-]',
    'shellcheck\\s+(?:disable|enable|source|shell)=',
    'sqlfluff:\\s*\\w',
  ].join('|')})`,
);
const OPTIMIZER_HINT = /^\/\*\+/;
const JINJA_TAG = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/;
const EXTERNAL = /^external:\s*\S/i;
const LINE_COMMENT = /^(\/\/|#|--)/;

export const commentBody = (text) => text.replace(SYNTAX, '');

// dbt renders Jinja inside SQL comments, so such a comment is code.
function readByTool(raw, language) {
  const rendered = language === 'sql' && !raw.startsWith('{#') && JINJA_TAG.test(raw);
  return DIRECTIVE.test(commentBody(raw)) || OPTIMIZER_HINT.test(raw) || rendered;
}

export function exemptions(text, ranges, language) {
  const starts = lineStarts(text);
  const reasons = new Map();
  const counted = new Set();
  const mark = (first, last, reason) => {
    for (let line = first; line <= last; line++) {
      if (reason) reasons.set(line, reasons.get(line) ?? reason);
      else counted.add(line);
    }
  };
  let chain = null;
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (end <= start) continue;
    const raw = text.slice(start, end);
    const first = lineOf(starts, start);
    const last = lineOf(starts, end - 1);
    const standalone = text.slice(starts[first], start).trim() === '';
    const prefix = first === last && standalone ? raw.match(LINE_COMMENT)?.[1] : undefined;
    const continues = chain !== null && prefix === chain.prefix && first === chain.line + 1;
    if (readByTool(raw, language)) {
      mark(first, last, 'directive');
      chain = null;
    } else if (EXTERNAL.test(commentBody(raw))) {
      mark(first, last, 'external');
      chain = prefix ? { prefix, line: first } : null;
    } else if (continues) {
      mark(first, last, 'external');
      chain.line = first;
    } else {
      mark(first, last, null);
      chain = null;
    }
  }
  for (const line of counted) reasons.delete(line);
  return reasons;
}
