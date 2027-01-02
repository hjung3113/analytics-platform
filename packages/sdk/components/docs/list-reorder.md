# 목록 순서 바꾸기 (`useListReorder`)

`@ap/components`는 순서 있는 `id` 목록을 손잡이 끌기·위/아래 단추·`Alt+ArrowUp`/`Alt+ArrowDown`으로 재배열하는 도메인 없는 훅 `useListReorder`를 공개한다. 표 «컬럼» 팝오버와 `MatrixLevelOrder`가 같은 훅을 쓰고, 메뉴 목록도 그대로 쓸 수 있다.

```tsx
import { useState } from 'react';
import { useListReorder } from '@ap/components';
import { cn } from '@ap/ui';

const [note, setNote] = useState('');
const reorder = useListReorder({
  ids: items.map(item => item.id),
  onMove: (id, toIndex) => {
    setItems(prev => {
      const rest = prev.filter(item => item.id !== id);
      rest.splice(toIndex, 0, ...prev.filter(item => item.id === id));
      return rest;
    });
    setNote(`${labelOf(id)}을(를) ${toIndex + 1}번째로 이동했습니다.`);
  },
});

<ul>
  {items.map(item => {
    const row = reorder.row(item.id);
    return (
      <li key={item.id} {...row.rowProps} className={cn(row.insertion === 'before' && 'border-t border-t-border-control', row.insertion === 'after' && 'border-b border-b-border-control')}>
        <span {...row.handleProps} role="presentation" aria-hidden className="cursor-grab touch-none">⋮⋮</span>
        <span>{item.label}</span>
        <button type="button" {...row.upProps}>위로</button>
        <button type="button" {...row.downProps}>아래로</button>
      </li>
    );
  })}
</ul>;
<p className="sr-only" aria-live="polite">{note}</p>;
```

## 입력과 반환값

- `useListReorder({ ids, onMove, animate })`:
  - `ids: readonly string[]`: 순서를 바꿀 수 있는 항목 ID 목록. `ids`에 없는 항목은 단추가 비활성화되고 끌기·키보드 이동 대상에서 빠진다.
  - `onMove(id, toIndex)`: 확정된 이동 의도를 0 기반 목표 색인 `toIndex`로 한 번 알린다. 핀·묶음·부분집합·저장 순서와 화면 읽기 안내는 호출자가 맡는다.
  - `animate?: boolean` (기본값 `false`): `true`로 두면 끌기 중 잡은 행이 포인터를 따라 세로로 움직이고 나머지 행이 모션 토큰(`base`·`standard`)으로 위아래로 비켜 놓일 자리만큼 빈칸을 연다(`insertion`은 항상 `null`). 놓으면 마지막으로 그려진 화면의 빈칸에 들어간다. 끄는 중에 행의 높이가 바뀌어도 그 자리는 그대로다. 순서가 바뀐 행은 지금 보이는 위치에서 새 자리로 미끄러진다. 포인터 이동은 목록을 다시 렌더하지 않는다. 줄어든 움직임 설정에서는 미끄러짐 없이 자리만 바꾸되 끌고 있는 행은 포인터를 그대로 따른다. **`animate: true`를 쓰는 목록 컨테이너(`<ul>` 등)는 자체 쌓임 맥락(`isolate` / `isolation: isolate`)을 두어야** 올라온 행(`z-index: 10`)이 목록 바깥의 창 크기 조절 손잡이나 주변 컨트롤을 가리지 않는다.
- `row(id): ListReorderRow`:
  - `dragging`: 해당 행의 손잡이를 잡거나 끄는 동안 `true`(`animate: true`에서는 4px 넘게 움직여 끌기가 시작된 뒤부터 `true`).
  - `insertion`: 끌고 있는 행이 이 행의 앞에 놓이면 `'before'`, 뒤에 놓이면 `'after'`, 아니면 `null`(4px 넘게 움직인 뒤부터, 자기 행에서는 항상 `null`, `animate: true`에서는 항상 `null`). 놓일 자리를 알리는 선을 그쪽에 그린다.
  - `rowProps`: 행 요소에 붙여 끌기 목표 위치 측정, `animate: true`일 때의 이동·올림(`transform`·`transition`·`z-index`) 적용, `Alt+ArrowUp`/`Alt+ArrowDown` 이동을 처리한다. 이미 처리된 키(`defaultPrevented`), 포털 등 행 바깥 DOM에서 온 키, 텍스트 입력 요소 안의 키는 가로채지 않는다.
  - `handleProps`: 끌기 손잡이에 붙인다. 손잡이에 `touch-none`을 준다. 없으면 터치와 펜 끌기를 브라우저가 스크롤로 가져간다. 손잡이가 없는 목록(`MatrixLevelOrder` 등)은 쓰지 않아도 된다.
  - `upProps`·`downProps`: 위/아래 단추에 붙인다(`ref`·`disabled`·`onClick`). 이동 뒤 같은 단추에 초점을 유지하고, 끝에 닿아 비활성화되면 반대 단추로 옮긴다. 초점은 이동을 반영한 그 렌더에서 잃었을 때만 되찾으므로 `onMove`에서 `ids`를 바로 바꾼다. 나중에 바뀐 순서에는 초점을 옮기지 않는다. 사람이 이미 다른 곳으로 옮긴 초점은 가져오지 않는다.
- `move(id, toIndex)`: 메뉴 명령(«맨 위로», «맨 아래로» 등)에서 명시적으로 이동을 요청한다. `onMove`를 부르고 `animate: true`에서는 그 행을 다른 행 위로 올려(`z-index`) 지나가게 한다. 외부에서 바뀐 순서는 어떤 행도 올리지 않는다.
- `cancel()`: 진행 중인 끌기를 커밋 없이 끝낸다. 목록의 주인(사용자, 표, 저장 목록)이 바뀌었는데 `ids`가 그대로일 수 있으면 `cancel()`을 부르거나 목록에 새 `key`를 준다.

## 초점이 있는 줄의 자리

`ids`의 순서가 바뀌기 전에 화면에 보이던 초점 줄은 바뀐 뒤에도 보인다. 누가 바꾸었는지(키, 되돌리기, 저장된 순서)와 색인이 그대로인지는 따지지 않는다. 키나 위/아래 단추로 옮긴 줄도 보이게 한다. 사람이 스크롤해 벗어난 줄은 따라가지 않고 보던 자리를 지킨다. 필요한 만큼만 스크롤한다.

## 끌기 규칙

- 주 버튼(`button === 0`)과 시작한 포인터 하나만 따르고, 4px를 넘겨 움직여야 끌기를 시작한다.
- 목록 자신의 가장 가까운 스크롤 영역(`overflow-y`가 `auto`·`scroll`·`overlay`인 가장 가까운 조상)이 실제로 넘칠 때만 가장자리(32px 안쪽)에서 자동으로 스크롤하며 놓일 자리를 다시 계산한다. 영역이 넘치지 않거나 없으면 바깥 페이지를 스크롤하지 않는다.
- 포인터를 놓을 때 한 번만 `onMove`를 부른다. `Escape`, 창 `blur`, 포인터 캡처 상실(`lostpointercapture`), `pointercancel`, 보조 버튼 입력, 손잡이 제거, 또는 끌기 중 `ids`의 순서나 구성이 바뀌면 커밋 없이 끝낸다.
- `animate: true`에서 자리잡기 도중 새 끌기나 키보드·메뉴 이동이 들어오면 기다리지 않고 현재 보이는 위치에서 바로 다음 움직임을 시작한다. 움직임은 보기 전용이며 순서와 초점은 첫 프레임부터 바로 맞는다.
