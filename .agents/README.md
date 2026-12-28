# Shared Agent Assets

Tooling for agents. Product contracts start at [docs/INDEX.md](../docs/INDEX.md) and win over any skill advice.

| Asset | Source of truth | Who reads it |
| --- | --- | --- |
| Project instructions | `AGENTS.md` (root and folder) | every agent; `CLAUDE.md` is a symlink to it |
| Common and folder rules | [common.md](rules/common.md) and folder `rules.md`, `implement.md`, `REVIEW.md` | via the guides picker: `implement.md` to implementers, `REVIEW.md` to reviewers, the rest to every role |
| Repository skills | `.agents/skills/` | Codex directly; other agents through the `skills` symlinks in `.claude`, `.omp`, `.grok` and `.opencode` |
| Issue workflow settings | [PROFILE.md](conductor/PROFILE.md) and its `steps/`, `.agents/conductor/conductor.json`, `.agents/conductor/addenda/` | the global `issue-wave-conductor` skill |
| General skills, reviewer personas, model routing | `~/.agents/` (global) | every repository on this machine; keep no copy here |

## Where a rule goes

- Put a rule in the owning folder's `rules.md` when it exists, otherwise in the folder's `AGENTS.md` (or in a `docs/` file beside that code with a pointer from the guide). Every agent reads those. `.claude/` holds only symlinks, because a rule there reaches Claude and misses the agents that write most of the code. `.github/scripts/check-doc-code-paths.mjs` fails on a Markdown file under `.claude/`.
- Every tracked `AGENTS.md` needs a same-directory `CLAUDE.md` symlink to it, because Claude reads the guide only through that link. The docs check (`.github/scripts/check-doc-code-paths.mjs`) fails on a missing link, a plain file or another target.
- Keep a skill here only while work in this repository runs it. Every skill description loads on every agent call.

## Run and maintenance

- If a client does not discover skills, read `.agents/skills/<name>/SKILL.md` directly. Paths inside a skill resolve from its own folder.
- A skill copied from outside keeps its files unchanged and records source, commit and license in `SOURCE.md`; the document checks skip such a folder.
- `.github/scripts/check-sdk-skill-names.mjs` checks the `ap-sdk-consumer` skill's Markdown: every backticked `@ap/<entry>#<name>` must be an entry a menu may import and a name exported by the API snapshot or, failing that, the current public entry, and every relative link and anchor must exist.
- When a skill description changes, run one realistic synthetic prompt that should load the skill and one nearby synthetic prompt that should take a different action, with the same runtime, model and effort for the current and the candidate description. Record expected and observed skill and first action for each in the PR. A description that misroutes either prompt stays out. The trial measures which skill loads and the first action only. `check-sdk-skill-names.mjs` checks names, links and anchors; it cannot see routing.
- The global `shadcn` skill applies to feature screens only; its component-add and edit workflow stays out of the platform packages, which consume primitives through `@ap/ui`.
- For data fetching in a screen, the Kernel query lifecycle (`useMenuQuery`, `useMenuFetch`) wins over general React advice such as SWR. Public `@ap/*` entry points win over advice to avoid barrels.
- `impeccable` hooks stay disabled. After updating it, check that it added none to `~/.claude/settings.json` or `.claude/settings.local.json`.
- Presentation skills live in the private repository `hjung3113/presentation-kit`.
- The FastAPI server work (#155) may want two external skills. Fetch them fresh when it starts: `fastapi/fastapi` (`fastapi/.agents/skills/fastapi/`) and `supabase/agent-skills` (`skills/supabase-postgres-best-practices/`). The time, SQL and permission contracts in [backend-stack](../docs/architecture/backend-stack.md) and the [real-server checklist](../docs/integration/real-server-checklist.md) win over both.
