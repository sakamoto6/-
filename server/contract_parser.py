"""Extract the fields required to register a university work contract."""
import calendar
import re
from datetime import date, timedelta
from io import BytesIO

import pdfplumber


def months_between(start, end):
    year, month = start.year, start.month
    while (year, month) <= (end.year, end.month):
        yield f"{year:04}-{month:02}"
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)


def monthly_rows(contract):
    """Split a longer appointment across months for the monthly form format."""
    start, end = date.fromisoformat(contract["start"]), date.fromisoformat(contract["end"])
    months = list(months_between(start, end))
    if len(months) == 1:
        return [{**contract, "month": months[0]}]
    weekdays = []
    for month in months:
        first = max(start, date.fromisoformat(month + "-01"))
        last = min(end, date(int(month[:4]), int(month[5:]), calendar.monthrange(int(month[:4]), int(month[5:]))[1]))
        weekdays.append(sum((first + timedelta(days=i)).weekday() < 5 for i in range((last-first).days+1)))
    if not all(weekdays):
        raise ValueError("聘期內有月份沒有工作日，請核對合約。")
    units = int(contract["hours"] * 2)
    weights = [units * count / sum(weekdays) for count in weekdays]
    shares = [int(weight) for weight in weights]
    for index in sorted(range(len(months)), key=lambda i: weights[i]-shares[i], reverse=True)[:units-sum(shares)]:
        shares[index] += 1
    if not all(shares):
        raise ValueError("合約工時不足以分配至每個月份，請核對合約。")
    rows = []
    if contract["pay_type"] == "hourly":
        bands = [[int(b["hours"] * 2), b["rate"]] for b in contract["pay_bands"]]
    for month, share in zip(months, shares):
        row = {**contract, "month": month, "hours": share / 2}
        if contract["pay_type"] == "hourly":
            remaining, allocated = share, []
            for band in bands:
                take = min(remaining, band[0])
                if take:
                    allocated.append({"hours": take / 2, "rate": band[1]})
                    band[0] -= take
                    remaining -= take
            row["pay_bands"] = allocated
            row["pay_total"] = sum(b["hours"] * b["rate"] for b in allocated)
        else:
            row["pay_total"] = round(contract["pay_total"] * share / units)
        rows.append(row)
    if contract["pay_type"] == "monthly":
        rows[-1]["pay_total"] += contract["pay_total"] - sum(r["pay_total"] for r in rows)
    return rows


def parse_contract(pdf_bytes, student_id, insurance_basis):
    if len(pdf_bytes) > 5 * 1024 * 1024 or not pdf_bytes.startswith(b"%PDF-"):
        raise ValueError("請上傳 5 MB 以內的合約 PDF。")
    if not re.fullmatch(r"[A-Z][0-9]{7}", student_id):
        raise ValueError("請輸入合約對應的八碼學號。")
    if insurance_basis not in {"school", "outside_employer", "limited_student"}:
        raise ValueError("請選擇合約對應的健保狀態。")
    with pdfplumber.open(BytesIO(pdf_bytes)) as document:
        text = "\n".join(page.extract_text() or "" for page in document.pages[:3])
    text = re.sub(r"[\ue000-\uf8ff]", "：", text).replace("年", "年")
    lines = text.splitlines()
    name = re.search(r"\n([^\s：]{2,12})\s*[（(：]以下簡稱乙方", text)
    project = re.search(r"[(（]一[)）]\s*計畫名稱[：:]\s*(.+?)[，,：]\s*計畫編號[：:]\s*([A-Za-z0-9]+)", text, re.S)
    dates = re.search(r"聘僱期間自\s*(\d{2,3})\D{1,3}(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*至\s*(\d{2,3})\D{1,3}(\d{1,2})\s*月\s*(\d{1,2})\s*日", text)
    work = re.search(r"▓臨時人員/工讀生[^\n]*?工作內容為[：:]\s*([^\n]+)", text)
    compact = re.sub(r"\s+", "", text)
    monthly = re.search(r"▓按月計薪.*?月薪[：]*_*(\d+)_*元整.*?工作總時數[：]*_*(\d+)_*小時", compact)
    hourly_line = re.search(r"▓按時計薪.*?薪資總額[：]*_*(\d+)_*元整", compact)
    if not all((name, project, dates, work)) or not (monthly or hourly_line):
        raise ValueError("無法完整辨識姓名、聘期、計畫或薪資，請使用校方原始文字版合約 PDF。")
    start = date(int(dates[1]) + 1911, int(dates[2]), int(dates[3]))
    end = date(int(dates[4]) + 1911, int(dates[5]), int(dates[6]))
    if start > end:
        raise ValueError("合約起訖日期不正確。")
    if monthly:
        hours, pay = int(monthly[2]), int(monthly[1])
        pay_type, bands = "monthly", []
    else:
        segment = compact[compact.index("▓按時計薪"):compact.index("薪資總額", compact.index("▓按時計薪"))]
        bands = [{"rate": int(a), "hours": int(b)} for a, b in re.findall(
            r"時薪[：]*_*(\d+)_*元整[，,：]*工作時數[：]*_*(\d+)_*小時", segment)]
        hours = sum(b["hours"] for b in bands)
        pay = int(hourly_line[1])
        pay_type = "hourly"
        if not bands or sum(b["hours"] * b["rate"] for b in bands) != pay:
            raise ValueError("合約薪級與薪資總額無法核對。")
    if not hours or not pay:
        raise ValueError("合約工時與薪資須大於零。")
    return {"student_id": student_id, "name": name[1], "project": project[2],
            "project_name": project[1].strip(), "work": work[1].strip(),
            "start": start.isoformat(), "end": end.isoformat(),
            "hours": hours, "pay_type": pay_type, "pay_total": pay,
            "pay_bands": bands, "insurance_basis": insurance_basis,
            "months": list(months_between(start, end))}
