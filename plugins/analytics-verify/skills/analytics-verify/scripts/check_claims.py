#!/usr/bin/env python3
"""Mechanical claim checks for analytics deliverables. Python 3.8+, standard library only.

A PASS means every number in the deliverable is accounted for by a claim in the ledger
and every claim is bound to its source. It is not an independent verification: a wrong
source, a misread menu, or a false sentence built from correct numbers all pass.

  check     LEDGER DELIVERABLE...   account for every number; bind claims to sources
  scaffold  RESULT.csv --source ID --key COL[,COL] [--columns A,B] [--prefix P]
  reproduce DELIVERED.csv RERUN.csv --key COL[,COL] [--rel-tol X] [--abs-tol Y]
  changed   OLD NEW [--old-ledger A --new-ledger B [--old-report R]]
  hash      FILE...
  labels    LEDGER DELIVERABLE...   each shown number beside what its source calls it
  receipt   REPORT LEDGER DELIVERABLE...
  round     LEDGER                  start the next of ten verifier rounds; the tenth checks a cut
  verify    LEDGER DELIVERABLE... --notes FILE [--cut] [--fresh]
                                    round, then run the verifier to its report and print the receipt

Exit status: 0 pass, 1 findings, 2 unusable input; verify adds 3 no report, 4 timeout. Ledger format: ../references/ledger.md
"""
from __future__ import annotations

import argparse
import ast
import bisect
import contextlib
import csv
import datetime as dt
import difflib
import hashlib
import html.parser
import json
import os
import re
import shutil
import subprocess
import sys
import unicodedata
from decimal import Decimal, InvalidOperation, localcontext

MECHANICAL_ONLY = (
    'Mechanical check only: it shows the numbers match the ledger and the ledger matches '
    'its files. It does not show the sources or the sentences are right.'
)


class InputError(Exception):
    """The input cannot be checked at all (exit 2), as opposed to a finding (exit 1)."""


def dec(value) -> Decimal | None:
    """Exact decimal of a JSON number or numeric string; None for anything else,
    including booleans, NaN and infinities."""
    if isinstance(value, bool) or value is None:
        return None
    try:
        d = Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        return None
    return d if d.is_finite() else None


# ---------------------------------------------------------------- text extraction

class _HTMLText(html.parser.HTMLParser):
    SKIP = {'script', 'style', 'noscript', 'template', 'head', 'title'}
    BLOCK = {
        'p', 'div', 'br', 'li', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section',
        'article', 'header', 'footer', 'ul', 'ol', 'table', 'blockquote', 'pre', 'hr', 'dt', 'dd',
        'figcaption', 'caption', 'aside', 'main', 'nav', 'figure',
    }

    def __init__(self, links=False):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.skip = 0
        self.links = links

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip += 1
        elif tag in self.BLOCK:
            self.parts.append('\n')
        elif tag == 'a' and self.links and not self.skip and dict(attrs).get('href'):
            self.parts.append(f' [link]({dict(attrs)["href"]}) ')

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self.skip = max(0, self.skip - 1)
        elif tag in self.BLOCK:
            self.parts.append('\n')

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def read_text(path: str, links=False) -> str:
    ext = os.path.splitext(path)[1].lower()
    if ext in ('.csv', '.tsv', '.xlsx', '.xls', '.json', '.parquet'):
        raise InputError(f'{path}: a table is checked with `reproduce`; run `check` on the prose that presents it')
    if not os.path.isfile(path):
        raise InputError(f'{path}: not found')
    if ext == '.pdf':
        exe = shutil.which('pdftotext')
        if not exe:
            raise InputError(
                f'{path}: pdftotext is not installed. Check the HTML or Markdown the PDF is rendered from, '
                'or install poppler-utils'
            )
        out = subprocess.run([exe, '-enc', 'UTF-8', path, '-'], capture_output=True, text=True)
        if out.returncode != 0:
            raise InputError(f'{path}: pdftotext failed: {out.stderr.strip()}')
        return out.stdout
    with open(path, encoding='utf-8') as f:
        raw = f.read()
    if ext in ('.html', '.htm'):
        parser = _HTMLText(links)
        parser.feed(raw)
        parser.close()
        return ''.join(parser.parts)
    return raw


_TRANSLATE = str.maketrans({
    '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"', '\u2212': '-', '\u00a0': ' ',
    '\u2010': '-', '\u2011': '-',  # typographic hyphens: "plus\u2011sized" is one word
})
_MD_LINK = re.compile(r'\[([^\]]*)\]\([^)]*\)')
_URL = re.compile(r'(?:https?://|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/\S*', re.I)
_CHAT_TOKEN = re.compile(r'<(?:[@#!][^>]*|t:\d+(?::[A-Za-z])?)>')
_LIST_MARKER = re.compile(r'^[ \t]*(?:\d{1,3}[.)]|[-*\u2022+])[ \t]+', re.M)
BOUNDARY = '\u2016'  # marks a bullet or paragraph start in normalized text; ends a sentence
_FOOTNOTE = re.compile(r'\[\d{1,3}\]')


def normalize(text: str) -> str:
    """One normal form for deliverables and anchors alike, so an anchor copied from
    either the source or the rendered text still matches."""
    t = unicodedata.normalize('NFKC', text).translate(_TRANSLATE)
    t = _CHAT_TOKEN.sub(' ', t)
    t = _MD_LINK.sub(r'\1', t)
    t = _URL.sub(' ', t)
    t = _LIST_MARKER.sub(f'{BOUNDARY} ', t)
    t = re.sub(r'\n[ \t]*\n', f'\n{BOUNDARY} ', t)
    t = _FOOTNOTE.sub(' ', t)
    for mark in ('**', '__', '`', '*'):
        t = t.replace(mark, '')
    t = re.sub(r'\s+', ' ', t)
    t = re.sub(f'({BOUNDARY} ?)+', f'{BOUNDARY} ', t)
    return t.strip(f' {BOUNDARY}')


# ---------------------------------------------------------------- number tokens

_NUM = re.compile(r'(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?')
_SCALE = re.compile(r'\s?(thousand|million|billion|trillion)\b|(bn|mm|[kKmMbB])(?![A-Za-z])')
_SCALE_MULT = {'thousand': Decimal(10) ** 3, 'million': Decimal(10) ** 6, 'billion': Decimal(10) ** 9,
               'trillion': Decimal(10) ** 12, 'k': Decimal(10) ** 3, 'm': Decimal(10) ** 6,
               'mm': Decimal(10) ** 6, 'b': Decimal(10) ** 9, 'bn': Decimal(10) ** 9}
_PCT = re.compile(r'\s?(%|percent\b|per cent\b|pct\b|pp\b|percentage points?\b)', re.I)
# The only qualifiers read. Anything else next to a number that looks like one is refused,
# not guessed at: a false "exact" is the failure this script exists to prevent.
_PREFIX = re.compile(
    r'(?<![A-Za-z])(no more than|not more than|no less than|not less than|no fewer than|not fewer than|more than|'
    r'greater than|over|above|exceeding|at least|a minimum of|minimum of|min\.|less than|fewer than|'
    r'under|below|at most|up to|a maximum of|maximum of|max\.|about|around|approximately|approx\.?|'
    r'roughly|nearly|almost|~|≈|<=|>=|≤|≥|<|>)\s*$',
    re.I,
)
_PREFIX_OP = {
    'more than': 'gt', 'greater than': 'gt', 'over': 'gt', 'above': 'gt', 'exceeding': 'gt', '>': 'gt',
    'at least': 'gte', 'no less than': 'gte', 'not less than': 'gte', 'no fewer than': 'gte',
    'not fewer than': 'gte', 'a minimum of': 'gte', 'minimum of': 'gte', 'min': 'gte', '>=': 'gte', '≥': 'gte',
    'less than': 'lt', 'fewer than': 'lt', 'under': 'lt', 'below': 'lt', '<': 'lt',
    'at most': 'lte', 'up to': 'lte', 'no more than': 'lte', 'not more than': 'lte', 'a maximum of': 'lte',
    'maximum of': 'lte', 'max': 'lte', '<=': 'lte', '≤': 'lte',
    'nearly': 'near', 'almost': 'near',
}
# A word suffix must end the word: "plus-sized" is not "plus".
_SUFFIX = re.compile(
    r'\s*(\+|(?:or more|or greater|or higher|or above|or over|and up|and above|and over|plus|'
    r'or less|or fewer|or lower|or below|or under)(?![\w-]))', re.I)
# Bound wording. Attached to a number, it is read; left over anywhere in a sentence, it makes
# every number in that sentence unreadable, since its number can't be told. Approximation words
# ("about 50") and "over/under/above/below" count only when attached: "surveyed 50 customers
# about onboarding" and "over the last 12 months" are ordinary wording.
_FREE_BOUND = re.compile(
    r'(?<![A-Za-z])(no more than|not more than|no less than|not less than|no fewer than|not fewer than|'
    r'more than|greater than|less than|fewer than|exceeding|at least|at most|up to|a minimum of|minimum of|'
    r'a maximum of|maximum of|minimum|maximum|or more|or greater|or higher|or above|or over|and up|'
    r'and above|and over|or less|or fewer|or lower|or below|or under)(?![A-Za-z])', re.I)
_SENTENCE_END = re.compile(BOUNDARY + r'|[.!?;](?=\s+[A-Z"(\u2016]|\s*$)')
_BOUND_OPS = {'>=': 'gte', 'gte': 'gte', '>': 'gt', 'gt': 'gt', '<=': 'lte', 'lte': 'lte', '<': 'lt', 'lt': 'lt'}
_NEGATION = re.compile(r"(\bnot|\bnever|n't|\bhardly|\bbarely|\bno)\s*$", re.I)
PCT_UNITS = {'%', 'pct', 'percent', 'pp', 'percentage points'}

_SMALL = {w: i for i, w in enumerate(
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen '
    'sixteen seventeen eighteen nineteen'.split())}
_TENS = {'twenty': 20, 'thirty': 30, 'forty': 40, 'fifty': 50, 'sixty': 60, 'seventy': 70, 'eighty': 80, 'ninety': 90}
_WORD_SCALES = {'hundred', 'thousand', 'million', 'billion', 'trillion', 'dozen', 'dozens', 'hundreds',
                'thousands', 'millions', 'billions'}


class Token:
    __slots__ = ('start', 'end', 'text', 'value', 'step', 'pct', 'sign', 'op', 'problem')

    def __init__(self, start, end, text, value, step, pct=False, sign='', op='eq', problem=None):
        self.start, self.end, self.text = start, end, text
        self.value, self.step, self.pct, self.sign, self.op = value, step, pct, sign, op
        self.problem = problem

    def __repr__(self):
        return f'Token({self.text!r}, {self.sign}{self.value}, op={self.op}{", " + self.problem if self.problem else ""})'


def _is_currency(ch):
    return bool(ch) and unicodedata.category(ch) == 'Sc'


def _lead(text, start):
    """Walk left from a number over a currency symbol or code and a sign.
    Returns (lead, sign, problem). A "-" attached to the number is a sign unless a
    letter or digit touches it ("5-7", "Q3-5"). A detached one ("- 7") is a sign after
    punctuation, a range after a digit, and refused after a word: it could be a dash."""
    lead = start
    while lead and (_is_currency(text[lead - 1]) or (text[lead - 1] == ' ' and lead >= 2 and _is_currency(text[lead - 2]))):
        lead -= 1
    if lead == start:
        code = re.search(r'(?<![A-Za-z])[A-Z]{3} $', text[max(0, lead - 5):lead])
        if code:
            lead -= len(code.group(0))
    if lead < start and _is_currency(text[lead]):
        glued = re.search(r'(?<![A-Za-z])[A-Z]{1,3}$', text[:lead])
        if glued:
            lead -= len(glued.group(0))  # US$50, C$50
    if lead and text[lead - 1] in '+-':
        before = text[lead - 2] if lead >= 2 else ''
        if before.isalnum():
            return lead, '', None
        sign = text[lead - 1]
        lead -= 1
        while lead and _is_currency(text[lead - 1]):
            lead -= 1
        return lead, sign, None
    j = lead
    while j and text[j - 1] == ' ':
        j -= 1
    if j < lead and j and text[j - 1] in '+-':
        k = j - 1
        while k and text[k - 1] == ' ':
            k -= 1
        before = text[k - 1] if k else ''
        if before.isdigit():
            return lead, '', None
        if before.isalpha():
            return j - 1, '', 'a detached "+" or "-" after a word (a sign, or a dash?)'
        return j - 1, text[j - 1], None
    return lead, '', None


def _qualifiers(text, lead, end):
    """The qualifier attached to the number spanning [lead, end): one prefix or one suffix.
    Returns (op, new_end, problem, used spans). Wording left over in the sentence is
    judged later, once every number has claimed its own qualifier."""
    op, problem, used = 'eq', None, []
    base = max(0, lead - 30)
    pre = text[base:lead]
    m = _PREFIX.search(pre)
    if m:
        word = re.sub(r'\s+', ' ', m.group(1).lower()).rstrip('.')
        op = _PREFIX_OP.get(word, 'eq')  # about/around/~/roughly: still exact at the shown precision
        used.append((base + m.start(1), base + m.end(1)))
        if not word.startswith(('no ', 'not ')) and _NEGATION.search(pre[:m.start()]):
            problem = f'{NEGATED} qualifier ("{pre[max(0, m.start() - 12):].strip()}")'
    elif _NEGATION.search(pre) and not re.search(r'\bno\s*$', pre, re.I):
        problem = f'{NEGATED} word right before it ("{pre[-12:].strip()}")'
    sm = _SUFFIX.match(text, end)
    if sm:
        word = sm.group(1).lower()
        suffix_op = 'lte' if word.startswith(('or less', 'or fewer', 'or lower', 'or below', 'or under')) else 'gte'
        if m:
            problem = problem or 'two qualifiers on one number'
        op = suffix_op
        used.append((sm.start(1), sm.end(1)))
        end = sm.end()
    return op, end, problem, used


_ORDINALS = ('third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth '
             'fifteenth sixteenth seventeenth eighteenth nineteenth twentieth thirtieth fortieth fiftieth '
             'sixtieth seventieth eightieth ninetieth hundredth thousandth millionth billionth').split()
# Every English fraction denominator, singular and plural: "one-third", "twenty-one-hundredths".
_FRACTIONS = frozenset(['half', 'halves', 'quarter', 'quarters'] + _ORDINALS + [o + 's' for o in _ORDINALS])
_ABSORB = 'absorb'  # a qualified lone "one": not a number, but it owns its qualifier


def _word_numbers(text):
    """Spelled-out numbers as (start, end, value, problem). Single words and tens-units
    ("twenty-five") are read; anything with hundred, thousand, dozen and the like is
    refused ("write it in digits") rather than half-read. "one" alone is not a number,
    or every "no one" would need a claim; a qualifier attached to it ("at least one", "one
    or more") belongs to it and is not left over. Spelled fractions ("one-third") are
    refused."""
    words = [(m.start(), m.end(), m.group(0).lower()) for m in re.finditer(r'[A-Za-z]+', text)]
    vocab = set(_SMALL) | set(_TENS) | _WORD_SCALES
    out, i, n = [], 0, len(words)
    while i < n:
        if words[i][2] not in vocab and not (words[i][2] == 'a' and i + 1 < n and words[i + 1][2] in _WORD_SCALES):
            i += 1
            continue
        j = i + 1
        while j < n and text[words[j - 1][1]:words[j][0]] in (' ', '-', ' and ') and (
                words[j][2] in vocab or (words[j][2] == 'and' and j + 1 < n and words[j + 1][2] in vocab)):
            j += 1
        seq = words[i:j]
        names = [w for _, _, w in seq if w != 'and']
        start, end = seq[0][0], seq[-1][1]
        if j < n and text[end:words[j][0]] == '-' and words[j][2] in _FRACTIONS:
            out.append((start, words[j][1], None, 'write it in digits'))  # "one-third"
            i = j + 1
            continue
        if names == ['a']:
            i = j
            continue
        if any(w in _WORD_SCALES for w in names) or 'a' in names or 'and' in [w for _, _, w in seq]:
            out.append((start, end, None, 'write it in digits'))
        elif names == ['one']:
            if _PREFIX.search(text[max(0, start - 30):start]) or _SUFFIX.match(text, end):
                out.append((start, end, None, _ABSORB))  # "at least one": no number, no leftover bound
        elif len(names) == 1 and names[0] in _SMALL:
            out.append((start, end, _SMALL[names[0]], None))
        elif len(names) == 1 and names[0] in _TENS:
            out.append((start, end, _TENS[names[0]], None))
        elif len(names) == 2 and names[0] in _TENS and names[1] in _SMALL and 0 < _SMALL[names[1]] < 10:
            out.append((start, end, _TENS[names[0]] + _SMALL[names[1]], None))
        else:
            out.append((start, end, None, 'write it in digits'))
        i = j
    return out


def _suffixes(text, end):
    """Scale and percent after a number. Returns (end, mult, pct)."""
    mult = Decimal(1)
    sm = _SCALE.match(text, end)
    if sm:
        mult = _SCALE_MULT[(sm.group(1) or sm.group(2)).lower()]
        end = sm.end()
    pm = _PCT.match(text, end)
    if pm:
        end = pm.end()
    return end, mult, bool(pm)


NEGATED = 'a negated'
_MAX_EXP = 100  # no figure in a deliverable is past 1e100 in size; one that is was misread


def _first_problem(*problems):
    """The problem a token reports: a negation outranks every other, since it reverses the bound."""
    found = [p for p in problems if p]
    return next((p for p in found if p.startswith(NEGATED)), found[0] if found else None)


def _read_number(raw, mult):
    """(value, step) of a digit string times its scale, or (None, None) when it can't be
    represented or its scaled size is past 1e100 or below 1e-100."""
    try:
        value = Decimal(raw)
        exp = value.as_tuple().exponent
        if not value.is_finite() or not isinstance(exp, int) or abs(exp) > 10 * _MAX_EXP:
            return None, None
        with localcontext() as ctx:
            ctx.prec = len(value.as_tuple().digits) + len(mult.as_tuple().digits) + 2
            exact = value * mult
        scaled = value * mult
        if exact and not all(Decimal('1e-100') <= v.copy_abs() < Decimal('1e100') for v in (exact, scaled)):
            return None, None
        return scaled, Decimal(1).scaleb(exp) * mult
    except (ArithmeticError, ValueError):
        return None, None


_HEX_ID_END = r'(?!\w|[-+.,]\d)'
# Identifier shapes skipped without a declaration: positive evidence only, a full git or
# SHA-256 hash and a canonical UUID. A short hash is read and fails with a hint to declare it.
_LONG_HEX = re.compile(r'(?<![\w.])(?:[0-9a-fA-F]{64}|[0-9a-fA-F]{40})' + _HEX_ID_END)
_UUID = re.compile(r'(?<![\w.])[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}' + _HEX_ID_END)


def _hex_id(s):
    """A hex string that holds a letter and a digit and does not read as a number (1e00003)."""
    return bool(re.search(r'[a-fA-F]', s) and re.search(r'\d', s)) and not _NUM.fullmatch(s)


def _identifier_spans(text):
    spans = [m.span() for rx in (_LONG_HEX, _UUID) for m in rx.finditer(text) if _hex_id(m.group(0))]
    merged: list[tuple[int, int]] = []
    for a, b in sorted(spans):
        if merged and a < merged[-1][1]:
            merged[-1] = (merged[-1][0], max(b, merged[-1][1]))
        else:
            merged.append((a, b))
    return merged


