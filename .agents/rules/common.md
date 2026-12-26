# Common rules

Given to design, implement, review and verify on every change. At most 10 rules.

- **COM-01** · Retire a late result by its owner and generation. It never replaces a newer one or acts for an owner that ended.
- **COM-02** · An effect survives cleanup and replay. Two calls in one turn both count.
- **COM-03** · A cache key or a skipped update names every input that changes the result.
- **COM-04** · A default, refresh, failed read or remount never drops what the user edited, selected or arranged, and never takes back focus the user moved. When the focused element goes away, name where focus goes.
- **COM-05** · always · Missing, partial, refused and failed never look like empty or current data.
- **COM-06** · always · Apply permission and Scope on every read path: list, detail, export, cached replay. Check again after a wait.
- **COM-07** · A press or drag has one end path for release, Escape, blur, lost capture, a second button and a replaced owner.
- **COM-08** · A label fits, or says it was cut and offers the full text.
- **COM-09** · Find a thing by its ID, not by position, label or "latest".
- **COM-10** · A test asserts what the user sees, and fails when the guarded code is broken. A fix round removes no assertion.
