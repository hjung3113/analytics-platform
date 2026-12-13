const MOTION_PREFERENCES = ['follow', 'on', 'reduce'] as const;

/** Personal motion settings, shared by browser storage and account preference import. */
export type MotionPreference = (typeof MOTION_PREFERENCES)[number];

export const MOTION_PREFERENCE_STORAGE_KEY = 'platform:motion';

export function parseMotionPreference(value: unknown): MotionPreference | undefined {
  return MOTION_PREFERENCES.find(preference => preference === value);
}
