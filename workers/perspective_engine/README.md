# VDO.ai Perspective Engine Starter

This package contains a deterministic planning layer for the multi-perspective agent.

- `registry.json`: catalogue of human, media, hardware, software, compute, robotics, vehicle, aerospace, industrial, medical, broadcast, forensic, privacy and research perspectives.
- `engine.py`: routes a query to profiles and checks required/optional evidence.
- `test_engine.py`: unit tests for routing and evidence gating.

Run from the repository root with Python 3.10+:

```bash
python -m unittest discover -s workers/perspective_engine -v
```

Example:

```python
from workers.perspective_engine.engine import build_plan
plan = build_plan(
    "Analyze this rocket launch video and align it with flight telemetry",
    ["original_media", "decoded_video"],
)
print(plan)
```

The aerospace perspective is selected but marked as requiring flight telemetry and clock synchronization. The planner does not invent values.

**Implementation boundary:** This is a plan generator, not yet the full AI analysis agent. It does not decode media, call a model, inspect a live OS/GPU, connect to ROS/MAVLink/CAN/DICOM, query a cluster or run specialist analyzers. The existing FFprobe worker remains a separate local tool and is not yet integrated into a hosted job queue. A profile marked `minimum_evidence_available` only satisfies its input checklist; it does not mean the analysis ran.

See [the architecture](../../docs/PERSPECTIVE_AGENT_ARCHITECTURE.md).
