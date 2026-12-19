# Domain Docs

One glossary and one ADR set serve the whole repository. Use glossary terms in issue titles, proposals and tests. A missing concept is a gap to record, not a synonym to invent. Reading paths are in [docs/INDEX.md](../INDEX.md); which document wins is in [feature implementation](feature-implementation.md#source-of-truth) for feature domains. For the platform, a Decided item in the [roadmap](../overview/roadmap-and-open-questions.md) or an ADR beats older prose, then [platform-ui-contract.md](../contract/platform-ui-contract.md), then the folder guide; fix the stale document in the same change. FO ADRs keep their own prefix and [index](../integration/feature-history.md).

## Changing the glossary

Picking a canonical term, renaming one, or demoting one to `_Avoid_` is a decision. Before merging it:

1. Get one independent `review-doc` terms run that verifies each cited `file:line` and flags collisions and missed synonyms. Its owner list goes into one `ready-for-human` issue.
2. Send the owner a list of "term · what is mixed now → what we will do".
3. Merge only the confirmed items. Code copy that must follow goes to an issue when open PRs touch those files.

A definition that only records an existing decision (an ADR, `docs/overview/roadmap-and-open-questions.md`) needs no extra confirmation.
