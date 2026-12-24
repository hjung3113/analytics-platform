import { useCallback } from 'react';
import { useHostPlatformSelector, useReadHostPlatform, type HostPlatform } from '@ap/kernel/host';

/** The person in one deployment: whose the live tabs are, and with them every action on them. */
const personOf = ({ location, user }: Pick<HostPlatform, 'location' | 'user'>) => `${location.absoluteUrl('/')} ${user.id}`;
export const useTabsOwner = () => useHostPlatformSelector(personOf);

/**
 * For an action that runs later than it was asked for: once a menu is gone, code has come or an undo is pressed. It belongs to the person who asked,
 * so it does nothing, and says so with false, once another one is signed in. Its grants are read as it runs, like those of any write.
 */
export function useForPerson(): <A extends unknown[]>(action: (...args: A) => void) => (...args: A) => boolean {
  const read = useReadHostPlatform();
  return useCallback(action => {
    const asked = personOf(read());
    return (...args) => {
      if (personOf(read()) !== asked) return false;
      action(...args);
      return true;
    };
  }, [read]);
}
