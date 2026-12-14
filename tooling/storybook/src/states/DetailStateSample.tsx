import { useState, type ComponentProps, type ReactNode } from 'react';
import { Ban, CircleAlert, SearchX } from 'lucide-react';
import { DetailDrawer, DetailRegions, PlatformPage, StateMessage } from '@ap/components';
import {
  Button, DetailPanelSectionNav, DetailPanelSlotProvider, Input,
  Popover, PopoverContent, PopoverTrigger, useDetailPanelSlotHost,
} from '@ap/ui';
import type { DetailReadingState, DetailSample } from 'virtual:state-designs';
import { useSampleReach } from './StateCollection';

type Tabs = NonNullable<ComponentProps<typeof DetailDrawer>['tabs']>;
type Regions = NonNullable<ComponentProps<typeof DetailRegions>['regions']>;
type RegionSample = Extract<DetailSample, { kind: 'regions' }>;
type ReadingSample = Extract<DetailSample, { kind: 'reading' }>;
type SingleRegionSample = Extract<DetailSample, { kind: 'single-region' }>;
type Answer = 'initial' | 'ready' | 'held' | 'fresh' | 'short' | 'failed';
type SingleRegionResult = 'ready' | 'reading' | 'missing' | 'denied';

const RECORD = '증착 설비';
const ID = 'EQ1042';
const NAVIGATION = [{ id: 'body', label: '본문' }, { id: 'properties', label: '속성' }, { id: 'activity', label: '대화', overflow: true }];
const LONG_ROWS = 48;
const SHORT_ROWS = 16;
const REACH: Record<DetailReadingState, readonly Answer[]> = {
  initial: [], held: ['held'], restored: ['held', 'fresh'], replaced: ['held', 'failed'],
};

function SlotHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label="상세 패널" data-detail-example-slot
    className={`ml-auto h-full max-w-full shrink-0 border-l border-border-subtle bg-surface-detail ${slot.expanded ? 'w-full' : 'w-detail-panel'}`} />;
}

function DrawerFrame({ children, wide, withPage }: { children: ReactNode; wide: boolean; withPage?: true }) {
  const [expanded, setExpanded] = useState(wide);
  return <DetailPanelSlotProvider expanded={expanded} onExpandedChange={setExpanded}>
    <div className={`h-[32rem] bg-surface-canvas${withPage ? ' flex' : ''}`}>
      {children}
      <SlotHost />
    </div>
  </DetailPanelSlotProvider>;
}

function PageFrame({ children, wide, fillAvailable }: { children: ReactNode; wide: boolean; fillAvailable?: boolean }) {
  const width = wide ? 'w-full' : 'w-detail-panel';
  return <div data-detail-example-page-scroll className={`h-[32rem] max-w-full overflow-auto bg-surface-canvas ${fillAvailable ? 'min-w-0 flex-1' : width}`}>
    <PlatformPage title={RECORD}>{children}</PlatformPage>
  </div>;
}

function DrawerTabs({ mode }: { mode: Extract<DetailSample, { kind: 'tabs' }>['mode'] }) {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState(mode === 'invalid' ? 'retired' : 'summary');
  const close = () => setOpen(false);
  const summary: Tabs[number] = { id: 'summary', label: '요약', content: <p>설비 가동 중</p> };
  const history: Tabs[number] = { id: 'history', label: '이력', content: <p>최근 알람 9건</p> };
  const declared: Tabs[number] = { id: 'history', label: '이력', regions: { body: <p>최근 점검 이력</p>, properties: <p>점검 주기 30일</p> } };
  const tabs = mode === 'single' ? [summary] : [summary, mode === 'mixed' ? declared : history];
  let drawer: ReactNode;
  if (open) {
    drawer = mode === 'missing'
      ? <DetailDrawer id="EQ0999" missing onClose={close} focusOnOpen={false} />
      : <DetailDrawer id={ID} title={RECORD} tabs={tabs} tab={tab} onTabChange={setTab} onClose={close} focusOnOpen={false} />;
  }
  return <DrawerFrame wide={false}>{drawer}</DrawerFrame>;
}

