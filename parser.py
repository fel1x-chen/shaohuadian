"""个人对账文件转为可预览的原始记录。跨来源关联在导入时处理。"""

import csv
import re
import unicodedata
from datetime import datetime
from decimal import Decimal
from io import BytesIO, StringIO
from pathlib import Path
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZipFile

import openpyxl
import pdfplumber
import pyzipper
import xlrd
from defusedxml.common import DefusedXmlException
from pdfplumber.utils.exceptions import PdfminerException


HEADERS = {
    "date": "日期 交易日期 交易日 交易日期时间 入账日期 记账日期 记帐日期 交易时间 交易创建时间 消费时间 消费日期 下单时间 付款时间 发生时间 Date TransactionDate TxnDate PostingDate PostedDate ValueDate",
    "time": "时间 交易时间 记账时间 记帐时间 Time TransactionTime",
    "name": "名称 交易对方 对方户名 对方账户名 对方账号与户名 商户名称 商户 商家名称 交易名称 交易描述 Payee Merchant Description TransactionDescription Particulars TransactionDetails Details Narrative",
    "counterparty": "交易对方 对方户名 对方账户名 对方账号与户名 Payee Counterparty",
    "item": "商品 商品说明 商品名称 订单名称 订单信息 交易内容 用途 交易地点/附言 交易场所 摘要 业务摘要 TransactionRef1 Reference1",
    "amount": "金额 交易金额 收支金额 收入/支出金额 发生额 订单金额 实付金额 消费金额 入账金额 记账金额 Amount TransactionAmount",
    "debit": "支出 支出金额 支出额 借方发生额 借方金额 借方 转出金额 Debit DebitAmount Withdrawal Withdrawals MoneyOut",
    "credit": "收入 收入金额 收入额 贷方发生额 贷方金额 贷方 转入金额 Credit CreditAmount Deposit Deposits MoneyIn",
    "direction": "收/支 收支类型 借贷 借贷标志 收支方向 资金方向 Dr/Cr Cr/Dr Debit/Credit",
    "kind": "类型 交易类型 业务类型 交易种类 Type TransactionType",
    "currency": "币种 币别 交易币种 货币 币种名称 CCY Currency CurrencyCode",
    "account": "账户 账户名称 支付方式 付款方式 收/付款方式 资金渠道 付款渠道 付款银行 Account AccountName",
    "number": "账号 卡号 账户号码 AccountNumber AccountNo",
    "category": "分类 交易分类 消费分类 Category",
    "ref": "交易单号 交易号 交易订单号 订单号 流水号 交易流水号 交易序号 TransactionID ReferenceNo TransactionRefNo",
    "originalRef": "原交易单号 原交易订单号 原交易号 原订单号 原交易流水号 OriginalTransactionID",
    "status": "状态 当前状态 交易状态 订单状态 支付状态 Status",
    "refunded": "已退金额 成功退款 累计退款金额 退款金额",
    "note": "备注 附言 说明 交易备注 TransactionRef2 Reference2 Remark Remarks Memo Reference",
    "detail": "TransactionRef3 Reference3",
}
SOURCES = {
    "中行新加坡": r"中国银行新加坡|中行新加坡|新加坡中行|(?:bankofchina|boc)(?:sg|singapore)",
    "DBS": r"dbs|posb|星展",
    "建设银行": r"建设银行|建行|ccb",
    "中国银行": r"中国银行|中行|bankofchina|boc",
    "微信": r"微信|wechat",
    "支付宝": r"支付宝|alipay",
    "抖音月付": r"抖音月付|月付账单",
    "京东白条": r"京东白条|白条账单",
    "花呗": r"花呗",
}
LOANS = ("花呗", "京东白条", "抖音月付")
CURRENCIES = {"人民币": "CNY", "人民币元": "CNY", "RMB": "CNY", "元": "CNY", "¥": "CNY", "￥": "CNY",
              "新加坡元": "SGD", "新元": "SGD", "新币": "SGD", "新加坡币": "SGD", "S$": "SGD",
              "美元": "USD", "港币": "HKD", "欧元": "EUR"}
MAX_ROWS = 30000


