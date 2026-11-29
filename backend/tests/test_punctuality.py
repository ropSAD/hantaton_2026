import csv
import io
import unittest
import xml.etree.ElementTree as ET
import zipfile
from contextlib import nullcontext
from datetime import date
from unittest.mock import Mock, patch

from fastapi import HTTPException
from api.punctuality import EXPORT_COLUMNS, Filters, render_csv, render_xlsx, report_router


class PunctualityTests(unittest.TestCase):
    def test_period_validation(self):
        with self.assertRaises(HTTPException):
            Filters(start=date(2026, 11, 2), end=date(2026, 11, 1))

    def test_cross_midnight_window(self):
        options = Filters(hour_from=22, hour_to=5, direction=None)
        sql = options.base()
        self.assertIn("OR extract(hour", sql)
        self.assertNotIn("c.direction = %(direction)s", sql)

    def test_report_returns_daily_chart_rows_in_date_order(self):
        earlier = dict(service_date=date(2026, 11, 27), count=2, avg_signed=1.5, median_delay=1.5)
        later = dict(service_date=date(2026, 11, 28), count=1, avg_signed=-1, median_delay=0)
        conn = Mock()
        conn.execute.side_effect = [
            Mock(**{"fetchone.return_value": {"n": 0}}),
            Mock(**{"fetchall.return_value": []}),
            Mock(**{"fetchall.return_value": [later, earlier]}),
        ]
        router = report_router(lambda: nullcontext(conn))
        endpoint = next(route.endpoint for route in router.routes if route.path == "/api/punctuality")
        filters = Filters(route_id="test-route", direction=None, hour_from=0, hour_to=23)
        with patch("api.punctuality.grouped", side_effect=[[{}], [], [], [], [], []]):
            report = endpoint(filters, top_n=10, offset=0, limit=50)

        self.assertEqual(report["daily"], [earlier, later])
        query, params = conn.execute.call_args.args
        self.assertIn("c.route_id = %(route_id)s", query)
        self.assertEqual(params["route_id"], "test-route")

    def test_export_preserves_text_and_numbers(self):
        row = dict.fromkeys(EXPORT_COLUMNS)
        row.update(route_name="=2+2", stop_name="А & Б", delta_minutes=-1.5)
        csv_file = io.StringIO(render_csv([row]).decode("utf-8-sig"))
        row_csv = list(csv.DictReader(csv_file, delimiter=";"))[0]
        self.assertEqual(row_csv["Маршрут"], "'=2+2")
        self.assertEqual(row_csv["Дельта, мин"], "-1.5")
        with zipfile.ZipFile(io.BytesIO(render_xlsx([row]))) as book:
            sheet = ET.fromstring(book.read("xl/worksheets/sheet1.xml"))
        self.assertEqual(len(sheet.findall(".//{*}row")), 2)
        self.assertEqual(sheet.find(".//{*}c[@r='B2']/{*}is/{*}t").text, "=2+2")
        self.assertEqual(sheet.find(".//{*}c[@r='K2']/{*}v").text, "-1.5")
        self.assertIsNone(sheet.find(".//{*}f"))
