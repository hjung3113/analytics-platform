#### FormSurface

Dialog·Sheet·상세 패널·페이지의 쓰기 폼은 `@ap/ui`의 `useFormSurface`와 `FormSurfaceSubmit`을 쓴다. 플랫폼 셸이 Kernel 이동 가드와 확인 대화상자를 함께 연결한다. 독립 폼도 같은 닫기 질문과 새로고침·탭 닫기 보호를 쓴다. 자체 라우터를 가진 호스트는 떠나기 질문을 표시하는 경우에만 주소 가드를 연결한다. 페이지 배치는 `@ap/ui`의 `FormLayout`에 맡긴다.

- `values`에 현재 입력, `defaults`에 Scope·Context·진입점으로 알아낸 초깃값을 넘긴다. 훅은 최상위 칸을 비교한다. 배열·문서·폼 라이브러리의 변경 여부는 `dirty`로 선언한다. 항목이 바뀌면 해당 항목의 폼으로 다시 연다.
- 실제 `form`에 `formProps`를 놓고 `FormSurfaceSubmit`에 `submitProps`와 단추 라벨을 넘긴다. 폼과 함께 `surface.confirmation`을 렌더링해 닫기 질문과 가드를 연결한다. `onSubmitAttempt`에서 이전 쓰기 결과를 비우고 `validate(values)`는 칸별 메시지를 돌려준다. `errors`는 `FormField`에, 서버의 칸 거절은 `setServerErrors`에 넘긴다. `disabledReason` 문자열은 단추 옆에 보이며, 기존 안내를 연결할 때는 `{ describedBy }`를 넘긴다. 단추를 누르면 검증이 실행된다. 앱이 쓰기를 할 수 없는 사유는 유효한 입력의 전송만 막는다.
- `onSubmit(values)`에서 쓰기를 실행하고 저장이 끝나는 Promise를 돌려준다. `pending` 동안에는 전송한 입력을 바꿀 수 없게 하고, 제출 단추는 포커스를 유지한 채 진행 상태를 알린다. 실패 메시지는 입력 곁 한 곳에서 알린다. 성공 결과는 필요할 때 `useActionOutcome`에 넘긴다. 저장 성공 뒤 주소를 바꾸기 직전 `markSaved()`를 호출한다. 저장 뒤에도 폼을 열어 두면 입력을 초기화하거나 저장된 값을 변경 여부의 새 기준으로 삼는다.
- FormSurface는 초안을 복원하지 않는다; 긴 글 초안은 WP-1b

| 나가는 길 | 연결 |
| --- | --- |
| Dialog·Sheet의 Esc·✕·바깥 클릭 | `modal: true`와 `onClose`를 선언한다. Radix Root의 `onOpenChange`, Content의 `onOpenAutoFocus`를 훅 반환값에 연결한다. |
| 상세 패널 Esc·✕, 행 교체, 취소 | 패널의 닫기 및 교체 콜백을 `requestExit(proceed)`에 넘긴다. 확장 패널은 패널의 기존 Esc 우선순위를 따른다. |
| 폼을 감싼 화면의 탭·행·필터 변경 | 폼이 `FormExitRef`에 `requestExit`를 넣고 닫힐 때 `null`로 비운다. 감싼 화면은 `requestFormExit(ref, proceed)`로 바꾼다. 열린 폼이 없으면 바로 `proceed`를 부른다. |
| 페이지 폼의 Esc | `onClose`에서 취소 동작을 선언한다. 요청 페이지처럼 머무르는 페이지는 입력을 초기화한다. |
| Kernel 주소 이동 | `useUnsavedGuard`가 푸시와 뒤로·앞으로를 보류하고 셸이 같은 질문을 하나 올린다. Kernel이 확정한 이동을 다시 실행하기 전에 `onRouteDiscard`로 폼 상태를 정리한다. 생략하면 `onClose`를 쓴다. `onClose`가 URL을 쓰는 폼은 URL을 쓰지 않는 `onRouteDiscard`를 따로 연결한다. 같은 화면의 주소가 바뀌어도 남아 있는 폼은 `leaves: 'path'`를 넘겨 다른 화면으로 갈 때만 묻는다. 특정 페이지 키가 바뀔 때만 폼이 사라지면 `leaves: { pageKeys }`를 넘겨 다른 화면이나 지정한 키가 바뀔 때만 묻는다. 생략하면(`'address'`) 조회 키만 바뀌어도 묻는다. 버린 뒤에도 폼이 남아 있고 쓴 글이 있으면 다음 이동에서 다시 묻는다. 주소 교체와 보드 칸 이동은 [Kernel 이동 가드](../kernel/06-05-url-contract.md#64-url-계약-decided-필드명enum-문자열은-candidate)를 따른다. |
| 새로고침·탭 닫기 | `beforeunload`를 등록한다. 브라우저가 질문과 단추를 그린다. |

쓰기 대화상자 연결 예시

```tsx
import { useState } from 'react';
import {
  Dialog, DialogContent, DialogDescription, DialogTitle,
  FormField, FormSurfaceSubmit, Input, useFormSurface,
} from '@ap/ui';

function NameDialog({ close, save }: {
  close: () => void;
  save: (name: string) => Promise<boolean>;
}) {
  const [name, setName] = useState('');
  const [failed, setFailed] = useState(false);
  const surface = useFormSurface({
    modal: true,
    values: { name },
    defaults: { name: '' },
    onClose: close,
    onSubmitAttempt: () => setFailed(false),
    validate: ({ name }) => name.trim() ? {} : { name: '이름을 입력하세요.' },
    onSubmit: async ({ name }) => {
      let saved: boolean;
      try {
        saved = await save(name.trim());
      } catch {
        saved = false;
      }
      if (!saved) {
        setFailed(true);
        return;
      }
      surface.markSaved();
      close();
    },
  });
  return (
    <Dialog open onOpenChange={surface.onOpenChange}>
      <DialogContent onOpenAutoFocus={surface.onOpenAutoFocus}>
        <DialogTitle>이름 입력</DialogTitle>
        <DialogDescription>저장할 이름을 입력하세요.</DialogDescription>
        <form {...surface.formProps}>
          <FormField label="이름" error={surface.errors.name}>
            {control => <Input {...control} value={name} readOnly={surface.pending}
              onChange={event => {
                setName(event.target.value);
                surface.clearError('name');
              }} />}
          </FormField>
          {failed && <p role="alert">이름을 저장하지 못했습니다.</p>}
          <FormSurfaceSubmit {...surface.submitProps}>저장</FormSurfaceSubmit>
        </form>
      </DialogContent>
      {surface.confirmation}
    </Dialog>
  );
}
```

첫 입력 칸에 포커스를 두고, 한 줄 칸의 Enter는 브라우저 폼 제출을 따른다. Ctrl/Cmd+Enter는 폼의 제출 단추를 실행한다. 키를 길게 눌러 생기는 반복 입력과 IME 조합 입력은 제출하지 않는다. Esc는 가장 위 층이 받는다. 메뉴는 자체 버리기 질문, 자체 제출 단축키, 제출 단추의 `disabled`, 브라우저 검증을 붙이지 않는다.