def _blank(text, spans):
    """text with each span turned into letters, as the declared-identifier mask does, so
    offsets hold, nothing inside is read, and a hyphen after one is still not a sign."""
    chars = list(text)
    for a, b in spans:
        chars[a:b] = 'x' * (b - a)
    return ''.join(chars)


def identifier_hint(text, tok):
    """A note for a number that sits in a hex-like run of 7 or more characters: it may be an
    identifier, which the ledger can declare."""
    a = b = tok.start
    while a and text[a - 1].isalnum():
        a -= 1
    while b < len(text) and text[b].isalnum():
        b += 1
    run = text[a:b]
    if re.fullmatch(r'[0-9a-fA-F]{7,}', run) and _hex_id(run):
        return f' ("{run}" looks like an identifier: if it is one, add it to "identifiers" in the ledger)'
    return ''


def _dimension_suffixes(text, end, followed):
    """Suffixes of one side of 10x20: a letter after it is a unit (10x20mm is 20, not 20
    million), and a scale word is left for the word reader, which refuses it."""
    if followed:
        return end, Decimal(1), False
    sm = _SCALE.match(text, end)
    if sm and sm.group(2):
        end = sm.end()
    pm = _PCT.match(text, end)
    return (pm.end() if pm else end), Decimal(1), bool(pm)


def tokenize(text: str):
    """Every number in normalized text, and the identifiers skipped. A digit run right after
    letters is an identifier (Q1, H2, B03001, Acme01), unless the letters are three
    capitals (a currency code such as SEK1200) or a currency word, which are quantities.
    Hashes and UUIDs are skipped only in the shapes _identifier_spans names."""
    tokens: list[Token] = []
    used: list[tuple[int, int]] = []
    ids = _identifier_spans(text)
    skipped: list[str] = [text[a:b] for a, b in ids]
    scan = _blank(text, ids)
    dim_end = -1
    for m in _NUM.finditer(scan):
        s, e = m.span()
        joined = s >= 2 and scan[s - 1] in 'xX' and dim_end == s - 1
        followed = e + 1 < len(scan) and scan[e] in 'xX' and scan[e + 1].isdigit() and m.group(0) != '0'
        if joined:
            lead, sign, sign_problem = s, '', None
        elif s and (scan[s - 1].isalpha() or scan[s - 1] == '_'):
            j = s
            while j and scan[j - 1].isalpha():
                j -= 1
            prefix = scan[j:s]
            standalone = j == 0 or not scan[j - 1].isalnum()
            if not (standalone and (re.fullmatch(r'[A-Z]{3}', prefix) or prefix.lower() in ('rs', 'us'))):
                skipped.append(scan[j:e])
                continue
            lead, sign = j, ''
            k = j
            while k and scan[k - 1] == ' ':
                k -= 1
            if k and scan[k - 1] in '+-' and (k < 2 or not scan[k - 2].isalnum()):
                lead, sign = k - 1, scan[k - 1]
            sign_problem = None
        else:
            lead, sign, sign_problem = _lead(scan, s)
        raw = m.group(0).replace(',', '')
        if joined or followed:
            end, mult, pct = _dimension_suffixes(scan, e, followed)
        else:
            end, mult, pct = _suffixes(scan, e)
        dim_end = e if followed else -1
        op, end, problem, spans = _qualifiers(scan, lead, end)
        used += spans
        value, step = _read_number(raw, mult)
        if value is None:
            problem = f'"{text[s:end]}" is too large or too small to read as a number'
        tokens.append(Token(s, end, text[s:end], value, step, pct, sign, op, _first_problem(sign_problem, problem)))
    for s, e, value, problem in _word_numbers(scan):
        if any(t.start < e and s < t.end for t in tokens):
            continue  # "5 million": the digits already carry the word as their scale
        lead, sign, sign_problem = _lead(scan, s)
        end, mult, pct = _suffixes(scan, e)
        op, end, qproblem, spans = _qualifiers(scan, lead, end)
        used += spans
        if problem == _ABSORB:
            continue
        v = Decimal(value) * mult if value is not None else None
        tokens.append(Token(s, end, text[s:end], v, mult, pct, sign, op, _first_problem(problem, sign_problem, qproblem)))
    tokens.sort(key=lambda t: t.start)
    _refuse_leftover_bounds(scan, tokens, used)
    return tokens, skipped


def _refuse_leftover_bounds(text, tokens, used):
    """Bound wording no number claimed makes every number in its sentence unreadable."""
    cuts = [0] + [m.end() for m in _SENTENCE_END.finditer(text)] + [len(text)]
    for a, b in zip(cuts, cuts[1:]):
        for q in _FREE_BOUND.finditer(text, a, b):
            if any(x <= q.start() and q.end() <= y for x, y in used):
                continue
            for t in tokens:
                if a <= t.start < b and not t.problem:
                    t.problem = f'"{q.group(0)}" in the same sentence is attached to no number'


def _unit_value(tok: Token, value: Decimal, unit, magnitude: bool):
    """The ledger value in the token's terms, or None when they can't be compared."""
    if tok.value is None:
        return None
    try:
        return _unit_value_of(tok, value, unit, magnitude)
    except ArithmeticError:
        return None


def _unit_value_of(tok: Token, value: Decimal, unit, magnitude: bool):
    unit = (unit or '').strip().lower()
    v = value
    if tok.pct:
        if unit == 'ratio':
            v *= 100
        elif unit not in PCT_UNITS:
            return None
    elif unit in PCT_UNITS or unit == 'ratio':
        return None
    if v < 0 and not tok.sign:
        if not magnitude:
            return None  # an unsigned display of a negative value needs "magnitude": true
        v = -v
    return v


def _shown(tok: Token) -> Decimal:
    return -tok.value if tok.sign == '-' else tok.value


def displays(tok: Token, value: Decimal, unit=None, magnitude=False, bound=None) -> bool:
    """Whether a displayed number faithfully shows a ledger value: equal at the precision
    shown, or true under the comparator shown. A value the source gives only as a bound
    ("50+") is shown faithfully only with that same bound and number."""
    if tok.problem:
        return False
    v = _unit_value(tok, value, unit, magnitude)
    if v is None:
        return False
    try:
        return _displays(tok, v, bound)
    except ArithmeticError:
        return False


def _within_step(v: Decimal, tok: Token) -> bool:
    try:
        return abs(v - _shown(tok)) <= tok.step / 2
    except ArithmeticError:
        return False


def _displays(tok: Token, v: Decimal, bound) -> bool:
    x, half = _shown(tok), tok.step / 2
    if bound:
        return tok.op == bound and v == x  # a rounded threshold is a different, stronger claim
    if tok.op == 'gt':
        return v > x
    if tok.op == 'gte':
        return v >= x
    if tok.op == 'lt':
        return v < x
    if tok.op == 'lte':
        return v <= x
    if tok.op == 'near':
        return v < x and abs(v - x) <= half  # "nearly 50" says below 50, and close to it
    return abs(v - x) <= half


# ---------------------------------------------------------------- dates

_MONTHS = {m: i for i, m in enumerate(
    'jan feb mar apr may jun jul aug sep oct nov dec'.split(), start=1)}
_MON = r'(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?'
_DATE_PATTERNS = [
    ('iso', re.compile(r'\b(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?')),
    ('ymd', re.compile(r'\b(\d{4})-(\d{1,2})-(\d{1,2})\b')),
    ('mdy', re.compile(r'\b(\d{1,2})/(\d{1,2})(?:/(\d{4}|\d{2}))?\b')),
    ('dMy', re.compile(r'\b(\d{1,2})(?:st|nd|rd|th)?\s+' + _MON + r'(?:,?\s+(\d{4}))?\b', re.I)),
    ('Mdy', re.compile(r'\b' + _MON + r'\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?', re.I)),
    ('My', re.compile(r'\b' + _MON + r'\s+(\d{4})\b', re.I)),
    ('hm12', re.compile(r'\b(\d{1,2})(?::(\d{2}))?\s?(a\.?m\.?|p\.?m\.?)(?![A-Za-z])', re.I)),
    ('hm24', re.compile(r'\b(\d{1,2}):(\d{2})\b')),
    ('y', re.compile(r'\b(1[89]\d{2}|2[01]\d{2})\b')),
]


def parse_when(value):
    """(date, time or None) for an ISO date or datetime string, else None."""
    if not isinstance(value, str):
        return None
    text = value.strip().replace('Z', '+00:00')
    try:
        if len(text) == 10:
            return dt.date.fromisoformat(text), None
        stamp = dt.datetime.fromisoformat(text)
        return stamp.date(), stamp.timetz()
    except ValueError:
        return None


def _same_offset(shown, clock):
    """A shown UTC offset must match the claim's; no shown offset is not checked here."""
    if not shown:
        return True
    if clock.tzinfo is None:
        return False
    minutes = 0 if shown == 'Z' else (1 if shown[0] == '+' else -1) * (int(shown[1:3]) * 60 + int(shown[-2:]))
    return clock.utcoffset() == dt.timedelta(minutes=minutes)


def _year(s):
    y = int(s)
    return y + 2000 if y < 100 else y


def date_matches(segment: str, when):
    """Date displays in an anchor, each checked in its own role (month as month, day as
    day). Returns a list of (start, end, ok, shown)."""
    day, clock = when
    taken, out = [], []
    for kind, rx in _DATE_PATTERNS:
        for m in rx.finditer(segment):
            if any(m.start() < e and s < m.end() for s, e in taken):
                continue
            g = m.groups()
            if kind == 'iso':
                frac = (g[6] or '').ljust(6, '0')
                ok = ((int(g[0]), int(g[1]), int(g[2])) == (day.year, day.month, day.day) and clock is not None
                      and (int(g[3]), int(g[4])) == (clock.hour, clock.minute)
                      and (g[5] is None or int(g[5]) == clock.second)
                      and (g[6] is None or (frac[6:].strip('0') == '' and int(frac[:6]) == clock.microsecond))
                      and _same_offset(g[7], clock))
            elif kind == 'dMy':
                ok = (_MONTHS[g[1][:3].lower()], int(g[0])) == (day.month, day.day) and (g[2] is None or int(g[2]) == day.year)
            elif kind == 'ymd':
                ok = (int(g[0]), int(g[1]), int(g[2])) == (day.year, day.month, day.day)
            elif kind == 'mdy':
                ok = (int(g[0]), int(g[1])) == (day.month, day.day) and (g[2] is None or _year(g[2]) == day.year)
            elif kind == 'Mdy':
                ok = (_MONTHS[g[0][:3].lower()], int(g[1])) == (day.month, day.day) and (g[2] is None or int(g[2]) == day.year)
            elif kind == 'My':
                ok = (_MONTHS[g[0][:3].lower()], int(g[1])) == (day.month, day.year)
            elif kind == 'hm12':
                hour = int(g[0]) % 12 + (12 if g[2].lower().startswith('p') else 0)
                ok = clock is not None and (hour, int(g[1] or 0)) == (clock.hour, clock.minute)
            elif kind == 'hm24':
                ok = clock is not None and (int(g[0]), int(g[1])) == (clock.hour, clock.minute)
            else:
                ok = int(g[0]) == day.year
            taken.append(m.span())
            out.append((m.start(), m.end(), ok, m.group(0)))
    return out


# ---------------------------------------------------------------- ledger

_ID = re.compile(r'^[A-Za-z_][A-Za-z0-9_]*$')


class Findings:
    def __init__(self):
        self.fails: list[str] = []
        self.warns: list[str] = []
        self.notes: list[str] = []

    def fail(self, kind, msg):
        self.fails.append(f'FAIL {kind:<9} {msg}')

    def warn(self, kind, msg):
        self.warns.append(f'WARN {kind:<9} {msg}')

    def note(self, kind, msg):
        self.notes.append(f'NOTE {kind:<9} {msg}')

    def emit(self, summary):
        for line in self.fails + self.warns + self.notes:
            print(line)
        verdict = 'FAIL' if self.fails else 'PASS'
        print(f'RESULT: {verdict}: {len(self.fails)} failure(s), {len(self.warns)} warning(s). {summary}')
        print(MECHANICAL_ONLY)
        return 1 if self.fails else 0


def cell_number(cell):
    """(Decimal, shape) for a table cell. shape records % and currency marks so a unit
    change is not mistaken for equality. Decimal is None for text and non-finite values."""
    s = str(cell).strip()
    shape = ('%' if s.endswith('%') else '') + ''.join(sorted({ch for ch in s if _is_currency(ch)}))
    core = ''.join(ch for ch in s.rstrip('%') if not _is_currency(ch)).replace(',', '').replace(' ', '')
    return dec(core), shape


def load_json(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f, parse_float=Decimal)
    except FileNotFoundError:
        raise InputError(f'{path}: not found')
    except json.JSONDecodeError as exc:
        raise InputError(f'{path}: not valid JSON ({exc})')


def load_table(path):
    """A CSV as (header, rows). Duplicate column names or ragged rows make it unusable:
    a dict reader would silently keep only one of two same-named columns."""
    try:
        with open(path, newline='', encoding='utf-8-sig') as fh:
            rows = list(csv.reader(fh, strict=True))
    except FileNotFoundError:
        raise InputError(f'{path}: not found')
    except csv.Error as exc:
        raise InputError(f'{path}: malformed CSV ({exc})')
    if not rows:
        raise InputError(f'{path}: empty')
    header = [h.strip() for h in rows[0]]
    dups = sorted({h for h in header if header.count(h) > 1})
    if dups:
        raise InputError(f'{path}: duplicate column name(s) {dups}')
    body = []
    for n, row in enumerate(rows[1:], start=2):
        if not row:
            continue
        if len(row) != len(header):
            raise InputError(f'{path}: line {n} has {len(row)} fields; the header has {len(header)}')
        body.append(dict(zip(header, row)))
    return header, body


def _parse_stamp(value):
    """The whole value as an ISO date or datetime, or None: nothing trailing is ignored."""
    if not isinstance(value, str):
        return None
    s = value.strip()
    if s.endswith(('Z', 'z')):
        s = s[:-1] + '+00:00'
    try:
        return dt.datetime.fromisoformat(s)
    except ValueError:
        return None


def _parse_date(value):
    stamp = _parse_stamp(value)
    return stamp.date() if stamp else None


class _Eval:
    OPS = {ast.Add: lambda a, b: a + b, ast.Sub: lambda a, b: a - b,
           ast.Mult: lambda a, b: a * b, ast.Div: lambda a, b: a / b}

    def __init__(self, values, source=''):
        self.values = values
        self.source = source

    def run(self, node):
        if isinstance(node, ast.Expression):
            return self.run(node.body)
        if isinstance(node, ast.BinOp) and type(node.op) in self.OPS:
            left, right = self.run(node.left), self.run(node.right)
            if isinstance(node.op, ast.Div) and right == 0:
                raise ValueError('division by zero')
            return self.OPS[type(node.op)](left, right)
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
            v = self.run(node.operand)
            return -v if isinstance(node.op, ast.USub) else v
        if isinstance(node, ast.Constant) and dec(node.value) is not None:
            return dec(ast.get_source_segment(self.source, node) or node.value)
        if isinstance(node, ast.Name):
            if node.id not in self.values:
                raise ValueError(f'unknown or non-numeric claim "{node.id}"')
            return self.values[node.id]
        raise ValueError('only claim ids, numbers, + - * / and parentheses are allowed')


def expr_names(expr: str) -> set[str]:
    try:
        tree = ast.parse(expr, mode='eval')
    except SyntaxError:
        return set()
    return {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)}


def evaluate(expr: str, values: dict) -> Decimal:
    with localcontext() as ctx:
        ctx.prec = 50
        return _Eval(values, expr).run(ast.parse(expr, mode='eval'))


_REL_OPS = {ast.Eq: '==', ast.LtE: '<=', ast.GtE: '>=', ast.Lt: '<', ast.Gt: '>'}


def check_relation(expr: str, values: dict, tolerance: Decimal):
    tree = ast.parse(expr, mode='eval').body
    if not (isinstance(tree, ast.Compare) and len(tree.ops) == 1 and type(tree.ops[0]) in _REL_OPS):
        raise ValueError('a relation is one comparison: ==, <=, >=, < or >')
    with localcontext() as ctx:
        ctx.prec = 50
        left = _Eval(values, expr).run(tree.left)
        right = _Eval(values, expr).run(tree.comparators[0])
    op = _REL_OPS[type(tree.ops[0])]
    if op == '==':
        ok = abs(left - right) <= tolerance
    else:
        ok = {'<=': left <= right, '>=': left >= right, '<': left < right, '>': left > right}[op]
    return ok, left, right


class _Tables:
    def __init__(self, base):
        self.base = base
        self.cache: dict[str, object] = {}

    def path(self, rel):
        return rel if os.path.isabs(rel) else os.path.join(self.base, rel)

    def rows(self, rel):
        p = self.path(rel)
        if p not in self.cache:
            self.cache[p] = load_table(p)
        return self.cache[p]

    def json(self, rel):
        p = self.path(rel)
        if p not in self.cache:
            self.cache[p] = load_json(p)
        return self.cache[p]


def _json_get(doc, path):
    cur = doc
    for part in re.findall(r'[^.\[\]]+|\[\d+\]', path):
        cur = cur[int(part[1:-1])] if part.startswith('[') else cur[part]
    return cur


def _locate(claim, src, tables: _Tables):
    """Read the cell a claim points at. Returns (value, error)."""
    loc = claim.get('locate')
    table = src.get('result') or src.get('path')
    if not isinstance(loc, dict) or not table:
        return None, 'locate needs {"where": {...}, "column": ...} or {"json": "a.b[0]"} and a source result/path'
    try:
        if 'json' in loc:
            return _json_get(tables.json(table), loc['json']), None
        where, column = loc.get('where') or {}, loc.get('column')
        header, rows = tables.rows(table)
        for col in [column, *where]:
            if col not in header:
                return None, f'column "{col}" is not in {table}'
        hits = [r for r in rows if all(r[k].strip() == str(v).strip() for k, v in where.items())]
        if len(hits) != 1:
            return None, f'{len(hits)} rows of {table} match {where}; exactly one must'
        return hits[0][column], None
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        return None, f'cannot read {table}: {exc}'


def _where_labels(raw):
    """Numbers in a claim's row key, which its file has just confirmed."""
    out = set()
    for v in (raw.get('locate') or {}).get('where', {}).values():
        out |= _number_labels(v)
    return out


def _number_labels(text):
    return {t.value for t in tokenize(normalize(str(text)))[0] if not t.pct and not t.sign and not t.problem}


class Claim:
    """A ledger claim with everything the deliverable check needs."""

    def __init__(self, raw):
        self.raw = raw
        self.id = raw['id']
        self.value = dec(raw.get('value'))
        self.when = parse_when(raw.get('value')) if self.value is None else None
        self.unit = raw.get('unit')
        self.magnitude = raw.get('magnitude') is True
        self.bound = None
        self.labels: set[Decimal] = set()


_ROW_CAP_COUNTS = frozenset({500, 1000, 5000, 10000, 50000, 100000})
_MAX_ROW_CAP = max(_ROW_CAP_COUNTS)
_SHA256_RE = re.compile(r'^[0-9a-f]{64}$')


def _scan_csv_row_cap(path):
    try:
        with open(path, newline='', encoding='utf-8-sig') as fh:
            reader = csv.reader(fh, strict=True)
            if next(reader, None) is None:
                return 0, None
            count = 0
            for row in reader:
                if not row:
                    continue
                count += 1
                if count > _MAX_ROW_CAP:
                    return None, None
            return count, None
    except (UnicodeError, OSError, csv.Error) as exc:
        return None, str(exc)


