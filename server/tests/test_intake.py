"""Excel / CSV import rules and the template (app/intake.py)."""
import io
from datetime import datetime

import pytest
from openpyxl import Workbook, load_workbook

from app import intake


def xlsx(rows, sheet_title="Sheet1"):
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_title
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


GOOD = ["Staging booking bot", "QA", "Reserve the shared staging server from Slack for a slot.", "Saves 10 h/month"]


def test_template_round_trip():
    raw = intake.build_template(["QA", "Dev"])
    wb = load_workbook(io.BytesIO(raw))
    ws = wb["Ideas"]
    assert [c.value for c in ws[1]] == ["Title", "Department", "Description", "Expected Impact"]
    assert wb["Lists"].sheet_state == "hidden" and ws.protection.sheet
    rules = {str(dv.sqref): dv for dv in ws.data_validations.dataValidation}
    assert rules["A2:A51"].type == "textLength" and (rules["A2:A51"].formula1, rules["A2:A51"].formula2) == ("3", "200")
    assert rules["C2:C51"].formula1 == "10" and rules["C2:C51"].formula2 == "5000"
    assert rules["B2:B51"].type == "list" and rules["B2:B51"].errorStyle == "warning"
    assert ws["A2"].number_format == "@" and ws["A2"].protection.locked is False
    for c, v in zip("ABCD", GOOD):          # fill the template like a user and upload it back
        ws[f"{c}2"] = v
    buf = io.BytesIO(); wb.save(buf)
    items, cols = intake.parse(buf.getvalue(), "nexus-idea-template.xlsx", "Dev")
    assert len(items) == 1 and items[0]["valid"] and items[0]["row"] == 2 and cols["title"] == "title"


def test_row_rules_and_cleaning():
    rows = [["Idea Title", "Dept", "Details", "Benefit"],
            GOOD,
            ["ab", "QA", "too short", ""],                                   # both too short
            ["x" * 201, "D" * 41, "y" * 20, "z" * 1001],                    # three limits exceeded
            [None, None, None, None],                                       # empty row: skipped
            [2026.0, None, "  Numbers   and\u00a0spaces stay readable  ", datetime(2026, 1, 5)],
            GOOD]                                                           # same as an earlier row
    items, _ = intake.parse(xlsx(rows), "ideas.xlsx", "Finance")
    assert [i["row"] for i in items] == [2, 3, 4, 6, 7]
    assert items[0]["valid"] and items[0]["errors"] == []
    assert any("Title is too short" in e for e in items[1]["errors"]) and any("Description is too short" in e for e in items[1]["errors"])
    assert len(items[2]["errors"]) == 3   # title, department, impact too long; description is fine
    row6 = items[3]
    assert row6["title"] == "2026" and row6["description"] == "Numbers and spaces stay readable"
    assert row6["expected_impact"] == "2026-01-05" and row6["department"] == "Finance" and row6["valid"]
    assert items[4]["errors"] == ["Same idea as row 2 in this file"]


@pytest.mark.parametrize("raw,name,msg", [
    (b"", "a.xlsx", "empty"),
    (b"x" * (intake.MAX_BYTES + 1), "a.xlsx", "limit"),
    (b"anything", "a.xls", ".xls files are not supported"),
    (b"anything", "a.pdf", "Upload an Excel workbook"),
    (b"\xd0\xcf\x11\xe0 not a zip", "a.xlsx", "password-protected or damaged"),
    (b"PK\x03\x04 broken zip", "a.xlsx", "could not be opened"),
])
def test_bad_files_get_clear_messages(raw, name, msg):
    with pytest.raises(intake.ImportError_, match=msg):
        intake.parse(raw, name, "QA")


def test_header_and_size_limits():
    with pytest.raises(intake.ImportError_, match="Title' and 'Description'"):
        intake.parse(xlsx([["Name only"], ["x"]]), "a.xlsx", "QA")
    with pytest.raises(intake.ImportError_, match="No ideas"):
        intake.parse(xlsx([["Title", "Description"]]), "a.xlsx", "QA")
    many = [["Title", "Description"]] + [[f"Idea number {n}", f"Description of idea {n}"] for n in range(intake.MAX_ROWS + 1)]
    with pytest.raises(intake.ImportError_, match=f"more than {intake.MAX_ROWS}"):
        intake.parse(xlsx(many), "a.xlsx", "QA")
    # header below a title row, on a second sheet, still found
    wb = Workbook(); wb.active.append(["notes"]); ws = wb.create_sheet("Data")
    ws.append(["Idea list for Q3"]); ws.append(["TITLE *", "Description"]); ws.append(GOOD[:1] + GOOD[2:3])
    buf = io.BytesIO(); wb.save(buf)
    items, _ = intake.parse(buf.getvalue(), "a.xlsx", "QA")
    assert items[0]["row"] == 3 and items[0]["valid"]


def test_csv_variants():
    semi = "Title;Description;Department\r\nCSV idea one;A description long enough;Ops\r\n".encode("cp1252")
    items, _ = intake.parse(semi, "ideas.csv", "QA")
    assert items[0]["title"] == "CSV idea one" and items[0]["department"] == "Ops"
    accented = "Title,Description\nCafé rota,Rotate café duty fairly each week\n".encode("utf-8-sig")
    assert intake.parse(accented, "ideas.csv", "QA")[0][0]["title"] == "Café rota"
    ctrl = b"Title,Description\nBell\x07 idea,Control\x00 characters are removed here\n"
    it = intake.parse(ctrl, "ideas.csv", "QA")[0][0]
    assert it["title"] == "Bell idea" and it["description"] == "Control characters are removed here"

