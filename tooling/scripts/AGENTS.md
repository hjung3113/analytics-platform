# tooling/scripts/ — repository scripts

Shared tooling rules are in [`tooling/AGENTS.md`](../AGENTS.md). Each script's own rules live in the section that names it.

## `test-count.mjs` (CI step `Check test count ratchet`)

Counts test declaration sites in every tracked JS/TS file and fails a PR whose package grew without a `Test-Budget-Raise:` line. A raise is a line with no leading whitespace (an optional `- ` or `* ` bullet allowed) starting with `Test-Budget-Raise: <package>: <reason>` and a non-empty reason; Markdown is not interpreted, so a single-line `<!-- … -->` template comment does not count while lines inside multi-line comments or fenced examples do. The grammar below is the contract: the counter counts exactly these forms.

Runner names: `it`, `test`, and names matching `^(it|test)[A-Z]\w*$` (`itVerified`). Modifier chains are read as written (`.only`, `.concurrent`, `.each`, `.skipIf`, tagged tables).

1. A call of `it`/`test` through `.only`, `.concurrent`, `.sequential`, `.fails`, `.shuffle`, `.skipIf()`, `.runIf()`, `.each()`, `.for()`, `.todo` or a tagged table is one site, whatever its arguments: an inline body, a named body, options, or an anonymous `test(fn)`. The head of a chain alone (`it.each(rows)`, `it.skipIf(cond)`, ``it.each`a` ``) is not a call and counts zero.
2. A call of an `itX`/`testX` name is one site when its first argument is a string or template literal and a later argument is not a literal (literal: string, template, number, boolean, null, object, array). Every other call of such a name is an ordinary helper (`testView(scope, …)`) and counts zero. A suffixed runner whose title is computed (`itBuilt(makeTitle(), () => {})`) is therefore not seen.
3. A `.skip`, `.fixme` or `.fail` call is one site when the first argument is not a function and a later argument is an inline function, or when the call has a single string or template literal argument; every other call counts zero. Write an unconditional runtime annotation with a reason as `test.skip(true, reason)`, because the one-string form counts as a registration.
4. A `node:test` subtest is `<identifier>.test(…)` with at least two arguments, a first argument that is not a function, and either a later argument that is an inline function or a first argument that is a string or template literal and a later argument that is not a literal: one site. `await t.test(name, () => {})` counts; `regex.test(value)` does not. A `.skip`/`.fixme`/`.fail` on a subtest follows rule 3.
5. A helper's declarations count once, where they are written; a table (`it.each(rows)("title", fn)`) counts once. Hooks, `describe`, `step`, `extend` and `mergeTests` count zero.

No scope or import resolution is performed. The gate does not see `it`/`test` renamed to a name outside the pattern, a runner reached through a name the grammar does not accept, a modifier chain whose receiver is a conditional expression, a `.skip`/`.fixme`/`.fail` registration whose body is not inline, reflection, or generated code, and it does not count executed cases (a table is one site). Check: `tooling/scripts/test-count.test.mjs`.
