# Preserved feature history

These bundles were moved unchanged on 2026-10-29. Their old relative links, terminology and commands describe their original context; they are not current operating instructions.

- [FO ADR index](../adr/history/feedbackops/README.md): 72 numbered decisions and their original index, frozen with their recorded states. The FO ADR namespace is distinct from platform ADR numbering.
- [Original standalone prototype](../design/history/feedbackops-prototype/): preserved JSX/HTML/assets; no current screen or navigation authority.
- [2026-10-04 user-guide captures](../user-guide/history/feedbackops/README.md): original HTML and 35 screenshots. Current task instructions are in the [manual](../user-guide/features/manual.md).
- [Former standalone local-development README](history/feedbackops-local-development.md): includes retired startup/MinIO instructions. Use [current development entry](feature-development.md).

Platform [ADR-0066](../adr/0066-feedbackops-merges-into-platform.md), [ADR-0097](../adr/0097-platform-features-and-role-based-names.md) and [ADR-0100](../adr/0100-feature-navigation-and-independent-access.md) own integration, role names and current navigation. Subject contracts are indexed in [docs/INDEX](../INDEX.md).

## Superseded frozen clauses

- **FO ADR-0070** (Survey Create idempotency key): the clause «an edited attempt gets a new key» is superseded (#4989). One opening of the Create Survey dialog keeps one `Idempotency-Key` regardless of edits, and sends what the screen shows now; the server's same-key check (`409 conflict.idempotency_key_reuse`) prevents a second Survey.