def _text(cell):
    if cell is None:
        return ""
    if isinstance(cell, float) and cell.is_integer():
        return str(int(cell))
    return str(cell).strip(" \r\n\t\ufeff\u3000\x60'").replace("\n", " ")


def _key(text):
    text = unicodedata.normalize("NFKC", text).lower()
    return re.sub(r"\((?:元|人民币|cny|sgd|s\$)\)|[\W_]", "", text)


def _columns(row):
    names = [_key(cell) for cell in row]
    if not any("日" in key or "时间" in key or "date" in key for key in names):
        return
    columns = {}
    for field, labels in HEADERS.items():
        for label in labels.split():
            if _key(label) in names:
                columns[field] = names.index(_key(label))
                break
    if "date" in columns and ("amount" in columns or {"credit", "debit"} <= columns.keys()):
        if columns.get("time") == columns["date"]:
            del columns["time"]
        return columns


def _source(title, header):
    fields = "".join(header)
    if "交易对方" in fields:
        if "当前状态" in fields or "商户单号" in fields:
            return "微信"
        if "交易分类" in fields or "商家订单号" in fields:
            return "支付宝"
    title = _key(title)
    return next((name for name, pattern in SOURCES.items() if re.search(pattern, title)), "通用")


def _when(day, clock):
    parts = re.fullmatch(r"(.+?)(?:[T ](\d{1,2}:\d\d(?::\d\d)?)(?:\.\d+)?)?", day)
    if not parts:
        raise ValueError("缺少交易日期")
    day, attached = parts.groups()
    day = re.sub(r"[年月./]|\s+", "-", day.replace("日", ""))
    for fmt in ("%Y-%m-%d", "%Y%m%d", "%d-%m-%Y", "%d-%b-%Y", "%d-%b-%y", "%d-%m-%y"):
        try:
            value = datetime.strptime(day, fmt).date()
            break
        except ValueError:
            continue
    else:
        raise ValueError("交易日期无效或缺少年份")
    clock = clock or attached
    if clock:
        if re.fullmatch(r"\d{5,6}", clock):
            clock = clock.zfill(6)
            clock = f"{clock[:2]}:{clock[2:4]}:{clock[4:]}"
        try:
            clock = datetime.strptime(clock, "%H:%M:%S" if clock.count(":") == 2 else "%H:%M").time()
        except ValueError:
            raise ValueError("交易时间无效") from None
    return value.isoformat(), str(clock) if clock else ""


def _cents(raw):
    if raw in ("", "/", "-", "—", "--"):
        return 0
    number = re.sub(r"(?i)SGD|CNY|RMB|USD|S\$|[$¥￥元\s]", "", raw).replace("−", "-")
    if number.startswith("(") and number.endswith(")"):
        number = "-" + number[1:-1]
    if not re.fullmatch(r"[+-]?(?:\d{1,13}|\d{1,3}(?:,\d{3}){1,4})(?:\.\d{1,2}0*)?", number):
        raise ValueError("金额格式无效")
    return int(Decimal(number.replace(",", "")) * 100)


def _reference(value):
    # Excel 数值型长单号可能已丢失尾数，不可拿来自动去重。
    if isinstance(value, (int, float)) and abs(value) >= 10**15:
        return ""
    text = _text(value)
    if text.startswith('="') and text.endswith('"'):
        text = text[2:-1]
    if text.upper() in ("-", "--", "—", "/", "0", "N/A", "无") or re.fullmatch(r"[\d.]+[Ee][+-]?\d+", text):
        return ""
    return text


