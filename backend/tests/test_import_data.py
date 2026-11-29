import csv
import shutil
import tempfile
import unittest
from pathlib import Path

from import_data import read_package


class ImportTests(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.folder = Path(workspace.name) / "sample"
        shutil.copytree(Path(__file__).parents[1] / "sample", self.folder)

    def change_arrivals(self, change):
        path = self.folder / "arrivals.csv"
        with path.open(encoding="utf-8", newline="") as stream:
            reader = csv.DictReader(stream)
            header, records = reader.fieldnames, list(reader)
        change(records)
        with path.open("w", encoding="utf-8", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=header)
            writer.writeheader()
            writer.writerows(records)

    def test_four_hours_both_ways(self):
        route, stops, sequence, trips, passages, vehicles = read_package(self.folder)[:6]
        self.assertEqual((route["id"], len(trips), len(passages)), ("S12", 40, 200))
        self.assertEqual({row[1] for row in passages}, {0, 1})

    def test_missing_middle_arrival_excludes_two_passages(self):
        self.change_arrivals(lambda rows: rows[2].update(actual_at=""))
        self.assertEqual(len(read_package(self.folder)[4]), 198)

    def test_gap_in_stop_order_does_not_bridge(self):
        self.change_arrivals(lambda rows: rows.pop(2))
        self.assertEqual(len(read_package(self.folder)[4]), 198)

    def test_repeated_sequence_is_rejected(self):
        self.change_arrivals(lambda rows: rows.append(rows[0]))
        with self.assertRaisesRegex(ValueError, "duplicate"):
            read_package(self.folder)


if __name__ == "__main__":
    unittest.main()