def _evidence_path(path, base):
    return os.path.normpath(path if os.path.isabs(path) else os.path.join(base, path))


def _source_evidence(sid, src, tables: _Tables):
    entries, errors = [], []
    if 'code' in src:
        code = src['code']
        if _text(code):
            paths = [code]
        elif isinstance(code, list) and code and all(_text(p) for p in code):
            paths = code
        else:
            paths = None
            errors.append(f'{sid}: "code" must be a file path or a non-empty list of file paths')
        for rel in paths or ():
            entries.append(('code', rel, _evidence_path(rel, tables.base)))
    if 'diagnostics' in src:
        diag = src['diagnostics']
        if _text(diag):
            entries.append(('diagnostics', diag, _evidence_path(diag, tables.base)))
        else:
            errors.append(f'{sid}: "diagnostics" must be a file path')
    return entries, errors


def _ledger_evidence(ledger, base):
    tables = _Tables(base)
    entries, errors = [], []
    sources = ledger.get('sources') if isinstance(ledger, dict) else None
    if not isinstance(sources, dict):
        return entries, errors
    for sid, src in sources.items():
        if not isinstance(src, dict) or src.get('type') not in ('query', 'file'):
            continue
        src_entries, src_errors = _source_evidence(sid, src, tables)
        for field, rel, full in src_entries:
            entries.append((sid, field, rel, full))
        errors.extend(src_errors)
    return entries, errors


def _check_source_extras(sid, src, kind, tables: _Tables, f: Findings):
    entries, errors = _source_evidence(sid, src, tables)
    for err in errors:
        f.fail('source', err)
    for field, rel, full in entries:
        if not os.path.isfile(full):
            f.fail('source', f'{sid}: {field} file {rel} does not exist')
        else:
            try:
                digest = sha256(full)
            except OSError as exc:
                f.fail('source', f'{sid}: cannot read {field} file {rel} ({exc})')
            else:
                f.note('evidence', f'{sid} ({field}): {digest}  {os.path.normpath(rel)}')
    table = src.get('result') if kind == 'query' else src.get('path')
    if isinstance(table, str) and os.path.splitext(table)[1].lower() == '.csv' and os.path.isfile(tables.path(table)):
        count, err = _scan_csv_row_cap(tables.path(table))
        if err:
            f.warn('truncation', f'{sid}: could not scan {table} for row-cap ({err})')
        elif count in _ROW_CAP_COUNTS:
            f.warn('truncation', f'{sid}: {table} has exactly {count} data rows (a common API/BI row cap); '
                                 'confirm via pagination or an independent total count that it was not silently truncated')


def check_ledger(ledger, base, today, stale_days, f: Findings):
    """Schema, source metadata, cell binding, quotes, derived values and relations.
    Returns {claim_id: Claim}."""
    def future(d):  # a day of slack: the author and this host may be in different time zones
        return d is not None and d > today + dt.timedelta(days=1)

    if not isinstance(ledger, dict):
        raise InputError('the ledger must be a JSON object')
    sources = ledger.get('sources') or {}
    claims = ledger.get('claims')
    if not isinstance(sources, dict) or not isinstance(claims, list):
        raise InputError('the ledger needs "sources" (object) and "claims" (list)')
    tables = _Tables(base)

    ask = ledger.get('ask')
    if not isinstance(ask, dict):
        f.fail('ask', 'the ledger needs "ask": the request, where it came from, the measure, the premise, the '
                      'reference and the choices, written before any query (see references/ledger.md)')
        ask = None
    else:
        for field in ('request', 'from', 'measure', 'premise'):
            if not _text(ask.get(field)):
                f.fail('ask', f'"ask" needs "{field}"')
        if 'assumptions' in ask:
            f.fail('ask', '"assumptions" is now "choices": each one names who decided it, and an author\'s '
                          'choice carries the headline rerun under its alternatives (see references/ledger.md)')
        reruns = _check_ask_shape(ask, f)

    loose_cutoffs = {}
    for sid, src in sources.items():
        kind = src.get('type') if isinstance(src, dict) else None
        if kind == 'query':
            for field in ('sql', 'result'):
                if not src.get(field):
                    f.fail('source', f'{sid}: a query source needs "{field}"')
                elif not os.path.isfile(tables.path(src[field])):
                    f.fail('source', f'{sid}: {field} file {src[field]} does not exist')
            if not src.get('grain'):
                f.fail('source', f'{sid}: say what one row counts ("grain": e.g. "customer account", not "person")')
            as_of = src.get('as_of')
            if not as_of:
                f.fail('source', f'{sid}: "as_of" is required: the exact cutoff the query ran to')
            elif not (stamp := _parse_stamp(as_of)):
                f.fail('source', f'{sid}: as_of "{as_of}" is not an ISO date or datetime')
            elif future(stamp.date()):
                f.fail('source', f'{sid}: as_of {as_of} is in the future')
            elif stamp.tzinfo is None or not re.search(r'[T ]\d', str(as_of).strip()):
                loose_cutoffs[sid] = as_of
        elif kind == 'file':
            if not src.get('path'):
                f.fail('source', f'{sid}: a file source needs "path"')
            elif not os.path.isfile(tables.path(src['path'])):
                f.fail('source', f'{sid}: {src["path"]} does not exist')
            if not src.get('as_of'):
                f.warn('source', f'{sid}: no "as_of"; say when the file was produced')
            elif not _parse_date(src.get('as_of')):
                f.warn('source', f'{sid}: as_of "{src.get("as_of")}" is not a date; if the cutoff is unknown, say so in the deliverable')
            elif future(_parse_date(src.get('as_of'))):
                f.fail('source', f'{sid}: as_of {src.get("as_of")} is in the future')
        elif kind == 'web':
            if not re.match(r'https?://', str(src.get('url', ''))):
                f.fail('source', f'{sid}: a web source needs an http(s) "url"')
            if not _parse_date(src.get('retrieved')):
                f.fail('source', f'{sid}: "retrieved" must be an ISO date')
            elif future(_parse_date(src.get('retrieved'))):
                f.fail('source', f'{sid}: retrieved {src.get("retrieved")} is in the future')
            if not src.get('entity'):
                f.fail('source', f'{sid}: name the exact business, place or body the page is about ("entity")')
            effective = _parse_date(src.get('effective'))
            if not effective:
                f.warn('stale', f'{sid}: undated evidence; treat it as stale until it is re-checked live')
            elif future(effective):
                f.fail('source', f'{sid}: effective {effective} is in the future')
            elif (today - effective).days > stale_days:
                f.warn('stale', f'{sid}: evidence dated {effective} is over {stale_days} days old')
        elif kind == 'doc':
            if not src.get('ref'):
                f.fail('source', f'{sid}: a doc source needs "ref" (who said it, where, when)')
        else:
            f.fail('source', f'{sid}: type must be query, file, web or doc')
        if kind in ('query', 'file'):
            _check_source_extras(sid, src, kind, tables, f)

    by_id: dict[str, Claim] = {}
    for i, raw in enumerate(claims):
        if not isinstance(raw, dict):
            f.fail('claim', f'claims[{i}] is not an object')
            continue
        cid = raw.get('id')
        if not isinstance(cid, str) or not _ID.match(cid):
            f.fail('claim', f'claims[{i}]: id must look like a variable name (letters, digits, _)')
            continue
        if cid in by_id:
            f.fail('claim', f'{cid}: duplicate id')
            continue
        claim = Claim(raw)
        if claim.unit is not None and not isinstance(claim.unit, str):
            f.fail('claim', f'{cid}: "unit" must be a string')
            claim.unit = None
        if raw.get('labels') is not None and not isinstance(raw.get('labels'), list):
            f.fail('label', f'{cid}: "labels" must be a list of numbers')
            raw = {**raw, 'labels': []}
        by_id[cid] = claim
        value = raw.get('value')
        if claim.value is None and not (isinstance(value, str) and value.strip() and dec(value) is None):
            f.fail('claim', f'{cid}: value must be a finite number or non-empty text')
        has_src, has_expr = 'source' in raw, 'expr' in raw
        if has_src == has_expr:
            f.fail('claim', f'{cid}: give exactly one of "source" or "expr"')
        anchors, omit = raw.get('anchors'), raw.get('omit')
        if anchors is not None and omit is not None:
            f.fail('claim', f'{cid}: give "anchors" or "omit", not both')
        elif anchors is None and not (isinstance(omit, str) and omit.strip()):
            f.fail('omitted', f'{cid}: not shown in the deliverable. Add "anchors", or "omit" with the reason it is left out')
        quote = raw.get('quote')
        for label in raw.get('labels') or []:
            d = dec(label)
            if d is None or d not in (_number_labels(quote) if quote else set()):
                f.fail('label', f'{cid}: label {label!r} must appear as a number in this claim\'s "quote"')
            else:
                claim.labels.add(d)
        if not has_src:
            continue
        src = sources.get(raw['source'])
        if not isinstance(src, dict):
            f.fail('claim', f'{cid}: source "{raw["source"]}" is not declared')
            continue
        kind = src.get('type')
        table = src.get('result') or src.get('path')
        if 'locate' in raw and kind not in ('query', 'file'):
            f.fail('bind', f'{cid}: "locate" reads a query or file source; {raw["source"]} is {kind}')
        elif kind in ('query', 'file') and claim.value is not None and 'locate' not in raw:
            f.fail('retyped', f'{cid}: a number from {raw["source"]} must be read from its file ("locate"), not typed')
        elif kind in ('query', 'file') and 'locate' in raw:
            cell, err = _locate(raw, src, tables)
            if err:
                f.fail('bind', f'{cid}: {err}')
            elif claim.value is None:
                if str(cell).strip() != str(value).strip():
                    f.fail('bind', f'{cid}: ledger says {value!r} but {table} says {cell!r}')
                else:
                    claim.labels |= _where_labels(raw)
            else:
                if isinstance(cell, (int, float, Decimal)) and not isinstance(cell, bool):
                    got, shape = dec(cell), ''
                else:
                    got, shape = cell_number(cell)
                if got is None:
                    f.fail('bind', f'{cid}: the located cell is empty or not a finite number ({cell!r})')
                elif got != claim.value:
                    f.fail('bind', f'{cid}: ledger says {value} but {table} says {cell}')
                elif '%' in shape and (claim.unit or '').strip().lower() not in PCT_UNITS:
                    f.fail('bind', f'{cid}: the cell is a percentage ({cell}); set "unit": "%"')
                else:
                    claim.labels |= _where_labels(raw)
        if kind == 'web' and not (isinstance(quote, str) and quote.strip()):
            f.fail('quote', f'{cid}: a web claim needs the exact source text it rests on ("quote")')
        elif isinstance(quote, str) and quote.strip() and claim.value is not None:
            shown = tokenize(normalize(quote))[0]
            exact = [t for t in shown if t.op == 'eq' and displays(t, claim.value, claim.unit, claim.magnitude)]
            bounds = []
            for t in shown:
                v = None if t.op == 'eq' or t.problem else _unit_value(t, claim.value, claim.unit, claim.magnitude)
                if v is not None and _within_step(v, t):
                    bounds.append(t)
            unclear = [t for t in shown if t.problem]
            declared = _BOUND_OPS.get(str(raw.get('bound', '')).strip().lower())
            if raw.get('bound') is not None and not declared:
                f.fail('quote', f'{cid}: "bound" must be one of >=, >, <=, <')
            elif declared and exact:
                f.fail('quote', f'{cid}: the quote shows {value} exactly; drop "bound"')
            elif declared and bounds and bounds[0].op != declared:
                f.fail('quote', f'{cid}: "bound" says {raw["bound"]} but the quote says "{bounds[0].text}"')
            elif declared:
                same = [t for t in shown if t.value is not None and not (t.problem or '').startswith(NEGATED)
                        and _unit_value(t, claim.value, claim.unit, claim.magnitude) == _shown(t)]
                if same:
                    claim.bound = declared
                else:
                    f.fail('quote', f'{cid}: the quote does not show {value}, the bound "bound" declares')
            elif exact:
                pass
            elif bounds:
                t = bounds[0]
                if _unit_value(t, claim.value, claim.unit, claim.magnitude) != _shown(t):
                    f.fail('quote', f'{cid}: the source gives only "{t.text}"; the value must be that number exactly')
                else:
                    claim.bound = t.op  # the source gives only a bound ("50+"); every display must keep it
            elif unclear:
                f.fail('quote', f'{cid}: the quote shows {unclear[0].text!r}, which can\'t be read exactly '
                                f'({unclear[0].problem}). If the source gives a bound, declare it: "bound": ">="')
            else:
                f.fail('quote', f'{cid}: the quote does not show {value} ({quote.strip()[:80]!r})')

    on_doc = sorted(k for k, c in by_id.items()
                    if isinstance(sources.get(c.raw.get('source')), dict) and sources[c.raw['source']].get('type') == 'doc')
    if on_doc:
        f.note('doc', f'resting on a doc source, which this script can\'t check: {", ".join(on_doc)}')
    numeric = {k: c.value for k, c in by_id.items() if c.value is not None}
    bounded = {k for k, c in by_id.items() if c.bound}
    for cid, claim in by_id.items():
        if 'expr' not in claim.raw:
            continue
        expr = str(claim.raw['expr'])
        names = expr_names(expr)
        if not names:
            f.fail('derived', f'{cid}: "expr" must derive from other claims; a bare number needs a source')
            continue
        if names & bounded:
            f.fail('derived', f'{cid}: derives from {", ".join(sorted(names & bounded))}, which the source gives only as a bound')
            continue
        try:
            got = evaluate(expr, numeric)
        except (ValueError, SyntaxError, ArithmeticError) as exc:
            f.fail('derived', f'{cid}: cannot evaluate {expr!r}: {exc}')
            continue
        if claim.value is None or got != claim.value:
            f.fail('derived', f'{cid}: {expr} = {got}, ledger says {claim.raw.get("value")}')
    _check_derivation_roots(by_id, f)
    _check_cutoffs(loose_cutoffs, by_id, f)

    for i, rel in enumerate(ledger.get('relations') or []):
        expr = rel.get('expr') if isinstance(rel, dict) else rel
        tol = dec(rel.get('tolerance', 0)) if isinstance(rel, dict) else Decimal(0)
        if expr_names(str(expr)) & bounded:
            f.fail('relation', f'{expr}: uses {", ".join(sorted(expr_names(str(expr)) & bounded))}, which the source gives only as a bound')
            continue
        try:
            ok, left, right = check_relation(str(expr), numeric, tol if tol is not None else Decimal(0))
        except (ValueError, SyntaxError, ArithmeticError) as exc:
            f.fail('relation', f'relations[{i}] {expr!r}: {exc}')
            continue
        if not ok:
            f.fail('relation', f'{expr}: left side is {left}, right side is {right}')
    if ask is not None:
        _check_ask_claims(ask, reruns, by_id, sources, f)
    return by_id


def _check_cutoffs(loose_cutoffs, by_id, f: Findings):
    """A query cutoff without a time and timezone fails once a shown claim rests on it, since
    the reader can't tell which day's partial data the number holds; otherwise it warns."""
    for sid, as_of in loose_cutoffs.items():
        shown = sorted(cid for cid, c in by_id.items() if c.raw.get('anchors')
                       and any(by_id[r].raw.get('source') == sid for r in _roots(cid, by_id)))
        if shown:
            f.fail('cutoff', f'{sid}: as_of "{as_of}" has no time and timezone, and {", ".join(shown[:5])} '
                             f'rest{"s" if len(shown) == 1 else ""} on it: give the exact cutoff with its offset '
                             '("2026-09-23T17:00:00-07:00")')
        else:
            f.warn('source', f'{sid}: as_of "{as_of}" has no time and timezone; a date alone hides a partial day')


def _text(value):
    return isinstance(value, str) and bool(value.strip())


_DECIDERS = ('requester', 'reference', 'author')


def _check_ask_shape(ask, f: Findings):
    """The reference and the choices: who decided each part of the frame. Returns the
    author choices whose headline and alternatives are well formed, the only ones the
    claim checks read."""
    reruns = []
    ref = ask.get('reference')
    if not isinstance(ref, dict) or not (_text(ref.get('none')) or all(_text(ref.get(k)) for k in ('what', 'where', 'claim'))):
        f.fail('ask', '"ask" needs "reference": the number the requester already reads for this measure '
                      '({"what", "where", "claim"}), or {"none": "searched: <where>"}')
    choices = ask.get('choices')
    if not isinstance(choices, list):
        f.fail('ask', '"ask" needs "choices": every decision that could change the headline (period, '
                      'population, exclusions, basis, date field), [] if the request fixes all of them')
        return reruns
    for i, ch in enumerate(choices):
        name = ch.get('name') if isinstance(ch, dict) else None
        label = f'choices[{i}]' + (f' ({name})' if _text(name) else '')
        if not isinstance(ch, dict) or not _text(name) or not _text(ch.get('chosen')):
            f.fail('choice', f'{label}: needs "name" and "chosen"')
            continue
        who = ch.get('decided_by')
        if who not in _DECIDERS:
            f.fail('choice', f'{label}: "decided_by" must be requester, reference or author')
        elif who != 'author' and not _text(ch.get('where')):
            f.fail('choice', f'{label}: decided by the {who}; "where" cites the message or the reference\'s '
                             'convention that settles it')
        elif who == 'author' and _text(ch.get('no_alternative')) and 'alternatives' in ch:
            f.fail('choice', f'{label}: gives "no_alternative" and "alternatives"; it is one or the other')
        elif who == 'author' and not _text(ch.get('no_alternative')):
            alts = ch.get('alternatives')
            if not _text(ch.get('headline')) or not isinstance(alts, list) or not alts or not all(
                    isinstance(a, dict) and _text(a.get('value')) and _text(a.get('result')) for a in alts):
                f.fail('choice', f'{label}: an author\'s choice needs "headline" (the claim the conclusion rests '
                                 'on) and "alternatives" [{"value", "result"}], each result the headline rerun '
                                 'under that alternative; or "no_alternative" with the reason')
            else:
                reruns.append(ch)
    return reruns


def _roots(cid, by_id):
    """The sourced claims an `expr` claim derives from (the claim itself when it is sourced)."""
    roots, seen, todo = set(), set(), [cid]
    while todo:
        cur = todo.pop()
        claim = by_id.get(cur)
        if claim is None or cur in seen:
            continue
        seen.add(cur)
        if 'expr' in claim.raw:
            todo.extend(expr_names(str(claim.raw['expr'])))
        else:
            roots.add(cur)
    return roots


def _not_a_rerun(res, head, by_id, sources):
    """Why an alternative's result isn't new evidence, or None. Every claim it derives from
    is a cell of a query or file result, and at least one is a cell the headline doesn't
    read: a typed number, the headline itself, or the headline rewritten is not a rerun."""
    roots = _roots(res.id, by_id)
    if any(not (isinstance(src := sources.get(by_id[r].raw.get('source')), dict) and src.get('type') in ('query', 'file'))
           for r in roots):
        return f'{res.id} must be read from a rerun\'s result file, not typed'
    if _cells(roots, by_id) <= _cells(_roots(head.id, by_id), by_id):
        return f'{res.id} reads no result cell the headline doesn\'t: bind the rerun\'s own cell'
    return None


def _cells(ids, by_id):
    """Where each claim is read from: its source and its locate, whatever the claim is called."""
    return {(by_id[i].raw.get('source'), json.dumps(by_id[i].raw.get('locate'), sort_keys=True, default=str)) for i in ids}


def _sign(value: Decimal):
    return (value > 0) - (value < 0)


