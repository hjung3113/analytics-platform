# @ap/components `src/chart/` — chart contract (06 §16)

[Chart design](DESIGN.md) · [Implementation traps (`createEngine`, `engineClosing`)](implement.md) · [Rules](rules.md) · [Review checks](REVIEW.md)

Package-wide rules: [components/AGENTS.md](../../AGENTS.md). This guide holds the chart rules only.

## Boundaries

- Keep no module-global annotation store (06 §16).
- `paintPieceGaps` in `chartTextLayout.ts` is the sole owner of the 1 px card-surface seam between touching SDK pieces (`sdkMark` opt-in): it paints one silent path per chart (`__sdkPieceGap`, `z: 2, z2: 2.5`) above pieces/hover and below glyphs, labels, rings and reference lines, leaving engine geometry and hit testing untouched.
