import { configure } from '@testing-library/react';

// The simulator runs a whole in-process Kinetik server, so on a busy CI runner a
// step can outlast Testing Library's default 1 s wait while it is still loading.
configure({ asyncUtilTimeout: 5_000 });