def _check_ask_claims(ask, reruns, by_id, sources, f: Findings):
    """The reference is shown beside the answer, each author choice's alternatives read
    cells of their own, and an alternative that flips the headline's sign is shown."""
    ref = ask.get('reference')
    if isinstance(ref, dict) and _text(ref.get('claim')):
        claim = by_id.get(ref['claim'])
        if claim is None:
            f.fail('reference', f'reference claim "{ref["claim"]}" is not in the ledger')
        elif claim.value is None:
            f.fail('reference', f'{ref["claim"]}: the reference claim must hold a number, the one the requester reads')
        elif not claim.raw.get('anchors'):
            f.fail('reference', f'{ref["claim"]}: the reference number is not shown; the reader needs it beside '
                                'the answer, with the bridge if they differ')
    for ch in reruns:
        head = by_id.get(ch['headline'])
        if head is None or head.value is None:
            f.fail('choice', f'{ch["name"]}: headline "{ch.get("headline")}" is not a numeric claim in the ledger')
            continue
        for alt in ch['alternatives']:
            res = by_id.get(alt['result'])
            if res is None or res.value is None:
                f.fail('choice', f'{ch["name"]}: result "{alt.get("result")}" for "{alt.get("value")}" is not a '
                                 'numeric claim in the ledger')
            elif problem := _not_a_rerun(res, head, by_id, sources):
                f.fail('choice', f'{ch["name"]}: {problem}')
            elif _sign(res.value) != _sign(head.value) and not res.raw.get('anchors'):
                f.fail('choice', f'{ch["name"]}: under "{alt.get("value")}" the headline is {res.raw.get("value")}, '
                                 f'not {head.raw.get("value")}: the answer depends on this choice, so show both '
                                 'readings, not one')


def _check_derivation_roots(by_id, f: Findings):
    """Every derived claim must bottom out in sourced claims, with no cycles."""
    state: dict[str, str] = {}

    def visit(cid, path):
        claim = by_id.get(cid)
        if claim is None or 'expr' not in claim.raw:
            return
        if state.get(cid) == 'done':
            return
        if state.get(cid) == 'active':
            f.fail('derived', f'{" -> ".join(path + [cid])}: claims derive from each other in a circle')
            return
        state[cid] = 'active'
        for name in expr_names(str(claim.raw['expr'])):
            visit(name, path + [cid])
        state[cid] = 'done'

    for cid in by_id:
        visit(cid, [])


def _occurrences(text, needle):
    out, i = [], text.find(needle)
    while needle and i != -1:
        out.append((i, i + len(needle)))
        i = text.find(needle, i + len(needle))
    return out


def _residue(snippet, tokens_inside, start):
    """The snippet with the given numbers blanked out."""
    rest = list(snippet)
    for t in tokens_inside:
        for k in range(t.start - start, t.end - start):
            if 0 <= k < len(rest):
                rest[k] = ' '
    return ''.join(rest)


_PHONE = re.compile(r'(?<![\d.])(?:\+\d{1,3}[ .-]?|1[ .-])?(?:\(\d{2,4}\)[ .-]?|\d{2,4}[ .-])\d{3,4}[ .-]\d{3,4}(?![\d.])'
                    r'|(?<![\d.-])\d{3}-\d{4}(?![\d-])|\b\d{5}-\d{4}\b'
                    r'|(?<=\d)\s*ext\.?\s*\d{1,5}\b')
_MONTH = (r'(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|'
          r'sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?![A-Za-z])')
_EXEMPT_DATE = re.compile(
    r'(?<![A-Za-z])' + _MONTH + r'\s*\d{1,4}|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?' + _MONTH
    + r'|\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}/\d{1,2}(?:/\d{2,4})?\b|\b\d{1,2}(?::\d{2})?\s?[ap]\.?m\b|\b\d{1,2}:\d{2}\b', re.I)
_CURRENCY_CODES = frozenset((
    'AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN '
    'BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD '
    'FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY '
    'KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP '
    'MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR '
    'RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT '
    'TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XOF XPF YER ZAR ZMW '
    'ZWL').split())
_MONEY_WORD = re.compile(r'\s?(?:dollars?|euros?|pounds?|cents?|yen|bucks)\b', re.I)
_SCALED = re.compile(r'\d\s?(?:thousand|million|billion|trillion|bn|mm|[kKmMbB])(?![A-Za-z])')


_LABEL_WORDS = frozenset(
    'step phase stage part section chapter page slide figure fig table row column col line item option '
    'version round wave call session tab sprint tier level lane track task ticket issue case test run job '
    'build query dashboard chart tile report model sheet flag tag id rule question exhibit appendix note '
    'footnote scenario variant group cohort week day month quarter'.split())


def _identifier(text, t):
    """Whether a number in an exempt snippet is part of an identifier rather than a quantity:
    a reference glued to a word, "#" or ":" (DATA-2099, N+1, #42, a source path, line and
    column, a dated path or file name), a run mixing letters and digits (a commit hash, 3PL;
    not a unit such as 1000ms or a scale such as 2M), a hyphenated name (model-5-5), a dotted version or address (v0.4.2), an
    unseparated whole number of four or more digits that isn't a year (dashboard 1809), a
    value assigned in code (flag = 1), or one of a run of bare numbers (axis labels "1 2 3 4")."""
    before = text[max(0, t.start - 2):t.start]
    if before.endswith(('#', '=')) or re.fullmatch(r'[A-Za-z][-+:]', before) or re.search(r'\w ?=\s*$', text[:t.start]):
        return True
    if re.match(rf'\s*{BOUNDARY}?\s*\d+\b', text[t.end:]) or re.search(rf'\d\s*{BOUNDARY}?\s*$', text[:t.start]):
        return True
    pre = re.search(r'[\w.:/-]*$', text[:t.start]).group(0)
    run = pre + re.match(r'[\w.]*', text[t.start:]).group(0)
    glued = re.match(r'\d+([A-Za-z]\w*)', text[t.start:])
    if glued and re.fullmatch(r'(?i)k|m|b|mm|bn', glued.group(1)):
        glued = None
    if (re.fullmatch(r'(?=.*\d)(?=.*[A-Za-z])\w{6,}', run.strip('.'))
            and not re.fullmatch(r'\d+[a-z]+', run.strip('.'))) or run.strip('.').count('.') >= 2 or (
            glued and not glued.group(1).islower()) or (
            re.search(r'[A-Za-z]', pre) and pre.endswith(('-', ':', '/'))):
        return True
    return bool(re.fullmatch(r'\d{4,}', t.text)) and not re.fullmatch(r'(19|20)\d\d', t.text) and not (
        glued and glued.group(1).islower())


def _exempt_quantity(text, s, e, inside):
    """What makes the exempt snippet text[s:e] state a quantity, or None. Exemptions are for
    names, addresses, phone numbers and identifiers, so these are allowed: a phone number; an
    identifier (see _identifier); a number right after a capitalized word inside a sentence
    ("an Atlas 5.2 run"), or ending the snippet after one ("Suite 200"); a number right after
    one of _LABEL_WORDS ("step 2", "dashboard 18"); and a number followed by a capitalized word
    ("100 Main St", "2025 Annual Report"), or by a list or table marker and one ("2. Next",
    "01 · Scope", "| 3 | Route"). Everything else is refused: a date or time, a percentage,
    a currency amount, a scaled, signed, bounded or decimal number, a bare year, and a count
    ("w 2 accounts", or "Sales 500 units" at the start of a sentence)."""
    snip = text[s:e]
    for m in _EXEMPT_DATE.finditer(snip):
        if not re.search(r'[\w/:-]$', text[:s + m.start()]) and not re.match(r'[\w-]*\.[A-Za-z]\w{0,4}\b', snip[m.end():]):
            return f'a date or time ("{m.group(0).strip()}")'
    kept = [(s + a, s + b) for a, b in (m.span() for m in _PHONE.finditer(snip))]
    kept += [(s + a, s + b) for a, b in (m.span() for m in re.finditer(r'[\w-]+\.[A-Za-z][A-Za-z0-9]{0,4}\b', snip))]
    for t in inside:
        if any(a <= t.start and t.end <= b for a, b in kept):
            continue
        lead = _lead(text, t.start)[0]
        if t.pct:
            return f'a percentage ("{t.text}")'
        code = re.search(r'(?<![A-Za-z])([A-Z]{3}|Rs|US)\s?$', text[max(0, t.start - 5):t.start])
        trailing = re.match(r'\s?([A-Z]{3})(?![A-Za-z])', text[t.end:])
        if any(_is_currency(ch) for ch in text[max(s, lead - 1):t.start]) or _MONEY_WORD.match(text, t.end) or (
                code and code.group(1) in _CURRENCY_CODES | {'Rs', 'US'}) or (
                trailing and trailing.group(1) in _CURRENCY_CODES):
            end = t.end + (trailing.end() if trailing and trailing.group(1) in _CURRENCY_CODES else 0)
            return f'a currency amount ("{text[max(s, lead):end].strip()}")'
        if _identifier(text, t):
            continue
        if _SCALED.search(t.text):
            return f'a scaled quantity ("{t.text}")'
        if t.sign or t.op != 'eq':
            return f'a signed or bounded number ("{text[max(s, lead):t.end].strip()}")'
        head = t.start - len(re.search(r'(?:\d+-)*$', text[s:t.start]).group(0))
        word = re.search(r'([A-Za-z][\w&\'-]*)\.?[ ,]*$', text[s:t.start])
        name = re.search(r'([A-Za-z][\w&\'-]*)\.?[ ,]*$', text[s:head])
        opens = name is not None and re.search(rf'(^|[.!?:;{BOUNDARY}(])\s*$', text[:s + name.start(1)])
        if name and name.group(1)[0].isupper() and (not opens or t.end >= e):
            continue
        label = word is not None and re.sub(r's$', '', word.group(1).lower()) in _LABEL_WORDS
        if '.' in t.text and not label:
            return f'a decimal ("{t.text}")'
        after = re.match(r'\s*[.)|\u00b7]?\s+(?:\d+(?:st|nd|rd|th)\s+)?([A-Za-z])', text[t.end:t.end + 12])
        if after is not None and after.group(1).isupper():
            continue
        if re.fullmatch(r'(19|20)\d\d', t.text):
            return f'a year ("{t.text}")'
        if label:
            continue
        return f'a count ("{" ".join(text[t.start:].split()[:2]).rstrip(".,;:")}")'
    return None


_STRENGTH = re.compile(
    r"(?<![\w'-])(no(?!\.\s*\d)(?!\s+(?:more|less|fewer|longer|later|earlier|sooner)\b)|none|never|nothing|nobody|"
    r"no one|not any|all|always|every|everyone|everything|because|due to|drove|drives|driven by|driving|"
    r"led to|leads to|leading to|caused|causes|causing|as a result|resulted in|results in|thanks to|"
    r"attributable to)(?![\w'-])", re.I)
_ABSENCE = {'no', 'none', 'never', 'nothing', 'nobody', 'no one', 'not any'}
_UNIVERSAL = {'all', 'always', 'every', 'everyone', 'everything'}


def _strength(text, covered, f: Findings, path):
    """Absence, universal and causal wording that no claim's anchor covers, one line per
    sentence. It judges nothing: the author binds each to a claim whose source shows that
    strength, or rewrites it to what the evidence shows."""
    cuts = [0] + [m.end() for m in _SENTENCE_END.finditer(text)] + [len(text)]
    flagged = 0
    for a, b in zip(cuts, cuts[1:]):
        words = [m.group(0) for m in _STRENGTH.finditer(text, a, b)
                 if not any(x <= m.start() and m.end() <= y for x, y in covered)]
        if not words or len(re.findall(r'[A-Za-z]+', text[a:b])) < 3:
            continue  # a cell or answer that is only "no" or "none" states nothing on its own
        flagged += 1
        kinds = sorted({'absence' if w.lower() in _ABSENCE else 'universal' if w.lower() in _UNIVERSAL else 'causal'
                        for w in words})
        sentence = text[a:b].strip(f' {BOUNDARY}')
        f.warn('strength', f'{"/".join(kinds)} ({", ".join(dict.fromkeys(w.lower() for w in words))}) with no claim: '
                           f'"{sentence[:200]}{"..." if len(sentence) > 200 else ""}"')
    if flagged:
        f.note('strength', f'{path}: {flagged} sentence(s) above: bind each to a claim whose source shows that '
                           'strength, or rewrite it to what the evidence shows (the scope searched and the period; '
                           '"coincides with" for timing)')


_IDENT = re.compile(r'[A-Za-z0-9](?:[A-Za-z0-9_.:-]*[A-Za-z0-9])?', re.ASCII)


def declared_identifiers(ledger):
    """The ledger's identifiers list as shown to the verifier, valid or not."""
    ids = ledger.get('identifiers') if isinstance(ledger, dict) else None
    return [ascii(i) for i in ids] if isinstance(ids, list) else ([] if ids is None else [ascii(ids)])


def _identifier_pattern(identifiers, f: Findings):
    """One pattern for the ledger's declared identifiers, or None. Each must be a string of at
    least 7 characters holding a letter, so no figure (2025, 1,234) can be declared away."""
    if identifiers is None:
        return None
    if not isinstance(identifiers, list):
        f.fail('identifiers', '"identifiers" must be a list of exact strings')
        return None
    good = []
    for ident in identifiers:
        if not (isinstance(ident, str) and _IDENT.fullmatch(ident) and len(ident) >= 7 and re.search(r'[A-Za-z]', ident)
                and not _NUM.fullmatch(ident)):
            f.fail('identifiers', f'{ascii(ident)} is not an identifier: give the exact string, at least 7 characters '
                                  'of letters, digits and _.:- with a letter, starting and ending with a letter or '
                                  'digit (a commit hash, a session id)')
            continue
        clash = next((g for g in good if _bounded(g).search(ident) or _bounded(ident).search(g)), None)
        if clash:
            f.fail('identifiers', f'"{ident}" and "{clash}" hold one another; declare each identifier once, whole')
            continue
        good.append(ident)
    if not good:
        return None
    return _bounded(*sorted(good, key=len, reverse=True))


def _bounded(*idents):
    """Whole, boundary-delimited occurrences of any of idents."""
    alts = '|'.join(re.escape(i) for i in idents)
    return re.compile(rf'(?<![\w.:-])(?:{alts})(?![\w-]|[.:]\w)')


def _mask(text, pattern):
    """text with every declared identifier replaced by letters of the same length, so offsets
    still line up with the unmasked text and no digit inside one is read."""
    return pattern.sub(lambda m: 'x' * len(m.group(0)), text) if pattern else text


def check_deliverables(paths, claims, exempt, f: Findings, identifiers=None):
    texts = {p: normalize(read_text(p)) for p in paths}
    declared = _identifier_pattern(identifiers, f)
    tokenized = {p: tokenize(_mask(t, declared)) for p, t in texts.items()}
    tokens = {p: tokenized[p][0] for p in paths}
    # Every number has one role: a value or date owned by exactly one claim, a label (a row
    # key or a name) any number of claims may share, or part of an exempt snippet. Labels
    # are settled after ownership, so the order of claims cannot change the result.
    owner = {p: {} for p in paths}          # index -> the one claim whose value or date it states
    labelled = {p: set() for p in paths}    # indices read as a row or name label
    label_wanted = []                       # (p, index, claim) waiting for ownership to settle
    in_anchor = {p: {} for p in paths}      # index -> ids of claims whose anchor holds it

    def own(p, i, claim, na):
        """A number in the deliverable states one fact: it belongs to exactly one claim."""
        held = owner[p].setdefault(i, claim.id)
        if held != claim.id:
            f.fail('anchor', f'{claim.id}: "{na}" shows {tokens[p][i].text}, which already states {held}; '
                             'one number is one fact, so give each claim its own occurrence')
    exempt_spans = {p: [] for p in paths}
    anchor_spans = {p: [] for p in paths}
    labels_used = 0

    for claim in claims.values():
        anchors = claim.raw.get('anchors')
        if anchors is None:
            continue
        if isinstance(anchors, str):
            anchors = [anchors]
        if not isinstance(anchors, list) or not anchors:
            f.fail('anchor', f'{claim.id}: "anchors" must be a non-empty list of text copied from the deliverable')
            continue
        for anchor in anchors:
            na = normalize(str(anchor))
            found = False
            for p in paths:
                for (s, e) in _occurrences(texts[p], na):
                    found = True
                    anchor_spans[p].append((s, e))
                    inside = [(i, t) for i, t in enumerate(tokens[p]) if t.start >= s and t.end <= e]
                    for i, _ in inside:
                        in_anchor[p].setdefault(i, []).append(claim.id)
                    shown_value = []
                    if claim.value is not None:
                        for i, t in inside:
                            if displays(t, claim.value, claim.unit, claim.magnitude, claim.bound):
                                shown_value.append((i, t))
                        if len(shown_value) == 1:
                            own(p, shown_value[0][0], claim, na)
                        shown_value = [t for _, t in shown_value]
                        if not shown_value:
                            got = ', '.join(t.text for _, t in inside) or 'no whole number'
                            note = f' (the source gives only "{claim.bound}" this value)' if claim.bound else ''
                            f.fail('anchor', f'{claim.id}: "{na}" shows {got}; the ledger value is '
                                             f'{claim.raw.get("value")}{claim.unit or ""}{note}')
                        elif len(shown_value) > 1:
                            f.fail('anchor', f'{claim.id}: "{na}" holds {len(shown_value)} numbers that show this value; '
                                             'shorten it to the one this claim is about')
                        elif not re.search(r'[A-Za-z0-9]', _residue(texts[p][s:e], shown_value, s)):
                            f.fail('anchor', f'{claim.id}: "{na}" is a bare number; include the words (or row key) that say what it counts')
                    elif claim.when is not None:
                        dates = date_matches(texts[p][s:e], claim.when)
                        if claim.when[1] is not None and re.search(r'(~|\babout|\baround|\bapprox|\broughly)\s*\d', texts[p][max(0, s - 12):e], re.I):
                            f.warn('cutoff', f'{claim.id}: "{na}" gives an approximate time; state the exact cutoff')
                        for ds, de, ok, shown in dates:
                            if not ok:
                                f.fail('anchor', f'{claim.id}: "{na}" shows {shown}; the date is {claim.raw.get("value")}')
                            for i, t in inside:
                                if ds <= t.start - s and t.end - s <= de:
                                    own(p, i, claim, na)
                        if not any(ok for *_, ok, _ in dates):
                            f.fail('anchor', f'{claim.id}: "{na}" shows no part of {claim.raw.get("value")}')
                    for i, t in inside:
                        if t.op == 'eq' and not t.pct and not t.sign and not t.problem and t.value in claim.labels:
                            label_wanted.append((p, i, claim))
            if not found:
                f.fail('anchor', f'{claim.id}: "{na}" is not in the deliverable (edited since the ledger was written?)')

    for p, i, claim in label_wanted:
        held = owner[p].get(i)
        if held == claim.id:
            continue  # the claim's own value, which its row key happens to repeat
        if held:
            f.fail('anchor', f'{claim.id}: reads {tokens[p][i].text} as a label, but it states {held}; '
                             'one number has one role')
        elif i not in labelled[p]:
            labelled[p].add(i)
            labels_used += 1

    for snippet in exempt or []:
        ns = normalize(str(snippet))
        hits = [(p, span) for p in paths for span in _occurrences(texts[p], ns)]
        if not hits:
            f.warn('exempt', f'"{ns}" is not in the deliverable; remove it from "exempt"')
            continue
        p0, (s0, e0) = hits[0]
        inside0 = [t for t in tokens[p0] if t.start >= s0 and t.end <= e0]
        if len(inside0) < 2 and not re.search(r'[A-Za-z]', _residue(texts[p0][s0:e0], inside0, s0)):
            f.fail('exempt', f'"{ns}" is a bare number; exempt the address, phone or name it belongs to')
            continue
        found = (_exempt_quantity(texts[p], a, b, [t for t in tokens[p] if t.start >= a and t.end <= b])
                 for p, (a, b) in hits)
        if quantity := next(filter(None, found), None):
            f.fail('exempt', f'"{ns}" holds {quantity}; exempt only names, addresses, phone numbers and '
                             'identifiers, and give every quantity, date and amount its own claim')
        for p, span in hits:
            exempt_spans[p].append(span)
            for i, held in owner[p].items():
                if span[0] <= tokens[p][i].start and tokens[p][i].end <= span[1]:
                    f.fail('exempt', f'"{ns}" covers {tokens[p][i].text}, which states {held}; '
                                     'exempt only names, addresses and phone numbers')

    total = 0
    for p in paths:
        for i, t in enumerate(tokens[p]):
            total += 1
            around = texts[p][max(0, t.start - 50):t.end + 50]
            if t.problem:
                f.fail('unclear', f'"{t.text}" can\'t be read exactly ({t.problem}){identifier_hint(texts[p], t)}. '
                                  f'Rephrase it with digits and a '
                                  f'plain qualifier, or declare it in "identifiers" if it is part of one: ...{around}...')
                continue
            if any(s <= t.start and t.end <= e for s, e in exempt_spans[p]):
                continue
            if i in owner[p] or i in labelled[p]:
                continue
            if i in in_anchor[p]:
                f.fail('unbound', f'"{t.text}" sits in the anchor for {", ".join(in_anchor[p][i])} but no claim{identifier_hint(texts[p], t)} '
                                  f'accounts for it: give it its own claim (a range is two claims), or a label '
                                  f'if it names the row: ...{around}...')
                continue
            cands = [c.id for c in claims.values() if c.value is not None
                     and displays(t, c.value, c.unit, c.magnitude, c.bound)][:3]
            hint = f' (value matches {", ".join(cands)}: anchor it)' if cands else ''
            f.fail('unbound', f'"{t.text}" is not bound to any claim{hint}{identifier_hint(texts[p], t)}: ...{around}...')
        _strength(texts[p], anchor_spans[p] + exempt_spans[p], f, p)
        skipped = tokenized[p][1]
        if skipped:
            uniq = sorted(set(skipped))
            shown = ', '.join(uniq[:12]) + (f', and {len(uniq) - 12} more' if len(uniq) > 12 else '')
            f.note('skipped', f'{p}: read as identifiers, not quantities: {shown}')
    if labels_used:
        f.note('labels', f'{labels_used} number(s) accepted as row or name labels; the verifier should read them')
    return total


