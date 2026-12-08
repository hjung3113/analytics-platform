# 첫 메뉴 화면 만들기

이 저장소의 `menus/`에 읽기 전용 분석 메뉴 하나를 만드는 사람을 위한 글입니다. 만드는 순서와 단계마다 사람이 정할 것은 [메뉴 개발 흐름](../design/menu-dev-flow.md)이 정하고, 에이전트의 [`menu-dev` 스킬](../../.agents/skills/menu-dev/SKILL.md)이 결정을 하나씩 묻고 메뉴 명세에 적습니다. 이 글은 흐름을 시작하는 법과 흐름 밖의 일만 알려 줍니다.

실제 메뉴는 사내에서 새로 만들고, 이 저장소의 메뉴는 플랫폼 계약을 확인하는 견본입니다([루트 AGENTS.md](../../AGENTS.md)). 사내 조립 저장소에서 메뉴를 만든다면 [시작 키트 안내](standalone-start-kit.md)를 봅니다.

## 시작 전

- Node 26.7.0, pnpm 11.1.1. 저장소 루트에서 `pnpm install`을 한 번 돌렸을 것.
- 새 화면이나 새 그룹은 이슈에서 시작합니다([루트 AGENTS.md](../../AGENTS.md) Workflow).

## 1. 흐름 시작

에이전트에게 «새 메뉴 만들자»라고 말합니다. 에이전트는 업무 시스템과 그룹을 묻고 명세 `menus/<업무 시스템>/<그룹>/docs/<메뉴>.md`를 만든 뒤 단계 1부터 묻습니다. 다른 날 이어서 할 때는 «메뉴 이어서»나 명세 경로를 말합니다. 명세가 유일한 상태라 어느 세션에서든 이어집니다.

지금 어느 단계인지는 언제든 이렇게 봅니다.

```sh
pnpm -s menu:status menus/<업무 시스템>/<그룹>/docs/<메뉴>.md
```

처음부터 끝까지 간 견본: [Wafer 실행 건수 명세](../../menus/mars/wafer-runs/docs/wafer-run-count.md).

## 2. 화면 확인

단계 5가 메뉴 뼈대를 만든 뒤부터 개발 서버에서 화면이 뜹니다.

```sh
pnpm dev
```

브라우저에서 `http://127.0.0.1:5173/<업무 시스템>/<메뉴 id>`를 엽니다. 실제 경로는 명세 `## 5.`의 `pnpm gen:menu` 줄과 메뉴의 `src/index.ts`에 있습니다.

## 3. 연습한 그룹 지우기

단계 5에서 생성만 하고 파일을 더하지 않은 그룹은 생성기로 되돌립니다.

```sh
pnpm gen:menu --remove <그룹>
pnpm install
```

생성한 패키지와 배선 줄, CODEOWNERS 줄을 되돌리고, 생성 전부터 있던 명세 폴더 `docs/`는 남깁니다. 손으로 더한 파일이 있으면 생성기가 거부하므로 git으로 되돌립니다. `GROUPS` 행은 직접 지웁니다.

## 다음에 읽을 것

- 화면 규칙의 원본: [페이지 작성 가이드](../../apps/platform-web/README.md#페이지-작성-가이드-consumer-규칙), [menus/AGENTS.md](../../menus/AGENTS.md)
- 서버에 실제 엔드포인트를 붙이는 사람: [사내 적용 가이드](../integration/in-house-rollout.md), [실서버 연결 체크리스트](../integration/real-server-checklist.md)
- 쓸 수 있는 공통 부품: [`@ap/components`](../../packages/sdk/components/README.md), [`@ap/ui`](../../packages/sdk/ui/README.md)
