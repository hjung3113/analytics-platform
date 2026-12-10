# menus/log-dev/ — products, not samples

- Build features to the product scope their issues and docs set (for example [`log-knowledge/docs/search.md`](log-knowledge/docs/search.md)). "Touch a menu screen only as far as the platform contract it verifies" does not apply here. Reason: the sample rule would cut a product's features short, and its size is not a sign of over-building.
- Every other menu rule still applies ([`menus/AGENTS.md`](../AGENTS.md)). In `log-cross` and `log-my-work`, only the VF screens (`log-defects`, `log-my-queue`, ADR-0181) are built; their other planned menus add screens only by a separate request.
- A general-purpose piece found here still goes to the SDK by the root promotion rule; product scope does not make it menu-local.

## Invariants

- **LOG-09** · `menus/log-dev/log-models/src/pages/issue/IssueDetail.tsx` · Protected re-reads declare `regions.reading` to preserve the draft while hiding the previous answer. · check: `menus/log-dev/log-models/src/pages/__tests__/LifecyclePage.issue-state.host.test.tsx`
- **LOG-11** · `menus/log-dev/log-models/src/pages/issue/IssueDetail.tsx` · The independently loaded attachment list reports its pending first page to the drawer’s scroll keeper until it settles · a slow attachment page can leave the remembered offset out of reach after activity has arrived · check: `menus/log-dev/log-models/src/pages/__tests__/LifecyclePage.issue-files.host.test.tsx`
- **LOG-13** · `menus/log-dev/log-knowledge/src/pages/import/ImportWizard.tsx` · Keep SDK H1/H2 and server `MODEL_HEADER_ALIASES` aligned across languages, using case-sensitive NFKC + trim; send the original CSV or an error-free grid. · check: `menus/log-dev/log-knowledge/src/pages/import/ImportWizard.test.tsx`
- **LOG-05** · `menus/log-dev/log-knowledge/src/pages/spec/DraftDrawer.tsx` · After a conflict, show the latest publication or open draft and wait for the user’s choice before another write. · check: `menus/log-dev/log-knowledge/src/pages/spec/SpecScreens.test.tsx`
- **LOG-12** · `menus/log-dev/log-models/src/pages/vf-item/VfItemDetail.tsx` · Across Log Dev, shorten UUIDs only in labels. Show evidence, locators, report locations and support IDs in full with wrapping where compared or copied. Copy, resolve and submit exact originals. · check: `menus/log-dev/log-models/src/pages/vf-item/__tests__/VfItemDetail.test.tsx`
