import calendar
import hashlib
import json
import os
import re
import secrets
import smtplib
import sqlite3
import ssl
import time
from datetime import date, datetime, timedelta, timezone
from email.message import EmailMessage
from functools import wraps
from io import BytesIO
from pathlib import Path

from flask import Flask, abort, g, jsonify, request, send_file, send_from_directory
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash

from .forms import generate_forms
from .timetable import PERIODS, parse_timetable
from .contract_parser import parse_contract, monthly_rows

ROOT = Path(__file__).resolve().parents[1]
TAIPEI = timezone(timedelta(hours=8))
VALID_SLOTS = {f"{d}-{p}" for d in range(1, 8) for p in range(1, 15)}
EMAIL = re.compile(r"[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+")


def semester(day):
    if day.month == 8:
        return None
    if 2 <= day.month <= 7:
        return (date(day.year, 2, 1), date(day.year, 7, 31))
    start_year = day.year if day.month >= 9 else day.year - 1
    return (date(start_year, 9, 1), date(start_year + 1, 1, 31))


def db():
    if "db" not in g:
        g.db = sqlite3.connect(g.db_path, timeout=15)
        g.db.row_factory = sqlite3.Row
    return g.db


def purge(conn, today):
    with conn:
        conn.execute("DELETE FROM timetable WHERE ends < ?", (today.isoformat(),))
        conn.execute("DELETE FROM sessions WHERE expires <= ?", (time.time(),))
        conn.execute("DELETE FROM attempts WHERE at <= ?", (time.time() - 600,))