def cmd_check(args):
    ledger = load_json(args.ledger)
    today = dt.date.fromisoformat(args.today) if args.today else dt.date.today()
    f = Findings()
    claims = check_ledger(ledger, os.path.dirname(os.path.abspath(args.ledger)), today, args.stale_days, f)
    shown = declared_identifiers(ledger)
    print('Declared identifiers (numbers inside are not read; review them like exemptions): '
          + (', '.join(shown) or 'none'))
    total = check_deliverables(args.deliverables, claims, ledger.get('exempt'), f, ledger.get('identifiers'))
    rels = len(ledger.get('relations') or [])
    return f.emit(f'{total} number(s) in {len(args.deliverables)} file(s), {len(claims)} claim(s), {rels} relation(s).')


# ---------------------------------------------------------------- labels

_BULLET = re.compile(r'^[ \t]*(?:\d{1,3}[.)]|[-*\u2022+])[ \t]+')
_TABLE_SEP = re.compile(r'^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$')
_HEADING = re.compile(r'^ {0,3}#{1,6}[ \t]+\S')
_BOLD_LINE = re.compile(r'^\s*(\*\*|__|\*|_)(?=\S).*?(?<=\S)\1\s*:?\s*$')


class _HTMLHeadings(_HTMLText):
    """read_text's HTML reader with each h1-h6 marked "# ", so `labels` can name the
    heading above a number. `check` keeps using the plain reader."""

    def handle_starttag(self, tag, attrs):
        super().handle_starttag(tag, attrs)
        if tag in ('h1', 'h2', 'h3', 'h4', 'h5', 'h6') and not self.skip:
            self.parts.append('# ')


def _labels_text(path):
    if os.path.splitext(path)[1].lower() in ('.html', '.htm') and os.path.isfile(path):
        parser = _HTMLHeadings()
        with open(path, encoding='utf-8') as fh:
            parser.feed(fh.read())
        parser.close()
        return ''.join(parser.parts)
    return read_text(path)


def _flat(text):
    """One line, never shortened: a clipped line or quote can drop the very label the
    verifier compares."""
    return ' '.join(str(text).split())


_SETEXT = re.compile(r'^ {0,3}(=+|-+)[ \t]*$')


def _heading(lines, h):
    """The heading text if line h is a heading: a # line, an all-bold line, or the text
    line of a Setext pair (h is its underline). None otherwise."""
    raw, norm = lines[h]
    if _HEADING.match(raw) or _BOLD_LINE.match(raw):
        return norm.lstrip('# ')
    if _SETEXT.match(raw) and h > 0 and lines[h - 1][1] and not _BULLET.match(lines[h - 1][0]):
        return lines[h - 1][1]
    return None


def _indent(raw):
    return len(raw.expandtabs(4)) - len(raw.expandtabs(4).lstrip())


def _section(lines, j):
    """The label above line j, or '' when it can't be named for sure. Right or nothing,
    never an older heading: the walk up crosses only what it positively understands.
    - A pipe table row: the table's header row.
    - A list item: its parent item, else the first line above the list (a heading, or a
      lead-in such as "by yr:"). Only list items and blank lines are crossed.
    - Prose: the heading directly above its paragraph, with only blank lines between;
      or, when the paragraph is a wrapped list item, that item's text.
    Other structures (HTML table headers, PDF layout) get '', and the verifier reads the
    deliverable for those."""
    raw = lines[j][0]
    if '|' in raw:
        for h in range(j - 1, 0, -1):
            if '|' not in lines[h][0]:
                break
            if _TABLE_SEP.match(lines[h][0]):
                return lines[h - 1][1]
    if _BULLET.match(raw):
        indent = _indent(raw)
        for h in range(j - 1, -1, -1):
            r, n = lines[h]
            if not n:
                continue
            if _BULLET.match(r):
                if _indent(r) < indent:
                    return n  # the parent item of a nested list
                continue
            head = _heading(lines, h)
            return head if head is not None else n
        return ''
    h = j - 1
    while h >= 0 and lines[h][1]:
        head = _heading(lines, h)
        if head is not None:
            return head
        if _BULLET.match(lines[h][0]):
            return lines[h][1]  # the number continues this list item's text
        h -= 1  # the number's own paragraph
    while h >= 0 and not lines[h][1]:
        h -= 1
    return (_heading(lines, h) or '') if h >= 0 else ''


_EOL = '\ue000'  # private-use mark for the end of a line, stripped before anything is shown


def _line_ends(raw, text):
    """Where each raw line ends in `text` (= normalize of the lines joined), in one pass:
    mark the end of every non-empty line, normalize once, then strip the marks while
    noting where each fell. The stripped result must equal `text` exactly and every mark
    must survive; when some construct defeats the marks (a link split across lines),
    return None and labels shows no headings for that file. Normalizing each prefix
    instead is neither linear nor exact: a construct completed on a later line can make
    a longer prefix normalize shorter."""
    marked = normalize('\n'.join(line + ' ' + _EOL if line.strip() else line for line in raw))
    out, marks = [], []
    for ch in marked:
        if ch == _EOL:
            while out and out[-1] == ' ':
                out.pop()
            marks.append(len(out))
        elif ch == ' ' and (not out or out[-1] == ' '):
            continue
        elif ch == BOUNDARY and BOUNDARY in ''.join(out[-2:]):
            continue
        else:
            out.append(ch)
    lead = len(out) - len(''.join(out).lstrip(f' {BOUNDARY}'))
    cleaned = ''.join(out).strip(f' {BOUNDARY}')
    if cleaned == text and len(marks) == sum(1 for line in raw if line.strip()):
        ends, k, m = [], 0, 0
        for line in raw:
            if line.strip():
                k, m = min(max(marks[m] - lead, 0), len(text)), m + 1
            ends.append(k)
        return ends
    return None  # no verified map: labels shows no headings rather than guessed ones


def _labels_doc(path):
    """A deliverable as `labels` reads it: check's own normalized text, so it finds exactly
    the appearances `check` accepts; the lines, with HTML headings marked, to name the
    label above a match; and where each line ends in that text, to map a match to it."""
    whole = read_text(path)
    raw, marked = whole.split('\n'), _labels_text(path).split('\n')
    lines = [(line, normalize(line)) for line in (marked if len(marked) == len(raw) else raw)]
    text = normalize(whole)
    return lines, text, _line_ends(raw, text)


def _where_shown(doc, anchor):
    """Every place an anchor appears in one file, as (offset, label above, text around).
    Every one, because a repeated anchor is how a number lands under a second label
    unnoticed. Display only: a miss costs context, never a verdict."""
    lines, text, ends = doc
    found, i = [], text.find(anchor) if anchor else -1
    while i >= 0:
        b0 = text.rfind(BOUNDARY, 0, i) + 1
        b1 = text.find(BOUNDARY, i + len(anchor))
        b1 = b1 if b1 >= 0 else len(text)
        section = ''
        if ends is not None:
            j = min(bisect.bisect_right(ends, i), len(lines) - 1)
            last = bisect.bisect_right(ends, i + len(anchor) - 1)
            b0 = max(b0, ends[j - 1] if j else 0)
            b1 = min(b1, ends[last] if last < len(ends) else len(text))
            section = _section(lines, j) if lines else ''
        before, after = text[b0:i].lstrip(), text[i + len(anchor):b1].rstrip()
        around = before + f'<<{anchor}>>' + (' ' if after[:1].isspace() else '') + _flat(after)
        found.append((i, section, around))
        i = text.find(anchor, i + len(anchor))
    return found


def _data_label(raw, sources):
    """What the source calls a claim, to read beside what the deliverable calls it."""
    if 'expr' in raw:
        return f'= {raw["expr"]}'
    sid = raw.get('source')
    src = sources.get(sid) if isinstance(sources.get(sid), dict) else {}
    loc = raw.get('locate') if isinstance(raw.get('locate'), dict) else {}
    if 'column' in loc:
        where = loc.get('where') if isinstance(loc.get('where'), dict) else {}
        return ' . '.join([str(loc['column'])] + [f'{key}={val}' for key, val in where.items()])
    if 'json' in loc:
        return str(loc['json'])
    if src.get('type') == 'web':
        return f'quote: "{_flat(raw.get("quote", ""))}" ({_flat(src.get("entity", ""))})'
    if src.get('type') == 'doc':
        return f'doc: {_flat(src.get("ref", ""))}'
    return f'source {sid}'


def cmd_labels(args):
    ledger = load_json(args.ledger)
    if not isinstance(ledger, dict) or not isinstance(ledger.get('sources'), dict) \
            or not isinstance(ledger.get('claims'), list):
        raise InputError('the ledger needs "sources" (object) and "claims" (list)')  # as check_ledger
    sources = ledger['sources']
    docs = [_labels_doc(p) for p in args.deliverables]
    rows = []
    for raw in ledger['claims']:
        if not isinstance(raw, dict):
            continue
        anchors = raw.get('anchors')
        for anchor in [anchors] if isinstance(anchors, str) else anchors if isinstance(anchors, list) else []:
            na = normalize(str(anchor))
            label = (_data_label(raw, sources), raw.get('id'), raw.get('source') or 'derived')
            shown = [((k, i), section, around) for k, doc in enumerate(docs)
                     for i, section, around in _where_shown(doc, na)]
            for key, section, around in shown or [((len(docs), 0), '', f'<<{na}>>')]:
                rows.append((key, section, around) + label)
    if not rows:
        print('No claim in this ledger is shown in the deliverable.')
        return 0
    print('Each number as the deliverable labels it, then what its source calls it:')
    for key, section, line, label, cid, sid in sorted(rows, key=lambda r: r[0]):
        missing = '  (not found in the deliverable)' if key[0] == len(docs) else ''
        head = _flat(section) + ' > ' if section else ''
        print(f'\n{head}{line}{missing}\n    <- {label}  ({cid}, {sid})')
    print('\nRead every entry: the words beside each number must name the same row, series and unit as '
          'its source. The right number under the wrong label is Wrong.')
    return 0


# ---------------------------------------------------------------- scaffold

def _slug(text):
    s = re.sub(r'[^0-9A-Za-z]+', '_', str(text)).strip('_').lower()
    return s if s and not s[0].isdigit() else f'c_{s}'


def cmd_scaffold(args):
    header, rows = load_table(args.result)
    if not rows:
        raise InputError(f'{args.result}: no rows')
    keys = [k.strip() for k in args.key.split(',')]
    for k in keys:
        if k not in header:
            raise InputError(f'--key {k} is not a column of {args.result}')
    columns = [c.strip() for c in args.columns.split(',')] if args.columns else [c for c in header if c not in keys]
    for col in columns:
        if col not in header:
            raise InputError(f'--columns {col} is not a column of {args.result}')
    out, seen = [], set()
    for row in rows:
        for col in columns:
            value, shape = cell_number(row[col])
            if value is None:
                print(f'skipped non-numeric {col} at {[row[k] for k in keys]}: {row[col]!r}', file=sys.stderr)
                continue
            cid = _slug(args.prefix + '_'.join([col] + [row[k] for k in keys]))
            base, n = cid, 2
            while cid in seen:
                cid, n = f'{base}_{n}', n + 1
            seen.add(cid)
            claim = {
                'id': cid,
                'value': int(value) if value == value.to_integral_value() else str(value),
                'source': args.source,
                'locate': {'where': {k: row[k] for k in keys}, 'column': col},
                'anchors': [],
            }
            if '%' in shape:
                claim['unit'] = '%'
            out.append(claim)
    json.dump(out, sys.stdout, indent=2)
    print()
    print(f'{len(out)} claim(s). Fill each "anchors" with the text that shows it, or replace it with "omit".', file=sys.stderr)
    return 0


# ---------------------------------------------------------------- reproduce

def cmd_reproduce(args):
    cols_a, rows_a = load_table(args.delivered)
    cols_b, rows_b = load_table(args.rerun)
    keys = [k.strip() for k in args.key.split(',')]
    rel_tol, abs_tol = dec(args.rel_tol), dec(args.abs_tol)
    if rel_tol is None or abs_tol is None or rel_tol < 0 or abs_tol < 0:
        raise InputError('--rel-tol and --abs-tol must be finite and non-negative')
    f = Findings()
    for side, cols in (('delivered', cols_a), ('rerun', cols_b)):
        for k in keys:
            if k not in cols:
                raise InputError(f'key column {k} is not in the {side} file')
    for c in cols_a:
        if c not in cols_b:
            f.fail('column', f'"{c}" is in the delivered file but not the rerun')
    for c in cols_b:
        if c not in cols_a:
            f.fail('column', f'"{c}" is in the rerun but not the delivered file')

    def index(rows, side):
        idx = {}
        for r in rows:
            k = tuple(r[c].strip() for c in keys)
            if k in idx:
                f.fail('key', f'{side} has key {k} more than once')
            idx[k] = r
        return idx

    a, b = index(rows_a, 'delivered'), index(rows_b, 'rerun')
    for k in a:
        if k not in b:
            f.fail('row', f'{k} is in the delivered file but not the rerun')
    for k in b:
        if k not in a:
            f.fail('row', f'{k} is in the rerun but not the delivered file')
    shared = [c for c in cols_a if c in cols_b and c not in keys]
    drift = 0
    for k in a:
        if k not in b:
            continue
        for c in shared:
            va, vb = a[k][c].strip(), b[k][c].strip()
            if va == vb:
                continue
            (na, shape_a), (nb, shape_b) = cell_number(va), cell_number(vb)
            if (va == '') != (vb == ''):
                f.fail('null', f'{k} {c}: delivered {va!r}, rerun {vb!r} (empty is not zero)')
            elif na is None or nb is None or shape_a != shape_b:
                f.fail('value', f'{k} {c}: delivered {va!r}, rerun {vb!r}')
            elif na == nb:
                continue  # same number, different formatting
            elif abs(na - nb) <= max(abs_tol, rel_tol * max(abs(na), abs(nb))):
                drift += 1
                f.warn('drift', f'{k} {c}: delivered {va}, rerun {vb} ({nb - na:+})')
            else:
                f.fail('value', f'{k} {c}: delivered {va}, rerun {vb} ({nb - na:+})')
    summary = f'{len(a)} row(s) x {len(shared)} column(s) compared on {", ".join(keys)}.'
    if drift and not f.fails:
        summary += (f' {drift} cell(s) differ within tolerance (rel {args.rel_tol}, abs {args.abs_tol}):'
                    ' report them as live-data drift, not as a match.')
    for line in f.fails + f.warns:
        print(line)
    verdict = 'FAIL' if f.fails else ('PASS WITH DRIFT' if drift else 'PASS')
    print(f'RESULT: {verdict}: {summary}')
    return 1 if f.fails else 0


# ---------------------------------------------------------------- changed

def _units(path):
    """Sentences for `changed`. Link destinations stay in: `check` skips them, but a swapped
    citation is exactly what a re-check must see."""
    out = []
    for line in read_text(path, links=True).splitlines():
        for part in re.split(r'(?<=[.!?])\s+(?=[A-Z0-9"\'(])', line):
            urls = re.findall(r'\]\(([^)\s]+)', part) + [u for u in _URL.findall(part) if not part.count(f']({u}')]
            n = normalize(part).replace(BOUNDARY, '').strip()
            if urls:
                n = f'{n} <{" ".join(urls)}>'.strip()
            if n:
                out.append(n)
    return out


