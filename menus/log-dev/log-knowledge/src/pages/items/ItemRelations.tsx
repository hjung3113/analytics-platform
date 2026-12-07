import { catalogMessages, commonMessages, itemMessages, searchMessages } from '../../messages';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronUp, Pencil, Plus, X } from 'lucide-react';
import { useI18n, useMenuQuery } from '@ap/kernel';
import { Button, RadioGroup, RadioGroupItem, Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue, StatusBadge, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@ap/ui';
import { ITEM_RELATION_LIMITS, modelSpecEndpoint } from '../../endpoints';
import { eventsOf, eventIdentity } from '../spec/specModel';
import { Field } from './ItemFormParts';
import { EventKeyPicker } from './EventKeyPicker';
import { emptyRelation, type RelationRow } from './itemRelationModel';
import { isAnswered } from '@ap/contracts';

function RelationCollapseButton({ label, onCollapse }: { label: string; onCollapse: () => void }) {
  const [open, setOpen] = useState(false);
  return <TooltipProvider delayDuration={0}>
    <Tooltip open={open} disableHoverableContent>
      <TooltipTrigger asChild title={label} aria-describedby={undefined}
        onFocus={event => setOpen(event.currentTarget.matches(':focus-visible'))}
        onBlur={() => setOpen(false)}>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={label} onClick={onCollapse}>
          <ChevronUp className="size-3.5" aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent portal onEscapeKeyDown={() => setOpen(false)}>{label}</TooltipContent>
    </Tooltip>
  </TooltipProvider>;
}

export function RelationEditor({ rows, onChange, options, errors, specReady, disabled = false }: {
  rows: RelationRow[]; onChange: (rows: RelationRow[]) => void; options: string[]; errors: Record<string, string>; specReady: boolean; disabled?: boolean;
}) {
  const { tx } = useI18n();
  const uid = useId(), [expanded, setExpanded] = useState<number | null>(null);
  const root = useRef<HTMLElement>(null), addButton = useRef<HTMLButtonElement>(null);
  const focusRequest = useRef<{ index: number } | 'add' | null>(null);
  useLayoutEffect(() => {
    const request = focusRequest.current;
    if (request === 'add') addButton.current?.focus();
    else if (request) {
      const row = root.current?.querySelector(`[data-relation-index="${request.index}"]`);
      const control = row?.querySelector<HTMLButtonElement>('[data-relation-input]') ?? row?.querySelector<HTMLButtonElement>('[data-relation-edit]') ?? addButton.current;
      control?.focus();
    }
    focusRequest.current = null;
  }, [expanded, rows.length]);
  const patch = (index: number, change: Partial<RelationRow>) => onChange(rows.map((row, at) => at === index ? { ...row, ...change } : row));
  const remove = (index: number) => {
    focusRequest.current = rows.length === 1 ? 'add' : { index: Math.min(index, rows.length - 2) };
    onChange(rows.filter((_, at) => at !== index));
    setExpanded(current => current === null || current === index ? null : current > index ? current - 1 : current);
  };
  return <section ref={root} aria-label={tx(itemMessages.eventRelations)} aria-describedby={errors['relations'] ? `${uid}-relations-error` : undefined} className="grid gap-3 break-keep">
    <h3 className="text-sm font-medium">{tx(itemMessages.eventRelations)}</h3>
    <p className="text-xs text-text-muted">{tx(itemMessages.relationOptional)}</p>
    {rows.map((row, index) => {
      const name = tx(itemMessages.relationNumber(index + 1)), error = errors[`relations.${index}`];
      const collapseLabel = tx(itemMessages.collapseInput);
      const editing = expanded === index || !!error, unknown = specReady ? [...new Set([row.source, row.target].filter(key => key && !options.includes(key)))] : [];
      return <fieldset key={index} data-relation-index={index} aria-label={name} className="min-w-0 rounded-md border border-border-subtle bg-surface-card p-3">
        <legend className="flex items-center gap-2 px-1 text-xs font-semibold text-text-secondary">
          {name}<Button type="button" size="icon-sm" variant="ghost" disabled={disabled} aria-label={`${name} ${tx(itemMessages.remove)}`} onClick={() => remove(index)}><X className="size-3.5" aria-hidden /></Button>
          {editing && <RelationCollapseButton label={collapseLabel} onCollapse={() => { focusRequest.current = { index }; setExpanded(null); }} />}
        </legend>
        {editing ? <div className="grid gap-2">
          <div className="grid grid-cols-2 items-end gap-2"><Field id={`${uid}-${index}-kind`} label={tx(searchMessages.kind)}><Select value={row.kind} disabled={disabled} onValueChange={next => patch(index, { kind: next === 'expected' ? 'expected' : 'observed' })}>
            <SelectTrigger id={`${uid}-${index}-kind`} data-relation-input><SelectValue /></SelectTrigger><SelectContent><SelectGroup><SelectItem value="observed">{tx(itemMessages.observed)}</SelectItem><SelectItem value="expected">{tx(itemMessages.expectedRelation)}</SelectItem></SelectGroup></SelectContent>
          </Select></Field><Field id={`${uid}-${index}-order`} label={tx(searchMessages.order)}><RadioGroup id={`${uid}-${index}-order`} appearance="segmented" aria-label={tx(searchMessages.order)} value={row.predicate} disabled={disabled} onValueChange={next => patch(index, { predicate: next === 'after' ? 'after' : 'before' })}>
            <RadioGroupItem appearance="segmented" value="before">{tx(searchMessages.before)}</RadioGroupItem><RadioGroupItem appearance="segmented" value="after">{tx(searchMessages.after)}</RadioGroupItem>
          </RadioGroup></Field></div>
          {(['source', 'target'] as const).map((side, at) => <Field key={side} id={`${uid}-${index}-${side}`} label={`Event ${at === 0 ? 'A' : 'B'}`}>
            <EventKeyPicker id={`${uid}-${index}-${side}`} value={row[side]} onChange={key => patch(index, { [side]: key })} options={options} disabled={disabled} invalid={!!error} describedBy={error ? `${uid}-${index}-error` : undefined} />
          </Field>)}
        </div> : <div className="flex min-w-0 items-center gap-2"><div className="grid min-w-0 flex-1 gap-1">
          <div><StatusBadge tone={row.kind === 'expected' ? 'warning' : 'neutral'}>{row.kind === 'expected' ? tx(itemMessages.expectedRelation) : tx(itemMessages.observed)}</StatusBadge></div>
          <p className="text-xs text-text-secondary"><span className="t-mono break-all">{row.source || 'Event A'}</span>{tx(itemMessages.relationConnector(row.predicate))}
            <span className="inline-block max-w-full break-all"><span className="t-mono">{row.target || 'Event B'}</span>{tx(itemMessages.relationTargetSuffix)}</span>{tx(itemMessages.relationOrderSuffix(row.predicate))}
          </p>
        </div><Button type="button" data-relation-edit size="icon-sm" variant="ghost" disabled={disabled} aria-label={`${name} ${tx(catalogMessages.edit)}`} aria-expanded={false} onClick={() => { focusRequest.current = { index }; setExpanded(index); }}><Pencil className="size-3.5" aria-hidden /></Button></div>}
        {unknown.length > 0 && <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-text-secondary"><StatusBadge tone="warning">{tx(itemMessages.eventMissing)}</StatusBadge>{unknown.map(key => <span key={key} className="t-mono break-all">{key}</span>)}</p>}
        {error && <p id={`${uid}-${index}-error`} className="mt-2 text-xs text-text-danger-label">{error}</p>}
      </fieldset>;
    })}
    <div className="flex items-center gap-2"><Button ref={addButton} type="button" variant="secondary" size="sm" disabled={disabled || rows.length >= ITEM_RELATION_LIMITS.relations} onClick={() => { focusRequest.current = { index: rows.length }; onChange([...rows, emptyRelation()]); setExpanded(rows.length); }}><Plus className="size-3.5" aria-hidden />{tx(itemMessages.addRelation)}</Button><span className="text-xs text-text-muted">{rows.length}/{ITEM_RELATION_LIMITS.relations}</span></div>
    {errors['relations'] && <p id={`${uid}-relations-error`} className="text-xs text-text-danger-label">{errors['relations']}</p>}
  </section>;
}

export function ItemRelations({ modelId, softwareId, ...props }: Omit<Parameters<typeof RelationEditor>[0], 'options' | 'specReady'> & { modelId: string; softwareId?: string }) {
  const { tx } = useI18n();
  const query = useMenuQuery(modelSpecEndpoint, { modelId, ...(softwareId ? { softwareId } : {}) }, !!modelId);
  const response = query.response, malformed = !!response?.data && (!Array.isArray(response.data.events) || !Array.isArray(response.data.modules));
  const ready = !!response && isAnswered(response.outcome) && !malformed;
  const data = ready ? response?.data : null;
  const options = data ? eventsOf(data).map(eventIdentity) : [];
  return <><RelationEditor {...props} options={options} specReady={ready} />
    {!!modelId && !response && <p role="status" className="text-xs text-text-secondary">{tx(itemMessages.loadingEventKeys)}</p>}
    {response && !ready && <div className="flex items-center gap-2 text-xs text-text-secondary"><span>{tx(itemMessages.eventKeysFailed)}</span><Button type="button" size="sm" variant="ghost" onClick={query.refetch}>{tx(commonMessages.retry)}</Button></div>}
  </>;
}
