/**
 * Carries the id of one login attempt in `return_to`, so the host restores only the conditions that login saved (contract §6.4, #3389).
 * The host removes it before the router reads the address; menus may not declare or write it.
 */
export const LOGIN_ATTEMPT_KEY = 'loginAttempt';
