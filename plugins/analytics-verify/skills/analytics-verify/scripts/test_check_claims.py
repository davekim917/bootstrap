"""Tests for check_claims.py: python3 -B -m unittest discover -s <this dir> -p 'test_*.py'

The replay cases rebuild, with fictional names and figures, the errors found in two real
agent-written deliverables (2026-09-24) and pin down which ones this script catches and which it cannot. A test that asserts
PASS on a wrong deliverable documents a limit that only the independent verifier covers.
"""
import bisect
import contextlib
import csv
import io
import json
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

from decimal import Decimal

sys.dont_write_bytecode = True
import check_claims as cc

DID = 'new-customers-by-year'
ASK = {'deliverable_id': DID,
       'request': 'How many new customers have we had, by year?', 'from': 'the CFO email, 2026-09-22',
       'measure': 'new customer accounts, Online and Studio deduplicated, by calendar year',
       'premise': 'none stated', 'reference': {'none': 'searched: the finance dashboard and the metric wiki'},
       'choices': []}

DELIVERED_CSV = """Year,New Online customers,New Studio customers (first service),"New customers, unique across Online + Studio",Studio service appointments
2013,412,0,412,0
2014,8310,0,8310,0
2015,41276,0,41276,0
2016,63518,41,63547,57
2017,88742,1820,90144,2931
2018,102355,3964,105702,9480
2019,118903,8127,125611,21744
2020,176480,9215,184338,30152
2021,158227,24860,179120,88415
2022,131064,38519,164870,190376
2023,117392,41236,153011,268904
2024,104718,45802,144233,331560
2025,99347,50119,142906,402718
2026 YTD (thru 9/23),71205,36644,102397,318227
Total,1281949,260347,1505877,1664564
"""

# The saved query.sql computed "combined" as Online OR any studio order, so a rerun
# of it could not reproduce the delivered column (Online OR first service).
RERUN_OF_SAVED_QUERY = {'2016': 63561, '2017': 90310, '2018': 105840, '2019': 125702}

# First draft to the CFO, as posted for approval.
DRAFT_V1 = """Hey Sam - numbers thru 9/23 below, full yearly breakdown in the attached csv

New customers
• Online ever: 1.28M
• Studio ever (had a service): 260K
• 36K did both, so unique across Online + Studio is 1.51M
• new by yr, unique across both: 2013 <1K, 2014 8K, 2015 41K, 2016 64K, 2017 90K, 2018 106K, 2019 126K, 2020 184K, 2021 179K, 2022 165K, 2023 153K, 2024 144K, 2025 143K, 2026 YTD 102K

Studio services (completed appointments)
• 1.66M total since the first studio opened in Dec 2016
• by yr: 2017 3K, 2018 9K, 2019 22K, 2020 30K, 2021 88K, 2022 190K, 2023 269K, 2024 332K, 2025 403K, 2026 YTD 318K

couple notes for the all-channel estimate
• counted by customer account, so someone w more than one account counts once per account
• another 91K people bought product at a studio but never had a service. if you want them in, the unique total is 1.57M
"""

# The corrected draft after the independent check.
DRAFT_V2 = """Hey Sam - numbers thru ~5pm PT 9/23 below, full yearly breakdown in the attached csv

New customers (counted by customer account)
• Online ever: 1.28M
• Studio ever (had a service): 260K
• 36K did both, so unique across Online + Studio is 1.51M
• new by yr, unique across both: 2013 <1K, 2014 8K, 2015 41K, 2016 64K, 2017 90K, 2018 106K, 2019 126K, 2020 184K, 2021 179K, 2022 165K, 2023 153K, 2024 144K, 2025 143K, 2026 YTD 102K

Studio services (completed appointments)
• 1.66M total since the first studio opened in Dec 2016
• by yr: 2016 <1K, 2017 3K, 2018 9K, 2019 22K, 2020 30K, 2021 88K, 2022 190K, 2023 269K, 2024 332K, 2025 403K, 2026 YTD 318K

couple notes for the all-channel estimate
• someone w more than one account counts once per account
• another 91K accounts had a studio order but never a service. 23K of those already ordered Online, so adding them brings the unique total to 1.57M (+69K)
"""


FRAME_OK = {
    'question': 'new customers since launch, by year, for the board deck',
    'measure': 'new customer accounts (first completed order), Online and Studio deduplicated, by calendar year',
    'choices': {'status': 'ok', 'detail': 'the request fixes the period and the population'},
    'reference': {'status': 'none', 'detail': 'the finance dashboard has no new-customer count'},
    'answers_it': {'status': 'yes', 'detail': 'every year and both channels'},
    'decision': 'whether the board deck leads with Studio as the growth engine',
    'decision_fit': 'yes',
    'decision_rationale': 'the headline is the deduplicated yearly count the board reads',
}

# A verdict field the test fills in only when verify names the round: the fake verifier and publish()
# put the round number in place of __ROUND__, and "initial" or "changed_line" in place of __BASIS__.
ROUND_SLOT = '__ROUND__'
BASIS_SLOT = '__BASIS__'


def blocking(bid='B1', says='Revenue rose 12%', basis=BASIS_SLOT, category='number', claims=(),
             caveat='Revenue growth for the month could not be verified.', **extra):
    return {'id': bid, 'category': category, 'basis': basis, 'where': 'line 1', 'says': says,
            'actually': 'nine percent', 'evidence': 'q1.csv row 3', 'fix': '"Revenue rose 9%"',
            'claims': list(claims), 'caveat': caveat, **extra}


def verdict_obj(doc_hashes, ledger_hash, *, verdict=None, round_=ROUND_SLOT, family='openai', effort='high',
                items=(), notes=(), frame=None, core_stands='yes', evidence=(), deliverable_id=DID, **extra):
    items = list(items)
    return {'schema': cc.VERDICT_SCHEMA, 'round': round_, 'deliverable_id': deliverable_id,
            'artifacts': [{'path': 'd.md', 'sha256': h} for h in doc_hashes],
            'ledger': {'path': 'claims.json', 'sha256': ledger_hash},
            'evidence': [{'path': path, 'sha256': digest} for path, digest in evidence],
            'verifier': {'family': family, 'model': 'gpt-6.1-sol', 'effort': effort, 'run': 'fresh session'},
            'verdict': verdict or ('CHANGES' if items else 'CLEAR'), 'frame': frame or dict(FRAME_OK),
            'blocking': items, 'notes': list(notes), 'core_stands': core_stands, **extra}


def report_text(obj, prose='The deliverable answers the question; details below.\n'):
    body = json.dumps(obj, indent=1).replace(f'"{ROUND_SLOT}"', ROUND_SLOT)
    return f'# Verification report\n\n{prose}\n```json verdict\n{body}\n```\n'


def fill_round(text, n):
    return text.replace(ROUND_SLOT, str(n)).replace(BASIS_SLOT, 'initial' if n == 1 else 'changed_line')


TEST_CONFIG = {'effort': 'medium', 'min_effort': 'medium', 'model': 'astra', 'family': 'openai', 'service_tier': 'fast',
               'sandbox': 'workspace-write', 'container_sandbox': 'danger-full-access', 'deadline_minutes': 1,
               'deliverable_deadline_minutes': 600, 'max_rounds': 50}
FAMILY_OF = {'other': 'openai', 'same': 'anthropic'}


def run(argv):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = cc.main(argv)
    return code, out.getvalue() + err.getvalue()


class Tmp(unittest.TestCase):
    """A disposable folder per test, with the deliverable logs and verifier.json in a second one, so no test
    reads or writes the real state folder."""

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.aux = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.aux, True)
        self.state = os.path.join(self.aux, 'state')
        for patcher in (mock.patch.dict(os.environ, {cc.STATE_ENV: self.state}),):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.use_config({})

    def tearDown(self):
        shutil.rmtree(self.dir)

    def use_config(self, overrides):
        cfg = {k: v for k, v in {**TEST_CONFIG, **overrides}.items() if v is not None}
        self.cfg = os.path.join(self.aux, 'verifier.json')
        with open(self.cfg, 'w', encoding='utf-8') as fh:
            json.dump(cfg, fh)
        patcher = mock.patch.object(cc, 'VERIFIER_CONFIG', self.cfg)
        patcher.start()
        self.addCleanup(patcher.stop)

    def write(self, name, content):
        if isinstance(content, dict) and 'claims' in content and 'ask' not in content:
            content = {'ask': ASK, **content}  # every ledger needs one; tests of "ask" set it explicitly
        path = os.path.join(self.dir, name)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(content if isinstance(content, str) else json.dumps(content, indent=1))
        return path

    def start_subagent(self, led, docs, family='openai', effort='high', author='anthropic', *extra):
        notes = os.path.join(self.aux, 'notes.md')
        with open(notes, 'w', encoding='utf-8') as fh:
            fh.write('Round notes from the author.')
        return run(['verify', led, *docs, '--notes', notes, '--author-family', author, '--runner', 'subagent',
                    '--verifier-family', FAMILY_OF.get(family, family), '--verifier-model', 'test-model',
                    '--verifier-effort', effort, *extra])

    def publish(self, text, led, docs, family='openai', effort='high', author='anthropic', extra=()):
        """Run one round the way an author does: verify starts a subagent round, the subagent writes its draft,
        verify --collect publishes it. (report path, collect's exit status, its output)."""
        code, out = self.start_subagent(led, docs, family, effort, author, *extra)
        self.assertEqual(code, 5, out)
        n = int(re.search(r'SUBAGENT round (\d+)', out).group(1))
        draft = re.search(r'It writes (verify-r\d+)\.draft\.md', out).group(1)
        folder = os.path.dirname(os.path.abspath(led))
        with open(os.path.join(folder, draft + '.draft.md'), 'w', encoding='utf-8') as fh:
            fh.write(fill_round(text, n))
        code, out = run(['verify', led, *docs, '--collect'])
        return os.path.join(folder, draft + '.md'), code, out


def csv_rows():
    return list(csv.reader(io.StringIO(DELIVERED_CSV)))


def count_ledger(version, svc_2016='anchor', extra_relations=()):
    """The ledger an author following the skill would keep for the CFO draft: every
    cell of the delivered table read from the file, each shown or omitted on purpose."""
    header, *rows = csv_rows()

    def cell(cid, year, col, anchor):
        value = int(next(r for r in rows if r[0] == year)[header.index(col)])
        claim = {'id': cid, 'value': value, 'source': 'q', 'locate': {'where': {'Year': year}, 'column': col}}
        claim.update({'omit': anchor[5:]} if anchor.startswith('omit:') else {'anchors': [anchor]})
        return claim

    unique_col, svc_col = 'New customers, unique across Online + Studio', 'Studio service appointments'
    claims = [
        cell('online_ever', 'Total', 'New Online customers', 'Online ever: 1.28M'),
        cell('studio_ever', 'Total', 'New Studio customers (first service)', 'Studio ever (had a service): 260K'),
        cell('unique_ever', 'Total', unique_col, 'unique across Online + Studio is 1.51M'),
        cell('services_total', 'Total', svc_col, '1.66M total'),
        {'id': 'both_ever', 'value': 36419, 'expr': 'online_ever + studio_ever - unique_ever', 'anchors': ['36K did both']},
        {'id': 'shop_only', 'value': 91437, 'source': 'retail', 'locate': {'json': '[0].STUDIO_NO_SERVICE_ACCOUNTS'},
         'anchors': ['another 91K']},
        {'id': 'shop_only_net', 'value': 68915, 'source': 'retail', 'locate': {'json': '[0].NET_OF_ONLINE'}},
        {'id': 'shop_also_online', 'value': 22522, 'expr': 'shop_only - shop_only_net'},
        {'id': 'unique_with_shop', 'value': 1574792, 'expr': 'unique_ever + shop_only_net', 'anchors': ['unique total is 1.57M']},
        {'id': 'first_studio', 'value': '2016-12-01', 'source': 'q', 'anchors': ['first studio opened in Dec 2016']},
    ]
    if version == 1:
        claims[6]['omit'] = 'not in this draft'
        claims[7]['omit'] = 'not in this draft'
        claims.append({'id': 'cutoff', 'value': '2026-09-23T17:00:00-07:00', 'source': 'q', 'anchors': ['thru 9/23']})
    else:
        claims[6]['anchors'] = ['1.57M (+69K)']
        claims[7]['anchors'] = ['23K of those already ordered Online']
        claims[8]['anchors'] = ['unique total to 1.57M']
        claims.append({'id': 'cutoff', 'value': '2026-09-23T17:00:00-07:00', 'source': 'q', 'anchors': ['thru ~5pm PT 9/23']})
    for row in rows:
        year = row[0]
        if year == 'Total':
            continue
        label = '2026 YTD' if year.startswith('2026') else year
        slug = label.replace(' ', '_').lower()

        def shown(n):
            return '<1K' if n < 1000 else f'{round(n / 1000)}K'

        claims.append(cell(f'new_{slug}', year, unique_col, f'{label} {shown(int(row[3]))}'))
        n_svc = int(row[4])
        if not n_svc:
            claims.append(cell(f'svc_{slug}', year, svc_col, 'omit:no studios before Dec 2016'))
        elif year == '2016':
            claims.append(cell('svc_2016', year, svc_col,
                               'by yr: 2016 <1K' if svc_2016 == 'anchor' else 'omit:rounds to zero, in the CSV'))
        else:
            claims.append(cell(f'svc_{slug}', year, svc_col, f'{label} {shown(n_svc)}'))
    return {
        'sources': {
            'q': {'type': 'query', 'sql': 'query.sql', 'result': 'delivered.csv', 'grain': 'customer account',
                  'as_of': '2026-09-23T17:00:00-07:00'},
            'retail': {'type': 'file', 'path': 'retail.json', 'as_of': '2026-09-24T19:30:00Z'},
        },
        'claims': claims,
        'relations': ['online_ever + studio_ever - both_ever == unique_ever', *extra_relations],
    }


class CustomerCountReplay(Tmp):
    def setUp(self):
        super().setUp()
        self.write('delivered.csv', DELIVERED_CSV)
        self.write('query.sql', 'select 1')
        self.write('retail.json', [{'STUDIO_NO_SERVICE_ACCOUNTS': 91437, 'NET_OF_ONLINE': 68915}])

    def ledger(self, version, **kw):
        return self.write('claims.json', count_ledger(version, **kw))

    def test_v2_passes(self):
        code, out = run(['check', self.ledger(2), self.write('v2.md', DRAFT_V2)])
        self.assertEqual(code, 0, out)

    def test_v1_dropped_2016_services_row_is_caught(self):
        code, out = run(['check', self.ledger(1), self.write('v1.md', DRAFT_V1)])
        self.assertEqual(code, 1)
        self.assertIn('svc_2016: "by yr: 2016 <1K" is not in the deliverable', out)

    def test_v1_additive_sentence_fails_the_relation_it_asserts(self):
        # "another 91K ... the unique total is 1.57M" asserts 1.51M + 91K = 1.57M.
        led = self.ledger(1, svc_2016='omit', extra_relations=['unique_ever + shop_only == unique_with_shop'])
        code, out = run(['check', led, self.write('v1.md', DRAFT_V1)])
        self.assertEqual(code, 1)
        self.assertIn('FAIL relation  unique_ever + shop_only == unique_with_shop', out)

    def test_v1_wording_errors_pass_mechanically(self):
        # "people" for accounts, "thru 9/23" for a 5pm cutoff, and 91K framed as additive
        # are all wording: without a declared relation, only the verifier catches them.
        code, out = run(['check', self.ledger(1, svc_2016='omit'), self.write('v1.md', DRAFT_V1)])
        self.assertEqual(code, 0, out)

    def test_saved_query_that_does_not_reproduce_is_caught(self):
        rows = []
        for parts in csv_rows():
            if parts[0] in RERUN_OF_SAVED_QUERY:
                parts[3] = str(RERUN_OF_SAVED_QUERY[parts[0]])
            rows.append(parts)
        buf = io.StringIO()
        csv.writer(buf).writerows(rows)
        rerun = self.write('rerun.csv', buf.getvalue())
        code, out = run(['reproduce', os.path.join(self.dir, 'delivered.csv'), rerun, '--key', 'Year'])
        self.assertEqual(code, 1)
        self.assertIn("('2016',) New customers, unique across Online + Studio: delivered 63547, rerun 63561", out)

    def test_live_drift_is_reported_not_hidden(self):
        drifted = DELIVERED_CSV.replace('2025,99347,', '2025,99346,')
        rerun = self.write('rerun.csv', drifted)
        code, out = run(['reproduce', os.path.join(self.dir, 'delivered.csv'), rerun, '--key', 'Year'])
        self.assertEqual(code, 1)
        code, out = run(['reproduce', os.path.join(self.dir, 'delivered.csv'), rerun, '--key', 'Year', '--rel-tol', '0.001'])
        self.assertEqual(code, 0)
        self.assertIn('RESULT: PASS WITH DRIFT', out)
        self.assertIn('delivered 99347, rerun 99346 (-1)', out)


class InsightReportReplay(Tmp):
    """Claims from a market insight report and its cross-exam."""

    def ledger(self, claims, exempt=()):
        sources = {
            'census': {'type': 'web', 'url': 'https://example.gov/acs', 'retrieved': '2026-09-24',
                       'effective': '2025-12-11', 'entity': 'Riverton city (ACS 2020-24 B16001)'},
            'cafe': {'type': 'web', 'url': 'https://example.com/cafe', 'retrieved': '2026-09-24',
                      'effective': '2026-07-01', 'entity': 'Cafe Uno, Old Town'},
            'bar': {'type': 'web', 'url': 'https://example.com/bar', 'retrieved': '2026-09-24',
                    'effective': '2026-09-01', 'entity': 'Bar Dos, Harbor Hotel'},
            'mojitos': {'type': 'web', 'url': 'https://example.com/mojitos', 'retrieved': '2026-09-24',
                        'effective': '2026-09-01', 'entity': 'Mojito House, Main St'},
        }
        return self.write('claims.json', {'sources': sources, 'claims': claims, 'exempt': list(exempt)})

    def test_unsourced_number_is_caught(self):
        led = self.ledger([])
        code, out = run(['check', led, self.write('r.md', 'Riverton is more than 70% bilingual.')])
        self.assertEqual(code, 1)
        self.assertIn('FAIL unbound   "70%" is not bound to any claim', out)

    def test_display_that_overstates_the_source_is_caught(self):
        led = self.ledger([{'id': 'riverton_bilingual', 'value': 64.2, 'unit': '%', 'source': 'census',
                            'quote': 'Bilingual: 64.2% of Riverton residents', 'anchors': ['more than 70% bilingual']}])
        code, out = run(['check', led, self.write('r.md', 'Riverton is more than 70% bilingual.')])
        self.assertEqual(code, 1)
        self.assertIn('riverton_bilingual: "more than 70% bilingual" shows 70%; the ledger value is 64.2%', out)

    def test_spelled_out_count_is_checked(self):
        led = self.ledger([{'id': 'bar_rum', 'value': 5, 'source': 'bar', 'quote': 'five of the ten cocktails use rum',
                            'labels': [10], 'anchors': ['Six of the ten cocktails are rum']}])
        code, out = run(['check', led, self.write('r.md', 'Six of the ten cocktails are rum.')])
        self.assertEqual(code, 1)
        self.assertIn('shows Six', out)

    def test_wrong_evidence_passes_mechanically(self):
        # The research notes said 11 (it counted July specials); the menu has 9. A ledger
        # built from the notes agrees with the prose, so only a live re-check catches this.
        led = self.ledger([{'id': 'cafe_rum', 'value': 11, 'source': 'cafe',
                            'quote': '11 rum cocktails on current bar menu', 'anchors': ['11 rum cocktails']}])
        code, out = run(['check', led, self.write('r.md', 'Cafe Uno pours 11 rum cocktails.')])
        self.assertEqual(code, 0, out)

    def test_dropped_qualifier_passes_mechanically(self):
        # "50+ mojitos & drinks" became "50+ mojitos": right number, false sentence.
        led = self.ledger([{'id': 'mojito_count', 'value': 50, 'source': 'mojitos', 'quote': '50+ mojitos & drinks',
                            'anchors': ['50+ mojitos']}])
        code, out = run(['check', led, self.write('r.md', 'The menu lists 50+ mojitos.')])
        self.assertEqual(code, 0, out)

    def test_quote_that_does_not_show_the_value_is_caught(self):
        led = self.ledger([{'id': 'mojito_count', 'value': 13, 'source': 'mojitos', 'quote': '50+ mojitos & drinks',
                            'anchors': ['13 mojito flavors']}])
        code, out = run(['check', led, self.write('r.md', 'The menu lists 13 mojito flavors.')])
        self.assertEqual(code, 1)
        self.assertIn('the quote does not show 13', out)

    def test_fix_pass_additions_are_listed_for_recheck(self):
        old = self.write('old.md', 'Corner Liquors stocks Coconut Cream.')
        new = self.write('new.md', 'Corner Liquors stocks Coconut Cream. It is owner-run, with long weekend hours.')
        code, out = run(['changed', old, new])
        self.assertEqual(code, 0)
        self.assertIn('+ It is owner-run, with long weekend hours.', out)


class Displays(unittest.TestCase):
    def tok(self, text):
        toks = cc.tokenize(cc.normalize(text))[0]
        self.assertEqual(len(toks), 1, toks)
        return toks[0]

    def ok(self, text, value, unit=None, **kw):
        return cc.displays(self.tok(text), cc.dec(value), unit, **kw)

    def test_rounding_to_shown_precision(self):
        self.assertTrue(self.ok('1.23M', 1234567))
        self.assertFalse(self.ok('1.23M', 1250000))
        self.assertTrue(self.ok('$24.99', 24.99, 'USD'))
        self.assertFalse(self.ok('1,000,000,001', 1000000000))

    def test_approximate_words_do_not_loosen(self):
        self.assertFalse(self.ok('about 80%', 76.2, '%'))
        self.assertTrue(self.ok('about 76%', 76.2, '%'))

    def test_comparators(self):
        self.assertTrue(self.ok('<1K', 412))
        self.assertFalse(self.ok('<1K', 1200))
        self.assertTrue(self.ok('50+', 50))
        self.assertFalse(self.ok('more than 50', 50))
        self.assertFalse(self.ok('nearly 30', 30.4))
        self.assertTrue(self.ok('not more than 70%', 64.2, '%'))
        self.assertFalse(self.ok('not more than 80%', 81, '%'))

    def test_percent_needs_a_percent_claim(self):
        self.assertTrue(self.ok('64.2%', 0.642, 'ratio'))
        self.assertFalse(self.ok('64.2%', 64.2))
        self.assertFalse(self.ok('64.2', 64.2, '%'))
        self.assertTrue(self.ok('Six percent', 6, '%'))

    def test_identifiers_are_not_quantities_but_are_reported(self):
        toks, skipped = cc.tokenize(cc.normalize("Q1's combined column, H2 and table B03001"))
        self.assertEqual(toks, [])
        self.assertEqual(skipped, ['Q1', 'H2', 'B03001'])

    def test_full_numeric_forms(self):
        self.assertTrue(self.ok('1e6 units', 1000000))
        self.assertFalse(self.ok('1e6 units', 1))
        self.assertTrue(self.ok('USD1200', 1200))
        self.assertTrue(self.ok('twenty-five customers', 25))
        self.assertEqual(cc.tokenize(cc.normalize('no one ordered a one-off'))[0], [])
        for phrase in ('Two hundred customers', 'One thousand and five', 'One million and one', 'a dozen'):
            self.assertEqual(self.tok(phrase).problem, 'write it in digits', phrase)

    def test_signs_are_kept(self):
        self.assertFalse(self.ok('+7 dollars', -7))
        self.assertFalse(self.ok('fell 6.6%', -6.6, '%'))
        self.assertTrue(self.ok('fell 6.6%', -6.6, '%', magnitude=True))
        self.assertTrue(self.ok('-6.6%', -6.6, '%'))