def cmd_changed(args):
    if bool(args.old_ledger) != bool(args.new_ledger):
        raise InputError('pass both --old-ledger and --new-ledger, or neither')
    if args.old_report and not args.old_ledger:
        raise InputError('--old-report requires --old-ledger and --new-ledger')
    old, new = _units(args.old), _units(args.new)
    ledger_ctx = None
    if args.old_ledger:
        la, lb = load_json(args.old_ledger), load_json(args.new_ledger)
        old_doc_hash = sha256(args.old)
        old_ledger_hash = sha256(args.old_ledger)
        old_base = os.path.normpath(os.path.dirname(os.path.abspath(args.old_ledger)))
        new_base = os.path.normpath(os.path.dirname(os.path.abspath(args.new_ledger)))
        parsed_ev = None
        if args.old_report is not None:
            parsed_ev, err, _ = _inspect_prior_report(args.old_report, old_doc_hash, old_ledger_hash)
            if err is not None:
                raise InputError(f'--old-report {args.old_report}: {err}')
        ledger_ctx = (la, lb, old_doc_hash, old_ledger_hash, old_base, new_base, parsed_ev)
    sm = difflib.SequenceMatcher(None, old, new, autojunk=False)
    changed = 0
    hunks = []
    print('Changed text (re-check every + line):')
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == 'equal':
            continue
        hunks.append((old[i1:i2], new[j1:j2]))
        for u in old[i1:i2]:
            print(f'  - {u}')
        for u in new[j1:j2]:
            print(f'  + {u}')
            changed += 1
    if not changed:
        print('  (none)')
    if ledger_ctx is not None:
        la, lb, old_doc_hash, old_ledger_hash, old_base, new_base, parsed_ev = ledger_ctx
        ca = {c.get('id'): c for c in la.get('claims') or [] if isinstance(c, dict)}
        cb = {c.get('id'): c for c in lb.get('claims') or [] if isinstance(c, dict)}
        moved = {k for k in ca.keys() | cb.keys()
                 if json.dumps(ca.get(k), sort_keys=True, default=str) != json.dumps(cb.get(k), sort_keys=True, default=str)}
        sa, sb = la.get('sources') or {}, lb.get('sources') or {}
        src_moved = {k for k in sa.keys() | sb.keys()
                     if json.dumps(sa.get(k), sort_keys=True, default=str) != json.dumps(sb.get(k), sort_keys=True, default=str)}
        old_ev, _ = _ledger_evidence(la, old_base)
        new_ev, new_ev_errors = _ledger_evidence(lb, new_base)
        evidence_moved = list(new_ev_errors)
        baseline_error = None
        if parsed_ev is None and (old_ev or new_ev):
            parsed_ev, baseline_error = _find_prior_report(old_doc_hash, old_ledger_hash, old_base)
        old_by_rel = {(sid, field, os.path.normpath(rel)): full for sid, field, rel, full in old_ev}
        old_by_full = {(sid, field, full): full for sid, field, rel, full in old_ev}
        new_by_rel = {(sid, field, os.path.normpath(rel)) for sid, field, rel, _ in new_ev}
        new_by_full = {(sid, field, full) for sid, field, rel, full in new_ev}
        for sid, field, rel, full in new_ev:
            if not os.path.isfile(full):
                src_moved.add(sid)
                evidence_moved.append(f'{rel} ({field} on {sid}: missing on disk)')
                continue
            try:
                cur_digest = sha256(full)
            except OSError as exc:
                src_moved.add(sid)
                evidence_moved.append(f'{rel} ({field} on {sid}: cannot read: {exc})')
                continue
            old_full = old_by_rel.get((sid, field, os.path.normpath(rel)))
            if old_full is None:
                old_full = old_by_full.get((sid, field, full))
            if old_full is None:
                src_moved.add(sid)
                evidence_moved.append(f'{rel} ({field} on {sid}: newly declared)')
            elif baseline_error is not None:
                src_moved.add(sid)
                evidence_moved.append(f'{rel} ({field} on {sid}: {baseline_error})')
            elif parsed_ev is not None:
                prior_digests = _evidence_digests_for(parsed_ev, old_full, old_base)
                if not prior_digests:
                    src_moved.add(sid)
                    evidence_moved.append(f'{rel} ({field} on {sid}: not hashed in prior report)')
                elif len(prior_digests) > 1:
                    src_moved.add(sid)
                    evidence_moved.append(f'{rel} ({field} on {sid}: conflicting digests in prior report)')
                elif next(iter(prior_digests)) != cur_digest:
                    src_moved.add(sid)
                    evidence_moved.append(f'{rel} ({field} on {sid}: digest changed)')
            elif not os.path.isfile(old_full):
                src_moved.add(sid)
                evidence_moved.append(f'{rel} ({field} on {sid}: missing in old baseline)')
            elif not os.path.samefile(old_full, full):
                try:
                    old_digest = sha256(old_full)
                except OSError as exc:
                    src_moved.add(sid)
                    evidence_moved.append(f'{rel} ({field} on {sid}: cannot read old baseline: {exc})')
                else:
                    if old_digest != cur_digest:
                        src_moved.add(sid)
                        evidence_moved.append(f'{rel} ({field} on {sid}: digest changed)')
            else:
                src_moved.add(sid)
                evidence_moved.append(
                    f'{rel} ({field} on {sid}: no prior digest; pass --old-report or keep verify-r<N>.md beside --old-ledger)'
                )
        for sid, field, rel, old_full in old_ev:
            if (sid, field, os.path.normpath(rel)) not in new_by_rel and (sid, field, old_full) not in new_by_full:
                src_moved.add(sid)
                evidence_moved.append(f'{rel} ({field} on {sid}: removed)')
        moved |= {k for k, c in cb.items() if c.get('source') in src_moved}
        deps, frontier = set(), set(moved)
        while frontier:
            nxt = {k for k, c in cb.items() if 'expr' in c and expr_names(str(c['expr'])) & frontier} - moved - deps
            deps |= nxt
            frontier = nxt

        def rel_text(r):
            return str(r.get('expr') if isinstance(r, dict) else r)

        def listed(ledger, key):
            items = ledger.get(key) or []
            if not isinstance(items, list):
                raise InputError(f'"{key}" must be a list')
            return {json.dumps(x, sort_keys=True, default=str): x for x in items}

        rels = [rel_text(r) for r in lb.get('relations') or []]
        hit_rels = [r for r in rels if expr_names(r) & (moved | deps)]
        ra, rb = listed(la, 'relations'), listed(lb, 'relations')
        ea, eb = listed(la, 'exempt'), listed(lb, 'exempt')
        ia, ib = listed(la, 'identifiers'), listed(lb, 'identifiers')
        ask_moved = json.dumps(la.get('ask'), sort_keys=True, default=str) != json.dumps(lb.get('ask'), sort_keys=True, default=str)
        print('Ask changed: ' + ('yes, so re-check the question first' if ask_moved else 'no'))
        if ask_moved:
            for field, before, after in _ask_fields_moved(la.get('ask'), lb.get('ask')):
                print(_printable(f'  {field} before: {before}'))
                print(_printable(f'  {field} after:  {after}'))
        print('Evidence files changed: ' + ('; '.join(evidence_moved) or 'none'))
        print('Claims changed, added or removed: ' + (', '.join(sorted(k for k in moved if k)) or 'none'))
        print('Claims derived from them: ' + (', '.join(sorted(deps)) or 'none'))
        print('Relations touching them: ' + ('; '.join(hit_rels) or 'none'))
        print('Relations added or edited: ' + ('; '.join(rel_text(rb[k]) for k in rb if k not in ra) or 'none'))
        print('Relations removed or edited: ' + ('; '.join(rel_text(ra[k]) for k in ra if k not in rb) or 'none'))
        print('Exemptions added: ' + ('; '.join(str(eb[k]) for k in eb if k not in ea) or 'none'))
        print('Exemptions removed: ' + ('; '.join(str(ea[k]) for k in ea if k not in eb) or 'none'))
        print('Identifiers added: ' + ('; '.join(str(ib[k]) for k in ib if k not in ia) or 'none'))
        print('Identifiers removed: ' + ('; '.join(str(ia[k]) for k in ia if k not in ib) or 'none'))
        unmatched, reason = None, 'no prior report for the old files'
        try:
            prior = args.old_report or _prior_report_path(old_doc_hash, old_ledger_hash, old_base)
            if prior:
                unmatched = _edits_no_finding_matched(prior, hunks)
        except (OSError, UnicodeError, InputError) as exc:
            reason = str(exc)
        print(_printable('No prior finding matched (advisory; review every + line all the same): '
              + (f'advisory not computed: {reason}' if unmatched is None else 'none' if not unmatched else '')))
        for u in unmatched or []:
            print(_printable(f'  + {u}'))
    print('Then run `check` on the whole final deliverable: a change can falsify a sentence it did not touch.')
    return 0


def _printable(text):
    """text as the output stream can encode it, with anything else backslash-escaped."""
    enc = getattr(sys.stdout, 'encoding', None) or 'utf-8'
    return text.encode(enc, 'backslashreplace').decode(enc)


def _ask_fields_moved(before, after):
    """(field, before, after) for each ask field whose value differs, as JSON."""
    def show(v):
        return json.dumps(v, sort_keys=True, ensure_ascii=False, default=str)
    if not isinstance(before, dict) or not isinstance(after, dict):
        return [('ask', show(before), show(after))]
    return [(f'ask.{key}', show(before.get(key, None)), show(after.get(key, None)))
            for key in sorted(before.keys() | after.keys())
            if show(before.get(key)) != show(after.get(key))]


def _prior_report_path(old_doc_hash, old_ledger_hash, old_base):
    if not os.path.isdir(old_base):
        return None
    matched, unreadable = [], []
    for name in os.listdir(old_base):
        path = os.path.join(old_base, name)
        if not (m := _ROUND.fullmatch(name)) or not os.path.isfile(path):
            continue
        try:
            if _inspect_prior_report(path, old_doc_hash, old_ledger_hash)[2]:
                matched.append((int(m.group(1)), path))
        except OSError as exc:
            unreadable.append(f'{name}: {exc.strerror or exc}')
    if not matched and unreadable:
        raise OSError('cannot read ' + '; '.join(sorted(unreadable)))
    return max(matched)[1] if matched else None


def _finding_quotes(lines):
    """Text an open finding quotes from the deliverable: a table's "Deliverable says" cell,
    or quoted text in any other line under Wrong, Stale or Unsupported."""
    quotes, current, column = [], None, None
    for line in lines:
        heading = re.match(r'^\s*#{1,3}\s+(.*)$', line)
        if heading:
            current = next((k for k in _OPEN_SECTIONS if heading.group(1).strip().lower().startswith(k)), None)
            column = None
            continue
        if current is None:
            continue
        s = line.strip()
        if s.startswith('|'):
            cells = [c.strip() for c in s.strip('|').split('|')]
            low = [c.lower() for c in cells]
            if 'deliverable says' in low:
                column = low.index('deliverable says')
                continue
            if column is not None and column < len(cells) and not re.fullmatch(r'[\s:|-]+', s):
                quotes.append(cells[column])
                continue
        quotes += re.findall(r'["\N{LEFT DOUBLE QUOTATION MARK}]([^"\N{RIGHT DOUBLE QUOTATION MARK}]+)["\N{RIGHT DOUBLE QUOTATION MARK}]', s)
    return [q for q in quotes if _words(q)]


def _words(text):
    return re.findall(r'[a-z0-9]+', normalize(text).lower())


def _edits_no_finding_matched(report, hunks):
    """+ units that share four words in a row (or a whole short quote) with no open finding of
    the prior report, and neither does the removed unit they most resemble. Paraphrased fixes
    land here too."""
    lines, i, _ = _read_report(report)
    quotes = [_words(q) for q in _finding_quotes(lines[i:])]
    runs = {tuple(q[n:n + 4]) for q in quotes if len(q) >= 4 for n in range(len(q) - 3)}
    short = [' '.join(q) for q in quotes if len(q) < 4]

    def matched(unit):
        w = _words(unit)
        return (any(tuple(w[n:n + 4]) in runs for n in range(len(w) - 3))
                or any(f' {s} ' in f' {" ".join(w)} ' for s in short))
    def source_matched(unit, old_units):
        return any(matched(o) for o in old_units
                   if difflib.SequenceMatcher(None, o, unit, autojunk=False).ratio() >= 0.5)
    return [u for old_units, new_units in hunks for u in new_units
            if not (matched(u) or source_matched(u, old_units))]


# ---------------------------------------------------------------- hash / receipt

def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as fh:
        for block in iter(lambda: fh.read(1 << 16), b''):
            h.update(block)
    return h.hexdigest()


def cmd_hash(args):
    for p in args.files:
        print(f'{sha256(p)}  {p}')
    return 0


_META = re.compile(r'^\s*(artifact-sha256|ledger-sha256|evidence-sha256|verifier|family|verdict)\s*:\s*(.*?)\s*$', re.I)
_OPEN_SECTIONS = ('wrong', 'stale', 'unsupported')


def _open_findings(lines):
    """Lines of real content under the Wrong / Stale / Unsupported headings, including
    their subheadings. A table's first row counts as its header only when a separator
    row follows it."""
    counts, current, level = {}, None, 0
    for n, line in enumerate(lines):
        heading = re.match(r'^\s*(#{1,6})\s*(.*)$', line)
        if heading:
            depth, title = len(heading.group(1)), heading.group(2).strip().lower()
            if current and depth > level:
                counts[current] += 1  # a finding written as a subheading is still a finding
                continue
            current = next((k for k in _OPEN_SECTIONS if title.startswith(k)), None)
            level = depth
            if current:
                counts.setdefault(current, 0)
            continue
        if current is None:
            continue
        s = line.strip()
        if not s or re.fullmatch(r'[-*]?\s*\(?(none|n/a|nothing)\)?\.?', s, re.I):
            continue
        if s.startswith('|') and re.fullmatch(r'\|?[\s:|-]+\|?', s):
            continue
        nxt = lines[n + 1].strip() if n + 1 < len(lines) else ''
        if s.startswith('|') and re.fullmatch(r'\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?', nxt):
            continue  # a header row
        counts[current] += 1
    return counts


_FRAME_FIELDS = ('question', 'measure', 'choices', 'reference', 'answers it')
_FRAME_CLEAR = {'choices': r'ok\b', 'reference': r'(reconciled|bridged|none)\b', 'answers it': r'yes\b'}


def _frame(body):
    """The report's opening Frame: (what it is missing, its field values).

    The first non-blank line after the header must be exactly "## Frame", and the
    section under it must give one value for each of "Question:", "Measure:", "Choices:",
    "Reference:" and "Answers it:", once each (list markers, quote markers and bold allowed; a value in <angle brackets> is
    the template's placeholder). Position decides which heading counts, so an example
    quoted further down can't stand in for it. This shows the Frame names a question and
    a measure, not that they are right: that is the reader's call."""
    rest = [line for line in body if line.strip()]
    if not rest or not re.fullmatch(r'##[ \t]+frame[ \t]*', rest[0], re.I):
        return ['a "## Frame" heading as the first line after the header'], {}
    found = {}
    for line in rest[1:]:
        if line.lstrip().startswith('#'):
            break
        m = re.match(r'^[\s>+-]*(question|measure|choices|reference|answers it)\s*:\s*(.*)$', re.sub(r'[*_]', '', line), re.I)
        if m:
            found.setdefault(m.group(1).lower(), []).append(m.group(2).strip())
    gaps, values = [], {}
    for field in _FRAME_FIELDS:
        got = found.get(field, [])
        if len(got) > 1:
            gaps.append(f'exactly one "{field.capitalize()}:" line (found {len(got)})')
        elif not got or not re.search(r'[^\W\d_]', got[0]) or got[0].startswith('<'):
            gaps.append(f'a "{field.capitalize()}:" line')
        else:
            values[field] = got[0]
    return gaps, values


def _frame_open(frame):
    return [k for k, pattern in _FRAME_CLEAR.items() if not re.match(pattern, frame.get(k, ''), re.I)]


def _read_report(path):
    """(lines, index of the first line after the header, header fields)."""
    with open(path, encoding='utf-8') as fh:
        lines = fh.read().splitlines()
    i = 0
    while i < len(lines) and not lines[i].strip():
        i += 1
    fields: dict[str, list[str]] = {}
    while i < len(lines) and _META.match(lines[i]):
        key, value = _META.match(lines[i]).groups()
        fields.setdefault(key.lower(), []).append(value.strip('`* '))
        i += 1
    return lines, i, fields


_ROUND = re.compile(r'verify-r(\d+)\.md')


def _unfinished(report):
    """A verify-r<N>.md that verify launched but never recorded as cleanly published with these bytes."""
    stem = report[:-len('.md')]
    if not (_ROUND.fullmatch(os.path.basename(report)) and os.path.exists(stem + '.launch')):
        return False
    try:
        return _completion(stem)[0] != sha256(report)
    except OSError:
        return True


def _completion(stem):
    """A report's completion record, which only verify writes: (the sha256 it published, the mode the verifier
    ran in, or None when the record names none). Raises OSError when there is no record."""
    with open(stem + '.complete', encoding='utf-8') as fh:
        lines = fh.read().splitlines()
    mode = next((line.split(':', 1)[1].strip() for line in lines[1:] if line.startswith('mode:')), None)
    return (lines[0].strip() if lines else ''), mode


def _resumed_run(report):
    """Whether verify published this report from a resumed verifier session: its completion record says so,
    or, when that names no mode, its session record does."""
    stem = report[:-len('.md')] if report.endswith('.md') else report
    try:
        mode = _completion(stem)[1]
    except (OSError, UnicodeError):
        mode = None
    if mode:
        return mode == 'resumed'
    try:
        with open(stem + '.session', encoding='utf-8') as fh:
            record = json.load(fh)
    except (OSError, UnicodeError, ValueError):
        return False
    return isinstance(record, dict) and record.get('mode') == 'resumed'


def _open_cross_family_frame(report):
    """The highest-numbered cross-family round (verify-r<k>.md) beside this report, if it
    left the Frame open or is a CLEAR from a resumed session. The current report's own name
    plays no part."""
    folder = os.path.dirname(os.path.abspath(report))
    rounds = sorted(((int(m.group(1)), name) for name in os.listdir(folder)
                     if (m := _ROUND.fullmatch(name)) and not os.path.samefile(os.path.join(folder, name), report)),
                    reverse=True)
    for _, name in rounds:
        if _unfinished(os.path.join(folder, name)):
            continue
        lines, i, fields = _read_report(os.path.join(folder, name))
        if (fields.get('family') or [''])[0].lower() != 'other':
            continue
        gaps, frame = _frame(lines[i:])
        verdict = (fields.get('verdict') or [''])[0].upper()
        resumed = verdict == 'CLEAR' and _resumed_run(os.path.join(folder, name))
        return name if gaps or _frame_open(frame) or resumed else None
    return None


def _parse_evidence_header(fields):
    parsed, malformed = [], []
    for v in fields.get('evidence-sha256', []):
        parts = v.split(None, 1)
        if len(parts) != 2 or not _SHA256_RE.fullmatch(parts[0].lower()) or not parts[1].strip():
            malformed.append(v)
            continue
        parsed.append((parts[0].lower(), parts[1].strip()))
    return parsed, malformed


def _evidence_digests_for(parsed, target_full, base):
    target = _evidence_path(target_full, base)
    return {digest for digest, label in parsed if _evidence_path(label, base) == target}


def _report_artifact_hashes(fields):
    out = set()
    for v in fields.get('artifact-sha256', []):
        parts = v.split()
        if parts and _SHA256_RE.fullmatch(parts[0].lower()):
            out.add(parts[0].lower())
    return out


def _report_ledger_hashes(fields):
    return [v.split()[0].lower() for v in fields.get('ledger-sha256', []) if v.split()]


def _inspect_prior_report(path, old_doc_hash, old_ledger_hash):
    try:
        lines, i, fields = _read_report(path)
    except UnicodeError as exc:
        return None, f'not valid UTF-8 ({exc})', False
    ledger_hashes = _report_ledger_hashes(fields)
    arts = _report_artifact_hashes(fields)
    matches_pair = old_ledger_hash in ledger_hashes and old_doc_hash in arts
    if any(_META.match(line) for line in lines[i:]):
        return None, 'header fields appear outside the top header block', matches_pair
    if len(fields.get('ledger-sha256', [])) != 1 or ledger_hashes != [old_ledger_hash]:
        return None, 'ledger-sha256 does not match --old-ledger', matches_pair
    if old_doc_hash not in arts:
        return None, 'artifact-sha256 does not match the old deliverable', matches_pair
    parsed_ev, bad_ev = _parse_evidence_header(fields)
    if bad_ev:
        return None, f'malformed evidence-sha256 line ({bad_ev[0]!r})', matches_pair
    return parsed_ev, None, True


