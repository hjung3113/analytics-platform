# 공개 API 하나를 더하는 순서

이 저장소에서 `@ap/*` SDK 패키지의 공개 내보내기 하나를 더하거나 바꾸고, PR이 통과하는 것까지 따라 하는 글입니다. 처음 하는 사내 개발자가 읽는 대상입니다. 규칙은 여기 다시 쓰지 않고 소유 문서로 잇습니다. 이 글은 순서와 명령만 알려 줍니다.

## 시작 전

- [packages/AGENTS.md](../../packages/AGENTS.md)와 [packages/sdk/AGENTS.md](../../packages/sdk/AGENTS.md)를 먼저 읽습니다. 뒤의 글이 공개 API 변경의 원본입니다.
- 바꿀 패키지의 `README.md`와 `AGENTS.md`를 읽습니다(`packages/sdk/<패키지>/`).
- 새 워크트리에서는 저장소 루트에서 `pnpm install`을 먼저 실행합니다.
- 이슈 하나에서 시작합니다. 변경 조각 파일 이름은 이슈 번호로 시작합니다.
- SDK 다섯은 `contracts`·`kernel`·`ui`·`components`·`shell`입니다([`tooling/sdk/sdk-exports.mjs`](../../tooling/sdk/sdk-exports.mjs) `SDK_PACKAGES`).

## 1. 내보내기 추가

- 코드는 `packages/sdk/<패키지>/src/`에 둡니다. 공개 API는 `src/index.ts`에서 명시적으로 내보냅니다([packages/AGENTS.md](../../packages/AGENTS.md)).
- 새 진입점(subpath)을 만들 때만 패키지 `package.json`의 `exports`에 더합니다. `exports`의 대상은 `./src/`로 시작해야 하고, 배포본에서는 `dist/` 대상으로 바뀝니다(`sdk-exports.mjs`의 `releaseSourceEntries`·`distTarget`). 저장소 안에서만 쓰는 진입점은 `WORKSPACE_ONLY_EXPORTS`에 둡니다.

## 2. 빌드

저장소 루트에서 실행합니다.

```sh
pnpm build --filter=@ap/app-host
```

`sdk:api`는 SDK 다섯과 `@ap/app-host`의 빌드된 `dist/` 선언을 모두 읽습니다. `@ap/app-host`가 SDK 다섯에 기대므로 이 명령 하나가 여섯을 순서대로 빌드합니다. 바꾼 패키지만 빌드하면 새 워크트리에서 3단계가 멈춥니다([`tooling/sdk/sdk-api-snapshot.mjs`](../../tooling/sdk/sdk-api-snapshot.mjs)).

## 3. 스냅샷 차이 보기

```sh
pnpm sdk:api --report
```

- 출력은 `tooling/sdk/api/<패키지>.<진입점>.api.txt`의 unified diff입니다. `-` 줄이 릴리스 기준, `+` 줄이 지금 빌드입니다.
- 지우거나 바꾼 줄이 있으면 4단계 조각에 이전 방법을 적습니다.
- `stale snapshot: …`은 진입점이 없어졌다는 뜻입니다.
- PR CI는 `--report`만 돌리고 실패하지 않습니다. 다만 `main` push CI는 `pnpm sdk:api --declared`로 엄격히 비교하므로, 조각의 둘째 칸에 빠진 패키지가 있으면 PR은 통과해도 병합 뒤 `main`이 실패합니다. `pnpm sdk:api --update`는 릴리스 담당자가 릴리스 때 돌리며, PR에서 돌리지 않습니다([`ci.yml`](../../.github/workflows/ci.yml)의 SDK public API snapshots 단계, [packages/sdk/AGENTS.md](../../packages/sdk/AGENTS.md)). `CHANGELOG.md`와 `tooling/sdk/api/*.api.txt`도 PR에서 고치지 않습니다.

## 4. 변경 조각 쓰기

`packages/sdk/changes/<이슈 번호>.md`를 만듭니다. 같은 이슈의 둘째 PR은 `packages/sdk/changes/<이슈 번호>-<이름>.md`를 따로 만듭니다. 두 PR이 한 파일을 같이 고치면 충돌하기 때문입니다. 형식은 [packages/sdk/changes/README.md](../../packages/sdk/changes/README.md)가 잇고 규칙은 [packages/sdk/AGENTS.md](../../packages/sdk/AGENTS.md)와 [`tooling/changes/fragments.mjs`](../../tooling/changes/fragments.mjs)에 있습니다.

