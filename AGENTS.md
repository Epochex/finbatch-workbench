# FinBatch engineering contract

Use Chinese product copy with precise facts. Build a complete runnable submission.
Domain contains pure Python only; API translates protocols; engine owns state transitions; repository owns SQLite.
Money is integer cents. No blocking sleeps in async code. No alert() or unstyled native select controls.
Default graph: T1 800 []; T2 1200 [T1]; T3 1500 [T1]; T4 dynamic [T2,T3]; T5 1000 [T3]; T6 600 [T4,T5].
T4 estimate = ceil(rows/500)*120 ms. State transitions PENDING -> RUNNING -> SUCCESS/FAILED, PENDING -> SKIPPED for upstream failure.
Visual: light gray #e7e7e9, ink #111214, electric yellow #d7ff00; sharp modular grid, generous space, oversized tabular numbers, thin technical lines. No rounded-card dashboard template.
Record actual findings and corrections in docs/ai-log.md. Never invent development history, timing, test results, or regulatory claims.
Agents edit only their assigned files. Coordinate shared contracts through docs/contract.md.
