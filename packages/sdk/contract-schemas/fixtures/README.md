# VF apply-claim reasons

Copy [vf-apply-reason-vectors.json](vf-apply-reason-vectors.json) into the VF repository's test fixtures. Pass each unmodified `text` through the apply-claim reason parser and compare the refusal result with `vfRefuses`. AP checks `apRefuses` at its write boundary.

All strings are synthetic. Preserve the JSON escapes for control characters and unpaired UTF-16 surrogates when copying the fixture.

VF owns the reason rules (`packages/host/src/ap/followup.ts` `decisionInput`) and the secret patterns (`wire.ts` `SECRET_PATTERNS`); AP's copy is pinned in `apps/platform-api/src/lib/secret-text.ts`. A change to VF's reason rules or patterns adds vectors here first, and AP's side follows. Drift is otherwise silent: a reason AP stores and VF refuses fails the whole apply claim.
