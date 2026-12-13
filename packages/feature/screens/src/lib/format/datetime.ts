export function formatDateOnly(dateOnly: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) return '—';

  const date = new Date(`${dateOnly}T12:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || !date.toISOString().startsWith(`${dateOnly}T`)) return '—';

  const [year, month, day] = dateOnly.split('-');
  return `${Number(year)}. ${Number(month)}. ${Number(day)}.`;
}
