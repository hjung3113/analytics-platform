import type { Decided } from './use-read';

/** Build an action only while every read that authorizes it is confirmed. */
export function armWrite<Inputs extends Record<string, Decided<unknown> | undefined>, Write>(
  confirmed: Inputs,
  prepare: (answers: { [Key in keyof Inputs]: NonNullable<Inputs[Key]>['value'] }) => Write | undefined,
): Write | undefined {
  if (Object.values(confirmed).some((answer) => answer === undefined)) return undefined;
  const answers = Object.fromEntries(Object.entries(confirmed).map(([key, answer]) => [key, answer?.value]));
  return prepare(answers as { [Key in keyof Inputs]: NonNullable<Inputs[Key]>['value'] });
}
