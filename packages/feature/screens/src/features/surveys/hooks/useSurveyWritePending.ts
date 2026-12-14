import { useState } from 'react';

export type StartSurveyWrite = () => () => void;

/** The editor's own write keeps it mounted while ordinary reads update its inputs. */
export function useSurveyWritePending(identity: string | null, unavailable: boolean) {
  const [pending, setPending] = useState<{ identity: string | null; token: symbol } | null>(null);
  const current = pending && pending.identity === identity && !unavailable ? pending : null;
  if (pending !== current) setPending(null);

  const startWrite: StartSurveyWrite = () => {
    const token = Symbol();
    setPending({ identity, token });
    return () => setPending((active) => active?.token === token ? null : active);
  };

  return { writePending: current !== null, startWrite };
}
