import { proofB } from './cycle-proof-b';

export const proofA = (): number => proofB() + 1;
