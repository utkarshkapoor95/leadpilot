"""Turn a Clay CSV export into SQL that writes the research back to Supabase.

Usage:  python3 tools/clay_csv_to_sql.py clay-export.csv > clay-update.sql
Then paste clay-update.sql into Supabase > SQL Editor and run it.

The CSV needs the column `id` (kept from the Apify export) plus Clay's
`Summary` and `First Line` columns (names are matched without caring about case).
"""
import csv
import sys


def q(value: str) -> str:
    return "'" + (value or "").replace("'", "''").strip()[:600] + "'"


def pick(row: dict, *names: str) -> str:
    lower = {k.strip().lower(): v for k, v in row.items() if k}
    for n in names:
        if n in lower and lower[n]:
            return lower[n]
    return ""


def main(path: str) -> None:
    with open(path, newline="", encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    out = ["begin;"]
    for row in rows:
        rid = pick(row, "id")
        summary = pick(row, "summary", "clay_summary", "company summary")
        first = pick(row, "first line", "first_line", "clay_first_line")
        if not rid or not (summary or first):
            continue
        out.append(
            "update public.hiring_companies set "
            f"clay_summary = {q(summary)}, clay_first_line = {q(first)}, clay_researched = true "
            f"where id = {q(rid)}::uuid;"
        )
    out.append("commit;")
    print("\n".join(out))
    print(f"-- {len(out) - 2} rows updated", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1])
