import { useId, useRef, useState, type RefObject } from 'react';
import type { Result, SavedViewContext, SavedViewKind } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import { Button, Checkbox, FormSurfaceHost, FormSurfaceSubmit, useFormSurface, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label, RadioGroup, RadioGroupItem } from '@ap/ui';
import { SAVED_VIEW_MESSAGES } from './text';
import { failureText, panelBadgeText, summarizeContext } from './text';
import { VisibilityOptionsPicker, type VisibilityOption } from './VisibilityOptionsPicker';
import { SaveBlockNotice, type SaveBlock } from './SaveBlockNotice';

/** What this dialog saves: views only. Custom groups (`custom-group`) are saved from the target dialog (ADR-0164). */
type ViewUnit = Exclude<SavedViewKind, 'custom-group'>;
export type SaveViewSubmit = { mode: 'new' | 'update'; unit: ViewUnit; name: string; visibility: string; myMenu?: true };
export type SaveViewDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Units the caller can save in; a single unit hides the choice. */
  units: readonly ViewUnit[];
  /** Present when the current view can be updated; enables the `update` mode. */
  updatable?: { name: string; unit?: ViewUnit };
  initialMode?: 'new' | 'update';
  initialName?: string;
  /** The host store can list My Menus entries. */
  showMyMenus?: boolean;
  /** The applied conditions that will be saved. */
  context: SavedViewContext;
  /** A query draft exists: only the applied conditions are saved. */
  hasDraft?: boolean;
  /** Read-only summary of the panels the view carries and the values left out of it. */
  panels?: { count: number; excluded?: readonly string[] };
  /** Audience choices for a new view (first is the default); chosen only by the final save. */
  visibilityOptions?: readonly VisibilityOption[];
  /** Where focus goes when the dialog closes (e.g. the save menu button). Without it, the element focused when the dialog opened is used if it is still on the page. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  saveBlock?: SaveBlock;
  newMenuViewBlock?: SaveBlock;
  onSubmit: (input: SaveViewSubmit) => Promise<Result<unknown>>;
};

export function SaveViewDialog(props: SaveViewDialogProps) {
  const { lang } = useI18n();
  const opener = useRef<HTMLElement | null>(null);
  return props.open ? <FormSurfaceHost lang={lang}><DialogBody {...props} lang={lang} opener={opener} /></FormSurfaceHost> : null;
}

function DialogBody({ units, updatable, initialMode, initialName = '', showMyMenus, context, hasDraft, panels, visibilityOptions = [], onSubmit, onOpenChange, returnFocusRef, saveBlock, newMenuViewBlock, lang, opener }: SaveViewDialogProps & { lang: 'ko' | 'en'; opener: RefObject<HTMLElement | null> }) {
  const { t, tx } = useI18n();
  const m = useMessages(SAVED_VIEW_MESSAGES);
  const [defaults] = useState(() => ({
    mode: updatable && initialMode !== 'new' ? 'update' as const : 'new' as const,
    unit: units[0] ?? 'menu-view',
    name: initialName,
    visibility: visibilityOptions[0]?.value ?? '',
    myMenu: true,
  }));
  const [mode, setMode] = useState(defaults.mode);
  const [unit, setUnit] = useState(defaults.unit);
  const [name, setName] = useState(defaults.name);
  const [visibility, setVisibility] = useState(defaults.visibility);
  const [myMenu, setMyMenu] = useState(defaults.myMenu);
  const myMenuId = useId();
  const saveBlockId = useId();
  const [failure, setFailure] = useState<string | null>(null);
  const updating = mode === 'update';
  const nameMissing = !updating && name.trim() === '';
  const summary = summarizeContext(context, lang);
  const savedUnit = updating ? updatable?.unit ?? unit : unit;
  const withPanels = savedUnit === 'menu-view';
  const offerMyMenu = showMyMenus && !updating && withPanels;

  const values = { mode, unit, name, visibility, myMenu };
  const close = () => onOpenChange(false);
  const activeBlock = saveBlock ?? (!updating && unit === 'menu-view' ? newMenuViewBlock : undefined);
  let disabledReason: string | { describedBy: string } | undefined;
  if (activeBlock) disabledReason = { describedBy: saveBlockId };
  else if (nameMissing) disabledReason = m('svNameRequired');
  const surface = useFormSurface({
    modal: true,
    onClose: close,
    values,
    defaults,
    disabledReason,
    validate: () => nameMissing ? { name: m('svNameRequired') } : {},
    onSubmitAttempt: () => setFailure(null),
    onSubmit: async () => {
      try {
        const result = await onSubmit({ mode, unit, name: updating ? updatable?.name ?? name : name.trim(), visibility, ...(offerMyMenu && myMenu ? { myMenu: true } : {}) });
        if (result.ok) {
          surface.markSaved();
          close();
        } else if (updating && result.reason === 'conflict') {
          setFailure(m('svFailureOverwriteConflict') + (result.detail ? ` (${result.detail})` : ''));
        } else if (result.detail && 'code' in result && (result.code === 'save-unknown' || result.code === 'gone' || (updating && result.code === 'list-unread'))) {
          setFailure(result.detail);
        } else setFailure(failureText(result, tx) + (result.detail ? ` (${result.detail})` : ''));
      } catch {
        setFailure(m('svFailureUnavailable'));
      }
    },
  });

  return (
    <Dialog open onOpenChange={surface.onOpenChange}>
      <DialogContent
        closeLabel={t('close')}
        onOpenAutoFocus={event => {
          opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          surface.onOpenAutoFocus(event);
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          const back = returnFocusRef?.current ?? opener.current;
          if (back?.isConnected) back.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{m(updating ? 'svDialogUpdateTitle' : 'svDialogTitle')}</DialogTitle>
          <DialogDescription className="sr-only">{m('svDialogTitle')}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3 break-keep text-sm" {...surface.formProps}>
          {hasDraft && <p role="note" className="text-xs text-text-secondary">{m('svDraftNotice')}</p>}
          {updatable && (
            <fieldset className="space-y-1">
              <legend className="text-xs text-text-secondary">{m('svMode')}</legend>
              <RadioGroup disabled={surface.pending} value={mode} onValueChange={value => setMode(value as 'new' | 'update')}>
                <div className="flex items-center gap-2"><RadioGroupItem id="save-mode-update" value="update" /><Label htmlFor="save-mode-update">{m('svModeUpdate')}: {updatable.name}</Label></div>
                <div className="flex items-center gap-2"><RadioGroupItem id="save-mode-new" value="new" /><Label htmlFor="save-mode-new">{m('svModeNew')}</Label></div>
              </RadioGroup>
            </fieldset>
          )}
          {!updating && units.length > 1 && (
            <fieldset className="space-y-1">
              <legend className="text-xs text-text-secondary">{m('svUnit')}</legend>
              <RadioGroup disabled={surface.pending} value={unit} onValueChange={value => setUnit(value as ViewUnit)}>
                {units.map(u => <div key={u} className="flex items-center gap-2"><RadioGroupItem id={`save-unit-${u}`} value={u} /><Label htmlFor={`save-unit-${u}`}>{m(u === 'menu-view' ? 'svUnitMenuView' : 'svUnitConditionSet')}</Label></div>)}
              </RadioGroup>
            </fieldset>
          )}
          {!updating && (
            <div className="space-y-1">
              <Label htmlFor="save-view-name">{m('svName')}</Label>
              <Input id="save-view-name" value={name} readOnly={surface.pending} aria-invalid={surface.errors.name ? true : undefined} aria-describedby={surface.errors.name ? 'save-view-name-error' : undefined} onChange={event => { setName(event.target.value); surface.clearError('name'); }} />
              {surface.errors.name && <p id="save-view-name-error" role="alert" className="text-xs text-text-danger-label">{surface.errors.name}</p>}
            </div>
          )}
          {offerMyMenu && (
            <div className="space-y-0.5">
              <div className="flex items-center gap-2"><Checkbox disabled={surface.pending} id={myMenuId} aria-describedby={`${myMenuId}-hint`} checked={myMenu} onCheckedChange={value => setMyMenu(value === true)} /><Label htmlFor={myMenuId}>{m('svAddToMyMenus')}</Label></div>
              <p id={`${myMenuId}-hint`} className="break-keep pl-6 text-caption text-text-muted">{m('svMyMenusHint')}</p>
            </div>
          )}
          {!updating && visibilityOptions.length > 0 && (
            <VisibilityOptionsPicker label={`${m('svVisibility')} · ${m('svVisibilityHint')}`} value={visibility} onChange={setVisibility} options={visibilityOptions} disabled={surface.pending} />
          )}
          <section aria-label={m('svIncludes')} className="space-y-1 text-xs">
            <h3 className="text-text-secondary">{m('svIncludes')}</h3>
            <ul className="list-disc pl-4">
              {summary.length ? summary.map(line => <li key={line}>{line}</li>) : <li>{m('svNoContent')}</li>}
              {withPanels && panels && panels.count > 0 && <li>{m('svPanelsHeading')}: {panelBadgeText(panels.count, lang)}</li>}
              {withPanels && panels?.excluded?.length ? <li>{m('svExcludedHeading')}: {panels.excluded.join(', ')}</li> : null}
            </ul>
          </section>
          {failure && <p role="alert" className="text-xs text-text-danger-label">{failure}</p>}
          {activeBlock && <SaveBlockNotice id={saveBlockId} block={activeBlock} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => surface.requestExit()}>{t('cancel')}</Button>
            <FormSurfaceSubmit {...surface.submitProps}>{m('svSubmit')}</FormSurfaceSubmit>
          </DialogFooter>
        </form>
      </DialogContent>
      {surface.confirmation}
    </Dialog>
  );
}
