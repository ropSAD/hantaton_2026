import csv
import io
import unittest
import xml.etree.ElementTree as ET
import zipfile
from datetime import date

from fastapi import HTTPException
from punctuality import EXPORT_COLUMNS, Filters, render_csv, render_xlsx


class PunctualityTests(unittest.TestCase):
    def test_period_validation(self):
        with self.assertRaises(HTTPException):
            Filters(start=date(2026, 11, 2), end=date(2026, 11, 1))

    def test_cross_midnight_window(self):
        options = Filters(hour_from=22, hour_to=5, direction=None)
        sql = options.base()
        self.assertIn("OR extract(hour", sql)
        self.assertNotIn("c.direction = %(direction)s", sql)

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