function LongList({ label, count }: { label: string; count: number }) {
  return <ol>{Array.from({ length: count }, (_, index) => (
    <li key={index} className="border-b border-border-subtle py-2 text-sm">{label} {index + 1}</li>
  ))}</ol>;
}

function AnswerBody({ count, draft, fresh }: { count: number; draft?: boolean; fresh?: boolean }) {
  return <div data-anchor="body">
    <h3 className="t-section-title">{fresh ? '갱신된 설비 정보' : '설비 정보'}</h3>
    {draft && <div className="space-y-2">
      <Input aria-label="작성 중인 메모" defaultValue="점검 메모" />
      <Popover><PopoverTrigger asChild><Button variant="secondary">검토 선택지</Button></PopoverTrigger>
        <PopoverContent>다음 점검에 포함</PopoverContent>
      </Popover>
    </div>}
    <LongList label="운전 기록" count={count} />
  </div>;
}

function regionContents({ short, draft, fresh }: { short: boolean; draft: boolean; fresh: boolean }): Regions {
  const count = short ? SHORT_ROWS : LONG_ROWS;
  return {
    body: <AnswerBody count={count} draft={draft} fresh={fresh} />,
    properties: <div data-anchor="properties"><h3 className="t-section-title">설비 속성</h3><LongList label="속성" count={count} /></div>,
    activity: <div data-anchor="activity"><h3 className="t-section-title">점검 이력</h3><LongList label="점검" count={count} /></div>,
  };
}

function FixtureDrawer({ tabs, chrome }: { tabs: Tabs; chrome?: boolean }) {
  const [open, setOpen] = useState(true);
  return open && <DetailDrawer id={ID} title={RECORD} tabs={tabs} onClose={() => setOpen(false)} focusOnOpen={false}
    fullPageHref={chrome ? '/equipment/EQ1042' : undefined} copyPage={chrome ? {} : null}
    headerActions={chrome && <Button size="sm" variant="ghost">점검 보기</Button>}
    footer={chrome ? <div className="flex justify-between"><Button variant="secondary">취소</Button><Button>저장</Button></div> : undefined} />;
}

function DetailSurface({ surface, wide, regions, navigation, chrome }: {
  surface: 'page' | 'drawer'; wide: boolean; regions: Regions; navigation?: boolean; chrome?: boolean;
}) {
  if (surface === 'page') {
    return <PageFrame wide={wide}><DetailRegions regions={regions} /></PageFrame>;
  }

  const tabs: Tabs = [{ id: 'detail', label: '상세', regions: {
    ...regions,
    navigation: navigation ? scrollRef => <DetailPanelSectionNav scrollRef={scrollRef} sections={NAVIGATION} /> : undefined,
  } }];
  return <DrawerFrame wide={wide}>
    <FixtureDrawer tabs={tabs} chrome={chrome} />
  </DrawerFrame>;
}

function RegionExample({ sample }: { sample: RegionSample }) {
  const content = regionContents({ short: false, draft: false, fresh: false });
  const regions = sample.omitted ? { body: content.body } : content;
  return <DetailSurface surface={sample.surface} wide={sample.width === 'wide'} regions={regions} navigation={sample.navigation} chrome={sample.chrome} />;
}

function readingRegions(answer: Answer): Regions {
  switch (answer) {
    case 'initial':
    case 'held':
      return { reading: true, body: <p role="status">설비 정보 읽는 중</p> };
    case 'failed':
      return { body: <StateMessage tone="danger" icon={<CircleAlert className="size-4" aria-hidden />} title="설비 정보를 읽지 못했습니다" /> };
    case 'ready':
    case 'fresh':
    case 'short':
      return regionContents({ short: answer === 'short', draft: true, fresh: answer !== 'ready' });
  }
}

