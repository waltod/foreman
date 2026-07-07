<!--
  Foreman DYNAMIC SPEC. The orchestrator instantiates this into <run-dir>/SPEC.md,
  fills it from the grilling interview + codebase inspection, and KEEPS IT UPDATED
  live through every phase. It is the single source of truth for the run — a crashed
  or resumed run recovers its state from here. Workers may READ it for context but
  must stay strictly within their assigned task row.
-->
# Foreman SPEC — {{goal-slug}}

**Status:** `GRILLING` → PLANNED → DISPATCHED → VERIFYING → INTEGRATED
**Created:** {{date}}  ·  **Base branch:** {{base}}  ·  **Run dir:** {{run-dir}}
**Orchestrator:** {{session-model}} (intended: opus @ xhigh)

## Goal
{{one sentence — what "done" looks like}}

## Success criteria
<!-- verifiable; checked off in Phase 5 after the verification command passes -->
- [ ] {{criterion}}
- [ ] {{criterion}}

## Scope
- **In:** {{what this run will change}}
- **Out:** {{explicitly not doing}}

## Codebase findings
<!-- Grounded from the repo (graphify query → Read/Grep), NOT guessed. Real file:line
     anchors so workers inherit accurate context instead of re-discovering it. -->
- `{{path/to/file.ext:NN}}` — {{what it does / why it matters to this goal}}
- `{{path/to/file.ext:NN}}` — {{current behavior that must change or be preserved}}

## Constraints
- **Design contract:** {{e.g. docs/DESIGN.md — flat lime, no page gradients}}
- **Touch:** {{files/areas workers may edit}}  ·  **Avoid:** {{files/areas off-limits}}
- **Verification command:** `{{npm run build | npm test | ...}}`

## Worker tasks
<!-- Filled in Phase 2. status: pending → dispatched → done → verified → merged | failed -->
| # | name | area / files (non-overlapping) | model | effort | deps | PR group | status | cost |
|---|------|-------------------------------|-------|--------|------|----------|--------|------|
| 1 | {{slug}} | {{files}} | sonnet | medium | — | pr:{{group}} | pending | — |
| 2 | {{slug}} | {{files}} | opus | high | 1 | pr:{{group}} | pending | — |

## Progress log
<!-- Append one line per event: dispatch, completion, verify result, merge, fix. -->
- {{date}} — spec created from grilling + codebase inspection
