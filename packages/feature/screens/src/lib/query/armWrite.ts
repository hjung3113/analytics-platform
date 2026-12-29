/** Build an action only while every read that authorizes it is confirmed. */
export function armWrite<Inputs extends Record<string, unknown>, Write>(
  confirmed: Inputs,
  prepare: (answers: { [Key in keyof Inputs]: Exclude<Inputs[Key], undefined> }) => Write | undefined,
): Write | undefined {
  if (Object.values(confirmed).some((answer) => answer === undefined)) return undefined;
  return prepare(confirmed as { [Key in keyof Inputs]: Exclude<Inputs[Key], undefined> });
}
