import { sqlCommentMarkers } from './lang/sql.mjs';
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
const EXTERNAL = /^external:\s*\S/i;
const LINE_COMMENT = /^(\/\/|#|--)/;
const REF_ARG = String.raw`(?:'[\w.-]+'|"[\w.-]+"|\w+\s*=\s*(?:\d+|'[\w.-]+'|"[\w.-]+"))`;
const DBT_DEPENDS_ON = new RegExp(
  String.raw`^--\s*depends_on:(?:\s*\{\{-?\s*ref\(\s*${REF_ARG}(?:\s*,\s*${REF_ARG})*\s*\)\s*-?\}\})+\s*$`,
);

export const commentBody = (text) => text.replace(SYNTAX, '');

function readByTool(raw, standalone) {
  return DIRECTIVE.test(commentBody(raw)) || OPTIMIZER_HINT.test(raw) || (standalone && DBT_DEPENDS_ON.test(raw));
}

function exemptionsOf(comments) {
  const reasons = new Map();
  const counted = new Set();
  const mark = (first, last, reason) => {
    for (let line = first; line <= last; line++) {
      if (reason) reasons.set(line, reasons.get(line) ?? reason);
      else counted.add(line);
    }
  };
  let chain = null;
  for (const { first, last, raw, standalone, exemptable = true } of comments) {
    const prefix = first === last && standalone ? raw.match(LINE_COMMENT)?.[1] : undefined;
    const continues = chain !== null && prefix === chain.prefix && first === chain.line + 1;
    if (!exemptable) {
      mark(first, last, null);
      chain = null;
    } else if (readByTool(raw, standalone)) {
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

export function exemptions(text, ranges) {
  const starts = lineStarts(text);
  const comments = [...ranges]
    .sort((a, b) => a[0] - b[0])
    .filter(([start, end]) => end > start)
    .map(([start, end]) => {
      const first = lineOf(starts, start);
      return { first, last: lineOf(starts, end - 1), raw: text.slice(start, end), standalone: text.slice(starts[first], start).trim() === '' };
    });
  return exemptionsOf(comments);
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

// Lexing SQL with Jinja in it can be fooled into hiding lines, so the ratchet reads SQL line by line.
export function sqlRatchetLines(text, dialect = 'ansi') {
  const marker = new RegExp(sqlCommentMarkers(dialect).map(escapeRegExp).join('|'));
  const starts = lineStarts(text);
  const lines = new Map();
  const comments = [];
  starts.forEach((start, line) => {
    const content = text.slice(start, line + 1 < starts.length ? starts[line + 1] : text.length);
    const at = content.search(marker);
    if (at < 0) return;
    const raw = content.slice(at).trim();
    lines.set(line, raw);
    const before = content.slice(0, at);
    comments.push({ first: line, last: line, raw, standalone: before.trim() === '', exemptable: !/['"`]/.test(before) });
  });
  return { lines, reasons: exemptionsOf(comments) };
}
