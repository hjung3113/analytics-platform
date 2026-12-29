## Platform review addendum

- Compare the diff against its stated intent and scope, the applicable **Read first** guides and the owning contracts. Report reachable findings, impact and proof. Search sibling paths and cite the controlling invariant when either helps explain or close a finding.
- Trace each changed read path, including list, detail, export, audit and cached replay, for permission and Scope. Check keying and invalidation by session, Scope and generation. Missing, partial and failed results must not look like valid empty data.
- Verify changed behavior by the relevant test or boundary evidence. Use the [isolated real server](lens-ux.md#browser-evidence) for permission and feature behavior that depends on it; backend-only work can prove the same boundary with DB-backed tests rather than a screenshot.
- Check public SDK compatibility and reuse rather than just visual similarity. Measure performance claims. Route found defects through [.agents/conductor/PROFILE.md §Deferrals](../PROFILE.md#deferrals) and use targeted closure ([.agents/conductor/steps/review-policy.md](../steps/review-policy.md)) for blockers.
