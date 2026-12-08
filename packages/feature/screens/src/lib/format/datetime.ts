const KOREAN_TIME_ZONE = 'Asia/Seoul';

function formatCalendarDate(date: Date): string {
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: KOREAN_TIME_ZONE,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).format(date);
}

export function formatDateOnly(dateOnly: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) return '—';

  const date = new Date(`${dateOnly}T12:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || !date.toISOString().startsWith(`${dateOnly}T`)) return '—';

  return formatCalendarDate(date);
}
