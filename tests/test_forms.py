import unittest
from collections import defaultdict
from datetime import date
from decimal import Decimal
from io import BytesIO
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from server.forms import NS, PERIODS, _allocate, generate_forms, recommend_shifts


def contract(project="A", hours=28, **changes):
    result = {
        "student_id": "S01", "project": project, "project_name": "教學計畫",
        "work": "課輔", "month": "2026-10", "start": "2026-10-01", "end": "2026-10-31",
        "hours": hours, "pay_type": "monthly", "pay_total": hours * 200, "pay_bands": [],
        "insurance_basis": "school",
    }
    return dict(result, **changes)


class AttendanceFormTests(unittest.TestCase):
    def setUp(self):
        self.holidays = {date(2026, 10, 9), date(2026, 10, 26)}
        self.bounds = (date(2026, 8, 1), date(2027, 7, 31))
        self.config = {
            "students": [{"id": "S01", "name": "測試學生"}],
            "contracts": [contract()],
            "holidays": [d.isoformat() for d in self.holidays],
            "calendar_start": "2026-08-01", "calendar_end": "2027-07-31",
        }

    def test_contracts_share_one_calendar_and_keep_pay_bands(self):
        contracts = [
            contract("A", 28, insurance_basis="limited_student", pay_type="hourly",
                     pay_total=8800, pay_bands=[{"rate": 400, "hours": 16}, {"rate": 200, "hours": 12}]),
            contract("B", 12),
        ]
        slots = ["1-1", "1-2", "1-3", "2-5", "3-1", "5-11"]
        result = _allocate(contracts, slots, self.holidays, self.bounds)
        by_day, by_week, bands = defaultdict(list), defaultdict(int), defaultdict(int)
        for s in result:
            by_day[s.day].append(s)
            by_week[s.day.isocalendar()[:2]] += s.minutes
            bands[(s.project, s.rate)] += s.minutes
            self.assertLess(s.day.weekday(), 5)
            self.assertNotIn(s.day, self.holidays)
            self.assertLessEqual(s.minutes, 240)
            for key in slots:
                weekday, period = map(int, key.split("-"))
                if weekday == s.day.isoweekday():
                    start, end = PERIODS[period - 1]
                    self.assertTrue(s.end <= start or s.start >= end)
        for shifts in by_day.values():
            self.assertLessEqual(sum(s.minutes for s in shifts), 480)
            for first, second in zip(shifts, shifts[1:]):
                self.assertGreaterEqual(second.start - first.end, 30)
        self.assertTrue(all(m < 720 for m in by_week.values()))
        self.assertEqual(bands, {("A", Decimal(400)): 960, ("A", Decimal(200)): 720,
                                 ("B", Decimal(200)): 720})

    def test_missing_timetable_and_impossible_hours_report_student(self):
        with self.assertRaisesRegex(ValueError, "測試學生.*有效課表"):
            generate_forms(self.config, "2026-10", None, {})
        self.config["contracts"] = [contract(hours=40, start="2026-10-05", end="2026-10-05")]
        with self.assertRaisesRegex(ValueError, "測試學生.*無法安排"):
            generate_forms(self.config, "2026-10", None, {"S01": []})

    def test_single_and_bulk_workbooks_use_the_print_template(self):
        filename, data = generate_forms(self.config, "2026-10", ["S01"], {"S01": []})
        self.assertTrue(filename.endswith(".xlsx"))
        with ZipFile(BytesIO(data)) as book:
            sheet = ET.fromstring(book.read("xl/worksheets/sheet1.xml"))
            cells = {c.get("r"): c for c in sheet.iter(NS + "c")}
            self.assertEqual("".join(cells["G3"].itertext()), "S01")
            self.assertEqual("".join(cells["C35"].itertext()), "伍仟陸佰元整")
            hours = sum(Decimal(c.findtext(NS + "v", "0")) for k, c in cells.items()
                        if k.startswith("H") and 9 <= int(k[1:]) <= 34)
            self.assertEqual(hours, 28)
            self.assertEqual(sheet.find(NS + "pageSetup").get("fitToHeight"), "1")
            self.assertIn("$A$1:$J$38", book.read("xl/workbook.xml").decode())
        self.config["contracts"].append(contract("B", 5))
        filename, data = generate_forms(self.config, "2026-10", None, {"S01": []})
        with ZipFile(BytesIO(data)) as bundle:
            self.assertTrue(filename.endswith(".zip"))
            self.assertEqual(len(bundle.namelist()), 2)

    def test_selected_students_and_month_are_exact(self):
        self.config["students"].append({"id": "S02", "name": "第二位學生"})
        self.config["contracts"].append(contract(student_id="S02", project="B", month="2026-11",
                                                start="2026-11-01", end="2026-11-30"))
        schedules = {"S01": [], "S02": []}
        name, data = generate_forms(self.config, None, ["S02"], schedules)
        self.assertIn("S02", name)
        self.assertNotIn("S01", name)
        with self.assertRaisesRegex(ValueError, "第二位學生.*本月沒有合約"):
            generate_forms(self.config, "2026-10", ["S02"], schedules)

    def test_student_recommendation_can_be_submitted_for_download(self):
        rows = recommend_shifts(self.config, "S01", [])
        self.assertEqual(sum(r["end"] - r["start"] for r in rows), 28 * 60)
        self.assertEqual(rows[0]["day"], "2026-10-01")
        name, data = generate_forms(self.config, "2026-10", ["S01"], {}, {"S01": rows})
        self.assertTrue(name.endswith(".xlsx"))
        self.assertNotIn("待核對", name)
        with ZipFile(BytesIO(data)) as book:
            self.assertIn("xl/worksheets/sheet1.xml", book.namelist())
        with self.assertRaisesRegex(ValueError, "尚未提交"):
            generate_forms(self.config, "2026-10", ["S01"], {}, {})


if __name__ == "__main__":
    unittest.main()
