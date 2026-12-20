import json
import unittest
from decimal import Decimal as D
from xml.etree import ElementTree

from analyze import ROOT, chart, summary


class AnalysisTests(unittest.TestCase):
    def setUp(self):
        self.data = json.loads((ROOT / "results.json").read_text())

    def test_funnel(self):
        r = summary(self.data)
        self.assertEqual(r["stages"], [2958, 334, 150, 33])
        self.assertEqual(round(r["rates"][-1], 2), D("1.12"))
        ElementTree.fromstring(chart(r))

    def test_snapshot(self):
        r = summary(self.data)
        self.assertEqual(round(r["roi"], 2), D("-4.74"))
        self.assertEqual(round(r["net"], 5), D("-0.08874"))
        self.assertEqual(round(r["break_even"], 5), D("1.55275"))
        self.assertEqual(round(r["confirmed_net"], 5), D("-0.38081"))

    def test_pending_exclusion(self):
        r = summary(self.data)
        self.assertEqual(summary(dict(self.data, pending_prl="0"))["net"],
                         r["confirmed_net"])

    def test_reject_inconsistent_inputs(self):
        for change in (dict(rentals=5), dict(spent_usd="0"), dict(paid_prl="1")):
            with self.assertRaises(ValueError):
                summary(dict(self.data, **change))


if __name__ == "__main__":
    unittest.main()
