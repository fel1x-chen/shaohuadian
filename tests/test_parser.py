import unittest
from datetime import datetime
from io import BytesIO
from unittest.mock import Mock, patch
from zipfile import ZipFile

import pyzipper
from openpyxl import Workbook

from parser import parse_file


class ParserTests(unittest.TestCase):
    def test_wechat_xlsx_refunds_and_group(self):
        sheet = Workbook().active
        sheet.append(["微信支付账单明细"])
        sheet.append("交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注".split(","))
        when = datetime(2026, 3, 2, 12, 1, 2)
        sheet.append([when, "商户消费", "咖啡店", "拿铁", "支出", "¥19.50", "建行(1234)", "已退款(￥3.00)", "00012\t"])
        sheet.append([when, "商户消费-退款", "咖啡店", "退款", "收入", "￥3.00", "建行(1234)", "退款成功", "00013"])
        sheet.append([when, "群收款", "朋友", "聚餐", "收入", 80, "零钱", "已收钱"])
        sheet.append([when, "群收款", "朋友", "聚餐", "支出", 80, "零钱", "支付成功"])
        buf = BytesIO()
        sheet.parent.save(buf)
        result = parse_file("report.xlsx", buf.getvalue())
        self.assertEqual((result["source"], result["errors"]), ("微信", []))
        purchase, refund = result["rows"][:2]
        self.assertEqual([r["kind"] for r in result["rows"]], ["expense", "refund", "collection", "expense"])
        self.assertEqual((purchase["date"], purchase["time"], purchase["line"]), ("2026-03-02", "12:01:02", 3))
        self.assertEqual((purchase["ref"], purchase["refunded"], refund["amount"]), ("00012", 300, 300))

    def test_alipay_gbk_zip_and_repayment(self):
        statement = """支付宝交易记录明细查询
交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注
2026-05-01 12:30:28,餐饮美食,小饭馆,,午餐,支出,45.60,花呗(分期),交易成功,12345678901234567890,,,
2026-05-02,信用借还,花呗,,花呗自动还款,不计收支,45.60,中国银行储蓄卡(1234),交易成功,2222,,,
2026-05-04,退款,小饭馆,,退款,不计收支,8.20,花呗,退款成功,3333,,,
2026-05-05,购物,文具,,钢笔,支出,50,账户余额,交易关闭,4444,,,
"""
        buf = BytesIO()
        with ZipFile(buf, "w") as archive:
            archive.writestr("report.csv", statement.encode("gb18030"))
        result = parse_file("report.zip", buf.getvalue())
        self.assertEqual((result["source"], result["errors"]), ("支付宝", []))
        purchase, repay, refund, closed = result["rows"]
        self.assertEqual((purchase["ref"], purchase["amount"], purchase["account"]), ("12345678901234567890", 4560, "花呗"))
        self.assertEqual((repay["kind"], repay["account"], refund["kind"], closed["kind"]), ("repayment", "花呗", "refund", "ignore"))
        self.assertIn("1234", repay["note"])

    def test_template_keeps_original_id_and_rejects_bad_amounts(self):
        raw = """日期,名称,金额,类型,账户,币种,分类,交易单号,原交易单号,备注
2026-03-02,订单退款,6.88,退款,现金,CNY,购物,R1,O1,第一笔
2026-03-02,订单退款,1.001,退款,现金,CNY,购物,R2,O1,
2026-02-30,无效日期,1,支出,现金,CNY,,,,
"""
        result = parse_file("记录.csv", raw.encode("utf-8-sig"))
        self.assertEqual((result["source"], len(result["rows"])), ("通用", 1))
        self.assertEqual([result["rows"][0][k] for k in ("kind", "originalRef", "ref")], ["refund", "O1", "R1"])
        self.assertIn("第 3 行", result["errors"][0])
        self.assertIn("第 4 行", result["errors"][1])

    def test_signed_and_two_column_bank_statements(self):
        samples = [
            ("BOC.csv", "记账日期,记账时间,币别,金额,余额,交易名称,附言,对方账户名\n20261201,135534,人民币,-18.53,952.12,消费,餐厅,咖啡店", "中国银行", "expense", 1853, "CNY"),
            ("建设银行.csv", "序号,摘要,币别,钞汇,交易日期,交易金额,账户余额,交易地点/附言,对方账号与户名\n1,转入,人民币元,钞,20260301,150.20,240.02,工资,示例公司", "建设银行", "income", 15020, "CNY"),
            ("dbs.csv", 'Transaction Date,Description,Debit Amount,Credit Amount,Transaction Ref1\n15 Sep 2026,Salary,,"1,200.50",Test', "DBS", "income", 120050, "SGD"),
            ("BOC-SG.csv", "Date;Description;Withdrawals;Deposits;Currency\n31/08/2026;Restaurant;12.01;0.00;SGD", "中行新加坡", "expense", 1201, "SGD"),
        ]
        for filename, raw, source, kind, amount, unit in samples:
            with self.subTest(filename):
                parsed = parse_file(filename, raw.encode())
                self.assertEqual((parsed["source"], parsed["errors"]), (source, []))
                row, = parsed["rows"]
                self.assertEqual((row["kind"], row["amount"], row["currency"]), (kind, amount, unit))

    def test_bad_formats_do_not_import_as_empty(self):
        for name in ("bad.csv", "bad.pdf", "bad.xlsx", "bad.xls", "bad.zip"):
            with self.subTest(name), self.assertRaises(ValueError):
                parse_file(name, b"not a statement")

    def test_counterparty_and_transfer_direction_are_not_inferred_from_notes(self):
        raw = """日期,交易类型,交易对方,金额,收/支,备注
2026-02-01,转账,EXAMPLE,10,收入,
2026-02-02,本人互转,EXAMPLE,12,支出,
2026-02-03,转入,EXAMPLE,13,,
2026-02-04,转出,EXAMPLE,14,,
2026-02-05,本人互转,EXAMPLE,15,,
2026-02-06,本人互转,EXAMPLE,-16,,
2026-02-07,消费,,17,支出,EXAMPLE
"""
        parsed = parse_file("转账.csv", raw.encode())
        self.assertEqual(parsed["errors"], [])
        rows = parsed["rows"]
        self.assertEqual((rows[0]["kind"], rows[0]["counterparty"]), ("income", "EXAMPLE"))
        self.assertTrue(all(r["kind"] == "transfer" for r in rows[1:6]))
        self.assertEqual([r.get("transferDirection") for r in rows[1:6]], ["out", "in", "out", None, "out"])
        self.assertEqual(rows[-1]["name"], "EXAMPLE")
        self.assertNotIn("counterparty", rows[-1])

    def test_encrypted_zip_requires_its_own_password(self):
        buf = BytesIO()
        password = "测试-12345"
        with pyzipper.AESZipFile(buf, "w", encryption=pyzipper.WZ_AES) as archive:
            archive.setpassword(password.encode())
            archive.writestr("report.csv", "日期,名称,金额,类型\n2026-05-03,公交,2.00,支出".encode())
        raw = buf.getvalue()
        for key in ("", "wrong"):
            with self.assertRaisesRegex(ValueError, "解压密码"):
                parse_file("账单.zip", raw, key)
        parsed = parse_file("账单.zip", raw, password)
        self.assertEqual(parsed["rows"][0]["amount"], 200)
        self.assertNotIn(password, str(parsed))

    def test_placeholders_are_not_transaction_ids(self):
        data = """日期,名称,金额,类型,交易单号,原交易单号
2026-01-13,白条还款,45.60,还款,-,无
2026-01-13,文具店,45.60,支出,1.2345E+19,N/A
2026-01-13,退货,42,退款,="0003",0002
"""
        first, second, third = parse_file("记录.csv", data.encode())["rows"]
        self.assertEqual((first["ref"], first["originalRef"], first["account"]), ("", "", "京东白条"))
        self.assertEqual((second["ref"], second["originalRef"]), ("", ""))
        self.assertEqual((third["ref"], third["originalRef"]), ("0003", "0002"))

    @patch("parser.pdfplumber.open")
    def test_dbs_consolidated_pdf(self, open_pdf):
        header = """My Account Account No. 000-000000-1
Date Description Withdrawal (-) Deposit (+) Balance"""
        pages = [
            "Consolidated Statement\nPDS_MMCON_TEST",
            header + """
Balance Brought Forward SGD 5.00
04/02/2026 Debit Card Transaction 7.50 2.50-
EXAMPLE CAFE
1234-XXXX-XXXX-5678
Balance Carried Forward SGD 2.50-""",
            header + """
Balance Brought Forward SGD 2.50-
05/02/2026 Advice FAST Payment / Receipt 1,000.00 997.50
FROM: EXAMPLE
06/02/2026 Interest Earned 0.10 997.60
07/02/2026 Advice FAST Payment / Receipt 1.00 996.60
TO: EXAMPLE
28/02/2026 996.60
Total Balance Carried Forward in SGD: 8.50 1,000.10 996.60""",
            "Information and notices",
        ]
        with open_pdf() as document:
            document.pages = [Mock(extract_text=Mock(return_value=page)) for page in pages]
        parsed = parse_file("statement.pdf", b"pdf")
        self.assertEqual((parsed["source"], parsed["errors"]), ("DBS", []))
        debit, deposit, interest, withdrawal = parsed["rows"]
        self.assertEqual((debit["name"], debit["kind"], debit["date"], debit["currency"], debit["amount"]),
                         ("EXAMPLE CAFE", "expense", "2026-02-04", "SGD", 750))
        self.assertNotIn("XXXX", debit["note"])
        self.assertNotIn("counterparty", debit)
        self.assertEqual((deposit["name"], deposit["kind"], deposit["amount"]), ("EXAMPLE", "income", 100000))
        self.assertEqual(deposit["counterparty"], "EXAMPLE")
        self.assertEqual((withdrawal["counterparty"], withdrawal["kind"]), ("EXAMPLE", "expense"))
        self.assertEqual((interest["name"], interest["amount"]), ("Interest Earned", 10))
        for old, new, message in [
                ("Forward SGD 2.50-", "Forward SGD 2.51-", "期初余额"),
                ("0.10 997.60", "0.20 997.60", "金额与余额"),
                ("1,000.10 996.60", "1,000.20 996.60", "收付合计")]:
            with self.subTest(message):
                document.pages[2].extract_text.return_value = pages[2].replace(old, new)
                with self.assertRaisesRegex(ValueError, message):
                    parse_file("statement.pdf", b"pdf")

    @patch("parser.pdfplumber.open")
    def test_plain_pdf_never_splits_decimal_at_column_boundary(self, open_pdf):
        with open_pdf() as document:
            page = Mock(page_number=1)
            document.pages = [page]
            page.extract_tables.return_value = []
            page.extract_text.return_value = """中国银行交易流水明细清单
  记账日期        记账时间       币别        金额       余额       交易名称       附言      对方账户名
  20261201    135534     人民币       -18.53   952.12   消费         餐厅      咖啡店"""
        result = parse_file("test.pdf", b"statement")
        item, = result["rows"]
        self.assertEqual((result["source"], item["amount"], item["kind"]), ("中国银行", 1853, "expense"))
