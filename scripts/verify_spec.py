#!/usr/bin/env python3
"""
NE3XS Specification & Schema Compliance Verifier (Zero Dependencies)

Run:
    python3 scripts/verify_spec.py

Mechanically checks:
  1. SQL migration integrity (24 tables, balanced parens, valid FKs, immutability triggers).
  2. 1:1 parity between migrations/0001_initial_schema.sql and docs/DATABASE_SCHEMA.md.
  3. 1:1 parity of all Feature Flags between .env.example and migrations/0001_initial_schema.sql.
  4. Exact mathematical verification of all 5 EMP Controlled Mining test vectors in docs/EMP_PROTOCOL.md.
  5. Zero broken doc/migration cross-references, zero placeholders, and zero leaked secret patterns.
"""

from __future__ import annotations

import glob
import math
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

EXPECTED_TABLE_COUNT = 24
EXPECTED_VECTORS = [
    (60, 4, 1.0, 6594976),
    (240, 5, 1.0, 13788898),
    (1000, 5, 1.5, 34303106),
    (4000, 5, 2.0, 50000000),
    (120, 4, 0.5, 4218070),
]
SECRET_PATTERNS = [
    r"ghp_[A-Za-z0-9]{20,}",
    r"github_pat_[A-Za-z0-9_]{20,}",
    r"sk-[A-Za-z0-9]{20,}",
    r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----",
]


def read_file(rel_path: str) -> str:
    with open(os.path.join(ROOT, rel_path), "r", encoding="utf-8") as fh:
        return fh.read()


def main() -> int:
    errors: list[str] = []

    all_files = sorted(
        set(
            [
                os.path.relpath(p, ROOT)
                for p in glob.glob(os.path.join(ROOT, "**", "*"), recursive=True)
                if os.path.isfile(p) and "/.git/" not in p.replace("\\", "/")
            ]
            + [f for f in (".gitignore", ".env.example") if os.path.isfile(os.path.join(ROOT, f))]
        )
    )

    # 1. SQL migration verification
    sql = read_file("migrations/0001_initial_schema.sql")
    sql_tables = re.findall(r"CREATE TABLE\s+(\w+)\s*\(", sql)
    if len(sql_tables) != EXPECTED_TABLE_COUNT:
        errors.append(f"SQL table count mismatch: expected {EXPECTED_TABLE_COUNT}, found {len(sql_tables)}")
    if sql.count("(") != sql.count(")"):
        errors.append(f"Unbalanced SQL parentheses: '('={sql.count('(')}, ')'={sql.count(')')}")
    for fk_target in re.findall(r"REFERENCES\s+(\w+)\(", sql):
        if fk_target not in sql_tables:
            errors.append(f"Foreign key references undefined table: {fk_target}")
    for required_trigger in ("trg_ledger_entries_immutable", "trg_mining_awards_immutable"):
        if required_trigger not in sql:
            errors.append(f"Missing immutability trigger in SQL: {required_trigger}")

    # 2. DATABASE_SCHEMA.md 1:1 parity
    db_doc = read_file("docs/DATABASE_SCHEMA.md")
    if f"{EXPECTED_TABLE_COUNT} Tables" not in db_doc:
        errors.append(f"docs/DATABASE_SCHEMA.md missing '{EXPECTED_TABLE_COUNT} Tables' header")
    for table in sql_tables:
        if f"`{table}`" not in db_doc:
            errors.append(f"SQL table `{table}` missing from docs/DATABASE_SCHEMA.md")

    # 3. Feature Flags 1:1 parity (.env.example <-> SQL seed)
    env_flags = set(re.findall(r"(FF_[A-Z0-9_]+)=", read_file(".env.example")))
    sql_flags = set(re.findall(r"'(FF_[A-Z0-9_]+)'", sql))
    if env_flags != sql_flags:
        errors.append(f"Feature flag mismatch: env_only={env_flags - sql_flags}, sql_only={sql_flags - env_flags}")

    # 4. EMP Controlled Mining exact test vector verification
    emp_doc = read_file("docs/EMP_PROTOCOL.md")
    B, alpha, tau, r_max = 5_000_000, 8_000_000, 120.0, 50_000_000
    for tokens, rating, demand, expected in EXPECTED_VECTORS:
        computed = min(math.floor((B + alpha * math.log(1.0 + tokens / tau)) * (rating / 5.0) * demand), r_max)
        if computed != expected:
            errors.append(f"EMP formula mismatch for (T={tokens}, Q={rating}, D={demand}): computed={computed}, expected={expected}")
        if f"`{expected}`" not in emp_doc:
            errors.append(f"Expected EMP vector `{expected}` missing from docs/EMP_PROTOCOL.md")

    # 5. Cross-references, placeholders, stale terms, and secret hygiene
    for rel_path in all_files:
        if rel_path == "scripts/verify_spec.py":
            continue
        content = read_file(rel_path)
        for ref in re.findall(r"`((?:docs|migrations|scripts)/[A-Za-z0-9_.-]+)`", content):
            if not os.path.isfile(os.path.join(ROOT, ref)):
                errors.append(f"Broken file reference `{ref}` in {rel_path}")
        for placeholder in (r"\bTBD\b", r"\bTODO\b", r"\[Insert", r"FIXME"):
            if re.search(placeholder, content):
                errors.append(f"Placeholder '{placeholder}' found in {rel_path}")
        if "system:escrow" in content:
            errors.append(f"Deprecated 'system:escrow' found in {rel_path}")
        for secret_pat in SECRET_PATTERNS:
            if re.search(secret_pat, content):
                errors.append(f"Potential secret pattern '{secret_pat}' detected in {rel_path}")

    if errors:
        print("NE3XS SPEC VERIFICATION FAILED:")
        for err in errors:
            print(f"  - {err}")
        return 1

    print(
        f"PASS: Verified {len(all_files)} files, {len(sql_tables)} SQL tables, "
        f"{len(sql_flags)} feature flags, 2 immutability triggers, and {len(EXPECTED_VECTORS)} EMP math vectors with 0 errors."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
