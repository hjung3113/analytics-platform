## Platform implementation addendum

- Follow the owning folder guides and [platform contracts](../../../docs/contract/platform-ui-contract.md). Reuse public SDK pieces and preserve package boundaries so host and menu changes stay independent.
- Workers use package-scoped checks. Root checks, dev servers and browsers are host work; see [operations](../../../docs/agents/operations.md) for resource and sandbox limits.
- Report changed behavior, proof and any remaining host-only verification. For bug fixes, preserve the failing-before/passing-after evidence so a green run proves the regression was caught.
