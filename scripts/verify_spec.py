#!/usr/bin/env python3
"""
NE3XS Specification & Schema Compliance Verifier (Zero Dependencies)

Run:
    python3 scripts/verify_spec.py

Mechanically checks:
  1. SQL migration integrity (24 tables, balanced parens, valid FKs, 4 immutability triggers).
  2. 1:1 parity between migrations/0001_initial_schema.sql and docs/DATABASE_SCHEMA.md.
  3. 1:1 parity of all Feature Flags and required salts between .env.example and SQL/specs.
  4. Exact mathematical verification of all 5 EMP Controlled Mining test vectors and 3 mixed-language token vectors.
  5. Zero broken doc/migration cross-references, zero 3-hex alias typos, zero placeholders, and zero leaked secrets.
"""

from __future__ import annotations

import math
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

EXPECTED_TABLE_COUNT = 24
REQUIRED_TRIGGERS = (
    "trg_ledger_entries_immutable",
    "trg_mining_awards_immutable",
    "trg_audit_logs_no_update",
    "trg_responses_rating_immutable",
)
REQUIRED_INDEXES = (
    "idx_users_answer_online",
    "idx_user_settings_languages_gin",
    "idx_user_settings_tags_gin",
    "idx_prompts_conversation",
    "idx_prompts_queued_priority",
    "idx_prompts_purge_due",
    "idx_bounty_escrows_asker_id",
)
REQUIRED_ENV_VARS = (
    "ALIAS_HMAC_SECRET",
    "SUBNET_HASH_SALT",
    "INTERNAL_GC_SECRET",
    "ADMIN_BOOTSTRAP_RECOVERY_TOKEN",
)
EXPECTED_VECTORS = [
    (60, 4, 1.0, 6594976),
    (240, 5, 1.0, 13788898),
    (1000, 5, 1.5, 34303106),
    (4000, 5, 2.0, 50000000),
    (120, 4, 0.5, 4218070),
]
EXPECTED_TOKEN_VECTORS = [
    ("Hello world! This is a test.", 6),
    ("こんにちは、世界！テストです。", 10),
    ("NE3XSのAdaptive Parallel Routerを設計する。", 12),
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


def count_tokens(text: str) -> int:
    normalized = re.sub(r"\s+", " ", text.strip())
    n_cjk = 0
    n_other = 0
    for ch in normalized:
        if ch.isspace():
            continue
        cp = ord(ch)
        if (
            0x3040 <= cp <= 0x309F
            or 0x30A0 <= cp <= 0x30FF
            or 0x4E00 <= cp <= 0x9FFF
            or 0xAC00 <= cp <= 0xD7AF
            or 0x3000 <= cp <= 0x303F
            or 0xFF00 <= cp <= 0xFFEF
        ):
            n_cjk += 1
        else:
            n_other += 1
    return max(1, min(4000, math.ceil(n_cjk / 1.5 + n_other / 4.0)))


def main() -> int:
    errors: list[str] = []

    all_files = []
    for directory, folders, files in os.walk(ROOT):
        folders[:] = [d for d in folders if d not in {
            ".git", "node_modules", "dist", ".next", ".wrangler", "__pycache__"
        }]
        for filename in files:
            path = os.path.join(directory, filename)
            if filename.endswith((".png", ".webp")):
                with open(path, "rb") as image:
                    header = image.read(12)
                    if filename.endswith(".webp") and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
                        continue
                    if filename.endswith(".png") and header[:8] == b"\x89PNG\r\n\x1a\n":
                        continue
            all_files.append(os.path.relpath(path, ROOT))
    all_files.sort()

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
    for required_trigger in REQUIRED_TRIGGERS:
        if required_trigger not in sql:
            errors.append(f"Missing immutability trigger in SQL: {required_trigger}")
    for required_index in REQUIRED_INDEXES:
        if required_index not in sql:
            errors.append(f"Missing required performance index in SQL: {required_index}")
    for required_check_fragment in (
        "^user:[0-9a-f]{8}-",
        "awarded_micro_emp > 0 AND ledger_tx_id IS NOT NULL",
        "status = 'completed' AND response_status IS NOT NULL AND response_body IS NOT NULL",
        "status IN ('resolved_action_taken', 'resolved_dismissed') AND resolved_at IS NOT NULL",
    ):
        if required_check_fragment not in sql:
            errors.append(f"Missing critical SQL CHECK invariant fragment: {required_check_fragment}")

    # 2. DATABASE_SCHEMA.md 1:1 parity
    db_doc = read_file("docs/DATABASE_SCHEMA.md")
    if f"{EXPECTED_TABLE_COUNT} Tables" not in db_doc:
        errors.append(f"docs/DATABASE_SCHEMA.md missing '{EXPECTED_TABLE_COUNT} Tables' header")
    for table in sql_tables:
        if f"`{table}`" not in db_doc:
            errors.append(f"SQL table `{table}` missing from docs/DATABASE_SCHEMA.md")

    # 3. Feature Flags & required env vars parity (.env.example <-> SQL seed)
    env_text = read_file(".env.example")
    env_flags = set(re.findall(r"(FF_[A-Z0-9_]+)=", env_text))
    sql_flags = set(re.findall(r"'(FF_[A-Z0-9_]+)'", sql))
    if env_flags != sql_flags:
        errors.append(f"Feature flag mismatch: env_only={env_flags - sql_flags}, sql_only={sql_flags - env_flags}")
    for env_var in REQUIRED_ENV_VARS:
        if f"{env_var}=" not in env_text:
            errors.append(f"Missing required environment variable `{env_var}` in .env.example")

    # 4. EMP Controlled Mining & mixed-language token-count test vectors
    emp_doc = read_file("docs/EMP_PROTOCOL.md")
    B, alpha, tau, r_max = 5_000_000, 8_000_000, 120.0, 50_000_000
    for tokens, rating, demand, expected in EXPECTED_VECTORS:
        computed = min(math.floor((B + alpha * math.log(1.0 + tokens / tau)) * (rating / 5.0) * demand), r_max)
        if computed != expected:
            errors.append(f"EMP formula mismatch for (T={tokens}, Q={rating}, D={demand}): computed={computed}, expected={expected}")
        if f"`{expected}`" not in emp_doc:
            errors.append(f"Expected EMP vector `{expected}` missing from docs/EMP_PROTOCOL.md")

    for sample_text, expected_t in EXPECTED_TOKEN_VECTORS:
        computed_t = count_tokens(sample_text)
        if computed_t != expected_t:
            errors.append(f"Token formula mismatch for {sample_text!r}: computed={computed_t}, expected={expected_t}")
        if f"`T = {expected_t}`" not in emp_doc:
            errors.append(f"Expected token vector `T = {expected_t}` missing from docs/EMP_PROTOCOL.md")

    # 5. Cross-references, alias format consistency, placeholders, stale terms, and secret hygiene
    for rel_path in all_files:
        if rel_path == "scripts/verify_spec.py":
            continue
        content = read_file(rel_path)
        for ref in re.findall(r"`((?:docs|migrations|scripts)/[A-Za-z0-9_.-]+)`", content):
            if not os.path.isfile(os.path.join(ROOT, ref)):
                errors.append(f"Broken file reference `{ref}` in {rel_path}")
        if re.search(r"Human #[0-9A-F]{3}(?![0-9A-F])", content):
            errors.append(f"3-hex-char alias typo detected in {rel_path} (must be 4 hex chars: Human #XXXX)")
        for placeholder in (r"\bTBD\b", r"\bTODO\b", r"\[Insert", r"FIXME"):
            if re.search(placeholder, content):
                errors.append(f"Placeholder '{placeholder}' found in {rel_path}")
        if "system:escrow" in content:
            errors.append(f"Deprecated 'system:escrow' found in {rel_path}")
        for secret_pat in SECRET_PATTERNS:
            if re.search(secret_pat, content):
                errors.append(f"Potential secret pattern '{secret_pat}' detected in {rel_path}")

    # 6. Inspection checklist completeness (INV-01..10 & REQ-01..24)
    checklist_doc = read_file("docs/SPEC_INSPECTION_CHECKLIST.md")
    for inv_idx in range(1, 11):
        if f"`INV-{inv_idx:02d}`" not in checklist_doc:
            errors.append(f"Missing `INV-{inv_idx:02d}` in docs/SPEC_INSPECTION_CHECKLIST.md")
    for req_idx in range(1, 25):
        if f"`REQ-{req_idx:02d}`" not in checklist_doc:
            errors.append(f"Missing `REQ-{req_idx:02d}` in docs/SPEC_INSPECTION_CHECKLIST.md")

    if errors:
        print("NE3XS SPEC VERIFICATION FAILED:")
        for err in errors:
            print(f"  - {err}")
        return 1

    print(
        f"PASS: Verified {len(all_files)} files, {len(sql_tables)} SQL tables, "
        f"{len(REQUIRED_INDEXES)} critical indexes, {len(sql_flags)} feature flags, "
        f"{len(REQUIRED_TRIGGERS)} immutability triggers, 10 INV + 24 REQ rows, "
        f"{len(EXPECTED_VECTORS)} EMP math vectors, and {len(EXPECTED_TOKEN_VECTORS)} token vectors with 0 errors."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
