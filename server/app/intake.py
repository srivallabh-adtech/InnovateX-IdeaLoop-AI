"""Excel / CSV idea import: one set of rules, used both to check uploads and to build the template.

The template (GET /api/import/template) enforces the same limits inside Excel while the user types
(data validation with input hints), so what Excel accepts is what the server accepts.
"""
from __future__ import annotations

import csv
import io
import re
import unicodedata
from datetime import date, datetime, time

# field: (label, required, min length, max length, hint). Also used by the API's IdeaIn schema.
FIELDS = {
    "title": ("Title", True, 3, 200, "Required. A short name for the idea, 3-200 characters."),
    "department": ("Department", False, 0, 40, "Optional. Pick from the list or type your own (up to 40 characters). Empty = your own department."),
    "description": ("Description", True, 10, 5000, "Required. What problem it solves, for whom, and how. 10-5000 characters."),
    "expected_impact": ("Expected Impact", False, 0, 1000, "Optional. Measurable benefit, e.g. 'Saves 20 hours per month for QA'. Up to 1000 characters."),
}
ORDER = ["title", "department", "description", "expected_impact"]
MAX_ROWS = 50                 # each row gets an AI duplicate check, so keep one upload to a reviewable size
MAX_BYTES = 5 * 1024 * 1024   # 5 MB
HEADER_SCAN = 10              # the header row may be anywhere in the first 10 rows

HEADER_MAP = {
    "title": ["title", "idea title", "idea", "name", "subject", "idea name"],
    "department": ["department", "dept", "team", "function", "business unit"],
    "description": ["description", "details", "idea description", "problem", "summary", "proposal"],
    "expected_impact": ["expected impact", "impact", "benefit", "expected benefit", "outcome", "value"],
}


class ImportError_(ValueError):
    """A problem with the whole file; the message is shown to the user as is."""


def norm_header(h) -> str:
    s = str(h or "").replace("_", " ").replace("*", "").strip().lower()
    return re.sub(r"\s+", " ", s)


def map_headers(row: list) -> dict[str, int] | None:
    found: dict[str, int] = {}
    for idx, h in enumerate(row):
        n = norm_header(h)
        for field, names in HEADER_MAP.items():
            if field not in found and n in names:
                found[field] = idx
    return found if {"title", "description"} <= found.keys() else None


_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def clean_cell(v, multiline: bool) -> str:
    """A cell as the text the user meant: whole numbers without '.0', dates as YYYY-MM-DD, tidy spaces."""
    if v is None:
        return ""
    if isinstance(v, bool):
        s = "Yes" if v else "No"
    elif isinstance(v, float):
        s = str(int(v)) if v.is_integer() else repr(v)
    elif isinstance(v, datetime):
        s = v.date().isoformat() if v.time() == time(0) else v.isoformat(sep=" ", timespec="minutes")
    elif isinstance(v, date):
        s = v.isoformat()
    else:
        s = str(v)
    s = unicodedata.normalize("NFC", s).replace("\r\n", "\n").replace("\r", "\n").replace(" ", " ")
    s = _CONTROL.sub("", s)
    if multiline:
        lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in s.split("\n")]
        s = re.sub(r"\n{3,}", "\n\n", "\n".join(lines))
    else:
        s = re.sub(r"\s+", " ", s)
    return s.strip()


def _decode_csv(raw: bytes) -> str:
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("latin-1")


def read_rows(raw: bytes, filename: str) -> list[list]:
    """All rows of the first sheet that has a Title and a Description column."""
    name = (filename or "").lower()
    if not raw:
        raise ImportError_("The file is empty.")
    if len(raw) > MAX_BYTES:
        raise ImportError_(f"The file is {len(raw) / 1048576:.1f} MB; the limit is {MAX_BYTES // 1048576} MB.")
    if name.endswith(".csv"):
        text = _decode_csv(raw)
        try:
            dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
        except csv.Error:
            dialect = csv.excel
        return [list(r) for r in csv.reader(io.StringIO(text), dialect)]
    if name.endswith(".xls"):
        raise ImportError_("Old .xls files are not supported. In Excel use File > Save As > Excel Workbook (.xlsx).")
    if not name.endswith((".xlsx", ".xlsm")):
        raise ImportError_("Upload an Excel workbook (.xlsx) or a CSV file.")
    if raw[:4] != b"PK\x03\x04":
        raise ImportError_("This file is not a valid .xlsx workbook. It may be password-protected or damaged: "
                           "remove the password or save it again as .xlsx.")
    from openpyxl import load_workbook
    try:
        wb = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
    except Exception:
        raise ImportError_("The workbook could not be opened. It may be damaged: open it in Excel and save it again as .xlsx.")
    try:
        first = None
        for ws in wb.worksheets:
            if getattr(ws, "sheet_state", "visible") != "visible":
                continue
            rows = [list(r) for r in ws.iter_rows(values_only=True)]
            if first is None:
                first = rows
            if any(map_headers(r) for r in rows[:HEADER_SCAN]):
                return rows
        return first or []
    finally:
        wb.close()


