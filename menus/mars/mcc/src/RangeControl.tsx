import { useRef, useState, type Ref } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { formatPeriodLength } from '@ap/contracts';
import type { AxisRange } from '@ap/components';
import { useI18n, useMessages } from '@ap/kernel';
import { Button, Input, Label, Popover, PopoverContent, PopoverTrigger, useImeEnterGuard } from '@ap/ui';
import { MCC_MESSAGES } from './messages';
import { formatMccRangeInput, parseMccRangeInput } from './range';

const HOUR_MS = 3_600_000;
const LEAST_TYPED_RANGE_MS = 1_000;
const QUICK_HOURS = [1, 4] as const;

function TimeField({
  label,
  value,
  sample,
  fits,
  onTime,
  onEmpty,
  field,
}: {
  label: string;
  value: number | null;
  sample: string;
  fits: (time: number) => string | null;
  onTime: (time: number) => void;
  /** Without it an emptied field shows its time again. */
  onEmpty?: () => void;
  field?: Ref<HTMLInputElement>;
}) {
  const m = useMessages(MCC_MESSAGES);
  const formatted = value === null ? '' : formatMccRangeInput(value);
  const [text, setText] = useState(formatted);
  const [sourceValue, setSourceValue] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const ime = useImeEnterGuard();

  if (sourceValue !== value) {
    setSourceValue(value);
    setText(formatted);
    setError(null);
  }

  const commit = () => {
    if (!text.trim()) {
      setError(null);
      setText(formatted);
      onEmpty?.();
      return;
    }
    if (value !== null && text === formatted) {
      setError(null);
      return;
    }
    const time = parseMccRangeInput(text);
    const problem = time === null ? m('rangeFormatError', { sample }) : fits(time);
    setError(problem);
    if (time !== null && !problem) onTime(time);
  };

  return (
    <div className="grid gap-1">
      <Label className="flex items-center">
        <span className="w-10 shrink-0 text-text-secondary">{label}</span>
        <Input
          ref={field}
          value={text}
          placeholder={sample}
          aria-invalid={error !== null}
          inputSize="toolbar"
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onChange={event => { setText(event.target.value); }}
          onBlur={commit}
          onKeyDown={event => {
            if (event.key === 'Enter' && !ime.isComposingEnter(event)) {
              event.preventDefault();
              commit();
            }
          }}
        />
      </Label>
      {error && <p role="alert" className="pl-10 text-text-danger-label">{error}</p>}
    </div>
  );
}

export function RangeControl({
  range,
  domain,
  onRange,
}: {
  range: AxisRange | null;
  domain: readonly [number, number];
  onRange: (range: AxisRange | null, show?: boolean) => void;
}) {
  const m = useMessages(MCC_MESSAGES);
  const { lang } = useI18n();
  const [open, setOpen] = useState(false);
  const [draftStart, setDraftStart] = useState<number | null>(null);
  const startField = useRef<HTMLInputElement>(null);
  // A range from anywhere takes the place of a start that waits for its end.
  if (range && draftStart !== null) setDraftStart(null);
  const [from, to] = domain;
  const periodLength = to - from;
  const start = range?.[0] ?? draftStart;
  const sample = formatMccRangeInput(from).slice(0, 19);
  const quickHours = QUICK_HOURS.filter(hours => hours * HOUR_MS <= periodLength);

  const inside = (time: number) => (time < from || time > to ? m('rangeOutsideError') : null);
  const accessibleName = range
    ? m('rangeSet', { from: formatMccRangeInput(range[0]), to: formatMccRangeInput(range[1]) })
    : undefined;
  const durationLabel = range ? formatPeriodLength({ seconds: (range[1] - range[0]) / 1_000 }, lang) : null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="toolbar"
          variant="toggle"
          aria-pressed={open || range !== null}
          aria-label={accessibleName}
        >
          <SlidersHorizontal className="size-3.5" aria-hidden />
          <span>{m('range')}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={m('range')} padding="compact" className="w-72">
        <div className="grid gap-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">
              {m('range')}
              {durationLabel && <span className="font-normal text-text-secondary"> · {durationLabel}</span>}
            </span>
            {range && (
              <Button
                type="button"
                size="toolbar"
                variant="ghost"
                onClick={() => {
                  // This button goes away with the range.
                  startField.current?.focus();
                  onRange(null);
                }}
              >
                {m('rangeClear')}
              </Button>
            )}
          </div>
          <TimeField
            field={startField}
            label={m('rangeStart')}
            value={start}
            sample={sample}
            fits={time => inside(time) ?? (range && time > range[1] - LEAST_TYPED_RANGE_MS ? m('rangeStartAfterEndError') : null)}
            onTime={time => {
              if (range) onRange([time, range[1]], true);
              else setDraftStart(time);
            }}
            onEmpty={range ? undefined : () => setDraftStart(null)}
          />
          <TimeField
            label={m('rangeEnd')}
            value={range?.[1] ?? null}
            sample={sample}
            fits={time =>
              inside(time) ??
              (start === null
                ? m('rangeStartFirstError')
                : time < start + LEAST_TYPED_RANGE_MS
                  ? m('rangeEndBeforeStartError')
                  : null)
            }
            onTime={time => {
              if (start !== null) onRange([start, time], true);
            }}
          />
          {quickHours.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {quickHours.map(hours => (
                <Button
                  key={hours}
                  type="button"
                  size="toolbar"
                  variant="secondary"
                  onClick={() => {
                    onRange([to - hours * HOUR_MS, to], true);
                  }}
                >
                  {m(hours === 1 ? 'rangeLastOneHour' : 'rangeLastHours', { hours })}
                </Button>
              ))}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
