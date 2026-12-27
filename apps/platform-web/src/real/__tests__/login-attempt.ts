import { LOGIN_RETURN_KEY } from '../login-return';

/** The login address for a return record saved in this tab: the path with the record's own attempt id (#3389). */
export function savedLoginHref(path: string): string {
  const { attempt } = JSON.parse(sessionStorage.getItem(LOGIN_RETURN_KEY) ?? '{}') as { attempt?: string };
  if (attempt === undefined || !/^[0-9a-f-]{36}$/.test(attempt)) throw new Error(`Unexpected attempt id ${attempt}`);
  return `/auth/login?return_to=${encodeURIComponent(`${path}?loginAttempt=${attempt}`)}`;
}
