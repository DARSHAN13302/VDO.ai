"""User-selectable explanation and defensive-review modes for VDO.ai.

These modes change presentation/scope; they do not infer personal traits and do not
execute media, hardware, cryptographic or security-analysis tools.
"""
from __future__ import annotations
import json
from pathlib import Path
from typing import Any

DEFAULT_MODES = Path(__file__).with_name("interaction_modes.json")

def load_modes(path: str | Path = DEFAULT_MODES) -> dict[str, Any]:
    with Path(path).open("r", encoding="utf-8") as handle:
        value = json.load(handle)
    for key in ("explanation_modes", "security_review_modes"):
        if not isinstance(value.get(key), list):
            raise ValueError(f"Registry requires {key}.")
        ids = [item.get("id") for item in value[key] if isinstance(item, dict)]
        if len(ids) != len(value[key]) or len(ids) != len(set(ids)) or any(not x for x in ids):
            raise ValueError(f"{key} contains invalid or duplicate IDs.")
    return value

def build_explanation_plan(mode_ids: list[str], path: str | Path = DEFAULT_MODES) -> dict[str, Any]:
    """Build a user-selected response plan. No user characteristics are inferred."""
    if not mode_ids:
        raise ValueError("Select at least one explanation mode.")
    registry = load_modes(path)
    by_id = {item["id"]: item for item in registry["explanation_modes"]}
    unknown = [item for item in mode_ids if item not in by_id]
    if unknown:
        raise ValueError("Unknown explanation mode(s): " + ", ".join(unknown))
    chosen = [by_id[item] for item in dict.fromkeys(mode_ids)]
    return {
        "status": "presentation_plan_only",
        "selected_modes": [{"id": x["id"], "name": x["name"], "features": x["features"]} for x in chosen],
        "evidence_policy": "Keep source evidence, uncertainty and conclusions identical; adapt only explanation style and requested analytical emphasis.",
        "personal_inference_policy": "Do not infer literacy, intelligence, criminality, nationality, disability, social class or intent from media or appearance."
    }

def build_security_review_plan(mode_id: str, path: str | Path = DEFAULT_MODES) -> dict[str, Any]:
    """Return an explicitly bounded review scope; does not execute security tooling."""
    registry = load_modes(path)
    by_id = {item["id"]: item for item in registry["security_review_modes"]}
    if mode_id not in by_id:
        raise ValueError(f"Unknown security review mode: {mode_id}")
    mode = by_id[mode_id]
    return {
        "status": "defensive_scope_plan_only",
        "mode_id": mode_id,
        "name": mode["name"],
        "required_conditions": mode["requires"],
        "allowed_outputs": mode["allowed"],
        "disallowed_outputs": mode["disallowed"],
        "policy": "Analyze artifacts and authorized systems, not a person's presumed criminality or identity."
    }
