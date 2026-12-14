import type { PersonNotation } from './people';

export function PersonNotationText({ notation }: { notation: PersonNotation }) {
  const [primary, muted] = notation.parts;
  return <>
    <span className="min-w-0 wrap-anywhere">{primary}</span>
    {muted !== undefined && <span className="min-w-0 wrap-anywhere text-xs text-text-secondary">{muted}</span>}
  </>;
}
