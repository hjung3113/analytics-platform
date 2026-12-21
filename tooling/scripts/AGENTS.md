# tooling/scripts/ — repository scripts

Shared tooling rules are in [`tooling/AGENTS.md`](../AGENTS.md). Each script's own rules live in the section that names it.

## `test-count.mjs` (CI step `Check test count ratchet`)

Counts test declaration sites in every tracked JS/TS file and fails a PR whose package grew without a `Test-Budget-Raise:` line. The grammar below is the contract: the counter counts exactly these forms and fails with `file:line` on a form it cannot place.

Runner names: `it`, `test`, and names matching `^(it|test)[A-Z]\w*$` (`itVerified`). Modifier chains are read as written (`.only`, `.concurrent`, `.each`, `.skipIf`, tagged tables).

1. A call of `it`/`test` through `.only`, `.concurrent`, `.sequential`, `.fails`, `.shuffle`, `.skipIf()`, `.runIf()`, `.each()`, `.for()`, `.todo` or a tagged table is one site, whatever its arguments: an inline body, a named body, options, or an anonymous `test(fn)`. The head of a chain alone (`it.each(rows)`, `it.skipIf(cond)`, ``it.each`a` ``) is not a call and counts zero.
2. A call of an `itX`/`testX` name is one site when its first argument is a string or template literal and a later argument is not a literal (literal: string, template, number, boolean, null, object, array). Every other call of such a name is an ordinary helper (`testView(scope, …)`) and counts zero. A suffixed runner whose title is computed (`itBuilt(makeTitle(), () => {})`) is therefore not seen.
3. `.skip`, `.fixme` and `.fail` are both a registration and a runtime annotation.
   - Registration, one site: the first argument is not a function and a later argument is an inline function; or the call has a single string or template literal argument.
   - Annotation, zero: no arguments; the first argument is a function; or the first argument is not a string or template literal and every later argument is a string or template literal.
   - Anything else is a violation reported at `file:line` with both spellings: `<runner>.<mod>("title", () => {})` or `<runner>.<mod>("title")` to register, `<runner>.<mod>()`, `<runner>.<mod>(() => {})` or `<runner>.<mod>(condition, "reason")` to annotate.
4. A `node:test` subtest is `<identifier>.test(…)` inside a test body, with at least two arguments, a first argument that is not a function, and either a later argument that is an inline function or a first argument that is a string or template literal and a later argument that is not a literal: one site. `await t.test(name, () => {})` counts; `regex.test(value)` does not. A `.skip`/`.fixme`/`.fail` on a subtest follows rule 3.
5. A helper's declarations count once, where they are written; a table (`it.each(rows)("title", fn)`) counts once. Hooks, `describe`, `step`, `extend` and `mergeTests` count zero.
6. Renaming `it`/`test` to a name outside the pattern, when that binding is called or exported, is a violation at `file:line`.

No scope or import resolution is performed. The gate does not see a runner reached through a name the grammar does not accept, reflection, or generated code, and it does not count executed cases (a table is one site). Check: `tooling/scripts/test-count.test.mjs`.
