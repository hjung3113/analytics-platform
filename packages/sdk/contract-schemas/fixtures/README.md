# VF apply-claim reasons

Copy [vf-apply-reason-vectors.json](vf-apply-reason-vectors.json) into the VF repository's test fixtures. Pass each unmodified `text` through the apply-claim reason parser and compare the refusal result with `vfRefuses`. AP checks `apRefuses` at its write boundary.

All strings are synthetic. Preserve the JSON escapes for control characters and unpaired UTF-16 surrogates when copying the fixture.
