import { configure } from '@testing-library/react';

// RegistrationPage's chained writes and re-reads can take longer than the 1 s default under CPU load (#4079).
// Not for lazy code: load that in `beforeAll`, as `loadCommentEditor` does.
configure({ asyncUtilTimeout: 3000 });
