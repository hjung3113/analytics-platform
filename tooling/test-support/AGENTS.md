# tooling/test-support/ — shared files a package's tests and configs read

`vitest-projects.mjs` splits a jsdom-default package's Vitest suite; `node-project-setup.mjs` runs first in the split `node` project. Shared tooling rules are in [`tooling/AGENTS.md`](../AGENTS.md).

## vitest-projects.mjs & node-project-setup.mjs (#4451)

- A DOM-free test file is named `*.node.test.ts(x)`: the project is chosen by name, not a list, so a delete or rename cannot leave a stale entry; a new test is otherwise `jsdom`.
- `splitNodeAndJsdomProjects({ nodeIsolate, nodeSetupFiles, include, exclude, jsdom, node })`: `node` takes `**/*.node.test.{ts,tsx}` (package `include` mapped with `.node.`, so a narrower include gains no file), `jsdom` the rest.
- Runtime trap: `node-project-setup.mjs` is always the first setup file of the `node` project. A read of `window`, `document`, `localStorage`, `sessionStorage`, `matchMedia`, `HTMLElement`, `Element`, `Node`, `requestAnimationFrame`, `ResizeObserver` or `MutationObserver` from workspace source (the test or the code under it, any access form) throws and names the file and line. It does not guess from the test file's text: a node-project test passes only if nothing it runs checks for a browser.
- When the trap throws: the file uses the browser. Rename it back to `.test.ts` (jsdom); never stub the global, edit the test around the read, or weaken the trap. A library's own check (`node_modules`, outside the repository) still reads `undefined`.
- `nodeIsolate: false` shares a worker across `node` files; the trap is re-installed per file. Enable it only after three shuffled runs (`--sequence.shuffle --sequence.seed=...`) pass. `nodeSetupFiles` run after the trap.
- `tooling/eslint/src/relative-escape.js` allows `vitest.config.*` files to import `vitest-projects.mjs`. Any package using it must hash `tooling/test-support/vitest-projects.mjs` and `node-project-setup.mjs` in its Turbo `test` inputs and `vitest-projects.d.mts` in `typecheck` (root `tasks.*` and the package overrides in `turbo.json`); `check-turbo-cross-reads.mjs` fails otherwise.
- Trap self-test, in the `ci.yml` static step: `node --test tooling/test-support/node-project-setup.test.mjs` (a fixture under the real setup file in a child process).
