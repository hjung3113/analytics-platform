import { createRoot } from 'react-dom/client';
import { Button, FieldList, FieldRow, Input, StatusBadge, UserChip } from '@ap/ui';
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

function ColumnRows({ columns }: { columns?: boolean }) {
  return (
    <FieldList columns={columns} className="w-full">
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

function StackedRows({ columns }: { columns?: boolean }) {
  return (
    <FieldList columns={columns}>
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
function ChipRows({ columns }: { columns?: boolean }) {
  return (
    <FieldList columns={columns}>
      <FieldRow label="본인 승인">
        <UserChip user={{ display_name: '김지민' }} sub="jimin.kim@example.test" />
      </FieldRow>
      <FieldRow label="검토자">
        <UserChip user={{ display_name: '이수현' }} sub={`${'reviewer.'.repeat(6)}@example.test`} />
      </FieldRow>
    </FieldList>
  );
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
      <ColumnRows columns />
    </section>
    <section aria-label="기본 배치" className="w-[58rem] rounded-md border border-border-subtle bg-surface-card p-3">
      <ColumnRows />
    </section>
    <section aria-label="기본 값 묶음" className="w-[19rem]">
      <StackedRows />
    </section>
    <section aria-label="열 값 묶음" className="w-[58rem]">
      <StackedRows columns />
    </section>
    <section aria-label="기본 사용자" className="w-[19rem]">
      <ChipRows />
    </section>
    <section aria-label="열 사용자" className="w-[58rem]">
      <ChipRows columns />
    </section>
  </main>,
);
