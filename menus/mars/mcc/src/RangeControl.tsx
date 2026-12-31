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

/**
 * The two times are one entry: leaving either field, or Enter in it, reads both as they are shown, and a range is given only when
 * both make one. A range from anywhere takes the place of what was typed.
 */
function RangeFields({ range, domain, onRange, startField }: {
  range: AxisRange | null;
  domain: readonly [number, number];
  onRange: (range: AxisRange) => void;
  startField: Ref<HTMLInputElement>;
}) {
  const m = useMessages(MCC_MESSAGES);
  const ime = useImeEnterGuard();
  const [from, to] = domain;
  const sample = formatMccRangeInput(from).slice(0, 19);
  const shown = (of: AxisRange | null) => [of ? formatMccRangeInput(of[0]) : '', of ? formatMccRangeInput(of[1]) : ''] as const;
  const fresh = { of: String(range), texts: shown(range), errors: [null, null] as readonly (string | null)[] };
  const [entry, setEntry] = useState(fresh);
  if (entry.of !== fresh.of) setEntry(fresh);

  const commit = (left: 0 | 1) => {
    // An emptied field of a range shows its time again. A time that was not touched keeps the fraction its text does not show.
    const resting = shown(range);
    const texts = entry.texts.map((text, at) => (text.trim() ? text : resting[at === 0 ? 0 : 1]));
    const times = texts.map((text, at) => (range && text === resting[at === 0 ? 0 : 1] ? range[at === 0 ? 0 : 1] : parseMccRangeInput(text)));
    const errors = times.map((time, at) => {
      if (!texts[at]) return null;
      if (time === null) return m('rangeFormatError', { sample });
      return time < from || time > to ? m('rangeOutsideError') : null;
    });
    const [start = null, end = null] = times;
    if (end !== null && !texts[0]) errors[1] ??= m('rangeStartFirstError');
    if (start !== null && end !== null && !errors[0] && !errors[1]) {
      // The range that stands is not typed anew: a link may carry one shorter than a person can type.
      const stands = start === range?.[0] && end === range[1];
      if (end <= start) errors[left] = m(left === 0 ? 'rangeStartAfterEndError' : 'rangeEndBeforeStartError');
      else if (!stands && end - start < LEAST_TYPED_RANGE_MS) errors[left] = m('rangeTooShortError');
      else if (!stands) onRange([start, end]);
    }
    setEntry({ of: fresh.of, texts: [texts[0] ?? '', texts[1] ?? ''], errors });
  };

  return ([0, 1] as const).map(at => (
    <div key={at} className="grid gap-1">
      <Label className="flex items-center">
        <span className="w-10 shrink-0 text-text-secondary">{m(at === 0 ? 'rangeStart' : 'rangeEnd')}</span>
        <Input
          ref={at === 0 ? startField : undefined}
          value={entry.texts[at]}
          placeholder={sample}
          aria-invalid={entry.errors[at] !== null}
          inputSize="toolbar"
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onChange={event => {
            const { value } = event.target;
            setEntry(old => ({ ...old, texts: at === 0 ? [value, old.texts[1]] : [old.texts[0], value] }));
          }}
          onBlur={() => { commit(at); }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !ime.isComposingEnter(event)) {
              event.preventDefault();
              commit(at);
            }
          }}
        />
      </Label>
      {entry.errors[at] && <p role="alert" className="pl-10 text-text-danger-label">{entry.errors[at]}</p>}
    </div>
  ));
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
  const startField = useRef<HTMLInputElement>(null);
  const [from, to] = domain;
  const periodLength = to - from;
  const quickHours = QUICK_HOURS.filter(hours => hours * HOUR_MS <= periodLength);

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
          <RangeFields range={range} domain={domain} startField={startField} onRange={next => { onRange(next, true); }} />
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
