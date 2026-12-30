import { StrictMode, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { House } from 'lucide-react';
import { DetailDrawer, DetailRegions, PlatformPage, useDetailReading } from '@ap/components';
import { groupId, spaceId } from '@ap/contracts';
import { createBrowserLocation, createRegistry, I18nProvider, PlatformProvider, type PlatformLocation } from '@ap/kernel';
// eslint-disable-next-line no-restricted-imports -- The standalone browser fixture uses the Kernel's public test adapter.
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import {
  Button, DetailPanelSlotProvider, Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger,
  Popover, PopoverContent, PopoverTrigger, SurfacePauseScope, useDetailPanelSlotHost,
} from '@ap/ui';
import './style.css';

const fixturePath = '/src/dev/fixtures/held-surfaces/index.html';
const menuPath = '/mars/home';
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true,
    label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: menuPath, icon: House,
    permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'management',
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});

// The browser serves the HTML entry while the Kernel sees the canonical fixture menu.
const browserLocation = createBrowserLocation();
const fixtureHref = (url: string) => url.split('?')[0] === menuPath ? fixturePath + url.slice(menuPath.length) : url;
const fixtureLocation: PlatformLocation = {
  ...browserLocation,
  read: () => window.location.pathname === fixturePath ? menuPath + window.location.search : browserLocation.read(),
  push: (url, state) => browserLocation.push(fixtureHref(url), state),
  replace: (url, options) => browserLocation.replace(fixtureHref(url), options),
  href: fixtureHref,
  absoluteUrl: url => browserLocation.absoluteUrl(fixtureHref(url)),
};

const session = testSession(['platform:view'], { user: { id: 'e2e-user' } });
const adapter = testAdapter({ session: () => session });

function RegionScene() {
  const [reading, setReading] = useState(false);
  const [short, setShort] = useState(false);
  const [identity, setIdentity] = useState('first');
  const [denied, setDenied] = useState(false);
  const items = Array.from({ length: short ? 3 : 42 }, (_, i) => `${short ? 'SNTL-REG-SHORT' : 'SNTL-REG-ITEM'}-${i + 1}`);
  return (
    <>
      <div className="mb-3 flex gap-2">
        <Button onClick={() => setReading(true)}>영역 조회 시작</Button>
        <Button onClick={() => setReading(false)}>영역 조회 완료</Button>
        <Button onClick={() => { setShort(true); setReading(false); }}>짧은 영역 결과</Button>
        <Button onClick={() => { setDenied(true); setReading(false); }}>영역 조회 거부</Button>
        <Button onClick={() => setIdentity('second')}>영역 대상 변경</Button>
        <Button onClick={() => { setDenied(false); setShort(false); setReading(false); }}>영역 결과 복원</Button>
      </div>
      <div data-testid="outer-scroller" className="h-[520px] overflow-y-auto border border-border-subtle p-4">
        <h1 className="mb-3 text-base font-semibold">바깥 스크롤 영역</h1>
        <div data-testid="nested-scroller" className="h-[460px] overflow-y-auto border border-border-subtle p-3">
          <h2 className="mb-2 text-sm font-semibold">안쪽 스크롤 영역</h2>
          <DetailRegions reading={reading} identity={identity} terminal={denied}>
            {denied ? <p role="alert" className="p-3 text-sm">조회 거부</p> : (
              <div className="space-y-3">
                <div data-testid="inner-scroller" className="h-[180px] overflow-y-auto border border-border-subtle p-2">
                  {Array.from({ length: 24 }, (_, i) => <p key={i} className="py-1 text-sm">Inner scroll line {i + 1}</p>)}
                </div>
                <ul className="space-y-2">
                  {items.map(item => (
                    <li key={item} className="rounded border border-border-subtle p-2 text-sm">{item} — natural content line</li>
                  ))}
                </ul>
              </div>
            )}
          </DetailRegions>
        </div>
        <div className="mt-4 space-y-2">
          {Array.from({ length: 16 }, (_, i) => <p key={i} className="py-1 text-sm">Trailing outer page item {i + 1}</p>)}
        </div>
      </div>
    </>
  );
}