- 파일 이름은 양수 이슈 번호(`3366.md`)나 `<이슈 번호>-<이름>.md`(`4934-strip.md`, 소문자 영문·숫자·단일 하이픈)입니다. 빈 파일은 안 됩니다.
- 내용은 [CHANGELOG](../../packages/sdk/CHANGELOG.md)와 같은 네 칸 표 줄입니다. 첫 칸은 `다음 릴리스 (#<이슈 번호>)`로 앞의 이슈 번호와 맞춥니다. 둘째 칸에 공개 API가 움직인 패키지를 모두 적습니다(`@ap/kernel`). 셋째 칸에 바뀐 것, 넷째 칸에 소비자가 할 일을 적습니다. 칸 안의 `|`는 `\|`로 씁니다.

```sh
pnpm sdk:changelog --check
```

`sdk:changelog passed: N row(s)`가 나오면 됩니다.

## 5. 검사

```sh
pnpm sdk:test
pnpm --filter @ap/<패키지> test
```

`sdk:test`는 `tooling/sdk/*.test.mjs`를 돌립니다.

## 6. 배포 모양이 바뀔 때

`exports`, CSS `@source`, `tsconfig.build.json`, 새 파일 종류를 건드리면 [packages/AGENTS.md](../../packages/AGENTS.md)의 Verification대로 둘을 이어 돌립니다.

```sh
pnpm sdk:pack --out <임시 폴더>
pnpm sdk:consumer-check <같은 폴더>
```

- `sdk:pack`은 아홉 패키지를 빌드하고 tarball과 `SHA256SUMS`를 만듭니다. `--out`은 없는 폴더나 빈 폴더여야 합니다([`tooling/sdk/sdk-pack.mjs`](../../tooling/sdk/sdk-pack.mjs)).
- `sdk:consumer-check`는 저장소 밖 임시 프로젝트에 tarball을 설치해 보고, 처음 실패한 단계 이름을 알려 줍니다([`tooling/sdk/sdk-consumer-check.mjs`](../../tooling/sdk/sdk-consumer-check.mjs)).

## 7. 함께 고칠 문서

| 문서 | 언제 |
| --- | --- |
| 패키지 `README.md` | 진입점·가져가는 것이 바뀔 때 |
| 패키지 `AGENTS.md` | 패키지 작업 규칙이 바뀔 때. 저장소 쪽 링크는 여기에 둡니다 |
| 계약 문서(`docs/contract/`)·ADR | 계약이 바뀔 때. 소유자는 [docs/AGENTS.md](../AGENTS.md) |

패키지 README는 tarball 안에 `package/README.md`로 실려 저장소 없이 읽힙니다. 그래서 상대 링크, `docs/`와 `AGENTS.md` 경로를 적을 수 없고 `http(s)` 링크와 `#앵커`만 됩니다([tooling/AGENTS.md](../../tooling/AGENTS.md) sdk/ tools, `sdk-pack.mjs`의 `assertReadme`). 어기면 `sdk:pack`이 패키지와 걸린 링크를 알려 주며 멈춥니다.

## 끝났다는 신호

- `pnpm sdk:api --report`가 낸 diff의 모든 패키지가 조각 둘째 칸에 적혀 있고 `pnpm sdk:changelog --check`가 통과한다(`main` push의 `pnpm sdk:api --declared` 기준).
- `pnpm sdk:test`와 패키지 `test`가 통과한다.
- 배포 모양을 바꿨다면 `pnpm sdk:pack`과 `pnpm sdk:consumer-check`가 통과한다.
- PR에서 고치지 않은 것: `packages/sdk/CHANGELOG.md`, `tooling/sdk/api/*.api.txt`.

## 다음에 읽을 것

- 해지·예고와 SDK 릴리스 단위: [ADR-0044](../adr/0044-sdk-source-in-platform-repo-released-separately.md), [ADR-0056](../adr/0056-sdk-release-github-release-tarballs.md)
- 저장소 밖에서 tarball을 받는 쪽: [시작 키트 안내](standalone-start-kit.md), [승인 릴리스 반입 묶음](../integration/approved-release-bundle.md)
- 도구 설정을 바꿀 때: [tooling/AGENTS.md](../../tooling/AGENTS.md)
