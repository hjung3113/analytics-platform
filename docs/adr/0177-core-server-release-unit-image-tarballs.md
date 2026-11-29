# 코어 서버 릴리스 단위는 태그마다 이미지 tar 셋과 SHA256SUMS를 공개 Release에 싣는다

상태: **Decided (2026-11-25)** — 코어 서버 릴리스 단위의 형태와 공개 경로.
- 결정자: 사용자(소유자) — 2026-11-25, [#2891](https://github.com/hjung3113/analytics-platform/issues/2891) 질문에 «ㅇㅋ 추천대로»(A안). 공개 경로는 같은 날 «공개 릴리즈 해도될듯 실제 쓰거나하기 시작하면 비공개로 돌릴거야 깃러브 프로결재하던지 해서 그외 ci이런것도 문제없게할게 때가되면»으로 공개 GitHub Release에 확정(#2891 코멘트).
- Scope: [#1701](https://github.com/hjung3113/analytics-platform/issues/1701), [#2865](https://github.com/hjung3113/analytics-platform/issues/2865). [ADR-0143](0143-release-units-and-compatibility-train.md)이 미룬 단위 3을 정한다.

## 맥락

[ADR-0143](0143-release-units-and-compatibility-train.md)은 릴리스 단위를 셋으로 정하고 «3. 코어 서버 이미지 + 마이그레이션 묶음»을 미뤘다. 다시 여는 조건은 [#151](https://github.com/hjung3113/analytics-platform/issues/151)의 사내 답이었고, 그 답(2026-11-12)은 «리눅스 Docker + 사내 npm 미러»다.

결정 당시 상태:
- main push CI(`ci.yml` «Backend images»)가 runtime·migrate 이미지를 빌드하지만 자산으로 내지 않는다.
- 웹 이미지는 `ops/platform-api/scripts/release/build-web-image.sh`가 만든다.
- `ops/platform-api/scripts/release/upgrade.sh`는 이미 호스트에 있는(`docker load`한) `platform-release-{backend,migrate,web}:<tag>` 셋을 받아 백업 → 마이그레이션 → 기동을 한다.
- 운영자는 저장소를 받아 직접 빌드한다. 사내 서버는 외부 레지스트리에 닿지 않는다.

## 결정

- **단위 3의 형태:** `ops/platform-api/scripts/release/pack-images.sh`가 만드는 다음 자산을 릴리스 태그마다 같은 Release에 싣는다.
  - `platform-release-backend`, `platform-release-migrate`, `platform-release-web` 세 이미지의 `docker save` 압축 tar(linux/amd64)
  - 각 이미지의 lockfile 기반 CycloneDX SBOM
  - 이미지 압축 tar와 SBOM 여섯 파일을 검증하는 `SHA256SUMS`
- **반입 절차:** [백업·복구·업그레이드](../../ops/platform-api/docs/release/backup-restore-upgrade.md)를 따른다.
- **마이그레이션은 migrate 이미지 안에 있다.** 별도 SQL 묶음은 내지 않는다. `upgrade.sh`가 이미 migrate 이미지의 journal로 현재 DB와 대조하고 적용한다.
- **같은 열차:** SDK·Host tarball과 같은 버전이다([ADR-0143](0143-release-units-and-compatibility-train.md) «같은 열차 N, 롤백용 N-1»). 이미지 셋은 앱 태그 `v<X.Y.Z>`의 Release에 싣는다(SDK tarball은 `sdk-v<X.Y.Z>`).
- **공개 경로:** 공개 GitHub Release. 이미지 안의 코드는 공개 저장소의 소스와 같고, 사내 값(주소·비밀)은 이미지가 아니라 운영자의 env 파일에 있다.
- **검사:** main push(또는 수동 실행) CI가 tar를 네트워크 없이 `docker load`하고 기동해 `/health/ready` 200을 확인한다. PR CI에는 넣지 않는다(루트 AGENTS.md §Verification).
- **한 릴리스의 마이그레이션은 더하기만 한다.** 테이블·열을 지우거나 이름·형을 바꾸거나 `NOT NULL`을 거는 단계는 다음 릴리스로 미룬다. 이유: 롤백(N-1)은 DB를 N 스키마에 둔 채 N-1 백엔드를 돌린다. 결정자: 팀장 — 2026-11-25(사내 운영 규칙이라 소유자 질문 아님). main push 검사는 [#2961](https://github.com/hjung3113/analytics-platform/issues/2961).
  - 공간 부여(#2765, #3252): v0.50 이하 콘솔의 부여 목록과 회수는 `saved_view.approve`의 공간 부여 행(`scope_kind: 'space'`)을 읽지 못한다. 그래서 새 공간 부여 쓰기는 배포 스위치 `PERMISSION_SPACE_GRANTS`(기본 `disabled`) 뒤에 둔다. 꺼져 있으면 단건·묶음 부여 모두 `409 conflict.space_grants_disabled`로 거절하고, 이미 있는 행은 계속 목록에 나오고 판정되며 회수된다. 켜는 조건: 롤백 대상 릴리스(N-1)가 공간 행을 읽고 회수할 것. v0.51부터 목록 스키마와 회수 감사 스키마가 공간 좌표를 받으므로(#3253) v0.51 이상으로만 롤백하는 설치에서 켤 수 있다. 이 조건은 [`space-grant-rollback.integration.test.ts`](../../apps/platform-api/src/__tests__/space-grant-rollback.integration.test.ts)가 판정한다: 공간 행이 있는 DB에서 필터 없는 전체 부여 목록을 그 릴리스의 콘솔 스키마로 읽고, 공간 행을 회수해 `permission_revoked` 감사를 남긴다. 이 파일은 v0.51.0부터 있는 모듈만 쓰므로 롤백 대상 태그 체크아웃에 그대로 복사해 돌릴 수 있다. #3282에서 N 스키마 DB에 대해 v0.51.0은 통과, v0.50.0은 공간 행 하나로 목록 파싱이 실패했다. 켜기 전 절차: 롤백 대상 태그를 체크아웃해 설치와 `build:schemas`를 하고, 이 파일을 `apps/platform-api/src/__tests__/`에 복사한 뒤, N 스키마로 마이그레이션한 검증 DB에 대해 돌린다. 실패하면 켜지 않는다. 쓰기 거절 자체는 `space-grants.integration.test.ts`의 «deploy switch off»가 고정한다.

## Considered Options

- **(A, 채택) 이미지 tar 셋 + SHA256SUMS를 같은 열차로.** 사내 서버는 레지스트리 없이 `docker load` → `upgrade.sh`로 올린다. 이미 있는 빌드와 업그레이드 경로를 그대로 쓴다.
- **(B) 소스 스냅샷만 내고 사내에서 빌드.** 사내에 빌드 도구와 npm 미러가 필요하고, 공개 쪽 CI가 확인한 이미지와 사내에서 돈 이미지가 같다는 보장이 없다.
- **(C) 현행(자산 없음).** 운영자가 저장소에서 직접 빌드한다. 사내 반입 경로가 정해지지 않은 채로 남는다.

## Deferred (구현 안 함)

- 이미지 서명·provenance. 이유: 무결성은 지금 `SHA256SUMS`로 SDK와 같은 수준이고, 서명 키의 소유와 보관이 정해지지 않았다. 다시 여는 조건: 사내 반입 절차가 서명을 요구할 때.
- linux/arm64 등 다른 아키텍처. 이유: #151 답의 대상은 리눅스 Docker 서버 하나다. 다시 여는 조건: 다른 아키텍처의 운영 호스트가 생길 때.
- 이미지 레지스트리 게시(GHCR 등). 이유: 사내 서버는 외부 레지스트리에 닿지 않아 tar가 반입 단위다. 다시 여는 조건: 사내 레지스트리 미러가 정해질 때([#232](https://github.com/hjung3113/analytics-platform/issues/232)).
- 비공개 전달 경로. 이유: 소유자가 공개 Release로 정했다(위 결정자 줄). 다시 여는 조건: 실사용 시작 때 저장소 비공개 전환 — 소유자(유료 요금제 등, 그때 CI 영향도 소유자가 정리). 그때 Release 자산의 공개 범위도 다시 본다.

## 결과

- 이미지 패키징(#2913), 오프라인 기동 검사(#2914), 이미지별 SBOM(#2963), 웹 산출물 검사(#2960), 마이그레이션 검사(#2961)와 이미지 왕복 시험(#2962)이 구현됐다. 태그의 자산 게시는 수동이다.
- 오프라인 기동 검사는 첫 설치 순서로 `/health/ready` 200을 확인한다(#2914). 운영자는 기존 설치를 업그레이드할 때 `upgrade.sh`를 쓴다.
