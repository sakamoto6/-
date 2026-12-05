"""Generate unsigned attendance workbooks from contracts and the student's timetable."""

import calendar
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile


TEMPLATE = Path(__file__).with_name("form-template.xlsx")
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
ET.register_namespace("x", NS[1:-1])

# The school's fourteen periods run from 08:10 to 22:10.
PERIODS = [(hour * 60 + 10, (hour + 1) * 60) for hour in range(8, 18)] + [
    (1110, 1160), (1165, 1215), (1225, 1275), (1280, 1330)
]
DAY = timedelta(days=1)
HALF_HOUR = 30


@dataclass(frozen=True)
class Shift:
    day: date
    start: int
    end: int
    project: str
    rate: Decimal

    @property
    def minutes(self):
        return self.end - self.start


def _dates(first, last):
    for offset in range((last - first).days + 1):
        yield first + offset * DAY


def _classes(slots):
    result = defaultdict(list)
    for slot in slots:
        if not isinstance(slot, str) or not re.fullmatch(r"[1-7]-(?:[1-9]|1[0-4])", slot):
            raise ValueError("課表的星期或節次無效，請重新儲存課表。")
        weekday, period = map(int, slot.split("-"))
        result[weekday].append(PERIODS[period - 1])
    return result


def _free_intervals(blocked):
    # Generate regular shifts inside the timetable's daytime and evening window.
    cursor = 8 * 60
    for start, end in sorted(blocked):
        if start > cursor:
            yield cursor, start
        cursor = max(cursor, end)
    if cursor < 22 * 60:
        yield cursor, 22 * 60


def _pay_bands(contract):
    hours = Decimal(str(contract["hours"]))
    total = Decimal(str(contract["pay_total"]))
    if hours <= 0 or total <= 0:
        raise ValueError("合約時數與薪資總額必須大於零。")
    if contract["pay_type"] == "monthly":
        bands = [(hours, total / hours)]
    elif contract["pay_type"] == "hourly":
        bands = [(Decimal(str(b["hours"])), Decimal(str(b["rate"]))) for b in contract["pay_bands"]]
    else:
        raise ValueError("合約計薪方式無法辨識。")
    if (any(h <= 0 or r <= 0 or h * 2 != int(h * 2) for h, r in bands)
            or sum(h for h, _ in bands) != hours
            or sum(h * r for h, r in bands).quantize(Decimal("0.01")) != total):
        raise ValueError("合約各薪級的金額或半小時工時加總無法核對。")
    return [(int(h * 60), r) for h, r in bands]