def parse(raw: bytes, filename: str, default_department: str) -> tuple[list[dict], dict]:
    """Rows as ideas, each with `errors` (empty = valid) and its spreadsheet row number."""
    rows = read_rows(raw, filename)
    hdr_i, cols = next(((n, m) for n, r in enumerate(rows[:HEADER_SCAN]) if (m := map_headers(r))), (None, None))
    if cols is None:
        raise ImportError_("Could not find the 'Title' and 'Description' columns in the first 10 rows. "
                           "Download the template from the app to see the expected layout.")
    items, seen = [], {}
    for n, r in enumerate(rows[hdr_i + 1:], start=hdr_i + 2):
        get = lambda f, ml=False: clean_cell(r[cols[f]], ml) if f in cols and cols[f] < len(r) else ""
        item = {"row": n, "title": get("title"), "department": get("department"),
                "description": get("description", True), "expected_impact": get("expected_impact", True)}
        if not any(item[f] for f in ORDER):
            continue                                   # empty row
        if len(items) >= MAX_ROWS:
            raise ImportError_(f"The file has more than {MAX_ROWS} ideas. Split it into files of up to {MAX_ROWS} rows.")
        errors = []
        for f in ORDER:
            label, required, lo, hi, _ = FIELDS[f]
            v = item[f]
            if required and not v:
                errors.append(f"{label} is missing")
            elif v and len(v) < lo:
                errors.append(f"{label} is too short ({len(v)} characters, minimum {lo})")
            elif len(v) > hi:
                errors.append(f"{label} is too long ({len(v)} characters, maximum {hi})")
        key = (item["title"].lower(), item["description"].lower())
        if key in seen:
            errors.append(f"Same idea as row {seen[key]} in this file")
        else:
            seen[key] = n
        item["department"] = item["department"] or default_department or "General"
        item["errors"], item["valid"] = errors, not errors
        items.append(item)
    if not items:
        raise ImportError_("No ideas found below the header row.")
    return items, {k: norm_header(rows[hdr_i][v]) for k, v in cols.items()}


def build_template(departments: list[str]) -> bytes:
    """An .xlsx whose cells enforce the import rules while typing."""
    from openpyxl import Workbook
    from openpyxl.comments import Comment
    from openpyxl.styles import Alignment, Font, PatternFill, Protection
    from openpyxl.worksheet.datavalidation import DataValidation

    wb = Workbook()
    ws = wb.active
    ws.title = "Ideas"
    last = MAX_ROWS + 1
    widths = {"title": 38, "department": 22, "description": 70, "expected_impact": 45}
    head_fill = PatternFill("solid", fgColor="0F2A3A")
    for c, f in enumerate(ORDER, start=1):
        label, required, lo, hi, hint = FIELDS[f]
        cell = ws.cell(row=1, column=c, value=label)
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = head_fill
        cell.alignment = Alignment(vertical="center")
        cell.comment = Comment(hint, "Nexus")
        letter = cell.column_letter
        ws.column_dimensions[letter].width = widths[f]
        for r in range(2, last + 1):   # text format stops Excel turning entries into numbers or dates
            d = ws.cell(row=r, column=c)
            d.number_format = "@"
            d.protection = Protection(locked=False)
            d.alignment = Alignment(wrap_text=f in ("description", "expected_impact"), vertical="top")
        rng = f"{letter}2:{letter}{last}"
        if f == "department":
            lists = wb.create_sheet("Lists")
            for i, dep in enumerate(departments, start=1):
                lists.cell(row=i, column=1, value=dep)
            lists.sheet_state = "hidden"
            dv = DataValidation(type="list", formula1=f"=Lists!$A$1:$A${max(1, len(departments))}", allow_blank=True,
                                errorStyle="warning", showDropDown=False)   # warning: a new department is allowed
            dv.error = f"Not in the list. Keep it only if it is a real department (up to {hi} characters)."
        else:
            dv = DataValidation(type="textLength", operator="between", formula1=str(lo if required else 0),
                                formula2=str(hi), allow_blank=not required)
            dv.error = hint
        dv.errorTitle, dv.promptTitle, dv.prompt = f"{label}: not accepted", label, hint
        dv.showInputMessage = dv.showErrorMessage = True
        ws.add_data_validation(dv)
        dv.add(rng)
    ws.freeze_panes = "A2"
    ws.row_dimensions[1].height = 22
    ws.protection.sheet = True               # the header row is locked so column names stay recognisable
    ws.protection.formatRows = ws.protection.formatColumns = False

    info = wb.create_sheet("How to fill")
    lines = [
        ("Nexus idea import template", True),
        ("", False),
        ("Fill one idea per row on the 'Ideas' sheet, starting at row 2. Do not rename or move the header row.", False),
        (f"Up to {MAX_ROWS} ideas per file. Empty rows are skipped. Each row is checked for duplicates by the AI before you confirm.", False),
        ("", False),
        ("Column", True),
    ]
    for f in ORDER:
        label, required, lo, hi, hint = FIELDS[f]
        lines.append((f"{label}{' (required)' if required else ''}: {hint}", False))
    lines += [
        ("", False),
        ("Example", True),
        ("Title: Staging slot booking in Slack", False),
        ("Department: QA", False),
        ("Description: Let QA engineers reserve the shared staging server from Slack for a time slot, so test runs and deployments stop clashing.", False),
        ("Expected Impact: Fewer failed regression runs; saves about 10 hours per month for the QA team", False),
        ("", False),
        ("Upload: Nexus Desktop > Capture idea > Import Excel / CSV. You see every row, its problems and possible duplicates before anything is saved.", False),
    ]
    for i, (text, bold) in enumerate(lines, start=1):
        c = info.cell(row=i, column=1, value=text)
        c.font = Font(bold=bold, size=13 if i == 1 else 11)
        c.alignment = Alignment(wrap_text=True, vertical="top")
    info.column_dimensions["A"].width = 120
    wb.active = 0
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
