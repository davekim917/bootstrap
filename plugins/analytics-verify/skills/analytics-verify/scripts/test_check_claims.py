"""Tests for check_claims.py: python3 -m unittest discover -s <this dir> -p 'test_*.py'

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
import tempfile
import time
import unittest

from decimal import Decimal

import check_claims as cc

ASK = {'request': 'How many new customers have we had, by year?', 'from': 'the CFO email, 2026-09-22',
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


SECTIONS = '''## Frame
Question: new customers since launch, by year, for the board deck.
Measure: new customer accounts (first completed order), Online and Studio deduplicated, by calendar year.
Choices: ok, the request fixes the period and the population.
Reference: none exists; the finance dashboard has no new-customer count.
Answers it: yes.

## Wrong
| Where | Deliverable says | Actually | Evidence |
|---|---|---|---|

## Stale or overstated
none

## Unsupported
none

## Confirmed
- every number
'''


def run(argv):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = cc.main(argv)
    return code, out.getvalue() + err.getvalue()


class Tmp(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.dir = os.path.join(self.root, 'work')
        os.mkdir(self.dir)

    def tearDown(self):
        shutil.rmtree(self.root)

    def start(self, ledger, family='other'):
        """Start a verifier round as the runner does: receipts need its record of the verifier's family."""
        return run(['round', ledger, '--family', family])

    def write(self, name, content):
        if isinstance(content, dict) and 'claims' in content and 'ask' not in content:
            content = {'ask': ASK, **content}  # every ledger needs one; tests of "ask" set it explicitly
        path = os.path.join(self.dir, name)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(content if isinstance(content, str) else json.dumps(content, indent=1))
        return path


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

    def report(self, doc, led, verdict='CLEAR', body=SECTIONS):
        return '\n'.join([f'artifact-sha256: {cc.sha256(doc)}', f'ledger-sha256: {cc.sha256(led)}',
                          f'verdict: {verdict}', 'verifier: gpt-6.1-sol (fresh codex exec session)', 'family: other',
                          'round: 1', '', body])

    def test_receipt_binds_to_exact_bytes(self):
        led = self.base([])
        doc = self.write('d.md', 'final text')
        self.start(led)
        report = self.write('verify.md', self.report(doc, led))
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

    def header(self, verdict='CLEAR', doc_hash=None, family='other', n=1):
        return (f'artifact-sha256: {doc_hash or cc.sha256(self.doc)}\nledger-sha256: {cc.sha256(self.led)}\n'
                f'verdict: {verdict}\nverifier: gpt-6.1-sol (fresh codex exec session)\nfamily: {family}\nround: {n}\n\n')

    def receipt(self, text, name='verify.md'):
        family = re.search(r'^family:\s*(other|same)\s*$', text, re.M)
        if family:
            self.start(self.led, family.group(1))
        return run(['receipt', self.write(name, text), self.led, self.doc])


class ReceiptParsing(ReceiptCase):
    def test_clean_report_passes(self):
        code, out = self.receipt(self.header() + SECTIONS)
        self.assertEqual(code, 0, out)

    def test_quoted_example_cannot_override_the_header(self):
        forged = (self.header('CHANGES', doc_hash='0' * 64) + SECTIONS
                  + '```\n' + self.header() + '```\n')
        code, out = self.receipt(forged)
        self.assertEqual(code, 1)
        self.assertIn('outside the header block', out)

    def test_clear_with_open_findings_fails(self):
        body = SECTIONS.replace('## Stale or overstated\nnone', '## Stale or overstated\n- El Patio menu is undated')
        code, out = self.receipt(self.header() + body)
        self.assertEqual(code, 1)
        self.assertIn('CLEAR with 1 open item(s) under "Stale"', out)

    def test_missing_sections_fail(self):
        code, out = self.receipt(self.header() + '## Confirmed\n- all\n')
        self.assertEqual(code, 1)
        self.assertIn('no "Wrong" section', out)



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


class ReceiptRound2(ReceiptCase):
    def test_findings_under_a_subheading_still_count(self):
        body = SECTIONS.replace('| Where | Deliverable says | Actually | Evidence |\n|---|---|---|---|\n',
                                '### Revenue\n- Revenue is unsupported\n')
        code, out = self.receipt(self.header() + body)
        self.assertEqual(code, 1)
        self.assertIn('open item(s) under "Wrong"', out)

    def test_a_finding_written_only_as_a_subheading_counts(self):
        # Codex round 4 on the published PR.
        body = SECTIONS.replace('| Where | Deliverable says | Actually | Evidence |\n|---|---|---|---|\n',
                                '### Revenue is overstated\n')
        code, out = self.receipt(self.header() + body)
        self.assertEqual(code, 1)
        self.assertIn('CLEAR with 1 open item(s) under "Wrong"', out)

    def test_hash_command_output_can_fill_the_header(self):
        head = (f'artifact-sha256: {cc.sha256(self.doc)}  {self.doc}\nledger-sha256: {cc.sha256(self.led)}  claims.json\n'
                'verdict: CLEAR\nverifier: gpt-6.1-sol (fresh codex exec session)\nfamily: other\nround: 1\n\n')
        code, out = self.receipt(head + SECTIONS)
        self.assertEqual(code, 0, out)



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


