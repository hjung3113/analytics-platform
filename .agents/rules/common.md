# Common rules

Given to design, implement, review and verify on every change. At most 10 rules.

- **COM-01** · Retire a late result by its owner and generation. It never replaces a newer one or acts for an owner that ended.
- **COM-02** · A valid state change survives cleanup and replay. Two distinct calls in one turn both count; a repeated submit of one pending action counts once.
- **COM-03** · A cache key or a skipped update names every input that changes the result.
- **COM-04** · A default, refresh, failed read or confirmed remount keeps what the same user edited, selected or arranged while it is still valid; a change of owner, session or access clears it as its contract says. Never take back focus the user moved. When the focused element goes away, name where focus goes.
- **COM-05** · always · In what a read shows the user, missing, partial, refused and failed never look like empty or current data.
- **COM-06** · always · Enforce the permission and Scope a read is subject to on each of its paths: list, detail, export, cached replay. Check again after a wait in which they can change.
- **COM-07** · A press or drag has one end path for release, Escape, blur, lost capture, a second button and a replaced owner.
- **COM-08** · A label fits, or says it was cut and offers the full text, unless its owning contract says how else it is drawn.
- **COM-09** · Find a thing you already identified by its ID, not by position, label or "latest".
- **COM-10** · A test asserts the contract someone can observe, and fails when the guarded code is broken. A fix round removes no assertion of a requirement that still holds.
