import io
import os
import tempfile
import unittest
from unittest.mock import patch

from app import create_app


WRITE = {"X-SHD": "1"}
BOOK = {"accounts": [], "transactions": [], "batches": [], "settings": {"unit": "CNY"}}


class AppTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, SHD_DATA_DIR=directory, SHD_HOST="", SHD_PASSWORD=""))
        self.client = create_app().test_client()

    def save(self, version, book):
        return self.client.put("/api/book", headers=WRITE, json={"version": version, "book": book})

    def test_conflict_preserves_saved_version(self):
        self.assertEqual(self.client.get("/api/book").json, {"version": 0, "book": None, "authenticated": False})
        self.assertEqual(self.save(0, BOOK).json, {"version": 1})
        self.assertEqual(self.save(0, dict(BOOK, settings={})).status_code, 409)
        self.assertEqual(self.save(1, {}).status_code, 400)
        self.assertEqual(create_app().test_client().get("/api/book").json["book"], BOOK)

    def test_loopback_only_and_cross_origin_protection(self):
        self.assertEqual(self.client.get("/api/book", headers={"Host": "other.test"}).status_code, 400)
        self.assertEqual(self.client.get("/api/book", environ_base={"REMOTE_ADDR": "192.0.2.10"}).status_code, 403)
        self.assertEqual(self.client.put("/api/book").status_code, 403)
        headers = {**WRITE, "Origin": "https://other.test"}
        self.assertEqual(self.client.put("/api/book", headers=headers).status_code, 403)
        self.assertEqual(self.client.get("/api/book").headers["Cache-Control"], "no-store")

    def test_private_host_requires_https_session(self):
        os.environ["SHD_HOST"] = "ledger.test"
        with self.assertRaises(ValueError):
            create_app()
        os.environ["SHD_PASSWORD"] = "测试密码-only"
        client = create_app().test_client()
        options = {"base_url": "https://ledger.test", "headers": WRITE}
        self.assertEqual(client.get("/api/book", base_url="http://ledger.test").status_code, 403)
        self.assertEqual(client.get("/api/book", **options).status_code, 401)
        self.assertEqual(client.post("/api/login", **options, json={"password": "wrong"}).status_code, 401)
        login = client.post("/api/login", **options, json={"password": os.environ["SHD_PASSWORD"]})
        self.assertIn("Secure", login.headers["Set-Cookie"])
        self.assertTrue(client.get("/api/book", **options).json["authenticated"])
        client.post("/api/logout", **options)
        self.assertEqual(client.get("/api/book", **options).status_code, 401)

    def test_import_preview_isolated_per_file(self):
        csv = "日期,名称,金额,类型\n2026-03-01,咖啡,9.50,消费".encode()
        files = [(io.BytesIO(b"invalid"), "bad.xlsx"), (io.BytesIO(csv), "good.csv")]
        response = self.client.post("/api/parse", headers=WRITE, data={"files": files})
        bad, good = response.json["files"]
        self.assertTrue(bad["errors"])
        self.assertEqual(good["rows"][0]["amount"], 950)
        self.assertNotEqual(bad["hash"], good["hash"])
        self.assertIsNone(self.client.get("/api/book").json["book"])

    def test_encrypted_backup_is_preview_only(self):
        password = "only-for-this-test"
        self.save(0, BOOK)
        backup = self.client.post("/api/backup", headers=WRITE, json={"password": password}).data
        self.assertNotIn(b"transactions", backup)
        self.save(1, dict(BOOK, settings={"unit": "SGD"}))

        def preview(data, key):
            fields = {"file": (io.BytesIO(data), "test.shd"), "password": key}
            return self.client.post("/api/restore", headers=WRITE, data=fields)

        self.assertEqual(preview(backup, "not-the-password").status_code, 400)
        self.assertEqual(preview(backup[:-20], password).status_code, 400)
        self.assertEqual(preview(backup, password).json["book"], BOOK)
        self.assertEqual(self.client.get("/api/book").json["book"]["settings"]["unit"], "SGD")
