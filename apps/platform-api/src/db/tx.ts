// Canonical transaction handle. Service code that performs mutations MUST
// accept `Tx` so it can be invoked inside an open transaction; passing the
// pool-backed `Db` here would silently break read-then-write atomicity
// (a pool-backed handle would let a concurrent writer slip between the read and the write).

import type { Db } from './client.js';

export type DrizzleTx = Parameters<Parameters<Db['transaction']>[0]>[0];

export type Tx = Db | DrizzleTx;
