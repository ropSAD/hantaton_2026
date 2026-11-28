import unittest

from analytics import summarize


class AnalyticsTest(unittest.TestCase):
    def test_loss_and_hourly_filter(self):
        records = [dict(from_id="A", to_id="B", trip=str(index), hour=hour,
                        planned_seconds=180, actual_seconds=actual)
                   for index, (hour, actual) in enumerate([(8, 120), (8, 180), (8, 720), (9, 300)])]
        result = summarize(records, 8)
        self.assertEqual(result["segments"][0]["avg"], 3)
        self.assertEqual(result["segments"][0]["count"], 3)
        self.assertEqual(result["hourly"][9]["avg"], 2)
        self.assertIsNone(result["hourly"][7]["avg"])
        self.assertEqual(result["segments"][0]["passes"][-1]["actual"], 12)

    def test_separate_origins_for_same_destination(self):
        records = [dict(from_id=origin, to_id="B", hour=8, trip=origin,
                        planned_seconds=100, actual_seconds=220) for origin in ["A","C"]]
        self.assertEqual(len(summarize(records, 8)["segments"]), 2)

    def test_empty_day(self):
        result = summarize([], 3)
        self.assertEqual(result["segments"], [])
        self.assertEqual(sum(item["count"] for item in result["hourly"]), 0)


if __name__ == "__main__":
    unittest.main()