def _add_three_months(first):
    year = first.year + (first.month + 2) // 12
    month = (first.month + 2) % 12 + 1
    day = min(first.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


def _allocate(contracts, slots, holidays, calendar_bounds, early=False):
    classes = _classes(slots)
    shifts = defaultdict(list)
    weekly_minutes = defaultdict(int)
    weekly_days = defaultdict(set)
    limited = any(c["insurance_basis"] == "limited_student" for c in contracts)
    week_limit = (12 * 60 - HALF_HOUR) if limited else 40 * 60

    # Place shorter appointment windows first; all projects share a single calendar.
    for c in sorted(contracts, key=lambda c: (c["end"], c["start"], c["project"])):
        begin, end = date.fromisoformat(c["start"]), date.fromisoformat(c["end"])
        if begin > end or begin < calendar_bounds[0] or end > calendar_bounds[1]:
            raise ValueError("聘期日期無效，或學校行事曆未涵蓋完整聘期。")
        if c["insurance_basis"] == "limited_student" and end >= _add_three_months(begin):
            raise ValueError("未加保學生的聘期超過三個月，請核對健保資料。")
        days = [d for d in _dates(begin, end) if d.strftime("%Y-%m") == c["month"]
                and d.weekday() < 5 and d not in holidays]
        for required, rate in _pay_bands(c):
            remaining = required
            while remaining:
                best = None
                best_score = None
                for d in days:
                    week = d - timedelta(days=d.weekday())
                    workdays = sum((week + i * DAY) not in holidays for i in range(5))
                    day_limit = workdays - int(limited)
                    if d not in weekly_days[week] and len(weekly_days[week]) >= day_limit:
                        continue
                    used = sum(s.minutes for s in shifts[d])
                    limit = min(remaining, 240, 480 - used, week_limit - weekly_minutes[week])
                    if limit < HALF_HOUR:
                        continue
                    # A 30-minute buffer also covers breaks across projects and pay bands.
                    blocked = classes[d.isoweekday()] + [(s.start - 30, s.end + 30) for s in shifts[d]]
                    for start, stop in _free_intervals(blocked):
                        start = (start + HALF_HOUR - 1) // HALF_HOUR * HALF_HOUR
                        length = min(limit, (stop - start) // HALF_HOUR * HALF_HOUR)
                        if length <= 0:
                            continue
                        score = (d, -length, weekly_minutes[week], used, start) if early else (-length, weekly_minutes[week], used, start, d)
                        if best_score is None or score < best_score:
                            best_score = score
                            best = Shift(d, start, start + length, c["project"], rate)
                if best is None:
                    raise ValueError(f"{c['project']} 尚有 {remaining / 60:g} 小時無法安排。"
                                     "請核對課表、聘期、校曆及每週工時限制。")
                shifts[best.day].append(best)
                week = best.day - timedelta(days=best.day.weekday())
                weekly_minutes[week] += best.minutes
                weekly_days[week].add(best.day)
                remaining -= best.minutes
    return sorted((s for day in shifts.values() for s in day), key=lambda s: (s.day, s.start))


def _capital_amount(value):
    digits = "零壹貳參肆伍陸柒捌玖"
    total = int(value)
    if total != value or not 0 < total < 100000000:
        raise ValueError("薪資總額須為一至八位數的新臺幣整數金額。")

    def group(number):
        result = ""
        for size, unit in ((1000, "仟"), (100, "佰"), (10, "拾"), (1, "")):
            digit, number = divmod(number, size)
            if digit:
                result += digits[digit] + unit
            elif result and number and not result.endswith("零"):
                result += "零"
        return result

    high, low = divmod(total, 10000)
    prefix = group(high) + "萬" if high else ""
    if high and 0 < low < 1000:
        prefix += "零"
    return prefix + group(low) + "元整"


def _filename(part):
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", str(part)).strip(" .")[:100]


def _workbook(student, c, shifts):
    groups = defaultdict(list)
    for shift in shifts:
        if shift.project == c["project"]:
            groups[(shift.day, shift.rate)].append(shift)
    entries = []
    for (day, rate), shifts_on_day in groups.items():
        for index in range(0, len(shifts_on_day), 2):
            entries.append((day, rate, shifts_on_day[index:index + 2]))
    entries.sort(key=lambda e: (e[0], e[2][0].start))
    if len(entries) > 26:
        raise ValueError("排班需要超過 26 列，超出單份出勤表範本容量。")

    buffer = BytesIO()
    with ZipFile(TEMPLATE) as source, ZipFile(buffer, "w", ZIP_DEFLATED) as target:
        sheet = ET.fromstring(source.read("xl/worksheets/sheet1.xml"))
        cells = {cell.get("r"): cell for cell in sheet.iter(NS + "c")}

        def put(ref, value):
            cell = cells[ref]
            if isinstance(value, str):
                cell.set("t", "inlineStr")
                ET.SubElement(ET.SubElement(cell, NS + "is"), NS + "t").text = value
            else:
                cell.set("t", "n")
                ET.SubElement(cell, NS + "v").text = str(value)

        put("B3", student["name"])
        put("G3", student["id"])
        put("B4", c["project"])
        put("B5", c["project_name"])
        put("B6", c["work"])
        amount = Decimal(0)
        for row, (day, rate, blocks) in enumerate(entries, start=9):
            put(f"A{row}", (day - date(1899, 12, 30)).days)
            for block, cols in zip(blocks, ("BCD", "EFG")):
                put(f"{cols[0]}{row}", block.start / 1440)
                put(f"{cols[1]}{row}", block.end / 1440)
                put(f"{cols[2]}{row}", Decimal(block.minutes) / 60)
            hours = Decimal(sum(block.minutes for block in blocks)) / 60
            put(f"H{row}", hours)
            put(f"I{row}", rate)
            put(f"J{row}", hours * rate)
            amount += hours * rate
        if amount != Decimal(str(c["pay_total"])):
            raise ValueError("出勤金額與合約薪資總額不符。")
        put("C35", _capital_amount(amount))

        for name in source.namelist():
            data = (ET.tostring(sheet, encoding="utf-8", xml_declaration=True)
                    if name == "xl/worksheets/sheet1.xml" else source.read(name))
            target.writestr(name, data)
    return buffer.getvalue()


def recommend_shifts(config, student_id, slots):
    contracts = [c for c in config["contracts"] if c["student_id"] == student_id]
    if not contracts:
        raise ValueError("找不到合約。")
    holidays = {date.fromisoformat(d) for d in config["holidays"]}
    bounds = tuple(date.fromisoformat(config[k]) for k in ("calendar_start", "calendar_end"))
    shifts = _allocate(contracts, slots, holidays, bounds, early=True)
    return [{"day": s.day.isoformat(), "start": s.start, "end": s.end,
             "project": s.project, "rate": str(s.rate)} for s in shifts]


def submitted_shifts(rows):
    return [Shift(date.fromisoformat(row["day"]), int(row["start"]), int(row["end"]),
                  row["project"], Decimal(str(row["rate"]))) for row in rows]


def generate_forms(config, month, selected_ids, schedules, submissions=None):
    """A month is YYYY-MM. None for selected_ids selects all its contracted students.

    The caller supplies only confirmed timetables covering the requested month.
    A present empty list represents a confirmed term with no scheduled classes.
    """
    if month is not None and (not isinstance(month, str) or not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month)):
        raise ValueError("請選擇有效的出勤月份。")
    contracts = [c for c in config["contracts"] if month is None or c["month"] == month]
    by_id = defaultdict(list)
    for c in contracts:
        by_id[c["student_id"]].append(c)
    ids = list(dict.fromkeys(by_id if selected_ids is None else selected_ids))
    if not ids:
        raise ValueError("本月沒有可產生出勤表的合約。")
    students = {s["id"]: s for s in config["students"]}
    holidays = {date.fromisoformat(d) for d in config["holidays"]}
    bounds = tuple(date.fromisoformat(config[k]) for k in ("calendar_start", "calendar_end"))
    files = []
    issues = []
    for sid in ids:
        name = students.get(sid, {}).get("name", sid)
        if sid not in by_id or sid not in students:
            issues.append(f"{name}：本月沒有合約。")
            continue
        if submissions is None and schedules.get(sid) is None:
            issues.append(f"{name}：缺少適用於該月的有效課表。")
            continue
        try:
            if submissions is not None:
                if sid not in submissions:
                    raise ValueError("學生尚未提交本月出勤時段。")
                shifts = submitted_shifts(submissions[sid])
            else:
                semester_contracts = [c for c in config["contracts"] if c["student_id"] == sid]
                shifts = _allocate(semester_contracts, schedules[sid], holidays, bounds)
            for c in by_id[sid]:
                filename = f"{_filename(name)}_{_filename(sid)}_{c['month']}_{_filename(c['project'])}" + (".xlsx" if submissions is not None else "_待核對.xlsx")
                month_shifts = [s for s in shifts if s.day.strftime("%Y-%m") == c["month"]]
                files.append((filename, _workbook(students[sid], c, month_shifts)))
        except ValueError as error:
            issues.append(f"{name}：{error}")
    if issues:
        raise ValueError("\n".join(issues))
    if len(files) == 1:
        return files[0]
    buffer = BytesIO()
    with ZipFile(buffer, "w", ZIP_DEFLATED) as bundle:
        for filename, data in files:
            bundle.writestr(filename, data)
    return f"工讀出勤表_{month or '本學期'}" + (".zip" if submissions is not None else "_待核對.zip"), buffer.getvalue()
