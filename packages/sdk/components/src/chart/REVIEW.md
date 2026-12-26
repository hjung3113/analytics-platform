# Chart review checks

Checks a person must verify visually or interactively because automated tests do not catch them:

- **Escape during a drag:** press Escape mid-Brush or mid-pan in a real browser and confirm the drag ends cleanly, no stale selection or range commits on release, and the host stays responsive.
- **Error screen in the narrowest cell:** inspect the chart error or unavailable state in the narrowest dashboard or dock cell to confirm text wraps cleanly without clipping or overlapping controls.
- **Fonts that load late:** verify charts after web fonts arrive late (after first paint) to confirm axis labels, gutters, ticks and mark labels remeasure without clipping or overlap.
