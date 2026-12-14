import { DetailDrawer } from '@ap/components';
import { I18nProvider } from '@ap/kernel';
import { type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, DatePicker, DetailPanelSlotProvider, FieldList, FieldRow, Input, PanelSectionTitle, SeverityIndicator, StatusBadge, StatusBadgeFrame, useDetailPanelSlotHost, UserChip } from '@ap/ui';
import '../../style.css';

// An empty inline box exposes the actual first baseline without affecting text wrapping.
function Baseline() {
  return <span aria-hidden className="inline-block align-baseline" />;
}

function AlignmentRows() {
  return (
    <FieldList>
      <FieldRow label={<><Baseline />설명</>}>
        <Baseline /><span>이 권한은 등록된 업무 시스템의 분석 화면과 상세 내역을 조회할 수 있게 합니다.</span>
      </FieldRow>
      <FieldRow label="식별자"><span>{'identifier'.repeat(12)}</span></FieldRow>
      <FieldRow label="날짜"><time>2026-12-13</time></FieldRow>
      <FieldRow label="상태"><StatusBadge tone="success">사용 중</StatusBadge></FieldRow>
      <FieldRow label="동작"><Button size="sm" variant="secondary">열기</Button></FieldRow>
      <FieldRow label="새로고침">
        <Button size="icon-sm" variant="secondary" aria-label="새로고침">
          <svg aria-hidden viewBox="0 0 16 16" className="size-4"><path fill="currentColor" d="M2 7h12v2H2zM7 2h2v12H7z" /></svg>
        </Button>
      </FieldRow>
      <FieldRow label="입력"><Input aria-label="입력" className="w-32" defaultValue="검토 중" /></FieldRow>
    </FieldList>
  );
}

function ColumnRows() {
  return (
    <FieldList className="w-full">
      <FieldRow label="없음">—</FieldRow>
      <FieldRow label="등록 및 승인 처리를 담당하는 팀의 이름">{'longidentifier'.repeat(6)}</FieldRow>
      <FieldRow label="문서"><a className="text-text-link underline" href="#document">상세 규칙 보기</a></FieldRow>
      <FieldRow label="현재 상태"><StatusBadge tone="success">사용 중</StatusBadge></FieldRow>
      <FieldRow label="동작"><Button size="sm" variant="secondary">열기</Button></FieldRow>
      <FieldRow label="식별자">GRANT-4085</FieldRow>
      <FieldRow label="설명" wide>승인 이력과 권한 범위를 확인할 수 있습니다.</FieldRow>
      <FieldRow label="별도 배치" layout="default">명시한 기본 배치</FieldRow>
      <div><dt className="text-text-muted">목록 안내</dt><dd>목록 전체 공통 안내</dd></div>
      <FieldRow label="소유 조직">운영팀</FieldRow>
    </FieldList>
  );
}

function StackedRows() {
  return (
    <FieldList>
      <FieldRow label="대상">
        <span className="flex flex-col gap-0.5">
          <span data-testid="stack-name">김지민</span>
          <span data-testid="stack-id" className="t-mono">22222222</span>
        </span>
      </FieldRow>
      <FieldRow label="권한">
        <span className="flex flex-col gap-0.5">
          <span data-testid="stack-capability">제출된 요청과 상세 승인 이력을 조회할 수 있는 권한</span>
          <span className="flex flex-wrap items-center gap-2">
            <span className="t-mono">voc.read</span>
            <StatusBadge tone="success">사용 중</StatusBadge>
          </span>
        </span>
      </FieldRow>
      <FieldRow label="승인 대상">
        <div data-testid="stack-approval">요청 조회 · 전체</div>
        <div>요청 분류 · 전체 시스템</div>
      </FieldRow>
      <FieldRow label="최근 검토">
        <ul className="grid gap-1">
          <li className="flex items-center gap-2"><span>요청 조회</span><StatusBadge tone="success">승인</StatusBadge></li>
          <li className="flex items-center gap-2"><span>요청 분류 검토</span><StatusBadge tone="success">승인</StatusBadge></li>
        </ul>
      </FieldRow>
      <FieldRow label="근거 VOC">
        <div className="flex flex-col items-end gap-1.5">
          <span data-testid="stack-evidence">VOC-4085</span>
          <span>접근할 수 없는 항목</span>
        </div>
      </FieldRow>
    </FieldList>
  );
}

