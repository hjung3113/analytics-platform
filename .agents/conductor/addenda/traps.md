# Conductor traps (on-demand reference)

- See [operations](../../../docs/agents/operations.md) for worktree setup, pnpm, preview binding and browser fallbacks. Do not edit a worktree during host E2E; HMR invalidates the result.
- When a ship request times out or the merge is uncertain, check PR state before retrying or deleting the branch; deletion closes an open PR. Do not switch branches in the checkout running ship. Use committed input for tier and check the ship exit code, not a pipeline's last command.
- A retargeted PR can have no checks yet; update the branch before waiting. If a watch exits while CI is queued, confirm the actual checks and head before merging. Verify current tags before treating a release as open or closed.
- `worker-wait.sh --state` needs the exact state file; a glob can match a finished worker instead of the live one. Provide offline worker inputs under the worktree's `.review/` rather than relying on worker network access.
- Share neither an issue DB nor integration credentials across concurrent runs. Only the lead may stop the shared verify container. For disposable Compose rehearsals set `RELEASE_POSTGRES_VOLUME` and `RELEASE_MINIO_VOLUME` explicitly to avoid production volume defaults.
- Do not read the clipboard during a preview; it can transfer browser control to the user. Verify copied links via the toast and address bar. Capture after animations settle and include `variant` in menu `pageKeys` so switching it cannot show stale UI.
- In real-server previews choose a seeded persona with the required menu access. For separate sessions, use separate browser contexts. Prove states that assembly cannot reach with focused tests, not an invented persona.
- A delayed callback can call an API missing in jsdom after the test passes; treat unhandled errors as failures. If a state assertion fails, check the contract before changing the test.
