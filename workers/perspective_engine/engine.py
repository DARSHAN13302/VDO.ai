"""Evidence-aware multi-perspective planner. This plans work; it does not run analyzers."""
from __future__ import annotations
import json
import re
from pathlib import Path
from typing import Any, Iterable

DEFAULT_REGISTRY = Path(__file__).with_name("registry.json")
BASELINE = ("viewer_accessibility", "video_media_engineer", "forensics_integrity")

def load_registry(path: str | Path = DEFAULT_REGISTRY) -> dict[str, Any]:
    with Path(path).open("r", encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict) or not isinstance(data.get("perspectives"), list):
        raise ValueError("Registry must contain a perspectives array.")
    seen = set()
    for p in data["perspectives"]:
        if not isinstance(p, dict) or not isinstance(p.get("id"), str) or not p["id"]:
            raise ValueError("Every perspective must have a non-empty id.")
        if p["id"] in seen:
            raise ValueError(f"Duplicate perspective id: {p['id']}")
        seen.add(p["id"])
        for key in ("required_inputs", "optional_inputs", "capabilities"):
            if not isinstance(p.get(key), list):
                raise ValueError(f"{p['id']}.{key} must be an array.")
    return data

def _values(values: Iterable[str] | None) -> set[str]:
    result = set()
    for value in values or []:
        if not isinstance(value, str) or not value.strip():
            raise ValueError("Evidence types must be non-empty strings.")
        result.add(value.strip().lower())
    return result

def _normalize_intent_text(value: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", value.casefold()))


def _matches_intent(query: str, keyword: str) -> bool:
    """Match a keyword or phrase as complete alphanumeric tokens."""
    normalized_query = " " + _normalize_intent_text(query) + " "
    normalized_keyword = _normalize_intent_text(keyword)
    return bool(normalized_keyword) and (" " + normalized_keyword + " ") in normalized_query


def build_plan(query: str, available_evidence: Iterable[str],
               perspective_ids: Iterable[str] | None = None, mode: str = "auto",
               registry_path: str | Path = DEFAULT_REGISTRY) -> dict[str, Any]:
    """Return profile selections and missing prerequisites; no tools are executed.

    auto selects baseline plus profiles whose intent keywords occur in query.
    all selects every catalogued profile but does not waive prerequisites.
    Explicit perspective_ids override automatic selection.
    """
    if not isinstance(query, str) or not query.strip():
        raise ValueError("A non-empty query is required.")
    if mode not in {"auto", "all"}:
        raise ValueError("mode must be 'auto' or 'all'.")
    registry = load_registry(registry_path)
    profiles = registry["perspectives"]
    by_id = {p["id"]: p for p in profiles}
    available = _values(available_evidence)

    if perspective_ids is not None:
        selected = list(dict.fromkeys(perspective_ids))
        if not selected:
            raise ValueError("perspective_ids cannot be empty.")
        unknown = [p for p in selected if p not in by_id]
        if unknown:
            raise ValueError("Unknown perspective ID(s): " + ", ".join(unknown))
        reason = "explicit_selection"
    elif mode == "all":
        selected = [p["id"] for p in profiles]
        reason = "all_catalogued_perspectives"
    else:
        q = query.casefold()
        selected = list(BASELINE)
        for p in profiles:
            if any(_matches_intent(q, k) for k in p.get("intent_keywords", [])):
                if p["id"] not in selected:
                    selected.append(p["id"])
        reason = "automatic_intent_routing"

    planned = []
    for pid in selected:
        p = by_id[pid]
        req, opt = p["required_inputs"], p["optional_inputs"]
        missing = [x for x in req if x not in available]
        planned.append({
            "perspective_id": pid, "name": p["name"], "family": p["family"],
            "purpose": p["purpose"],
            "status": "needs_additional_evidence" if missing else "inputs_available_not_executed",
            "required_inputs": req,
            "available_required_inputs": [x for x in req if x in available],
            "missing_required_inputs": missing,
            "available_optional_inputs": [x for x in opt if x in available],
            "missing_optional_inputs": [x for x in opt if x not in available],
            "planned_capabilities": p["capabilities"],
            "prohibited_overclaims": p["cannot_claim"],
        })
    return {
        "plan_version": "1.0.0", "catalog_status": registry.get("status", "unknown"),
        "execution_status": "plan_only_not_executed", "query": query.strip(),
        "selection_reason": reason, "available_evidence": sorted(available),
        "selected_count": len(planned), "profiles": planned,
        "important_note": (
            "Planning only: no decoder, AI model, hardware probe or external connector ran. "
            "Missing evidence must remain unknown, not be inferred as absent or zero. "
            "Available prerequisites do not prove an analyzer is implemented; selected profiles are not executed by this planner."
        ),
    }