class ReceiptFrame(ReceiptCase):
    """The report opens with its Frame, right after the header, naming the question, the
    measure and whether the deliverable answers it. Position decides which heading
    counts, so an example quoted further down can't stand in for it."""
    FRAME = SECTIONS.split('## Wrong', 1)[0]
    BODY = '## Wrong' + SECTIONS.split('## Wrong', 1)[1]

    def assert_fails(self, text, missing):
        code, out = self.receipt(self.header() + text)
        self.assertEqual(code, 1, repr(text))
        self.assertIn('must open with its Frame', out, repr(text))
        self.assertIn(missing, out, repr(text))

    def test_the_frame_heading_must_come_first(self):
        self.assert_fails(self.BODY, 'a "## Frame" heading')
        self.assert_fails(self.BODY + '\n' + self.FRAME, 'a "## Frame" heading')
        for before in ('# Report\n\n', '### Frame\nQuestion: q\n\n', '```\n', '~~~markdown\n', '    ',
                       '<!--\n', '> '):
            self.assert_fails(before + self.FRAME + self.BODY, 'a "## Frame" heading')

    def test_each_field_needs_a_value(self):
        for field in ('Question', 'Measure', 'Choices', 'Reference', 'Answers it'):
            lines = [l for l in self.FRAME.splitlines() if not l.startswith(field + ':')]
            self.assert_fails('\n'.join(lines) + '\n\n' + self.BODY, f'"{field}:"')
        for bad in ('Measure:', 'Measure: <what is counted or summed>', 'Measure: 42', '<!-- Measure: accounts -->',
                    'The measure is accounts.'):
            frame = re.sub(r'^Measure:.*$', bad, self.FRAME, flags=re.M)
            self.assert_fails(frame + self.BODY, '"Measure:"')

    def test_each_field_appears_once(self):
        text = SECTIONS.replace('Answers it: yes.\n', 'Answers it: yes.\nAnswers it: no, one segment is missing.\n')
        self.assert_fails(text, 'exactly one "Answers it:" line (found 2)')
        self.assert_fails(SECTIONS.replace('Measure:', 'Measure: accounts.\nMeasure:'), 'exactly one "Measure:"')

    def test_a_vague_frame_fails(self):
        self.assert_fails('## Frame\nThe report answers the requested question.\n\n' + self.BODY, '"Question:"')

    def test_fields_below_the_next_heading_do_not_count(self):
        frame = self.FRAME.replace('Answers it: yes.\n', '')
        self.assert_fails(frame + self.BODY + '\nAnswers it: yes.\n', '"Answers it:"')

    def test_clear_needs_answers_it_yes(self):
        for answer in ('no, the BigBox basis is wrong.', 'partly: 2019 only.', 'Not fully.', 'yesterday, mostly'):
            text = SECTIONS.replace('Answers it: yes.', 'Answers it: ' + answer)
            code, out = self.receipt(self.header() + text)
            self.assertEqual(code, 1, answer)
            self.assertIn('CLEAR, but the Frame says', out)
        for answer in ('Yes.', 'yes: all years and channels.', '**yes**'):
            code, out = self.receipt(self.header() + SECTIONS.replace('Answers it: yes.', 'Answers it: ' + answer))
            self.assertEqual(code, 0, out)

    def test_a_complete_frame_passes(self):
        variants = (SECTIONS,
                    '\n\n' + SECTIONS.replace('## Frame', '##  frame '),
                    SECTIONS.replace('Question:', '- **Question:**').replace('Measure:', '- **Measure:**')
                            .replace('Answers it:', '- **Answers it:**'),
                    SECTIONS.replace('Question:', '> question :'),
                    SECTIONS + '\n~~~\n## Frame\nan example\n~~~\n')
        for text in variants:
            code, out = self.receipt(self.header() + text)
            self.assertEqual(code, 0, out)

    def test_a_code_block_cannot_hide_a_finding(self):
        hidden = SECTIONS.replace('|---|---|---|---|\n',
                                  '|---|---|---|---|\n~~~\n## Confirmed\n~~~\n| Total | 5 | 7 | q1 |\n')
        code, out = self.receipt(self.header() + hidden)
        self.assertEqual(code, 1, out)
        self.assertIn('Wrong', out)


