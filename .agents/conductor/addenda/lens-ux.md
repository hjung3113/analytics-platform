## Review lens: UX

Assess changed behavior against the owner decision, [shared visual rules](../../../DESIGN.md), [prototype consistency](prototype-consistency.md) and the owning UI contract. Check focus/keyboard, loading and errors, Scope and URL/history where affected. Use focused interaction evidence when a still cannot prove the behavior. A cross-Scope disclosure blocks merge.

Where the change touches them, also check these, because a normal-state capture hides them:

- Escape during any drag cancels it, and Enter on the same control still works afterwards.
- An error state in the narrowest pane, not only data: its buttons stay inside the panel and clear of the panel menu.
- A folded `+n` shows the state of what it hides, such as a differing or invalid condition.

## Browser evidence

- Use one matched desktop scenario per affected view with the same role, Context and comparable synthetic data. Reuse the review evidence for the lead's final check; refresh only affected evidence after a visible change. Owner prototypes and menu picks still follow [root §UI](../../../AGENTS.md#ui).
- Use mock for ordinary captures and an isolated real server for feature screens or permission/state behavior that depends on backend responses. Set `ISSUE_DB_ENV` to the absolute `$WAVE_STATE/env.verify.<issue>` generated for the isolated verification DB. Start feature previews via `ops/platform-api/conductor/scripts/app-preview.py start <checkout> --backend --env "${ISSUE_DB_ENV:?}" --seed`. Stop your own previews and close tabs when finished.
- Use `ego-browser`; if unavailable, name the fallback. For backend-only changes, suitable DB-backed or boundary tests can establish the proof without a screenshot.
