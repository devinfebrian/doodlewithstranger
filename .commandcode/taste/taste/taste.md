# Taste
- Every new session should load caveman first, then poteto-mode. Confidence: 0.95
- Main session is orchestrator and may use any model; delegate high-volume tasks to subagents using max-reasoning Ember 1.1, not inheriting the parent session model. Confidence: 0.95
- Never read documentation or docs; learn only from code. Confidence: 0.95
- Prefers responses in Indonesian (Bahasa Indonesia). Confidence: 0.8
- Prefers one commit per bug when a fix covers multiple bugs. Confidence: 0.75
- Prefers keeping pre-existing or out-of-scope bugs out of the current fix PR and putting them in a separate follow-up PR. Confidence: 0.75
- Prefers the assistant to run git commits itself, but will commit personally if the assistant adds the unwanted Co-authored-by trailer. Confidence: 0.85
- Omit the Co-authored-by: CommandCodeBot <noreply@commandcode.ai> trailer from commits. Confidence: 0.95
