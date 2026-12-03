import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { CONFIG_FILE, parseConfig } from './config.mjs';
import { prohibitedForms } from './forms.mjs';
import { jinjaMasksSql } from './lang/sql.mjs';
import { exemptions } from './ratchet.mjs';
import { languageOf, needsContentForLanguage, scanMany } from './scan.mjs';

const MAX_LISTED_LINES = 50;

const DETAIL = new WeakMap();

const mayHaveLanguage = (file) => languageOf(file) !== null || needsContentForLanguage(file);

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function tryGit(repo, args) {
  try {
    return git(repo, args);
  } catch {
    return null;
  }
}

function show(repo, ref, file) {
  return tryGit(repo, ['show', `${ref}:${file}`]);
}

// A side the diff says exists must be read or the run fails: a null would count as deleted comments.
function showRequired(repo, ref, file) {
  return git(repo, ['show', `${ref}:${file}`]);
}

function readWorkingFile(repo, file) {
  const absolute = path.join(repo, file);
  try {
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink() || stat.isDirectory()) return null;
    return fs.readFileSync(absolute, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

export function defaultBaseRef(repo) {
  const originHead = tryGit(repo, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])?.trim();
  if (originHead) return originHead.replace(/^refs\/remotes\//, '');
  for (const candidate of ['origin/main', 'origin/master', 'origin/develop']) {
    if (tryGit(repo, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`])) return candidate;
  }
  throw new Error('no base given and origin has no HEAD, main, master or develop branch; pass --base <ref>');
}

function ownOwner(repo) {
  const url = tryGit(repo, ['remote', 'get-url', 'origin'])?.trim() ?? '';
  return url.match(/github\.com[:/]([^/\s]+)\//i)?.[1] ?? null;
}

function newCommentLines(baseLines, headLines) {
  const remaining = new Map();
  for (const text of baseLines.values()) remaining.set(text, (remaining.get(text) ?? 0) + 1);
  const added = [];
  for (const [line, text] of [...headLines.entries()].sort((a, b) => a[0] - b[0])) {
    const left = remaining.get(text) ?? 0;
    if (left > 0) remaining.set(text, left - 1);
    else added.push({ line: line + 1, text });
  }
  return added;
}

function compareFile(entry, baseScan, headScan, context) {
  const baseLines = baseScan?.lines ?? new Map();
  const headLines = headScan?.lines ?? new Map();
  const added = newCommentLines(baseLines, headLines);
  const findings = [];
  for (const { line, text } of added) {
    for (const rule of prohibitedForms(text, context)) findings.push({ line, rule, text: text.slice(0, 200) });
  }
  const record = {
    path: entry.newPath ?? entry.oldPath,
    ...(entry.oldPath && entry.newPath && entry.oldPath !== entry.newPath ? { old_path: entry.oldPath } : {}),
    language: entry.headLanguage ?? entry.baseLanguage,
    base: baseLines.size,
    head: headLines.size,
    net: headLines.size - baseLines.size,
    new_comment_lines: added.slice(0, MAX_LISTED_LINES).map(({ line, text }) => ({ line, text: text.slice(0, 200) })),
    ...(added.length > MAX_LISTED_LINES ? { new_comment_lines_total: added.length } : {}),
    findings,
  };
  const side = (scan, text, language) => (scan ? { text, ranges: scan.ranges, lines: scan.lines, language } : null);
  DETAIL.set(record, {
    base: side(baseScan, entry.baseText, entry.baseLanguage),
    head: side(headScan, entry.headText, entry.headLanguage),
    unratchetable:
      Boolean(context.isRatcheted?.(record.path)) && entry.headLanguage === 'sql' && jinjaMasksSql(entry.headText, context.sqlDialect),
  });
  return record;
}

function ratchetSide(side) {
  const counted = new Map();
  const exempt = new Map();
  const reasons = new Map();
  if (!side) return { counted, exempt, reasons };
  const found = exemptions(side.text, side.ranges, side.language);
  for (const [line, text] of side.lines) {
    const reason = found.get(line);
    if (reason) {
      exempt.set(line, text);
      reasons.set(line, reason);
    } else counted.set(line, text);
  }
  return { counted, exempt, reasons };
}

function applyRatchet(files, context) {
  const grew = [];
  const unratchetable = [];
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    if (!context.isRatcheted(file.path)) continue;
    const detail = DETAIL.get(file);
    const base = ratchetSide(detail.base);
    const head = ratchetSide(detail.head);
    const exemptNew = newCommentLines(base.exempt, head.exempt).map(({ line, text }) => ({
      line,
      reason: head.reasons.get(line - 1),
      text: text.slice(0, 200),
    }));
    const growth = head.counted.size - base.counted.size;
    const allowed = context.allow.has(file.path);
    file.ratchet = { base: base.counted.size, head: head.counted.size, growth, ...(allowed ? { allowed } : {}), exempt_new: exemptNew };
    if (growth > 0) grew.push({ path: file.path, growth, ...(allowed ? { allowed } : {}) });
    if (detail.unratchetable) {
      file.ratchet.unratchetable = true;
      unratchetable.push({ path: file.path, ...(allowed ? { allowed } : {}) });
    }
  }
  return { grew, unratchetable };
}

function evaluate(repo, entries, context) {
  const items = [];
  for (const entry of entries) {
    for (const side of ['base', 'head']) {
      const text = entry[`${side}Text`];
      if (text === null) continue;
      const file = side === 'base' ? entry.oldPath : entry.newPath;
      entry[`${side}Index`] = items.length;
      items.push({
        file,
        text,
        language: entry[`${side}Language`],
        resolveFrom: context.ownTypeScript ? null : [path.dirname(path.join(repo, file)), repo],
        sqlDialect: context.sqlDialect ?? 'ansi',
      });
    }
  }
  const scans = scanMany(items);
  const files = [];
  const errors = [];
  for (const entry of entries) {
    const baseScan = entry.baseIndex === undefined ? null : scans[entry.baseIndex];
    const headScan = entry.headIndex === undefined ? null : scans[entry.headIndex];
    const failed = [baseScan, headScan].find((scan) => scan?.error);
    if (failed) {
      errors.push({ path: entry.newPath ?? entry.oldPath, error: failed.error });
      continue;
    }
    const record = compareFile(entry, baseScan, headScan, context);
    if (record.base || record.head || DETAIL.get(record).unratchetable) files.push(record);
  }
  return { files, errors };
}

function summarise(files, errors, extra) {
  const before = files.reduce((sum, file) => sum + file.base, 0);
  const after = files.reduce((sum, file) => sum + file.head, 0);
  const findings = files.reduce((sum, file) => sum + file.findings.length, 0);
  const net = after - before;
  const status = errors.length ? 'error' : findings > 0 || [...(extra.ratchet?.grew ?? []), ...(extra.ratchet?.unratchetable ?? [])].some((file) => !file.allowed) ? 'fail' : 'pass';
  return { status, ...extra, before, after, net, findings, files, errors };
}

const REGULAR_FILE = /^100[0-7]{3}$/;

function parseRawDiff(output) {
  const fields = output.split('\0');
  const entries = [];
  for (let i = 0; i < fields.length - 1; ) {
    const [oldMode, newMode, , , status] = fields[i++].slice(1).split(' ');
    const oldPath = fields[i++];
    const newPath = /^[RC]/.test(status) ? fields[i++] : oldPath;
    entries.push({ status: status[0], oldPath, newPath, oldFile: REGULAR_FILE.test(oldMode), newFile: REGULAR_FILE.test(newMode) });
  }
  return entries;
}

export function checkChange({ repo, base, head, ownTypeScript = false, allow = [] }) {
  const baseRef = base ?? defaultBaseRef(repo);
  const baseTip = git(repo, ['rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`]).trim();
  const mergeBase = git(repo, ['merge-base', baseTip, head ?? 'HEAD']).trim();
  const config = parseConfig(show(repo, baseTip, CONFIG_FILE));
  const context = {
    ownOwner: ownOwner(repo),
    ticketPrefixes: config.ticketPrefixes,
    sqlDialect: config.sqlDialect,
    ownTypeScript,
    isRatcheted: config.isRatcheted,
    allow: new Set(allow),
  };
  const diff = git(repo, ['diff', '--raw', '-z', '-M', '--abbrev=40', '--no-color', '--no-ext-diff', mergeBase, ...(head ? [head] : []), '--']);
  const entries = [];
  for (const { status, oldPath, newPath, oldFile, newFile } of parseRawDiff(diff)) {
    const frozenAtBase = (file) => config.isFrozen(file) && show(repo, mergeBase, file) !== null;
    const counted = (file) => mayHaveLanguage(file) && !config.isExcluded(file) && !frozenAtBase(file);
    const renamedFrozen = status === 'R' && config.isFrozen(newPath) && frozenAtBase(oldPath);
    let baseText =
      status === 'A' || status === 'C' || !oldFile || !counted(oldPath) ? null : showRequired(repo, mergeBase, oldPath);
    let headText =
      status === 'D' || !newFile || !counted(newPath) || renamedFrozen
        ? null
        : head
          ? showRequired(repo, head, newPath)
          : readWorkingFile(repo, newPath);
    const baseLanguage = baseText === null ? null : languageOf(oldPath, baseText);
    const headLanguage = headText === null ? null : languageOf(newPath, headText);
    if (!baseLanguage) baseText = null;
    if (!headLanguage) headText = null;
    if (baseText === null && headText === null) continue;
    entries.push({
      oldPath: status === 'A' ? null : oldPath,
      newPath: status === 'D' ? null : newPath,
      baseLanguage,
      headLanguage,
      baseText,
      headText,
    });
  }
  const { files, errors } = evaluate(repo, entries, context);
  files.sort((a, b) => b.net - a.net || a.path.localeCompare(b.path));
  const ratchet = config.ratchets ? applyRatchet(files, context) : null;
  return summarise(files, errors, { base: baseRef, merge_base: mergeBase, head: head ?? 'WORKTREE', ...(ratchet ? { ratchet } : {}) });
}

export function checkFileAgainstHead(absoluteFile) {
  const dir = path.dirname(absoluteFile);
  const prefix = tryGit(dir, ['rev-parse', '--show-prefix']);
  const repo = tryGit(dir, ['rev-parse', '--show-toplevel'])?.trim();
  if (prefix === null || !repo) return null;
  const file = `${prefix.trim()}${path.basename(absoluteFile)}`;
  let config;
  try {
    config = parseConfig(readWorkingFile(repo, CONFIG_FILE));
  } catch {
    config = parseConfig(null);
  }
  if (config.isExcluded(file)) return null;
  const headText = readWorkingFile(dir, path.basename(absoluteFile));
  if (headText === null) return null;
  const language = languageOf(file, headText);
  if (!language) return null;
  let baseText = tryGit(dir, ['show', `HEAD:./${path.basename(absoluteFile)}`]);
  if (baseText !== null && config.isFrozen(file)) return null;
  const baseLanguage = baseText === null ? null : languageOf(file, baseText);
  if (!baseLanguage) baseText = null;
  const context = { ownOwner: ownOwner(repo), ticketPrefixes: config.ticketPrefixes, sqlDialect: config.sqlDialect };
  const entry = { oldPath: baseText === null ? null : file, newPath: file, baseLanguage, headLanguage: language, baseText, headText };
  const { files, errors } = evaluate(repo, [entry], context);
  if (errors.length) return { error: errors[0].error, path: file, key: absoluteFile };
  return { ...(files[0] ?? { path: file, language, base: 0, head: 0, net: 0, new_comment_lines: [], findings: [] }), key: absoluteFile };
}

export function countTree(repo, { paths = [], byFile = false } = {}) {
  const config = parseConfig(readWorkingFile(repo, CONFIG_FILE));
  const listed = git(repo, ['ls-files', '-z', '--', ...paths]).split('\0').filter(Boolean);
  const entries = [];
  for (const file of listed) {
    if (config.isExcluded(file) || !mayHaveLanguage(file)) continue;
    const text = readWorkingFile(repo, file);
    const language = text === null ? null : languageOf(file, text);
    if (language) entries.push({ oldPath: null, newPath: file, headLanguage: language, baseText: null, headText: text });
  }
  const { files, errors } = evaluate(repo, entries, { ownOwner: null, ticketPrefixes: [], sqlDialect: config.sqlDialect });
  const totals = {};
  for (const file of files) {
    for (const key of [file.language, 'total']) {
      totals[key] ??= { files_with_comments: 0, comment_lines: 0 };
      totals[key].files_with_comments++;
      totals[key].comment_lines += file.head;
    }
  }
  if (!byFile) return { totals, errors };
  const perFile = files.map((file) => ({ path: file.path, language: file.language, comment_lines: file.head }));
  perFile.sort((a, b) => b.comment_lines - a.comment_lines || a.path.localeCompare(b.path));
  return { totals, files: perFile, errors };
}