def _evidence_digest_map(parsed_ev, base):
    by_path: dict[str, set[str]] = {}
    for digest, label in parsed_ev:
        by_path.setdefault(_evidence_path(label, base), set()).add(digest)
    return frozenset((p, frozenset(ds)) for p, ds in by_path.items())


def _find_prior_report(old_doc_hash, old_ledger_hash, old_base):
    if not os.path.isdir(old_base):
        return None, None
    rounds = sorted(
        (int(m.group(1)), name)
        for name in os.listdir(old_base)
        if (m := _ROUND.fullmatch(name))
    )
    matched = []
    for _, name in rounds:
        path = os.path.join(old_base, name)
        try:
            parsed_ev, err, matches_pair = _inspect_prior_report(path, old_doc_hash, old_ledger_hash)
        except OSError:
            continue
        if matches_pair:
            matched.append((name, parsed_ev, err))
    if not matched:
        return None, None
    invalid = [(name, err) for name, _, err in matched if err is not None]
    if invalid:
        names = ', '.join(f'{name} ({err})' for name, err in invalid)
        return None, f'invalid prior report(s): {names}; pass --old-report'
    if len(matched) > 1:
        digest_maps = {_evidence_digest_map(parsed_ev, old_base) for _, parsed_ev, _ in matched}
        if len(digest_maps) > 1:
            names = ', '.join(name for name, _, _ in matched)
            return None, f'ambiguous prior reports ({names}) have differing evidence digests; pass --old-report'
    return matched[-1][1], None


# ---------------------------------------------------------------- rounds

BUDGET = 10
RETRIES = 3
ROUND_LOG = 'verify-rounds.log'
_LOG_LINE = re.compile(r'round (\d+) started (\S+) report (verify-r\d+\.md)( cut)?')
_UNREACHABLE_LINE = re.compile(r'round (\d+) unreachable (\S+)')


def _log_lock(folder):
    try:
        import fcntl
    except ImportError:
        raise InputError('round needs a POSIX file lock (fcntl) to count rounds safely')
    lock = open(os.path.join(folder, ROUND_LOG + '.lock'), 'a', encoding='utf-8')
    fcntl.flock(lock, fcntl.LOCK_EX)
    return lock


def _read_log(path):
    """The rounds `round` has started, in order, and the highest report number it has named:
    ([{'report', 'cut', 'unreachable'}], top)."""
    if not os.path.exists(path):
        return [], 0
    out, total, names = [], 0, set()
    with open(path, encoding='utf-8') as fh:
        for n, line in enumerate(fh, 1):
            if not line.strip():
                continue
            m = _LOG_LINE.fullmatch(line.strip())
            u = _UNREACHABLE_LINE.fullmatch(line.strip())
            if m and int(m.group(1)) == total + 1 and m.group(3) not in names:
                total += 1
                names.add(m.group(3))
                out.append({'report': m.group(3), 'cut': bool(m.group(4)), 'unreachable': False})
            elif u and out and int(u.group(1)) == total and not out[-1]['unreachable']:
                out[-1]['unreachable'] = True
            else:
                raise InputError(f'{path} line {n} is not "round {total + 1} started <time> report <name>"; '
                                 'this file belongs to the round command, so leave it as written')
    return out, max((int(_ROUND.fullmatch(r).group(1)) for r in names), default=0)


def _unreachable_run(window):
    run = 0
    for r in reversed(window):
        if not r['unreachable']:
            break
        run += 1
    return run


_NOT_SENT = ('nothing with figures goes out: post the requester now, with an @-mention and no figure, '
             '"Not sent: blocked by" and what blocks it, and close the deliverable.')


def _mark_unreachable(log, folder, window, total, report):
    if (not window or window[-1]['report'] != report or window[-1]['unreachable']
            or any(os.path.exists(os.path.join(folder, report[:-len('.md')] + s)) for s in _DRAFT_SUFFIXES.values())
            or os.path.exists(os.path.join(folder, report))):
        raise InputError(f'--unreachable {report} marks the last round started, by the report name round gave it, '
                         'before any report for it exists')
    with open(log, 'a', encoding='utf-8') as fh:
        fh.write(f'round {total} unreachable {dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")}\n')
    window[-1]['unreachable'] = True
    tries = _unreachable_run(window)
    if tries > RETRIES:
        print(f'END: the verifier was unreachable {tries} times in a row; {_NOT_SENT}')
        return 1
    print(f'UNREACHABLE round {total} does not count against the budget. Retry silently: post nothing to the '
          'person. Schedule the retry yourself (wait or '
          f'continue_work, {RETRIES - tries + 1} more at most, spread over about an hour) and carry on with other '
          'work. If you can\'t schedule it, ' + _NOT_SENT)
    return 0


def _start_round(args):
    """Start the next round: (exit status, report name, cut, the rounds before it), or (status, None, False,
    the rounds before it) when none starts."""
    if not os.path.isfile(args.ledger):
        raise InputError(f'{args.ledger} does not exist')
    folder = os.path.dirname(os.path.abspath(args.ledger))
    log = os.path.join(folder, ROUND_LOG)
    with _log_lock(folder):
        window, top = _read_log(log)
        total = len(window)
        if args.unreachable is not None:
            return _mark_unreachable(log, folder, window, total, args.unreachable), None, False, window
        if (tries := _unreachable_run(window)) > RETRIES:
            print(f'END: the verifier was unreachable {tries} times in a row; {_NOT_SENT}')
            return 1, None, False, window
        spent = [r for r in window if not r['unreachable']]
        if any(r['cut'] for r in spent):
            print(f'END: the cut round has run; {_NOT_SENT}')
            return 1, None, False, window
        if len(spent) >= BUDGET:
            print(f'END: the budget is spent, {len(spent)} rounds for this deliverable; {_NOT_SENT}')
            return 1, None, False, window
        n = len(spent) + 1
        cut = args.cut or n >= BUDGET or any(r['cut'] for r in window)
        taken = [int(m.group(1)) for name in os.listdir(folder) if (m := _ROUND.fullmatch(name))]
        report = f'verify-r{max([*taken, top]) + 1}.md'
        with open(log, 'a', encoding='utf-8') as fh:
            fh.write(f'round {total + 1} started {dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")} '
                     f'report {report}{" cut" if cut else ""}\n')
    last = window[-1] if window else None
    if last and not last['unreachable'] and not os.path.exists(os.path.join(folder, last['report'])):
        print(f'NOTE no report  {last["report"]} was never written, so that attempt counts (a timeout does). '
              'When the verifier can\'t be reached, run round --unreachable <report> before the next start instead.')
    if cut:
        print(f'ROUND {n} of {BUDGET} is the cut round, and the last. Cut every claim with an open finding and '
              'everything that rests on it, re-run the checks, and give the verifier the cut file and the report '
              f'name {report}. Send only with a receipt, if what is left still answers the request, naming what was '
              'cut. Otherwise ' + _NOT_SENT)
    else:
        print(f'ROUND {n} of {BUDGET}: give the verifier the report name {report}; it never overwrites an existing '
              'report.' + (f' If it doesn\'t end CLEAR, round {BUDGET} is the cut.' if n == BUDGET - 1 else ''))
    print('The round number is for your own log; post nothing about this round to the person.')
    return 0, report, cut, window


def _report_shape(lines, i, fields):
    """Why a report's header can't be read: header fields outside the header block, or a header without
    exactly one of each required field."""
    problems = [f'"{line.strip()[:60]}" is outside the header block at the top of the report'
                for line in lines[i:] if _META.match(line)]
    problems += [f'the header needs exactly one "{key}:" line (found {len(fields.get(key, []))})'
                 for key in ('ledger-sha256', 'verifier', 'family', 'verdict') if len(fields.get(key, [])) != 1]
    return problems


def cmd_round(args):
    return _start_round(args)[0]


def cmd_receipt(args):
    if _DRAFT.search(os.path.basename(args.report)):
        raise InputError(f'{args.report} is a verifier draft from a run that did not finish cleanly; no receipt reads it')
    lines, i, fields = _read_report(args.report)
    f = Findings()
    if _unfinished(args.report):
        f.fail('receipt', f'{os.path.basename(args.report)} came from a verify run with no completion record for '
                   'these bytes: the run did not finish cleanly, or the report changed after it published')
    for problem in _report_shape(lines, i, fields):
        f.fail('receipt', problem)
    arts = {v.split()[0].lower() for v in fields.get('artifact-sha256', []) if v}
    for p in args.deliverables:
        if sha256(p) not in arts:
            f.fail('receipt', f'{p} is not the file that was verified (edited after the check, or never checked)')
    print('Declared identifiers (numbers inside are not read; review them like exemptions): '
          + (', '.join(declared_identifiers(load_json(args.ledger))) or 'none'))
    ledger_hash = (fields.get('ledger-sha256') or [''])[0].split()
    if not ledger_hash or ledger_hash[0].lower() != sha256(args.ledger):
        f.fail('receipt', f'{args.ledger} is not the ledger that was verified')
    ledger = load_json(args.ledger)
    ledger_base = os.path.normpath(os.path.dirname(os.path.abspath(args.ledger)))
    evidence, ev_errors = _ledger_evidence(ledger, ledger_base)
    for err in ev_errors:
        f.fail('receipt', err)
    parsed_ev, bad_ev = _parse_evidence_header(fields)
    for raw in bad_ev:
        f.fail('receipt', f'evidence-sha256 needs "<64-hex sha256>  <path>" (got {raw!r})')
    for sid, field, rel, full in evidence:
        if not os.path.isfile(full):
            f.fail('receipt', f'{rel} ({field} on source {sid}) does not exist')
            continue
        try:
            actual = sha256(full)
        except OSError as exc:
            f.fail('receipt', f'cannot read {rel} ({field} on source {sid}): {exc}')
            continue
        digests = _evidence_digests_for(parsed_ev, full, ledger_base)
        if len(digests) > 1:
            f.fail('receipt', f'conflicting evidence-sha256 lines for {rel} ({field} on source {sid})')
        elif not digests or next(iter(digests)) != actual:
            f.fail('receipt', f'{rel} ({field} on source {sid}) is not the file that was verified '
                              '(edited after the check, or never checked)')
    verdict = (fields.get('verdict') or [''])[0].upper()
    who = (fields.get('verifier') or [''])[0]
    if verdict != 'CLEAR':
        f.fail('receipt', f'verdict is {verdict or "missing"}, not CLEAR')
    if not who:
        f.fail('receipt', 'no verifier named')
    family = (fields.get('family') or [''])[0].lower()
    if family not in ('other', 'same'):
        f.fail('receipt', '"family:" is other or same: whether the verifier is a different model family from the author')
    elif family == 'same' and verdict == 'CLEAR' and (earlier := _open_cross_family_frame(args.report)):
        f.fail('receipt', f'{earlier}, a cross-family round, left the Frame open or is a resumed CLEAR; a '
                          'same-family round can\'t clear it. Send the re-check back to a different model family')
    if verdict == 'CLEAR' and _resumed_run(args.report):
        f.fail('receipt', f'{os.path.basename(args.report)} came from a resumed verifier session, and a resumed '
                          'round can\'t clear: run verify again, and it runs a fresh verifier to confirm')
    gaps, frame = _frame(lines[i:])
    if gaps:
        f.fail('receipt', 'the report must open with its Frame, the question the verifier checked the deliverable '
                          'against; missing: ' + ', '.join(gaps))
    elif verdict == 'CLEAR':
        for field in _frame_open(frame):
            f.fail('receipt', f'CLEAR, but the Frame says "{field.capitalize()}: {frame[field][:40]}": a finding '
                              'is still open')
    open_counts = _open_findings(lines[i:])
    for section in _OPEN_SECTIONS:
        if section not in open_counts:
            f.fail('receipt', f'the report has no "{section.capitalize()}" section')
        elif open_counts[section] and verdict == 'CLEAR':
            f.fail('receipt', f'CLEAR with {open_counts[section]} open item(s) under "{section.capitalize()}"')
    for line in f.fails:
        print(line)
    if f.fails:
        print('RESULT: FAIL: this receipt does not cover these exact files with a clean verdict.')
        return 1
    print(f'RESULT: PASS: verified as-is by {who}. A receipt shows what a verifier wrote, not who wrote it.')
    return 0


# ---------------------------------------------------------------- verify

_SKILL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERIFIER_CONFIG = os.path.join(_SKILL_DIR, 'verifier.json')
VERIFIER_BRIEF = os.path.join(_SKILL_DIR, 'references', 'verifier-brief.md')
POLL_SECONDS = 0.5
KILL_GRACE_SECONDS = 5
_SANDBOXES = ('workspace-write', 'danger-full-access')


CONTAINER_MARKER = '/.dockerenv'


def _in_agent_container():
    """Both signals: NanoClaw sets NANOCLAW_ASSISTANT_NAME on the agent containers it starts, and Docker creates
    /.dockerenv in every container; a host shell that inherits the variable still has no /.dockerenv."""
    return bool(os.environ.get('NANOCLAW_ASSISTANT_NAME')) and os.path.exists(CONTAINER_MARKER)


def _verifier_config():
    import math
    try:
        with open(VERIFIER_CONFIG, encoding='utf-8') as fh:
            cfg = json.load(fh)
    except (OSError, ValueError) as exc:
        raise InputError(f'{VERIFIER_CONFIG} cannot be read: {exc}')
    if not isinstance(cfg, dict):
        raise InputError(f'{VERIFIER_CONFIG} must hold a JSON object')
    effort, model = cfg.get('effort'), cfg.get('model', 'sol')
    tier, deadline = cfg.get('service_tier'), cfg.get('deadline_minutes')
    sandbox = cfg.get('container_sandbox') if _in_agent_container() else cfg.get('sandbox')
    if not isinstance(effort, str) or not effort.strip():
        raise InputError(f'{VERIFIER_CONFIG} needs an "effort" string')
    if not isinstance(model, str) or not model.strip():
        raise InputError(f'{VERIFIER_CONFIG} "model" must be a non-empty string')
    if tier is not None and (not isinstance(tier, str) or not tier.strip()):
        raise InputError(f'{VERIFIER_CONFIG} "service_tier" must be a non-empty string or absent')
    if sandbox not in _SANDBOXES:
        key = 'container_sandbox' if _in_agent_container() else 'sandbox'
        raise InputError(f'{VERIFIER_CONFIG} needs "{key}", one of {", ".join(_SANDBOXES)}')
    if (isinstance(deadline, bool) or not isinstance(deadline, (int, float))
            or not math.isfinite(deadline) or deadline <= 0):
        raise InputError(f'{VERIFIER_CONFIG} needs "deadline_minutes", a positive finite number')
    return {'effort': effort, 'model': model, 'service_tier': tier, 'sandbox': sandbox, 'deadline_minutes': deadline}


def _verification_lines(folder, report, ledger, deliverables, cut, author, changed_sources=()):
    """The "This verification" block: (its lines before the author's notes, its lines after them)."""
    family = 'same' if author == 'openai' else 'other'
    before = ['', '---', '## This verification', '',
              f'Working folder: {folder}',
              f'Deliverables: {", ".join(os.path.abspath(p) for p in deliverables)}. '
              f'Ledger: {os.path.abspath(ledger)}.']
    if cut:
        before.append('This is the cut round: check only that what remains is still true and not misleading.')
    if changed_sources:
        before.append(f'Source files changed since your last report: {", ".join(changed_sources)}. Re-verify '
                      'every claim that rests on them, and every claim derived from those.')
    after = [f'The author is {author}. Write `family: {family}` in your header.',
             f'Write your report to {os.path.join(folder, report)} and to no other report file. '
             'Do not edit the deliverables or the ledger.']
    return before, after


def _verifier_prompt(folder, report, ledger, deliverables, brief, author_notes, cut, author, changed_sources=()):
    before, after = _verification_lines(folder, report, ledger, deliverables, cut, author, changed_sources)
    return brief.rstrip() + '\n' + '\n'.join(before + ['', author_notes, ''] + after) + '\n'


_RECHECK = re.compile(r'^## Re-check rounds[ \t]*$', re.M)
# The whole brief goes again: a resumed session may have compacted away the steps it read in round one.
_RECHECK_LEAD = ("Your full instructions follow for reference; this round is a re-check: follow the 'Re-check "
                 "rounds' section.")


def _recheck_prompt(folder, report, ledger, deliverables, brief, author_notes, changed_sources, author):
    """A resumed verifier's prompt: one line saying this round is a re-check, then all a fresh run gets, with
    the source files changed since its last report."""
    return _RECHECK_LEAD + '\n\n' + _verifier_prompt(folder, report, ledger, deliverables, brief, author_notes, False,
                                                     author, changed_sources)


_ANSI = re.compile(r'\x1b\[[0-9;]*[A-Za-z]')
_SESSION_ID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
_SESSION_LINE = re.compile(r'session id:\s*(' + _SESSION_ID.pattern + r')', re.I)


def _session_id(lines):
    """The session id in codex exec's run header, from the last header before the verifier's first
    shell call, or None (also when that header has none)."""
    found, rules = None, None
    for raw in lines:
        line = _ANSI.sub('', raw).strip()
        # codex-exec.sh reruns an attempt that hit a usage limit before it acted, under a new
        # header; a header printed after a shell call is that command's output (an older log).
        if line == 'exec':
            break
        if line.startswith('OpenAI Codex v'):
            found, rules = None, 0
        elif rules is not None and re.fullmatch(r'-{4,}', line):
            rules = None if rules else 1
        elif rules is not None and (m := _SESSION_LINE.fullmatch(line)):
            found = m.group(1).lower()
    return found


_SOURCE_FILES = ('sql', 'result', 'path', 'code', 'diagnostics')


def _source_hashes(ledger_path):
    """{each file a ledger source names, as the ledger names it: its sha256, or None when it can't be read}."""
    try:
        ledger = load_json(ledger_path)
    except (InputError, OSError):
        return {}
    sources = ledger.get('sources') if isinstance(ledger, dict) else None
    base = os.path.dirname(os.path.abspath(ledger_path))
    out = {}
    for src in sources.values() if isinstance(sources, dict) else ():
        for field in _SOURCE_FILES if isinstance(src, dict) else ():
            value = src.get(field)
            for rel in [value] if isinstance(value, str) else value if isinstance(value, list) else []:
                if _text(rel) and rel not in out:
                    full = _evidence_path(rel, base)
                    try:
                        out[rel] = sha256(full) if os.path.isfile(full) else None
                    except OSError:
                        out[rel] = None
    return out


def _changed_files(before, after):
    return sorted(p for p in set(before) | set(after) if before.get(p) != after.get(p))


def _prior_session(folder, prior):
    """(the session record, None) for a re-check to continue the session of the last round that ran, or
    (None, why it runs fresh); (None, None) when no round has run yet. That round's report must still be the
    bytes its completion record names and read as a report, and the record must have been written for it."""
    ran = [r for r in prior if not r['unreachable']]
    if not ran:
        return None, None
    report = ran[-1]['report']
    stem = os.path.join(folder, report[:-len('.md')])
    name = os.path.basename(stem) + '.session'
    if not os.path.isfile(stem + '.md'):
        return None, f'{report} from the prior round does not exist'
    try:
        complete = _completion(stem)[0]
    except FileNotFoundError:
        return None, f'{report} has no completion record'
    except (OSError, UnicodeError) as exc:
        return None, f'{os.path.basename(stem)}.complete cannot be read ({exc})'
    digest = sha256(stem + '.md')
    if complete != digest:
        return None, f'{report} changed after it was published'
    lines, i, fields = _read_report(stem + '.md')
    if shape := _report_shape(lines, i, fields):
        return None, f'{report} does not read as a report ({shape[0]})'
    if fields['verdict'][0].upper() == 'CLEAR' and _resumed_run(stem + '.md'):
        return None, 'confirming a resumed CLEAR'
    try:
        with open(stem + '.session', encoding='utf-8') as fh:
            record = json.load(fh)
    except FileNotFoundError:
        return None, f'no {name} from the prior round'
    except (OSError, UnicodeError) as exc:
        return None, f'{name} cannot be read ({exc})'
    except ValueError:
        record = None
    if not (isinstance(record, dict) and isinstance(record.get('session'), str)
            and _SESSION_ID.fullmatch(record['session']) and isinstance(record.get('sources'), dict)):
        return None, f'{name} holds no session id'
    if record.get('report_sha256') != digest:
        return None, f'{name} was not written for {report}'
    return {**record, 'report': report}, None


