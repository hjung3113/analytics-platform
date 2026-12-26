import { sql } from 'drizzle-orm';
import type { Tx } from '../../db/tx.js';
import { UUID_PATTERN } from '../../lib/input/fields.js';

export function loginId(email: string): string {
  return email.split('@', 1)[0] ?? email;
}

export function loginComparisonKey(email: string): string {
  return loginId(email).toLowerCase();
}

type PersonDisplay = { displayName: string; displayNameIsLogin?: true; disambiguation?: string };

const emailShape = '^[^[:space:]@]+@[^[:space:]@]+$';
// ECMAScript trim characters, shared in effect with the label renderer.
const nameWhitespace = '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

/** The caller has already authorized the displayed IDs. Scope candidates and peers before comparing names. */
export async function projectInternalPeople(tx: Tx, workspaceId: string, ids: readonly string[]) {
  const projected = new Map<string, PersonDisplay>();
  if (ids.length === 0) return projected;

  // Displayed people and peers use one snapshot, including the exact projected names.
  const result = await tx.execute<{ id: string; display_name: string; email: string | null; displayed: boolean; display_name_is_login: boolean }>(sql`
    WITH directory AS (
      SELECT id, display_name, btrim(display_name, ${nameWhitespace}) AS trimmed_name,
        CASE WHEN email ~ ${emailShape} AND split_part(email, '@', 1) !~* ${UUID_PATTERN.source}
          THEN email END AS email
      FROM core.actors
      WHERE workspace_id = ${workspaceId}::uuid AND actor_type = 'internal_member'
    ), display_candidates AS (
      SELECT id, email, display_name, id = ANY(${sql.param([...new Set(ids)])}::uuid[]) AS displayed,
        CASE WHEN email IS NOT NULL
            AND (trimmed_name = '' OR trimmed_name ~ ${emailShape})
          THEN split_part(email, '@', 1) END AS verified_login
      FROM directory
    ), people AS (
      SELECT id, email, displayed, coalesce(verified_login, display_name) AS display_name,
        verified_login IS NOT NULL AS display_name_is_login
      FROM display_candidates
    )
    SELECT id, email, displayed, display_name, display_name_is_login FROM people
    WHERE display_name IN (SELECT display_name FROM people WHERE displayed)
  `);

  const names = new Map<string, { count: number; logins: Map<string, number> }>();
  for (const person of result.rows) {
    let peers = names.get(person.display_name);
    if (!peers) {
      peers = { count: 0, logins: new Map() };
      names.set(person.display_name, peers);
    }
    peers.count++;
    if (person.email !== null) {
      const key = loginComparisonKey(person.email);
      peers.logins.set(key, (peers.logins.get(key) ?? 0) + 1);
    }
  }
  for (const { id, display_name: displayName, email, displayed, display_name_is_login: displayNameIsLogin } of result.rows) {
    if (!displayed) continue;
    const person: PersonDisplay = { displayName, ...(displayNameIsLogin && { displayNameIsLogin: true }) };
    const peers = names.get(displayName);
    if (email !== null && peers && peers.count > 1) {
      const sharedLogin = (peers.logins.get(loginComparisonKey(email)) ?? 0) > 1;
      person.disambiguation = sharedLogin ? email : loginId(email);
    }
    projected.set(id, person);
  }
  return projected;
}
