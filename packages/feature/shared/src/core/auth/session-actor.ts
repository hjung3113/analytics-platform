/**
 * Optional request header of the feature API: the Actor id of the session the requesting screen belongs to. The server
 * compares it with the Actor of the cookie session and answers a mismatch like any other invalid session.
 */
export const SESSION_ACTOR_HEADER = 'X-AP-Session-Actor';
