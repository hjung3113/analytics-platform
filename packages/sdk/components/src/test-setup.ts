import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// The first test of a file waits for a lazy chunk (dock, chart or table engine) and passes testing-library's 1 s default under CI load, like the
// shell (#783) and `@ap/ui`. Below the 5 s limit of a test, so a screen that never comes still fails with the message of its own wait.
configure({ asyncUtilTimeout: 3000 });

// Vitest 4+ jsdom gives each file one working Web Storage that persists across its tests; a test that calls setLang('en')
// would leak English into the next one (#3030). Start every test from empty storage. `@vitest-environment node` files have none.
afterEach(() => {
  if (typeof window === 'undefined') return;
  window.localStorage.clear();
  window.sessionStorage.clear();
});
