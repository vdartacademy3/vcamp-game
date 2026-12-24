import csv
import hashlib
import io
import json
import re
from typing import Any, Dict, List, Optional, Set, Tuple
from openpyxl import load_workbook
from .question_similarity import extract_content_tokens

MAX_UPLOAD_BYTES = 2 * 1024 * 1024  # 2 MB safety limit
ALLOWED_EXTENSIONS = {".csv", ".xlsx", ".json"}
QUESTION_COLUMN_ALIASES = {
    "question",
    "question_text",
    "question text",
    "text",
    "prompt",
    "reference",
    "reference_question",
    "reference question",
    "question_reference",
    "question reference",
}
CATEGORY_COLUMN_ALIASES = {"category", "category_name", "topic"}
INTENT_COLUMN_ALIASES = {"intent", "objective", "purpose", "goal"}
KEYWORDS_COLUMN_ALIASES = {"keywords", "tags", "keyword"}
PRIORITY_COLUMN_ALIASES = {"priority", "weight", "importance"}
DANGEROUS_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def normalize_question_text(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").strip())


def question_hash(category_id: int, question_text: str) -> str:
    normalized = normalize_question_text(question_text).lower()
    return hashlib.sha256(f"{category_id}:{normalized}".encode("utf-8")).hexdigest()


def slugify_category(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", normalize_question_text(name).lower()).strip("_")
    return slug or "custom"


def clamp_priority(raw: Any, default: int = 5) -> int:
    try:
        val = int(float(str(raw).strip()))
        return max(1, min(10, val))
    except Exception:
        return default


def extract_intent_and_keywords(
    question_text: str,
    category_name: Optional[str] = None,
    explicit_intent: Optional[str] = None,
    explicit_keywords: Optional[str] = None,
) -> Tuple[str, str]:
    tokens = sorted(extract_content_tokens(question_text))
    if explicit_keywords and normalize_question_text(explicit_keywords):
        raw_parts = [normalize_question_text(p).lower() for p in str(explicit_keywords).split(",")]
        keywords = ", ".join([p for p in raw_parts if p][:8])
    else:
        keywords = ", ".join(tokens[:6]) if tokens else slugify_category(category_name or "general").replace("_", ", ")

    if explicit_intent and normalize_question_text(explicit_intent):
        intent = normalize_question_text(explicit_intent)[:350]
    else:
        cat_label = normalize_question_text(category_name or "workplace experience").lower()
        topic_hint = ", ".join(tokens[:3]) if tokens else cat_label
        intent = f"Understand the employee's perspective on {cat_label} ({topic_hint}) through open, non-leading conversation."
    return intent, keywords


def validate_question_candidate(raw_text: Any) -> Tuple[Optional[str], Optional[str]]:
    if raw_text is None:
        return None, "Empty question value"
    text = normalize_question_text(str(raw_text))
    if not text:
        return None, "Empty question value"
    if text[0] in DANGEROUS_PREFIXES:
        return None, "Rejected unsafe leading character (possible spreadsheet formula)"
    if len(text) < 8:
        return None, "Question too short (minimum 8 characters)"
    if len(text) > 500:
        return None, "Question exceeds 500 character limit"
    return text, None


def _sanitize_optional_cell(raw: Any) -> Optional[str]:
    if raw is None:
        return None
    val = normalize_question_text(str(raw))
    if not val or val[0] in DANGEROUS_PREFIXES:
        return None
    return val


def _find_header_indices(first_row: List[str]) -> Dict[str, Any]:
    normalized_cells = [normalize_question_text(str(c)).lower() for c in first_row]
    q_idx = None
    cat_idx = None
    intent_idx = None
    kw_idx = None
    prio_idx = None

    for idx, val in enumerate(normalized_cells):
        if q_idx is None and val in QUESTION_COLUMN_ALIASES:
            q_idx = idx
        elif cat_idx is None and val in CATEGORY_COLUMN_ALIASES:
            cat_idx = idx
        elif intent_idx is None and val in INTENT_COLUMN_ALIASES:
            intent_idx = idx
        elif kw_idx is None and val in KEYWORDS_COLUMN_ALIASES:
            kw_idx = idx
        elif prio_idx is None and val in PRIORITY_COLUMN_ALIASES:
            prio_idx = idx

    has_header = q_idx is not None
    return {
        "q_idx": q_idx if q_idx is not None else 0,
        "cat_idx": cat_idx,
        "intent_idx": intent_idx,
        "kw_idx": kw_idx,
        "prio_idx": prio_idx,
        "has_header": has_header,
    }


def _parse_rows_with_optional_header(rows: List[List[Any]]) -> List[Dict[str, Any]]:
    non_empty = [r for r in rows if any(c is not None and str(c).strip() != "" for c in r)]
    if not non_empty:
        raise ValueError("Uploaded file contains no rows")

    first_row = [str(c) if c is not None else "" for c in non_empty[0]]
    cols = _find_header_indices(first_row)
    start_row = 1 if cols["has_header"] else 0

    extracted: List[Dict[str, Any]] = []
    for offset, row in enumerate(non_empty[start_row:], start=start_row + 1):
        q_idx = cols["q_idx"]
        raw_q = row[q_idx] if q_idx < len(row) else ""
        cat_val = _sanitize_optional_cell(row[cols["cat_idx"]]) if cols["cat_idx"] is not None and cols["cat_idx"] < len(row) else None
        intent_val = _sanitize_optional_cell(row[cols["intent_idx"]]) if cols["intent_idx"] is not None and cols["intent_idx"] < len(row) else None
        kw_val = _sanitize_optional_cell(row[cols["kw_idx"]]) if cols["kw_idx"] is not None and cols["kw_idx"] < len(row) else None
        prio_raw = row[cols["prio_idx"]] if cols["prio_idx"] is not None and cols["prio_idx"] < len(row) else 5

        extracted.append(
            {
                "row": offset,
                "raw_q": raw_q,
                "category": cat_val,
                "intent": intent_val,
                "keywords": kw_val,
                "priority": clamp_priority(prio_raw),
            }
        )

    if not extracted:
        raise ValueError("No data rows found beneath file header")
    return extracted


def _parse_csv(raw_bytes: bytes) -> List[Dict[str, Any]]:
    try:
        decoded = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        decoded = raw_bytes.decode("latin-1")
    reader = csv.reader(io.StringIO(decoded))
    rows = [list(row) for row in reader]
    return _parse_rows_with_optional_header(rows)


def _parse_xlsx(raw_bytes: bytes) -> List[Dict[str, Any]]:
    wb = None
    try:
        wb = load_workbook(io.BytesIO(raw_bytes), read_only=True, data_only=True)
        ws = wb.active
        if ws is None:
            raise ValueError("XLSX workbook has no active worksheet")
        rows = [list(row) for row in ws.iter_rows(values_only=True)]
        return _parse_rows_with_optional_header(rows)
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError(f"Invalid XLSX spreadsheet: {exc}") from exc
    finally:
        if wb is not None:
            try:
                wb.close()
            except Exception:
                pass


def _parse_json(raw_bytes: bytes) -> List[Dict[str, Any]]:
    try:
        parsed = json.loads(raw_bytes.decode("utf-8-sig"))
    except Exception as exc:
        raise ValueError(f"Malformed JSON file: {exc}") from exc

    items: Any = parsed
    if isinstance(parsed, dict):
        for key in ("questions", "items", "data", "references"):
            if key in parsed and isinstance(parsed[key], list):
                items = parsed[key]
                break
        else:
            raise ValueError(
                "JSON object must contain a list under 'questions', 'items', 'data', or 'references'"
            )

    if not isinstance(items, list) or len(items) == 0:
        raise ValueError("JSON file must contain a non-empty list of questions")

    extracted: List[Dict[str, Any]] = []
    for idx, entry in enumerate(items, start=1):
        if isinstance(entry, str):
            extracted.append({"row": idx, "raw_q": entry, "category": None, "intent": None, "keywords": None, "priority": 5})
        elif isinstance(entry, dict):
            q_val = None
            for k in ("question_text", "reference_text", "reference_question", "question", "text", "prompt", "reference"):
                if k in entry and entry[k] is not None:
                    q_val = entry[k]
                    break
            cat_val = _sanitize_optional_cell(entry.get("category") or entry.get("category_name"))
            intent_val = _sanitize_optional_cell(entry.get("intent") or entry.get("objective"))
            kw_raw = entry.get("keywords") or entry.get("tags")
            if isinstance(kw_raw, list):
                kw_raw = ", ".join(str(x) for x in kw_raw)
            kw_val = _sanitize_optional_cell(kw_raw)
            extracted.append(
                {
                    "row": idx,
                    "raw_q": q_val,
                    "category": cat_val,
                    "intent": intent_val,
                    "keywords": kw_val,
                    "priority": clamp_priority(entry.get("priority", 5)),
                }
            )
        else:
            extracted.append({"row": idx, "raw_q": None, "category": None, "intent": None, "keywords": None, "priority": 5})
    return extracted


def parse_and_validate_upload(
    file_name: str,
    raw_bytes: bytes,
    category_id: int,
    existing_hashes: Set[str],
    category_name: Optional[str] = None,
) -> Dict[str, Any]:
    if not file_name:
        raise ValueError("Filename is required")
    lower = file_name.lower()
    ext = "." + lower.rsplit(".", 1)[-1] if "." in lower else ""
    if ext not in ALLOWED_EXTENSIONS:
        raise ValueError("Unsupported file format. Allowed formats: .csv, .xlsx, .json")
    if not raw_bytes:
        raise ValueError("Uploaded file is empty")
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise ValueError("Uploaded file exceeds 2 MB limit")

    if ext == ".csv":
        raw_rows = _parse_csv(raw_bytes)
    elif ext == ".xlsx":
        raw_rows = _parse_xlsx(raw_bytes)
    else:
        raw_rows = _parse_json(raw_bytes)

    valid_items: List[Dict[str, Any]] = []
    duplicates: List[Dict[str, Any]] = []
    invalid_rows: List[Dict[str, Any]] = []
    seen_in_file: Set[str] = set()

    for entry in raw_rows:
        row_num = entry["row"]
        cleaned, err = validate_question_candidate(entry["raw_q"])
        if err or not cleaned:
            invalid_rows.append(
                {
                    "row": row_num,
                    "raw_text": str(entry["raw_q"] or "")[:120],
                    "reason": err or "Invalid question",
                }
            )
            continue

        h = question_hash(category_id, cleaned)
        if h in existing_hashes or h in seen_in_file:
            duplicates.append(
                {
                    "row": row_num,
                    "question_text": cleaned,
                    "reason": "Already exists in this category" if h in existing_hashes else "Duplicate row in uploaded file",
                }
            )
            continue

        seen_in_file.add(h)
        intent_val, kw_val = extract_intent_and_keywords(
            cleaned,
            category_name=category_name or entry["category"],
            explicit_intent=entry["intent"],
            explicit_keywords=entry["keywords"],
        )
        valid_items.append(
            {
                "row": row_num,
                "question_text": cleaned,
                "intent": intent_val,
                "keywords": kw_val,
                "priority": entry["priority"],
                "normalized_hash": h,
                "detected_category": entry["category"],
            }
        )

    return {
        "file_name": file_name,
        "file_format": ext.lstrip("."),
        "total_rows": len(raw_rows),
        "valid_items": valid_items,
        "duplicates": duplicates,
        "invalid_rows": invalid_rows,
    }
