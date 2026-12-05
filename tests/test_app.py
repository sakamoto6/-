import json
import os
import tempfile
import unittest
from datetime import date
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from werkzeug.security import generate_password_hash
from server.app import create_app, student_access_end


class ContractAccessTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.private = Path(folder.name)
        contracts = [self.contract("D0101001", "2026-11"), self.contract("D0101002", "2026-12")]
        (self.private / "config.json").write_text(json.dumps({"students": [
            {"id": "D0101001", "name": "甲"}, {"id": "D0101002", "name": "乙"}],
            "contracts": contracts}), encoding="utf-8")
        env = patch.dict(os.environ, {"TA_PASSWORD_HASH": generate_password_hash("secret"), "TA_USERNAME": "AITA"})
        env.start()
        self.addCleanup(env.stop)
        self.today = date(2026, 11, 15)
        self.client = create_app(self.private, clock=lambda: self.today).test_client()
        result = self.client.post("/api/login/ta", json={"username": "AITA", "password": "secret"})
        self.ta = {"Authorization": "Bearer " + result.json["token"]}

    def contract(self, sid, month):
        return {"student_id": sid, "month": month, "start": month + "-01", "end": month + "-30",
                "project": "P1", "hours": 8, "pay_type": "hourly", "pay_total": 1600,
                "pay_bands": [{"hours": 8, "rate": 200}], "insurance_basis": "school"}

    def test_id_login_and_contract_expiry(self):
        self.assertEqual(self.client.post("/api/login/student", json={"studentId": "D0101002"}).status_code, 403)
        result = self.client.post("/api/login/student", json={"studentId": "D0101001"})
        self.assertEqual(result.status_code, 200)
        student = {"Authorization": "Bearer " + result.json["token"]}
        self.assertEqual(self.client.get("/api/home", headers=student).json["student"]["id"], "D0101001")
        self.today = date(2027, 5, 30)
        self.assertEqual(self.client.get("/api/home", headers=student).status_code, 200)
        self.assertEqual(self.client.post("/api/login/student", json={"studentId": "D0101001"}).status_code, 200)
        self.today = date(2027, 5, 31)
        self.assertEqual(self.client.get("/api/home", headers=student).status_code, 403)
        self.assertEqual(self.client.post("/api/schedule", headers=student, json={"slots": []}).status_code, 403)
        self.assertEqual(self.client.post("/api/login/student", json={"studentId": "D0101001"}).status_code, 403)

    def test_six_month_access_clamps_short_month(self):
        self.assertEqual(student_access_end("2026-08-31"), date(2027, 2, 28))

    def test_roster_follows_month_and_selection(self):
        self.assertEqual([s["id"] for s in self.client.get("/api/home", headers=self.ta).json["students"]], ["D0101001"])
        december = self.client.get("/api/home?month=2026-12", headers=self.ta).json
        self.assertEqual([s["id"] for s in december["students"]], ["D0101002"])
        self.assertEqual(december["months"], ["2026-11", "2026-12"])
        invalid = self.client.post("/api/forms", headers=self.ta, json={"month": "2026-12", "studentIds": ["D0101001"]})
        self.assertEqual(invalid.status_code, 400)

    def test_contract_upload_adds_student(self):
        parsed = {"student_id": "D0101003", "name": "丙", "project": "P2", "start": "2026-11-01",
                  "end": "2026-11-30", "hours": 8, "pay_type": "hourly", "pay_total": 1600,
                  "pay_bands": [{"hours": 8, "rate": 200}], "insurance_basis": "school", "months": ["2026-11"]}
        with patch("server.app.parse_contract", return_value=parsed):
            result = self.client.post("/api/contracts", headers=self.ta, data={"studentId": "D0101003",
                "insuranceBasis": "school", "file": (BytesIO(b"%PDF-fixture"), "contract.pdf")})
        self.assertEqual(result.status_code, 200)
        self.assertIn("D0101003", [s["id"] for s in self.client.get("/api/home", headers=self.ta).json["students"]])
        self.assertEqual(self.client.post("/api/login/student", json={"studentId": "D0101003"}).status_code, 200)

    def test_contract_list_and_delete_revoke_only_target_contract(self):
        home = self.client.get("/api/home", headers=self.ta).json
        self.assertEqual(len(home["contracts"]), 2)
        target = next(c for c in home["contracts"] if c["studentId"] == "D0101001")
        student = self.client.post("/api/login/student", json={"studentId": "D0101001"})
        student_headers = {"Authorization": "Bearer " + student.json["token"]}
        request = {"contractId": target["id"]}
        self.assertEqual(self.client.post("/api/contracts/delete", headers=student_headers, json=request).status_code, 403)
        self.assertEqual(self.client.post("/api/contracts/delete", headers=self.ta, json=request).status_code, 200)
        self.assertEqual(self.client.post("/api/contracts/delete", headers=self.ta, json=request).status_code, 404)
        self.assertEqual(self.client.get("/api/home", headers=student_headers).status_code, 403)
        self.assertEqual(self.client.post("/api/login/student", json={"studentId": "D0101001"}).status_code, 403)
        remaining = self.client.get("/api/home?month=2026-12", headers=self.ta).json
        self.assertEqual([c["studentId"] for c in remaining["contracts"]], ["D0101002"])
        self.assertEqual([s["id"] for s in remaining["students"]], ["D0101002"])

    def test_delete_uploaded_multimonth_contract_removes_all_rows_and_pdf(self):
        parsed = {"student_id": "D0101003", "name": "丙", "project": "P2", "start": "2026-11-01",
                  "end": "2026-12-31", "hours": 16, "pay_type": "hourly", "pay_total": 3200,
                  "pay_bands": [{"hours": 16, "rate": 200}], "insurance_basis": "school", "months": ["2026-11", "2026-12"]}
        with patch("server.app.parse_contract", return_value=parsed):
            result = self.client.post("/api/contracts", headers=self.ta, data={"studentId": "D0101003",
                "insuranceBasis": "school", "file": (BytesIO(b"%PDF-fixture"), "contract.pdf")})
        self.assertEqual(result.status_code, 200)
        listed = self.client.get("/api/home", headers=self.ta).json["contracts"]
        uploaded = next(c for c in listed if c["studentId"] == "D0101003")
        self.assertEqual(uploaded["months"], ["2026-11", "2026-12"])
        self.assertEqual(uploaded["hours"], 16)
        self.assertEqual(len(list((self.private / "contracts").glob("*.pdf"))), 1)
        deleted = self.client.post("/api/contracts/delete", headers=self.ta, json={"contractId": uploaded["id"]})
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(len(list((self.private / "contracts").glob("*.pdf"))), 0)
        saved = json.loads((self.private / "config.json").read_text(encoding="utf-8"))
        self.assertFalse(any(c["student_id"] == "D0101003" for c in saved["contracts"]))


if __name__ == "__main__":
    unittest.main()
