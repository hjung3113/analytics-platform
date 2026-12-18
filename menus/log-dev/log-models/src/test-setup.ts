import { configure } from '@testing-library/react';

// The lazily loaded comment editor can take longer than the 1 s default under CI load (#4079).
configure({ asyncUtilTimeout: 3000 });
