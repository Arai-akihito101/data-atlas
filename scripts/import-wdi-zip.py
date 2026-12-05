#!/usr/bin/env python3
"""Stage an approved WDI slice from a trusted local CSV ZIP. No network or publication."""
import argparse
import csv
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent.parent
POLICY = json.loads((ROOT / "registry/policy/collection-v05.json").read_text(encoding="utf-8"))["wdi_csv"]
MAX_ZIP = POLICY["max_zip_bytes"]
MAX_EXPANDED = POLICY["max_expanded_bytes"]


def read_json(name):
    return json.loads((ROOT / name).read_text(encoding="utf-8"))


def allowed_scope(codes, countries, start, end, revoked):
    datasets = read_json("registry/datasets/world-bank.json")
    if not isinstance(revoked, list) or any(not isinstance(id, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{1,79}", id) for id in revoked):
        raise ValueError("Invalid trusted withdrawal list")
    licenses = {item["id"]: item for item in read_json("registry/licenses/world-bank.json")}
    source = read_json("registry/sources/world-bank.json")
    operations = {"commercial", "redistribution", "cache", "transformation",
                  "derived_redistribution", "attribution", "inheritance", "third_party"}
    def granted(license_id):
        record = licenses[license_id]
        permissions = record["permissions"]
        return all(permissions.get(op) == "allowed" or
                   (permissions.get(op) == "conditional" and record["conditions_satisfied"] and record["attribution"])
                   for op in operations)
    approved = {item["code"] for item in datasets if item["capabilities"]["licensed"]
                and item["id"] not in revoked and granted(source["license_id"]) and granted(item["license_id"])}
    regions = set(read_json("docs/collection-plans/wdi-region-candidates.json")["codes"])
    if not codes or len(codes) != len(set(codes)) or not set(codes) <= approved:
        raise ValueError("Select unique, licensed WDI indicators")
    if not countries or len(countries) != len(set(countries)) or not set(countries) <= regions:
        raise ValueError("Select unique, non-aggregate WDI economies")
    if not 1960 <= start <= end <= 2100:
        raise ValueError("Invalid WDI year range")


def rows_for(bundle, name):
    stream = io.TextIOWrapper(bundle.open(name), encoding="utf-8-sig", newline="")
    return stream


def stage(path, expected, codes, countries, start, end, revoked):
    allowed_scope(codes, countries, start, end, revoked)
    if not re.fullmatch(r"[a-f0-9]{64}", expected):
        raise ValueError("Use a trusted SHA-256")
    with path.open("rb") as raw:
        if path.stat().st_size > MAX_ZIP or hashlib.file_digest(raw, "sha256").hexdigest() != expected:
            raise ValueError("ZIP exceeds byte limit or SHA-256 differs")
        raw.seek(0)
        with ZipFile(raw) as bundle:
            entries = bundle.infolist()
            sizes = {entry.filename: entry.file_size for entry in entries}
            if (len(entries) != len(sizes) or len(entries) > 32 or sum(sizes.values()) > MAX_EXPANDED
                    or any(not re.fullmatch(r"[A-Za-z0-9_.-]+[.]csv", name) or ".." in name for name in sizes)):
                raise ValueError("Unexpected ZIP members")
            required = {"WDIData.csv", "WDICountry.csv", "WDISeries.csv"}
            if not required <= sizes.keys():
                raise ValueError("Official WDI CSV members are missing")
            for member, field, selected in (
                ("WDICountry.csv", "Country Code", countries),
                ("WDISeries.csv", "Series Code", codes),
            ):
                with rows_for(bundle, member) as source:
                    metadata = csv.DictReader(source, strict=True)
                    if field not in (metadata.fieldnames or []):
                        raise ValueError("Unexpected WDI metadata header")
                    if not set(selected) <= {row[field] for row in metadata}:
                        raise ValueError("Selected keys are missing from WDI metadata")
            with rows_for(bundle, "WDIData.csv") as source:
                result = extract(csv.reader(source, strict=True), codes, countries, start, end)
    # Sample within each series and country, including extremes and missing cells.
    series_country = {}
    for code, country, year, value in result["numeric_rows"]:
        series_country.setdefault((code, country), []).append((year, value))
    samples = set()
    for (code, country), rows in series_country.items():
        for year, _ in (rows[0], rows[-1], min(rows, key=lambda item: item[1]), max(rows, key=lambda item: item[1])):
            samples.add((code, country, year))
    for code, country, year in result["csv_blank_keys"]:
        if (code, country) in series_country:
            samples.add((code, country, year))
            del series_country[(code, country)]
    source_digest = hashlib.sha256(json.dumps(result["source_cells"], separators=(",", ":")).encode("utf-8")).hexdigest()
    encoded = json.dumps({key: value for key, value in result.items() if key != "source_cells"}, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    return {"collection_status": "requires_independent_comparison", "source_zip_sha256": expected,
            "full_archive_retained": False, "selected_scope": {"codes": codes, "countries": countries, "start": start, "end": end},
            "normalized_sha256": hashlib.sha256(encoded).hexdigest(), "extracted_sha256": source_digest, "sample_keys": sorted(samples), **result}


def extract(reader, codes, countries, start, end):
    headers = next(reader, [])
    years = [str(year) for year in range(start, end + 1)]
    required = {"Country Name", "Country Code", "Indicator Name", "Indicator Code", *years}
    if len(headers) != len(set(headers)) or not required <= set(headers):
        raise ValueError("Unexpected WDI data headers or selected years unavailable")
    country_col = headers.index("Country Code")
    code_col = headers.index("Indicator Code")
    year_cols = [(int(year), headers.index(year)) for year in years]
    selected = {(code, country) for code in codes for country in countries}
    found, numeric, blanks, original = set(), [], [], []
    for row in reader:
        if len(row) != len(headers):
            raise ValueError("Unexpected WDI row width")
        key = (row[code_col], row[country_col])
        if key not in selected:
            continue
        if key in found:
            raise ValueError("Duplicate country and indicator scope")
        found.add(key)
        for year, index in year_cols:
            original.append([*key, year, row[index]])
            if row[index] == "":
                blanks.append([*key, year])
                continue
            value = float(row[index])
            if not math.isfinite(value):
                raise ValueError("Nonfinite WDI observation")
            numeric.append([*key, year, value])
    return {"numeric_rows": sorted(numeric), "csv_blank_keys": sorted(blanks),
            "missing_series_country_keys": sorted(selected - found), "source_cells": sorted(original)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zip", type=Path)
    parser.add_argument("sha256")
    parser.add_argument("--code", action="append", required=True)
    parser.add_argument("--country", action="append", required=True)
    parser.add_argument("--start", type=int, required=True)
    parser.add_argument("--end", type=int, required=True)
    parser.add_argument("--withdrawals", type=Path, required=True, help="Current trusted withdrawal JSON list")
    parser.add_argument("--output", type=Path, help="Write the selected candidate only to a new file")
    parser.add_argument("--scope-only", action="store_true")
    args = parser.parse_args()
    with args.withdrawals.open(encoding="utf-8") as source:
        revoked = json.load(source)
    if args.scope_only:
        allowed_scope(args.code, args.country, args.start, args.end, revoked)
        return
    result = stage(args.zip, args.sha256, args.code, args.country, args.start, args.end, revoked)
    if args.output:
        with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as target:
            json.dump(result, target, allow_nan=False)
    else:
        print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()
