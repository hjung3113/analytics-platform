import { createContext } from 'react';

/** The page provides this host outside the body covered by the expanded detail slot. */
export const PageHeldStatusContext = createContext<HTMLElement | null>(null);