def _kind(fields, direction, description, status):
    kind = fields["kind"].lower().replace(" ", "")
    if kind in ("不统计", "ignore") or re.search("已关闭|交易关闭|已取消|已撤销|支付失败|交易失败|declined|cancelled", status):
        return "ignore"
    if kind in ("预计待扣", "待付", "待扣款", "待确认", "预授权", "pending") or re.search("待扣款|待支付|待付款|待确认|未入账|待入账|pending|预授权", status):
        return "pending"
    if kind in ("确认待付", "payable"):
        return "payable"
    if "退款" in kind or fields["category"] == "退款" or re.search(r"^退款|^refund\b", description, re.I):
        return "ignore" if re.search("退款中|退款失败|退款关闭", status) else "refund"
    if kind in ("refund", "退货") or (direction == "income" and re.search("退款|退货|refund", description + status, re.I)):
        return "refund"
    if kind in ("手续费", "费用", "fee") or re.search("分期手续费|分期服务费|service fee", description):
        return "fee"
    if "还款" in kind or kind == "repayment" or ("还款" in description and re.search("花呗|白条|月付|信用卡", description)):
        return "repayment"
    if direction != "expense" and re.search(r"群收款|AA\s*[收回]款|收回垫付|collection", description, re.I):
        return "collection"
    if kind == "本人互转" or re.search("本人转账|账户互转|零钱提现|零钱充值|余额提现|余额充值|余额宝转|零钱通转", description):
        return "transfer"
    if direction:
        return direction
    if kind in ("转账", "转入", "转出", "transfer") or fields["direction"] in ("不计收支", "中性交易"):
        return "transfer"
    if kind in ("收入", "income", "工资", "收款"):
        return "income"
    if kind in ("支出", "expense", "消费", "购物", "支付", "商户消费"):
        return "expense"
    return ""


def _row(raw, columns, source, default_currency, line):
    fields = dict.fromkeys(HEADERS, "")
    for key, index in columns.items():
        if index < len(raw):
            fields[key] = _reference(raw[index]) if key in ("ref", "originalRef") else _text(raw[index])
    day, clock = _when(fields["date"], fields["time"])
    direction = fields["direction"].lower()
    if {"credit", "debit"} <= columns.keys():
        debit, credit = _cents(fields["debit"]), _cents(fields["credit"])
        if debit and credit:
            raise ValueError("借方和贷方金额均非零")
        amount = credit - debit
        direction = "income" if amount > 0 else "expense"
    else:
        amount = _cents(fields["amount"])
        if direction in ("支", "支出", "转出", "借", "借方", "debit", "dr", "d", "付"):
            direction = "expense"
        elif direction in ("收", "收入", "转入", "贷", "贷方", "credit", "cr", "c"):
            direction = "income"
        elif direction in ("不计收支", "中性交易", "/", "-"):
            direction = ""
        elif direction:
            raise ValueError("无法识别收支方向")
    if not amount:
        raise ValueError("缺少非零金额")
    name = fields["name"] or fields["item"] or fields["note"] or fields["kind"] or fields["counterparty"]
    if not name:
        raise ValueError("缺少交易名称")
    description = " ".join([fields["kind"], fields["category"], name, fields["item"], fields["note"], fields["detail"]]).strip()
    status = fields["status"]
    kind = _kind(fields, direction, description, status.lower())
    if not kind:
        if source in LOANS:
            kind = "expense"
        elif source in ("微信", "支付宝") or fields["direction"]:
            raise ValueError("缺少明确的收支方向")
        else:
            kind = "income" if amount > 0 else "expense"

    currency = fields["currency"].upper()
    if not currency:
        symbol = re.search(r"CNY|RMB|SGD|USD|S\$|[¥￥]", fields["amount"].upper())
        currency = symbol.group() if symbol else default_currency
    currency = CURRENCIES.get(currency, currency)
    if not re.fullmatch("[A-Z]{3}", currency):
        raise ValueError("无法识别币种")
    account = fields["account"].strip("/")
    if fields["number"]:
        account = f"{account or source}({fields['number'][-4:]})"
    note = [fields["item"], fields["note"], fields["detail"], fields["kind"], status]
    method = account
    if kind == "repayment":
        note.append(account)
        loan = next((x for x in ("花呗", "白条", "月付", "信用卡") if x in description), "")
        account = {"白条": "京东白条", "月付": "抖音月付"}.get(loan, loan) or (
            source if source in LOANS else account if account.startswith(LOANS) or "信用卡" in account else ""
        )
    elif source in LOANS:
        account = source
    elif account.startswith(LOANS) and "+" not in account:
        account = next(x for x in LOANS if account.startswith(x))
    result = dict(date=day, time=clock, amount=abs(amount), currency=currency, kind=kind, name=name,
                  category=fields["category"], account=account, ref=fields["ref"],
                  originalRef=fields["originalRef"], line=line,
                  note=" · ".join(dict.fromkeys(s for s in note if s and s not in (name, "/"))))
    if fields["counterparty"] and kind in ("income", "expense", "transfer"):
        result["counterparty"] = fields["counterparty"]
    if kind == "transfer":
        if direction:
            result["transferDirection"] = "in" if direction == "income" else "out"
        elif fields["kind"] in ("转入", "转出"):
            result["transferDirection"] = "in" if fields["kind"] == "转入" else "out"
        elif amount < 0 or "+" in fields["amount"]:
            result["transferDirection"] = "out" if amount < 0 else "in"
    if kind == "repayment" and method and method != account:
        result["funding"] = method
    if kind == "expense":
        refunded = _cents(fields["refunded"])
        stated = re.search(r"(?:已退(?:款)?|退款成功)[(（:：\s]*[¥￥]?\s*([\d,.]+)", status)
        if stated:
            refunded = _cents(stated[1])
        elif status in ("已全额退款", "已退款", "全额退款", "退款成功") and not refunded:
            refunded = result["amount"]
        if refunded < 0 or refunded > result["amount"]:
            raise ValueError("累计退款金额超出原交易")
        if refunded:
            result["refunded"] = refunded
    return result


