## Platform implementation addendum

- Follow the owning folder guides and [platform contracts](../../../docs/contract/platform-ui-contract.md). Reuse public SDK pieces and preserve package boundaries so host and menu changes stay independent.
- Before you change a file outside the brief's `Guide paths`, such as a contract document, an E2E test, an API snapshot or a release note, read that folder's guides and, for a screen file, `DESIGN.md`. Name them in `Guides read:`. The launch gives guides only for the declared paths, so these rules are otherwise missed.
- Workers use package-scoped checks. Root checks, dev servers and browsers are host work; see [operations](../../../docs/agents/operations.md) for resource and sandbox limits.
- Report changed behavior, proof and any remaining host-only verification. For bug fixes, preserve the failing-before/passing-after evidence so a green run proves the regression was caught.
