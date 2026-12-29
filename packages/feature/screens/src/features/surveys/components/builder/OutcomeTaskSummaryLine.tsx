export function OutcomeTaskSummaryLine({ label, muted = false }: { label: string; muted?: boolean }) {
  return (
    <p
      className={`truncate leading-5 ${muted ? 'text-xs text-text-muted' : 'text-sm text-text-secondary'}`}
      title={label}
    >
      {label}
    </p>
  );
}
