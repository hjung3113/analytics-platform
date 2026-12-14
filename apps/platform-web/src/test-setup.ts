import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// Cold lazy-screen and multi-hop query renders in jsdom can exceed the 1 s default under CI load (#4032).
configure({ asyncUtilTimeout: 3000 });