class Mechanics(Tmp):
    def base(self, claims, sources=None, **extra):
        sources = sources or {'f': {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-24T12:00:00Z'}}
        self.write('t.csv', 'k,v\na,1234567\nb,7\n')
        return self.write('claims.json', {'sources': sources, 'claims': claims, **extra})

    def test_typed_number_from_a_file_is_rejected(self):
        led = self.base([{'id': 'x', 'value': 1234567, 'source': 'f', 'anchors': ['total of 1.23M']}])
        code, out = run(['check', led, self.write('d.md', 'A total of 1.23M.')])
        self.assertEqual(code, 1)
        self.assertIn('must be read from its file', out)

    def test_ledger_value_that_disagrees_with_its_cell(self):
        led = self.base([{'id': 'x', 'value': 1234576, 'source': 'f', 'locate': {'where': {'k': 'a'}, 'column': 'v'},
                          'anchors': ['total of 1.23M']}])
        code, out = run(['check', led, self.write('d.md', 'A total of 1.23M.')])
        self.assertEqual(code, 1)
        self.assertIn('ledger says 1234576 but t.csv says 1234567', out)

    def test_bare_number_anchor_is_rejected(self):
        led = self.base([{'id': 'x', 'value': 7, 'source': 'f', 'locate': {'where': {'k': 'b'}, 'column': 'v'},
                          'anchors': ['7']}])
        code, out = run(['check', led, self.write('d.md', 'We found 7 stores.')])
        self.assertEqual(code, 1)
        self.assertIn('is a bare number', out)

    def test_clean_deliverable_passes_and_says_it_is_mechanical(self):
        led = self.base([{'id': 'x', 'value': 7, 'source': 'f', 'locate': {'where': {'k': 'b'}, 'column': 'v'},
                          'anchors': ['7 stores']}], exempt=['100 Main St'])
        code, out = run(['check', led, self.write('d.md', 'We found 7 stores near 100 Main St.')])
        self.assertEqual(code, 0, out)
        self.assertIn(cc.MECHANICAL_ONLY, out)

    def test_html_is_read_as_rendered_text(self):
        led = self.base([{'id': 'x', 'value': 7, 'source': 'f', 'locate': {'where': {'k': 'b'}, 'column': 'v'},
                          'anchors': ['7 stores']}])
        html = '<html><head><title>Q 99</title></head><body><p>We found <b>7</b> stores.</p></body></html>'
        code, out = run(['check', led, self.write('d.html', html)])
        self.assertEqual(code, 0, out)

    def test_date_anchor_numbers_must_come_from_the_date(self):
        src = {'q': {'type': 'doc', 'ref': 'run log'}}
        led = self.base([{'id': 'cutoff', 'value': '2026-09-23T17:00:00-07:00', 'source': 'q',
                          'anchors': ['thru ~5pm PT 9/24']}], sources=src)
        code, out = run(['check', led, self.write('d.md', 'Numbers thru ~5pm PT 9/24.')])
        self.assertEqual(code, 1)
        self.assertIn('shows 9/24', out)

    def test_undated_web_evidence_is_flagged_stale(self):
        src = {'w': {'type': 'web', 'url': 'https://x.test', 'retrieved': '2026-09-24', 'entity': 'El Patio'}}
        led = self.base([{'id': 'm', 'value': 2, 'source': 'w', 'quote': 'two Dominican-rum mojitos',
                          'anchors': ['two Dominican-rum mojitos']}], sources=src)
        code, out = run(['check', led, self.write('d.md', 'It pours two Dominican-rum mojitos.')])
        self.assertEqual(code, 0, out)
        self.assertIn('WARN stale     w: undated evidence', out)

    def test_every_claim_must_be_shown_or_omitted_with_a_reason(self):
        led = self.base([{'id': 'x', 'value': 7, 'source': 'f', 'locate': {'where': {'k': 'b'}, 'column': 'v'}}])
        code, out = run(['check', led, self.write('d.md', 'Nothing here.')])
        self.assertEqual(code, 1)
        self.assertIn('x: not shown in the deliverable', out)

    def test_scaffold_reads_values_instead_of_typing_them(self):
        self.write('t.csv', 'k,v\na,1234567\nb,7\n')
        code, out = run(['scaffold', os.path.join(self.dir, 't.csv'), '--source', 'f', '--key', 'k'])
        self.assertEqual(code, 0)
        claims = json.loads(out[:out.rindex(']') + 1])
        self.assertEqual(claims[0], {'id': 'v_a', 'value': 1234567, 'source': 'f',
                                     'locate': {'where': {'k': 'a'}, 'column': 'v'}, 'anchors': []})

    def test_receipt_binds_to_exact_bytes(self):
        led = self.base([])
        doc = self.write('d.md', 'final text')
        report, code, out = self.publish(report_text(verdict_obj([cc.sha256(doc)], cc.sha256(led))), led, [doc])
        self.assertEqual(code, 0, out)
        self.assertEqual(run(['receipt', report, led, doc])[0], 0)
        self.write('d.md', 'final text, edited after the check')
        code, out = run(['receipt', report, led, doc])
        self.assertEqual(code, 1)
        self.assertIn('is not the file that was verified', out)

    def test_changed_lists_claims_and_their_dependents(self):
        a = self.write('a.json', {'sources': {}, 'claims': [{'id': 'x', 'value': 1}, {'id': 'y', 'value': 2, 'expr': 'x + 1'}],
                                  'relations': ['y > x']})
        b = self.write('b.json', {'sources': {}, 'claims': [{'id': 'x', 'value': 5}, {'id': 'y', 'value': 2, 'expr': 'x + 1'}],
                                  'relations': ['y > x']})
        d = self.write('d.md', 'same')
        code, out = run(['changed', d, d, '--old-ledger', a, '--new-ledger', b])
        self.assertEqual(code, 0)
        self.assertIn('Claims changed, added or removed: x', out)
        self.assertIn('Claims derived from them: y', out)
        self.assertIn('Relations touching them: y > x', out)

    def test_tables_are_not_checked_as_prose(self):
        led = self.base([])
        code, out = run(['check', led, os.path.join(self.dir, 't.csv')])
        self.assertEqual(code, 2)
        self.assertIn('reproduce', out)



class ReviewRegressions(Tmp):
    """Inputs that passed an earlier version and must not (Codex review, round 1)."""

    SRC = {'f': {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-24T12:00:00Z'},
           'w': {'type': 'web', 'url': 'https://x.test', 'retrieved': '2026-09-24', 'effective': '2026-09-01',
                 'entity': 'Mojito House, Main St'},
           'd': {'type': 'doc', 'ref': 'ops log'}}

    def led(self, claims, **extra):
        self.write('t.csv', 'k,v\na,7\nb,12\nc,15\n')
        return self.write('claims.json', {'sources': self.SRC, 'claims': claims, **extra})

    def cell(self, cid, key, anchor):
        return {'id': cid, 'value': {'a': 7, 'b': 12, 'c': 15}[key], 'source': 'f',
                'locate': {'where': {'k': key}, 'column': 'v'}, 'anchors': [anchor]}

    def check(self, led, text):
        return run(['check', led, self.write('d.md', text)])

    def test_extra_number_inside_an_anchor_is_unbound(self):
        code, out = self.check(self.led([self.cell('x', 'a', '7 stores sold 999 units')]), '7 stores sold 999 units.')
        self.assertEqual(code, 1)
        self.assertIn('"999" sits in the anchor for x but no claim accounts for it', out)

    def test_a_list_marker_after_a_blank_line_is_not_a_number(self):
        led = self.led([self.cell('x', 'a', '7 stores sold out'), self.cell('y', 'b', '12 stores restocked')])
        for marker in ('1.', '1)', '-', '*'):
            text = f'Weekly summary.\n\n{marker} 7 stores sold out.\n{marker} 12 stores restocked.\n'
            code, out = self.check(led, text)
            self.assertEqual(code, 0, f'{marker!r}: {out}')
        code, out = self.check(led, 'Weekly summary.\n\n1. 7 stores sold out.\n\n999 units shipped.\n')
        self.assertEqual(code, 1)
        self.assertIn('"999" is not bound', out)

    def test_a_range_is_two_claims(self):
        one = self.led([self.cell('lo', 'b', 'Range: 12-15 days')])
        self.assertEqual(self.check(one, 'Range: 12-15 days.')[0], 1)
        two = self.led([self.cell('lo', 'b', 'Range: 12-15 days'), self.cell('hi', 'c', 'Range: 12-15 days')])
        code, out = self.check(two, 'Range: 12-15 days.')
        self.assertEqual(code, 0, out)

    def test_text_claims_do_not_silence_numbers(self):
        claim = {'id': 'award', 'value': 'ranked on the list', 'source': 'd', 'anchors': ['#42 on the 50 Best list']}
        self.assertEqual(self.check(self.led([claim]), 'Cafe Uno is #42 on the 50 Best list.')[0], 1)
        claim.update({'quote': 'No. 42, North America 50 Best', 'labels': [42, 50]})
        code, out = self.check(self.led([claim]), 'Cafe Uno is #42 on the 50 Best list.')
        self.assertEqual(code, 0, out)
        claim['labels'] = [42, 51]
        code, out = self.check(self.led([claim]), 'Cafe Uno is #42 on the 50 Best list.')
        self.assertIn("label 51 must appear as a number in this claim's", out)

    def test_a_quoted_bound_does_not_establish_a_larger_value(self):
        claim = {'id': 'm', 'value': 500, 'source': 'w', 'quote': '50+ mojitos & drinks', 'anchors': ['500 drinks']}
        code, out = self.check(self.led([claim]), 'The menu lists 500 drinks.')
        self.assertEqual(code, 1)
        self.assertIn('the quote does not show 500', out)
        claim.update({'value': 50, 'anchors': ['50 drinks']})
        code, out = self.check(self.led([claim]), 'The menu lists 50 drinks.')
        self.assertIn('the source gives only "gte" this value', out)

    def test_derived_claims_need_a_sourced_root(self):
        circle = [{'id': 'a', 'value': 999, 'expr': 'b', 'anchors': ['999 sales']},
                  {'id': 'b', 'value': 999, 'expr': 'a', 'omit': 'intermediate'}]
        code, out = self.check(self.led(circle), '999 sales.')
        self.assertEqual(code, 1)
        self.assertIn('claims derive from each other in a circle', out)
        constant = [{'id': 'a', 'value': 999, 'expr': '999', 'anchors': ['999 sales']}]
        code, out = self.check(self.led(constant), '999 sales.')
        self.assertIn('a bare number needs a source', out)

    def test_glued_currency_code_needs_a_claim(self):
        code, out = self.check(self.led([]), 'Revenue: USD1200.')
        self.assertEqual(code, 1)
        self.assertIn('"1200" is not bound', out)

    def test_dates_are_checked_in_their_roles(self):
        claim = {'id': 'cut', 'value': '2026-09-23', 'source': 'd', 'anchors': ['As of 2026-09-09']}
        code, out = self.check(self.led([claim]), 'As of 2026-09-09.')
        self.assertEqual(code, 1)
        self.assertIn('shows 2026-09-09', out)
        claim = {'id': 'cut', 'value': '2026-09-23T18:00:00-07:00', 'source': 'd', 'anchors': ['thru ~5pm PT 9/23']}
        code, out = self.check(self.led([claim]), 'Numbers thru ~5pm PT 9/23.')
        self.assertIn('shows 5pm', out)

    def test_bare_number_exemption_is_refused(self):
        code, out = self.check(self.led([], exempt=['2026']), 'In 2026 we grew.')
        self.assertIn('"2026" is a bare number', out)
        code, out = self.check(self.led([], exempt=['(555) 555-0100']), 'Call (555) 555-0100.')
        self.assertEqual(code, 0, out)


class ReproduceExactly(Tmp):
    def compare(self, a, b, *flags):
        return run(['reproduce', self.write('a.csv', a), self.write('b.csv', b), '--key', 'id', *flags])

    def test_large_and_float_edge_values_are_not_equal(self):
        for x, y in (('1000000000', '1000000001'), ('9007199254740992', '9007199254740993'),
                     ('50%', '50'), ('inf', '999'), ('$5', '5')):
            code, out = self.compare(f'id,v\nr,{x}\n', f'id,v\nr,{y}\n')
            self.assertEqual(code, 1, (x, y, out))

    def test_formatting_only_difference_is_equal(self):
        code, out = self.compare('id,v\nr,"1,000"\n', 'id,v\nr,1000\n')
        self.assertEqual(code, 0, out)
        self.assertIn('RESULT: PASS:', out)

    def test_duplicate_or_ragged_columns_are_refused(self):
        code, out = self.compare('id,v,v\nx,1,7\n', 'id,v,v\nx,999,7\n')
        self.assertEqual(code, 2)
        self.assertIn('duplicate column', out)
        code, out = self.compare('id,v\nx,1,7\n', 'id,v\nx,1\n')
        self.assertEqual(code, 2)


class ReceiptCase(Tmp):
    def setUp(self):
        super().setUp()
        self.led = self.write('claims.json', {'sources': {}, 'claims': []})
        self.doc = self.write('d.md', 'final text')

    def report(self, verdict=None, doc_hash=None, family='other', **kw):
        return report_text(verdict_obj([doc_hash or cc.sha256(self.doc)], cc.sha256(self.led), verdict=verdict,
                                       family=FAMILY_OF.get(family, family), **kw))

    def receipt(self, text=None, family='other', effort='high', **report_kw):
        """Publish one round's report through verify, then run the receipt on it."""
        text = text if text is not None else self.report(family=family, effort=effort, **report_kw)
        path, _, _ = self.publish(text, self.led, [self.doc], family=family, effort=effort)
        return run(['receipt', path, self.led, self.doc])


class ReceiptParsing(ReceiptCase):
    """The receipt reads one schema-checked JSON verdict block and nothing else in the report."""

    def test_clean_report_passes(self):
        code, out = self.receipt()
        self.assertEqual(code, 0, out)
        self.assertIn('RESULT: PASS: verified as-is by gpt-6.1-sol (openai, high effort)', out)

    def test_quoted_example_cannot_override_the_verdict(self):
        forged = (self.report('CHANGES', items=[blocking()]) + '\nAn example of a clean report:\n\n'
                  + self.report())
        code, out = self.receipt(forged)
        self.assertEqual(code, 1, out)
        self.assertIn('the report has 2 verdict blocks; it holds exactly one', out)
        tilde = self.report().replace('```json verdict', '~~~json verdict')
        code, out = self.receipt(tilde + self.report())
        self.assertEqual(code, 1, out)
        self.assertIn('verdict blocks', out)

    def test_clear_with_open_blocking_fails(self):
        code, out = self.receipt(verdict='CLEAR', items=[blocking()])
        self.assertEqual(code, 1, out)
        self.assertIn('CLEAR with 1 Blocking item(s)', out)

    def test_a_missing_malformed_or_unclosed_block_fails(self):
        whole = self.report()
        for text, why in (('## Frame\nQuestion: q\n', 'the report has no verdict block'),
                          (whole.replace('```json verdict', '``` json verdict'), 'opens with a line that is exactly'),
                          (whole.rstrip().rsplit('```', 1)[0], 'never closed'),
                          (whole.replace('"verdict": "CLEAR"', '"verdict": "CLEAR",'), 'not valid JSON'),
                          (whole.replace('"verdict": "CLEAR"', '"verdict": "CLEAR", "verdict": "CHANGES"'),
                           'repeats the key "verdict"')):
            code, out = self.receipt(text)
            self.assertEqual(code, 1, (why, out))
            self.assertIn(why, out)

    def test_prose_outside_the_block_is_never_read(self):
        prose = ('## Blocking\n| ID | Where | Deliverable says |\n|---|---|---|\n| B9 | line 4 | "12%" |\n'
                 'verdict: CHANGES\n')
        code, out = self.receipt(report_text(verdict_obj([cc.sha256(self.doc)], cc.sha256(self.led)), prose=prose))
        self.assertEqual(code, 0, out)
        hidden = report_text(verdict_obj([cc.sha256(self.doc)], cc.sha256(self.led), items=[blocking()]),
                             prose='## Blocking\nnone\nverdict: CLEAR\n')
        code, out = self.receipt(hidden)
        self.assertEqual(code, 1, out)
        self.assertIn('verdict is CHANGES, not CLEAR', out)


class LedgerCase(Tmp):
    def led(self, claims, sources=None, files=None, **extra):
        for name, body in (files or {}).items():
            self.write(name, body)
        base = {'d': {'type': 'doc', 'ref': 'ops log'},
                'w': {'type': 'web', 'url': 'https://x.test', 'retrieved': '2026-09-24', 'effective': '2026-09-01',
                      'entity': 'Bar X, Riverton'}}
        return self.write('claims.json', {'sources': {**base, **(sources or {})}, 'claims': claims, **extra})

    def check(self, led, text):
        return run(['check', led, self.write('d.md', text)])


class ReviewRegressionsRound2(LedgerCase):
    """Inputs that passed after round 1 and must not (Codex review, round 2)."""

    def test_row_labels_need_a_confirmed_file_row(self):
        claim = {'id': 'x', 'value': 7, 'source': 'd', 'locate': {'where': {'fake': 999}, 'column': 'v'},
                 'anchors': ['7 stores sold 999 units']}
        code, out = self.check(self.led([claim]), '7 stores sold 999 units.')
        self.assertEqual(code, 1)
        self.assertIn('"locate" reads a query or file source', out)
        self.assertIn('"999" sits in the anchor', out)

    def test_bounds_do_not_pass_through_derivation_or_rounding(self):
        a = {'id': 'a', 'value': 50, 'source': 'w', 'quote': '50+ drinks', 'omit': 'intermediate'}
        b = {'id': 'b', 'value': 50, 'expr': 'a', 'anchors': ['Exactly 50 drinks']}
        code, out = self.check(self.led([a, b]), 'Exactly 50 drinks.')
        self.assertIn('which the source gives only as a bound', out)
        c = {'id': 'c', 'value': 50.4, 'source': 'w', 'quote': 'at least 50 drinks', 'anchors': ['at least 50 drinks']}
        code, out = self.check(self.led([c]), 'It has at least 50 drinks.')
        self.assertIn('the value must be that number exactly', out)

    def test_other_bound_forms_are_bounds(self):
        for quote in ('50 or more drinks', 'a minimum of 50 drinks', '50 and up'):
            claim = {'id': 'm', 'value': 50, 'source': 'w', 'quote': quote, 'anchors': ['Exactly 50 drinks']}
            code, out = self.check(self.led([claim]), 'Exactly 50 drinks.')
            self.assertEqual(code, 1, quote)
            self.assertIn('the source gives only "gte" this value', out, quote)

    def test_negated_qualifiers_are_refused(self):
        claim = {'id': 'm', 'value': 60, 'source': 'w', 'quote': '60 drinks', 'anchors': ['not over 50 drinks']}
        code, out = self.check(self.led([claim]), 'It pours not over 50 drinks.')
        self.assertEqual(code, 1)
        self.assertIn('can\'t be read exactly (a negated qualifier', out)

    def test_decimal_lexemes_survive_json_and_expressions(self):
        files = {'s.json': '{"v": 9007199254740993.0}'}
        src = {'j': {'type': 'file', 'path': 's.json', 'as_of': '2026-09-24T00:00:00Z'}}
        claim = {'id': 'x', 'value': 9007199254740992, 'source': 'j', 'locate': {'json': 'v'},
                 'anchors': ['total 9007199254740992']}
        code, out = self.check(self.led([claim], src, files), 'The total 9007199254740992.')
        self.assertIn('ledger says 9007199254740992 but s.json says 9007199254740993.0', out)
        self.assertEqual(cc.evaluate('a + 9007199254740993.0', {'a': cc.dec(0)}), cc.dec('9007199254740993.0'))

    def test_scaffold_keeps_exact_decimals(self):
        self.write('t.csv', 'k,v\na,90071992547409.93\n')
        code, out = run(['scaffold', os.path.join(self.dir, 't.csv'), '--source', 'f', '--key', 'k'])
        self.assertIn('"value": "90071992547409.93"', out)

    def test_percent_cells_need_a_percent_unit(self):
        files = {'t.csv': 'k,v\nchurn,50%\n'}
        src = {'f': {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-24T00:00:00Z'}}
        claim = {'id': 'x', 'value': 50, 'unit': 'ratio', 'source': 'f',
                 'locate': {'where': {'k': 'churn'}, 'column': 'v'}, 'anchors': ['Churn: 5000%']}
        code, out = self.check(self.led([claim], src, files), 'Churn: 5000%.')
        self.assertIn('the cell is a percentage', out)

    def test_three_letter_currency_codes_are_quantities(self):
        for code_ in ('SEK', 'BRL', 'ZAR', 'NOK'):
            code, out = self.check(self.led([]), f'Revenue: {code_}1200.')
            self.assertEqual(code, 1, code_)
            self.assertIn('"1200" is not bound', out)

    def test_explicit_negatives_are_kept(self):
        for text in ('Balance: -\u00a57 dollars', 'Balance: \u2212 7 dollars', 'Balance: -seven dollars'):
            claim = {'id': 'x', 'value': 7, 'source': 'w', 'quote': '7 dollars', 'anchors': [cc.normalize(text)]}
            code, out = self.check(self.led([claim]), text)
            self.assertEqual(code, 1, text)

    def test_iso_and_day_month_dates_are_read(self):
        claim = {'id': 'cut', 'value': '2026-09-23T17:00:00-07:00', 'source': 'd',
                 'anchors': ['As of 2026-09-23T17:00:00-07:00']}
        code, out = self.check(self.led([claim]), 'As of 2026-09-23T17:00:00-07:00.')
        self.assertEqual(code, 0, out)
        claim = {'id': 'day', 'value': '2026-09-23', 'source': 'd', 'anchors': ['on 23 September 2026']}
        code, out = self.check(self.led([claim]), 'Signed on 23 September 2026.')
        self.assertEqual(code, 0, out)


class TablesRound2(Tmp):
    def test_ragged_or_unterminated_rows_are_refused(self):
        good = self.write('a.csv', 'id,v\nx,1\n')
        for bad in ('id,v\nx,1\n,,\n', 'id,v\nx,"1\n'):
            code, out = run(['reproduce', good, self.write('b.csv', bad), '--key', 'id'])
            self.assertEqual(code, 2, bad)

    def test_signed_currency_is_a_unit_change(self):
        code, out = run(['reproduce', self.write('a.csv', 'id,v\nr,+$5\n'), self.write('b.csv', 'id,v\nr,5\n'),
                         '--key', 'id'])
        self.assertEqual(code, 1)


class VerdictSchema(ReceiptCase):
    """Strict schema: required keys, exact types, no unknown keys, enums, non-empty strings, valid IDs."""

    def problems(self, **kw):
        v = verdict_obj([cc.sha256(self.doc)], cc.sha256(self.led), round_=1, **kw)
        return v, cc.verdict_problems(v)

    def test_a_clean_verdict_has_no_problems(self):
        self.assertEqual(self.problems()[1], [])
        self.assertEqual(self.problems(items=[blocking(basis='initial')])[1], [])

    def test_each_rule_names_what_breaks(self):
        v, _ = self.problems()
        cases = []
        for key in ('schema', 'frame', 'notes', 'core_stands'):
            cases.append(({k: x for k, x in v.items() if k != key}, f'verdict needs "{key}"'))
        cases += [({**v, 'extra': 1}, 'unknown key "extra"'),
                  ({**v, 'round': True}, 'verdict.round must be a whole number'),
                  ({**v, 'round': '1'}, 'verdict.round must be a whole number'),
                  ({**v, 'verdict': 'clear'}, 'verdict.verdict must be one of CLEAR, CHANGES'),
                  ({**v, 'deliverable_id': 'x'}, 'deliverable_id'),
                  ({**v, 'artifacts': []}, 'verdict.artifacts must be a non-empty list'),
                  ({**v, 'artifacts': [{'path': 'd.md', 'sha256': 'ABC'}]}, '64 lowercase hex'),
                  ({**v, 'verifier': {**v['verifier'], 'family': 'claude'}}, 'verdict.verifier.family must be one of'),
                  ({**v, 'verifier': {**v['verifier'], 'effort': 'High'}}, 'verdict.verifier.effort must be one of'),
                  ({**v, 'frame': {**v['frame'], 'question': '  '}}, 'verdict.frame.question must be a non-empty'),
                  ({**v, 'frame': {**v['frame'], 'choices': {'status': 'fine', 'detail': 'x'}}},
                   'verdict.frame.choices.status must be one of ok, open'),
                  ({**v, 'notes': [{'id': 'N1', 'where': 'x', 'note': 'y', 'severity': 'low'}]}, 'unknown key "severity"'),
                  ({**v, 'notes': [{'id': 'n1', 'where': 'x', 'note': 'y'}]}, 'must be N1, N2'),
                  ({**v, 'verdict': 'CHANGES', 'blocking': [blocking(basis='initial'), blocking(basis='initial')]},
                   'id B1 is used twice'),
                  ({**v, 'verdict': 'CHANGES', 'blocking': [blocking(bid='X1', basis='initial')]}, 'must be B1, B2'),
                  ({**v, 'verdict': 'CHANGES', 'blocking': [blocking(basis='initial', category='style')]},
                   'category must be one of'),
                  ({**v, 'verdict': 'CHANGES', 'blocking': [blocking(basis='initial', claims=['bad id'])]},
                   'claims must be a list of ledger claim IDs'),
                  ({**v, 'verdict': 'CHANGES', 'blocking': [blocking(basis='initial', claims=['rev\n'])]},
                   'claims must be a list of ledger claim IDs')]
        for bad, why in cases:
            problems = cc.verdict_problems(bad)
            self.assertTrue(any(why in p for p in problems), (why, problems))

    def test_claim_ids_are_checked_against_the_ledger_when_given(self):
        v, _ = self.problems(items=[blocking(basis='initial', claims=['ghost'])])
        self.assertIn('verdict.blocking[0].claims names ghost, not in the ledger', cc.verdict_problems(v, {'real'}))

    def test_the_verdict_subcommand_checks_a_draft(self):
        good = self.write('draft.md', report_text(self.problems()[0]))
        self.assertEqual(run(['verdict', good, '--ledger', self.led])[0], 0)
        v = self.problems()[0]
        bad = self.write('bad.md', report_text({**v, 'deliverable_id': 'another-one'}))
        code, out = run(['verdict', bad, '--ledger', self.led])
        self.assertEqual(code, 1, out)
        self.assertIn(f'verdict.deliverable_id must be "{DID}"', out)


class ReviewRegressionsRound3(LedgerCase):
    """Inputs that passed after round 2 and must not (Codex review, round 3)."""

    def jled(self, value, anchor, **claim_extra):
        files = {'s.json': json.dumps({'v': value})}
        src = {'j': {'type': 'file', 'path': 's.json', 'as_of': '2026-09-24T00:00:00Z'}}
        claim = {'id': 'x', 'value': value, 'source': 'j', 'locate': {'json': 'v'}, 'anchors': [anchor], **claim_extra}
        return self.led([claim], src, files)

    def test_a_sign_after_a_word_is_kept(self):
        code, out = self.check(self.jled(7000000, 'Net income -$7 million'), 'Net income -$7 million.')
        self.assertEqual(code, 1)
        code, out = self.check(self.jled(7000000, 'Revenue - 7 million'), 'Revenue - 7 million.')
        self.assertIn('a detached "+" or "-" after a word', out)

    def test_a_bound_is_repeated_not_rounded(self):
        claim = {'id': 'm', 'value': 1499, 'source': 'w', 'quote': 'at most 1499 accounts', 'anchors': ['At most 1K accounts']}
        code, out = self.check(self.led([claim]), 'At most 1K accounts.')
        self.assertEqual(code, 1)

    def test_detached_qualifiers_are_refused_or_read(self):
        claim = {'id': 'm', 'value': 50, 'source': 'w', 'quote': 'at least USD 50 revenue', 'anchors': ['Exactly USD 50 revenue']}
        self.assertEqual(self.check(self.led([claim]), 'Exactly USD 50 revenue.')[0], 1)
        claim = {'id': 'm', 'value': 50, 'source': 'w', 'quote': '50 accounts or more', 'anchors': ['Exactly 50 accounts']}
        code, out = self.check(self.led([claim]), 'Exactly 50 accounts.')
        self.assertIn('If the source gives a bound, declare it', out)
        claim.update({'bound': '>=', 'anchors': ['at least 50 accounts']})
        code, out = self.check(self.led([claim]), 'It has at least 50 accounts.')
        self.assertEqual(code, 0, out)

    def test_qualifiers_do_not_match_inside_words(self):
        code, out = self.check(self.jled(60000000, 'Turnover $50M'), 'Turnover $50M.')
        self.assertEqual(code, 1)

    def test_iso_seconds_are_checked(self):
        claim = {'id': 'cut', 'value': '2026-09-23T17:00:00-07:00', 'source': 'd',
                 'anchors': ['As of 2026-09-23T17:00:59-07:00']}
        code, out = self.check(self.led([claim]), 'As of 2026-09-23T17:00:59-07:00.')
        self.assertEqual(code, 1)

    def test_approximate_cutoff_warns(self):
        claim = {'id': 'cut', 'value': '2026-09-23T17:00:00-07:00', 'source': 'd', 'anchors': ['thru ~5pm PT 9/23']}
        code, out = self.check(self.led([claim]), 'Numbers thru ~5pm PT 9/23.')
        self.assertEqual(code, 0, out)
        self.assertIn('gives an approximate time', out)
        self.assertIn('resting on a doc source', out)



class DeclaredIdentifiers(LedgerCase):
    """Identifiers are declared in the ledger, never guessed: only exact declared strings are
    masked, and every other number is read as before."""

    def claim(self):
        return {'id': 's', 'value': 7, 'source': 'd', 'anchors': ['7 stores']}

    def test_declared_short_hash_and_session_id_are_masked(self):
        led = self.led([self.claim()], identifiers=['9f4b80e', 'sess-4170001-xk'])
        code, out = self.check(led, 'Commit 9f4b80e (session sess-4170001-xk) opened 7 stores.')
        self.assertEqual(code, 0, out)
        self.assertTrue(out.startswith("Declared identifiers (numbers inside are not read; review them like exemptions): "
                                       "'9f4b80e', 'sess-4170001-xk'"), out)

    def test_an_undeclared_hash_is_still_read(self):
        code, out = self.check(self.led([self.claim()]), 'Commit 9f4b80e opened 7 stores.')
        self.assertEqual(code, 1)
        self.assertIn('"9" is not bound', out)
        self.assertIn('"9f4b80e" looks like an identifier: if it is one, add it to "identifiers"', out)

    def test_a_suffixed_figure_in_a_code_span_is_still_read(self):
        for text in ('GDP was $`117000b` in 7 stores.', 'Build `117000b` shipped. GDP was `117000b USD` in 7 stores.',
                     'Build `117000b` shipped. GDP was **117000**`b` in 7 stores.'):
            with self.subTest(text):
                code, out = self.check(self.led([self.claim()]), text)
                self.assertEqual(code, 1)
                self.assertIn('"117000b" is not bound', out)

    def test_no_identifier_hint_for_a_number(self):
        code, out = self.check(self.led([self.claim()]), 'Quoted 1e00003 per share; 7 stores.')
        self.assertEqual(code, 1)
        self.assertIn('"1e00003" is not bound', out)
        self.assertNotIn('looks like an identifier', out)

    def test_the_identifier_note_counts_what_it_leaves_out(self):
        text = ' '.join(f'{i:02d}' + 'a' * 38 for i in range(14)) + ' opened 7 stores.'
        code, out = self.check(self.led([self.claim()]), text)
        self.assertEqual(code, 0, out)
        self.assertIn('11' + 'a' * 38 + ', and 2 more', out)

    def test_only_whole_occurrences_are_masked(self):
        led = self.led([self.claim()], identifiers=['9f4b80e'])
        code, out = self.check(led, 'Commit 9f4b80e1 opened 7 stores.')
        self.assertEqual(code, 1)
        self.assertIn('not bound', out)

    def test_too_short_or_letterless_declarations_are_refused(self):
        for ident in ('2025', '1,234', '12345678', 'abc12', 7, '7 stores', '(job-1234)', 'job-1234-', '1e10000',
                      'job-1234' + chr(0xD800), 'job/1234x'):
            code, out = self.check(self.led([self.claim()], identifiers=[ident]), 'Opened 7 stores in 2025.')
            self.assertEqual(code, 1, ident)
            self.assertIn('is not an identifier', out, ident)

    def test_only_contained_declarations_are_refused(self):
        led = self.led([self.claim()], identifiers=['alpha-1-beta', 'beta-2-gamma'])
        code, out = self.check(led, 'Run alpha-1-beta-2-gamma opened 7 stores.')
        self.assertEqual(code, 1)
        self.assertNotIn('hold one another', out)  # a shared edge is allowed: neither matches there
        self.assertIn('"1" is not bound', out)
        led = self.led([self.claim()], identifiers=['job-1234x', 'job-1234x'])
        self.assertIn('hold one another', self.check(led, '7 stores')[1])
        led = self.led([self.claim()], identifiers=['1234abc5', '5678def9'])
        code, out = self.check(led, 'Runs 1234abc5 and 5678def9 opened 7 stores.')
        self.assertEqual(code, 0, out)

    def test_a_declared_figure_is_shown_to_the_verifier(self):
        led = self.led([self.claim()], identifiers=['FY2024-revenue-12M'])
        code, out = self.check(led, 'See FY2024-revenue-12M: 7 stores.')
        self.assertEqual(code, 0, out)
        self.assertIn("'FY2024-revenue-12M'", out.splitlines()[0])

    def test_boundaries_are_unicode_and_never_flip_a_sign(self):
        led = self.led([self.claim()], identifiers=['batch-12x'])
        self.assertEqual(self.check(led, 'In ' + chr(0xE9) + 'batch-12x 7 stores.')[0], 1)
        led = self.led([{'id': 's', 'value': 7, 'source': 'd', 'anchors': ['job-1234x-7 stores']}], identifiers=['job-1234x'])
        code, out = self.check(led, 'Run job-1234x-7 stores.')
        self.assertEqual(code, 1, out)

    def test_numbers_are_read_exactly_as_before(self):
        def texts(text):
            return [t.text for t in cc.tokenize(cc.normalize(text))[0]]
        for text, nums in (('2025dec31bce', ['2025']), ('Area-100000-200000m2', ['100000', '200000m']),
                           ('2023-Q1 and 2024-25', ['2023', '2024', '25']), ('1.5e6, 1,234, 12.5%', ['1.5e6', '1,234', '12.5%']),
                           ('$1.2M and USD 300k', ['1.2M', '300k']), ('3rd and **42** (17).', ['3', '42', '17'])):
            self.assertEqual(texts(text), nums, text)


class IdentifierShapes(unittest.TestCase):
    """Only a canonical hash or UUID shape is skipped without a declaration; every other
    mixed token reads as on 1.6.1, and 10x20 is two plain numbers."""

    @staticmethod
    def read(text):
        toks, skipped = cc.tokenize(cc.normalize(text))
        return [(t.text, t.value, bool(t.problem)) for t in toks], skipped

    def test_canonical_shapes_are_skipped_whole(self):
        for text, ident in (('4606b9e8c1d2a7f3e5b9c0d1e2f3a4b5c6d7e8f9', '4606b9e8c1d2a7f3e5b9c0d1e2f3a4b5c6d7e8f9'), ('4606b9e8c1d2a7f3e5b9c0d1e2f3a4b5c6d7e8f90123456789abcdef01234567', '4606b9e8c1d2a7f3e5b9c0d1e2f3a4b5c6d7e8f90123456789abcdef01234567'),
                            ('123e4567-e89b-12d3-a456-426614174000', '123e4567-e89b-12d3-a456-426614174000'),
                            ('report-01b2c3d4-0000-4a1b-8c9d-000000000123.csv', '01b2c3d4-0000-4a1b-8c9d-000000000123')):
            with self.subTest(text):
                self.assertEqual(self.read(text), ([], [ident]))

    def test_other_mixed_tokens_read_as_before(self):
        D = Decimal
        for text, toks in (('2h30min', [('2', D(2), False)]),
                           (chr(0x20AC) + '45bn' + chr(0xB9) + chr(0xB2), [('45bn', D('45e9'), False)]),
                           ('10cmx20cm', [('10', D(10), False)]),
                           ('2025Dec31', [('2025', D(2025), False)]), ('2025dec31bce', [('2025', D(2025), False)]),
                           ('2025Q1E', [('2025', D(2025), False)]),
                           ('(1e3cc)', [('1e3', D(1000), False)]), ('1E3cd', [('1E3', D(1000), False)]),
                           ('10-20percent' + chr(0xB9), [('10', D(10), False), ('20', D(20), False)]),
                           ('Build 9f4b80e83b2 shipped', [('9', D(9), False)]),
                           ('Quoted @1e00003 per share', [('1e00003', D(1000), False)]),
                           ('Commit 9f4b80e83b2 shipped', [('9', D(9), False)]),
                           ('Output @2e003cc per cycle', [('2e003', D(2000), False)]),
                           ('Orders filled @12345b' + chr(0xB9), [('12345b', D('12345e9'), False)]),
                           ('Input mask `0x10`', [('0', D(0), False)]),
                           ('Commit EUR100000 to the reserve', [('100000', D(100000), False)]),
                           ('Rate @123456e-7%', [('123456e-7%', D('0.0123456'), False)]),
                           ('Rate 01b2c3d4-0000-4a1b-8c9d-000000000000' + chr(0x667) + '%',
                            [('01b', D('1e9'), False), ('0000', D(0), False), ('4', D(4), False), ('8', D(8), False),
                             ('000000000000' + chr(0x667) + '%', D(7), False)]),
                           ('12345678-1234-5678-9012-123456789012.50',
                            [('12345678', D(12345678), False), ('1234', D(1234), False), ('5678', D(5678), False),
                             ('9012', D(9012), False), ('123456789012.50', D('123456789012.50'), False)]),
                           ('123e4567-e89b-12d3-a456-426614174000.5',
                            [('123e4567', None, True), ('12', D(12), False), ('426614174000.5', D('426614174000.5'), False)])):
            with self.subTest(text):
                self.assertEqual(self.read(text)[0], toks)

    def test_a_hyphen_after_an_identifier_is_not_a_sign(self):
        toks = cc.tokenize(cc.normalize('Build 01b2c3d4-0000-4a1b-8c9d-000000000123-7 stores'))[0]
        self.assertEqual((toks[-1].text, toks[-1].value, toks[-1].sign), ('7', Decimal(7), ''))

    def test_dimensions_are_plain_numbers(self):
        D = Decimal
        for text, toks in (('a 10x20 grid', [('10', D(10), False), ('20', D(20), False)]),
                           ('1920x1080', [('1920', D(1920), False), ('1080', D(1080), False)]),
                           ('2.5x3', [('2.5', D('2.5'), False), ('3', D(3), False)]),
                           ('10x20mm', [('10', D(10), False), ('20mm', D(20), False)]),
                           ('10x20 million and two', [('10', D(10), False), ('20', D(20), False),
                                                      ('million and two', None, True)])):
            with self.subTest(text):
                self.assertEqual(self.read(text)[0], toks)

    def test_suffixes_keep_their_numbers(self):
        D = Decimal
        for text, toks in (('1.5e6', [('1.5e6', D('1.5e6'), False)]), ('1,234', [('1,234', D(1234), False)]),
                           ('12.5%', [('12.5%', D('12.5'), False)]), ('-3.2', [('3.2', D('3.2'), False)]),
                           ('$4.5M', [('4.5M', D('4.5e6'), False)]),
                           ('3x and 2.5x', [('3', D(3), False), ('2.5', D('2.5'), False)]),
                           ('2023-Q1', [('2023', D(2023), False)]), ('4606b', [('4606b', D('4606e9'), False)]),
                           ('4K', [('4K', D(4000), False)]), ('Q1 2024, H1, FY24', [('2024', D(2024), False)]),
                           ('2nd', [('2', D(2), False)])):
            with self.subTest(text):
                self.assertEqual(self.read(text)[0], toks)


class MalformedNumbers(LedgerCase):
    """A number that can't be represented, or is out of range once scaled, is a problem token
    that satisfies nothing, and no input reaches a traceback."""

    def test_out_of_range_numbers_are_problems_without_a_value(self):
        for text in ('9e99999999', '1e-1000027', '1e999999999999999999999999999', '9e100', '1e100B', '-9e999999'):
            toks = cc.tokenize(cc.normalize(text))[0]
            self.assertEqual(len(toks), 1, text)
            self.assertIsNotNone(toks[0].problem, text)
            self.assertIsNone(toks[0].value, text)
        self.assertIsNone(cc.tokenize('1e-101B')[0][0].problem)
        self.assertEqual(cc._number_labels('9e99999999'), set())

    def test_fuzzed_numbers_never_raise(self):
        rng = random.Random(286)
        parts = ['9', '0', '1', '.', ',', 'e', 'E', '-', '+', 'B', 'k', '%', '$', ' ', 'e99999999', 'e-99999999',
                 '9' * 30, 'e' + '9' * 30]
        for _ in range(3000):
            text = ''.join(rng.choice(parts) for _ in range(rng.randint(1, 8)))
            toks = cc.tokenize(cc.normalize(text))[0]
            for t in toks:
                for value in (Decimal('9e999999999999999999'), Decimal('-9e999999'), Decimal(7)):
                    for unit in (None, 'ratio', '%'):
                        cc.displays(t, value, unit, magnitude=True)

    def test_a_problem_token_does_not_satisfy_a_declared_bound(self):
        claim = {'id': 'r', 'value': 0.07, 'unit': 'ratio', 'source': 'w', 'quote': '9e101 rows', 'bound': '>=',
                 'anchors': ['at least 7% of stores']}
        code, out = self.check(self.led([claim]), 'at least 7% of stores')
        self.assertEqual(code, 1, out)

    def test_an_exemption_cannot_hide_an_unreadable_number(self):
        led = self.led([], exempt=['Phase 9e101'])
        code, out = self.check(led, 'Phase 9e101 started.')
        self.assertEqual(code, 1)
        self.assertIn('unclear', out)

    def test_the_range_is_checked_on_the_exact_value(self):
        for text in ('9.999999999999999999999999999999e-101', '9.999999999999999999999999999999e99',
                     '9.999999999999999999999999999999e96k'):
            self.assertIsNotNone(cc.tokenize(text)[0][0].problem, text)
        for text in ('1e-100', '9.99e99', '1e-103k'):
            self.assertIsNone(cc.tokenize(text)[0][0].problem, text)

    def test_a_negated_qualifier_cannot_back_a_declared_bound(self):
        claim = {'id': 'm', 'value': 50, 'source': 'w', 'quote': 'not over 50 stores', 'bound': '>=',
                 'anchors': ['at least 50 stores']}
        self.assertEqual(self.check(self.led([claim]), 'It has at least 50 stores.')[0], 1)
        claim['quote'] = 'not over - 50 stores'
        self.assertEqual(self.check(self.led([claim]), 'It has at least 50 stores.')[0], 1)
        self.assertTrue(cc.tokenize(cc.normalize('not over - 50 stores'))[0][0].problem.startswith(cc.NEGATED))

    def test_malformed_ledgers_fail_closed_without_a_traceback(self):
        for claim in ({'id': 'u', 'value': 7, 'unit': 7, 'source': 'd', 'anchors': ['7 stores']},
                      {'id': 'l', 'value': 7, 'source': 'w', 'quote': '7 stores', 'labels': 7, 'anchors': ['7 stores']}):
            code, out = self.check(self.led([claim]), '7 stores')
            self.assertEqual(code, 1, out)
            self.assertNotIn('Traceback', out)
        led = self.write('huge.json', '9e999999999999999999999999999')
        code, out = run(['check', led, self.write('d.md', '7 stores')])
        self.assertEqual(code, 2, out)
        self.assertNotIn('Traceback', out)
        seven = {'id': 's', 'value': 7, 'source': 'd', 'anchors': ['7 stores']}
        old = self.led([seven])
        new = self.write('new.json', {'sources': {'d': {'type': 'doc', 'ref': 'x'}}, 'claims': [seven], 'identifiers': 7})
        code, out = run(['changed', self.write('a.md', '7 stores'), self.write('b.md', '7 stores'),
                         '--old-ledger', old, '--new-ledger', new])
        self.assertEqual(code, 2, out)
        self.assertNotIn('Traceback', out)

    def test_a_huge_ledger_ratio_does_not_raise(self):
        claim = {'id': 'r', 'value': '9e999999999999999999', 'unit': 'ratio', 'source': 'd', 'anchors': ['7% of stores']}
        code, out = self.check(self.led([claim]), '7% of stores')
        self.assertEqual(code, 1, out)


class ReviewRegressionsRound4(LedgerCase):
    """Inputs that passed after round 3 and must not (Codex review, round 4)."""

    def test_a_sign_after_a_currency_symbol_is_kept(self):
        files = {'s.json': '{"v": 7000000}'}
        src = {'j': {'type': 'file', 'path': 's.json', 'as_of': '2026-09-24T00:00:00Z'}}
        claim = {'id': 'x', 'value': 7000000, 'source': 'j', 'locate': {'json': 'v'}, 'anchors': ['Net income $-7 million']}
        code, out = self.check(self.led([claim], src, files), 'Net income $-7 million.')
        self.assertEqual(code, 1)

    def test_every_qualifier_in_the_clause_counts(self):
        for quote in ('more than US$50 revenue', '50 accounts or over', 'up to about 50 accounts'):
            claim = {'id': 'm', 'value': 50, 'source': 'w', 'quote': quote, 'anchors': ['Exactly 50 accounts']}
            code, out = self.check(self.led([claim]), 'Exactly 50 accounts.')
            self.assertEqual(code, 1, quote)
        for text in ('50 accounts or over', 'up to about 50 accounts'):
            self.assertIsNotNone(cc.tokenize(cc.normalize(text))[0][0].problem, text)

    def test_ordinary_wording_is_not_a_qualifier(self):
        for text in ('over the last 12 months', '2013 <1K, 2014 8K', 'at least 50 of the 70 accounts'):
            self.assertFalse([t for t in cc.tokenize(cc.normalize(text))[0] if t.problem], text)

    def test_a_declared_bound_cannot_contradict_the_quote(self):
        claim = {'id': 'm', 'value': 50, 'source': 'w', 'quote': 'at most 50 accounts', 'bound': '>=',
                 'anchors': ['at least 50 accounts']}
        code, out = self.check(self.led([claim]), 'It has at least 50 accounts.')
        self.assertIn('"bound" says >= but the quote says', out)
        claim.update({'quote': '50 accounts', 'bound': '>='})
        code, out = self.check(self.led([claim]), 'It has at least 50 accounts.')
        self.assertIn('the quote shows 50 exactly; drop "bound"', out)



class ReviewRegressionsRound5(LedgerCase):
    """Inputs that passed after round 4 and must not, and correct sentences it refused
    (Codex review, round 5)."""

    def test_leftover_bound_wording_anywhere_in_the_sentence(self):
        for quote in ('up to a total of about 50 accounts', '50 active enterprise customer accounts or more',
                      'up to approx. 50 accounts'):
            claim = {'id': 'm', 'value': 50, 'source': 'w', 'quote': quote, 'anchors': ['Exactly 50 accounts']}
            code, out = self.check(self.led([claim]), 'Exactly 50 accounts.')
            self.assertEqual(code, 1, quote)
            self.assertIn('attached to no number', out, quote)

    def test_ordinary_wording_still_reads(self):
        for text in ('We surveyed 50 customers about onboarding', 'Revenue rose from USD 50 to about USD 70',
                     'over the last 12 months', 'at least 50 of the 70 accounts', '2013 <1K, 2014 8K'):
            self.assertFalse([t for t in cc.tokenize(cc.normalize(text))[0] if t.problem], text)

    def test_a_bullet_or_paragraph_ends_the_sentence(self):
        toks = cc.tokenize(cc.normalize('- 50 accounts\n- up to 70 more planned'))[0]
        self.assertEqual([(t.text, t.op, t.problem) for t in toks], [('50', 'eq', None), ('70', 'lte', None)])



class ParenthesesReadAsWritten(LedgerCase):
    """A number in parentheses reads as written. The guard against a loss shown unsigned is
    the ledger's sign: a negative value needs a signed display or "magnitude": true."""

    def test_a_negative_ledger_value_fails_an_unsigned_display(self):
        claim = {'id': 'ni', 'value': -50, 'source': 'w', 'quote': 'net income: -$50', 'anchors': ['Net income was ($50)']}
        code, out = self.check(self.led([claim]), 'Net income was ($50).')
        self.assertEqual(code, 1)
        self.assertIn('ni: "Net income was ($50)" shows 50; the ledger value is -50', out)
        claim['magnitude'] = True
        code, out = self.check(self.led([claim]), 'Net income was ($50).')
        self.assertEqual(code, 0, out)

    def test_a_wrong_positive_ledger_passes_mechanically(self):
        # The source says -$50 and the ledger says 50: only the verifier catches this.
        claim = {'id': 'ni', 'value': 50, 'source': 'w', 'quote': 'net income: $50', 'anchors': ['Net income was ($50)']}
        code, out = self.check(self.led([claim]), 'Net income was ($50).')
        self.assertEqual(code, 0, out)

    def test_parenthesized_numbers_read_normally(self):
        for text, value in (('41,380 of 64,452 (64.2%)', Decimal('64.2')), ('the unique total (+69K)', Decimal(69000)),
                            ('a loss (-$50)', Decimal(50)), ('Net income was ($50).', Decimal(50)),
                            ('Revenue reported in USD. (2024) was a good year.', Decimal(2024))):
            tok = cc.tokenize(cc.normalize(text))[0][-1]
            self.assertIsNone(tok.problem, text)
            self.assertEqual(tok.value, value, text)


class ReviewRegressionsPr28(LedgerCase):
    """Codex review of the published PR, round 1."""

    def query_led(self, as_of):
        src = {'q': {'type': 'query', 'sql': 'q.sql', 'result': 't.csv', 'as_of': as_of, 'grain': 'account'}}
        return self.led([], sources=src, files={'q.sql': 'select 1', 't.csv': 'k,v\na,1\n'})

    def test_a_malformed_query_cutoff_fails(self):
        for as_of in ('not-a-dateT99:99+99:99', '2026-09-23T25:00:00Z', '2026-09-23T17:00:00-07:00 or so'):
            code, out = self.check(self.query_led(as_of), 'Nothing here.')
            self.assertEqual(code, 1, as_of)
            self.assertIn('is not an ISO date or datetime', out, as_of)

    def test_valid_cutoffs_pass_or_warn_as_documented(self):
        for as_of in ('2026-09-23T17:00:00-07:00', '2026-09-24T00:30:00Z'):
            code, out = self.check(self.query_led(as_of), 'Nothing here.')
            self.assertEqual(code, 0, out)
            self.assertNotIn('as_of', out)
        for as_of in ('2026-09-23', '2026-09-23T17:00:00'):
            code, out = self.check(self.query_led(as_of), 'Nothing here.')
            self.assertEqual(code, 0, out)
            self.assertIn('has no time and timezone', out)

    def test_dates_with_trailing_text_are_not_dates(self):
        self.assertIsNone(cc._parse_date('2026-09-24garbage'))
        self.assertEqual(cc._parse_date('2026-09-24T12:00:00Z'), cc.dt.date(2026, 9, 24))

    def test_changed_reports_relation_and_exemption_edits(self):
        base = {'sources': {}, 'claims': [{'id': 'a', 'value': 1, 'source': 'd'}],
                'relations': ['a + b == c', 'a <= c'], 'exempt': ['100 Main St']}
        edited = {**base, 'relations': ['a + b >= c'], 'exempt': ['100 Main St', '7 stores']}
        old_l, new_l = self.write('old.json', base), self.write('new.json', edited)
        doc = self.write('d.md', 'Same.')
        code, out = run(['changed', doc, doc, '--old-ledger', old_l, '--new-ledger', new_l])
        self.assertEqual(code, 0)
        self.assertIn('Claims changed, added or removed: none', out)
        self.assertIn('Relations added or edited: a + b >= c', out)
        self.assertIn('Relations removed or edited: a + b == c; a <= c', out)
        self.assertIn('Exemptions added: 7 stores', out)
        self.assertIn('Exemptions removed: none', out)



class ReviewRegressionsPr28Round2(LedgerCase):
    """Codex review of the published PR, round 2."""

    def test_one_claim_cannot_account_for_two_equal_numbers(self):
        claim = {'id': 'rev', 'value': 5, 'source': 'w', 'quote': 'revenue: 5', 'anchors': ['Revenue was 5; headcount was 5']}
        code, out = self.check(self.led([claim]), 'Revenue was 5; headcount was 5.')
        self.assertEqual(code, 1)
        self.assertIn('holds 2 numbers that show this value', out)

    def test_two_claims_cannot_share_one_number(self):
        # Codex round 3: the mirror of the case above.
        rev = {'id': 'rev', 'value': 5, 'source': 'w', 'quote': 'revenue: 5', 'anchors': ['Revenue was 5']}
        head = {'id': 'head', 'value': 5, 'source': 'w', 'quote': 'headcount: 5', 'anchors': ['Revenue was 5']}
        code, out = self.check(self.led([rev, head]), 'Revenue was 5.')
        self.assertEqual(code, 1)
        self.assertIn('head: "Revenue was 5" shows 5, which already states rev', out)
        head['anchors'] = ['headcount was 5']
        code, out = self.check(self.led([rev, head]), 'Revenue was 5; headcount was 5.')
        self.assertEqual(code, 0, out)

    def test_a_label_cannot_also_be_a_value_in_either_order(self):
        # Codex round 4: "#5 ranking had 1 winner" -- the 5 names the ranking.
        winners = {'id': 'winners', 'value': 1, 'source': 'w', 'quote': 'ranking 5 had 1 winner', 'labels': [5],
                   'anchors': ['#5 ranking had 1 winner']}
        head = {'id': 'head', 'value': 5, 'source': 'w', 'quote': 'headcount: 5', 'anchors': ['#5 ranking']}
        for claims in ([winners, head], [head, winners]):
            code, out = self.check(self.led(claims), '#5 ranking had 1 winner.')
            self.assertEqual(code, 1, [c['id'] for c in claims])
            self.assertIn('winners: reads 5 as a label, but it states head', out)

    def test_labels_are_still_shared(self):
        a = {'id': 'a', 'value': 64, 'source': 'w', 'quote': '2016: 64 new', 'labels': [2016], 'anchors': ['2016: 64 new']}
        b = {'id': 'b', 'value': 57, 'source': 'w', 'quote': '2016: 57 services', 'labels': [2016],
             'anchors': ['2016: 64 new, 57 services']}
        code, out = self.check(self.led([a, b]), '2016: 64 new, 57 services.')
        self.assertEqual(code, 0, out)

    def test_an_exemption_cannot_cover_a_claimed_number(self):
        rev = {'id': 'rev', 'value': 5, 'source': 'w', 'quote': 'revenue: 5', 'anchors': ['Revenue was 5']}
        code, out = self.check(self.led([rev], exempt=['Revenue was 5']), 'Revenue was 5.')
        self.assertEqual(code, 1)
        self.assertIn('"Revenue was 5" covers 5, which states rev', out)

    def test_nearly_excludes_the_threshold(self):
        # Codex round 5: "nearly 50" asserts a value below 50.
        for text in ('nearly 50 accounts', 'almost 50 accounts'):
            tok = cc.tokenize(cc.normalize(text))[0][0]
            self.assertFalse(cc.displays(tok, Decimal(50)), text)
            self.assertTrue(cc.displays(tok, Decimal('49.6')), text)
            self.assertFalse(cc.displays(tok, Decimal('49.4')), text)

    def test_two_date_claims_cannot_share_one_date(self):
        a = {'id': 'cutoff', 'value': '2026-09-23', 'source': 'd', 'anchors': ['thru 9/23']}
        b = {'id': 'launch', 'value': '2026-09-23', 'source': 'd', 'anchors': ['thru 9/23']}
        code, out = self.check(self.led([a, b]), 'Numbers thru 9/23.')
        self.assertEqual(code, 1)
        self.assertIn('which already states cutoff', out)

    def test_changed_sees_a_swapped_link(self):
        for ext, old, new in (('md', 'Open late [per its site](https://a.test/hours).', 'Open late [per its site](https://b.test/hours).'),
                              ('md', 'Open late, per https://a.test/hours today.', 'Open late, per https://b.test/hours today.'),
                              ('html', '<p>Open late <a href="https://a.test/hours">per its site</a>.</p>',
                               '<p>Open late <a href="https://b.test/hours">per its site</a>.</p>')):
            code, out = run(['changed', self.write(f'old.{ext}', old), self.write(f'new.{ext}', new)])
            self.assertEqual(code, 0)
            self.assertIn('+ ', out, ext)
            self.assertIn('https://b.test/hours', out, ext)
            self.assertNotIn('(none)', out, ext)

    def test_links_still_do_not_count_as_numbers(self):
        code, out = self.check(self.led([]), 'See [the 2025 list](https://a.test/2025/top-50).')
        self.assertIn('"2025"', out)
        self.assertNotIn('"50"', out)

    def test_source_dates_in_the_future_fail(self):
        web = {'type': 'web', 'url': 'https://x.test', 'entity': 'Bar X, Riverton'}
        for src, needle in (({**web, 'retrieved': '2099-01-01', 'effective': '2026-09-01'}, 'retrieved 2099-01-01 is in the future'),
                            ({**web, 'retrieved': '2026-09-24', 'effective': '2099-01-01'}, 'effective 2099-01-01 is in the future'),
                            ({'type': 'query', 'sql': 'q.sql', 'result': 't.csv', 'grain': 'account',
                              'as_of': '2099-01-01T00:00:00Z'}, 'as_of 2099-01-01T00:00:00Z is in the future'),
                            ({'type': 'file', 'path': 't.csv', 'as_of': '2099-01-01'}, 'as_of 2099-01-01 is in the future')):
            led = self.led([], sources={'s': src}, files={'q.sql': 'select 1', 't.csv': 'k,v\na,1\n'})
            code, out = run(['check', led, self.write('d.md', 'Nothing here.'), '--today', '2026-09-24'])
            self.assertEqual(code, 1, needle)
            self.assertIn(needle, out)
        led = self.led([], sources={'s': {**web, 'retrieved': '2026-09-25', 'effective': '2026-09-01'}})
        code, out = run(['check', led, self.write('d.md', 'Nothing here.'), '--today', '2026-09-24'])
        self.assertNotIn('in the future', out)



class RealReportFalseAlarms(LedgerCase):
    """Normal copy in a shipped insight report that 1.0.0 refused."""

    def test_notes_in_parentheses_read_normally(self):
        for text, values in (('4.6 (1,947)', [Decimal('4.6'), Decimal(1947)]),
                             ('4.2 (3.1k)', [Decimal('4.2'), Decimal(3100)]),
                             ('Sources: industry survey (2024); menus', [Decimal(2024)]),
                             ('Net income was (1,234).', [Decimal(1234)]),
                             ('Best of NYC (2024)', [Decimal(2024)]),
                             ('We told us (2024) twice', [Decimal(2024)])):
            toks = cc.tokenize(cc.normalize(text))[0]
            self.assertEqual([t.problem for t in toks], [None] * len(values), text)
            self.assertEqual([t.value for t in toks], values, text)

    def test_a_qualified_one_owns_its_qualifier(self):
        # "one" is never a checked number; a qualifier attached to it is not left over.
        toks = cc.tokenize(cc.normalize('Each store here has at least one of three traits.'))[0]
        self.assertEqual([(t.value, t.op, t.problem) for t in toks], [(3, 'eq', None)])
        # Codex round 4: a hyphenated word is not a suffix ("plus-sized"), for digits too.
        self.assertEqual(cc.tokenize(cc.normalize('one plus-sized store'))[0], [])
        for text, op in (('1 plus-sized store', 'eq'), ('5 plus stores', 'gte')):
            toks = cc.tokenize(cc.normalize(text))[0]
            self.assertEqual([(t.op, t.problem) for t in toks], [(op, None)], text)
        self.assertIn('attached to no number', cc.tokenize(cc.normalize('3 or more-ish stores'))[0][0].problem)
        for text in ('one or more stores', 'one+ stores', 'one and up', 'one plus\u2011sized store'):
            self.assertEqual(cc.tokenize(cc.normalize(text))[0], [], text)
        # Codex round 5: typographic hyphens, and spelled fractions.
        toks = cc.tokenize(cc.normalize('1 plus\u2011sized store'))[0]
        self.assertEqual([(t.op, t.problem) for t in toks], [('eq', None)])
        for text in ('at least one-third of users', 'two-thirds of stores', 'one\u2011half of them',
                     'one-eleventh of it', 'one-twentieth of it', 'one-hundredth of it', 'twenty-one-hundredths',
                     'one-twenty-fifth of it'):
            toks = cc.tokenize(cc.normalize(text))[0]
            self.assertEqual([t.problem for t in toks], ['write it in digits'], text)
        self.assertEqual(cc.tokenize(cc.normalize('No one else stocks it.'))[0], [])
        self.assertEqual(cc.tokenize(cc.normalize('One of the best bars.'))[0], [])



class FrameFirst(LedgerCase):
    """The question comes before the numbers: the ledger states it, the verifier's report
    names it, and an edit to it is reported."""

    def test_a_ledger_without_an_ask_fails(self):
        code, out = self.check(self.led([], ask=None), 'Nothing here.')
        self.assertEqual(code, 1)
        self.assertIn('the ledger needs "ask"', out)

    def test_each_ask_field_is_required(self):
        for field in ('request', 'from', 'measure', 'premise'):
            ask = {**ASK, field: ' '}
            code, out = self.check(self.led([], ask=ask), 'Nothing here.')
            self.assertEqual(code, 1, field)
            self.assertIn(f'"ask" needs "{field}"', out)
        for choices in (None, 'none', {'period': 'YTD'}):
            code, out = self.check(self.led([], ask={**ASK, 'choices': choices}), 'Nothing here.')
            self.assertEqual(code, 1, choices)
            self.assertIn('"ask" needs "choices"', out)
        for bad in ([''], [3], [{'name': 'period'}]):
            code, out = self.check(self.led([], ask={**ASK, 'choices': bad}), 'Nothing here.')
            self.assertEqual(code, 1, bad)
            self.assertIn('needs "name" and "chosen"', out)
        code, out = self.check(self.led([], ask=ASK), 'Nothing here.')
        self.assertEqual(code, 0, out)

    def test_assumptions_is_refused_by_name(self):
        code, out = self.check(self.led([], ask={**ASK, 'assumptions': ['accounts, not people']}), 'Nothing here.')
        self.assertEqual(code, 1)
        self.assertIn('"assumptions" is now "choices"', out)

    def test_changed_reports_an_edited_ask(self):
        doc = self.write('d.md', 'Same.')
        old = self.write('old.json', {'ask': ASK, 'sources': {}, 'claims': []})
        new = self.write('new.json', {'ask': {**ASK, 'measure': 'shipments to retailers'}, 'sources': {}, 'claims': []})
        code, out = run(['changed', doc, doc, '--old-ledger', old, '--new-ledger', new])
        self.assertIn('Ask changed: yes', out)
        code, out = run(['changed', doc, doc, '--old-ledger', old, '--new-ledger', old])
        self.assertIn('Ask changed: no', out)

    def test_changed_names_each_ask_field_that_moved_with_its_values(self):
        doc = self.write('d.md', 'Same.')
        old = self.write('old.json', {'ask': ASK, 'sources': {}, 'claims': []})
        choice = {'name': 'send window', 'chosen': 'from Nov 8', 'by': 'author', 'alternatives': ['from Nov 11']}
        new = self.write('new.json', {'ask': {**ASK, 'choices': [*ASK['choices'], choice]}, 'sources': {}, 'claims': []})
        code, out = run(['changed', doc, doc, '--old-ledger', old, '--new-ledger', new])
        self.assertEqual(code, 0, out)
        self.assertIn('Ask changed: yes, so re-check the question first', out)
        self.assertIn('  ask.choices before: ' + json.dumps(ASK['choices'], sort_keys=True), out)
        self.assertIn('"name": "send window"', out.split('ask.choices after:', 1)[1].splitlines()[0])
        self.assertNotIn('ask.measure', out)


class ReceiptFrame(ReceiptCase):
    """The verdict's Frame names the question, the measure and the requester's decision; CLEAR needs every
    gate settled, decision fit included."""

    def frame(self, **changes):
        return {**FRAME_OK, **changes}

    def test_clear_needs_answers_it_yes(self):
        for status in ('no', 'partly'):
            code, out = self.receipt(frame=self.frame(answers_it={'status': status, 'detail': 'one segment only'}))
            self.assertEqual(code, 1, status)
            self.assertIn(f'CLEAR, but the Frame says answers_it is "{status}", not yes', out)

    def test_clear_needs_choices_ok_and_a_settled_reference(self):
        code, out = self.receipt(frame=self.frame(choices={'status': 'open', 'detail': 'the YTD run is missing'}))
        self.assertEqual(code, 1, out)
        self.assertIn('CLEAR, but the Frame says choices is "open", not ok', out)
        code, out = self.receipt(frame=self.frame(reference={'status': 'gap', 'detail': 'unbridged'}))
        self.assertEqual(code, 1, out)
        self.assertIn('CLEAR, but the Frame says reference is "gap"', out)
        for status in ('reconciled', 'bridged', 'none'):
            code, out = self.receipt(frame=self.frame(reference={'status': status, 'detail': 'checked'}))
            self.assertEqual(code, 0, (status, out))

    def test_each_frame_field_is_required_and_filled(self):
        for key in ('question', 'measure', 'decision', 'decision_rationale'):
            code, out = self.receipt(frame={k: v for k, v in FRAME_OK.items() if k != key})
            self.assertEqual(code, 1, key)
            self.assertIn(f'verdict.frame needs "{key}"', out)
            code, out = self.receipt(frame=self.frame(**{key: ''}))
            self.assertIn(f'verdict.frame.{key} must be a non-empty string', out)


class DecisionFit(ReceiptCase):
    """CLEAR needs decision_fit "yes", and a "no" is a Blocking item of its own, so a deliverable whose numbers
    match but whose framing misleads the decision cannot clear."""

    def test_clear_is_refused_when_the_deliverable_does_not_serve_the_decision(self):
        code, out = self.receipt(frame={**FRAME_OK, 'decision_fit': 'no'})
        self.assertEqual(code, 1, out)
        self.assertIn('CLEAR, but the Frame says decision_fit is "no", not yes', out)
        self.assertIn('no Blocking item has category decision_fit', out)

    def test_a_no_is_carried_by_a_decision_fit_blocking_item(self):
        fit = blocking(category='decision_fit', says='Studio is now the main source of new customers',
                       caveat='Whether Studio leads new-customer growth is not settled by these figures.')
        v = verdict_obj([cc.sha256(self.doc)], cc.sha256(self.led), round_=1, frame={**FRAME_OK, 'decision_fit': 'no'},
                        items=[{**fit, 'basis': 'initial'}])
        self.assertEqual(cc.verdict_problems(v), [])
        v['frame'] = dict(FRAME_OK)
        self.assertIn('a Blocking item has category decision_fit but the Frame says decision_fit "yes"',
                      cc.verdict_problems(v))


class BlockingAndNotes(ReceiptCase):
    """Only Blocking items hold the send. Notes go to the requester beside it, state no number, and never
    turn a verdict into CHANGES."""

    def test_notes_never_block_and_reach_the_requester(self):
        note = {'id': 'N1', 'where': 'claim studio_share', 'note': 'Say the Studio share is of first services.'}
        code, out = self.receipt(notes=[note])
        self.assertEqual(code, 0, out)
        self.assertIn('Notes for the requester (non-blocking):\n- Say the Studio share is of first services.', out)
        self.assertNotIn('claim studio_share', out.split('Notes for the requester', 1)[1])

    def test_changes_needs_a_blocking_item(self):
        note = {'id': 'N1', 'where': 'line 2', 'note': 'A softer verb would read better.'}
        code, out = self.receipt(verdict='CHANGES', notes=[note])
        self.assertEqual(code, 1, out)
        self.assertIn('CHANGES with no Blocking item: Notes never hold a deliverable', out)

    def test_a_note_or_caveat_with_a_digit_is_refused(self):
        code, out = self.receipt(notes=[{'id': 'N1', 'where': 'line 3', 'note': 'Growth is really 9%, not 12%.'}])
        self.assertEqual(code, 1, out)
        self.assertIn('verdict.notes[0].note holds a digit ("9%,")', out)
        code, out = self.receipt(notes=[{'id': 'N1', 'where': 'line 3', 'note': 'Fine in Q3.'}])
        self.assertIn('holds a digit ("Q3.")', out)
        item = blocking(caveat='The 2025 share could not be verified.')
        v = verdict_obj([cc.sha256(self.doc)], cc.sha256(self.led), round_=1, items=[{**item, 'basis': 'initial'}])
        self.assertIn('verdict.blocking[0].caveat holds a digit ("2025")', ' '.join(cc.verdict_problems(v)))


class AuthorChoices(LedgerCase):
    """An author's choice carries the headline rerun under its alternatives, and an
    alternative that flips the sign is shown, not filed."""
    CSV = ('window,conv_change_pts\nJul-Oct,0.2\nYTD,-0.4\nYTD all traffic,-0.6\nJul-Oct all traffic,0.1\n'
           'Jul-Oct bots excluded,0.19\nJul-Oct app only,0.0\nJul-Oct returning only,0.002\n')

    def cell(self, cid, window, **extra):
        value = dict(row.split(',') for row in self.CSV.splitlines()[1:])[window]
        return {'id': cid, 'value': float(value), 'source': 'q',
                'locate': {'where': {'window': window}, 'column': 'conv_change_pts'}, **extra}

    def ledger(self, alt_window='YTD', alt_shown=False, choice=None, reference=None, extra_claims=()):
        shown = {'anchors': ['down 0.4 pts year to date' if alt_window == 'YTD' else 'down 0.6 pts'], 'magnitude': True}
        alt = self.cell('conv_alt', alt_window, **(shown if alt_shown else {'omit': 'sensitivity table'}))
        choice = choice or {'name': 'period', 'chosen': 'Jul-Oct, after the site revert', 'decided_by': 'author',
                            'headline': 'conv', 'alternatives': [{'value': alt_window, 'result': 'conv_alt'}]}
        ask = {**ASK, 'request': 'Why does our web conversion suck?', 'premise': 'conversion is down',
               'reference': reference or {'none': 'searched: the growth dashboard has no conversion tile'},
               'choices': [choice]}
        return self.led([self.cell('conv', 'Jul-Oct', anchors=['up 0.2 pts']), alt, *extra_claims],
                        sources={'q': {'type': 'query', 'sql': 'q.sql', 'result': 'conv.csv',
                                       'as_of': '2026-10-13T23:59:00-04:00', 'grain': 'session'}},
                        files={'q.sql': 'select 1', 'conv.csv': self.CSV}, ask=ask)

    def test_a_sign_flip_left_in_a_file_fails(self):
        code, out = self.check(self.ledger(), 'Conversion is up 0.2 pts since the revert.')
        self.assertEqual(code, 1, out)
        self.assertIn('the answer depends on this choice, so show both readings', out)
        code, out = self.check(self.ledger(alt_shown=True),
                               'Conversion is up 0.2 pts since the revert, but down 0.4 pts year to date.')
        self.assertEqual(code, 0, out)

    def test_an_alternative_that_agrees_may_stay_in_the_file(self):
        code, out = self.check(self.ledger(alt_window='Jul-Oct bots excluded'), 'Conversion is up 0.2 pts.')
        self.assertEqual(code, 0, out)

    def test_an_alternative_that_halves_the_headline_left_in_a_file_fails(self):
        code, out = self.check(self.ledger(alt_window='Jul-Oct all traffic'), 'Conversion is up 0.2 pts.')
        self.assertEqual(code, 1, out)
        self.assertIn('a 100% shift in size, larger over smaller (material at 25%): the answer depends on this '
                      'choice', out)

    def test_a_zero_alternative_is_a_sign_change_not_a_division(self):
        code, out = self.check(self.ledger(alt_window='Jul-Oct app only'), 'Conversion is up 0.2 pts.')
        self.assertEqual(code, 1, out)
        self.assertIn('the sign flips', out)

    def test_a_per_choice_tolerance_can_widen_the_material_shift(self):
        choice = {'name': 'period', 'chosen': 'Jul-Oct, after the site revert', 'decided_by': 'author',
                  'headline': 'conv', 'alternatives': [{'value': 'all traffic', 'result': 'conv_alt'}]}
        for tol, want in (('1.1', 0), ('1.0', 1)):
            code, out = self.check(self.ledger(alt_window='Jul-Oct all traffic', choice={**choice, 'rel_tolerance': tol}),
                                   'Conversion is up 0.2 pts.')
            self.assertEqual(code, want, (tol, out))
            self.assertIn(f'"rel_tolerance" {tol} replaces the default 0.25', out)
        code, out = self.check(self.ledger(alt_window='Jul-Oct all traffic', choice={**choice, 'rel_tolerance': '0.25'}),
                               'Conversion is up 0.2 pts.')
        self.assertNotIn('replaces the default', out)
        for bad in ('0', '-1', 'wide', '11'):
            code, out = self.check(self.ledger(choice={**choice, 'rel_tolerance': bad}), 'Conversion is up 0.2 pts.')
            self.assertEqual(code, 1, bad)
            self.assertIn('"rel_tolerance" is the relative shift', out)

    def test_a_collapse_toward_zero_is_material_at_any_tolerance(self):
        choice = {'name': 'period', 'chosen': 'Jul-Oct, after the site revert', 'decided_by': 'author',
                  'headline': 'conv', 'alternatives': [{'value': 'returning only', 'result': 'conv_alt'}]}
        for tol in ('1', '10'):
            code, out = self.check(self.ledger(alt_window='Jul-Oct returning only',
                                               choice={**choice, 'rel_tolerance': tol}), 'Conversion is up 0.2 pts.')
            self.assertEqual(code, 1, (tol, out))
            self.assertIn('a 9900% shift in size, larger over smaller', out)

    def rate_ledger(self, head, alt):
        """A headline rate and one alternative, each (value, unit) read from its own row."""
        csv_text = f'basis,rate\nsessions,{head[0]}\nvisitors,{alt[0]}\n'
        claims = [{'id': 'rate', 'value': head[0], 'source': 'q', 'anchors': ['Conversion was 10%'],
                   'locate': {'where': {'basis': 'sessions'}, 'column': 'rate'}},
                  {'id': 'rate_alt', 'value': alt[0], 'source': 'q', 'omit': 'sensitivity table',
                   'locate': {'where': {'basis': 'visitors'}, 'column': 'rate'}}]
        for claim, (_, unit) in zip(claims, (head, alt)):
            if unit:
                claim['unit'] = unit
        choice = {'name': 'basis', 'chosen': 'sessions', 'decided_by': 'author', 'headline': 'rate',
                  'alternatives': [{'value': 'visitors', 'result': 'rate_alt'}]}
        return self.led(claims, sources={'q': {'type': 'query', 'sql': 'q.sql', 'result': 'rate.csv',
                                               'as_of': '2026-10-13T23:59:00-04:00', 'grain': 'session'}},
                        files={'q.sql': 'select 1', 'rate.csv': csv_text}, ask={**ASK, 'choices': [choice]})

    def test_a_percent_and_a_ratio_are_compared_in_the_same_terms(self):
        text = 'Conversion was 10% last month.'
        code, out = self.check(self.rate_ledger((10, '%'), (0.1, 'ratio')), text)
        self.assertEqual(code, 0, out)
        code, out = self.check(self.rate_ledger((0.1, 'ratio'), (0.1, '%')), text)
        self.assertEqual(code, 1, out)
        self.assertIn('a 9900% shift in size', out)
        code, out = self.check(self.rate_ledger((10, '%'), (10, None)), text)
        self.assertEqual(code, 1, out)
        self.assertIn('one is a percentage and the other is not', out)

    def test_an_alternative_must_be_a_rerun_not_a_typed_number(self):
        typed = {'id': 'conv_typed', 'value': -0.4, 'source': 'd', 'omit': 'sensitivity table'}
        choice = {'name': 'period', 'chosen': 'Jul-Oct', 'decided_by': 'author', 'headline': 'conv',
                  'alternatives': [{'value': 'YTD', 'result': 'conv_typed'}]}
        code, out = self.check(self.ledger(choice=choice, extra_claims=[typed]), 'Conversion is up 0.2 pts.')
        self.assertEqual(code, 1, out)
        self.assertIn("conv_typed must be read from a rerun's result file", out)
        derived = {'id': 'conv_derived', 'value': -0.4, 'expr': 'conv_typed * 1', 'omit': 'sensitivity table'}
        choice['alternatives'] = [{'value': 'YTD', 'result': 'conv_derived'}]
        code, out = self.check(self.ledger(choice=choice, extra_claims=[typed, derived]), 'Conversion is up 0.2 pts.')
        self.assertEqual(code, 1, out)
        self.assertIn("conv_derived must be read from a rerun's result file", out)
        alias = {'id': 'conv_alias', 'value': 0.2, 'expr': 'conv * 1', 'omit': 'sensitivity table'}
        same_cell = self.cell('conv_same_cell', 'Jul-Oct', omit='sensitivity table')
        for result, extra in (('conv', []), ('conv_alias', [alias]), ('conv_same_cell', [same_cell])):
            choice['alternatives'] = [{'value': 'YTD', 'result': result}]
            code, out = self.check(self.ledger(choice=choice, extra_claims=extra), 'Conversion is up 0.2 pts.')
            self.assertEqual(code, 1, (result, out))
            self.assertIn(f'{result} reads no result cell the headline doesn\'t', out)
        choice['alternatives'] = [{'value': 'YTD', 'result': 'nowhere'}]
        code, out = self.check(self.ledger(choice=choice), 'Conversion is up 0.2 pts.')
        self.assertIn('result "nowhere" for "YTD" is not a numeric claim', out)

    def test_a_long_derivation_chain_is_traced(self):
        chain = [{'id': f'd{i}', 'value': -0.4, 'expr': f'd{i - 1} * 1' if i else 'conv_alt * 1',
                  'omit': 'sensitivity table'} for i in range(500)]
        choice = {'name': 'period', 'chosen': 'Jul-Oct', 'decided_by': 'author', 'headline': 'conv',
                  'alternatives': [{'value': 'YTD', 'result': 'd499'}]}
        code, out = self.check(self.ledger(choice=choice, extra_claims=chain), 'Conversion is up 0.2 pts.')
        self.assertEqual(code, 1, out[-400:])
        self.assertIn('the answer depends on this choice', out)

    def test_an_author_choice_needs_alternatives_or_a_reason(self):
        bare = {'name': 'period', 'chosen': 'Jul-Oct', 'decided_by': 'author'}
        for choice in (bare, {**bare, 'headline': 'conv', 'alternatives': []},
                       {**bare, 'headline': 'conv', 'alternatives': [{'value': 'YTD'}]}):
            code, out = self.check(self.ledger(choice=choice), 'Conversion is up 0.2 pts.')
            self.assertEqual(code, 1, choice)
            self.assertIn('an author\'s choice needs "headline"', out)
        code, out = self.check(self.ledger(choice={**bare, 'no_alternative': 'tracking starts in July'}),
                               'Conversion is up 0.2 pts.')
        self.assertEqual(code, 0, out)
        both = {**bare, 'no_alternative': 'tracking starts in July', 'headline': 'conv',
                'alternatives': [{'value': 'YTD', 'result': 'conv_alt'}]}
        code, out = self.check(self.ledger(choice=both), 'Conversion is up 0.2 pts.')
        self.assertEqual(code, 1, out)
        self.assertIn('gives "no_alternative" and "alternatives"', out)

    def test_a_malformed_choice_reports_instead_of_crashing(self):
        choice = {'chosen': 'Jul-Oct', 'decided_by': 'author', 'headline': 'conv',
                  'alternatives': [{'value': 'YTD', 'result': 'nowhere'}]}
        code, out = self.check(self.ledger(choice=choice), 'Conversion is up 0.2 pts.')
        self.assertEqual(code, 1, out)
        self.assertIn('choices[0]: needs "name" and "chosen"', out)
        named = {'name': 'period', 'chosen': 'Jul-Oct', 'decided_by': 'author'}
        for bad in ({**named, 'headline': [], 'alternatives': [{'value': 'YTD', 'result': 'conv_alt'}]},
                    {**named, 'headline': 'conv', 'alternatives': [{'value': 'YTD', 'result': {}}]}):
            code, out = self.check(self.ledger(choice=bad), 'Conversion is up 0.2 pts.')
            self.assertEqual(code, 1, out)
            self.assertIn('an author\'s choice needs "headline"', out)

    def test_a_requester_or_reference_choice_cites_where(self):
        for who in ('requester', 'reference'):
            choice = {'name': 'period', 'chosen': 'YTD', 'decided_by': who}
            code, out = self.check(self.ledger(choice=choice), 'Conversion is up 0.2 pts.')
            self.assertEqual(code, 1, who)
            self.assertIn(f'decided by the {who}; "where" cites', out)
            code, out = self.check(self.ledger(choice={**choice, 'where': 'the growth dashboard reads YTD'}),
                                   'Conversion is up 0.2 pts.')
            self.assertEqual(code, 0, out)
        code, out = self.check(self.ledger(choice={'name': 'period', 'chosen': 'YTD', 'decided_by': 'me'}), 'x')
        self.assertIn('"decided_by" must be requester, reference or author', out)

    def test_the_reference_number_is_shown(self):
        ref = {'id': 'ref', 'value': -0.5, 'source': 'd', 'omit': 'we both know it'}
        reference = {'what': 'growth dashboard, web conversion YoY', 'where': 'dashboard 7', 'claim': 'ref'}
        alt_text = 'Conversion is up 0.2 pts since the revert, but down 0.4 pts year to date'
        code, out = self.check(self.ledger(alt_shown=True, reference=reference, extra_claims=[ref]), alt_text + '.')
        self.assertEqual(code, 1, out)
        self.assertIn('ref: the reference number is not shown', out)
        shown = {**ref, 'anchors': ['dashboard reads -0.5 pts']}
        shown.pop('omit')
        code, out = self.check(self.ledger(alt_shown=True, reference=reference, extra_claims=[shown]),
                               alt_text + '; the dashboard reads -0.5 pts.')
        self.assertEqual(code, 0, out)
        text_ref = {'id': 'ref', 'value': 'unknown', 'source': 'd', 'anchors': ['dashboard reads unknown']}
        code, out = self.check(self.ledger(alt_shown=True, reference=reference, extra_claims=[text_ref]),
                               alt_text + '; the dashboard reads unknown.')
        self.assertEqual(code, 1, out)
        self.assertIn('ref: the reference claim must hold a number', out)
        code, out = self.check(self.ledger(reference={**reference, 'claim': 'ghost'}), 'x')
        self.assertIn('reference claim "ghost" is not in the ledger', out)

    def test_the_reference_is_required(self):
        for reference in (None, {}, {'what': 'dashboard'}, {'none': ' '}, 'none'):
            ask = {**ASK, 'reference': reference}
            code, out = self.check(self.led([], ask=ask), 'Nothing here.')
            self.assertEqual(code, 1, reference)
            self.assertIn('"ask" needs "reference"', out)


class SameFamilyClear(ReceiptCase):
    """A same-family round can't clear a Frame the latest cross-family round left open."""

    def open_frame(self):
        return {**FRAME_OK, 'answers_it': {'status': 'partly', 'detail': 'the window is the author\'s'}}

    def round(self, family, verdict=None, frame=None):
        items = [blocking()] if verdict == 'CHANGES' else []
        path, _, out = self.publish(self.report(family=family, frame=frame, items=items), self.led, [self.doc],
                                    family=family)
        return path

    def test_same_family_cannot_clear_an_open_cross_family_frame(self):
        r1 = self.round('other', 'CHANGES', self.open_frame())
        r2 = self.round('same')
        code, out = run(['receipt', r2, self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn(f'{os.path.basename(r1)}, a cross-family round, left the Frame open', out)
        self.assertIn('SAME-FAMILY CHECK', out)
        r3 = self.round('other')
        code, out = run(['receipt', r3, self.led, self.doc])
        self.assertEqual(code, 0, out)

    def test_same_family_may_clear_after_a_cross_family_round_whose_frame_was_settled(self):
        self.round('other', 'CHANGES')
        code, out = run(['receipt', self.round('same'), self.led, self.doc])
        self.assertEqual(code, 0, out)
        self.assertIn('[SAME-FAMILY CHECK: say so in the stamp]', out)

    def test_the_latest_cross_family_round_decides_in_any_folder(self):
        self.round('other', 'CHANGES', self.open_frame())
        os.makedirs(os.path.join(self.dir, 'moved'))
        self.led = self.write('moved/claims.json', {'sources': {}, 'claims': []})
        self.doc = self.write('moved/d.md', 'final text')
        code, out = run(['receipt', self.round('same'), self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('a cross-family round, left the Frame open', out)

    def test_same_family_alone_may_clear_and_is_stamped(self):
        code, out = self.receipt(family='same')
        self.assertEqual(code, 0, out)
        self.assertIn('STAMP: verifier gpt-6.1-sol (anthropic) at high effort via subagent, round 1 of 50; '
                      'SAME-FAMILY CHECK', out)

    def test_a_report_cannot_claim_another_family(self):
        code, out = self.receipt(self.report(family='other'), family='same')
        self.assertEqual(code, 1, out)
        self.assertIn('the verdict says verifier family openai, but verify ran a anthropic verifier', out)


class Labels(LedgerCase):
    """`labels` puts each shown number beside what its source calls it, so the right number
    under the wrong label is visible. It lists, never judges."""
    CUST = 'New customers, unique across Online + Studio'
    APPT = 'Studio service appointments'

    def cell(self, cid, value, year, column, anchor):
        return {'id': cid, 'value': value, 'source': 'q1', 'locate': {'where': {'Year': year}, 'column': column},
                'anchors': [anchor]}

    def labels(self, claims, text, sources=None, name='d.md'):
        led = self.led(claims, sources={'q1': {'type': 'file', 'path': 'r.csv', 'as_of': '2026-09-23'}, **(sources or {})})
        return run(['labels', led, self.write(name, text)])

    def entries(self, out):
        return [e for e in out.split('\n\n') if '    <- ' in e]

    def test_a_swapped_series_is_visible(self):
        text = ('New customers\n\u2022 by yr: 2020 184K, 2021 179K\n\n'
                'Studio services (completed appointments)\n\u2022 by yr: 2020 184K, 2021 88K\n')
        code, out = self.labels([self.cell('c20', 184338, '2020', self.CUST, '2020 184K'),
                                 self.cell('c21', 179120, '2021', self.CUST, '2021 179K'),
                                 self.cell('a21', 88415, '2021', self.APPT, '2021 88K')], text)
        self.assertEqual(code, 0, out)
        swapped = [e for e in self.entries(out) if e.startswith('Studio services') and '<<2020 184K>>' in e]
        self.assertEqual(len(swapped), 1, out)
        self.assertIn(f'<- {self.CUST} . Year=2020', swapped[0])
        self.assertEqual(len(self.entries(out)), 4)  # every appearance, not only the first

    def test_order_follows_the_deliverable(self):
        text = 'Studio: 2021 88K.\n\nOnline: 2021 179K.\n'
        code, out = self.labels([self.cell('c21', 179120, '2021', self.CUST, 'Online: 2021 179K'),
                                 self.cell('a21', 88415, '2021', self.APPT, 'Studio: 2021 88K'),
                                 {'id': 'h', 'value': 5, 'source': 'q1', 'omit': 'in the csv only'}], text)
        entries = self.entries(out)
        self.assertEqual(len(entries), 2, out)
        self.assertIn('(a21, q1)', entries[0])
        self.assertIn('(c21, q1)', entries[1])

    def test_each_source_kind_is_labeled(self):
        claims = [{'id': 'm', 'value': 50, 'source': 'w', 'quote': '50+ mojitos & drinks', 'anchors': ['50+ mojitos']},
                  {'id': 'n', 'value': 12, 'source': 'd', 'anchors': ['12 stores']},
                  {'id': 'j', 'value': 7, 'source': 'q1', 'locate': {'json': '[0].count'}, 'anchors': ['7 regions']},
                  {'id': 'g', 'value': 8, 'unit': '%', 'expr': '(a - b) / a * 100', 'anchors': ['fell 8%']}]
        code, out = self.labels(claims, 'It lists 50+ mojitos across 12 stores and 7 regions; sales fell 8%.')
        self.assertIn('<- quote: "50+ mojitos & drinks" (Bar X, Riverton)  (m, w)', out)
        self.assertIn('<- doc: ops log  (n, d)', out)
        self.assertIn('<- [0].count  (j, q1)', out)
        self.assertIn('<- = (a - b) / a * 100  (g, derived)', out)

    def test_a_table_cell_shows_its_header_row(self):
        text = '| Year | Online | Studio |\n|---|---|---|\n| 2021 | 158K | 25K |\n'
        code, out = self.labels([self.cell('o21', 158227, '2021', 'New Online customers', '| 2021 | 158K')], text)
        self.assertIn('| Year | Online | Studio | > <<| 2021 | 158K>>', out)

    def test_an_anchor_that_wraps_across_lines_is_found(self):
        code, out = self.labels([self.cell('c21', 179120, '2021', self.CUST, 'reached 2021 179K')],
                                'New customers\nreached\n2021 179K by year end.\n')
        self.assertNotIn('not found', out)
        self.assertIn('<<reached 2021 179K>> by year end.', out)

    def test_prose_shows_the_heading_above_it(self):
        swapped = self.cell('c20', 184338, '2020', self.CUST, '2020: 184K')
        for text in ('## New customers\n\n2019: 126K\n\n## Appointments\n\nIn 2020 there were\nmany.\n2020: 184K\n',
                     '**Appointments**\n2020: 184K\n', '*Appointments:*\n\n2020: 184K\n'):
            code, out = self.labels([swapped], text)
            self.assertIn('Appointments', self.entries(out)[0].split(' > ')[0], text)
            self.assertIn(f'<- {self.CUST} . Year=2020', out)

    def test_html_headings_and_split_table_rows(self):
        html = ('<h2>Appointments</h2><p>2020: 184K</p>'
                '<table><tr><th>Year</th><th>Online</th></tr><tr><td>2021</td><td>158K</td></tr></table>')
        code, out = self.labels([self.cell('c20', 184338, '2020', self.CUST, '2020: 184K'),
                                 self.cell('o21', 158227, '2021', 'New Online customers', '2021 158K')], html,
                                name='d.html')
        entries = self.entries(out)
        self.assertEqual(len(entries), 2, out)
        self.assertTrue(entries[0].startswith('Appointments > <<2020: 184K>>'), out)
        self.assertIn('<<2021 158K>>', entries[1])
        self.assertNotIn('# ', cc.read_text(self.write('e.html', html)))  # heading marks are for labels only

    def test_matches_are_exactly_the_ones_check_sees(self):
        claim = {'id': 'c', 'value': 50, 'source': 'd', 'anchors': ['Customers 50']}
        docs = ('Customers 50 here.\n\n## Staff\n\nCustomers\n\n50 employees\n',   # a paragraph break
                'Customers 50 here.\n- Customers\n- 50 employees\n',                   # a list item
                'Customers\n50 here, wrapped.\n\nCustomers 50 again.\n')               # a soft wrap does match
        for text in docs:
            code, out = self.labels([claim], text)
            seen = cc.normalize(cc.read_text(self.write('d.md', text))).count('Customers 50')
            self.assertEqual(len(self.entries(out)), seen, text)

    def test_a_table_without_outer_pipes_shows_its_header_row(self):
        text = 'Segment | Appointments\n--- | ---\nNew | 158K\n'
        code, out = self.labels([self.cell('o21', 158227, '2021', 'New Online customers', 'New | 158K')], text)
        self.assertIn('Segment | Appointments > <<New | 158K>>', out)

    def test_a_nested_item_shows_its_parent(self):
        text = '## Studio\n\n- Customers\n  - 2019 126K\n- Appointments\n  - 2020 184K\n  - 2021 88K\n'
        code, out = self.labels([self.cell('c20', 184338, '2020', self.CUST, '2020 184K')], text)
        self.assertIn('Appointments > <<2020 184K>>', out)

    def test_line_mapping_is_exact_and_fast(self):
        rng = random.Random(7)
        bits = ['Revenue 12K', '**bold**', '- item 5', '  - nested 7', '1. first', '', '   ', '| a | b |', '|---|---|',
                'see https://x.test/p', '[link](https://y.test) 3%', '**', '# Head', '> quote 9', '<@U1> hi 4',
                'end [1]', '`code 8`', 'See [deck](deck/q3', '.pdf) here.', '[the', 'deck](d.pdf)', '<@U1', '2>']
        for _ in range(1500):
            raw = [rng.choice(bits) for _ in range(rng.randint(1, 30))]
            text = cc.normalize('\n'.join(raw))
            got = cc._line_ends(raw, text)
            if got is None:
                continue  # unverifiable map: labels shows no headings for this file
            self.assertEqual(got, sorted(got))
            ref = [len(cc.normalize('\n'.join(raw[:j + 1]))) for j in range(len(raw))]
            for i, ch in enumerate(text):
                if ch not in ' ' + cc.BOUNDARY:
                    self.assertEqual(bisect.bisect_right(got, i), bisect.bisect_right(ref, i), (raw, i))
        def seconds(n):
            raw = [f'Line {k}: region {k % 17} was {k * 13}K, see https://x.test/{k}' if k % 7 else '' for k in range(n)]
            text = cc.normalize('\n'.join(raw))
            start = time.perf_counter()
            cc._line_ends(raw, text)
            return time.perf_counter() - start
        small, large = seconds(3000), seconds(30000)
        self.assertLess(large, 30 * max(small, 0.005))  # linear: about 10x for 10x the lines; quadratic: 100x

    def test_a_setext_heading_is_named(self):
        text = '# Revenue\n\nTotal 1.2M.\n\nAppointments\n============\n\n2020: 184K\n'
        code, out = self.labels([self.cell('c20', 184338, '2020', self.CUST, '2020: 184K')], text)
        self.assertTrue(self.entries(out)[0].startswith('Appointments > <<2020: 184K>>'), out)

    def test_never_an_older_heading(self):
        cell = self.cell('c20', 184338, '2020', self.CUST, '2020: 184K')
        for text, name in (('# Customers\n\nIntro paragraph.\n\n2020: 184K\n', 'd.md'),
                           ('<h2>Customers</h2><table><tr><th>Appointments</th></tr>'
                            '<tr><td>2020: 184K</td></tr></table>', 'd.html')):
            code, out = self.labels([cell], text, name=name)
            entry = self.entries(out)[0]
            self.assertTrue(entry.startswith('<<2020: 184K>>'), (text, out))

    def test_a_long_file_without_an_exact_map_shows_no_headings(self):
        filler = '\n'.join(f'Filler line {k}.' for k in range(420))
        text = f'## Start\n\n{filler}\n\nSee [the deck](https://x.test/a\nb) now.\n\n## New\n\n10K sales\n'
        code, out = self.labels([{'id': 's', 'value': 10000, 'source': 'd', 'anchors': ['10K sales']}], text)
        entry = self.entries(out)[0]
        self.assertTrue(entry.startswith('<<10K sales>>'), out)
        self.assertNotIn('Start', entry)

    def test_a_form_feed_matches_as_in_check(self):
        code, out = self.labels([{'id': 's', 'value': 10000, 'source': 'd', 'anchors': ['Sales 2024: 10K']}],
                                'Sales\f\n2024: 10K\n')
        self.assertNotIn('not found', out)

    def test_a_malformed_ledger_is_unusable_input(self):
        for ledger in ([], {'sources': {}, 'claims': 5}, {'sources': {}, 'claims': {'a': 1}}, {'claims': []}):
            with open(os.path.join(self.dir, 'bad.json'), 'w') as fh:
                json.dump(ledger, fh)
            code, out = run(['labels', os.path.join(self.dir, 'bad.json'), self.write('d.md', 'x')])
            self.assertEqual(code, 2, ledger)

    def test_a_wide_table_header_is_shown_whole(self):
        head = '| Year | New Online customers | New Studio customers (first service) | Studio service appointments |'
        text = head + '\n|---|---|---|---|\n| 2021 | 158K | 25K | 88K |\n'
        code, out = self.labels([self.cell('a21', 88415, '2021', self.APPT, '25K | 88K')], text)
        self.assertIn('Studio service appointments | > ', out)

    def test_a_wrapped_list_item_shows_its_own_text(self):
        text = '## Studio\n\n- Customers were\n  2019: 126K\n- Appointments totaled\n  2020: 184K\n'
        code, out = self.labels([self.cell('c20', 184338, '2020', self.CUST, '2020: 184K')], text)
        self.assertTrue(self.entries(out)[0].startswith('Appointments totaled > <<2020: 184K>>'), out)

    def test_nothing_that_names_a_number_is_clipped(self):
        line = 'Appointments across all studios and every one of the service categories totaled 2020 184K.'
        quote = ('According to the annual report released after the board meeting in the spring of that year, '
                 'New customers: 184,338')
        code, out = self.labels([self.cell('c20', 184338, '2020', self.CUST, 'totaled 2020 184K'),
                                 {'id': 'q', 'value': 184338, 'source': 'w', 'quote': quote,
                                  'anchors': ['184,338 new']}], line + '\n\nThere were 184,338 new ones.\n')
        self.assertIn('Appointments across all studios', out)
        self.assertIn('New customers: 184,338"', out)
        self.assertNotIn('...', out)

    def test_an_anchor_missing_from_the_deliverable_is_flagged(self):
        code, out = self.labels([self.cell('c21', 179120, '2021', self.CUST, '2021 179K')], 'Nothing here.')
        self.assertEqual(code, 0)
        self.assertIn('<<2021 179K>>  (not found in the deliverable)', out)


class AuthorCatchesFirst(LedgerCase):
    """Gaps a verifier kept finding in round 1 that the author's own `check` now shows."""

    def query_source(self, as_of):
        return ({'q': {'type': 'query', 'sql': 'q.sql', 'result': 't.csv', 'as_of': as_of, 'grain': 'store'}},
                {'q.sql': 'select 1', 't.csv': 'k,v\nstores,12\nopen,9\n'})

    def stores(self, **extra):
        return {'id': 'stores', 'value': 12, 'source': 'q', 'locate': {'where': {'k': 'stores'}, 'column': 'v'}, **extra}

    def test_an_exemption_that_states_a_quantity_is_refused(self):
        refused = (('Someone w 2 accounts counts twice.', 'w 2 accounts', 'a count ("2 accounts")'),
                   ('Sales grew 12% at Bar X.', 'grew 12% at Bar X', 'a percentage ("12%")'),
                   ('Each pour costs $14 at Bar X.', 'costs $14 at Bar X', 'a currency amount ("$14")'),
                   ('Bar X reached 1.2M visits.', 'reached 1.2M visits', 'a scaled quantity ("1.2M")'),
                   ('Bar X reached 2M visits.', 'reached 2M visits', 'a scaled quantity ("2M")'),
                   ('Bar X has over 50 taps.', 'over 50 taps', 'a signed or bounded number'),
                   ('Bar X rates 4.6 stars.', 'rates 4.6 stars', 'a decimal ("4.6")'),
                   ('Usage reached 1234.56 units.', 'reached 1234.56 units', 'a decimal ("1234.56")'),
                   ('Bar X opened in 2019 downtown.', 'opened in 2019', 'a year ("2019")'),
                   ('Bar X opened Sep 2019 downtown.', 'opened Sep 2019', 'a date or time ("Sep 2019")'),
                   ('Bar X closes at 5pm daily.', 'closes at 5pm', 'a date or time ("5pm")'),
                   ('The event is on 23 May.', 'on 23 May', 'a date or time ("23 May")'),
                   ('Each pour costs USD 14 at Bar X.', 'costs USD 14 at Bar X', 'a currency amount ("USD 14")'),
                   ('The bill was QAR 14 today.', 'QAR 14', 'a currency amount ("QAR 14")'),
                   ('The bill was 14 USD today.', '14 USD', 'a currency amount ("14 USD")'),
                   ('The latency reached 1000ms today.', 'reached 1000ms', 'a count ("1000ms today")'),
                   ('See Sales 500 units. Sales 500 units.', 'Sales 500 units', 'a count ("500 units")'),
                   ('Sales 500 units.', 'Sales 500 units', 'a count ("500 units")'),
                   ('Bar X reached 12 visits.', 'reached 12 visits', 'a count ("12 visits")'),
                   ('Waits run 12-15 days.', '12-15 days', 'a count ("12-15 days")'))
        for text, snippet, reason in refused:
            code, out = self.check(self.led([], exempt=[snippet]), text)
            self.assertEqual(code, 1, snippet)
            self.assertIn(f'FAIL exempt    "{snippet}" holds {reason}', out)
        allowed = (('Visit 100 Main St today.', '100 Main St'),
                   ('Visit 2100 Main St today.', '2100 Main St'),
                   ('Call (555) 555-0100 today.', '(555) 555-0100'),
                   ('Call +1 555 555 0100 today.', '+1 555 555 0100'),
                   ('Call 555.555.0100 today.', '555.555.0100'),
                   ('Call 1-800-555-1234 today.', '1-800-555-1234'),
                   ('Mail Riverton, CA 94110-1234 today.', 'Riverton, CA 94110-1234'),
                   ('Meet at Suite 200 today.', 'Suite 200'),
                   ('Pier 7 opened late.', 'Pier 7'),
                   ('Read the 2025 Annual Report.', '2025 Annual Report'),
                   ('Merged in repo#123 today.', 'repo#123'),
                   ('Pinned v0.4.2 today.', 'v0.4.2'),
                   ('Built from commit 80b7a195 today.', 'commit 80b7a195'),
                   ('See report.ts:40-52 for it.', 'report.ts:40-52'),
                   ('See src.py:12:34 for the call.', 'src.py:12:34'),
                   ('Logs are in logs/us-east-1/2026/11/11/ today.', 'logs/us-east-1/2026/11/11/'),
                   ('Attached sample_WE2026-11-07.xlsx today.', 'sample_WE2026-11-07.xlsx'),
                   ('Then step 2 already ran.', 'step 2'),
                   ('We ran an Atlas 5.2 build.', 'Atlas 5.2'),
                   ('Set flag = 1 in staging.', 'flag = 1'),
                   ('We use ISO 9001.', 'ISO 9001'),
                   ('We tested an IBM 360.', 'IBM 360'),
                   ('We flew an Atlas 737-800 today.', 'Atlas 737-800'),
                   ('Use version 1.2 for this build.', 'version 1.2'),
                   ('Visit 100 Main St, Apt. 5 today.', '100 Main St, Apt. 5'),
                   ('See Fig. 2 for it.', 'Fig. 2'),
                   ('Call 555-555-0100 ext. 2 today.', '555-555-0100 ext. 2'),
                   ('Attached 2026-11-07.csv for review.', '2026-11-07.csv'),
                   ('Slides: 01 · Scope.', '01 · Scope'))
        for text, snippet in allowed:
            code, out = self.check(self.led([], exempt=[snippet]), text)
            self.assertEqual(code, 0, f'{snippet}: {out}')

    def test_a_shown_claim_needs_the_query_cutoff_with_its_timezone(self):
        text = 'Riverton has 12 stores.'
        for as_of in ('2026-09-23', '2026-09-23T17:00:00'):
            sources, files = self.query_source(as_of)
            code, out = self.check(self.led([self.stores(anchors=['12 stores'])], sources=sources, files=files), text)
            self.assertEqual(code, 1, as_of)
            self.assertIn(f'FAIL cutoff    q: as_of "{as_of}" has no time and timezone, and stores rests on it', out)
        sources, files = self.query_source('2026-09-23')
        derived = [self.stores(omit='in the CSV only'), {'id': 'twice', 'value': 24, 'expr': 'stores * 2',
                                                          'anchors': ['24 stores']}]
        code, out = self.check(self.led(derived, sources=sources, files=files), 'Riverton has 24 stores.')
        self.assertIn('and twice rests on it', out)
        code, out = self.check(self.led([self.stores(omit='in the CSV only')], sources=sources, files=files), 'None shown.')
        self.assertEqual(code, 0, out)
        self.assertIn('has no time and timezone; a date alone hides a partial day', out)
        sources, files = self.query_source('2026-09-23T17:00:00-07:00')
        code, out = self.check(self.led([self.stores(anchors=['12 stores'])], sources=sources, files=files), text)
        self.assertEqual(code, 0, out)

    def test_strong_wording_without_a_claim_is_listed(self):
        flagged = (('No store in Riverton stocks Coconut Cream.', 'absence (no)'),
                   ('Bar X never runs out of rum.', 'absence (never)'),
                   ('Every bar in Riverton pours it.', 'universal (every)'),
                   ('Sales rose because of the patio.', 'causal (because)'),
                   ('The patio drove the rise.', 'causal (drove)'),
                   ('Always confirm the cutoff before sending.', 'universal (always)'))
        for text, words in flagged:
            code, out = self.check(self.led([]), text)
            self.assertEqual(code, 0, text)
            self.assertIn(f'WARN strength  {words} with no claim: "{text}"', out)
        for text in ('The rise coincides with the patio opening.', 'Bar X pours no more than one flight per guest.',
                     'Bar X is No. 1 on the list.', 'Bar X has an all-day menu.', 'None.'):
            self.assertNotIn('strength', self.check(self.led([]), text)[1], text)
        claim = {'id': 'none_stocked', 'value': 'no Riverton store lists it', 'source': 'd',
                 'anchors': ['No store in Riverton stocks Coconut Cream']}
        code, out = self.check(self.led([claim]), 'No store in Riverton stocks Coconut Cream.')
        self.assertNotIn('strength', out)

    def test_a_claim_that_something_is_happening_now_needs_an_observation(self):
        text = 'The menu test counts its versions unfairly right now.'

        def live(source, **extra):
            return {'id': 'unfair', 'value': 'the versions count different people', 'source': source, 'live': True,
                    'anchors': ['counts its versions unfairly right now'], **extra}
        code, out = self.check(self.led([live('d')]), text)
        self.assertEqual(code, 1)
        self.assertIn('FAIL live      unfair: says something is happening now, but d is a doc', out)
        code, out = self.check(self.led([live('w', quote='Version B skips the menu click')]), text)
        self.assertEqual(code, 0, out)
        self.assertNotIn('WARN live', out)
        code, out = self.check(self.led([live('d', live=1)]), text)
        self.assertIn('FAIL live      unfair: "live" must be true or false', out)
        for as_of, want in (('2026-09-23T17:00:00-07:00', 0), (None, 1), ('last week', 1)):
            files = {'log.csv': 'k,v\nb,12\n'}
            sources = {'log': {'type': 'file', 'path': 'log.csv', **({'as_of': as_of} if as_of else {})}}
            base = {'id': 'b_now', 'value': 12, 'source': 'log', 'locate': {'where': {'k': 'b'}, 'column': 'v'},
                    'omit': 'feeds the doubled count'}
            twice = {'id': 'twice', 'value': 24, 'expr': 'b_now * 2', 'live': True, 'anchors': ['24 orders are stuck right now']}
            code, out = self.check(self.led([base, twice], sources=sources, files=files), '24 orders are stuck right now.')
            self.assertEqual(code, want, out)
            self.assertEqual('twice: says something is happening now, but log has no readable "as_of"' in out, bool(want), out)

    def test_wording_as_happening_now_without_a_live_claim_is_listed(self):
        text = 'The counting error is live in both versions.'
        claim = {'id': 'error', 'value': 'the code counts late', 'source': 'd', 'anchors': ['The counting error is live']}
        for claims in ([], [claim]):
            code, out = self.check(self.led(claims), text)
            self.assertEqual(code, 0, out)
            self.assertIn(f'WARN live      (is live) with no "live" claim: "{text}"', out)
        self.assertIn('WARN live      (currently) with no "live" claim: "Currently failing."',
                      self.check(self.led([]), 'Checkout\n\nCurrently failing.')[1])
        code, out = self.check(self.led([], exempt=['Currently']), 'Currently sells rum.\n\nCurrently failing: checkout.')
        self.assertIn('WARN live      (currently) with no "live" claim: "Currently failing: checkout."', out)
        self.assertNotIn('WARN live', self.check(self.led([]), 'People who live in Riverton would see the error.')[1])


class SourceArtifactsAndRowCaps(LedgerCase):
    def csv_of_rows(self, n):
        return 'id,v\n' + ''.join(f'r{i},{i}\n' for i in range(n))

    def evidence_report(self, doc, led, evidence_paths, verdict=None, items=None):
        items = items if items is not None else ([blocking()] if verdict == 'CHANGES' else [])
        return report_text(verdict_obj([cc.sha256(doc)], cc.sha256(led), items=items,
                                       evidence=[(label, cc.sha256(full)) for label, full in evidence_paths]))

    def report_with_evidence(self, doc, led, evidence_paths, verdict=None, name='verify-r1.md'):
        """A report written straight to a file, as `changed` reads it."""
        return self.write(name, fill_round(self.evidence_report(doc, led, evidence_paths, verdict), 1))

    def published_with_evidence(self, doc, led, evidence_paths):
        """A report published through verify, as the receipt reads it."""
        report, _, _ = self.publish(self.evidence_report(doc, led, evidence_paths), led, [doc])
        return report

    def test_code_and_diagnostics_are_optional_and_validated(self):
        os.makedirs(os.path.join(self.dir, 'scripts'), exist_ok=True)
        files = {'q.sql': 'select 1', 't.csv': 'k,v\na,1\n', 'scripts/train.py': 'x = 1\n',
                 'eval.py': 'y = 2\n', 'diag.json': '{"nan_rate": 0}\n'}
        for base_src in (
            {'type': 'query', 'sql': 'q.sql', 'result': 't.csv', 'as_of': '2026-09-23T17:00:00-07:00', 'grain': 'row'},
            {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-23T17:00:00-07:00'},
        ):
            for extra in ({}, {'code': 'scripts/train.py'}, {'code': ['scripts/train.py', 'eval.py']},
                          {'code': 'scripts/train.py', 'diagnostics': 'diag.json'}):
                code, out = self.check(self.led([], sources={'s': {**base_src, **extra}}, files=files), 'Nothing here.')
                self.assertEqual(code, 0, (base_src['type'], extra, out))
                if 'code' in extra:
                    train_hash = cc.sha256(os.path.join(self.dir, 'scripts/train.py'))
                    self.assertIn(f'NOTE evidence  s (code): {train_hash}  scripts/train.py', out)
                if 'diagnostics' in extra:
                    diag_hash = cc.sha256(os.path.join(self.dir, 'diag.json'))
                    self.assertIn(f'NOTE evidence  s (diagnostics): {diag_hash}  diag.json', out)
            for bad_code in ('', '   ', [], None, 123, True, {}, ['scripts/train.py', ''], ['scripts/train.py', 42]):
                code, out = self.check(self.led([], sources={'s': {**base_src, 'code': bad_code}}, files=files), 'Nothing here.')
                self.assertEqual(code, 1, (base_src['type'], bad_code))
                self.assertIn('"code" must be a file path or a non-empty list of file paths', out)
            for missing_code in ('missing.py', ['scripts/train.py', 'missing.py']):
                code, out = self.check(self.led([], sources={'s': {**base_src, 'code': missing_code}}, files=files), 'Nothing here.')
                self.assertEqual(code, 1, (base_src['type'], missing_code))
                self.assertIn('s: code file missing.py does not exist', out)
            for bad_diag in ('', '   ', None, [], ['diag.json'], 123, True):
                code, out = self.check(self.led([], sources={'s': {**base_src, 'diagnostics': bad_diag}}, files=files), 'Nothing here.')
                self.assertEqual(code, 1, (base_src['type'], bad_diag))
                self.assertIn('"diagnostics" must be a file path', out)
            code, out = self.check(self.led([], sources={'s': {**base_src, 'diagnostics': 'missing.json'}}, files=files), 'Nothing here.')
            self.assertEqual(code, 1)
            self.assertIn('s: diagnostics file missing.json does not exist', out)

    def test_exact_row_caps_always_warn_truncation_without_author_bypass(self):
        for kind, count in (('file', 500), ('query', 1000), ('file', 5000), ('file', 100000)):
            files = {'q.sql': 'select 1', 'out.csv': self.csv_of_rows(count)}
            src = ({'type': 'query', 'sql': 'q.sql', 'result': 'out.csv', 'as_of': '2026-09-23T17:00:00-07:00', 'grain': 'row'}
                   if kind == 'query' else {'type': 'file', 'path': 'out.csv', 'as_of': '2026-09-23T17:00:00-07:00'})
            for extra in ({}, {'row_cap_checked': False}, {'row_cap_checked': True}):
                code, out = self.check(self.led([], sources={'s': {**src, **extra}}, files=files), 'Nothing here.')
                self.assertEqual(code, 0, (kind, count, extra, out))
                self.assertIn(f'WARN truncation s: out.csv has exactly {count} data rows', out)

    def test_non_cap_row_counts_and_non_csv_sources_do_not_warn(self):
        for count in (2, 499, 501, 999, 1001):
            src = {'type': 'file', 'path': 'out.csv', 'as_of': '2026-09-23T17:00:00-07:00'}
            code, out = self.check(self.led([], sources={'s': src}, files={'out.csv': self.csv_of_rows(count)}), 'Nothing here.')
            self.assertEqual(code, 0, out)
            self.assertNotIn('truncation', out)
        json_src = {'type': 'file', 'path': 'items.json', 'as_of': '2026-09-23T17:00:00-07:00'}
        code, out = self.check(self.led([], sources={'s': json_src}, files={'items.json': json.dumps(list(range(500)))}), 'Nothing here.')
        self.assertEqual(code, 0, out)
        self.assertNotIn('truncation', out)

    def test_row_cap_scan_streams_and_handles_decode_or_csv_errors_cleanly(self):
        for name, raw in (
            ('latin1.csv', b'id,v\ncaf\xe9,1\n'),
            ('binary.csv', b'\xff\xfe\x00\x00'),
            ('bad_quote.csv', b'id,v\n"a"b,1\n'),
            ('unterminated.csv', b'id,v\nx,"unterminated\n'),
        ):
            with open(os.path.join(self.dir, name), 'wb') as fh:
                fh.write(raw)
            src = {'type': 'file', 'path': name, 'as_of': '2026-09-23T17:00:00-07:00'}
            code, out = self.check(self.led([], sources={'s': src}), 'Nothing here.')
            self.assertEqual(code, 0, (name, out))
            self.assertIn(f'WARN truncation s: could not scan {name} for row-cap', out)

        big_path = os.path.join(self.dir, 'big.csv')
        with open(big_path, 'wb') as fh:
            fh.write(b'id,v\n')
            fh.writelines(b'0,0\n' for _ in range(cc._MAX_ROW_CAP + 5000))
            fh.write(b'\xff\xfeinvalid_utf8_past_cap\n')
        src = {'type': 'file', 'path': 'big.csv', 'as_of': '2026-09-23T17:00:00-07:00'}
        code, out = self.check(self.led([], sources={'s': src}), 'Nothing here.')
        self.assertEqual(code, 0, out)
        self.assertNotIn('truncation', out)

    def test_receipt_binds_code_and_diagnostics_by_sha256(self):
        os.makedirs(os.path.join(self.dir, 'scripts'), exist_ok=True)
        train_p = self.write('scripts/train.py', 'lr = 0.01\n')
        eval_p = self.write('eval.py', 'metric = "mae"\n')
        diag_p = self.write('diag.json', '{"nan_rate": 0.0}\n')
        self.write('t.csv', 'k,v\nmae,10\n')
        src = {'s': {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-23T17:00:00-07:00',
                     'code': ['scripts/train.py', 'eval.py'], 'diagnostics': 'diag.json'}}
        led = self.write('claims.json', {'sources': src, 'claims': []})
        doc = self.write('d.md', 'final text')
        ev_pairs = [('scripts/train.py', train_p), ('./eval.py', eval_p), (diag_p, diag_p)]
        report = self.published_with_evidence(doc, led, ev_pairs)
        code, out = run(['receipt', report, led, doc])
        self.assertEqual(code, 0, out)

        self.write('scripts/train.py', 'lr = 0.99\n')
        code, out = run(['receipt', report, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('scripts/train.py (code on source s) is not the file that was verified', out)

        self.write('scripts/train.py', 'lr = 0.01\n')
        self.write('eval.py', 'metric = "rmse"\n')
        code, out = run(['receipt', report, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('eval.py (code on source s) is not the file that was verified', out)

        self.write('eval.py', 'metric = "mae"\n')
        self.write('diag.json', '{"nan_rate": 0.42}\n')
        code, out = run(['receipt', report, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('diag.json (diagnostics on source s) is not the file that was verified', out)

        self.write('diag.json', '{"nan_rate": 0.0}\n')
        self.assertEqual(run(['receipt', report, led, doc])[0], 0)

        os.remove(diag_p)
        code, out = run(['receipt', report, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('diag.json (diagnostics on source s) does not exist', out)
        self.write('diag.json', '{"nan_rate": 0.0}\n')

        missing_ev = self.published_with_evidence(doc, led, [('scripts/train.py', train_p), ('eval.py', eval_p)])
        code, out = run(['receipt', missing_ev, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('diag.json (diagnostics on source s) is not the file that was verified', out)

        self.write('scripts/train.py', '{"nan_rate": 0.0}\n')
        self.write('diag.json', 'lr = 0.01\n')
        code, out = run(['receipt', report, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('scripts/train.py (code on source s) is not the file that was verified', out)
        self.assertIn('diag.json (diagnostics on source s) is not the file that was verified', out)
        self.write('scripts/train.py', 'lr = 0.01\n')
        self.write('diag.json', '{"nan_rate": 0.0}\n')

        dup = verdict_obj([cc.sha256(doc)], cc.sha256(led), evidence=[
            ('scripts/train.py', cc.sha256(train_p)), ('./scripts/train.py', '0' * 64),
            ('eval.py', cc.sha256(eval_p)), ('diag.json', cc.sha256(diag_p))])
        dup_report, _, _ = self.publish(report_text(dup), led, [doc])
        code, out = run(['receipt', dup_report, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('conflicting verdict evidence digests for scripts/train.py', out)

        bad = verdict_obj([cc.sha256(doc)], cc.sha256(led))
        bad['evidence'] = [{'sha256': cc.sha256(train_p)}]
        bad_fmt, _, _ = self.publish(report_text(bad), led, [doc])
        code, out = run(['receipt', bad_fmt, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('verdict.evidence[0] needs "path"', out)

    def test_changed_catches_in_place_edits_to_code_and_diagnostics(self):
        os.makedirs(os.path.join(self.dir, 'scripts'), exist_ok=True)
        train_p = self.write('scripts/train.py', 'lr = 0.01\n')
        eval_p = self.write('eval.py', 'metric = "mae"\n')
        diag_p = self.write('diag.json', '{"nan_rate": 0.0}\n')
        src = {'s': {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-23T17:00:00-07:00',
                     'code': ['scripts/train.py', 'eval.py'], 'diagnostics': 'diag.json'}}
        claims = [{'id': 'mae', 'value': 10, 'source': 's'}, {'id': 'doubled', 'value': 20, 'expr': 'mae * 2'}]
        doc = self.write('d.md', 'Same.')
        old = self.write('old.json', {'sources': src, 'claims': claims})
        new = self.write('claims.json', {'sources': src, 'claims': claims})
        report = self.report_with_evidence(
            doc, old, [('scripts/train.py', train_p), ('eval.py', eval_p), ('diag.json', diag_p)],
            verdict='CHANGES', name='verify-r1.md',
        )

        code, out = run(['changed', doc, doc, '--old-ledger', old, '--new-ledger', new])
        self.assertEqual(code, 0, out)
        self.assertIn('Evidence files changed: none', out)
        self.assertIn('Claims changed, added or removed: none', out)

        self.write('scripts/train.py', 'lr = 0.5\n')
        for extra_args in ([], ['--old-report', report]):
            code, out = run(['changed', doc, doc, '--old-ledger', old, '--new-ledger', new, *extra_args])
            self.assertEqual(code, 0, out)
            self.assertIn('Evidence files changed: scripts/train.py (code on s: digest changed)', out)
            self.assertIn('Claims changed, added or removed: mae', out)
            self.assertIn('Claims derived from them: doubled', out)

        self.write('scripts/train.py', 'lr = 0.01\n')
        self.write('eval.py', 'metric = "rmse"\n')
        code, out = run(['changed', doc, doc, '--old-ledger', old, '--new-ledger', new])
        self.assertEqual(code, 0, out)
        self.assertIn('Evidence files changed: eval.py (code on s: digest changed)', out)
        self.assertIn('Claims changed, added or removed: mae', out)

        self.write('eval.py', 'metric = "mae"\n')
        self.write('diag.json', '{"nan_rate": 0.25}\n')
        for extra_args in ([], ['--old-report', report]):
            code, out = run(['changed', doc, doc, '--old-ledger', old, '--new-ledger', new, *extra_args])
            self.assertEqual(code, 0, out)
            self.assertIn('Evidence files changed: diag.json (diagnostics on s: digest changed)', out)
            self.assertIn('Claims changed, added or removed: mae', out)
            self.assertIn('Claims derived from them: doubled', out)

        os.remove(report)
        self.write('diag.json', '{"nan_rate": 0.0}\n')
        code, out = run(['changed', doc, doc, '--old-ledger', old, '--new-ledger', new])
        self.assertEqual(code, 0, out)
        self.assertIn('no prior digest', out)
        self.assertIn('Claims changed, added or removed: mae', out)
        self.assertIn('Claims derived from them: doubled', out)

        for snap in ('r1', 'r2'):
            os.makedirs(os.path.join(self.dir, snap), exist_ok=True)
        self.write('r1/train.py', 'x = 1\n')
        self.write('r2/train.py', 'x = 1\n')
        snap_src = {'s': {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-23T17:00:00-07:00', 'code': 'train.py'}}
        old_snap = self.write('r1/claims.json', {'sources': snap_src, 'claims': claims})
        new_snap = self.write('r2/claims.json', {'sources': snap_src, 'claims': claims})
        code, out = run(['changed', doc, doc, '--old-ledger', old_snap, '--new-ledger', new_snap])
        self.assertEqual(code, 0, out)
        self.assertIn('Evidence files changed: none', out)
        self.write('r2/train.py', 'x = 2\n')
        code, out = run(['changed', doc, doc, '--old-ledger', old_snap, '--new-ledger', new_snap])
        self.assertEqual(code, 0, out)
        self.assertIn('Evidence files changed: train.py (code on s: digest changed)', out)
        self.assertIn('Claims changed, added or removed: mae', out)
        self.assertIn('Claims derived from them: doubled', out)

    def test_changed_surfaces_source_code_and_diagnostics_edits(self):
        base_src = {'s': {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-23T17:00:00-07:00',
                          'code': 'train_v1.py', 'diagnostics': 'diag_v1.json'}}
        claims = [{'id': 'mae', 'value': 10, 'source': 's'}, {'id': 'doubled', 'value': 20, 'expr': 'mae * 2'}]
        doc = self.write('d.md', 'Same.')
        old = self.write('old.json', {'sources': base_src, 'claims': claims})
        for key, new_val in (('code', 'train_v2.py'), ('diagnostics', 'diag_v2.json')):
            new_src = {'s': {**base_src['s'], key: new_val}}
            new = self.write('new.json', {'sources': new_src, 'claims': claims})
            code, out = run(['changed', doc, doc, '--old-ledger', old, '--new-ledger', new])
            self.assertEqual(code, 0, out)
            self.assertIn('Claims changed, added or removed: mae', out)
            self.assertIn('Claims derived from them: doubled', out)

    def test_changed_validates_baseline_report_deliverable_ledger_and_ambiguity(self):
        os.makedirs(os.path.join(self.dir, 'scripts'), exist_ok=True)
        train_p = self.write('scripts/train.py', 'lr = 0.01\n')
        src = {'s': {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-23T17:00:00-07:00', 'code': 'scripts/train.py'}}
        claims = [{'id': 'mae', 'value': 10, 'source': 's'}, {'id': 'doubled', 'value': 20, 'expr': 'mae * 2'}]
        doc_a = self.write('a.md', 'Deliverable A.')
        doc_b = self.write('b.md', 'Deliverable B.')
        doc_new = self.write('a_new.md', 'Deliverable A revised.')
        old = self.write('old.json', {'sources': src, 'claims': claims})
        new = self.write('claims.json', {'sources': src, 'claims': claims})
        other_led = self.write('other.json', {'sources': src, 'claims': [claims[0]]})

        r1 = self.report_with_evidence(doc_a, old, [('scripts/train.py', train_p)], verdict='CHANGES', name='verify-r1.md')
        self.write('scripts/train.py', 'lr = 0.99\n')
        r2_other_doc = self.report_with_evidence(
            doc_b, old, [('scripts/train.py', train_p)], verdict='CLEAR', name='verify-r2.md',
        )

        code, out = run(['changed', doc_a, doc_new, '--old-ledger', old, '--new-ledger', new])
        self.assertEqual(code, 0, out)
        self.assertIn('Evidence files changed: scripts/train.py (code on s: digest changed)', out)
        self.assertIn('Claims changed, added or removed: mae', out)
        self.assertIn('Claims derived from them: doubled', out)

        code, out = run(['changed', doc_b, doc_b, '--old-ledger', old, '--new-ledger', new])
        self.assertEqual(code, 0, out)
        self.assertIn('Evidence files changed: none', out)
        self.assertIn('Claims changed, added or removed: none', out)

        os.remove(r1)
        code, out = run(['changed', doc_a, doc_new, '--old-ledger', old, '--new-ledger', new])
        self.assertEqual(code, 0, out)
        self.assertIn('no prior digest', out)
        self.assertIn('Claims changed, added or removed: mae', out)
        self.assertIn('Claims derived from them: doubled', out)

        code, out = run(['changed', doc_a, doc_new, '--old-ledger', old, '--new-ledger', new, '--old-report', r2_other_doc])
        self.assertEqual(code, 2, out)
        self.assertIn('no verdict artifact sha256 matches the old deliverable', out)

        wrong_led_report = self.report_with_evidence(
            doc_a, other_led, [('scripts/train.py', train_p)], verdict='CLEAR', name='wrong-led.md',
        )
        code, out = run(['changed', doc_a, doc_new, '--old-ledger', old, '--new-ledger', new, '--old-report', wrong_led_report])
        self.assertEqual(code, 2, out)
        self.assertIn('its verdict ledger sha256 does not match --old-ledger', out)

        bad_ev = verdict_obj([cc.sha256(doc_a)], cc.sha256(old))
        bad_ev['evidence'] = [{'sha256': cc.sha256(train_p)}]
        bad_ev_report = self.write('bad-ev.md', fill_round(report_text(bad_ev), 1))
        code, out = run(['changed', doc_a, doc_new, '--old-ledger', old, '--new-ledger', new, '--old-report', bad_ev_report])
        self.assertEqual(code, 2, out)
        self.assertIn('verdict.evidence[0] needs "path"', out)

        os.remove(r2_other_doc)
        self.write('scripts/train.py', 'lr = 0.01\n')
        r1 = self.report_with_evidence(doc_a, old, [('scripts/train.py', train_p)], verdict='CHANGES', name='verify-r1.md')
        self.write('scripts/train.py', 'lr = 0.99\n')
        self.report_with_evidence(doc_a, old, [('scripts/train.py', train_p)], verdict='CHANGES', name='verify-r2.md')

        code, out = run(['changed', doc_a, doc_new, '--old-ledger', old, '--new-ledger', new])
        self.assertEqual(code, 0, out)
        self.assertIn('ambiguous prior reports (verify-r1.md, verify-r2.md)', out)
        self.assertIn('Claims changed, added or removed: mae', out)
        self.assertIn('Claims derived from them: doubled', out)

        code, out = run(['changed', doc_a, doc_new, '--old-ledger', old, '--new-ledger', new, '--old-report', r1])
        self.assertEqual(code, 0, out)
        self.assertIn('Evidence files changed: scripts/train.py (code on s: digest changed)', out)
        self.assertIn('Claims changed, added or removed: mae', out)

        self.write('scripts/train.py', 'lr = 0.01\n')
        code, out = run(['changed', doc_a, doc_a, '--old-ledger', old, '--new-ledger', new, '--old-report', r1])
        self.assertEqual(code, 0, out)
        self.assertIn('Evidence files changed: none', out)

        for folder in ('d1', 'd2'):
            os.makedirs(os.path.join(self.dir, folder), exist_ok=True)
        d1_train = self.write('d1/train.py', 'v = 1\n')
        d2_train = self.write('d2/train.py', 'v = 2\n')
        snap_src = {'s': {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-23T17:00:00-07:00', 'code': 'train.py'}}
        d1_led = self.write('d1/claims.json', {'sources': snap_src, 'claims': claims})
        d2_led = self.write('d2/claims.json', {'sources': snap_src, 'claims': claims})
        self.report_with_evidence(doc_a, d1_led, [('train.py', d1_train)], verdict='CHANGES', name='d1/verify-r1.md')
        self.report_with_evidence(doc_a, d1_led, [('train.py', d2_train)], verdict='CLEAR', name='d2/verify-r2.md')
        code, out = run(['changed', doc_a, doc_a, '--old-ledger', d1_led, '--new-ledger', d2_led])
        self.assertEqual(code, 0, out)
        self.assertIn('Evidence files changed: train.py (code on s: digest changed)', out)
        self.assertIn('Claims changed, added or removed: mae', out)

    def test_evidence_binding_keeps_declared_lexical_paths_and_rejects_symlink_swaps(self):
        real1 = self.write('real1.py', 'model = "v1"\n')
        real2 = self.write('real2.py', 'model = "v2"\n')
        link_a = os.path.join(self.dir, 'a.py')
        link_b = os.path.join(self.dir, 'b.py')
        os.symlink(real1, link_a)
        os.symlink(real2, link_b)
        self.write('t.csv', 'k,v\nmae,10\n')
        src = {'s': {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-23T17:00:00-07:00',
                     'code': ['./a.py', 'b.py']}}
        claims = [{'id': 'mae', 'value': 10, 'source': 's'}, {'id': 'doubled', 'value': 20, 'expr': 'mae * 2'}]
        led = self.write('claims.json', {'ask': ASK, 'sources': src, 'claims': []})
        doc = self.write('d.md', 'Nothing here.')

        code, out = run(['check', led, doc])
        self.assertEqual(code, 0, out)
        self.assertIn(f'NOTE evidence  s (code): {cc.sha256(real1)}  a.py', out)
        self.assertIn(f'NOTE evidence  s (code): {cc.sha256(real2)}  b.py', out)
        self.assertNotIn('real1.py', out)
        self.assertNotIn('real2.py', out)

        target_report = self.published_with_evidence(doc, led, [(real1, real1), (real2, real2)])
        code, out = run(['receipt', target_report, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('./a.py (code on source s) is not the file that was verified', out)
        self.assertIn('b.py (code on source s) is not the file that was verified', out)

        declared_report = self.published_with_evidence(doc, led, [('a.py', link_a), ('b.py', link_b)])
        code, out = run(['receipt', declared_report, led, doc])
        self.assertEqual(code, 0, out)

        chg_led = self.write('chg.json', {'sources': src, 'claims': claims})
        chg_report = self.report_with_evidence(doc, chg_led, [('a.py', link_a), ('b.py', link_b)], name='verify-chg.md')
        code, out = run(['changed', doc, doc, '--old-ledger', chg_led, '--new-ledger', chg_led, '--old-report', chg_report])
        self.assertEqual(code, 0, out)
        self.assertIn('Evidence files changed: none', out)

        os.unlink(link_a)
        os.unlink(link_b)
        os.symlink(real2, link_a)
        os.symlink(real1, link_b)

        for rep in (declared_report, target_report):
            code, out = run(['receipt', rep, led, doc])
            self.assertEqual(code, 1, (rep, out))
            self.assertIn('./a.py (code on source s) is not the file that was verified', out)
            self.assertIn('b.py (code on source s) is not the file that was verified', out)

        code, out = run(['changed', doc, doc, '--old-ledger', chg_led, '--new-ledger', chg_led, '--old-report', chg_report])
        self.assertEqual(code, 0, out)
        self.assertIn('./a.py (code on s: digest changed)', out)
        self.assertIn('b.py (code on s: digest changed)', out)
        self.assertIn('Claims changed, added or removed: mae', out)
        self.assertIn('Claims derived from them: doubled', out)

        os.makedirs(os.path.join(self.dir, 'scripts'), exist_ok=True)
        train_p = self.write('scripts/train.py', 'lr = 0.01\n')
        sub_led = self.write('sub_claims.json', {
            'sources': {'s': {'type': 'file', 'path': 't.csv', 'as_of': '2026-09-23T17:00:00-07:00',
                              'code': 'scripts/train.py'}},
            'claims': [],
        })
        wrong_base_report = self.published_with_evidence(doc, sub_led, [('train.py', train_p)])
        fixed_base_report = self.published_with_evidence(doc, sub_led, [('scripts/train.py', train_p)])
        prev_cwd = os.getcwd()
        try:
            os.chdir(os.path.join(self.dir, 'scripts'))
            code, out = run(['receipt', wrong_base_report, sub_led, doc])
            self.assertEqual(code, 1, out)
            self.assertIn('scripts/train.py (code on source s) is not the file that was verified', out)
            code, out = run(['receipt', fixed_base_report, sub_led, doc])
            self.assertEqual(code, 0, out)
        finally:
            os.chdir(prev_cwd)



BUDGET_UNDER_TEST = 4
T0 = cc.dt.datetime(2026, 12, 9, 12, 0, tzinfo=cc.dt.timezone.utc)


def at(minutes):
    return mock.patch.object(cc, '_now', return_value=T0 + cc.dt.timedelta(minutes=minutes))


class Rounds(ReceiptCase):
    """verify gives a deliverable four rounds, the fourth checking a cut, and a 45-minute wall clock, both
    counted from one deliverable-wide log that no new folder, new ID or skipped step resets."""

    def setUp(self):
        super().setUp()
        self.use_config({'max_rounds': 4, 'deliverable_deadline_minutes': 45, 'deadline_minutes': 18})

    def start(self, *extra, led=None, docs=None):
        code, self.last = self.start_subagent(led or self.led, docs or [self.doc], 'other', 'high', 'anthropic', *extra)
        self.assertEqual(code, 5, self.last)
        return self.last

    def refused(self, led=None):
        code, out = self.start_subagent(led or self.led, [self.doc], 'other', 'high', 'anthropic')
        self.assertEqual(code, 1, out)
        return out

    def report_name(self):
        return re.search(r'It writes (verify-r\d+)\.draft\.md', self.last).group(1) + '.md'

    def collect(self, verdict='CHANGES', led=None, docs=None):
        led, docs = led or self.led, docs or [self.doc]
        n = int(re.search(r'SUBAGENT round (\d+)', self.last).group(1))
        folder = os.path.dirname(os.path.abspath(led))
        items = [blocking(bid=f'B{n}')] if verdict == 'CHANGES' else []
        text = report_text(verdict_obj([cc.sha256(d) for d in docs], cc.sha256(led), items=items))
        with open(os.path.join(folder, self.report_name()[:-3] + '.draft.md'), 'w', encoding='utf-8') as fh:
            fh.write(fill_round(text, n))
        return run(['verify', led, *docs, '--collect'])

    def events(self):
        with open(os.path.join(self.state, DID + '.log'), encoding='utf-8') as fh:
            return [json.loads(line) for line in fh]

    def assert_silent_to_the_person(self, out):
        self.assertNotIn('Post this', out)
        self.assertIn('post nothing about this round to the person', out)

    def test_three_rounds_then_the_cut_then_end(self):
        for n in range(1, 4):
            out = self.start()
            self.assertIn(f'ROUND {n} of 4: the verifier writes the report', out)
            self.assert_silent_to_the_person(out)
            self.assertEqual(self.collect()[0], 1)
        self.assertIn("If it doesn't end CLEAR, round 4 is the cut.", out)
        out = self.start()
        self.assertIn('ROUND 4 of 4 is the cut round, and the last.', out)
        self.collect()
        out = self.refused()
        self.assertIn('END: the cut round has run; no verifier round starts. Ship the verified core through '
                      '`terminal`', out)
        self.assertIn('"Not sent: blocked by"', out)
        self.assertEqual([e['round'] for e in self.events() if e['event'] == 'start'], [1, 2, 3, 4])
        code, out = run(['round', self.led])
        self.assertEqual(code, 1, out)
        self.assertIn('END: the cut round has run', out)

    def test_a_receipt_never_resets_the_count(self):
        self.start()
        self.assertEqual(self.collect('CLEAR')[0], 0)
        self.assertIn('ROUND 2 of 4', self.start())

    def test_a_start_with_no_report_counts(self):
        self.start()
        out = self.start()
        self.assertIn('NOTE no report  verify-r1.md was never published, so that attempt counts', out)
        self.assertIn('ROUND 2 of 4', out)

    def test_a_cut_that_times_out_ends(self):
        self.start('--cut')
        self.assertIn('END: the cut round has run', self.refused())

    def test_an_unreachable_cut_stays_the_cut_on_retry(self):
        self.start('--cut')
        self.assertEqual(run(['round', self.led, '--unreachable', self.report_name()])[0], 0)
        self.assertIn('is the cut round, and the last', self.start())
        self.collect()
        self.assertIn('END: the cut round has run', self.refused())

    def test_an_unreachable_verifier_costs_no_round_and_ends_after_three_retries(self):
        self.start()
        code, out = run(['round', self.led, '--unreachable', self.report_name()])
        self.assertEqual(code, 0, out)
        self.assertIn('UNREACHABLE round 1 does not count against the round budget (the wall clock still runs). '
                      'Retry silently: post nothing to the person.', out)
        self.assertIn('3 more at most', out)
        for retries_left in (2, 1, 0):
            self.assertIn('ROUND 1 of 4', self.start())
            code, out = run(['round', self.led, '--unreachable', self.report_name()])
            if retries_left:
                self.assertEqual(code, 0, out)
                self.assertIn(f'{retries_left} more at most', out)
        self.assertEqual(code, 1, out)
        self.assertIn('END: the verifier was unreachable 4 times in a row; no verifier round starts', out)
        self.assertIn('END: the verifier was unreachable 4 times', self.refused())

    def test_unreachable_marks_only_the_last_start_by_name_before_its_report(self):
        self.assertEqual(run(['round', self.led, '--unreachable', 'verify-r1.md'])[0], 2)
        self.start()
        self.assertEqual(run(['round', self.led, '--unreachable', 'verify-r9.md'])[0], 2)
        self.collect()
        self.assertEqual(run(['round', self.led, '--unreachable', 'verify-r1.md'])[0], 2)
        self.assertEqual([e['event'] for e in self.events()], ['open', 'start', 'complete'])

    def test_a_new_folder_never_resets_the_count(self):
        for _ in range(2):
            self.start()
            self.collect()
        os.makedirs(os.path.join(self.dir, 'fresh-folder'))
        led = self.write('fresh-folder/claims.json', {'sources': {}, 'claims': []})
        out = self.start(led=led)
        self.assertIn('ROUND 3 of 4', out)
        self.assertIn('report verify-r3.md', out)
        self.start(led=led)
        self.assertIn('END: the cut round has run', self.refused(led=led))

    def test_a_new_id_for_the_same_request_is_refused(self):
        self.start()
        os.makedirs(os.path.join(self.dir, 'other'))
        led = self.write('other/claims.json', {'ask': {**ASK, 'deliverable_id': 'renamed-deliverable'},
                                               'sources': {}, 'claims': []})
        code, out = self.start_subagent(led, [self.doc], 'other')
        self.assertEqual(code, 2, out)
        self.assertIn(f'this request and its source are already deliverable "{DID}"', out)
        bare = self.write('other/bare.json', {'ask': {k: v for k, v in ASK.items() if k != 'deliverable_id'},
                                              'sources': {}, 'claims': []})
        code, out = self.start_subagent(bare, [self.doc], 'other')
        self.assertEqual(code, 2, out)
        self.assertIn('"ask.deliverable_id" names the deliverable', out)

    def test_the_wall_clock_trips_across_folders_and_the_last_fitting_round_is_the_cut(self):
        with at(0):
            self.start()
        with at(5):
            self.collect()
        with at(30):
            out = self.start()
        self.assertIn('ROUND 2 of 4 is the cut round, and the last (the wall clock leaves room for one more run)', out)
        start = [e for e in self.events() if e['event'] == 'start'][-1]
        self.assertEqual(start['deadline_at'], '2026-12-09T12:45:00+00:00')
        with at(46):
            code, out = self.collect()
        self.assertEqual(code, 4, out)
        self.assertIn('VERDICT: TIMEOUT', out)
        os.makedirs(os.path.join(self.dir, 'later'))
        led = self.write('later/claims.json', {'sources': {}, 'claims': []})
        with at(46):
            out = self.refused(led=led)
        self.assertIn('END: the cut round has run', out)

    def test_the_wall_clock_alone_ends_the_deliverable(self):
        with at(0):
            self.start()
            self.collect()
        with at(44):
            code, out = run(['round', self.led])
        self.assertEqual(code, 0, out)
        self.assertIn('has used 1 of 4 rounds and has 1 min of its 45-minute wall clock left', out)
        with at(45):
            out = self.refused()
        self.assertIn('END: the wall-clock budget is spent, 45 min since the first round started (the circuit '
                      'breaker is 45 min)', out)

    def test_the_budget_is_fixed_when_the_first_round_starts(self):
        self.start()
        self.use_config({'max_rounds': 40, 'deliverable_deadline_minutes': 4500})
        self.assertIn('ROUND 2 of 4', self.start())

    def test_a_report_that_skipped_verify_gets_no_receipt(self):
        hand = self.write('verify-r1.md', fill_round(self.report(), 1))
        code, out = run(['receipt', hand, self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('was not started by verify for deliverable', out)
        self.start()
        with open(os.path.join(self.dir, self.report_name()), 'w', encoding='utf-8') as fh:
            fh.write(fill_round(self.report(), 1))
        code, out = run(['receipt', os.path.join(self.dir, self.report_name()), self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('was not published by verify with these bytes', out)

    def test_a_report_edited_after_publishing_gets_no_receipt(self):
        self.start()
        self.assertEqual(self.collect('CLEAR')[0], 0)
        report = os.path.join(self.dir, self.report_name())
        with open(report, 'a', encoding='utf-8') as fh:
            fh.write('\nedited\n')
        code, out = run(['receipt', report, self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('was not published by verify with these bytes', out)

    def test_a_new_name_never_repeats_one_the_log_holds(self):
        self.start()
        self.collect()
        os.remove(os.path.join(self.dir, 'verify-r1.md'))
        self.assertIn('report verify-r2.md', self.start())

    def test_a_new_round_never_names_an_existing_report(self):
        for name in ('verify-r1.md', 'verify-r2.md'):
            self.write(name, 'an older report')
        self.assertIn('ROUND 1 of 4: the verifier writes the report verify-r3.md', self.start())

    def test_an_id_another_deliverable_holds_is_refused_and_a_reworded_request_keeps_its_own(self):
        os.makedirs(os.path.join(self.dir, 'quick'))
        quick = self.write('quick/claims.json', {'ask': {**ASK, 'deliverable_id': 'quick-check',
                                                         'request': 'How many stores opened in March?'},
                                                 'sources': {}, 'claims': []})
        self.start(led=quick)
        self.start()
        self.write('claims.json', {'ask': {**ASK, 'deliverable_id': 'quick-check'}, 'sources': {}, 'claims': []})
        code, out = self.start_subagent(self.led, [self.doc], 'other')
        self.assertEqual(code, 2, out)
        self.assertIn(f'this request and its source are already deliverable "{DID}"', out)
        self.write('claims.json', {'ask': {**ASK, 'request': ASK['request'] + ' Split by channel.'},
                                   'sources': {}, 'claims': []})
        self.assertIn('ROUND 2 of 4', self.start())

    def test_a_start_after_the_cut_round_ran_stops_every_command(self):
        self.start('--cut')
        self.collect()
        first = next(e for e in self.events() if e['event'] == 'start')
        with open(os.path.join(self.state, DID + '.log'), 'a', encoding='utf-8') as fh:
            fh.write(json.dumps({**first, 'round': 2, 'report': 'verify-r2.md', 'cut': False}) + '\n')
        code, out = run(['round', self.led])
        self.assertEqual(code, 2, out)
        self.assertIn('a round starts after the cut round ran', out)

    def test_a_timed_out_or_overdue_start_cannot_be_marked_unreachable(self):
        with at(0):
            self.start()
        with at(19):
            code, out = run(['verify', self.led, self.doc, '--collect'])
            self.assertEqual(code, 4, out)
            self.assertEqual(run(['verify', self.led, self.doc, '--collect'])[0], 4)
            code, out = run(['round', self.led, '--unreachable', self.report_name()])
        self.assertEqual(code, 2, out)
        self.assertIn(f'{self.report_name()} timed out: the verifier had its run, so the start counts', out)
        self.assertEqual([e['event'] for e in self.events()], ['open', 'start', 'timeout'])
        with at(20):
            self.start()
        with at(39):
            code, out = run(['round', self.led, '--unreachable', self.report_name()])
        self.assertEqual(code, 2, out)
        self.assertIn('is past its run\'s deadline', out)

    def test_a_deadline_that_is_not_a_finite_positive_number_starts_nothing(self):
        for bad in ('nan', 'inf', '0'):
            code, out = self.start_subagent(self.led, [self.doc], 'other', 'high', 'anthropic',
                                            '--deadline-minutes', bad)
            self.assertEqual(code, 2, (bad, out))
            self.assertIn('--deadline-minutes must be a positive finite number', out)
        self.assertFalse(os.path.exists(os.path.join(self.state, DID + '.log')))

    def test_an_edited_log_stops_every_command(self):
        self.start()
        with open(os.path.join(self.state, DID + '.log'), 'a', encoding='utf-8') as fh:
            fh.write('{"event": "start", "round": 7}\n')
        code, out = self.start_subagent(self.led, [self.doc])
        self.assertEqual(code, 2, out)
        self.assertIn('leave it as written', out)
        self.assertEqual(run(['round', self.led])[0], 2)

    def test_a_leftover_grants_file_is_never_opened(self):
        self.write('more-rounds.json', {'grants': [{'rounds': [5], 'words': 'one more', 'from': 'the thread'}]})
        notes = self.write('notes.md', 'notes')
        probe = ('import os, runpy, sys\n'
                 'def hook(event, args):\n'
                 '    if event == "open" and os.path.basename(str(args[0])) == "more-rounds.json":\n'
                 '        os._exit(99)\n'
                 'sys.addaudithook(hook)\n'
                 'sys.argv = [sys.argv[1], *sys.argv[2:]]\n'
                 'runpy.run_path(sys.argv[0], run_name="__main__")\n')
        codes = []
        for _ in range(BUDGET_UNDER_TEST + 1):
            p = subprocess.run([sys.executable, '-I', '-B', '-c', probe, cc.__file__, 'verify', self.led, self.doc,
                                '--notes', notes, '--author-family', 'anthropic', '--runner', 'subagent',
                                '--verifier-family', 'openai', '--verifier-model', 'm', '--verifier-effort', 'high'],
                               cwd=self.dir, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60,
                               env={'PATH': os.environ.get('PATH', ''), cc.STATE_ENV: self.state})
            codes.append(p.returncode)
        self.assertEqual(codes, [5] * BUDGET_UNDER_TEST + [1])

    def test_simultaneous_starts_spend_the_budget_once(self):
        notes = self.write('notes.md', 'notes')
        cmd = [sys.executable, '-I', '-B', cc.__file__, 'verify', self.led, self.doc, '--notes', notes,
               '--author-family', 'anthropic', '--runner', 'subagent', '--verifier-family', 'openai',
               '--verifier-model', 'm', '--verifier-effort', 'high']
        procs = [subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, cwd=self.dir,
                                  env={'PATH': os.environ.get('PATH', ''), cc.STATE_ENV: self.state})
                 for _ in range(8)]
        codes = sorted(p.wait(timeout=60) for p in procs)
        for p in procs:
            p.stdout.close()
        self.assertEqual(codes, [1] * 4 + [5] * 4)
        self.assertEqual([e['round'] for e in self.events() if e['event'] == 'start'], [1, 2, 3, 4])


class SubagentRunner(ReceiptCase):
    """verify is the one way to run a verifier: a subagent gets its prompt from verify, its report is published
    by verify --collect inside the deadline, and the receipt stamps its family, model and effort."""

    def test_the_prompt_is_the_brief_with_this_round_and_the_family(self):
        code, out = self.start_subagent(self.led, [self.doc], 'anthropic', 'high', 'anthropic')
        self.assertEqual(code, 5, out)
        self.assertIn('This is a SAME-FAMILY CHECK and the receipt says so.', out)
        with open(os.path.join(self.dir, 'verify-r1.prompt.md'), encoding='utf-8') as fh:
            prompt = fh.read()
        with open(cc.VERIFIER_BRIEF, encoding='utf-8') as fh:
            self.assertTrue(prompt.startswith(fh.read().rstrip()))
        self.assertIn(f'Deliverable: {DID}. This is round 1.', prompt)
        self.assertIn('"verifier": {"family": "anthropic", ...}, "round": 1', prompt)
        self.assertIn(os.path.join(self.dir, 'verify-r1.draft.md'), prompt)

    def test_a_subagent_needs_its_family_model_and_effort(self):
        notes = self.write('notes.md', 'n')
        code, out = run(['verify', self.led, self.doc, '--notes', notes, '--author-family', 'anthropic',
                         '--runner', 'subagent'])
        self.assertEqual(code, 2, out)
        self.assertIn('a subagent verifier needs --verifier-family, --verifier-model, --verifier-effort', out)
        self.assertFalse(os.path.exists(os.path.join(self.state, DID + '.log')))

    def test_a_low_effort_subagent_is_stamped_low_effort(self):
        code, out = self.receipt(family='same', effort='low')
        self.assertEqual(code, 0, out)
        self.assertIn('[SAME-FAMILY CHECK, LOW-EFFORT CHECK: say so in the stamp]', out)
        self.assertIn('at low effort via subagent', out)

    def test_a_medium_effort_subagent_meets_default_min_effort(self):
        code, out = self.receipt(family='other', effort='medium')
        self.assertEqual(code, 0, out)
        self.assertNotIn('LOW-EFFORT CHECK', out)
        self.assertIn('effort at or above medium', out)

    def test_the_stamp_takes_the_lower_of_the_asked_and_reported_effort(self):
        text = self.report(family='other', effort='xhigh')
        path, code, out = self.publish(text, self.led, [self.doc], family='other', effort='low')
        self.assertIn('LOW-EFFORT CHECK', out)
        self.assertIn('at low effort via subagent', out)

    def test_collect_without_an_open_subagent_round_is_refused(self):
        code, out = run(['verify', self.led, self.doc, '--collect'])
        self.assertEqual(code, 2, out)
        self.assertIn('there is none', out)

    def test_collect_before_the_draft_exists_says_so_and_after_the_deadline_times_out(self):
        with at(0):
            self.assertEqual(self.start_subagent(self.led, [self.doc])[0], 5)
            code, out = run(['verify', self.led, self.doc, '--collect'])
        self.assertEqual(code, 3, out)
        self.assertIn('the subagent has not written its report', out)
        self.write('verify-r1.draft.md', fill_round(self.report(), 1))
        with at(2):
            code, out = run(['verify', self.led, self.doc, '--collect'])
        self.assertEqual(code, 4, out)
        self.assertIn('VERDICT: TIMEOUT', out)
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'verify-r1.md')))


FRESH_ID = '0190a1b2-3c4d-7e5f-8a6b-7c8d9e0f1a2b'
FAKE_CODEX = r'''#!/usr/bin/env python3
import json, os, re, shutil, subprocess, sys, time
FRESH_ID = '0190a1b2-3c4d-7e5f-8a6b-7c8d9e0f1a2b'
prompt = sys.stdin.read()
argv = sys.argv[1:]
done = argv[argv.index('--output-last-message') + 1]
open(done, 'w').close()
record = {'argv': argv, 'prompt': prompt, 'pid': os.getpid(), 'cwd': os.getcwd(), 'path': os.environ['PATH']}
with open(os.environ['FAKE_RECORD'] + '.calls', 'a') as fh:
    fh.write(json.dumps(record) + '\n')
resumed = argv[2] if argv[1] == 'resume' else None
if resumed and os.environ.get('FAKE_RESUME') == 'fail':
    print(f'Error: no rollout found for thread id {resumed}', flush=True)
    sys.exit(1)
mode = os.environ['FAKE_MODE']
if mode == 'group-child-orphaned':
    child = subprocess.Popen([sys.executable, '-c',
        'import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(120)'])
    record['child'] = child.pid
if mode == 'grandchild-after-exit':
    child = subprocess.Popen([sys.executable, '-c',
        'import signal, subprocess, sys, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(4.0); '
        'g = subprocess.Popen([sys.executable, "-c", "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(120)"]); '
        'open(sys.argv[1], "w").write(str(g.pid)); time.sleep(120)', os.environ['FAKE_RECORD'] + '.grandchild'],
        start_new_session=True)
    record['child'] = child.pid
    time.sleep(1.0)
if mode in ('stubborn-child', 'setsid-child'):
    child = subprocess.Popen([sys.executable, '-c',
        'import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(120)'],
        start_new_session=(mode == 'setsid-child'))
    record['child'] = child.pid
    time.sleep(1.5)
with open(os.environ['FAKE_RECORD'], 'w') as fh:
    json.dump(record, fh)
report = re.search(r'Write your report to (\S+) and to no other', prompt).group(1)
round_no = re.search(r'This is round (\d+)\.', prompt).group(1)

def put(dst):
    with open(os.environ['FAKE_REPORT'], encoding='utf-8') as fh:
        text = fh.read()
    text = text.replace('__ROUND__', round_no).replace('__BASIS__', 'initial' if round_no == '1' else 'changed_line')
    with open(dst, 'w', encoding='utf-8') as fh:
        fh.write(text)

def finish_turn(write_report=True):
    if write_report:
        put(report)
    with open(done, 'w') as fh:
        fh.write('Report written.')

if mode == 'no-report':
    print('stream error: usage limit reached', flush=True)
    sys.exit(1)
if mode == 'crash-after-draft':
    put(report)
    sys.exit(1)
print('OpenAI Codex v0.0.0-fake', flush=True)
print('--------', flush=True)
print('model: gpt-fake-astra', flush=True)
if os.environ.get('FAKE_EFFORT', 'medium') != 'none':
    print('reasoning effort: ' + os.environ.get('FAKE_EFFORT', 'medium'), flush=True)
if os.environ.get('FAKE_SESSION', 'printed') != 'none':
    print('session id: ' + (resumed or os.environ.get('FAKE_SESSION', FRESH_ID)), flush=True)
print('--------', flush=True)
if os.environ.get('FAKE_TOUCH'):
    with open(os.environ['FAKE_TOUCH'], 'a') as fh:
        fh.write('edited during the run\n')
if mode == 'done-then-linger':
    finish_turn()
elif mode == 'stubborn-child':
    finish_turn()
    sys.exit(0)
elif mode == 'setsid-child':
    finish_turn()
elif mode == 'group-child-orphaned':
    put(report)
    sys.exit(0)
elif mode == 'grandchild-after-exit':
    time.sleep(1.5)
    finish_turn()
    sys.exit(0)
elif mode == 'direct-then-hang':
    put(report.replace('.draft.md', '.md'))
elif mode == 'draft-only':
    put(report)
elif mode == 'turn-no-report':
    finish_turn(write_report=False)
    sys.exit(0)
elif mode == 'late':
    time.sleep(float(os.environ['FAKE_DELAY']))
    finish_turn()
    sys.exit(0)
time.sleep(120)
'''


class Verify(ReceiptCase):
    """verify runs one blocking round: it returns when the verifier's turn ends, never waits on a verifier
    that lingers after it, stops the whole process group, passes nothing from an unfinished or late run,
    and takes model, effort and tier from verifier.json."""

    def setUp(self):
        super().setUp()
        self.bin = os.path.join(self.dir, 'bin')
        os.makedirs(self.bin)
        with open(os.path.join(self.bin, 'codex'), 'w', encoding='utf-8') as fh:
            fh.write(FAKE_CODEX)
        os.chmod(os.path.join(self.bin, 'codex'), 0o755)
        self.record = os.path.join(self.dir, 'record.json')
        self.notes = self.write('notes.md', 'Round notes from the author.')
        self.config({})
        self.addCleanup(self.kill_leftovers)

    @staticmethod
    def kill_quietly(pid):
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid, 9)

    def kill_leftovers(self):
        if os.path.exists(self.record):
            rec = self.launched()
            for pid in (rec['pid'], rec.get('child')):
                with contextlib.suppress(ProcessLookupError, TypeError):
                    os.kill(pid, 9)

    def config(self, cfg):
        self.use_config(cfg)

    def report(self, *args, effort='medium', **kw):
        return super().report(*args, effort=effort, **kw)

    def env(self, mode, **extra):
        return {'PATH': self.bin + os.pathsep + '/usr/bin:/bin', 'HOME': self.dir,
                'FAKE_MODE': mode, 'FAKE_RECORD': self.record, cc.STATE_ENV: self.state,
                'FAKE_REPORT': self.write('clear-report.md', self.report()), **extra}

    def verify(self, mode, *extra, **env_extra):
        with mock.patch.dict(os.environ, self.env(mode, **env_extra), clear=True), \
                mock.patch.object(cc, 'VERIFIER_CONFIG', self.cfg):
            began = time.monotonic()
            code, out = run(['verify', self.led, self.doc, '--notes', self.notes, '--author-family', 'anthropic', *extra])
            return code, out, time.monotonic() - began

    def launched(self):
        with open(self.record, encoding='utf-8') as fh:
            return json.load(fh)

    def assert_gone(self, pid):
        with self.assertRaises(ProcessLookupError):
            os.kill(pid, 0)

    def test_returns_when_the_turn_ends_while_the_verifier_lingers(self):
        code, out, took = self.verify('done-then-linger')
        self.assertEqual(code, 0, out)
        self.assertLess(took, 20, out)
        self.assertIn('VERDICT: CLEAR (verify-r1.md)', out)
        self.assertIn('RESULT: PASS', out)
        self.assertIn('verifier run model: gpt-fake-astra', out)
        self.assert_gone(self.launched()['pid'])

    def test_a_descendant_that_ignores_sigterm_dies_after_its_leader_exits(self):
        code, out, _ = self.verify('stubborn-child')
        self.assertEqual(code, 0, out)
        self.assert_gone(self.launched()['child'])

    def test_a_tool_child_in_its_own_session_is_stopped_too(self):
        code, out, _ = self.verify('setsid-child')
        self.assertEqual(code, 0, out)
        child = self.launched()['child']
        self.assertNotEqual(os.getpgid(os.getpid()), child)
        self.assert_gone(child)

    @staticmethod
    def stuck_wait(timeout=None):
        time.sleep(30 if timeout is None else timeout)
        raise subprocess.TimeoutExpired('verifier', timeout)

    def test_a_tool_child_started_by_a_tracked_tool_after_the_launcher_exits_is_stopped(self):
        code, out, _ = self.verify('grandchild-after-exit')
        self.assertEqual(code, 0, out)
        self.assert_gone(self.launched()['child'])
        with open(self.record + '.grandchild', encoding='utf-8') as fh:
            grandchild = int(fh.read())
        self.addCleanup(self.kill_quietly, grandchild)
        self.assert_gone(grandchild)

    def test_a_group_child_orphaned_before_any_scan_is_still_stopped(self):
        with mock.patch.object(cc, '_track'):
            code, out, _ = self.verify('group-child-orphaned')
        self.assertEqual(code, 0, out)
        self.assert_gone(self.launched()['child'])

    def test_without_proc_the_verifier_is_still_signalled(self):
        proc = subprocess.Popen([sys.executable, '-c', 'import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)'],
                                start_new_session=True)
        self.addCleanup(self.kill_quietly, proc.pid)
        with mock.patch.object(cc, '_proc_table', return_value={}), mock.patch.object(cc, 'KILL_GRACE_SECONDS', 0.5):
            left, unsignalled = cc._stop(proc, {proc.pid: 'unknown'})
        self.assertEqual(left, [])
        self.assertIsNotNone(proc.returncode)

    def test_tracked_tools_are_signalled_through_a_pidfd_never_by_bare_pid(self):
        with mock.patch.object(cc.os, 'kill', side_effect=AssertionError('bare os.kill on a tracked pid')):
            code, out, _ = self.verify('setsid-child')
        self.assertEqual(code, 0, out)
        self.assert_gone(self.launched()['child'])

    def test_a_refused_pidfd_signal_is_named_and_cleanup_still_finishes(self):
        import signal
        with mock.patch.object(signal, 'pidfd_send_signal', side_effect=PermissionError('denied'), create=True):
            code, out, _ = self.verify('setsid-child')
        child = self.launched()['child']
        self.addCleanup(self.kill_quietly, child)
        self.assertEqual(code, 0, out)
        self.assertIn(f'verifier tool processes [{child}] outside its process group could not be signalled', out)
        self.assert_gone(self.launched()['pid'])

    def test_without_pidfd_tracked_tools_are_skipped_and_named(self):
        with mock.patch.object(cc.os, 'pidfd_open', None, create=True):
            code, out, _ = self.verify('setsid-child')
        child = self.launched()['child']
        self.addCleanup(self.kill_quietly, child)
        self.assertEqual(code, 0, out)
        self.assertIn(f'verifier tool processes [{child}] outside its process group could not be signalled', out)

    def test_a_recycled_pid_never_brings_its_children_into_cleanup(self):
        table = {100: (1, 'new-owner', 100), 101: (100, 'its-child', 100), 200: (1, 'new-owner', 200),
                 201: (200, 'its-child', 200)}
        recycled = {100: 'old-leader', 200: 'old-tool'}
        cc._track(recycled, table)
        self.assertNotIn(101, recycled)
        self.assertNotIn(201, recycled)
        same = {100: 'new-owner'}
        cc._track(same, table)
        self.assertIn(101, same)

    def test_stop_returns_on_time_when_the_verifier_cannot_be_reaped(self):
        proc = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'], start_new_session=True)
        self.addCleanup(proc.kill)
        began = time.monotonic()
        with mock.patch.object(cc, 'KILL_GRACE_SECONDS', 0.5), \
                mock.patch.object(proc, 'wait', side_effect=self.stuck_wait):
            cc._stop(proc, {})
        self.assertLess(time.monotonic() - began, 5)

    def test_a_verifier_that_exits_without_a_report_fails_loud(self):
        code, out, _ = self.verify('no-report')
        self.assertEqual(code, 3, out)
        self.assertIn('failed (status 1) before finishing its turn', out)
        self.assertIn('usage limit reached', out)
        self.assertIn('round --unreachable verify-r1.md', out)
        self.assertNotIn('PASS', out)

    def test_a_verifier_that_crashes_after_a_draft_is_not_a_pass(self):
        code, out, _ = self.verify('crash-after-draft')
        self.assertEqual(code, 3, out)
        self.assertNotIn('PASS', out)
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'verify-r1.md')))
        code, out = run(['receipt', os.path.join(self.dir, 'verify-r1.draft.md'), self.led, self.doc])
        self.assertEqual(code, 2, out)

    def test_an_openai_author_checked_by_codex_is_a_same_family_check(self):
        with mock.patch.dict(os.environ, self.env('done-then-linger'), clear=True), \
                mock.patch.object(cc, 'VERIFIER_CONFIG', self.cfg):
            code, out = run(['verify', self.led, self.doc, '--notes', self.notes, '--author-family', 'openai'])
        self.assertIn('"verifier": {"family": "openai", ...}', self.launched()['prompt'])
        self.assertEqual(code, 0, out)
        self.assertIn('STAMP: verifier gpt-fake-astra (openai) at medium effort via codex, round 1 of 50; SAME-FAMILY CHECK', out)
        self.assertIn('[SAME-FAMILY CHECK: say so in the stamp]', out)

    def test_a_run_header_without_an_effort_is_stamped_unknown_and_low_effort(self):
        code, out, _ = self.verify('done-then-linger', FAKE_EFFORT='none')
        self.assertEqual(code, 0, out)
        self.assertIn('WARNING: the run header shows no reasoning effort it recognizes', out)
        self.assertIn('at unknown effort via codex', out)
        self.assertIn('LOW-EFFORT CHECK', out)
        with open(os.path.join(self.state, DID + '.log'), encoding='utf-8') as fh:
            done = [json.loads(line) for line in fh if '"complete"' in line]
        self.assertEqual(done[0]['verifier']['effort'], 'unknown')

    def test_a_codex_timeout_is_logged_and_cannot_be_marked_unreachable(self):
        self.config({'effort': 'high', 'sandbox': 'workspace-write', 'deadline_minutes': 0.02})
        code, out, _ = self.verify('late', FAKE_DELAY='5')
        self.assertEqual(code, 4, out)
        with open(os.path.join(self.state, DID + '.log'), encoding='utf-8') as fh:
            self.assertEqual([json.loads(line)['event'] for line in fh], ['open', 'start', 'timeout'])
        code, out = run(['round', self.led, '--unreachable', 'verify-r1.md'])
        self.assertEqual(code, 2, out)
        self.assertIn('verify-r1.md timed out', out)

    def test_terminal_never_ships_a_core_from_a_resumed_round(self):
        self.verify('done-then-linger', FAKE_REPORT=self.write('changes.md', self.report(items=[blocking()])))
        code, out, _ = self.verify('done-then-linger')
        self.assertIn(f'verifier mode: resumed {FRESH_ID}\n', out)
        shutil.copy(self.doc, os.path.join(self.dir, 'verified.md'))
        shutil.copy(self.led, os.path.join(self.dir, 'verified.json'))
        with mock.patch.object(cc, '_now', return_value=cc._now() + cc.dt.timedelta(days=2)):
            code, out = run(['terminal', self.led, '--verified-ledger', os.path.join(self.dir, 'verified.json'),
                             '--pair', os.path.join(self.dir, 'verified.md'), self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('verify-r2.md came from a resumed verifier session', out)
        self.assertIn('RESULT: NOT_SENT', out)

    def test_a_report_naming_another_effort_than_its_run_is_refused(self):
        for effort in ('xhigh', 'low'):
            with self.subTest(effort):
                code, out, _ = self.verify('done-then-linger', '--fresh',
                                           FAKE_REPORT=self.write(f'{effort}.md', self.report(effort=effort)))
                self.assertEqual(code, 1, out)
                self.assertIn(f'the verdict says effort {effort}, but the run header says medium', out)

    def test_a_report_with_an_unknown_effort_is_stamped_with_the_effort_of_its_run(self):
        code, out, _ = self.verify('done-then-linger',
                                   FAKE_REPORT=self.write('unknown.md', self.report(effort='unknown')))
        self.assertEqual(code, 0, out)
        self.assertIn('STAMP: verifier gpt-fake-astra (openai) at medium effort via codex', out)
        self.assertNotIn('LOW-EFFORT CHECK', out)

    def test_a_draft_that_cannot_be_published_atomically_stays_a_draft(self):
        with mock.patch.object(cc.os, 'link', side_effect=PermissionError('no hard links here')):
            code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 2, out)
        self.assertIn('could not be published', out)
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'verify-r1.md')))
        self.assertTrue(os.path.exists(os.path.join(self.dir, 'verify-r1.draft.md')))

    def test_a_run_that_wrote_a_draft_cannot_be_marked_unreachable(self):
        self.verify('crash-after-draft')
        code, out = run(['round', self.led, '--unreachable', 'verify-r1.md'])
        self.assertEqual(code, 2, out)

    def test_an_existing_log_is_never_overwritten(self):
        log = self.write('verify-r1.log', 'an earlier run')
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 3, out)
        self.assertIn('already taken', out)
        self.assertFalse(os.path.exists(self.record))
        with open(log, encoding='utf-8') as fh:
            self.assertEqual(fh.read(), 'an earlier run')

    def test_a_report_written_straight_to_its_final_name_never_gets_a_receipt(self):
        self.config({'effort': 'high', 'sandbox': 'workspace-write', 'deadline_minutes': 0.05})
        code, out, _ = self.verify('direct-then-hang')
        self.assertEqual(code, 4, out)
        code, out = run(['receipt', os.path.join(self.dir, 'verify-r1.md'), self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('was not published by verify with these bytes', out)

    def test_an_unfinished_cross_family_report_cannot_unlock_a_same_family_clear(self):
        open_frame = {**FRAME_OK, 'choices': {'status': 'open', 'detail': 'the YTD run is missing'}}
        code, out, _ = self.verify('done-then-linger', FAKE_REPORT=self.write(
            'open.md', self.report('CHANGES', items=[blocking(category='measure')], frame=open_frame)))
        self.assertEqual(code, 1, out)
        self.config({'deadline_minutes': 0.05})
        code, out, _ = self.verify('direct-then-hang', '--fresh')
        self.assertEqual(code, 4, out)
        with mock.patch.dict(os.environ, {cc.STATE_ENV: self.state}):
            third, _, _ = self.publish(self.report(family='same'), self.led, [self.doc], family='same')
        code, out = run(['receipt', third, self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn("verify-r1.md, a cross-family round, left the Frame open", out)

    def test_a_published_report_gets_its_receipt_later_too(self):
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 0, out)
        code, out = run(['receipt', os.path.join(self.dir, 'verify-r1.md'), self.led, self.doc])
        self.assertEqual(code, 0, out)

    def test_a_report_from_an_unfinished_turn_is_never_a_pass(self):
        self.config({'effort': 'high', 'sandbox': 'workspace-write', 'deadline_minutes': 0.05})
        code, out, took = self.verify('draft-only')
        self.assertEqual(code, 4, out)
        self.assertIn('VERDICT: TIMEOUT', out)
        self.assertNotIn('PASS', out)
        self.assertLess(took, 20, out)
        self.assert_gone(self.launched()['pid'])
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'verify-r1.md')))
        code, out = run(['receipt', os.path.join(self.dir, 'verify-r1.draft.md'), self.led, self.doc])
        self.assertEqual(code, 2, out)

    def test_a_turn_that_ends_after_the_deadline_is_not_a_pass(self):
        self.config({'effort': 'high', 'sandbox': 'workspace-write', 'deadline_minutes': 0.02})
        with mock.patch.object(cc, 'POLL_SECONDS', 5):
            code, out, _ = self.verify('late', FAKE_DELAY='1.6')
        self.assertEqual(code, 4, out)
        self.assertNotIn('PASS', out)

    def test_model_effort_tier_and_sandbox_come_from_verifier_json_and_the_prompt_arrives_on_stdin(self):
        self.verify('done-then-linger')
        rec = self.launched()
        argv = rec['argv']
        self.assertEqual(argv[:10], ['exec', '-m', 'astra', '-c', 'model_reasoning_effort=medium',
                                     '-c', 'service_tier=fast', '-s', 'workspace-write',
                                     '-C'])
        self.assertEqual(argv[10:12], [self.dir, '--skip-git-repo-check'])
        self.assertEqual(argv[-1], '-')
        with open(cc.VERIFIER_BRIEF, encoding='utf-8') as fh:
            self.assertTrue(rec['prompt'].startswith(fh.read().rstrip()))
        self.assertIn('Round notes from the author.', rec['prompt'])
        self.assertIn('"verifier": {"family": "openai", ...}, "round": 1', rec['prompt'])

    def test_a_codex_in_the_deliverable_folder_never_runs(self):
        planted = os.path.join(self.dir, 'codex')
        with open(planted, 'w', encoding='utf-8') as fh:
            fh.write('#!/bin/sh\ntouch "$0.ran"\nexit 1\n')
        os.chmod(planted, 0o755)
        code, out, _ = self.verify('done-then-linger', PATH=os.pathsep + self.bin + os.pathsep + '/usr/bin:/bin')
        self.assertEqual(code, 0, out)
        self.assertFalse(os.path.exists(planted + '.ran'))

    def marker(self):
        path = self.write('dockerenv', '')
        return mock.patch.object(cc, 'CONTAINER_MARKER', path)

    def test_a_host_shell_with_the_assistant_variable_stays_workspace_write(self):
        with mock.patch.object(cc, 'CONTAINER_MARKER', os.path.join(self.dir, 'absent')):
            self.verify('done-then-linger', NANOCLAW_ASSISTANT_NAME='Agent')
        argv = self.launched()['argv']
        self.assertEqual(argv[argv.index('-s') + 1], 'workspace-write')

    def test_inside_an_agent_container_the_verifier_gets_the_container_sandbox(self):
        with self.marker():
            self.verify('done-then-linger', NANOCLAW_ASSISTANT_NAME='Agent')
        argv = self.launched()['argv']
        self.assertEqual(argv[argv.index('-s') + 1], 'danger-full-access')

    def test_inside_a_container_a_config_without_a_container_sandbox_is_refused(self):
        self.config({'container_sandbox': None})
        with self.marker():
            code, out, _ = self.verify('done-then-linger', NANOCLAW_ASSISTANT_NAME='Agent')
        self.assertEqual(code, 2, out)
        self.assertIn('needs "container_sandbox"', out)

    def test_a_config_without_a_sandbox_is_refused_before_any_round(self):
        self.config({'sandbox': None})
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 2, out)
        self.assertIn('needs "sandbox"', out)
        self.assertFalse(os.path.exists(os.path.join(self.state, DID + '.log')))

    def test_a_config_without_a_model_is_refused_before_any_round(self):
        self.config({'model': None})
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 2, out)
        self.assertIn('"model" must be a non-empty string', out)
        self.assertFalse(os.path.exists(os.path.join(self.state, DID + '.log')))

    def test_shipped_verifier_config_loads_with_expected_defaults(self):
        shipped = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(cc.__file__))), 'verifier.json')
        with open(shipped, encoding='utf-8') as fh:
            raw = json.load(fh)
        with mock.patch.object(cc, 'VERIFIER_CONFIG', shipped):
            cfg = cc._verifier_config()
        self.assertEqual(cfg['model'], raw['model'])
        self.assertEqual(cfg['effort'], raw['effort'])
        self.assertEqual(cfg['min_effort'], raw['min_effort'])
        self.assertEqual(cfg['min_effort'], cfg['effort'])

    def test_a_signal_to_verify_stops_the_verifier_and_is_not_a_pass(self):
        import signal
        skill = os.path.join(self.dir, 'skill')
        os.makedirs(os.path.join(skill, 'scripts'))
        os.makedirs(os.path.join(skill, 'references'))
        shutil.copy(cc.__file__, os.path.join(skill, 'scripts', 'check_claims.py'))
        shutil.copy(cc.VERIFIER_BRIEF, os.path.join(skill, 'references', 'verifier-brief.md'))
        shutil.copy(self.cfg, os.path.join(skill, 'verifier.json'))
        proc = subprocess.Popen([sys.executable, '-B', os.path.join(skill, 'scripts', 'check_claims.py'), 'verify',
                                 self.led, self.doc, '--notes', self.notes, '--author-family', 'anthropic'],
                                env=self.env('draft-only'),
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        for _ in range(100):
            if os.path.exists(self.record):
                break
            time.sleep(0.1)
        proc.send_signal(signal.SIGTERM)
        out, _ = proc.communicate(timeout=30)
        self.assertEqual(proc.returncode, 128 + signal.SIGTERM, out)
        self.assertIn('CANCELLED', out)
        self.assertNotIn('PASS', out)
        self.assert_gone(self.launched()['pid'])
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'verify-r1.md')))

    def calls(self):
        with open(self.record + '.calls', encoding='utf-8') as fh:
            return [json.loads(line) for line in fh]

    def session_record(self, n):
        with open(os.path.join(self.dir, f'verify-r{n}.session'), encoding='utf-8') as fh:
            return json.load(fh)

    def session_file(self, n):
        return self.session_record(n)['session']

    def test_a_published_round_saves_its_session_and_the_next_round_resumes_it(self):
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 0, out)
        self.assertIn('verifier mode: fresh\n', out)
        self.assertEqual(self.session_file(1), FRESH_ID)
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 1, out)
        self.assertIn(f'verifier mode: resumed {FRESH_ID}\n', out)
        self.assertIn("VERDICT: CLEAR (verify-r2.md)\na resumed round can't clear; the next verify runs fresh to confirm\n",
                      out)
        self.assertIn('RESULT: FAIL', out)
        self.assertEqual([self.session_record(n)['mode'] for n in (1, 2)], ['fresh', 'resumed'])
        with open(os.path.join(self.state, DID + '.log'), encoding='utf-8') as fh:
            done = [json.loads(line) for line in fh if '"complete"' in line]
        self.assertEqual([(e['report'], e['mode'], e['sha256']) for e in done],
                         [(f'verify-r{n}.md', mode, cc.sha256(os.path.join(self.dir, f'verify-r{n}.md')))
                          for n, mode in ((1, 'fresh'), (2, 'resumed'))])
        self.assertEqual(done[0]['verifier'], {'family': 'openai', 'model': 'gpt-fake-astra', 'effort': 'medium',
                                               'requested_model': 'astra', 'requested_effort': 'medium'})
        call = self.calls()[-1]
        done = call['argv'][call['argv'].index('--output-last-message') + 1]
        self.assertEqual(call['argv'], ['exec', 'resume', FRESH_ID, '-m', 'astra', '-c', 'model_reasoning_effort=medium',
                                        '-c', 'service_tier=fast', '-c', 'sandbox_mode=workspace-write',
                                        '--skip-git-repo-check', '--output-last-message', done, '-'])
        self.assertEqual(os.path.realpath(call['cwd']), os.path.realpath(self.dir))
        self.assertEqual(self.session_file(2), FRESH_ID)
        with open(os.path.join(self.dir, 'verify-r2.log'), encoding='utf-8') as fh:
            self.assertTrue(fh.read().startswith(f'verifier mode: resumed {FRESH_ID}\n'))

    def test_the_resumed_prompt_is_one_recheck_line_then_everything_a_fresh_run_gets(self):
        self.verify('done-then-linger')
        self.verify('done-then-linger')
        fresh, resumed = self.calls()[0]['prompt'], self.calls()[-1]['prompt']
        with open(cc.VERIFIER_BRIEF, encoding='utf-8') as fh:
            brief = fh.read().rstrip()
        lead = ("Your full instructions follow for reference; this round is a re-check: follow the 'Re-check rounds' "
                'section.\n\n')
        self.assertTrue(resumed.startswith(lead + brief + '\n\n---\n## This verification\n'), resumed[:300])
        self.assertIn('\nRound notes from the author.\n', resumed)
        self.assertEqual(resumed[len(lead):], fresh.replace('verify-r1.draft.md', 'verify-r2.resumed.draft.md')
                         .replace('This is round 1.', 'This is round 2.').replace('"round": 1', '"round": 2'))
        self.assertTrue(resumed.endswith(f'Write your report to {os.path.join(self.dir, "verify-r2.resumed.draft.md")} '
                                         'and to no other report file. Do not edit the deliverables or the ledger.\n'),
                        resumed[-300:])

    def test_a_resume_that_fails_before_its_turn_falls_back_to_a_fresh_run(self):
        self.verify('done-then-linger')
        second = '0190a1b2-4d5e-7f60-8a71-b2c3d4e5f607'
        code, out, _ = self.verify('done-then-linger', FAKE_RESUME='fail', FAKE_SESSION=second)
        self.assertEqual(code, 0, out)
        self.assertIn(f'verifier mode: resumed {FRESH_ID}\nverifier mode: fresh (the resumed session ended, status 1, '
                      'before its turn did; running the full brief)\n', out)
        self.assertIn('RESULT: PASS', out)
        self.assertEqual([c['argv'][:2] for c in self.calls()], [['exec', '-m'], ['exec', 'resume'], ['exec', '-m']])
        with open(cc.VERIFIER_BRIEF, encoding='utf-8') as fh:
            self.assertTrue(self.calls()[-1]['prompt'].startswith(fh.read().rstrip()))
        self.assertEqual(self.session_file(2), second)
        with open(os.path.join(self.dir, 'verify-r2.log'), encoding='utf-8') as fh:
            log = fh.read()
        self.assertIn('no rollout found for thread id', log)
        self.assertIn('verifier mode: fresh (the resumed session ended', log)

    def test_a_resume_that_dies_after_writing_a_draft_does_not_fall_back(self):
        self.verify('done-then-linger')
        code, out, _ = self.verify('crash-after-draft')
        self.assertEqual(code, 3, out)
        self.assertNotIn('verifier mode: fresh', out)
        self.assertEqual(len(self.calls()), 2)
        left = os.path.join(self.dir, 'verify-r2.resumed.draft.md')
        self.assertTrue(os.path.exists(left))
        self.assertIn('verify-r2.resumed.draft.md, which no receipt accepts', out)
        code, out = run(['receipt', left, self.led, self.doc])
        self.assertNotEqual(code, 0, out)
        self.assertIn('verifier draft', out)
        code, out = run(['round', self.led, '--unreachable', 'verify-r2.md'])
        self.assertEqual(code, 2, out)
        self.assertIn('before any report for it exists', out)

    def test_a_failed_resume_whose_processes_survive_starts_no_fresh_run(self):
        self.verify('done-then-linger')
        real_stop = cc._stop

        def stop_leaving_one(proc, seen):
            left, missed = real_stop(proc, seen)
            return left + [proc.pid], missed
        with mock.patch.object(cc, '_stop', stop_leaving_one):
            code, out, _ = self.verify('done-then-linger', FAKE_RESUME='fail')
        self.assertEqual(code, 3, out)
        self.assertIn('its processes were not all stopped, so no fresh run starts', out)
        self.assertIn('round --unreachable verify-r2.md', out)
        self.assertEqual([c['argv'][1] for c in self.calls()], ['-m', 'resume'])

    def test_a_draft_a_failed_resume_leaves_late_is_never_published_by_the_fresh_run(self):
        self.verify('done-then-linger')
        late = self.write('late.md', self.report())
        real_stop = cc._stop

        def stop_then_straggle(proc, seen):
            stopped = real_stop(proc, seen)
            calls = self.calls()
            if len(calls) == 3:
                shutil.copy(late, re.search(r'Write your report to (\S+) and', calls[1]['prompt']).group(1))
            return stopped
        with mock.patch.object(cc, '_stop', stop_then_straggle):
            code, out, _ = self.verify('turn-no-report', FAKE_RESUME='fail')
        self.assertEqual(code, 3, out)
        self.assertIn('verifier mode: fresh (the resumed session ended', out)
        self.assertIn('without writing verify-r2.draft.md', out)
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'verify-r2.md')))

    def test_a_resume_that_times_out_does_not_fall_back(self):
        self.verify('done-then-linger')
        self.config({'effort': 'high', 'sandbox': 'workspace-write', 'deadline_minutes': 0.02})
        code, out, _ = self.verify('late', FAKE_DELAY='5')
        self.assertEqual(code, 4, out)
        self.assertEqual(len(self.calls()), 2)

    def test_fresh_skips_the_saved_session(self):
        self.verify('done-then-linger')
        code, out, _ = self.verify('done-then-linger', '--fresh')
        self.assertEqual(code, 0, out)
        self.assertIn('verifier mode: fresh (--fresh)\n', out)
        self.assertEqual([c['argv'][:2] for c in self.calls()], [['exec', '-m'], ['exec', '-m']])

    def test_a_missing_or_garbled_session_file_runs_fresh_and_says_so(self):
        self.verify('done-then-linger')
        self.write('verify-r1.session', 'not a session id\n')
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 0, out)
        self.assertIn('verifier mode: fresh (verify-r1.session holds no session id)\n', out)
        os.remove(os.path.join(self.dir, 'verify-r2.session'))
        code, out, _ = self.verify('done-then-linger')
        self.assertIn('verifier mode: fresh (no verify-r2.session from the prior round)\n', out)
        self.assertEqual([c['argv'][1] for c in self.calls()], ['-m', '-m', '-m'])

    def test_a_round_that_saved_no_session_makes_the_next_one_fresh(self):
        self.verify('done-then-linger')
        code, out, _ = self.verify('done-then-linger', '--fresh', FAKE_SESSION='none')
        self.assertIn('verify-r2.session not saved (no session id in the run header)', out)
        code, out, _ = self.verify('done-then-linger')
        self.assertIn('verifier mode: fresh (no verify-r2.session from the prior round)\n', out)
        self.assertEqual([c['argv'][1] for c in self.calls()], ['-m', '-m', '-m'])

    def test_an_unreachable_round_in_between_keeps_the_session(self):
        self.verify('done-then-linger')
        self.assertEqual(self.start_subagent(self.led, [self.doc])[0], 5)
        self.assertEqual(run(['round', self.led, '--unreachable', 'verify-r2.md'])[0], 0)
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 1, out)
        self.assertIn(f'verifier mode: resumed {FRESH_ID}\n', out)
        self.assertTrue(os.path.exists(os.path.join(self.dir, 'verify-r3.session')))

    def test_after_an_unreachable_cut_the_retry_runs_fresh(self):
        self.verify('done-then-linger')
        code, out = self.start_subagent(self.led, [self.doc], 'openai', 'high', 'anthropic', '--cut')
        self.assertEqual(code, 5, out)
        code, out = run(['round', self.led, '--unreachable', 'verify-r2.md'])
        self.assertEqual(code, 0, out)
        code, out, _ = self.verify('done-then-linger')
        self.assertIn('verifier mode: fresh (this is the cut round)\n', out)
        self.assertIn('This is the cut round', self.calls()[-1]['prompt'])

    def test_an_explicit_cut_round_runs_fresh(self):
        self.verify('done-then-linger')
        code, out, _ = self.verify('done-then-linger', '--cut')
        self.assertEqual(code, 0, out)
        self.assertIn('verifier mode: fresh (this is the cut round)\n', out)
        self.assertEqual([c['argv'][1] for c in self.calls()], ['-m', '-m'])
        self.assertIn('This is the cut round', self.calls()[-1]['prompt'])

    def test_the_automatic_last_round_runs_fresh(self):
        self.config({'max_rounds': 4})
        self.verify('done-then-linger')
        self.assertEqual(self.start_subagent(self.led, [self.doc])[0], 5)
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 0, out)
        self.assertIn('verifier mode: fresh (verify-r2.md from the prior round was a subagent run, not a codex '
                      'session)\n', out)
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 0, out)
        self.assertIn('ROUND 4 of 4 is the cut round', out)
        self.assertIn('verifier mode: fresh (this is the cut round)\n', out)
        self.assertEqual([c['argv'][1] for c in self.calls()], ['-m', '-m', '-m'])

    def test_only_a_report_verify_published_unchanged_is_resumed(self):
        self.verify('done-then-linger')
        with open(os.path.join(self.dir, 'verify-r1.md'), 'a', encoding='utf-8') as fh:
            fh.write('edited after publishing\n')
        code, out, _ = self.verify('done-then-linger')
        self.assertIn('verifier mode: fresh (verify-r1.md changed after it was published)\n', out)
        self.config({'deadline_minutes': 0.05})
        code, out, _ = self.verify('direct-then-hang', '--fresh')
        self.assertEqual(code, 4, out)
        self.config({'deadline_minutes': 1})
        code, out, _ = self.verify('done-then-linger')
        self.assertIn('verifier mode: fresh (verify-r3.md has no completion record)\n', out)
        os.remove(os.path.join(self.dir, 'verify-r4.md'))
        code, out, _ = self.verify('done-then-linger')
        self.assertIn('verifier mode: fresh (verify-r4.md from the prior round does not exist)\n', out)
        self.assertEqual([c['argv'][1] for c in self.calls()], ['-m'] * 5)

    def test_a_session_record_already_there_is_kept_and_the_next_round_runs_fresh(self):
        planted = {'session': '0190a1b2-0000-7000-8000-0000000000aa', 'report_sha256': '0' * 64, 'sources': {}}
        self.write('verify-r1.session', json.dumps(planted))
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 0, out)
        self.assertIn('verify-r1.session not saved (one is already there, not written by this run)', out)
        self.assertEqual(self.session_record(1), planted)
        code, out, _ = self.verify('done-then-linger')
        self.assertIn('verifier mode: fresh (verify-r1.session was not written for verify-r1.md)\n', out)
        self.assertEqual([c['argv'][1] for c in self.calls()], ['-m', '-m'])

    def test_source_files_changed_in_place_are_named_to_the_resumed_verifier(self):
        self.write('q1.sql', 'select 1')
        self.write('q1.csv', 'n\n1\n')
        self.led = self.write('claims.json', {'sources': {'q1': {'type': 'query', 'sql': 'q1.sql', 'result': 'q1.csv'}},
                                              'claims': []})
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 0, out)
        self.assertEqual(self.session_record(1)['sources'],
                         {'q1.sql': cc.sha256(os.path.join(self.dir, 'q1.sql')),
                          'q1.csv': cc.sha256(os.path.join(self.dir, 'q1.csv'))})
        code, out, _ = self.verify('done-then-linger', FAKE_REPORT=self.write(
            'changes-report.md', self.report(items=[blocking()])))
        self.assertIn(f'verifier mode: resumed {FRESH_ID}\n', out)
        self.assertNotIn('Source files changed', self.calls()[-1]['prompt'])
        self.write('q1.csv', 'n\n2\n')
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 1, out)
        self.assertIn(f'verifier mode: resumed {FRESH_ID}\nsources changed since verify-r2.md, for the verifier '
                      'to re-check: q1.csv\n', out)
        self.assertIn('Source files changed since your last report: q1.csv. Re-verify every claim that rests on '
                      'them', self.calls()[-1]['prompt'])

    def test_sources_edited_while_the_verifier_runs_save_no_session(self):
        self.write('q1.sql', 'select 1')
        self.write('q1.csv', 'n\n1\n')
        self.led = self.write('claims.json', {'sources': {'q1': {'type': 'query', 'sql': 'q1.sql', 'result': 'q1.csv'}},
                                              'claims': []})
        code, out, _ = self.verify('done-then-linger', FAKE_TOUCH=os.path.join(self.dir, 'q1.csv'))
        self.assertEqual(code, 0, out)
        self.assertIn('verify-r1.session not saved (source files changed while the verifier ran: q1.csv)', out)
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'verify-r1.session')))
        code, out, _ = self.verify('done-then-linger')
        self.assertIn('verifier mode: fresh (no verify-r1.session from the prior round)\n', out)

    def test_a_prior_report_that_does_not_read_as_one_is_not_resumed(self):
        two_verdicts = self.write('two-verdicts.md', self.report() + self.report())
        code, out, _ = self.verify('done-then-linger', FAKE_REPORT=two_verdicts)
        self.assertEqual(code, 1, out)
        code, out, _ = self.verify('done-then-linger')
        self.assertIn('verifier mode: fresh (verify-r1.md does not read as a report (the report has 2 verdict blocks',
                      out)
        self.assertEqual([c['argv'][1] for c in self.calls()], ['-m', '-m'])

    def test_a_resumed_clear_is_confirmed_by_a_fresh_round_which_alone_passes(self):
        self.write('d.md', 'Revenue rose 12% in March.\n')
        code, out, _ = self.verify('done-then-linger', FAKE_REPORT=self.write(
            'changes-report.md', self.report(items=[blocking()])))
        self.assertEqual(code, 1, out)
        self.assertIn('VERDICT: CHANGES (verify-r1.md)', out)
        code, out, _ = self.verify('done-then-linger', FAKE_REPORT=self.write(
            'still-open.md', self.report(items=[blocking(basis='carried')])))
        self.assertEqual(code, 1, out)
        self.assertIn(f'verifier mode: resumed {FRESH_ID}\n', out)
        self.write('d.md', 'Revenue rose 9% in March.\n')
        cleared = self.write('cleared-report.md', self.report())
        code, out, _ = self.verify('done-then-linger', FAKE_REPORT=cleared)
        self.assertEqual(code, 1, out)
        self.assertIn(f'verifier mode: resumed {FRESH_ID}\n', out)
        self.assertIn("a resumed round can't clear; the next verify runs fresh to confirm", out)
        code, out = run(['receipt', os.path.join(self.dir, 'verify-r3.md'), self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn("verify-r3.md came from a resumed verifier session, and a resumed round can't clear", out)
        code, out, _ = self.verify('done-then-linger', FAKE_REPORT=cleared)
        self.assertEqual(code, 0, out)
        self.assertIn('verifier mode: fresh (confirming a resumed CLEAR)\n', out)
        self.assertIn('VERDICT: CLEAR (verify-r4.md)', out)
        self.assertIn('RESULT: PASS', out)
        with open(cc.VERIFIER_BRIEF, encoding='utf-8') as fh:
            self.assertTrue(self.calls()[-1]['prompt'].startswith(fh.read().rstrip()))
        self.assertEqual([c['argv'][1] for c in self.calls()], ['-m', 'resume', 'resume', '-m'])

    def test_a_same_family_round_cannot_confirm_a_resumed_cross_family_clear(self):
        self.verify('done-then-linger')
        self.verify('done-then-linger')
        with mock.patch.dict(os.environ, {cc.STATE_ENV: self.state}):
            same, _, _ = self.publish(self.report(family='same'), self.led, [self.doc], family='same')
        code, out = run(['receipt', same, self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('verify-r2.md, a cross-family round, left the Frame open or is a resumed CLEAR', out)

    def test_a_codex_in_the_deliverable_folder_never_runs_on_resume_either(self):
        self.verify('done-then-linger')
        planted = os.path.join(self.dir, 'codex')
        with open(planted, 'w', encoding='utf-8') as fh:
            fh.write('#!/bin/sh\ntouch "$0.ran"\nexit 1\n')
        os.chmod(planted, 0o755)
        cwd = os.getcwd()
        os.chdir(self.bin)  # so which() answers ./codex, a path the resume's cwd would move into the folder
        try:
            code, out, _ = self.verify('done-then-linger', PATH='.' + os.pathsep + '/usr/bin:/bin')
        finally:
            os.chdir(cwd)
        self.assertEqual(code, 1, out)
        self.assertIn('verifier mode: resumed', out)
        self.assertIn('VERDICT: CLEAR (verify-r2.md)', out)
        self.assertFalse(os.path.exists(planted + '.ran'))

    def test_nothing_launches_once_the_budget_is_spent(self):
        code, out = self.start_subagent(self.led, [self.doc], 'openai', 'high', 'anthropic', '--cut')
        self.assertEqual(code, 5, out)
        code, out, _ = self.verify('done-then-linger')
        self.assertEqual(code, 1, out)
        self.assertIn('END: the cut round has run', out)
        self.assertFalse(os.path.exists(self.record))

class ChangedAdvisory(ReceiptCase):
    """changed lists edits no prior finding quotes; it is advice, and every + line is still listed to re-check."""

    def prior(self, rows):
        items = [blocking(bid=f'B{n}', says=r, basis='initial') for n, r in enumerate(rows, 1)]
        return self.write('verify-r1.md', fill_round(self.report(items=items), 1))

    def test_an_edit_no_finding_quoted_is_listed_and_a_fix_is_not(self):
        old = self.write('old.md', 'Revenue rose 12% in March. Stores opened in May.\n')
        self.doc = old
        self.prior(['Revenue rose 12% in March'])
        new = self.write('new.md', 'Revenue rose 9% in March. Stores opened in June across the west.\n')
        code, out = run(['changed', old, new, '--old-ledger', self.led, '--new-ledger', self.led])
        self.assertEqual(code, 0, out)
        before, advisory = out.split('No prior finding matched', 1)
        self.assertIn('+ Stores opened in June across the west.', advisory)
        self.assertNotIn('Revenue rose 9%', advisory)
        self.assertIn('  + Revenue rose 9% in March.', before)
        self.assertIn('  + Stores opened in June across the west.', before)

    def test_without_a_prior_report_it_says_so(self):
        old = self.write('old.md', 'A. B.\n')
        new = self.write('new.md', 'A. C.\n')
        code, out = run(['changed', old, new, '--old-ledger', self.led, '--new-ledger', self.led])
        self.assertEqual(code, 0, out)
        self.assertIn('No prior finding matched (advisory; review every + line all the same): advisory not computed: '
                      'no prior report for the old files', out)

    def test_an_unreadable_report_name_is_skipped_and_the_readable_one_used(self):
        old = self.write('old.md', 'Revenue rose 12% in March. Stores opened in May.\n')
        self.doc = old
        report = self.prior(['Revenue rose 12% in March'])
        os.rename(report, os.path.join(self.dir, 'verify-r2.md'))
        os.mkdir(os.path.join(self.dir, 'verify-r1.md'))
        os.symlink(os.path.join(self.dir, 'gone.md'), os.path.join(self.dir, 'verify-r3.md'))
        new = self.write('new.md', 'Revenue rose 9% in March. Stores opened in June across the west.\n')
        code, out = run(['changed', old, new, '--old-ledger', self.led, '--new-ledger', self.led])
        self.assertEqual(code, 0, out)
        self.assertIn('Ask changed: no', out)
        self.assertIn('+ Stores opened in June across the west.', out.split('No prior finding matched', 1)[1])

    @unittest.skipIf(os.geteuid() == 0, 'root reads a file whatever its mode')
    def test_an_unreadable_only_report_names_the_read_error(self):
        old = self.write('old.md', 'A. B.\n')
        self.doc = old
        report = self.prior(['B'])
        os.chmod(report, 0)
        try:
            code, out = run(['changed', old, self.write('new.md', 'A. C.\n'), '--old-ledger', self.led,
                             '--new-ledger', self.led])
        finally:
            os.chmod(report, 0o600)
        self.assertEqual(code, 0, out)
        self.assertIn('advisory not computed: cannot read verify-r1.md: Permission denied', out)

    def test_an_ascii_stream_gets_an_escaped_ask_diff_not_an_error(self):
        old = self.write('old.md', 'Sales rose. B.\n')
        old_led = self.write('old.json', {'ask': {'request': 'Cafe sales'}, 'sources': {}, 'claims': []})
        new_led = self.write('new.json', {'ask': {'request': 'Caf\N{LATIN SMALL LETTER E WITH ACUTE} sales'},
                                          'sources': {}, 'claims': []})
        env = {'PATH': os.environ.get('PATH', ''), 'PYTHONIOENCODING': 'ascii'}
        proc = subprocess.run([sys.executable, '-s', '-B', cc.__file__, 'changed', old, old, '--old-ledger', old_led,
                               '--new-ledger', new_led], capture_output=True, env=env, cwd=self.dir)
        out = proc.stdout.decode('ascii')
        self.assertEqual(proc.returncode, 0, out + proc.stderr.decode('utf-8', 'replace'))
        self.assertIn('  ask.request after:  "Caf\\xe9 sales"', out)
        self.assertIn('Then run `check` on the whole final deliverable', out)

    def test_an_ascii_stream_gets_an_escaped_advisory_reason_not_an_error(self):
        old = self.write('old.md', 'A. B.\n')
        self.doc = old
        self.prior(['B'])
        stream = io.TextIOWrapper(io.BytesIO(), encoding='ascii')
        with contextlib.redirect_stdout(stream), mock.patch.object(
                cc, '_edits_no_finding_matched', side_effect=OSError('caf\N{LATIN SMALL LETTER E WITH ACUTE}/verify-r1.md unreadable')):
            code = cc.main(['changed', old, self.write('new.md', 'A. C.\n'), '--old-ledger', self.led,
                            '--new-ledger', self.led])
        stream.flush()
        out = stream.buffer.getvalue().decode('ascii')
        self.assertEqual(code, 0, out)
        self.assertIn('advisory not computed: caf\\xe9/verify-r1.md unreadable', out)
        self.assertIn('Then run `check` on the whole final deliverable', out)

    def test_when_the_advisory_fails_changed_still_reports_and_exits_0(self):
        old = self.write('old.md', 'A. B.\n')
        self.doc = old
        self.prior(['B'])
        new = self.write('new.md', 'A. C.\n')
        with mock.patch.object(cc, '_edits_no_finding_matched', side_effect=OSError('report unreadable')):
            code, out = run(['changed', old, new, '--old-ledger', self.led, '--new-ledger', self.led])
        self.assertEqual(code, 0, out)
        self.assertIn('  + C.', out)
        self.assertIn('Ask changed: no', out)
        self.assertIn('advisory not computed: report unreadable', out)


class RoundTwoFreeze(ReceiptCase):
    """From round two a Blocking item carries an earlier one forward, sits on a changed line or a claim that
    depends on one, or is a justified material defect; anything else is a Note. IDs stay stable across rounds."""

    def two_rounds(self, *round_two):
        self.publish(self.report(items=[blocking(basis='initial')]), self.led, [self.doc])
        path, code, out = self.publish(self.report(items=list(round_two)), self.led, [self.doc])
        return code, out

    def test_round_two_cannot_raise_an_initial_item(self):
        code, out = self.two_rounds(blocking(bid='B2', basis='initial'))
        self.assertEqual(code, 1, out)
        self.assertIn('basis must be one of carried, changed_line, dependent_claim, material_defect in round 2', out)
        self.assertIn('anything else is a Note', out)

    def test_round_one_items_are_initial(self):
        _, code, out = self.publish(self.report(items=[blocking(basis='carried')]), self.led, [self.doc])
        self.assertIn('basis must be one of initial in round 1', out)

    def test_a_carried_item_keeps_an_id_the_last_round_raised(self):
        code, out = self.two_rounds(blocking(bid='B1', basis='carried'))
        self.assertNotIn('"carried" but', out)
        self.assertNotIn('FAIL round', out)
        code, out = self.two_rounds(blocking(bid='B7', basis='carried'))
        self.assertIn('B7 is "carried" but the last finished round raised no Blocking item with that ID', out)

    def test_a_new_item_takes_an_unused_id(self):
        code, out = self.two_rounds(blocking(bid='B1', basis='changed_line'))
        self.assertIn('B1 is new in round 2 but an earlier round used that ID', out)

    def test_a_material_defect_needs_its_justification(self):
        code, out = self.two_rounds(blocking(bid='B2', basis='material_defect'))
        self.assertIn('verdict.blocking[0] needs "justification"', out)
        code, out = self.two_rounds(blocking(bid='B3', basis='material_defect',
                                             justification='the headline total double counts returning accounts'))
        self.assertNotIn('justification', out)
        code, out = self.two_rounds(blocking(bid='B4', basis='changed_line', justification='because'))
        self.assertIn('unknown key "justification"', out)

    def test_a_published_report_is_checked_against_earlier_rounds_only(self):
        self.publish(self.report(items=[blocking(basis='initial')]), self.led, [self.doc])
        path, _, _ = self.publish(self.report(items=[blocking(bid='B2', basis='changed_line')]), self.led, [self.doc])
        code, out = run(['verdict', path, '--ledger', self.led])
        self.assertEqual(code, 0, out)
        draft = self.write('verify-r3.draft.md', fill_round(self.report(items=[blocking(bid='B2', basis='changed_line')]), 3))
        code, out = run(['verdict', draft, '--ledger', self.led])
        self.assertEqual(code, 1, out)
        self.assertIn('B2 is new in round 3 but an earlier round used that ID', out)

    def test_an_earlier_report_gone_or_edited_fails_closed(self):
        r1, _, _ = self.publish(self.report(items=[blocking(basis='initial')]), self.led, [self.doc])
        with open(r1, encoding='utf-8') as fh:
            published = fh.read()
        r2, code, _ = self.publish(self.report(), self.led, [self.doc])
        self.assertEqual(code, 0)
        for damage in ('edit', 'delete'):
            if damage == 'edit':
                with open(r1, 'a', encoding='utf-8') as fh:
                    fh.write('\nedited\n')
            else:
                os.remove(r1)
            code, out = run(['receipt', r2, self.led, self.doc])
            self.assertEqual(code, 1, (damage, out))
            self.assertIn('verify-r1.md, an earlier round, is gone or no longer the bytes verify published', out)
        with open(r1, 'w', encoding='utf-8') as fh:
            fh.write(published)
        self.assertEqual(run(['receipt', r2, self.led, self.doc])[0], 0)

    def test_the_verifier_is_told_the_ids_used_so_far(self):
        self.publish(self.report(items=[blocking(basis='initial'), blocking(bid='B2', basis='initial')]),
                     self.led, [self.doc])
        code, out = self.start_subagent(self.led, [self.doc])
        with open(os.path.join(self.dir, 'verify-r2.prompt.md'), encoding='utf-8') as fh:
            self.assertIn('Blocking IDs the last finished round raised: B1, B2. IDs used so far: B1, B2.', fh.read())


class Terminal(ReceiptCase):
    """After END, terminal ships what the last finished round verified: disputed figures out, every open
    Blocking item flagged by the verifier's own caveat, nothing added; otherwise NOT_SENT."""

    TEXT = 'Revenue rose 12% in March.\nStores opened 4 sites.\n'
    CAVEAT = 'Revenue growth for the month could not be verified.'

    def setUp(self):
        super().setUp()
        self.use_config({'max_rounds': 2})
        self.claims = [{'id': 'rev', 'value': 12, 'unit': '%', 'source': 'd', 'anchors': ['Revenue rose 12%']},
                       {'id': 'sites', 'value': 4, 'source': 'd', 'anchors': ['opened 4 sites']}]
        self.led = self.write('claims.json', {'sources': {'d': {'type': 'doc', 'ref': 'ops log, 2026-09-22'}},
                                              'claims': self.claims})
        self.doc = self.write('d.md', self.TEXT)

    def end(self, core_stands='yes'):
        item = blocking(claims=['rev'], caveat=self.CAVEAT)
        self.publish(self.report(items=[{**item, 'basis': 'initial'}]), self.led, [self.doc])
        _, _, out = self.publish(self.report(items=[{**item, 'basis': 'carried'}], core_stands=core_stands),
                                 self.led, [self.doc])
        self.assertIn('ROUND 2 of 2 is the cut round', out + self.last_start_out())
        shutil.copy(self.doc, os.path.join(self.dir, 'verified.md'))
        shutil.copy(self.led, os.path.join(self.dir, 'verified.json'))

    def last_start_out(self):
        return 'ROUND 2 of 2 is the cut round'  # publish() asserts the start; the cut is what max_rounds 2 makes

    def core(self, text, claims=None):
        rev = {k: v for k, v in self.claims[0].items() if k != 'anchors'}
        self.write('claims.json', {'sources': {'d': {'type': 'doc', 'ref': 'ops log, 2026-09-22'}},
                                   'claims': claims if claims is not None else [{**rev, 'omit': 'disputed by the check'},
                                                                                 self.claims[1]]})
        self.write('d.md', text)
        return run(['terminal', self.led, '--verified-ledger', os.path.join(self.dir, 'verified.json'),
                    '--pair', os.path.join(self.dir, 'verified.md'), self.doc])

    GOOD = 'Stores opened 4 sites.\n\n**Not verified**\n- ' + CAVEAT + '\n'

    def test_the_verified_core_ships_with_every_open_item_flagged(self):
        self.end()
        code, out = self.core(self.GOOD)
        self.assertEqual(code, 0, out)
        self.assertIn('RESULT: VERIFIED_CORE', out)
        self.assertIn('(unresolved: B1)', out)

    def test_before_end_there_is_no_terminal_state(self):
        self.publish(self.report(items=[blocking(claims=['rev'], caveat=self.CAVEAT)]), self.led, [self.doc])
        shutil.copy(self.doc, os.path.join(self.dir, 'verified.md'))
        shutil.copy(self.led, os.path.join(self.dir, 'verified.json'))
        code, out = self.core(self.GOOD)
        self.assertEqual(code, 1, out)
        self.assertIn('RESULT: NOT_READY', out)

    def test_a_disputed_figure_left_in_is_not_sent(self):
        self.end()
        code, out = self.core(self.TEXT + '\nNot verified\n' + self.CAVEAT + '\n', claims=self.claims)
        self.assertEqual(code, 1, out)
        self.assertIn('B1 disputes claim rev, which the core still shows', out)
        self.assertIn('the disputed text "Revenue rose 12%" is still in the core', out)
        self.assertIn('RESULT: NOT_SENT', out)

    def test_an_unflagged_item_or_an_added_line_is_not_sent(self):
        self.end()
        code, out = self.core('Stores opened 4 sites.\n')
        self.assertIn('B1 is not flagged', out)
        code, out = self.core(self.GOOD + 'Margins look healthy.\n')
        self.assertEqual(code, 1, out)
        self.assertIn('adds "Margins look healthy."', out)

    def test_a_core_ledger_that_adds_anything_is_not_sent(self):
        self.end()
        extra = {'id': 'margin', 'value': 30, 'unit': '%', 'source': 'd', 'omit': 'not shown'}
        rev = {k: v for k, v in self.claims[0].items() if k != 'anchors'}
        code, out = self.core(self.GOOD, claims=[{**rev, 'omit': 'disputed'}, self.claims[1], extra])
        self.assertEqual(code, 1, out)
        self.assertIn('core claim margin is not in the verified ledger', out)

    def test_a_kept_claim_may_drop_the_anchor_of_a_cut_line_and_nothing_else(self):
        kept, cut = 'Stores opened 4 sites', 'as we opened 4 sites'
        self.claims[1] = {'id': 'sites', 'value': 4, 'source': 'd', 'anchors': [kept, cut]}
        self.led = self.write('claims.json', {'sources': {'d': {'type': 'doc', 'ref': 'ops log, 2026-09-22'}},
                                              'claims': self.claims})
        self.doc = self.write('d.md', self.TEXT + f'Revenue rose 12% {cut}.\n')
        self.end()
        rev = {k: v for k, v in self.claims[0].items() if k != 'anchors'} | {'omit': 'disputed'}
        for anchors in ([kept], kept):
            with self.subTest(anchors=anchors):
                code, out = self.core(self.GOOD, claims=[rev, {**self.claims[1], 'anchors': anchors}])
                self.assertEqual(code, 0, out)
                self.assertIn('RESULT: VERIFIED_CORE', out)
        for anchors in ([kept, 'opened 4 sites'], ['opened 4 sites'], 'opened 4 sites', [kept, kept], [], '', [''], None):
            with self.subTest(anchors=anchors):
                code, out = self.core(self.GOOD, claims=[rev, {**self.claims[1], 'anchors': anchors}])
                self.assertEqual(code, 1, out)
                self.assertIn('core claim sites changed its anchors', out)

    LEAD = 'The ops team leads. Ops runs it. True to plan.\n'
    TEXT_CORE = 'Stores opened 4 sites.\n' + LEAD + '\n**Not verified**\n- ' + CAVEAT + '\n'

    def text_claim(self, **shown):
        """A verified ledger whose third claim holds text, and the core claims that go with it."""
        self.claims.append({'id': 'lead', 'value': 'the ops team leads the work', 'source': 'd', **shown})
        self.led = self.write('claims.json', {'sources': {'d': {'type': 'doc', 'ref': 'ops log, 2026-09-22'}},
                                              'claims': self.claims})
        self.doc = self.write('d.md', self.TEXT + self.LEAD)
        self.assertNotIn('FAIL anchor', run(['check', self.led, self.doc])[1])
        self.end()
        return [{k: v for k, v in self.claims[0].items() if k != 'anchors'} | {'omit': 'disputed'}, self.claims[1]]

    def test_a_claim_the_verified_ledger_left_out_cannot_gain_an_anchor(self):
        core = self.text_claim(omit='not asked for')
        lead = {k: v for k, v in self.claims[2].items() if k != 'omit'} | {'anchors': ['The ops team leads']}
        code, out = self.core(self.TEXT_CORE, claims=[*core, lead])
        self.assertEqual(code, 1, out)
        self.assertIn('core claim lead changed its anchors', out)

    def test_an_anchor_whose_text_the_core_still_shows_cannot_be_dropped(self):
        core = self.text_claim(anchors=['The ops team leads', 'Ops runs it'])
        code, out = self.core(self.TEXT_CORE, claims=[*core, self.claims[2] | {'anchors': ['The ops team leads']}])
        self.assertEqual(code, 1, out)
        self.assertIn('core claim lead dropped the anchor "Ops runs it", which the core still shows or the verified files don\'t hold on one line', out)
        code, out = self.core(self.TEXT_CORE, claims=[*core, self.claims[2]])
        self.assertEqual(code, 0, out)

    def drop_first_anchor(self, lead, anchor, left):
        """What `terminal` says of a core that shows `left` of the lead and drops `anchor`."""
        self.LEAD = lead + '\n- Ops runs it.\n'
        self.setUp()
        core = self.text_claim(anchors=[anchor, 'Ops runs it'])
        self.text = f'Stores opened 4 sites.\n\n{left}\n- Ops runs it.\n\n**Not verified**\n- {self.CAVEAT}\n'
        return self.core(self.text, claims=[*core, self.claims[2] | {'anchors': ['Ops runs it']}])

    def test_an_anchor_over_several_lines_is_never_dropped(self):
        two, spaced = 'Pilot region only:\nThe ops team leads.\n', 'Pilot region only:\n\nThe ops team leads.\n'
        whole = 'Pilot region only: The ops team leads'
        for lead, anchor in ((two, 'Pilot region only:\nThe ops team leads'), (two, whole), (two, 'region only: The ops team'),
                             (spaced, 'Pilot region only:\n\nThe ops team leads')):
            for left in (lead, 'The ops team leads.\n', 'Pilot region only:\n', ''):
                with self.subTest(anchor=anchor, left=left):
                    code, out = self.drop_first_anchor(lead, anchor, left)
                    self.assertEqual(code, 1, out)
                    self.assertIn('core claim lead dropped the anchor "', out)
        rev = {k: v for k, v in self.claims[0].items() if k != 'anchors'} | {'omit': 'disputed'}
        lead = {k: v for k, v in self.claims[2].items() if k != 'anchors'} | {'omit': 'its lines were cut'}
        code, out = self.core(self.text, claims=[rev, self.claims[1], lead])
        self.assertEqual(code, 0, out)

    def test_every_copy_of_a_dropped_anchor_sits_on_one_line_and_is_cut(self):
        plain, anchor = 'Pilot region only: the ops team leads.\n', 'Pilot region only: the ops team leads'
        link = '[Pilot region only:\nthe ops team](https://example.com/ops) leads.\n'
        for lead, left, sent in ((plain * 2, '', True), (plain * 2, plain, False),
                                 (plain + link, link, False), (plain + link, link.split('\n')[1] + '\n', False),
                                 (plain + link, '', False), (plain + link.replace(':\n', ':\n\n'), 'the ops team](https://example.com/ops) leads.\n', False)):
            with self.subTest(lead=lead, left=left):
                code, out = self.drop_first_anchor(lead, anchor, left)
                self.assertEqual(code, 0 if sent else 1, out)
                if not sent:
                    self.assertIn(f'core claim lead dropped the anchor "{anchor}"', out)

    def test_a_claim_left_out_with_null_anchors_stays_left_out(self):
        core = self.text_claim(omit='not asked for', anchors=None)
        code, out = self.core(self.TEXT_CORE, claims=[*core, self.claims[2]])
        self.assertEqual(code, 0, out)

    def test_an_anchor_of_another_json_type_is_not_the_verified_one(self):
        core = self.text_claim(anchors=['The ops team leads', True])
        code, out = self.core(self.TEXT_CORE, claims=[*core, self.claims[2] | {'anchors': ['The ops team leads', 1]}])
        self.assertEqual(code, 1, out)
        self.assertIn('core claim lead changed its anchors', out)

    def test_nothing_ships_when_the_core_does_not_stand(self):
        self.end(core_stands='no')
        code, out = self.core(self.GOOD)
        self.assertEqual(code, 1, out)
        self.assertIn('core_stands "no": nothing verified stands on its own', out)

    def test_a_figure_derived_from_a_disputed_one_is_not_sent(self):
        self.claims += [{'id': 'score', 'value': 16, 'expr': 'rev + sites', 'anchors': ['score of 16']},
                        {'id': 'index', 'value': 32, 'expr': 'score * 2', 'anchors': ['index of 32']}]
        self.led = self.write('claims.json', {'sources': {'d': {'type': 'doc', 'ref': 'ops log, 2026-09-22'}},
                                              'claims': self.claims})
        self.doc = self.write('d.md', self.TEXT + 'The score of 16 held.\nThe index of 32 held.\n')
        self.end()
        rev = {k: v for k, v in self.claims[0].items() if k != 'anchors'}
        derived = 'The score of 16 held.\nThe index of 32 held.\n'
        code, out = self.core('Stores opened 4 sites.\n' + derived + '\n**Not verified**\n- ' + self.CAVEAT + '\n',
                              claims=[{**rev, 'omit': 'disputed'}, *self.claims[1:]])
        self.assertEqual(code, 1, out)
        self.assertIn('claim score derives from rev, which B1 disputes, and the core still shows it', out)
        self.assertIn('claim index derives from rev, which B1 disputes, and the core still shows it', out)
        unshown = [{k: v for k, v in c.items() if k != 'anchors'} | {'omit': 'rests on a disputed figure'}
                   for c in self.claims[2:]]
        code, out = self.core(self.GOOD, claims=[{**rev, 'omit': 'disputed'}, self.claims[1], *unshown])
        self.assertEqual(code, 0, out)

    def test_a_same_family_last_round_cannot_stand_for_an_open_cross_family_frame(self):
        item = blocking(claims=['rev'], caveat=self.CAVEAT)
        open_frame = {**FRAME_OK, 'answers_it': {'status': 'no', 'detail': 'the window is not the one asked for'}}
        self.publish(self.report(items=[{**item, 'basis': 'initial'}], frame=open_frame), self.led, [self.doc])
        self.publish(self.report(family='same', items=[{**item, 'basis': 'carried'}]), self.led, [self.doc],
                     family='same')
        shutil.copy(self.doc, os.path.join(self.dir, 'verified.md'))
        shutil.copy(self.led, os.path.join(self.dir, 'verified.json'))
        code, out = self.core(self.GOOD)
        self.assertEqual(code, 1, out)
        self.assertIn('verify-r1.md, a cross-family round, left the Frame open or is a resumed CLEAR; the '
                      'same-family verify-r2.md can\'t stand for it', out)
        self.assertIn('RESULT: NOT_SENT', out)

    def test_no_published_round_means_not_sent(self):
        self.use_config({'max_rounds': 2})
        for _ in range(2):
            self.assertEqual(self.start_subagent(self.led, [self.doc])[0], 5)
        shutil.copy(self.doc, os.path.join(self.dir, 'verified.md'))
        shutil.copy(self.led, os.path.join(self.dir, 'verified.json'))
        code, out = self.core(self.GOOD)
        self.assertEqual(code, 1, out)
        self.assertIn(f'RESULT: NOT_SENT: no round of deliverable {DID} was ever published', out)


class SessionIdFromLog(unittest.TestCase):
    """verify saves the session id codex exec printed in its run header, for the next round to resume."""
    A, B, C = ('0190a1b2-3c4d-7e5f-8a6b-7c8d9e0f1a2b', '0190a1b2-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
               '22222222-2222-4222-8222-222222222222')

    @staticmethod
    def header(sid, color=False):
        banner = '\x1b[1mOpenAI Codex v0.177.3\x1b[0m' if color else 'OpenAI Codex v0.177.3'
        return (f'codex-exec: model=gpt-6.2-sol\n{banner}\n--------\nworkdir: /work\nmodel: gpt-6.2-sol\n'
                f'reasoning effort: high\nsession id: {sid}\n--------\nuser\n# Verifier brief\n')

    def read(self, text):
        return cc._session_id(text.splitlines())

    def test_the_header_id_is_read(self):
        self.assertEqual(self.read('verifier mode: fresh\n' + self.header(self.A, color=True) + 'codex\nReading.\n'),
                         self.A)
        self.assertEqual(self.read(self.header(self.A.upper())), self.A)

    def test_a_header_in_a_shell_commands_output_does_not_count(self):
        text = (self.header(self.A) + 'exec\n/bin/bash -lc \'head verify-r1.log\' in /work\n succeeded in 3ms:\n'
                + self.header(self.C))
        self.assertEqual(self.read(text), self.A)

    def test_a_rerun_header_before_any_shell_call_wins(self):
        text = (self.header(self.A) + 'ERROR: limit hit\nretrying on CODEX_HOME=/opt/verifier/.codex-alt\n' + self.header(self.B)
                + 'exec\ncat old.log\n succeeded in 1ms:\n' + self.header(self.C))
        self.assertEqual(self.read(text), self.B)

    def test_a_rerun_header_without_an_id_does_not_keep_the_failed_attempts(self):
        text = (self.header(self.A) + 'ERROR: limit hit\n' + self.header(self.B).replace(f'session id: {self.B}\n', '')
                + 'exec\n')
        self.assertIsNone(self.read(text))

    def test_the_run_header_comes_from_the_last_attempt_before_any_shell_call(self):
        rotated = (self.header(self.A).replace('model: gpt-6.2-sol', 'model: gpt-old')
                   + 'ERROR: limit hit\n' + self.header(self.B, color=True).replace('high', 'xhigh')
                   + 'exec\ncat old.log\nmodel: gpt-noise\nreasoning effort: low\n' + self.header(self.C))
        self.assertEqual(cc._run_header(rotated.splitlines()),
                         {'model': 'gpt-6.2-sol', 'reasoning effort': 'xhigh', 'session id': self.B})

    def test_a_header_without_an_effort_records_none_and_lines_outside_it_never_count(self):
        bare = self.header(self.A).replace('reasoning effort: high\n', '')
        self.assertNotIn('reasoning effort', cc._run_header(('model: gpt-early\n' + bare + 'reasoning effort: high\n')
                                                            .splitlines()))
        self.assertEqual(cc._run_header('model: gpt-6.2-sol\nreasoning effort: high\n'.splitlines()), {})

    def test_a_session_line_outside_a_header_is_not_an_id(self):
        self.assertIsNone(self.read('user\nsession id: ' + self.A + '\n'))
        self.assertIsNone(self.read(''))
        self.assertIsNone(self.read(self.header('not-a-uuid')))


if __name__ == '__main__':
    unittest.main()