def _csv(data):
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("gb18030")
    for sep in (",", "\t", ";"):
        reader = csv.reader(StringIO(text, newline=""), delimiter=sep)
        for i, row in enumerate(reader):
            if _columns(row):
                return csv.reader(StringIO(text, newline=""), delimiter=sep)
            if i == 100:
                break
    raise ValueError("未识别 CSV 表头，需要日期、名称和金额或借贷两列")


def _dbs_balance(value):
    # DBS 在透支余额右边标负号。
    return -_cents(value[:-1]) if value.endswith("-") else _cents(value)


def _dbs_statement(pages):
    yield ["DBS"]
    yield ["日期", "名称", "支出金额", "收入金额", "币种", "账户", "备注", "对方户名"]
    current = None
    for page_no, text in enumerate(pages, 1):
        lines = text.splitlines()
        if "Date Description Withdrawal (-) Deposit (+) Balance" not in lines:
            continue
        account = re.search(r"Account No\.\s*([\d-]+)", text)
        if not account:
            raise ValueError(f"DBS 第 {page_no} 页缺少账户信息")
        label = "DBS(" + account[1].replace("-", "")[-4:] + ")"
        active = False
        for i, line in enumerate(lines):
            if line.startswith("Balance Brought Forward "):
                currency, opening = line.split()[-2:]
                start = _dbs_balance(opening)
                if current is None:
                    current = (label, currency)
                    balance, withdrawals, deposits = start, 0, 0
                if current != (label, currency) or balance != start:
                    raise ValueError(f"DBS 第 {page_no} 页期初余额与上页不符")
                active = True
                continue
            if not active:
                continue
            if line.startswith(("Balance Carried Forward ", "Total Balance Carried Forward ")):
                parts = line.split()
                if balance != _dbs_balance(parts[-1]):
                    raise ValueError(f"DBS 第 {page_no} 页期末余额不符")
                if line.startswith("Total "):
                    if (withdrawals, deposits) != (_cents(parts[-3]), _cents(parts[-2])):
                        raise ValueError(f"DBS 第 {page_no} 页收付合计不符")
                    current = None
                active = False
                continue
            if not re.match(r"^\d{2}/\d{2}/\d{4} ", line):
                continue
            date, body = line.split(" ", 1)
            if " " not in body and _dbs_balance(body) == balance:
                continue  # 月末仅列日期和不变的余额
            fields = body.rsplit(" ", 2)
            if len(fields) != 3:
                raise ValueError(f"DBS 第 {page_no} 页第 {i + 1} 行缺少金额")
            kind, amount, closing = fields
            end = _dbs_balance(closing)
            # 纯文本丢失了空白借贷列，按余额增减确定方向，再核对交易金额。
            delta = end - balance
            if not delta or abs(delta) != _cents(amount):
                raise ValueError(f"DBS 第 {page_no} 页第 {i + 1} 行金额与余额变化不符")
            balance = end
            withdrawals += max(0, -delta)
            deposits += max(0, delta)
            name = kind
            counterparty = ""
            details = []
            for extra in lines[i + 1:]:
                if re.match(r"\d{2}/\d{2}/\d{4} |(?:Total )?Balance .*Forward", extra):
                    break
                if re.fullmatch(r"[\dXx*-]{4}(?:-[\dXx*]{4}){3}", extra):
                    continue
                if extra.startswith(("TO:", "FROM:")):
                    party = extra.split(":", 1)[1].strip()
                    name = party or kind
                    if kind != "Debit Card Transaction":
                        counterparty = party
                elif not details and kind == "Debit Card Transaction":
                    name = extra
                details.append(extra)
            note = " · ".join(x for x in [kind, *details] if x != name)
            yield [date, name, amount if delta < 0 else "", amount if delta > 0 else "",
                   currency, label, note, counterparty]
        if active:
            raise ValueError(f"DBS 第 {page_no} 页缺少结转余额")
    if current is not None:
        raise ValueError("DBS 结单缺少收付合计，请选择包含所有明细页的文件")


