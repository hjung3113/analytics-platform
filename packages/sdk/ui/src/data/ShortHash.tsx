import { Check, CircleAlert, Copy } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '../components/shadcn/button.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../components/shadcn/tooltip.js';
import { cn } from '../utils/cn.js';
import { copyText } from '../utils/copyText.js';

const DEFAULT_PREFIX_LENGTH = 8;
/** How long the copied or failed feedback stays before the control returns to idle. */
const FEEDBACK_MS = 2000;
const messages = {
  ko: { copy: '복사', copied: '복사했습니다', failed: '복사하지 못했습니다' },
  en: { copy: 'Copy', copied: 'Copied', failed: 'Could not copy' },
};

export interface ShortHashProps {
  value: string;
  prefixLength?: number;
  lang?: 'ko' | 'en';
}

type CopyState = 'idle' | 'copying' | 'copied' | 'failed';

/** A compact original-value copy control for table cells and other inline displays. */
export function ShortHash({ value, prefixLength = DEFAULT_PREFIX_LENGTH, lang = 'ko' }: ShortHashProps) {
  const length = Number.isSafeInteger(prefixLength) && prefixLength > 0 ? prefixLength : DEFAULT_PREFIX_LENGTH;
  const short = Array.from(value).slice(0, length).join('');
  return <HashCopyControl key={value} value={value} short={short} text={messages[lang]} />;
}

function HashCopyControl({ value, short, text }: { value: string; short: string; text: typeof messages.ko }) {
  const [state, setState] = useState<CopyState>('idle');
  const descriptionId = useId();
  const truncated = short !== value;
  const copying = state === 'copying';
  const Icon = { idle: Copy, copying: Copy, copied: Check, failed: CircleAlert }[state];
  useEffect(() => {
    if (state !== 'copied' && state !== 'failed') return;
    const timer = setTimeout(() => setState('idle'), FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const notice = state === 'copied' || state === 'failed' ? text[state] : '';
  const button = (
    <Button type="button" variant="ghost" size="toolbar" aria-disabled={copying || undefined}
      aria-describedby={truncated ? descriptionId : undefined}
      onClick={async event => {
        event.stopPropagation();
        if (copying) return;
        setState('copying');
        setState(await copyText(value) ? 'copied' : 'failed');
      }}>
      <span className="sr-only">{text.copy}</span>{' '}
      <code className="t-mono font-mono">{short}</code>
      <Icon className={cn('size-4', state === 'failed' && 'text-text-danger-label')} aria-hidden />
    </Button>
  );

  return (
    <span className="inline-flex whitespace-nowrap">
      {truncated ? (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent portal size="sm" className="max-w-72 whitespace-normal wrap-anywhere t-mono font-mono">{value}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : button}
      {truncated ? <span id={descriptionId} hidden>{value}</span> : null}
      <span role="status" className="sr-only">{notice}</span>
    </span>
  );
}