class AuthorChoices(LedgerCase):
    """An author's choice carries the headline rerun under its alternatives, and an
    alternative that flips the sign is shown, not filed."""
    CSV = 'window,conv_change_pts\nJul-Oct,0.2\nYTD,-0.4\nYTD all traffic,-0.6\nJul-Oct all traffic,0.1\n'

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
        code, out = self.check(self.ledger(alt_window='Jul-Oct all traffic'), 'Conversion is up 0.2 pts.')
        self.assertEqual(code, 0, out)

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

    def round(self, n, family, answers='yes.', choices='ok, the request fixes the period.', verdict='CLEAR'):
        text = (SECTIONS.replace('Answers it: yes.', 'Answers it: ' + answers)
                        .replace(SECTIONS.split('Choices: ', 1)[1].split('\n', 1)[0], choices))
        return self.header(verdict=verdict, family=family, n=n) + text, f'verify-r{n}.md'

    def prior(self, *args, **kw):
        text, name = self.round(*args, **kw)
        if not os.path.exists(os.path.join(self.dir, f'verify-inputs-r{args[0]}.json')):
            self.start(self.led, args[1])
        self.write(name, text)

    def test_same_family_cannot_clear_an_open_cross_family_frame(self):
        self.prior(1, 'other', answers='partly: the window is the author\'s.', verdict='CHANGES')
        code, out = self.receipt(*self.round(2, 'same'))
        self.assertEqual(code, 1, out)
        self.assertIn('verify-r1.md, a cross-family round, left the Frame open', out)
        self.prior(2, 'same')
        code, out = self.receipt(*self.round(3, 'other'))
        self.assertEqual(code, 0, out)

    def test_same_family_may_clear_after_a_clear_cross_family_frame(self):
        self.prior(1, 'other', verdict='CHANGES')
        code, out = self.receipt(*self.round(2, 'same'))
        self.assertEqual(code, 0, out)

    def test_the_latest_cross_family_round_decides_whatever_this_report_is_called(self):
        self.prior(1, 'other', answers='partly: the window is the author\'s.', verdict='CHANGES')
        for name in ('verify-final.md', 'verify-r0.md'):
            code, out = self.receipt(self.round(2, 'same')[0], name=name)
            self.assertEqual(code, 1, name)
            self.assertIn('verify-r1.md, a cross-family round, left the Frame open', out)
        self.prior(2, 'other', verdict='CHANGES')
        code, out = self.receipt(self.round(3, 'same')[0], name='verify-final.md')
        self.assertEqual(code, 0, out)

    def test_same_family_alone_may_clear(self):
        code, out = self.receipt(*self.round(1, 'same'))
        self.assertEqual(code, 0, out)

    def test_family_is_required(self):
        for family in ('', 'claude', 'cross'):
            code, out = self.receipt(self.header(family=family) + SECTIONS)
            self.assertEqual(code, 1, family)
            self.assertIn('"family:" is other or same', out)

    def test_clear_needs_choices_ok_and_a_settled_reference(self):
        for line, bad in (('Choices', 'the YTD alternative was not run.'), ('Reference', 'unbridged: -0.5 vs +0.2.')):
            text = re.sub(rf'^{line}:.*$', f'{line}: {bad}', SECTIONS, flags=re.M)
            code, out = self.receipt(self.header() + text)
            self.assertEqual(code, 1, line)
            self.assertIn(f'CLEAR, but the Frame says "{line}:', out)
        for ref in ('reconciled to the dashboard.', 'bridged: window and cleaning.', 'None exists.'):
            code, out = self.receipt(self.header() + re.sub(r'^Reference:.*$', 'Reference: ' + ref, SECTIONS, flags=re.M))
            self.assertEqual(code, 0, out)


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