def _pdf(doc):
    first_page = doc.pages[0].extract_text() if doc.pages else ""
    if "Consolidated Statement" in first_page and "PDS_MMCON_" in first_page:
        yield "DBS", _dbs_statement(page.extract_text() for page in doc.pages)
        return
    # 优先提取带网格的表格，纯文本的等宽对账单按各字段的横向位置对齐。
    bank = ""
    for page in doc.pages:
        title = str(page.page_number) + " 页"
        lines = page.extract_text(layout=True).strip("\n").splitlines()
        if not bank:
            first = next((line for line in lines if line.strip()), "")
            detected = _source(first, [])
            if detected != "通用":
                bank = detected
        tables = [table for table in page.extract_tables()
                  if any(_columns(list(map(_text, row))) for row in table[:10])]
        if not tables:
            for i, line in enumerate(lines):
                cells = list(re.finditer(r"\S+(?: \S+)*", line))
                labels = [cell[0] for cell in cells]
                if not _columns(labels):
                    continue
                edges = [(a.end() + b.start()) / 2 for a, b in zip(cells, cells[1:])]
                table = [labels]
                for line in lines[i+1:]:
                    if not line.strip():
                        continue
                    # 按整个词定位列，不能在列边缘截断金额的小数位。
                    row = [""] * len(labels)
                    for word in re.finditer(r"\S+", line):
                        center = (word.start() + word.end()) / 2
                        index = sum(center >= boundary for boundary in edges)
                        row[index] += " " + word[0]
                    table.append(row)
                tables.append(table)
                break
        if not tables:
            yield title, []
        for table in tables:
            yield title, [[bank], *table]


def _xls_rows(sheet, datemode):
    for i in range(sheet.nrows):
        yield [xlrd.xldate_as_datetime(c.value, datemode) if c.ctype == xlrd.XL_CELL_DATE else c.value
               for c in sheet.row(i)]


def _check_zip(archive):
    entries = archive.infolist()
    if len(entries) > 1000 or sum(f.file_size for f in entries) > 48 * 1024 * 1024:
        raise ValueError("文件解压后过大，请缩短账期后分批导入")


def _tables(ext, data):
    if ext == ".csv":
        yield "", _csv(data)
    elif ext == ".xlsx":
        with ZipFile(BytesIO(data)) as archive:
            _check_zip(archive)
            if any(f.flag_bits & 1 for f in archive.infolist()):
                raise ValueError("请先在本机解除 Excel 文件保护")
        book = openpyxl.load_workbook(BytesIO(data), read_only=True, data_only=True, keep_links=False)
        try:
            for sheet in book:
                sheet.reset_dimensions()
                yield sheet.title, sheet.values
        finally:
            book.close()
    elif ext == ".xls":
        with xlrd.open_workbook(file_contents=data, on_demand=True) as book:
            for sheet in book.sheets():
                yield sheet.name, _xls_rows(sheet, book.datemode)
    elif ext == ".pdf":
        with pdfplumber.open(BytesIO(data)) as doc:
            if len(doc.pages) > 100:
                raise ValueError("PDF 超过 100 页，请分批导入")
            yield from _pdf(doc)
    else:
        raise ValueError("请选择 CSV、XLSX、XLS、PDF 或 ZIP 账单")