def setup(path):
    with sqlite3.connect(path) as conn:
        conn.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA secure_delete=ON;
            CREATE TABLE IF NOT EXISTS contacts (sid TEXT PRIMARY KEY, email TEXT UNIQUE, subject TEXT UNIQUE);
            CREATE TABLE IF NOT EXISTS timetable (sid TEXT PRIMARY KEY, starts TEXT, ends TEXT,
                slots TEXT, pdf BLOB, updated TEXT);
            CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, role TEXT, sid TEXT, expires REAL);
            CREATE TABLE IF NOT EXISTS attempts (ip TEXT, at REAL);
        """)


def session_token(role, sid=""):
    token = secrets.token_urlsafe(40)
    with db():
        db().execute("INSERT INTO sessions VALUES (?, ?, ?, ?)",
                     (digest(token), role, sid, time.time() + 8 * 3600))
    return jsonify(token=token, role=role)


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def guard(*roles):
    def decorate(fn):
        @wraps(fn)
        def checked(*args, **kwargs):
            token = request.headers.get("Authorization", "").removeprefix("Bearer ")
            row = db().execute("SELECT * FROM sessions WHERE digest=? AND expires>?",
                               (digest(token), time.time())).fetchone()
            if not row:
                abort(401, "登入已逾時，請重新登入。")
            if row["role"] not in roles:
                abort(403, "此帳戶沒有操作權限。")
            g.session = row
            return fn(*args, **kwargs)
        return checked
    return decorate


def payload():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        abort(400, "請求格式錯誤。")
    return data


def field(data, key):
    val = data.get(key)
    return val.strip() if isinstance(val, str) else ""


def create_app(private=None, verify_google=None, clock=None):
    private = Path(private or os.environ.get("ATTENDANCE_DATA", ROOT / "private"))
    config_path = private / "config.json"
    config = json.loads(config_path.read_text(encoding="utf-8-sig"))
    local = private / "settings.json"
    settings = json.loads(local.read_text(encoding="utf-8-sig")) if local.exists() else {}
    def setting(key, default=""):
        return os.environ.get(key, settings.get(key, default))

    def reload_config():
        current = json.loads(config_path.read_text(encoding="utf-8-sig"))
        config.clear()
        config.update(current)
        roster.clear()
        roster.update({s["id"]: s for s in config["students"]})

    roster = {s["id"]: s for s in config["students"]}
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 5 * 1024 * 1024 + 8192
    database = private / "attendance.sqlite3"
    setup(database)
    current_day = clock or (lambda: datetime.now(TAIPEI).date())
    app.config.update(DATABASE=database, TODAY=current_day)

    @app.before_request
    def start_request():
        g.db_path = database
        if request.path.startswith("/api/"):
            origin = request.headers.get("Origin")
            allowed = {setting("FRONTEND_ORIGIN"), request.host_url.rstrip("/")}
            if origin and origin not in allowed:
                abort(403, "網頁來源尚未獲授權。")
            if request.method == "OPTIONS":
                return "", 204
            g.today = current_day()
            g.term = semester(g.today)
            reload_config()
            purge(db(), g.today)

    @app.teardown_appcontext
    def close(_):
        conn = g.pop("db", None)
        if conn is not None:
            conn.close()

    @app.after_request
    def headers(response):
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
            origin = request.headers.get("Origin")
            if origin and origin == setting("FRONTEND_ORIGIN"):
                response.headers.update({"Access-Control-Allow-Origin": origin, "Vary": "Origin",
                    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                    "Access-Control-Allow-Headers": "Content-Type, Authorization",
                    "Access-Control-Expose-Headers": "Content-Disposition"})
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        return response

    @app.errorhandler(HTTPException)
    def http_error(error):
        msg = "檔案太大，請選擇 5 MB 以內的 PDF。" if error.code == 413 else error.description
        return jsonify(error=msg), error.code

    @app.errorhandler(ValueError)
    def invalid(error):
        return jsonify(error=str(error)), 400

    @app.get("/")
    @app.get("/<path:asset>")
    def static_file(asset="index.html"):
        return send_from_directory(ROOT / "web", asset)

    @app.get("/api/config")
    def public_config():
        return jsonify(periods=PERIODS)

    def login_attempt():
        ip = request.remote_addr or ""
        with db():
            db().execute("BEGIN IMMEDIATE")
            count = db().execute("SELECT COUNT(*) FROM attempts WHERE ip=? AND at>?",
                                 (ip, time.time()-600)).fetchone()[0]
            if count >= 25:
                abort(429, "嘗試次數過多，請於十分鐘後再試。")
            row = db().execute("INSERT INTO attempts VALUES (?,?)", (ip, time.time()))
            return row.lastrowid

    def signed_in(role, attempt, sid=""):
        db().execute("DELETE FROM attempts WHERE rowid=?", (attempt,))
        return session_token(role, sid)

    @app.post("/api/login/ta")
    def login_ta():
        data = payload()
        attempt = login_attempt()
        password_hash = setting("TA_PASSWORD_HASH")
        if not password_hash:
            abort(503, "尚未設定助教帳戶。")
        if (field(data, "username") != setting("TA_USERNAME", "AITA") or
                not check_password_hash(password_hash, field(data, "password"))):
            abort(401, "帳號或密碼錯誤。")
        return signed_in("ta", attempt)

    @app.post("/api/login/student")
    def login_student():
        data = payload()
        attempt = login_attempt()
        sid = field(data, "studentId").upper()
        if not any(c["student_id"] == sid and c["start"] <= g.today.isoformat() <= c["end"]
                   for c in config["contracts"]):
            abort(403, "目前沒有有效聘期的合約，請確認學號。")
        return signed_in("student", attempt, sid)

    @app.post("/api/logout")
    @guard("student", "ta")
    def logout():
        with db():
            db().execute("DELETE FROM sessions WHERE digest=?", (g.session["digest"],))
        return jsonify(ok=True)

    def row_view(sid):
        row = db().execute("SELECT starts,ends,slots,updated,pdf IS NOT NULL AS original "
                           "FROM timetable WHERE sid=?", (sid,)).fetchone()
        email = db().execute("SELECT email FROM contacts WHERE sid=?", (sid,)).fetchone()
        return {**roster[sid], "email": email[0] if email else "",
                "schedule": {**dict(row), "slots": json.loads(row["slots"])} if row else None}

    def active_contracts(month=None):
        if month:
            return [c for c in config["contracts"] if c["start"][:7] <= month <= c["end"][:7]]
        return [c for c in config["contracts"] if c["start"] <= g.today.isoformat() <= c["end"]]

    @app.get("/api/home")
    @guard("student", "ta")
    def home():
        term = [d.isoformat() for d in g.term] if g.term else None
        if g.session["role"] == "student":
            if not any(c["student_id"] == g.session["sid"] for c in active_contracts()):
                abort(403, "合約聘期已結束。")
            return jsonify(role="student", term=term, student=row_view(g.session["sid"]))
        month = request.args.get("month") or g.today.strftime("%Y-%m")
        if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
            abort(400, "請選擇有效的出勤月份。")
        active = {c["student_id"] for c in active_contracts(month)}
        return jsonify(role="ta", term=term, students=[row_view(sid) for sid in roster if sid in active],
                       month=month, months=sorted({c["month"] for c in config["contracts"]}))

    @app.post("/api/contracts")
    @guard("ta")
    def upload_contract():
        sid = request.form.get("studentId", "").strip().upper()
        basis = request.form.get("insuranceBasis", "")
        pdf = request.files.get("file")
        if not pdf:
            abort(400, "請選擇合約 PDF。")
        raw = pdf.read()
        parsed = parse_contract(raw, sid, basis)
        student = roster.get(sid)
        if student and student["name"] != parsed["name"]:
            abort(400, "此學號已登記其他姓名，請核對合約。")
        rows = monthly_rows({k: v for k, v in parsed.items() if k not in {"name", "months"}})
        if any(c["student_id"] == sid and c["project"] == row["project"] and c["month"] == row["month"]
               for row in rows for c in config["contracts"]):
            abort(409, "此學生的相同計畫及月份已有合約。")
        new_config = {**config, "students": config["students"] + ([] if student else [{"id": sid, "name": parsed["name"]}]),
                      "contracts": config["contracts"] + rows}
        if "calendar_start" in config:
            new_config["calendar_start"] = min(config["calendar_start"], parsed["start"])
        if "calendar_end" in config:
            new_config["calendar_end"] = max(config["calendar_end"], parsed["end"])
        contract_dir = private / "contracts"
        contract_dir.mkdir(exist_ok=True)
        contract_file = contract_dir / f"{sid}-{secrets.token_hex(12)}.pdf"
        contract_file.write_bytes(raw)
        temp = config_path.with_suffix(".tmp")
        try:
            temp.write_text(json.dumps(new_config, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(temp, config_path)
        except Exception:
            contract_file.unlink(missing_ok=True)
            raise
        reload_config()
        return jsonify(ok=True, student=parsed["name"], months=parsed["months"])

    @app.post("/api/schedule")
    @guard("student")
    def save_schedule():
        if not g.term:
            abort(409, "八月為學期間空檔，九月一日起可儲存新學期課表。")
        sid = g.session["sid"]
        if not any(c["student_id"] == sid for c in active_contracts()):
            abort(403, "合約聘期已結束。")
        pdf = None
        if "file" in request.files:
            pdf = request.files["file"].read()
            slots = parse_timetable(pdf, sid)
        else:
            slots = payload().get("slots")
            if not isinstance(slots, list) or len(slots) > 98 or any(
                    not isinstance(s, str) or s not in VALID_SLOTS for s in slots):
                abort(400, "課表節次格式錯誤。")
            slots = sorted(set(slots))
        with db():
            db().execute("INSERT OR REPLACE INTO timetable VALUES (?,?,?,?,?,?)",
                         (sid, *[d.isoformat() for d in g.term], json.dumps(slots), pdf, g.today.isoformat()))
        return jsonify(ok=True)

    @app.get("/api/original/<sid>")
    @guard("student", "ta")
    def original(sid):
        if g.session["role"] == "student" and sid != g.session["sid"]:
            abort(403, "僅能下載自己的課表。")
        if g.session["role"] == "student" and not any(c["student_id"] == sid for c in active_contracts()):
            abort(403, "合約聘期已結束。")
        row = db().execute("SELECT pdf FROM timetable WHERE sid=?", (sid,)).fetchone()
        if not row or not row[0]:
            abort(404, "沒有可下載的原始 PDF。")
        return send_file(BytesIO(row[0]), mimetype="application/pdf", as_attachment=True,
                         download_name=f"{sid}.pdf")

    @app.post("/api/contact")
    @guard("ta")
    def save_contact():
        data = payload()
        sid, email = field(data, "studentId"), field(data, "email").casefold()
        if sid not in roster or len(email) > 254 or not EMAIL.fullmatch(email) or not email.isascii():
            abort(400, "請輸入有效的學生電子郵件。")
        try:
            with db():
                db().execute("INSERT INTO contacts(sid,email) VALUES (?,?) ON CONFLICT(sid) "
                             "DO UPDATE SET email=excluded.email", (sid, email))
        except sqlite3.IntegrityError:
            abort(409, "此電子郵件已登記於其他學號。")
        return jsonify(ok=True)

    def selection(data):
        sid = data.get("studentId")
        ids = data.get("studentIds")
        if ids is not None:
            if not isinstance(ids, list) or not ids or len(ids) > len(roster) or any(
                    not isinstance(item, str) or item not in roster for item in ids):
                abort(400, "請勾選有效的學生。")
            return list(dict.fromkeys(ids))
        if sid is None:
            return None
        if not isinstance(sid, str) or sid not in roster:
            abort(400, "找不到這位學生。")
        return [sid]

    @app.post("/api/forms")
    @guard("ta")
    def forms():
        data = payload()
        month = data.get("month")
        if month is None:
            month = g.today.strftime("%Y-%m")
        if not isinstance(month, str) or not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
            abort(400, "請選擇有效的出勤月份。")
        rows = db().execute("SELECT sid,slots FROM timetable WHERE starts=? AND ends=?",
                            tuple(d.isoformat() for d in g.term) if g.term else ("", ""))
        schedules = {r["sid"]: json.loads(r["slots"]) for r in rows}
        valid = {c["student_id"] for c in active_contracts(month)}
        chosen = selection(data)
        if chosen is not None and not set(chosen) <= valid:
            abort(400, "所選月份沒有這位學生的有效合約。")
        name, blob = generate_forms({**config, "contracts": active_contracts(month)},
                                    month, chosen, schedules)
        return send_file(BytesIO(blob), download_name=name, as_attachment=True)

    @app.post("/api/reminders")
    @guard("ta")
    def reminders():
        data = payload()
        month = data.get("month") or g.today.strftime("%Y-%m")
        if not isinstance(month, str) or not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
            abort(400, "請選擇有效的出勤月份。")
        valid = {c["student_id"] for c in active_contracts(month)}
        ids = selection(data) or list(valid)
        if not set(ids) <= valid:
            abort(400, "所選月份沒有這位學生的有效合約。")
        host, sender = setting("SMTP_HOST"), setting("SMTP_FROM")
        if not host or not sender:
            abort(503, "尚未設定寄信服務，請先設定 SMTP。")
        sent, failed = [], []
        recipients = []
        for sid in ids:
            email = db().execute("SELECT email FROM contacts WHERE sid=?", (sid,)).fetchone()
            if email:
                recipients.append((sid, email[0]))
            else:
                failed.append(roster[sid]["name"] + "（尚未登記信箱）")
        if recipients:
            try:
                context = ssl.create_default_context()
                if setting("SMTP_SECURITY", "starttls") == "ssl":
                    smtp = smtplib.SMTP_SSL(host, int(setting("SMTP_PORT", "465")), timeout=12, context=context)
                else:
                    smtp = smtplib.SMTP(host, int(setting("SMTP_PORT", "587")), timeout=12)
                try:
                    if setting("SMTP_SECURITY", "starttls") != "ssl":
                        smtp.starttls(context=context)
                    if setting("SMTP_USER"):
                        smtp.login(setting("SMTP_USER"), setting("SMTP_PASSWORD"))
                    for sid, email in recipients:
                        message = EmailMessage()
                        message["From"], message["To"] = sender, email
                        message["Subject"] = "工讀出勤表簽名提醒"
                        message.set_content(f"{roster[sid]['name']}同學您好：\n\n請與助教核對實際出勤日期、時段與工時，並前來簽署工讀出勤表。\n\n課程助教")
                        try:
                            smtp.send_message(message)
                            sent.append(roster[sid]["name"])
                        except (smtplib.SMTPException, OSError):
                            failed.append(roster[sid]["name"] + "（寄送失敗）")
                finally:
                    smtp.close()
            except (smtplib.SMTPException, OSError):
                abort(502, "寄信服務連線或驗證失敗，請檢查 SMTP 設定。")
        return jsonify(sent=sent, failed=failed)

    return app
