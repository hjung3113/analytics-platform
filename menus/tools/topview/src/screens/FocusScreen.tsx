import { useMessages } from '@ap/kernel';
import { TOPVIEW_MESSAGES } from '../messages';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { usePlatform } from '@ap/kernel';
import { DetailDrawer, PageKeyWarning, PlatformPage, QueryView } from '@ap/components';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@ap/ui';

import { FocusView, type FocusTab } from '@eqv/views';
import { useReplayScreen } from '../use-replay-input.js';
import { TrustBadge, stateFor } from './states.js';
import { useEquipmentOptions } from './EquipmentBar.js';
import { usePageKeyRulesFor } from '../page-key-rules.js';

/**
 * `eqv:focus`. Top View, Gantt and Occurrence list on one cursor over the applied time. The evidence of
 * the selected Occurrence goes to the platform `DetailDrawer` (`FocusView.renderDetail`; the label is the drawer title, and the drawer closes
 * on equipment or time change, close and unmount). No Journey link: Journey is not
 * in the platform scope.
 */
function FocusBody({ identityChanged }: { identityChanged: boolean }) {
  const m = useMessages(TOPVIEW_MESSAGES);
  const { setPage, resolveLink, navigate } = usePlatform();
  const { props, load, resetKey, retry } = useReplayScreen();
  const [tab, setTab] = useState<FocusTab>('list');
  const [detail, setDetail] = useState<{ node: ReactNode; label: string } | null>(null);
  const renderDetail = useCallback((next: { node: ReactNode; label: string } | null) => setDetail(next), []);
  const state = stateFor(props, load, 'focus', retry);
  if (state !== null || load?.kind !== 'ready' || props.equipment === null) return <div>{state}</div>;
  const { equipment } = props;
  return (
    <>
    {detail && <DetailDrawer title={detail.label} copyPage={null} onClose={() => setDetail(null)}
      tabs={[{ id: 'detail', label: m('focusScreenDetail'), content: detail.node }]} />}
    <FocusView trust={<TrustBadge trust={load.trust} assessments={load.assessments} />} input={load.input} notices={load.notices} entityType={props.entityType} anchor={props.anchor} resetKey={resetKey}
      initialCursor={identityChanged ? null : props.cursor} onCursorCommit={(cursor) => setPage({ cursor }, { replace: true })}
      range={{ value: identityChanged ? null : props.range, onChange: (range, cursor) => setPage({ rangeFrom: range.from, rangeTo: range.to, cursor }, { replace: true }) }}
      noDataCopy={{ title: m('replayNoDataTitle'), lastData: m('replayNoDataLastData') }}
      tab={tab} onTabChange={setTab} renderDetail={renderDetail}
      links={{ actions: <Button variant="secondary" size="toolbar" onClick={() => { const link = resolveLink('eqv:topview', { page: { equipment } }); if (link.allowed) navigate(link.href, { focus: 'page', via: 'link' }); }}><ArrowLeft className="size-3.5" aria-hidden />Top View로</Button> }} />
    </>
  );
}

/** The platform page frame (page title, Context bar) around the Focus view. */
export function FocusScreen() {
  const { pageParam, setPage, global } = usePlatform();
  const identity = JSON.stringify([pageParam('equipment'), global.from, global.to, pageParam('entityType'), pageParam('anchor')]);
  const seen = useRef(identity);
  const identityChanged = seen.current !== identity;
  // Clear above page-key validation: an old cursor can be outside the new global window and would otherwise unmount this screen first.
  useEffect(() => {
    if (seen.current === identity) return;
    seen.current = identity;
    if (pageParam('rangeFrom') !== null || pageParam('rangeTo') !== null || pageParam('cursor') !== null) {
      setPage({ rangeFrom: null, rangeTo: null, cursor: null }, { replace: true });
    }
  }, [identity, pageParam, setPage]);
  const { state, query } = useEquipmentOptions();
  const rules = usePageKeyRulesFor(state, true, identityChanged);
  const outcome = query.response?.outcome;
  const showOptionsNotice = outcome === 'empty' || outcome === 'too_large' || outcome === 'forbidden';
  // A rejected key sends no replay query: the load lives in `FocusBody`, which is not mounted while a key is invalid.
  const m = useMessages(TOPVIEW_MESSAGES);
  return <PlatformPage title={m('focusMenuLabel')}>
    {showOptionsNotice && <QueryView query={query} widgetName={m('focusEquipmentOptions')} compact>{() => null}</QueryView>}
    {rules.invalid ? <PageKeyWarning sentences={rules.sentences} onRecover={rules.recover} /> : <FocusBody identityChanged={identityChanged} />}
  </PlatformPage>;
}
