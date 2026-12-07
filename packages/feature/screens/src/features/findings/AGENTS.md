# Findings Feature Agent Guide

## Ownership

- Owns Finding screens and hooks. The neutral `TaskRequestDraftCard` form and read presentation live in `features/cross-system/request-task/`.
- Does not own source object lifecycles or backend authorization truth.
- Does not own the entity-link inventory or `/integration/links` — `EntityRelationRow`, `EntityLinksInventoryTable`, `LinkStatusBadge`, and `useEntityLinkInventory` stay under `features/integration/`.

## Rules

- Finding list/detail selection uses the platform menu and host `selected` state.
- Finding detail is evidence-first and keeps execution links visible.
- Cross-feature access to the Finding source-detail read and the Finding-owned Request Task draft host goes through `public.ts`. Exceptions:
  - The platform bridge (Task Request review; its Finding detail entry is `operator-screens/finding-detail`) reads through `hooks/useFindingDetail` directly.
  - Known boundary debt: the Cluster "link existing Finding" picker (`voc-cluster/components/modals/LinkExistingFindingModal.tsx`) still imports `useFindingsList` directly.
- Backend permission checks remain authoritative; permission-limited content renders approved summaries or a request path.

## Close-out contract (FO ADR-0067)

Source-owned owner display/edit/filter across all creation sources. Show Actor/team/null assignment from the server, never infer it from provenance or grant permissions. Preserve personal Survey source visibility before target disclosure.

## Survey evidence reuse (FO ADR-0064 / FO ADR-0065)

- Survey-derived Finding/source/default summaries remain metadata-only; render excerpt text only from freshly authorized active highlight DTOs, with a safe unavailable state after revoke/source denial. Preserve Finding URL/detail context.
- `AddEvidenceModal` uses the Finding-local `SurveyEvidencePicker` and `useSurveyEvidence` hooks: unfiltered, separately authorized `GET /surveys`, then bounded `GET /surveys/:id/evidence-candidates` pages. Select a returned approval ID; never offer a response UUID or editable Survey quote, or read personal Results.
- Source and target Managed Systems may differ; show the source context without filtering discovery by the target scope.
- Source/Survey changes and close reset selection. Retryable attachment errors retain selection/classification and attempt key; changed payloads get a new UUIDv4 key. Ineligible selections clear and refresh safe candidates.
- Candidate reads returning 403/404/409/422 discard all loaded pages and cursors for that Survey and clear selection. Retry starts at page one; later transport failures cannot restore excerpts before a successful authorized read.
- Backend target manage and source/suppression checks remain authoritative.
- `useAttachSurveyEvidenceMutation` posts only the selection/classifications to `POST /findings/:id/survey-evidence`.
  - Its hook-owned invalidation rereads Finding detail/evidence/list and all Evidence inventory prefix variants (including inactive queries) through neutral `lib/query/evidence-inventory-key.ts`.
  - Never import Integration internals or cache quote text from the metadata-only mutation response. VOC/note behavior and the existing VOC chooser remain unchanged.

## Verification

- When touched, test Finding action CTAs, evidence summaries, and deep-link action restore.

## Invariants

- **FNS-01** · `packages/feature/screens/src/features/findings/routes/FindingsScreen.tsx` · A selected Finding whose detail read answers 404 is dropped from the URL with a replace, keeping the other keys · a deep link to an unreadable Finding must not leave an empty detail open · check: `packages/feature/screens/src/features/findings/routes/__tests__/FindingsScreen.test.tsx`
- **FNS-02** · `packages/feature/screens/src/features/findings/routes/FindingsScreen.tsx` · A scoped 200-empty Finding list is blocked while its permission cannot be requested: no empty-state text and no request read · an empty list from a denied System must not read as zero Findings · check: `packages/feature/screens/src/features/findings/routes/__tests__/FindingsScreen.test.tsx`
- **FNS-03** · `packages/feature/screens/src/features/findings/components/FindingDetail/FullFindingDetail.tsx` · A hidden evidence link is left out of the evidence list entirely, with no restricted row and no list while it is the only link · a visible marker would reveal that a hidden VOC is linked · check: `packages/feature/screens/src/features/findings/components/FindingDetail/__tests__/FullFindingDetail.evidenceLinks.test.tsx`
- **FNS-04** · `packages/feature/screens/src/features/findings/components/FindingDetail/useFindingDetailController.ts` · «Not actionable» is marked through the status command with an undo action that restores the active status · a wrong mark must be reversible from the screen · check: `packages/feature/screens/src/features/findings/components/FindingDetail/__tests__/useFindingDetailController.test.tsx`
