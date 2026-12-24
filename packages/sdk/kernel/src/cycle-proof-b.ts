import { proofA } from './cycle-proof-a';

export const proofB = (): number => (Math.random() > 2 ? proofA() : 0);
