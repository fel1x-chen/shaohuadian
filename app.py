import base64
import hashlib
import json
import os
import secrets
import sqlite3
from contextlib import closing
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives.kdf.argon2 import Argon2id
from flask import Flask, Response, abort, request, session
from waitress import serve

from parser import parse_file
from rates import daily_rates


BACKUP_HEADER = b"SHD1"
MAX_BOOK = 32 * 1024 * 1024


def backup_cipher(password, salt):
    if not isinstance(password, str) or len(password) < 8:
        abort(400, "备份密码至少需要 8 个字符。")
    kdf = Argon2id(salt=salt, length=32, iterations=3, lanes=4, memory_cost=65536)
    return Fernet(base64.urlsafe_b64encode(kdf.derive(password.encode())))


def validate_book(book):
    if not isinstance(book, dict) or not isinstance(book.get("settings"), dict):
        abort(400, "账本格式不正确。")
    for key in ("accounts", "transactions", "batches"):
        rows = book.get(key)
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            abort(400, "账户、交易或导入记录格式不正确。")


def json_body():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        abort(400, "请提交有效的 JSON 数据。")
    return payload


def create_app():
    app = Flask(__name__, static_url_path="")
    host = os.getenv("SHD_HOST")
    password = os.getenv("SHD_PASSWORD")
    if bool(host) != bool(password):
        raise ValueError("远程访问需同时设置 SHD_HOST 和 SHD_PASSWORD。")
    app.config.update(
        SECRET_KEY=secrets.token_bytes(32),
        SESSION_COOKIE_NAME="shd_session",
        SESSION_COOKIE_SECURE=True,
        SESSION_COOKIE_SAMESITE="Strict",
        TRUSTED_HOSTS=[host] if host else ["127.0.0.1", "localhost"],
        MAX_CONTENT_LENGTH=64 * 1024 * 1024,
    )
    app.json.ensure_ascii = False

    local_data = Path(os.getenv("LOCALAPPDATA", Path.home() / ".local" / "share"))
    data_dir = Path(os.getenv("SHD_DATA_DIR", local_data / "Shaohuadian"))
    data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    db_path = data_dir / "ledger.db"
    with closing(sqlite3.connect(db_path)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, book TEXT)")
        db.execute("INSERT OR IGNORE INTO ledger VALUES (1, 0, NULL)")

    def current():
        with closing(sqlite3.connect(db_path)) as db:
            return db.execute("SELECT version, book FROM ledger WHERE id=1").fetchone()

    @app.before_request
    def protect():
        if request.remote_addr != "127.0.0.1" or (host and not request.is_secure):
            return {"error": "仅允许本机访问或通过配置的 HTTPS 服务访问。"}, 403
        origin = request.headers.get("Origin")
        if origin and origin != request.host_url.rstrip("/"):
            return {"error": "请求来源与账本地址不一致。"}, 403
        if request.method in ("POST", "PUT") and request.headers.get("X-SHD") != "1":
            return {"error": "请求缺少安全标记。"}, 403
        if password and request.path.startswith("/api/") and request.endpoint != "login" and not session.get("ok"):
            return {"error": "请登录账本。"}, 401

    @app.after_request
    def headers(response):
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
            "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.errorhandler(400)
    def bad_request(error):
        return {"error": error.description}, 400

    @app.errorhandler(413)
    def too_large(error):
        return {"error": "一次上传不能超过 64 MiB，请分批导入。"}, 413

    @app.get("/")
    def index():
        return app.send_static_file("index.html")

    @app.post("/api/login")
    def login():
        if password:
            candidate = json_body().get("password")
            if not isinstance(candidate, str) or not secrets.compare_digest(candidate.encode(), password.encode()):
                return {"error": "密码错误。"}, 401
            session["ok"] = True
        return {"ok": True}

    @app.post("/api/logout")
    def logout():
        session.clear()
        return {"ok": True}

    @app.get("/api/book")
    def read_book():
        version, data = current()
        return {"version": version, "book": json.loads(data) if data else None, "authenticated": bool(password)}

    @app.get("/api/rates")
    def rates():
        _, data = current()
        if not data:
            return {"quotes": {}, "offline": False}
        book = json.loads(data)
        return daily_rates(data_dir, book["transactions"], book["settings"]["unit"])

    @app.put("/api/book")
    def save_book():
        payload = json_body()
        version, book = payload.get("version"), payload.get("book")
        if type(version) is not int or not 0 <= version < 2**63 - 1:
            abort(400, "账本版本无效。")
        validate_book(book)
        try:
            data = json.dumps(book, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            size = len(data.encode())
        except ValueError:
            abort(400, "账本包含无效的字符或数值。")
        if size > MAX_BOOK:
            abort(400, "账本超过 32 MiB，无法保存。")
        with closing(sqlite3.connect(db_path)) as db, db:
            updated = db.execute(
                "UPDATE ledger SET version=version+1, book=? WHERE id=1 AND version=?",
                (data, version),
            )
            if not updated.rowcount:
                return {"error": "账本已在其他页面更新，请刷新后重试。"}, 409
        return {"version": version + 1}

    @app.post("/api/parse")
    def parse():
        files = request.files.getlist("files")
        if not files:
            abort(400, "请选择账单文件。")
        results = []
        for file in files:
            data = file.read()
            try:
                result = parse_file(file.filename, data, request.form.get("zipPassword", ""))
            except ValueError as exc:
                result = {"source": "", "rows": [], "errors": [str(exc)]}
            results.append({"filename": file.filename, "hash": hashlib.sha256(data).hexdigest(), **result})
        return {"files": results}

    @app.post("/api/backup")
    def backup():
        _, data = current()
        if data is None:
            abort(400, "尚无可备份的账本。")
        salt = secrets.token_bytes(16)
        cipher = backup_cipher(json_body().get("password"), salt)
        return Response(
            BACKUP_HEADER + salt + cipher.encrypt(data.encode()),
            mimetype="application/octet-stream",
            headers={"Content-Disposition": 'attachment; filename="shaohuadian.shd"'},
        )

    @app.post("/api/restore")
    def restore():
        file = request.files.get("file")
        if not file:
            abort(400, "请选择备份文件。")
        data = file.read()
        if not data.startswith(BACKUP_HEADER) or len(data) <= 20:
            abort(400, "请选择有效的少花点备份文件。")
        cipher = backup_cipher(request.form.get("password"), data[4:20])
        try:
            book = json.loads(cipher.decrypt(data[20:]))
        except (InvalidToken, ValueError):
            abort(400, "密码错误或备份文件已损坏。")
        validate_book(book)
        return {"book": book}

    return app


if __name__ == "__main__":
    proxy = {}
    if os.getenv("SHD_HOST"):
        proxy = {"trusted_proxy": "127.0.0.1", "trusted_proxy_headers": {"x-forwarded-proto"}}
    serve(create_app(), host="127.0.0.1", port=8765, **proxy)