// The chip nests its name and second line one level below the value.
function ChipRows() {
  return (
    <FieldList>
      <FieldRow label="본인 승인">
        <UserChip user={{ display_name: '김지민' }} sub="jimin.kim@example.test" />
      </FieldRow>
      <FieldRow label="검토자">
        {/* This address wraps in the narrow row and fits in one column after widening to 60rem. */}
        <UserChip user={{ display_name: '이수현' }} sub="reviewer.access@example.test" />
      </FieldRow>
    </FieldList>
  );
}

// A list that sits directly in a panel: the rows' own inset has to line up with the section heading.
function PanelRows() {
  return (
    <>
      <PanelSectionTitle inset="panel">속성</PanelSectionTitle>
      <FieldList>
        <FieldRow label="시스템">설비 분석</FieldRow>
        <FieldRow label="분석 영역">품질</FieldRow>
        <FieldRow label="설명" wide>승인 이력과 권한 범위를 확인할 수 있습니다.</FieldRow>
      </FieldList>
    </>
  );
}

// A badge that leads with a textless indicator, beside a plain value.
function SeverityRows() {
  return (
    <FieldList>
      <FieldRow label="심각도">
        <StatusBadgeFrame appearance="severity" indicator={<SeverityIndicator severity="high" decorative />}>높음</StatusBadgeFrame>
      </FieldRow>
      <FieldRow label="신뢰도">확인됨</FieldRow>
    </FieldList>
  );
}

// Date fields keep their whole value: these lists start columns later than text lists.
function DateRows({ className }: { className?: string }) {
  return (
    <FieldList {...(className && { className })}>
      <FieldRow label="이 마일스톤의 목적" wide>분석 대상 확대</FieldRow>
      <FieldRow label="시작일"><DatePicker aria-label="시작일" appearance="detail" value="2026-12-30" onChange={() => {}} /></FieldRow>
      <FieldRow label="목표일"><DatePicker aria-label="목표일" appearance="detail" value="2026-12-30" onChange={() => {}} /></FieldRow>
      <FieldRow label="완료일"><DatePicker aria-label="완료일" appearance="detail" value="2026-12-30" onChange={() => {}} /></FieldRow>
    </FieldList>
  );
}

function ShortRows({ inset = 'default', firstLabel = '설비' }: {
  inset?: 'default' | 'none';
  firstLabel?: ReactNode;
}) {
  return (
    <>
      <FieldRow label={firstLabel} inset={inset}>EQ0207</FieldRow>
      <FieldRow label="공정" inset={inset}>증착</FieldRow>
      <FieldRow label="위치" inset={inset}>서울</FieldRow>
    </>
  );
}

function DateToggleRow() {
  const [showDate, setShowDate] = useState(false);
  return (
    <FieldRow label="검토일">
      <Button size="sm" onClick={() => setShowDate(current => !current)}>날짜 전환</Button>
      {showDate
        ? <DatePicker aria-label="검토일" appearance="detail" value="2026-12-30" onChange={() => {}} />
        : <span>미정</span>}
    </FieldRow>
  );
}

function ConsumerSizedLists() {
  return (
    <>
      <section aria-label="목록 너비 지정" className="w-[60rem]">
        <FieldList className="w-[20rem]"><ShortRows /></FieldList>
        <FieldList className="w-[30rem]"><ShortRows /></FieldList>
      </section>
      <section aria-label="부모를 채우는 날짜 목록" className="w-[35rem]">
        <DateRows className="w-full" />
      </section>
      <section aria-label="가로 배치" className="flex w-[60rem] gap-4">
        <p className="w-[20rem] shrink-0">안내</p>
        <FieldList className="flex-1 min-w-0"><ShortRows /></FieldList>
      </section>
      <section aria-label="격자 배치" className="grid w-[60rem] grid-cols-3 gap-4">
        <FieldList className="col-span-2"><ShortRows /></FieldList>
      </section>
      <section aria-label="여백을 상쇄하는 목록" className="w-[28rem] px-4">
        <FieldList className="-mx-4"><ShortRows /></FieldList>
      </section>
      <section aria-label="목록 여백">
        <div className="w-[27rem]">
          <FieldList className="px-6"><ShortRows inset="none" /></FieldList>
        </div>
        <div className="w-[28rem]">
          <FieldList className="px-6"><ShortRows inset="none" /></FieldList>
        </div>
      </section>
      <section aria-label="행 구분선" className="w-[20rem]">
        {/* eslint-disable-next-line shadcn/no-restyle -- T7 exercises the caller's divider classes on the FieldList root */}
        <FieldList className="divide-y divide-border-subtle [&>div]:py-3"><ShortRows /></FieldList>
      </section>
      <section aria-label="숨긴 목록" className="grid gap-4">
        <p>위쪽 정보</p>
        <FieldList className="hidden"><ShortRows /></FieldList>
        <p>아래쪽 정보</p>
      </section>
      <section aria-label="짧은 내용 너비" className="flex w-[60rem]">
        <FieldList><ShortRows /></FieldList>
      </section>
      <section aria-label="긴 내용 너비" className="flex w-[60rem]">
        <FieldList><ShortRows firstLabel={<span className="inline-block w-[20rem]">설비</span>} /></FieldList>
      </section>
      <section aria-label="꺾이는 라벨 내용 너비" className="flex w-[60rem]">
        <FieldList><ShortRows firstLabel="등록된 설비 상태와 운영 이력을 함께 확인하는 담당 조직의 상세 분류 기준 이름" /></FieldList>
      </section>
      <section aria-label="나중에 추가되는 날짜" className="w-[31rem]">
        <FieldList>
          <DateToggleRow />
          <ShortRows />
        </FieldList>
      </section>
    </>
  );
}

function FixtureDrawerHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} className="h-48 w-[64rem]" />;
}

function RegionDrawer() {
  return <I18nProvider>
    <DetailPanelSlotProvider expanded>
      <FixtureDrawerHost />
      <DetailDrawer title="지역 상세" onClose={() => {}} tabs={[{
        id: 'detail', label: '상세', regions: { body: <h2>본문 정보</h2>, properties: <p>속성 정보</p> },
      }]} footer={<Button>계속</Button>} />
    </DetailPanelSlotProvider>
  </I18nProvider>;
}

const root = document.getElementById('fixture');
if (!root) throw new Error('Field rows fixture requires a mount point.');

createRoot(root).render(
  <main className="m-8 grid gap-6">
    <section aria-label="좁은 상세" className="w-[19rem] rounded-md border border-border-subtle bg-surface-card p-3">
      <h1 className="t-section-title mb-2">권한 상세</h1>
      <AlignmentRows />
    </section>
    <section aria-label="열 배치" className="w-[58rem] rounded-md border border-border-subtle bg-surface-card p-3">
      <h2 className="t-section-title mb-2">권한 정보</h2>
      <ColumnRows />
    </section>
    <section aria-label="기본 배치" className="w-[24rem] rounded-md border border-border-subtle bg-surface-card p-3">
      <ColumnRows />
    </section>
    <section aria-label="행별 배치" className="w-[58rem]">
      <FieldList className="space-y-1">
        <FieldRow layout="detail" label="설비">EQ0207</FieldRow>
        <FieldRow layout="detail" label="공정">증착</FieldRow>
        <FieldRow layout="property" label="공유 범위">작업 공간</FieldRow>
        <FieldRow layout="default" label="소유자">김지민</FieldRow>
        <FieldRow layout="inline" label="측정">가동률</FieldRow>
      </FieldList>
    </section>
    <RegionDrawer />
    <section aria-label="기본 값 묶음" className="w-[19rem]">
      <StackedRows />
    </section>
    <section aria-label="열 값 묶음" className="w-[58rem]">
      <StackedRows />
    </section>
    <section aria-label="기본 사용자" className="w-[18rem]">
      <ChipRows />
    </section>
    <section aria-label="열 사용자" className="w-[58rem]">
      <ChipRows />
    </section>
    <section aria-label="좁은 패널" className="w-[24rem]">
      <PanelRows />
    </section>
    <section aria-label="넓은 패널" className="w-[48rem]">
      <PanelRows />
    </section>
    <section aria-label="좁은 심각도" className="w-[19rem]">
      <SeverityRows />
    </section>
    <section aria-label="열 심각도" className="w-[48rem]">
      <SeverityRows />
    </section>
    {([[28, 'w-[28rem]'], [31, 'w-[31rem]'], [34, 'w-[34rem]'], [35, 'w-[35rem]'], [48, 'w-[48rem]'], [58, 'w-[58rem]'], [59, 'w-[59rem]']] as const).map(([rem, width]) => (
      <section key={rem} aria-label={`날짜 ${rem}rem`} className={width}>
        <DateRows />
      </section>
    ))}
    <ConsumerSizedLists />
  </main>,
);