def _proc_table():
    """{pid: (parent pid, start time, process group)} for live, non-zombie processes, from /proc; empty where
    there is no /proc."""
    table = {}
    try:
        names = os.listdir('/proc')
    except OSError:
        return table
    for name in names:
        if not name.isdigit():
            continue
        try:
            with open(f'/proc/{name}/stat', encoding='utf-8', errors='replace') as fh:
                fields = fh.read().rsplit(')', 1)[1].split()
        except (OSError, IndexError):
            continue
        if fields[0] != 'Z':
            table[int(name)] = (int(fields[1]), fields[19], int(fields[2]))
    return table


def _start_time(pid):
    """A process's start time, read just before signalling it, so a reused pid is never signalled."""
    try:
        with open(f'/proc/{pid}/stat', encoding='utf-8', errors='replace') as fh:
            return fh.read().rsplit(')', 1)[1].split()[19]
    except (OSError, IndexError):
        return None


def _descendants(root, table):
    """Every process below root in the table, by parent pid: (pid, start time) pairs."""
    children = {}
    for pid, row in table.items():
        children.setdefault(row[0], []).append(pid)
    out, todo = {}, [root]
    while todo:
        for pid in children.get(todo.pop(), []):
            if pid not in out:
                out[pid] = table[pid][1]
                todo.append(pid)
    return out


def _track(seen, table):
    """Add to seen every descendant of each tracked process that is still the same process (same start time).
    The leader is tracked from launch, so no recycled pid, the leader's included, has its children adopted."""
    for root in [pid for pid, start in seen.items() if (table.get(pid) or (None, None))[1] == start]:
        seen.update(_descendants(root, table))


def _exited(pid):
    """Whether the leader has exited, without reaping it: an unreaped leader keeps its pid, and so its process
    group id, from being reused while cleanup still signals them."""
    try:
        return os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is not None
    except ChildProcessError:
        return True


def _signal_tracked(pid, start, sig):
    """Signal a tracked process through a pidfd, which stays bound to the process it was opened on, so a pid
    reused after the start-time check can't receive it. False when this Python or kernel has no pidfd."""
    import signal
    pidfd_open = getattr(os, 'pidfd_open', None)
    send = getattr(signal, 'pidfd_send_signal', None)
    if pidfd_open is None or send is None:
        return False
    try:
        fd = pidfd_open(pid)
    except ProcessLookupError:
        return True
    except OSError:
        return False
    try:
        if _start_time(pid) == start:
            send(fd, sig)
    except ProcessLookupError:
        pass
    except OSError:
        return False
    finally:
        os.close(fd)
    return True


def _stop(proc, seen):
    """Stop the verifier: its process group (the leader stays unreaped until the end, so the group id is still
    ours) plus every tracked descendant, which catches tool commands Codex starts in their own sessions. Waits
    a bounded time; returns the pids still alive."""
    import signal
    import time

    unsignalled = set()

    def alive():
        table = _proc_table()
        _track(seen, table)
        left = {pid for pid, start in seen.items() if (table.get(pid) or (None, None))[1] == start}
        left |= {pid for pid, row in table.items() if row[2] == proc.pid}
        if not _exited(proc.pid):
            left.add(proc.pid)
        return sorted(left), bool(table)

    for sig in (signal.SIGTERM, signal.SIGKILL):
        left, _ = alive()
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(proc.pid, sig)
        for pid in left:
            if pid in seen and pid != proc.pid and not _signal_tracked(pid, seen[pid], sig):
                unsignalled.add(pid)
        until = time.monotonic() + KILL_GRACE_SECONDS
        while time.monotonic() < until and alive()[0]:
            time.sleep(0.05)
    with contextlib.suppress(subprocess.TimeoutExpired):
        proc.wait(timeout=KILL_GRACE_SECONDS)
    left, visible = alive()
    if proc.returncode is None:
        left = sorted(set(left) | {proc.pid})
    return left, sorted(unsignalled & set(left))


_DRAFT_SUFFIXES = {'fresh': '.draft.md', 'resumed': '.resumed.draft.md'}
_DRAFT = re.compile(r'verify-r\d+(?:\.resumed)?\.draft\.md$')


def _publish(draft, final):
    """Give a finished draft its report name in one step, never replacing a file already there."""
    try:
        os.link(draft, final)
    except OSError as exc:
        raise InputError(f'{os.path.basename(final)} could not be published ({exc}); the draft stays at {draft}, '
                         'which no receipt accepts')
    os.unlink(draft)


def _left(draft):
    return (f' Its unfinished report stays at {os.path.basename(draft)}, which no receipt accepts.'
            if os.path.exists(draft) else '')


def _turn_done(path):
    """codex exec creates the --output-last-message file empty at start and fills it when the turn ends."""
    try:
        return os.path.getsize(path) > 0
    except OSError:
        return False


def _log_tail(path, n=15):
    try:
        with open(path, encoding='utf-8', errors='replace') as fh:
            return fh.read().splitlines()[-n:]
    except OSError:
        return []


def _log_lines(path, offset=0):
    try:
        with open(path, 'rb') as fh:
            fh.seek(offset)
            return fh.read().decode('utf-8', 'replace').splitlines()
    except OSError:
        return []


def cmd_verify(args):
    import signal
    import tempfile
    import time
    for p in [args.ledger, args.notes, *args.deliverables]:
        if not os.path.isfile(p):
            raise InputError(f'{p} does not exist')
    cfg = _verifier_config()
    with open(VERIFIER_BRIEF, encoding='utf-8') as fh:
        brief = fh.read()
    with open(args.notes, encoding='utf-8') as fh:
        author_notes = fh.read().strip()
    folder = os.path.dirname(os.path.abspath(args.ledger))
    code, report, cut, prior = _start_round(argparse.Namespace(ledger=args.ledger, cut=args.cut, unreachable=None))
    if report is None:
        return code
    report_path = os.path.join(folder, report)
    stem = report_path[:-len('.md')]
    log_path = stem + '.log'
    drafts = {mode: stem + suffix for mode, suffix in _DRAFT_SUFFIXES.items()}
    draft_path = drafts['fresh']
    unreachable = (f'If it could not be reached (login, quota, network), run round --unreachable {report}; '
                   'otherwise this start counts against the budget.')
    inputs = {os.path.abspath(p) for p in [args.ledger, args.notes, *args.deliverables]}
    if os.path.realpath(log_path) in {os.path.realpath(p) for p in inputs} or os.path.lexists(log_path) \
            or os.path.lexists(report_path) or any(os.path.lexists(d) for d in drafts.values()) \
            or os.path.lexists(stem + '.launch'):
        print(f'ERROR: {os.path.basename(log_path)} or {report} is already taken; the verifier did not start. {unreachable}')
        return 3
    codex = shutil.which('codex')
    if codex is None:
        print(f'ERROR: no codex on PATH; the verifier did not start. {unreachable}')
        return 3
    codex = os.path.abspath(codex)
    if args.fresh:
        record, why_fresh = None, '--fresh'
    elif cut:
        record, why_fresh = None, 'this is the cut round'
    else:
        record, why_fresh = _prior_session(folder, prior)
    if record and not _RECHECK.search(brief):
        record, why_fresh = None, f'{os.path.basename(VERIFIER_BRIEF)} has no "## Re-check rounds" section'
    session = record['session'] if record else None
    sources_at_launch = _source_hashes(args.ledger)
    changed_sources = _changed_files(record['sources'], sources_at_launch) if record else []
    with open(stem + '.launch', 'x', encoding='utf-8') as fh:
        fh.write(f'{report} started by verify\n')
    work = tempfile.mkdtemp(prefix='verify-')
    prompt_path = os.path.join(work, 'prompt.md')
    model = ['-m', cfg['model'], '-c', f'model_reasoning_effort={cfg["effort"]}']
    if cfg['service_tier']:
        model += ['-c', f'service_tier={cfg["service_tier"]}']

    def attempt(mode, done):
        """(working directory, argv, prompt, the mode line for the log and stdout) of one verifier run."""
        draft = os.path.basename(drafts[mode])
        if mode == 'resumed':
            # exec resume takes no -s or -C: the sandbox goes in as its config key, the folder as the cwd.
            return (folder, [codex, 'exec', 'resume', session, *model, '-c', f'sandbox_mode={cfg["sandbox"]}',
                             '--skip-git-repo-check', '--output-last-message', done, '-'],
                    _recheck_prompt(folder, draft, args.ledger, args.deliverables, brief, author_notes,
                                    changed_sources, args.author_family),
                    f'verifier mode: resumed {session}' + (
                        f'\nsources changed since {record["report"]}, for the verifier to re-check: '
                        + ', '.join(changed_sources) if changed_sources else ''))
        return (None, [codex, 'exec', *model, '-s', cfg['sandbox'], '-C', folder, '--skip-git-repo-check',
                       '--output-last-message', done, '-'],
                _verifier_prompt(folder, draft, args.ledger, args.deliverables, brief, author_notes, cut,
                                 args.author_family),
                'verifier mode: fresh' + (f' ({why_fresh})' if why_fresh else ''))

    cancelled = []
    def on_signal(signum, _frame):
        cancelled.append(signum)
    previous, proc, running, outcome, turn_done, seen = {}, None, None, None, False, {}
    survivors, unsignalled, offset, deadline_at = [], [], 0, None
    mode = 'resumed' if session else 'fresh'
    try:
        for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            previous[s] = signal.signal(s, on_signal)
        while True:
            done_path, draft_path = os.path.join(work, f'last-message-{mode}.txt'), drafts[mode]
            cwd, cmd, prompt_text, mode_line = attempt(mode, done_path)
            with open(prompt_path, 'w', encoding='utf-8') as fh:
                fh.write(prompt_text)
            print(mode_line)
            offset = os.path.getsize(log_path) if proc else 0
            with open(log_path, 'a' if proc else 'x', encoding='utf-8') as log, \
                    open(prompt_path, encoding='utf-8') as prompt:
                log.write(mode_line + '\n')
                log.flush()
                try:
                    proc = running = subprocess.Popen(cmd, stdin=prompt, stdout=log, stderr=subprocess.STDOUT,
                                                      start_new_session=True, cwd=cwd)
                    seen = {proc.pid: _start_time(proc.pid)}
                except OSError as exc:
                    print(f'ERROR: the verifier could not start ({exc}). {unreachable}')
                    return 3
            if deadline_at is None:
                deadline_at = time.monotonic() + cfg['deadline_minutes'] * 60
            outcome = None
            while outcome is None:
                _track(seen, _proc_table())
                turn_done = _turn_done(done_path)
                finished = turn_done or _exited(proc.pid)
                now = time.monotonic()
                if cancelled:
                    outcome = 'cancelled'
                elif now >= deadline_at:
                    outcome = 'timeout'
                elif finished:
                    outcome = 'finished'
                else:
                    time.sleep(max(0.0, min(POLL_SECONDS, deadline_at - now)))
            running = None
            left, missed = _stop(proc, seen)
            survivors += left
            unsignalled += missed
            if mode == 'resumed' and outcome == 'finished' and not turn_done and not os.path.exists(draft_path):
                if left or missed:
                    print('The resumed session ended before its turn did, and its processes were not all stopped, '
                          'so no fresh run starts.')
                    break
                mode, why_fresh = 'fresh', (f'the resumed session ended, status {proc.returncode}, before its turn '
                                            'did; running the full brief')
                continue
            break
    finally:
        if running is not None:
            left, missed = _stop(running, seen)
            survivors += left
            unsignalled += missed
        for s, h in previous.items():
            signal.signal(s, h)
        shutil.rmtree(work, ignore_errors=True)
    if unsignalled:
        print(f'WARNING: verifier tool processes {sorted(set(unsignalled))} outside its process group could not be '
              'signalled through a pidfd (no pidfd support here, or no permission); they may still be running.')
    if survivors:
        print(f'WARNING: verifier processes {sorted(set(survivors))} did not exit after SIGKILL (likely stuck in I/O); '
              'they may still be running.')
    if cancelled:
        print(f'CANCELLED: signal {cancelled[0]} stopped the verifier; not a pass.{_left(draft_path)} {unreachable}')
        return 128 + cancelled[0]
    if outcome == 'timeout':
        print(f'VERDICT: TIMEOUT: the verifier did not finish within {cfg["deadline_minutes"]:g} min and was '
              f'stopped. This is not a pass and the start counts.{_left(draft_path)} Output: {log_path}')
        return 4
    if not turn_done and proc.returncode != 0:
        print(f'ERROR: the verifier failed (status {proc.returncode}) before finishing its turn.{_left(draft_path)} '
              f'Its output is in {log_path}; last lines:')
        print('\n'.join('  ' + line for line in _log_tail(log_path)))
        print(unreachable)
        return 3
    if not os.path.exists(draft_path):
        print(f'ERROR: the verifier finished (status {proc.returncode}) without writing {os.path.basename(draft_path)}. '
              f'Its output is in {log_path}; last lines:')
        print('\n'.join('  ' + line for line in _log_tail(log_path)))
        print(unreachable)
        return 3
    _, _, draft_fields = _read_report(draft_path)
    family = 'same' if args.author_family == 'openai' else 'other'
    if [f.lower() for f in draft_fields.get('family', [])] != [family]:
        raise InputError(f'{os.path.basename(draft_path)} says family {draft_fields.get("family")}, but an '
                         f'{args.author_family} author needs "family: {family}"; the draft stays unpublished')
    _publish(draft_path, report_path)
    with open(stem + '.complete', 'x', encoding='utf-8') as fh:
        fh.write(f'{sha256(report_path)}\nmode: {mode}\n')
    run_lines = _log_lines(log_path, offset)
    sid = _session_id(run_lines) or (session if mode == 'resumed' else None)
    moved = _changed_files(sources_at_launch, _source_hashes(args.ledger))
    unsaved = ('no session id in the run header' if not sid else
               f'source files changed while the verifier ran: {", ".join(moved)}' if moved else None)
    if not unsaved:
        saved = {'session': sid, 'mode': mode, 'report_sha256': sha256(report_path), 'sources': sources_at_launch}
        try:
            with open(stem + '.session', 'x', encoding='utf-8') as fh:
                fh.write(json.dumps(saved, indent=2, sort_keys=True) + '\n')
        except FileExistsError:
            unsaved = 'one is already there, not written by this run'
        except OSError as exc:
            unsaved = str(exc)
    if unsaved:
        print(f'WARNING: {os.path.basename(stem)}.session not saved ({unsaved}); the next round can\'t continue this '
              'verifier session.')
    for line in run_lines[:40]:
        if re.match(r'(model|reasoning effort|service tier|provider):', line.strip(), re.I):
            print('verifier run ' + line.strip())
    _, _, fields = _read_report(report_path)
    verdict = (fields.get('verdict') or ['none'])[0]
    print(f'VERDICT: {verdict} ({report})')
    if mode == 'resumed' and verdict.upper() == 'CLEAR':
        print("a resumed round can't clear; the next verify runs fresh to confirm")
    result = cmd_receipt(argparse.Namespace(report=report_path, ledger=args.ledger, deliverables=args.deliverables))
    return result or (1 if mode == 'resumed' and verdict.upper() == 'CLEAR' else 0)


# ---------------------------------------------------------------- main

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)

    p = sub.add_parser('check', help='account for every number and bind every claim to a source')
    p.add_argument('ledger')
    p.add_argument('deliverables', nargs='+')
    p.add_argument('--stale-days', type=int, default=365)
    p.add_argument('--today', help='YYYY-MM-DD, for reproducible staleness checks')
    p.set_defaults(fn=cmd_check)

    p = sub.add_parser('scaffold', help='print ledger claims for every numeric cell of a result CSV')
    p.add_argument('result')
    p.add_argument('--source', required=True)
    p.add_argument('--key', required=True, help='column(s) that identify a row, comma-separated')
    p.add_argument('--columns', help='comma-separated; default every non-key column')
    p.add_argument('--prefix', default='')
    p.set_defaults(fn=cmd_scaffold)

    p = sub.add_parser('reproduce', help='compare a delivered table with a fresh rerun of its saved query')
    p.add_argument('delivered')
    p.add_argument('rerun')
    p.add_argument('--key', required=True)
    p.add_argument('--rel-tol', default='0')
    p.add_argument('--abs-tol', default='0')
    p.set_defaults(fn=cmd_reproduce)

    p = sub.add_parser('changed', help='list what a fix pass changed, for the re-check')
    p.add_argument('old')
    p.add_argument('new')
    p.add_argument('--old-ledger')
    p.add_argument('--new-ledger')
    p.add_argument('--old-report', help='prior verify-r<N>.md holding baseline evidence-sha256 digests')
    p.set_defaults(fn=cmd_changed)

    p = sub.add_parser('hash', help='sha256 of files, for a verification receipt')
    p.add_argument('files', nargs='+')
    p.set_defaults(fn=cmd_hash)

    p = sub.add_parser('labels', help='list each shown number beside what its source calls it')
    p.add_argument('ledger')
    p.add_argument('deliverables', nargs='+')
    p.set_defaults(fn=cmd_labels)

    p = sub.add_parser('round', help='start the next of ten verifier rounds; the tenth checks a cut')
    p.add_argument('ledger')
    p.add_argument('--cut', action='store_true', help='this round checks a cut and is the last, at any round')
    p.add_argument('--unreachable', metavar='REPORT',
                   help='mark the last round started, by its report name, as never run: the verifier was unreachable')
    p.set_defaults(fn=cmd_round)

    p = sub.add_parser('verify', help='start the next round, run the verifier to its report, and print the receipt')
    p.add_argument('ledger')
    p.add_argument('deliverables', nargs='+')
    p.add_argument('--notes', required=True, help="the author's notes for this round; the brief is added for you")
    p.add_argument('--author-family', required=True, choices=('anthropic', 'openai', 'google', 'other'),
                   help="the model family that wrote the deliverable; the Codex verifier is OpenAI's")
    p.add_argument('--cut', action='store_true', help='this round checks a cut and is the last, at any round')
    p.add_argument('--fresh', action='store_true',
                   help="start a new verifier session instead of continuing the one an earlier round saved")
    p.set_defaults(fn=cmd_verify)

    p = sub.add_parser('receipt', help='confirm a verification report covers these exact files')
    p.add_argument('report')
    p.add_argument('ledger')
    p.add_argument('deliverables', nargs='+')
    p.set_defaults(fn=cmd_receipt)

    args = ap.parse_args(argv)
    try:
        return args.fn(args)
    except InputError as exc:
        print(f'ERROR: {exc}', file=sys.stderr)
        return 2
    except OSError as exc:
        print(f'ERROR: {exc}', file=sys.stderr)
        return 2
    except Exception as exc:  # fail closed: any unexpected input fails the run, never a traceback
        print(f'ERROR: could not run ({type(exc).__name__}: {ascii(str(exc))[:200]})', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
