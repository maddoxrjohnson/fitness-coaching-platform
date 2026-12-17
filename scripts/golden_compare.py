"""Golden test, step 2: type each case's inputs into a copy of the template, let LibreOffice recalculate it with
the template's own formulas, and compare the cells the app resolves itself. Usage:
  uv run --with openpyxl python scripts/golden_compare.py <template.xlsx> <out-dir>
<out-dir> holds cases.json from golden-plans.ts and must be outside the repo."""
import json, shutil, subprocess, sys
from pathlib import Path
import openpyxl

template, out = Path(sys.argv[1]), Path(sys.argv[2])
data = json.loads((out / "cases.json").read_text())
bad = 0
for case in data["cases"]:
    work = out / f"case{case['seed']}"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir()
    src = work / "input.xlsx"
    wb = openpyxl.load_workbook(template)
    for tab, cells in case["inputs"].items():
        ws = wb[tab]
        for addr, v in cells.items():
            ws[addr].value = v
    wb.save(src)
    subprocess.run(["soffice", "--headless", "--calc", "--convert-to", "xlsx:Calc MS Excel 2007 XML", "--outdir", str(work / "calc"), str(src)], check=True, capture_output=True, timeout=600)
    res = openpyxl.load_workbook(work / "calc" / "input.xlsx", data_only=True)
    n = mism = 0
    for tab, cells in case["expected"].items():
        for addr, want in cells.items():
            got = res[tab][addr].value
            n += 1
            ok = (abs((got or 0) - want) < 1e-6) if isinstance(want, (int, float)) and isinstance(got, (int, float, type(None))) else (got or "") == want
            if not ok:
                mism += 1
                if mism <= 10:
                    print(f"  case {case['seed']} {tab}!{addr}: template {got!r}, app {want!r}")
    print(f"case {case['seed']}: {n} cells compared, {mism} differ")
    bad += mism
sys.exit(1 if bad else 0)
