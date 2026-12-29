// `pg_locks` and `pg_stat_activity` list every database of the server. Test files run in parallel on clones of one
// template (#4451), which share workspace ids (so advisory keys match) and table OIDs, so a wait condition that reads the
// views directly can be met by another file's waiter and open its barrier too early.

/**
 * `pg_locks` limited to sessions of the current database, as a FROM item. It filters by session, not by
 * `pg_locks.database`: that column is null for a transaction-id lock, which is how a row lock wait shows.
 */
export const LOCKS_IN_THIS_DATABASE = `(select l.* from pg_locks l join pg_stat_activity s on s.pid = l.pid where s.datname = current_database())`;
