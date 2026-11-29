"""Read weekly occupied periods from the university's text-based timetable PDF."""

import re
from bisect import bisect_right
from io import BytesIO

import pdfplumber


PERIODS = tuple(
    [(f"{hour:02}:10", f"{hour + 1:02}:00") for hour in range(8, 18)]
    + [("18:30", "19:20"), ("19:25", "20:15"), ("20:25", "21:15"), ("21:20", "22:10")]
)
_WEEKDAYS = ["星期" + day for day in "一二三四五六日"]
_FORMAT_ERROR = "無法辨識這份課表。請上傳校務系統匯出的文字版課表 PDF，或使用「填寫課表」。"


class _TimetableError(ValueError):
    """An expected, user-readable import issue."""


def _center_y(word):
    return (word["top"] + word["bottom"]) / 2


def _center_x(word):
    return (word["x0"] + word["x1"]) / 2


def _grid(words, student_id):
    headers = [w for w in words if w["text"] in _WEEKDAYS]
    headers.sort(key=_center_x)
    if [w["text"] for w in headers] != _WEEKDAYS:
        raise _TimetableError(_FORMAT_ERROR)

    title = "".join(w["text"] for w in words if w["bottom"] <= headers[0]["top"])
    owner = re.search(r"[（(]([a-zA-Z0-9]+)[）)]", title)
    if not owner or "課表" not in title:
        raise _TimetableError(_FORMAT_ERROR)
    if owner[1].upper() != student_id.strip().upper():
        raise _TimetableError("PDF 上的學號與登入學號不符，請選取自己的課表。")

    # Read row positions from the printed times: rows expand for long course names.
    times = [w for w in words if w["x1"] < headers[0]["x0"] and re.fullmatch(r"\d\d:\d\d", w["text"])]
    times.sort(key=_center_y)
    if [w["text"] for w in times] != [s for pair in PERIODS for s in pair]:
        raise _TimetableError(_FORMAT_ERROR)
    if any(first["bottom"] > second["top"] for first, second in zip(times, times[1:])):
        raise _TimetableError(_FORMAT_ERROR)
    time_column_right = max(w["x1"] for w in times)
    day_edges = [(_center_x(a) + _center_x(b)) / 2 for a, b in zip(headers, headers[1:])]
    row_edges = [
        (_center_y(times[i]) + _center_y(times[i + 1])) / 2
        for i in range(1, len(times) - 1, 2)
    ]
    footer = next((w for w in words if w["text"].startswith("導師") and w["top"] >= times[-1]["bottom"]), None)
    if footer is None:
        raise _TimetableError(_FORMAT_ERROR)
    header_bottom = max(w["bottom"] for w in headers)
    occupied = set()
    for word in words:
        if word["x0"] <= time_column_right or word["top"] < header_bottom:
            continue
        if word["bottom"] > footer["top"]:
            continue
        day = bisect_right(day_edges, _center_x(word)) + 1
        period = bisect_right(row_edges, _center_y(word)) + 1
        occupied.add((day, period))
    return [f"{day}-{period}" for day, period in sorted(occupied)]


def parse_timetable(pdf_bytes: bytes, student_id: str) -> list[str]:
    """Return occupied slots such as '1-6' (Monday, period six)."""
    if len(pdf_bytes) > 5 * 1024 * 1024 or not pdf_bytes.startswith(b"%PDF-"):
        raise _TimetableError("請選取 5 MB 以內的 PDF 課表。")
    try:
        with pdfplumber.open(BytesIO(pdf_bytes)) as document:
            if len(document.pages) != 1:
                raise _TimetableError("請匯入單頁的每週課表 PDF，或使用「填寫課表」。")
            return _grid(document.pages[0].extract_words(), student_id)
    except _TimetableError:
        raise
    except Exception as exc:
        raise ValueError(_FORMAT_ERROR) from exc
