import { createContext, type ReactNode } from 'react';

export const SearchInputSizeContext = createContext<'default' | 'toolbar'>('default');

/** Sets the default size of SearchInput in a toolbar slot without adding a DOM wrapper. */
export function ToolbarSearchSizeProvider({ children }: { children: ReactNode }) {
  return <SearchInputSizeContext value="toolbar">{children}</SearchInputSizeContext>;
}
