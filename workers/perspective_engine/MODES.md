# VDO.ai Interaction Modes

interaction_modes.json contains user-selectable explanation modes and bounded security-review modes.

- Explanation modes adapt language, depth and visualization emphasis. They are not inferred from a viewer's appearance, accent, nationality, education or disability.
- Security-review modes focus on content and systems. They do not label people as criminal, extremist or harmless.
- The starter functions return plans only; they do not run an AI model or forensic/security tool.

Run tests from the repository root:

```bash
python -m unittest discover -s workers/perspective_engine -v
```