class SourceArtifactsAndRowCaps(LedgerCase):
    def csv_of_rows(self, n):
        return 'id,v\n' + ''.join(f'r{i},{i}\n' for i in range(n))

    def report_with_evidence(self, doc, led, evidence_paths, verdict='CLEAR', name='verify-r1.md'):
        started = re.search(r'ROUND (\d+)', self.start(led)[1])
        numbered = re.search(r'verify-r(\d+)\.md$', name) or started
        lines = [
            f'artifact-sha256: {cc.sha256(doc)}  {os.path.basename(doc)}',
            f'ledger-sha256: {cc.sha256(led)}  {os.path.basename(led)}',
            *(f'evidence-sha256: {cc.sha256(full)}  {label}' for label, full in evidence_paths),
            f'verdict: {verdict}',
            'verifier: gpt-6.1-sol (fresh codex exec session)',
            'family: other',
            f'round: {numbered.group(1) if numbered else 1}',
            '',
            SECTIONS,
        ]
        return self.write(name, '\n'.join(lines))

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
        report = self.report_with_evidence(doc, led, ev_pairs)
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

        missing_ev = self.report_with_evidence(doc, led, [('scripts/train.py', train_p), ('eval.py', eval_p)],
                                               name='verify-missing.md')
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

        dup_report = self.write('verify-dup.md', '\n'.join([
            f'artifact-sha256: {cc.sha256(doc)}',
            f'ledger-sha256: {cc.sha256(led)}',
            f'evidence-sha256: {cc.sha256(train_p)}  scripts/train.py',
            f'evidence-sha256: {"0" * 64}  ./scripts/train.py',
            f'evidence-sha256: {cc.sha256(eval_p)}  eval.py',
            f'evidence-sha256: {cc.sha256(diag_p)}  diag.json',
            'verdict: CLEAR',
            'verifier: gpt-6.1-sol (fresh codex exec session)',
            'family: other',
            '',
            SECTIONS,
        ]))
        code, out = run(['receipt', dup_report, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('conflicting evidence-sha256 lines for scripts/train.py', out)

        bad_fmt = self.write('verify-badfmt.md', '\n'.join([
            f'artifact-sha256: {cc.sha256(doc)}',
            f'ledger-sha256: {cc.sha256(led)}',
            f'evidence-sha256: {cc.sha256(train_p)}',
            'verdict: CLEAR',
            'verifier: gpt-6.1-sol (fresh codex exec session)',
            'family: other',
            '',
            SECTIONS,
        ]))
        code, out = run(['receipt', bad_fmt, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('evidence-sha256 needs', out)

        with open(report, encoding='utf-8') as fh:
            body_ev = fh.read() + f'\nevidence-sha256: {cc.sha256(train_p)}  scripts/train.py\n'
        code, out = run(['receipt', self.write('verify-body.md', body_ev), led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('outside the header block', out)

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
        self.assertIn('artifact-sha256 does not match the old deliverable', out)

        wrong_led_report = self.report_with_evidence(
            doc_a, other_led, [('scripts/train.py', train_p)], verdict='CLEAR', name='wrong-led.md',
        )
        code, out = run(['changed', doc_a, doc_new, '--old-ledger', old, '--new-ledger', new, '--old-report', wrong_led_report])
        self.assertEqual(code, 2, out)
        self.assertIn('ledger-sha256 does not match --old-ledger', out)

        bad_ev_report = self.write('bad-ev.md', '\n'.join([
            f'artifact-sha256: {cc.sha256(doc_a)}  a.md',
            f'ledger-sha256: {cc.sha256(old)}  old.json',
            f'evidence-sha256: {cc.sha256(train_p)}',
            'verdict: CLEAR',
            'verifier: gpt-6.1-sol',
            'family: other',
            '',
            SECTIONS,
        ]))
        code, out = run(['changed', doc_a, doc_new, '--old-ledger', old, '--new-ledger', new, '--old-report', bad_ev_report])
        self.assertEqual(code, 2, out)
        self.assertIn('malformed evidence-sha256 line', out)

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

        target_report = self.report_with_evidence(doc, led, [(real1, real1), (real2, real2)], name='verify-targets.md')
        code, out = run(['receipt', target_report, led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('./a.py (code on source s) is not the file that was verified', out)
        self.assertIn('b.py (code on source s) is not the file that was verified', out)

        declared_report = self.report_with_evidence(doc, led, [('a.py', link_a), ('b.py', link_b)], name='verify-r1.md')
        code, out = run(['receipt', declared_report, led, doc])
        self.assertEqual(code, 0, out)

        chg_led = self.write('chg.json', {'sources': src, 'claims': claims})
        chg_report = self.report_with_evidence(doc, chg_led, [('a.py', link_a), ('b.py', link_b)], name='verify-r2.md')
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
        wrong_base_report = self.report_with_evidence(doc, sub_led, [('train.py', train_p)], name='scripts/verify-sub.md')
        fixed_base_report = self.report_with_evidence(
            doc, sub_led, [('scripts/train.py', train_p)], name='scripts/verify-fixed.md',
        )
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


class RoundCap(ReceiptCase):
    """Three verifier rounds, then the person decides: the scripts refuse a fourth
    without the person's own words in more-rounds.json."""

    def report(self, n, verdict='CHANGES'):
        return self.write(f'verify-r{n}.md', self.header(verdict=verdict, n=n) + SECTIONS)

    def grant(self, rounds, words='Keep going, run one more check', where='the thread reply, 2026-12-09 14:02'):
        return self.write('more-rounds.json', {'grants': [{'rounds': rounds, 'words': words, 'from': where}]})

    def round(self, *extra):
        return run(['round', self.led, *(extra or ('--family', 'other'))])

    def test_rounds_one_to_three_run_and_a_fourth_is_refused(self):
        for n in (1, 2, 3):
            code, out = self.round()
            self.assertEqual(code, 0, out)
            self.assertIn(f'ROUND {n} of 3: the verifier writes verify-r{n}.md', out)
            self.assertIn(f'"Checking the numbers: round {n} of 3', out)
            self.report(n)
        self.assertIn('round 2 was CHANGES', out)
        self.assertIn('This is the last round', out)
        code, out = self.round()
        self.assertEqual(code, 1, out)
        self.assertIn('STOP: round 4 would be past the 3-round cap', out)

    def test_a_round_started_without_its_report_is_the_same_round(self):
        self.assertEqual(self.round()[0], 0)
        code, out = self.round('--check')
        self.assertEqual(code, 0, out)
        self.assertIn('ROUND 1 of 3: the verifier writes verify-r1.md (started earlier, no report yet)', out)
        self.assertNotIn('Post this to the person', out)
        self.report(1)
        code, out = self.round('--check')
        self.assertIn('ROUND 2 of 3', out)
        code, out = self.round()
        self.assertIn('ROUND 2 of 3', out)
        with open(os.path.join(self.dir, 'verify-rounds.log'), encoding='utf-8') as fh:
            self.assertEqual([line.split()[1] for line in fh], ['1', '2'])

    def test_reports_count_without_the_log(self):
        for n in (1, 2, 3):
            self.report(n)
        self.assertEqual(self.round()[0], 1)
        os.remove(os.path.join(self.dir, 'verify-r2.md'))
        code, out = self.round()
        self.assertEqual(code, 1, out)
        self.assertIn('round 4', out)

    def test_a_grant_allows_only_the_rounds_it_names(self):
        for n in (1, 2, 3):
            self.report(n)
        self.grant([4])
        code, out = self.round()
        self.assertEqual(code, 0, out)
        self.assertIn('ROUND 4 of 4', out)
        self.assertIn('round 4 granted past the 3-round cap: "Keep going, run one more check"', out)
        self.report(4)
        code, out = self.round()
        self.assertEqual(code, 1, out)
        self.assertIn('round 5 would be past the 3-round cap', out)

    def test_a_grant_without_the_persons_words_is_refused(self):
        self.report(1)
        for rounds, words, where in (([4], '', 'the thread'), ([4], '<their words>', 'the thread'),
                                     ([4], 'yes more', ''), ([3], 'yes more', 'the thread'), ([], 'yes more', 'x y'),
                                     (4, 'yes more', 'the thread'), ([4000000000], 'yes more', 'the thread'),
                                     ([5], 'yes more', 'the thread')):
            self.grant(rounds, words, where)
            code, out = self.round()
            self.assertEqual(code, 2, (rounds, words, where, out))

    def test_receipt_refuses_a_round_past_the_cap(self):
        for n in (1, 2, 3):
            self.report(n)
        code, out = run(['receipt', self.report(4, 'CLEAR'), self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('holds round 4: round 4 would be past the 3-round cap', out)
        os.remove(os.path.join(self.dir, 'verify-r4.md'))
        self.grant([4])
        self.round()
        self.report(4, 'CLEAR')
        code, out = run(['receipt', os.path.join(self.dir, 'verify-r4.md'), self.led, self.doc])
        self.assertEqual(code, 0, out)
        self.assertIn('Rounds: round 4 granted past the 3-round cap', out)

    def test_an_earlier_clear_cannot_stand_after_a_later_round_on_the_same_files(self):
        clear = self.report(1, 'CLEAR')
        self.report(2, 'CHANGES')
        code, out = run(['receipt', clear, self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('verify-r2.md, a later round on these same files, is not CLEAR', out)

    def test_an_older_clear_under_another_name_cannot_stand_after_a_later_round(self):
        self.round()
        clear = self.write('verify.md', self.header() + SECTIONS)
        later = self.report(2, 'CHANGES')
        os.utime(clear, (1, 1))
        code, out = run(['receipt', clear, self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('verify-r2.md, a later round on these same files, is not CLEAR', out)
        os.utime(later, (0, 0))
        self.assertEqual(run(['receipt', clear, self.led, self.doc])[0], 0)

    def test_receipt_counts_a_report_under_another_name_as_a_round(self):
        for n in (1, 2, 3):
            self.report(n)
        code, out = self.receipt(self.header() + SECTIONS, name='verify-final.md')
        self.assertEqual(code, 1, out)
        self.assertIn('holds round 4', out)

    def test_changed_refuses_to_prepare_a_round_past_the_cap(self):
        for n in (1, 2, 3):
            self.report(n)
        old = self.write('old.json', {'sources': {}, 'claims': []})
        code, out = run(['changed', self.doc, self.doc, '--old-ledger', old, '--new-ledger', self.led])
        self.assertEqual(code, 1, out)
        self.assertIn('STOP: round 4 would be past the 3-round cap', out)


class Reformat(ReceiptCase):
    """After the receipt only formatting may change. reformat binds the final to the ledger with
    check's own rules and each claim's displayed form; any wording change needs a verifier round."""

    DRAFT = 'In 2024 new Online customers were 94K; in 2025 they were 99K. Studio grew in the Riverton region.\n'

    def setUp(self):
        super().setUp()
        self.write('results.csv', 'Year,Online\n2024,94012\n2025,98977\n')
        cell = {'type': 'file', 'path': 'results.csv', 'as_of': '2026-12-01T00:00:00Z'}

        def claim(year, anchor):
            return {'id': f'online_{year}', 'value': {'2024': 94012, '2025': 98977}[year], 'source': 'r',
                    'locate': {'where': {'Year': year}, 'column': 'Online'}, 'anchors': [anchor]}
        self.led = self.write('claims.json', {'sources': {'r': cell, 'm': {'type': 'doc', 'ref': 'the planning email'}},
                                              'claims': [claim('2024', '2024 new Online customers were 94K'),
                                                         claim('2025', '2025 they were 99K'),
                                                         {'id': 'region', 'value': 'Riverton', 'source': 'm',
                                                          'anchors': ['the Riverton region']}]})
        self.doc = self.write('draft.md', self.DRAFT)
        self.start(self.led)
        self.rep = self.write('verify-r1.md', self.header() + SECTIONS)
        self.assertEqual(run(['check', self.led, self.doc])[0], 0)

    def reformat(self, final):
        return run(['reformat', self.rep, self.led, self.doc, self.write('final.md', final)])

    def test_formatting_only_passes(self):
        final = ('- In 2024 new Online customers were **94K**; in 2025 they were 99K.\n'
                 '- Studio grew in the <https://example.test/r|Riverton region>.\n')
        code, out = self.reformat(final)
        self.assertEqual(code, 0, out)
        self.assertIn(f'(sha256 {cc.sha256(os.path.join(self.dir, "final.md"))}) reformats', out)

    def test_any_wording_or_number_change_fails(self):
        for final in (self.DRAFT.replace('Studio grew', 'Studio shrank'), self.DRAFT.replace('were 94K', 'came to 94K'),
                      self.DRAFT.replace('99K', '99.0K'),
                      self.DRAFT.replace('99K', '98K'), self.DRAFT + 'That is 5% growth.\n',
                      self.DRAFT.replace('the Riverton region', 'the north')):
            code, out = self.reformat(final)
            self.assertEqual(code, 1, (final, out))
            self.assertIn('this is more than formatting', out)

    def test_the_verified_file_must_hold_a_clean_receipt(self):
        self.write('verify-r1.md', self.header(verdict='CHANGES') + SECTIONS)
        code, out = self.reformat(self.DRAFT)
        self.assertEqual(code, 1, out)
        self.assertIn('verdict is CHANGES, not CLEAR', out)

    def test_a_final_edited_during_the_check_fails(self):
        original = cc.check_deliverables

        def edit_midway(paths, *rest, **kw):
            result = original(paths, *rest, **kw)
            with open(paths[0], 'a', encoding='utf-8') as fh:
                fh.write('Plus 500 more.\n')
            return result
        cc.check_deliverables = edit_midway
        try:
            code, out = self.reformat(self.DRAFT)
        finally:
            cc.check_deliverables = original
        self.assertEqual(code, 1, out)
        self.assertIn('final.md changed while it was being checked', out)

class Tiers(ReceiptCase):
    """A light-tier ledger (one chat reply, few numbers) gets two verifier rounds, not three;
    check enforces the tier's shape and the round cap follows the ledger's tier."""

    def light(self, **extra):
        self.led = self.write('claims.json', {'tier': 'light', 'sources': {}, 'claims': [], **extra})

    def test_a_salutation_name_is_checked_against_the_ask(self):
        self.light(ask={**ASK, 'from': "Sam's email, 2026-09-22"})
        code, out = run(['check', self.led, self.write('hi.md', 'Hey Pat - all set.\n')])
        self.assertIn('WARN salutation', out)
        self.assertIn('greets Pat, who is not named in the ask', out)
        code, out = run(['check', self.led, self.write('hi.md', 'Hey Sam - all set.\n')])
        self.assertNotIn('WARN salutation', out)
        code, out = run(['check', self.led, self.write('hi.md', 'Hi, Pat. All set.\n')])
        self.assertIn('greets Pat, who is not named in the ask', out)

    def test_light_tier_stops_after_two_rounds_unless_granted(self):
        self.light()
        for n in (1, 2):
            code, out = run(['round', self.led, '--family', 'other'])
            self.assertIn(f'ROUND {n} of 2', out)
            self.write(f'verify-r{n}.md', self.header(verdict='CHANGES') + SECTIONS)
        code, out = run(['round', self.led, '--family', 'other'])
        self.assertEqual(code, 1, out)
        self.assertIn('round 3 would be past the 2-round cap', out)
        self.write('more-rounds.json', {'grants': [{'rounds': [3], 'words': 'one more please', 'from': 'the thread'}]})
        code, out = run(['round', self.led, '--family', 'other'])
        self.assertEqual(code, 0, out)
        self.assertIn('ROUND 3 of 3', out)

    def test_a_tier_raised_after_round_one_keeps_the_first_cap(self):
        self.light()
        run(['round', self.led, '--family', 'other'])
        self.write('verify-r1.md', self.header(verdict='CHANGES') + SECTIONS)
        run(['round', self.led, '--family', 'other'])
        self.write('verify-r2.md', self.header(verdict='CHANGES') + SECTIONS)
        self.led = self.write('claims.json', {'tier': 'full', 'sources': {}, 'claims': []})
        code, out = run(['round', self.led, '--family', 'other'])
        self.assertEqual(code, 1, out)
        self.assertIn('round 3 would be past the 2-round cap', out)

    def test_light_tier_receipt_refuses_round_three(self):
        self.light()
        self.write('verify-r1.md', self.header(verdict='CHANGES') + SECTIONS)
        self.write('verify-r2.md', self.header(verdict='CHANGES') + SECTIONS)
        code, out = run(['receipt', self.write('verify-r3.md', self.header() + SECTIONS), self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('round 3 would be past the 2-round cap', out)

    def test_check_holds_the_light_tier_to_one_plain_data_source(self):
        self.light()
        self.assertEqual(run(['check', self.led, self.doc])[0], 0)
        q = {'type': 'file', 'path': 'a.csv', 'as_of': '2026-12-01T00:00:00Z'}
        self.write('a.csv', 'k,v\n1,2\n')
        self.write('train.py', 'print(1)\n')
        for sources, expected in (({'a': q, 'b': q}, 'reads one data source and this ledger has 2'),
                                  ({'a': {**q, 'code': 'train.py'}}, 'a figure from a script or model'),
                                  ({'w': {'type': 'web', 'url': 'https://example.test', 'retrieved': '2026-12-01',
                                          'entity': 'Example Co'}}, 'a web fact takes the full tier')):
            self.light(sources=sources)
            code, out = run(['check', self.led, self.doc])
            self.assertEqual(code, 1, out)
            self.assertIn(expected, out)

    def test_an_unknown_tier_is_refused(self):
        self.led = self.write('claims.json', {'tier': 'quick', 'sources': {}, 'claims': []})
        code, out = run(['check', self.led, self.doc])
        self.assertEqual(code, 1, out)
        self.assertIn('"tier" is "full" or "light"', out)
        self.assertEqual(run(['round', self.led, '--family', 'other'])[0], 2)


class DeltaRecheck(Tmp):
    """A claim is carried into a re-check only when a numbered report verified the old deliverable
    and ledger, its round recorded the sources' files, and none of those files changed since."""

    SRC = {'m': {'type': 'doc', 'ref': 'the planning email'}, 'f': {'type': 'file', 'path': 'data.csv'}}
    CLAIMS = [{'id': 'a', 'value': 'x', 'source': 'm', 'anchors': ['alpha x']},
              {'id': 'b', 'value': 'y', 'source': 'm', 'anchors': ['beta y']},
              {'id': 'c', 'value': 'w', 'source': 'f', 'anchors': ['gamma w']}]

    def setUp(self):
        super().setUp()
        self.write('data.csv', 'k,v\n1,w\n')
        self.old_doc = self.write('old.md', 'alpha x, beta y, gamma w')
        self.new_doc = self.write('new.md', 'alpha x, beta z, gamma w')
        self.ledger = self.write('claims.json', {'sources': self.SRC, 'claims': self.CLAIMS})

    def verified_round_one(self):
        self.assertEqual(run(['round', self.ledger, '--family', 'other'])[0], 0)
        old = self.write('old.json', {'sources': self.SRC, 'claims': self.CLAIMS})
        self.write('verify-r1.md', f'artifact-sha256: {cc.sha256(self.old_doc)}\nledger-sha256: {cc.sha256(old)}\n'
                                   'verdict: CHANGES\nverifier: x\nfamily: other\n\n'
                                   + SECTIONS.replace('- every number', '- a: read against the planning email\n- c: data.csv'))
        self.write('claims.json', {'sources': self.SRC,
                                   'claims': [self.CLAIMS[0], {**self.CLAIMS[1], 'value': 'z', 'anchors': ['beta z']},
                                              self.CLAIMS[2]]})
        return old

    def changed(self, old):
        return run(['changed', self.old_doc, self.new_doc, '--old-ledger', old, '--new-ledger', self.ledger])

    def test_changed_lists_the_claims_carried_unchanged(self):
        code, out = self.changed(self.verified_round_one())
        self.assertIn('Claims changed, added or removed: b', out)
        self.assertIn('Carried from the last round, mechanical check only: a, c\n', out)

    def test_nothing_is_carried_without_a_report_on_the_old_files(self):
        old = self.write('old.json', {'sources': self.SRC, 'claims': self.CLAIMS})
        code, out = self.changed(old)
        self.assertIn('Carried from the last round, mechanical check only: none (no verify-r<N>.md report matches', out)

    def test_nothing_is_carried_when_the_round_was_not_started_with_round(self):
        old = self.verified_round_one()
        os.remove(os.path.join(self.dir, 'verify-inputs-r1.json'))
        code, out = self.changed(old)
        self.assertIn('none (verify-r1.md has no verify-inputs-r1.json', out)

    def test_a_source_file_edited_in_place_reopens_its_claims(self):
        old = self.verified_round_one()
        self.write('data.csv', 'k,v\n1,w\n2,w\n')
        code, out = self.changed(old)
        self.assertIn('source f: its files differ from when round 1 started', out)
        self.assertIn('Claims changed, added or removed: b, c', out)
        self.assertIn('Carried from the last round, mechanical check only: a\n', out)


class Recheck(Tmp):
    """A re-check prompt is built from changed; carried means confirmed; a requester's changed
    question resets the count for that question only; the runner, not the report, sets the
    verifier's family."""

    ASK2 = {**ASK, 'from': "Sam's email, 2026-09-22"}
    SRC = {'m': {'type': 'doc', 'ref': 'the planning email'}}
    CLAIMS = [{'id': 'speed', 'value': 'fast', 'source': 'm', 'anchors': ['Exports are fast']},
              {'id': 'owner', 'value': 'data team', 'source': 'm', 'anchors': ['the data team owns them']}]
    OLD = 'Exports are fast, and the data team owns them. Every export is logged.\n'

    def setUp(self):
        super().setUp()
        self.old_doc = self.write('old.md', self.OLD)
        self.old_led = self.write('old.json', {'ask': self.ASK2, 'sources': self.SRC, 'claims': self.CLAIMS})
        self.led = self.write('claims.json', {'ask': self.ASK2, 'sources': self.SRC, 'claims': self.CLAIMS})
        self.assertEqual(run(['round', self.led, '--family', 'other'])[0], 0)

    def report(self, rows, confirmed='- speed: read against the planning email\n- owner: the same email', name='verify-r1.md',
               family='other', frame=None):
        table = '| Where | Deliverable says | Actually | Evidence | Replace with |\n|---|---|---|---|---|\n' + rows
        body = (frame or SECTIONS.split('## Wrong', 1)[0]) + '## Wrong\n' + table + '\n## Stale or overstated\nnone\n\n' \
            '## Unsupported\nnone\n\n## Confirmed\n' + confirmed + '\n'
        return self.write(name, f'artifact-sha256: {cc.sha256(self.old_doc)}\nledger-sha256: {cc.sha256(self.old_led)}\n'
                                f'verdict: CHANGES\nverifier: gpt-6.1-sol\nfamily: {family}\n\n' + body)

    def close(self, new_text):
        new = self.write('new.md', new_text)
        return run(['close', os.path.join(self.dir, 'verify-r1.md'), self.old_led, self.led, self.old_doc, new]), new

    ROW = '| line 2 | "Every export is logged." | most are | audit log | "Most exports are logged." |\n'

    def test_carried_means_confirmed_and_unchanged(self):
        self.report(self.ROW, confirmed='- speed: read against the planning email')
        new = self.write('new.md', self.OLD.replace('Every export is logged.', 'Most exports are logged.'))
        code, out = run(['changed', self.old_doc, new, '--old-ledger', self.old_led, '--new-ledger', self.led,
                         '--prompt', os.path.join(self.dir, 'recheck.md')])
        self.assertIn('Carried from the last round, mechanical check only: speed\n', out)
        self.assertIn('Unchanged but not confirmed in verify-r1.md, so re-checked: owner', out)
        self.assertIn('Not traced to any finding (change only what findings name; cut each or say why): none', out)
        with open(os.path.join(self.dir, 'recheck.md'), encoding='utf-8') as fh:
            prompt = fh.read()
        self.assertIn('# Verification round: re-check', prompt)
        self.assertIn('"id": "owner"', prompt)
        self.assertNotIn('"id": "speed"', prompt)
        self.assertNotIn('## Steps', prompt)
        self.assertIn('| Where | Deliverable says | Actually | Evidence | Replace with |', prompt)
        self.assertIn('## Not checked, and why', prompt)
        self.assertIn("**Text in the sender's voice**", prompt)
        self.assertEqual(prompt.count('```') % 2, 0)
        self.assertIn('- Relations removed or edited: none', prompt)
        self.assertIn('- Evidence files changed: none', prompt)

    def test_confirmed_takes_one_id_per_line_and_never_one_left_unchecked(self):
        body = ['## Confirmed', '- speed: measured on owner rows', '- `owner`', '', '## Not checked, and why',
                '- owner: no access to the access log']
        self.assertEqual(cc._confirmed_ids(body, {'speed', 'owner'}), {'speed'})
        self.assertEqual(cc._confirmed_ids(['## Confirmed', '- all claims except owner'], {'owner', 'all'}), set())

    def test_a_reworded_claim_is_checked_for_wording_not_rederived(self):
        self.report(self.ROW)
        claims = [self.CLAIMS[0], {**self.CLAIMS[1], 'anchors': ['owned by the data team']}]
        self.write('claims.json', {'ask': self.ASK2, 'sources': self.SRC, 'claims': claims})
        new = self.write('new.md', 'Exports are fast, and they are owned by the data team. Every export is logged.\n')
        code, out = run(['changed', self.old_doc, new, '--old-ledger', self.old_led, '--new-ledger', self.led])
        self.assertIn('Claims changed, added or removed: none', out)
        self.assertIn('check the wording, not the number): owner', out)

    def test_a_started_round_keeps_its_family_and_a_receipt_needs_the_record(self):
        code, out = run(['round', self.led, '--family', 'same'])
        self.assertEqual(code, 1, out)
        self.assertIn('round 1 started with --family other', out)
        fresh = os.path.join(self.root, 'fresh')
        os.mkdir(fresh)
        led = os.path.join(fresh, 'claims.json')
        shutil.copy(self.led, led)
        doc = os.path.join(fresh, 'd.md')
        shutil.copy(self.old_doc, doc)
        with open(os.path.join(fresh, 'verify-r1.md'), 'w', encoding='utf-8') as fh:
            fh.write(f'artifact-sha256: {cc.sha256(doc)}\nledger-sha256: {cc.sha256(led)}\n'
                     'verdict: CLEAR\nverifier: x\nfamily: other\n\n' + SECTIONS)
        code, out = run(['receipt', os.path.join(fresh, 'verify-r1.md'), led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('no runner record for round 1', out)

    def test_a_reset_counts_only_for_the_ask_it_started(self):
        for n in (1, 2, 3):
            self.report(self.ROW, name=f'verify-r{n}.md')
            if n < 3:
                run(['round', self.led, '--family', 'other'])
        self.write('claims.json', {'ask': {**self.ASK2, 'request': 'new customers by year and region'},
                                   'sources': self.SRC, 'claims': self.CLAIMS})
        self.assertEqual(run(['round', self.led, '--reset', 'split it by region too', '--from', 'the thread'])[0], 0)
        self.write('claims.json', {'ask': self.ASK2, 'sources': self.SRC, 'claims': self.CLAIMS})
        code, out = run(['round', self.led, '--family', 'other'])
        self.assertEqual(code, 1, out)
        self.assertIn('round 4 would be past the 3-round cap', out)

    def test_prompt_needs_the_ledgers(self):
        code, out = run(['changed', self.old_doc, self.old_doc, '--prompt', os.path.join(self.dir, 'p.md')])
        self.assertEqual(code, 2, out)

    def test_an_untraced_change_is_flagged(self):
        self.report(self.ROW)
        new = self.write('new.md', self.OLD.replace('Exports are fast', 'Exports are fast and cheap'))
        code, out = run(['changed', self.old_doc, new, '--old-ledger', self.old_led, '--new-ledger', self.led])
        self.assertIn('Not traced to any finding (change only what findings name; cut each or say why): + Exports are fast and cheap', out)

    def test_only_a_core_ask_edit_restarts_the_frame_and_a_choice_is_checked_alone(self):
        self.report(self.ROW)
        choice = {'name': 'window', 'chosen': 'calendar 2025', 'decided_by': 'requester', 'where': 'the email'}
        self.write('claims.json', {'ask': {**self.ASK2, 'choices': [choice]}, 'sources': self.SRC, 'claims': self.CLAIMS})
        code, out = run(['changed', self.old_doc, self.old_doc, '--old-ledger', self.old_led, '--new-ledger', self.led,
                         '--prompt', os.path.join(self.dir, 'p.md')])
        self.assertIn('Ask changed: no', out)
        self.assertIn('Choices added or edited, each checked alone: window', out)
        self.write('claims.json', {'ask': {**self.ASK2, 'measure': 'orders'}, 'sources': self.SRC, 'claims': self.CLAIMS})
        code, out = run(['changed', self.old_doc, self.old_doc, '--old-ledger', self.old_led, '--new-ledger', self.led,
                         '--prompt', os.path.join(self.dir, 'p.md')])
        self.assertIn('Ask changed: yes (measure)', out)
        with open(os.path.join(self.dir, 'p.md'), encoding='utf-8') as fh:
            self.assertIn('This round is a full one because the ask changed (measure)', fh.read())

    def test_a_changed_question_resets_the_count_on_the_requesters_words(self):
        for n in (1, 2, 3):
            self.report(self.ROW, name=f'verify-r{n}.md')
            if n < 3:
                run(['round', self.led, '--family', 'other'])
        self.assertEqual(run(['round', self.led, '--family', 'other'])[0], 1)
        code, out = run(['round', self.led, '--reset', 'can you also split it by region', '--from', 'the thread'])
        self.assertEqual(code, 1, out)
        self.write('claims.json', {'ask': {**self.ASK2, 'request': 'new customers by year and region'},
                                   'sources': self.SRC, 'claims': self.CLAIMS})
        code, out = run(['round', self.led, '--reset', 'can you also split it by region', '--from', 'the thread'])
        self.assertEqual(code, 0, out)
        code, out = run(['round', self.led, '--family', 'other'])
        self.assertEqual(code, 0, out)
        self.assertIn('ROUND 4 (round 1 for this request) of 3', out)

    def test_the_runner_sets_the_family(self):
        doc = self.write('d.md', 'final text')
        self.write('verify-r1.md', f'artifact-sha256: {cc.sha256(doc)}\nledger-sha256: {cc.sha256(self.led)}\n'
                                   'verdict: CLEAR\nverifier: x\nfamily: same\n\n' + SECTIONS)
        code, out = run(['receipt', os.path.join(self.dir, 'verify-r1.md'), self.led, doc])
        self.assertEqual(code, 1, out)
        self.assertIn('the report says family: same, but the runner recorded other', out)


if __name__ == '__main__':
    unittest.main()