function OverlapAnswer() {
  const reading = useDetailReading();
  const viewport = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (!reading && viewport.current && field.current) {
      viewport.current.dataset.beforeFocus = String(viewport.current.scrollTop);
      field.current.focus({ preventScroll: true });
    }
  }, [reading]);
  return <div ref={viewport} data-testid="overlap-scroll" className="h-[180px] overflow-y-auto [overflow-anchor:none]">
    <label>중첩 초안 <input ref={field} /></label>
    {Array.from({ length: 32 }, (_, i) => <p key={i} className="py-2">중첩 행 {i + 1}</p>)}
  </div>;
}

function OverlapInner({ change }: { change: (setter: (value: boolean) => void) => void }) {
  const [reading, setReading] = useState(false);
  useLayoutEffect(() => { change(setReading); }, [change]);
  return <DetailRegions reading={reading}><OverlapAnswer /></DetailRegions>;
}

function OverlapScene() {
  const [outer, setOuter] = useState(false);
  const inner = useRef<(value: boolean) => void>(() => {});
  return <>
    <div className="mb-3 flex gap-2">
      <Button onClick={() => setOuter(true)}>바깥 조회 시작</Button>
      <Button onClick={() => setOuter(false)}>바깥 조회 완료</Button>
      <Button onClick={() => inner.current(true)}>안쪽 조회 시작</Button>
      <Button onClick={() => inner.current(false)}>안쪽 조회 완료</Button>
    </div>
    <DetailRegions reading={outer}><OverlapInner change={setter => { inner.current = setter; }} /></DetailRegions>
  </>;
}

function DrawerSlotHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} data-testid="drawer-slot" className="h-[520px] w-[420px] shrink-0 border-l border-border-subtle" />;
}

function DraftHelp() {
  const [helpOpen, setHelpOpen] = useState(false);
  return <Popover open={helpOpen} onOpenChange={setHelpOpen}>
    <PopoverTrigger asChild><Button>초안 도움말</Button></PopoverTrigger>
    <PopoverContent onKeyDown={event => {
      if (event.key === 'F2') setTimeout(() => setHelpOpen(false), 0);
      if (event.key === 'F3') {
        const answer = new Promise<void>(resolve => setTimeout(resolve, 0));
        void answer.then(() => setHelpOpen(false));
      }
    }}>SNTL-DRAFT-POPOVER</PopoverContent>
  </Popover>;
}

function ConsumerDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild><Button>SNTL-DRAWER-ACTION</Button></DialogTrigger>
      <DialogContent>
        <DialogTitle>초안 편집</DialogTitle>
        <DialogDescription>사용자가 작성 중인 초안</DialogDescription>
        <label>초안 <input className="border p-2" /></label>
        <DraftHelp />
      </DialogContent>
    </Dialog>
  );
}

function DrawerScene() {
  const [reading, setReading] = useState(false);
  return (
    <DetailPanelSlotProvider>
      <div className="mb-3 flex gap-2">
        <Button data-testid="drawer-read-start" onClick={() => setReading(true)}>서랍 조회 시작</Button>
        <Button onClick={() => setReading(false)}>서랍 조회 완료</Button>
      </div>
      <div className="flex h-[520px] border border-border-subtle">
        <div className="min-w-0 flex-1 overflow-y-auto p-4">
          <DetailRegions reading={reading}>
            <DetailDrawer
              id="fixture-row"
              title="SNTL-DRAWER-TITLE"
              subtitle="SNTL-DRAWER-SUBTITLE"
              headerActions={<ConsumerDialog />}
              onClose={() => {}}
              tabs={[{
                id: 'main',
                label: '내용',
                content: (
                  <div className="space-y-2">
                    {Array.from({ length: 30 }, (_, i) => (
                      <p key={i} className="py-1 text-sm">SNTL-DRAWER-LINE-{i + 1} natural content</p>
                    ))}
                  </div>
                ),
              }]}
            />
          </DetailRegions>
        </div>
        <DrawerSlotHost />
      </div>
    </DetailPanelSlotProvider>
  );
}