def _parse(filename, data, password):
    ext = Path(filename).suffix.lower()
    if ext == ".zip":
        with pyzipper.AESZipFile(BytesIO(data)) as archive:
            _check_zip(archive)
            items = [x for x in archive.infolist() if not x.filename.startswith("__MACOSX/")
                     and Path(x.filename).suffix.lower() in (".csv", ".xlsx", ".xls", ".pdf")]
            if len(items) != 1:
                raise ValueError("压缩包应包含一份账单，请在本机解压后多选账单文件")
            item = items[0]
            if item.flag_bits & 1 and not password:
                raise ValueError("请输入账单的解压密码")
            try:
                data = archive.read(item, pwd=password.encode("utf-8") or None)
            except NotImplementedError as exc:
                raise ValueError("此压缩方式暂不支持，请先在本机解压后导入") from exc
            except (RuntimeError, pyzipper.BadZipFile) as exc:
                raise ValueError("解压密码错误或 ZIP 文件损坏") from exc
            filename = Path(filename).stem + " " + item.filename
            ext = Path(item.filename).suffix.lower()

    source, rows, errors = None, [], []
    for title, table in _tables(ext, data):
        columns = None
        preamble = [filename, title]
        seen = False
        for line, values in enumerate(table, 1):
            if line > MAX_ROWS or len(values) > 256 or len(rows) >= MAX_ROWS:
                raise ValueError("表格过大，请按较短时间范围导出")
            row = list(map(_text, values))
            if not any(row):
                continue
            seen = True
            if columns is None:
                columns = _columns(row)
                if not columns:
                    if line > 100:
                        break
                    preamble.append(" ".join(row))
                    continue
                found = _source(" ".join(preamble), row)
                if source and found != source:
                    raise ValueError("同一文件含多种来源，请拆分后导入")
                source = found
                header = row
                currency = "SGD" if source in ("DBS", "中行新加坡") or "SGD" in " ".join(row) else "CNY"
                continue
            if row == header:
                continue
            if re.match(r"^(?:合计|总计|共\d+笔|---|说明[：:]|小计|balance brought forward|total\b)", " ".join(row).strip(), re.I):
                continue
            try:
                if any(row[len(header):]):
                    raise ValueError("列数超过表头，请检查含千位分隔符的金额或文本是否已加引号")
                rows.append(_row(values, columns, source, currency, line))
            except ValueError as exc:
                errors.append(f"{title} 第 {line} 行：{exc}".strip())
        if not columns and (ext == ".pdf" or seen):
            errors.append(f"{title} 未识别交易表格".strip())

    if source is None:
        if ext == ".pdf":
            raise ValueError("未识别带表头的 PDF 交易明细，请改用表格文件。扫描件暂不支持")
        raise ValueError("未识别交易表头，请使用含日期、名称和金额的表格")
    if not rows and not errors:
        raise ValueError("找到了表头，但没有交易记录")
    return dict(source=source, rows=rows, errors=errors)


def parse_file(filename: str, data: bytes, password: str = "") -> dict:
    if not data:
        raise ValueError("文件为空")
    try:
        return _parse(filename, data, password)
    except (UnicodeError, csv.Error) as exc:
        raise ValueError("CSV 格式或编码不正确，请另存为 UTF-8 或 GB18030") from exc
    except PdfminerException as exc:
        raise ValueError("PDF 加密或格式无效，请先在本机解密或重新导出") from exc
    except (BadZipFile, pyzipper.BadZipFile, xlrd.XLRDError, ParseError, DefusedXmlException, KeyError, OSError) as exc:
        raise ValueError("文件已损坏、加密或扩展名与格式不匹配，请检查后重试") from exc
