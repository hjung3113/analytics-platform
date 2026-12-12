import { useState } from 'react';
import { useMessages } from '@ap/kernel';
import { Button } from '@ap/ui';
import { DEV_MESSAGES } from './messages';

/** Mock-only DevTools dialog body for verifying Button loading layout stability (#4065). */
export default function ButtonLoadingFixture() {
  const m = useMessages(DEV_MESSAGES);
  const [loading, setLoading] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button type="button" variant="outline" size="sm" onClick={() => setLoading(v => !v)}>
          {m('buttonLoadingToggle')}
        </Button>
      </div>
      {/* 1. Right-aligned row with bare-text button + neighbour */}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" data-testid="label-neighbour">취소</Button>
        <Button type="button" loading={loading} data-testid="label-button">직접 부여</Button>
      </div>
      {/* 2. Right-aligned row with icon-size button + neighbour */}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" data-testid="icon-neighbour">취소</Button>
        <Button type="button" size="icon-sm" loading={loading} aria-label="새로고침" data-testid="icon-button">
          <span data-testid="icon-glyph" className="inline-block h-4 w-4">↻</span>
        </Button>
      </div>
      {/* 3. Multi-child button (icon + text with justify-between) + neighbour */}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" data-testid="multi-neighbour">취소</Button>
        <Button type="button" loading={loading} className="w-48 justify-between" data-testid="multi-button">
          <span data-testid="multi-child-left">★</span>
          <span data-testid="multi-child-right">승인 처리</span>
        </Button>
      </div>
      {/* 4. Custom gap (gap-6) with two children + neighbour */}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" data-testid="gap-neighbour">취소</Button>
        {/* eslint-disable-next-line shadcn/no-restyle -- E2E fixture intentionally tests a custom consumer gap override on Button (#4065) */}
        <Button type="button" loading={loading} className="gap-6" data-testid="gap-button">
          <span data-testid="gap-child-left">★</span>
          <span data-testid="gap-child-right">간격 확인</span>
        </Button>
      </div>
      {/* 5. Vertical flex-col with wrapText and self-start child + neighbour */}
      <div className="flex h-16 items-start justify-end gap-2">
        <Button type="button" variant="secondary" data-testid="col-neighbour">취소</Button>
        <Button type="button" wrapText spacing="compact" loading={loading} className="w-36 flex-col items-stretch" data-testid="col-button">
          <span data-testid="col-child-top" className="self-start">첫째 줄</span>
          <span data-testid="col-child-bottom">둘째 줄 라벨</span>
        </Button>
      </div>
      {/* 6. CSS grid (grid-cols-2) + neighbour */}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" data-testid="grid-neighbour">취소</Button>
        <Button type="button" loading={loading} className="grid grid-cols-2" data-testid="grid-button">
          <span data-testid="grid-child-a">좌측</span>
          <span data-testid="grid-child-b">우측 칸</span>
        </Button>
      </div>
      {/* 7. Direct-child width rule + neighbour */}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" data-testid="direct-neighbour">취소</Button>
        <Button type="button" loading={loading} className="[&>*]:w-16" data-testid="direct-button">
          <span data-testid="direct-child-a">하나</span>
          <span data-testid="direct-child-b">둘</span>
        </Button>
      </div>
      {/* 8. Consumer-positioned absolute button */}
      <div className="relative h-12 border border-border-subtle">
        <Button type="button" loading={loading} className="absolute right-2 top-1" data-testid="abs-button">
          고정 위치
        </Button>
      </div>
    </div>
  );
}