function LayerWithLeavingAction() {
  const [shown, setShown] = useState(true);
  return <Popover>
    <PopoverTrigger asChild><Button>서랍 안 목록</Button></PopoverTrigger>
    <PopoverContent>
      <p>목록 내용</p>
      {shown && <Button onClick={() => setShown(false)}>사라지는 동작</Button>}
    </PopoverContent>
  </Popover>;
}

/** Where focus goes in a drawer with two tabs, while it is read, paused, or has a layer open (#4819). */
function DrawerFocusScene() {
  const [reading, setReading] = useState(false);
  const [paused, setPaused] = useState(false);
  const [actionShown, setActionShown] = useState(true);
  return (
    <DetailPanelSlotProvider>
      <div className="mb-3 flex gap-2">
        <Button onClick={() => setReading(value => !value)}>조회 전환</Button>
        <Button onClick={() => setPaused(value => !value)}>멈춤 전환</Button>
        <Button onClick={() => setActionShown(value => !value)}>본문 동작 전환</Button>
      </div>
      <div className="flex h-[520px] border border-border-subtle">
        <SurfacePauseScope paused={paused}>
          <DetailRegions reading={reading}>
            <DetailDrawer id="fixture-row" title="초점 서랍" onClose={() => {}} tabs={[
              { id: 'first', label: '첫째', content: <div>{actionShown && <Button>본문 동작</Button>}<LayerWithLeavingAction /></div> },
              { id: 'second', label: '둘째', content: <p>둘째 내용</p> },
            ]} />
          </DetailRegions>
        </SurfacePauseScope>
        <DrawerSlotHost />
      </div>
    </DetailPanelSlotProvider>
  );
}

function ExpandedSurface() {
  const { expanded, setSurfaceVisible, toggle } = useDetailPanelSlotHost();
  useLayoutEffect(() => {
    setSurfaceVisible(true);
    return () => setSurfaceVisible(false);
  }, [setSurfaceVisible]);
  return <aside>
    <Button onClick={toggle}>{expanded ? '작게 보기' : '크게 보기'}</Button>
    <label>VOC 초안 <input className="border p-2" /></label>
  </aside>;
}

function ExpandedScene() {
  const [reading, setReading] = useState(false);
  const [terminal, setTerminal] = useState(false);
  return <DetailPanelSlotProvider>
    <ExpandedSurface />
    <Button onClick={() => setReading(true)}>페이지 조회 시작</Button>
    <Button onClick={() => setTerminal(true)}>페이지 조회 실패</Button>
    <PlatformPage title="상세 펼침과 페이지 조회">
      <DetailRegions reading={reading} terminal={terminal}>
        {terminal ? <p>페이지 조회를 마치지 못했습니다</p> : <p>이전 페이지 결과</p>}
      </DetailRegions>
    </PlatformPage>
  </DetailPanelSlotProvider>;
}

function Fixture({ scene }: { scene: string | null }) {
  switch (scene ?? 'drawer') {
    case 'overlap': return <OverlapScene />;
    case 'region': return <RegionScene />;
    case 'expanded': return <ExpandedScene />;
    case 'drawer-focus': return <DrawerFocusScene />;
    default: return <DrawerScene />;
  }
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing fixture mount point');
const scene = new URLSearchParams(location.search).get('scene');
createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} location={fixtureLocation}>
        <main className="p-4"><Fixture scene={scene} /></main>
      </PlatformProvider>
    </I18nProvider>
  </StrictMode>,
);
