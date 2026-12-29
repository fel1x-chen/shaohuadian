"""欧洲央行每日欧元参考价。只下载公开汇率表，交易日期和金额均留在本机。"""

import csv
import math
from bisect import bisect_right
from datetime import date
from http.client import HTTPException
from io import BytesIO, TextIOWrapper
from threading import Lock
from time import time
from urllib.request import urlopen
from zipfile import BadZipFile, ZipFile


ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip"
_lock = Lock()


def _read(data, currencies, start):
    history = {}
    with ZipFile(BytesIO(data)) as archive:
        entry = archive.getinfo("eurofxref-hist.csv")
        if entry.file_size > 8 * 1024 * 1024:
            raise ValueError("汇率表过大")
        with archive.open(entry) as file:
            reader = csv.DictReader(TextIOWrapper(file, encoding="utf-8-sig"))
            if not {"Date", "SGD", "CNY"}.issubset(reader.fieldnames or []):
                raise ValueError("汇率表格式错误")
            for row in reader:
                day = date.fromisoformat(row["Date"])
                if (start - day).days > 7 and history:
                    break  # ECB 按日期倒序排列
                rates = {"EUR": 1}
                for code in currencies:
                    if row.get(code) not in (None, "", "N/A"):
                        value = float(row[code])
                        if not math.isfinite(value) or value <= 0:
                            raise ValueError("汇率无效")
                        rates[code] = value
                history[day] = rates
    if not history:
        raise ValueError("汇率表为空")
    return history


def _history(path, currencies, days):
    start = min(days)
    cached = {}
    if path.exists():
        cached = _read(path.read_bytes(), currencies, start)
        if max(days) <= max(cached) or time() - path.stat().st_mtime < 3600:
            return cached, False
    try:
        with urlopen(ECB_URL, timeout=12) as response:
            data = response.read(2 * 1024 * 1024)
        history = _read(data, currencies, start)
    except (OSError, HTTPException, BadZipFile, KeyError, ValueError, csv.Error):
        return cached, True
    temp = path.with_suffix(".tmp")
    temp.write_bytes(data)
    temp.replace(path)
    return history, False


def daily_rates(directory, transactions, unit):
    days = set()
    currencies = {unit}
    for t in transactions:
        if t["currency"] == unit or t.get("mirrorId") or t["kind"] == "ignore":
            continue
        currencies.add(t["currency"])
        days.add(date.fromisoformat(t["date"]))
        if t.get("paidDate"):
            days.add(date.fromisoformat(t["paidDate"]))
    if not days:
        return {"quotes": {}, "offline": False}

    with _lock:
        history, offline = _history(directory / "eurofxref-hist.zip", currencies, days)
    published = sorted(history)
    quotes = {}
    for day in days:
        i = bisect_right(published, day) - 1
        if i < 0 or day > date.today():
            continue
        as_of = published[i]
        if (day - as_of).days <= 7:
            quotes[day.isoformat()] = {"asOf": as_of.isoformat(), **history[as_of]}
    return {"quotes": quotes, "offline": offline}
