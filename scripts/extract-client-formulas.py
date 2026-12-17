"""Extract formula text only from the BLANK master, never a client workbook.

uv run --with openpyxl python scripts/extract-client-formulas.py <blank-master.xlsx> <output.json>
No cell values, file paths, workbook metadata or coach-tab contents enter the fixture.
Google's later conversion dry run must still compare the live file against this table.
"""
import json
import re
import sys
from pathlib import Path

import openpyxl

CLIENT_TABS = (
    "Dashboard", "Daily Tracker", "High Day", "Low Day", "Refeed Day",
    "Training Plan", "Logbook", "Supplements", "Food Swaps",
)


def extract(path):
    workbook = openpyxl.load_workbook(path)
    result = {}
    for tab in CLIENT_TABS:
        formulas = {}
        for row in workbook[tab]:
            for cell in row:
                if cell.data_type != "f":
                    continue
                formula = cell.value if isinstance(cell.value, str) else cell.value.text
                if re.search(r"(?:'Coaching'|Coaching)!", formula, re.IGNORECASE):
                    formulas[cell.coordinate] = formula
        if formulas:
            result[tab] = formulas
    return result


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Expected a blank master workbook and output JSON path.")
    result = extract(sys.argv[1])
    Path(sys.argv[2]).write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
    print(f"Extracted {sum(len(cells) for cells in result.values())} formulas across {len(result)} tabs.")
