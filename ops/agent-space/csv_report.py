"""CSV inspection and deterministic report calculation for Orbit."""
import csv
import io
import json
import re
import sys
from decimal import Decimal, InvalidOperation, getcontext

csv.field_size_limit(4097)
getcontext().prec = 72
MAX_CSV = 128 * 1024
RAW_AMOUNT = re.compile(r"[+-]?\d{1,14}(?:\.\d{1,8})?")
REPORT_AMOUNT = re.compile(r"[+-]?\d{1,24}(?:\.\d{1,8})?")


def read_table(file):
    """Use one parser for validation, planning inputs and actual execution."""
    content = file["csv"]
    generated = file.get("generated") is True
    if len(content.encode("utf-8")) > MAX_CSV:
        raise ValueError("file size")
    rows = csv.reader(io.StringIO(content.removeprefix("\ufeff"), newline=""), strict=True)
    header = next(rows)
    if not 1 <= len(header) <= 32 or len(set(header)) != len(header):
        raise ValueError("duplicate or excessive columns")
    if any(not name.strip() or len(name) > 60 or any(ord(char) < 32 for char in name) for name in header):
        raise ValueError("invalid column name")
    result = []
    for row in rows:
        if len(row) != len(header) or len(result) >= 10000 or any(len(value) > (4097 if generated else 4096) for value in row):
            raise ValueError("invalid row width or row count")
        result.append(dict(zip(header, row)))
    return header, result, generated


def aggregate(table, group, measure):
    """Sum bounded decimal values by group without float rounding."""
    header, rows, generated = table
    amount = REPORT_AMOUNT if generated else RAW_AMOUNT
    if group not in header or measure not in header or group == measure:
        raise ValueError("unknown or conflicting columns")
    sums = {}
    for row in rows:
        raw = row[measure].strip()
        if not amount.fullmatch(raw):
            raise ValueError("invalid amount")
        label = row[group]
        if generated and label.startswith("'") and export_label(label[1:]) == label:
            label = label[1:]
        total = sums.get(label, Decimal(0)) + Decimal(raw)
        sums[label] = total
    if any(not REPORT_AMOUNT.fullmatch(format(total, "f")) for total in sums.values()):
        raise ValueError("report amount limit")
    return sums


def export_label(value):
    """Quote labels that spreadsheet applications could evaluate as formulas."""
    return "'" + value if value.lstrip().startswith(("=", "+", "-", "@", "'")) else value


def report(tables, plan):
    group = plan["group"]
    current = aggregate(tables[0], group, plan["measure"])
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    if plan["operation"] == "sum":
        if len(tables) != 1:
            raise ValueError("sum requires one input")
        writer.writerow(["group", "total"])
        for label, value in sorted(current.items()):
            writer.writerow([export_label(label), format(value, "f")])
    else:
        if len(tables) != 2 or plan["operation"] != "compare":
            raise ValueError("compare requires two inputs")
        previous = aggregate(tables[1], plan["previousGroup"], plan["previousMeasure"])
        writer.writerow(["group", "current", "previous", "change_pct"])
        for label in sorted(current.keys() | previous.keys()):
            new = current.get(label, Decimal(0))
            old = previous.get(label, Decimal(0))
            change = format(((new - old) / old * 100).quantize(Decimal("0.01")), "f") if old else ""
            writer.writerow([export_label(label), format(new, "f"), format(old, "f"), change])
    result = output.getvalue()
    if len(result.encode("utf-8")) > MAX_CSV:
        raise ValueError("report size")
    return result


def main():
    payload = json.loads(sys.stdin.buffer.read(2_097_153))
    tables = [read_table(file) for file in payload["files"]]
    if payload["mode"] == "inspect":
        result = [table[0] for table in tables]
    else:
        result = report(tables, payload["plan"])
    sys.stdout.write(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (csv.Error, ValueError, StopIteration, KeyError, InvalidOperation):
        sys.exit(2)