function ReadingExample({ sample }: { sample: ReadingSample }) {
  const [answer, setAnswer] = useState<Answer>(sample.mode === 'initial' ? 'initial' : 'ready');
  const reach = useSampleReach(REACH[sample.mode], async next => setAnswer(next));
  const waiting = answer === 'initial' || answer === 'held';
  return <>
    <div className="mb-2 flex flex-wrap gap-2" data-detail-reading-controls data-reach={reach.status}>
      <Button variant="secondary" disabled={waiting} onClick={() => setAnswer('held')}>다시 읽기</Button>
      <Button variant="secondary" disabled={!waiting} onClick={() => setAnswer('fresh')}>새 답 표시</Button>
      <Button variant="secondary" disabled={!waiting} onClick={() => setAnswer('short')}>짧은 답 표시</Button>
      <Button variant="secondary" disabled={!waiting} onClick={() => setAnswer('failed')}>오류 표시</Button>
    </div>
    <DetailSurface surface={sample.surface} wide regions={readingRegions(answer)} />
  </>;
}

function SingleRegionExample({ sample }: { sample: SingleRegionSample }) {
  const [result, setResult] = useState<SingleRegionResult>('ready');
  const terminalExample = sample.mode === 'terminal';
  const withDrawer = sample.mode === 'docked-drawer';
  const steps: readonly SingleRegionResult[] = terminalExample ? ['reading', 'missing'] : ['reading'];
  const reach = useSampleReach(steps, async next => setResult(next));
  const reading = result === 'reading';
  const terminal = result === 'missing' || result === 'denied';
  let answer: ReactNode;
  switch (result) {
    case 'missing':
      answer = <StateMessage icon={<SearchX className="size-4" aria-hidden />} title="설비를 찾을 수 없습니다" />;
      break;
    case 'denied':
      answer = <StateMessage tone="warning" icon={<Ban className="size-4" aria-hidden />} title="설비 정보를 볼 권한이 없습니다"
        body="권한이 필요하면 관리자에게 요청하세요." />;
      break;
    case 'reading':
    case 'ready':
      answer = withDrawer
        ? <><p>설비 가동 중</p><FixtureDrawer chrome tabs={[{ id: 'detail', label: '상세', content: <AnswerBody count={LONG_ROWS} draft /> }]} /></>
        : <AnswerBody count={LONG_ROWS} draft />;
  }
  const page = <PageFrame wide fillAvailable={withDrawer}>
    <DetailRegions identity={ID} reading={reading} terminal={terminal} standIn={<p>설비 정보 읽는 중</p>}>
      {answer}
    </DetailRegions>
  </PageFrame>;
  return <>
    <div className="mb-2 flex flex-wrap gap-2" data-detail-reading-controls data-reach={reach.status}>
      <Button variant="secondary" disabled={result !== 'ready'} onClick={() => setResult('reading')}>다시 읽기</Button>
      {terminalExample ? <>
        <Button variant="secondary" disabled={!reading} onClick={() => setResult('missing')}>대상 없음 표시</Button>
        <Button variant="secondary" disabled={!reading} onClick={() => setResult('denied')}>권한 없음 표시</Button>
        <Button variant="secondary" disabled={!terminal} onClick={() => setResult('ready')}>예시 답 열기</Button>
      </> : <Button variant="secondary" disabled={!reading} onClick={() => setResult('ready')}>이전 답 표시</Button>}
    </div>
    {withDrawer ? <DrawerFrame wide={false} withPage>{page}</DrawerFrame> : page}
  </>;
}

export function DetailStateSample({ sample }: { sample: DetailSample }) {
  return <div data-detail-example>
    {sample.kind === 'tabs' && <DrawerTabs mode={sample.mode} />}
    {sample.kind === 'regions' && <RegionExample sample={sample} />}
    {sample.kind === 'reading' && <ReadingExample sample={sample} />}
    {sample.kind === 'single-region' && <SingleRegionExample sample={sample} />}
  </div>;
}
