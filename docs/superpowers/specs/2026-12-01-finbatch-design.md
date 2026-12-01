# FinBatch design

Build the complete local full-stack workbench from the original employer brief and supplied implementation proposal. User explicitly delegated implementation and visual choices within supplied bounds.

Chosen architecture: React/TypeScript/Vite frontend served from FastAPI with SQLite. Pure deterministic DAG planner, independent single-writer execution engine, persisted run events and atomic T4 outputs. This supports one-process reviewer startup and separate frontend development. A static mock cannot satisfy execution; a distributed queue adds setup without helping the six-task scope.

UI translates supplied poster references into an operational grid: electric yellow highlights key timing, large editorial numbers, thin architectural connectors, grayscale panels, clear interactive controls. Main controls, topology, timeline, and risk detail remain visible together on desktop. Mobile stacks sections.

Acceptance: default 5820/3900 timings; 5000 rows ->4100; max_workers=1 ->5820; complete cycle path; all failure descendants skipped and independent branches finish; real persisted scans; SSE recovery; editable durations/dependencies; isolated clean startup; responsive rendered screenshots; concise README/DESIGN and complete zip.
