> ENGINEERING-MAP-START: 작업을 시작하면 `/home/jm/orca/engineering-vault/index.json`에서 이 디렉터리의 프로젝트 기록을 읽고 relations와 depends_on을 따라간다. 측정하지 않은 배포는 unknown이다. 이 문장은 기존 규칙을 바꾸지 않는다.

# .omo/ — agent state, not product source

Score 3 (207 tracked files, 2 immediate subdirectories, evidence contents unscored). Local agent state and historical evidence.

## OVERVIEW
Local agent plans, drafts, loop state, and evidence snapshots. A file here is not a shipped contract and not a rule for `src/`.

## WHERE TO LOOK
| Path | Role |
|------|------|
| `plans/` | historical work plans; checkboxes are not measurements |
| `drafts/` | uncommitted agent drafts |
| `ulw-loop/`, `ulw-execute/`, `senpi-task/` | loop and task session state |
| `jarvis-status/` | wave specs; their push/merge/deploy bans apply to those waves only |
| `artifacts/` | small local render helpers, not a package entry |
| `evidence/` | copied checkouts, logs, and locks; do not mine for product rules |
| `boulder.json` | loop bookmark, not authority |

## CONVENTIONS
- Vitest excludes `.omo/**`. `.gitignore` ignores `drafts/` and `senpi-task/`.
- `init-deep.json` is the init-deep snapshot. `init-deep/reports` and `init-deep/digests` are scaffolding.
- Plans may say not to apply SQL to production `jarvis.sqlite` and not to make the Mac the authority host. Those sentences do not authorize or forbid a later explicit operator instruction.

## ANTI-PATTERNS
- Do not treat an evidence copy of another repo's AGENTS.md as this checkout's rules.
- Do not treat a plan checkbox, a wave spec, or a verify log as current product state.
- Do not import `.omo` from `src/`, `dashboard/`, or `scripts/`.
- Do not commit evidence snapshots as if they were source.
