# 배포판 실행 안내

compose 파일별로 무엇을 어떤 순서로 띄우는지 한 곳에 모은 글입니다. 규칙과 이유는 [oidc-and-images.md](oidc-and-images.md)와 compose 머리 주석이 원본이고, 여기는 순서와 명령을 알려 줍니다. 모든 명령은 `ops/platform-api`에서 **Bash**로 실행합니다. zsh에서는 아래 `$P`가 한 단어로 읽혀 `no such file or directory`가 납니다. 먼저 `bash`를 실행하세요.

## 어떤 구성을 쓰나

| 하고 싶은 일 | compose 파일 | 시작 명령 |
| --- | --- | --- |
| 내 컴퓨터에서 서버를 개발한다 | `docker-compose.dev.yml` | 아래 「개발」 |
| 이미지가 제대로 도는지 로컬에서 한 번 확인한다 (가짜 로그인 서버 포함, 배포 금지) | `docker-compose.release.yml` | `bash scripts/release/image-smoke.sh`, 지울 때는 `--down` |
| 사내에 배포한다 | `docker-compose.production.yml` | 아래 「운영」 |

## 운영 (production)

한 번에 `up -d`로 끝나지 않습니다. 새 볼륨은 아래 순서를 한 번 거칩니다. 이미 도는 설치를 올릴 때는 [backup-restore-upgrade.md](backup-restore-upgrade.md)를 봅니다.

먼저 변수를 정합니다. 같은 Bash 창에서 이어서 씁니다.

```sh
PROJECT=platform-api
P="docker compose -p $PROJECT --env-file .env.production -f docker-compose.production.yml"
```

현재 어디까지 됐는지 모르겠으면 언제든 상태를 봅니다. 읽기만 하고 아무것도 바꾸거나 쓰지 않으며 비밀값은 출력하지 않습니다. 빠진 단계와 그 명령을 알려 줍니다.

```sh
bash scripts/release/stack-status.sh .env.production
```

| 순서 | 명령 | 하는 일 |
| --- | --- | --- |
| 1 | `cp .env.production.example .env.production`, `CHANGE_ME`를 모두 바꾸고 `chmod 0600 .env.production` | 설정 파일 |
| 2 | `bash scripts/release/production-preflight.sh .env.production` | 비밀값·주소 모양 검사. 통과해야 다음으로 갑니다 |
| 3 | `bash scripts/release/build-web-image.sh` | 웹 이미지(`edge`가 씀)를 만듭니다. 안 하면 `up`이 image not found로 멈춥니다. 필요한 베이스 이미지는 표 아래에 있습니다 |
| 4 | `$P run --rm set-role-passwords` | DB 로그인 비밀번호를 적용합니다 |
| 5 | `$P run --rm cutover` | 새 볼륨을 한 번 전환합니다. 반복해도 안전합니다 |
| 6 | `$P up -d` | 마이그레이션 → 버킷 준비 → backend → edge 순으로 뜹니다 |
| 7 | `$P run --rm bootstrap` | Workspace와 `system` 계정을 만듭니다 |
| 8 | `$P restart backend` | 플랫폼·업무 시스템 등록을 다시 합니다. bootstrap 전에 뜬 backend는 이 등록을 건너뜁니다 |
| 9 | 앞으로 Admin이 될 사람이 플랫폼 주소로 한 번 로그인 | 계정이 `user`로 생깁니다 |
| 10 | `$P run --rm set-actor-role --external-id <IdP sub> --role admin --reason "first admin"` | 최초 Admin을 부여합니다. 자세한 것은 [first-admin-bootstrap.md](first-admin-bootstrap.md) |

3번 빌드에는 베이스 이미지 둘이 필요합니다. `nginx:1.27.5-alpine`과, Brotli 사본을 만드는 `node:26.7.0-bookworm-slim`(빌드하는 서버의 CPU용)입니다. 서버에 이미 있거나 레지스트리에서 받을 수 있어야 합니다. 레지스트리에 닿지 않는 서버에서는 빌드하지 않고 릴리스의 이미지 묶음을 불러옵니다([backup-restore-upgrade.md](backup-restore-upgrade.md#upgrade)의 «From the release assets»).

### 배포 뒤 Brotli 확인

새로 배포하거나 올린 뒤 한 번 실행합니다. 첫 줄의 두 주소를 사내 ingress 뒤의 플랫폼 주소와 edge 주소(`EDGE_BIND`:`EDGE_PORT`)로 바꾸고, 두 주소에 모두 닿는 서버에서 실행합니다. 첫 화면에서 파일 경로 하나를 찾아 두 주소에 똑같이 요청합니다.

```sh
HOST=https://platform.example.com EDGE=http://edge.example.com:8080
JS=$(curl -fsS "$HOST/" | grep -o '/assets/[^"]*\.js' | head -n 1); if [ -n "$JS" ]; then for U in "$HOST" "$EDGE"; do echo "$U$JS"; curl -fsS -o /dev/null -D - -H 'Accept-Encoding: gzip, br' "$U$JS" | grep -iE '^(HTTP|content-(type|encoding))'; done; else echo "No asset path in the page at $HOST/: nothing was checked"; fi
```

상태가 200이고 `content-type`이 JavaScript인 응답만 봅니다. 다른 형식이나 다른 상태(예: ingress 로그인 화면)로는 압축 여부를 알 수 없습니다. `No asset path`가 나와도 마찬가지입니다.

- 플랫폼 주소에서 `content-encoding: br`가 나오면 Brotli로 압축한 파일이 사용자까지 갑니다. 없어도 화면은 정상이고 내려받는 양만 큽니다.
- edge에서만 `br`가 나오면 ingress가 원인입니다. 요청의 `Accept-Encoding`에서 `br`를 빼거나 응답을 풀거나 다시 압축합니다. ingress 담당자에게 `Accept-Encoding`과 `Content-Encoding`을 그대로 넘겨 달라고 요청합니다.
- 두 응답이 모두 200 JavaScript일 때만 서로 비교합니다. edge에서도 `br`가 없으면 저장소 루트에서 `node ops/platform-api/edge/brotli-image-check.mjs <image>`로 `edge`가 쓰는 이미지를 검사하고, 검사가 알려 주는 이유를 읽습니다. 응답이나 사본이 틀렸다는 이유(파일 경로가 함께 나옵니다)거나 `/usr/share/nginx/brotli`가 없다는 이유면 이 기능 전이거나 잘못 만든 이미지이니, 웹 이미지를 바꾸고 `edge`를 새로 띄웁니다. Docker 실행이나 정리에 실패했다는 이유면 그것을 해결하고 다시 검사합니다. 검사가 통과하면 이미지는 정상이고, 고른 파일이 압축해도 작아지지 않아 Brotli 사본이 없는 것입니다.

브라우저는 보통 HTTPS에서만 `br`를 요청합니다. HTTP로 접속하면 지금처럼 gzip을 받고 달라지는 것이 없습니다. 규칙은 [oidc-and-images.md](oidc-and-images.md#edge)의 Compression 항목에 있습니다.

### MinIO backend 키 분리·교체

운영 backend에는 root 키 대신 `STORAGE_S3_ACCESS_KEY_ID`·`STORAGE_S3_SECRET_ACCESS_KEY`를 줍니다. `minio-bootstrap`은 기존 `MINIO_IMAGE`의 `mc`로 버킷을 만들고, root 아래 서비스 계정을 생성하거나 같은 access key의 secret·정책을 갱신합니다. 이미지에는 `mc admin user svcacct add/edit/info`가 있어야 합니다. `mc`는 access key 3~20자, secret key 8~40자만 받습니다(`openssl rand -hex 8`, `openssl rand -hex 16`). 길이가 벗어나면 `production-preflight.sh`가 먼저 멈춥니다. 정책은 지정 버킷의 위치·목록 조회와 객체 get/put/delete와 실패한 multipart 업로드 중단만 허용하며, 다른 버킷·버킷 삭제·관리 API는 허용하지 않습니다. root 키는 MinIO 서버와 일회성 bootstrap에만 전달됩니다.

복구 pin 파일을 쓰는 기존 설치도 먼저 아래 1~2단계로 새 키를 설정합니다. 그 뒤 이 버전의 `upgrade.sh`를 실행하면 예전 `minio-bootstrap`의 backend 이미지 pin을 `MINIO_IMAGE`로 교체합니다. 아래 3단계처럼 bootstrap을 직접 실행할 때는 먼저 pin 파일에서 해당 서비스의 `image`를 현재 `MINIO_IMAGE`로 고칩니다. 아래의 `P` 정의가 그 pin 파일을 함께 넣습니다. 새 볼륨 복구는 객체 검증 뒤 같은 bootstrap을 실행하고 나서 backend 준비 상태를 확인합니다.

기존 설치는 다음 순서로 전환합니다. 버킷·객체·DB 데이터는 바꾸지 않습니다. `P`는 위 「운영」의 새 볼륨용 정의 대신 [oidc-and-images.md의 「Production stack」](oidc-and-images.md#production-stack)에 있는 정의를 씁니다.

1. `.env.production`을 안전한 위치에 백업하고, 두 `STORAGE_S3_*` 키를 새 난수로 채웁니다. root user/password와 각각 다른 값이어야 하며 파일은 0600으로 유지합니다.
2. `bash scripts/release/production-preflight.sh .env.production`을 실행합니다.
3. `$P run --rm minio-bootstrap`으로 계정·정책을 먼저 적용합니다. 실패하면 backend를 바꾸지 않고 이미지의 `mc` 지원과 설정을 확인합니다.
4. `$P up -d --force-recreate backend`로 새 키를 반영합니다. `restart`만으로 환경 변수는 바뀌지 않습니다. 첨부 파일 업로드·조회·삭제를 확인하고, 새 계정으로 다른 버킷 접근·버킷 삭제·관리 API가 거부되는지 확인합니다.
5. 종전 root 키가 backend에 노출되었던 설치는 점검 창에서 root password도 교체하고 `$P up -d minio minio-bootstrap`으로 두 컨테이너를 새 password로 다시 만듭니다. `$P ps -a minio-bootstrap`의 STATUS가 `Exited (0)`이어야 합니다. 다른 종료 코드면 `$P logs minio-bootstrap`에서 원인을 찾아 고치고, 점검 창이 끝나기 전에 위 `up -d` 명령을 다시 실행합니다. `run --rm minio-bootstrap`만 실행하면 기존 `minio-bootstrap` 컨테이너에 예전 password가 남습니다. 백업 작업의 root 설정도 함께 맞춥니다.

다음 서비스 키 교체는 새 access key로 1~4단계를 반복한 뒤, 이전 서비스 계정을 관리자가 `mc admin user svcacct rm <alias> <old-access-key>`로 폐기합니다. 같은 access key의 secret만 갱신하면 계정 갱신과 backend 재생성 사이에 기존 프로세스의 요청이 실패하므로 점검 창에서만 수행합니다. 실패 시 이전 서비스 키와 정책을 bootstrap으로 복구하고 backend를 재생성합니다.

### `up -d`로 뜨는 것과 따로 돌리는 것

| 서비스 | 어떻게 뜨나 | 하는 일 |
| --- | --- | --- |
| `postgres` | `up -d` | 데이터베이스 |
| `migrate` | `up -d`가 자동으로 한 번 돌림 | 스키마 적용. 끝나야 backend가 뜹니다 |
| `minio` | `up -d` | 첨부 파일 저장소 |
| `minio-bootstrap` | `up -d`가 자동으로 한 번 돌림 | 버킷과 버킷 전용 서비스 계정을 준비합니다. 끝나야 backend가 뜹니다 |
| `backend` | `up -d` | API |
| `edge` | `up -d` | 웹과 `/api`·`/auth`를 한 주소로 내보내는 nginx. 이 서비스만 바깥에 열립니다 |
| `set-role-passwords` | 프로파일 `roles`, `run --rm`으로만 | 4단계 |
| `cutover` | 프로파일 `cutover`, `run --rm`으로만 | 5단계 |
| `bootstrap` | 프로파일 `bootstrap`, `run --rm`으로만 | 7단계 |
| `set-actor-role` | 프로파일 `admin`, `run --rm`으로만 | 10단계 |

이 표의 번호는 이 글 안에서만 씁니다. [oidc-and-images.md](oidc-and-images.md)의 「Production stack」은 같은 순서를 1~7(1a·4a 포함)로 셉니다. 복구한 프로젝트는 그쪽의 `PIN` 정의를 따릅니다. 이 글의 `$P`는 `PIN` 없는 기본 구성만 봅니다.

프로파일 뒤의 네 서비스는 `up -d`로 실행되지 않습니다. 위 표의 `run --rm` 명령으로만 돕니다. `run`은 해당 프로파일을 알아서 켭니다.

### MinIO

운영 구성에서 MinIO는 별도 지정 없이 `up -d`로 함께 뜹니다. 버킷도 `minio-bootstrap`이 만듭니다. `.env.production`의 `MINIO_ROOT_USER`·`MINIO_ROOT_PASSWORD`와 별도 backend 계정인 `STORAGE_S3_ACCESS_KEY_ID`·`STORAGE_S3_SECRET_ACCESS_KEY`를 채웁니다. 설정·교체 순서는 위 「MinIO backend 키 분리·교체」를 따릅니다.

빠졌을 때 나타나는 증상:

- MinIO나 버킷 준비가 안 끝나면 backend가 뜨지 않습니다(`minio-bootstrap` 완료에 의존).
- 떠 있는 동안 저장소에 닿지 않으면 `GET /health/ready`가 503이고 `checks.storage`가 `fail`입니다.
- `stack-status.sh`가 `minio`와 `minio-bootstrap` 줄을 `[todo]`로 알려 줍니다.

### MinIO 이미지

저장소는 배포용 MinIO 이미지를 고정하지 않습니다. 사이트마다 env 파일의 `MINIO_IMAGE`에 이미지를 적습니다(사내 값 `bitnami/minio:2024.7.16-debian-12-r0`). 값이 없으면 compose가 시작을 거부합니다. 이미지가 서버에 있으면 그대로 쓰고, 없으면 일반 pull을 시도합니다.

1. `MINIO_IMAGE`를 `.env.production`에 적습니다.
2. 서버 CPU와 아키텍처가 같은지 확인합니다(대개 `linux/amd64`).

       docker image inspect --format '{{.Os}}/{{.Architecture}}' "$MINIO_IMAGE"

3. `stack-status.sh`의 `image …` 줄이 `[ok]`인지 봅니다. 값이나 이미지가 없으면 같은 자리에 `[todo]`로 할 일을 알려 줍니다.

compose는 MinIO를 `entrypoint: ["minio"]`와 root로 띄웁니다. Bitnami 이미지의 기본 진입 스크립트는 `server` 명령을 실행하지 못하고, 기본 사용자 1001은 root 소유인 `/data` 볼륨에 쓰지 못하기 때문입니다.

개발 구성의 기본값은 공개로 받을 수 있는 같은 이미지 `bitnamilegacy/minio:2024.7.16-debian-12-r0`입니다. 상위 MinIO는 보관 처리되어 보안 업데이트가 없습니다.

백업 스크립트의 `mc`도 이 이미지를 `--pull never`로 씁니다. `MINIO_IMAGE`가 없거나 이미지가 서버에 없으면 `backup.sh`·`restore.sh`가 아무것도 멈추기 전에 거부하고 할 일을 출력합니다(`BACKUP_MC_IMAGE`로 다른 로컬 사본을 지정할 수 있음).

이미지 출처(tar를 어디서 구하는가)는 아직 정해지지 않았습니다([#1617](https://github.com/hjung3113/analytics-platform/issues/1617)). 이 절은 tar가 있을 때 옮기는 방법만 다룹니다.

### 최초 Admin의 한계

Admin이 되어도 **Scope가 필요한 분석 메뉴는 열리지 않습니다.** 실서버에서는 사이트·방 단위 Scope 부여가 아직 설계 중이라([#1087](https://github.com/hjung3113/analytics-platform/issues/1087)) 그 메뉴는 부여가 생길 때까지 닫혀 있습니다. 이것은 구성 결함이 아니라 현재 한계입니다. Admin 화면(권한, 시스템, 플랫폼 관리)은 열립니다.

### 상태 점검 스크립트

`scripts/release/stack-status.sh [env 파일]`은 다음을 봅니다. `PROJECT` 환경 변수로 프로젝트 이름을 바꿉니다(기본 `platform-api`). 그 프로젝트의 pin 파일이 있으면 첫 줄에 출력하는 `P`에 함께 넣습니다. 이때는 상태만 보여 주고, 시작 명령 대신 [복원한 설치를 시작하는 절](backup-restore-upgrade.md#starting-a-restored-installation)을 알려 줍니다. 이미지 3개는 pin 파일이 ID로 가리키므로 확인하지 않습니다.

- 설정 파일이 preflight를 통과하는가, 이미지 3개가 있는가
- postgres, minio, backend, edge가 떠 있는가, `migrate`·`minio-bootstrap`이 정상 종료(exit 0)했는가
- Workspace 행, `system` 계정, 로그인한 사람 수, Admin 수 (개수만 읽음)

볼 수 없는 것: 역할 비밀번호 적용 여부(4단계는 반복해도 안전), bootstrap 뒤 backend를 다시 시작했는가(8단계). 모든 단계가 끝났으면 0, 하나라도 남았으면 1로 끝납니다.

## 개발 (dev)

개발 구성은 Postgres와 MinIO를 띄우고, 로그인 서버(Keycloak)와 메일 확인(mailpit)은 `--profile auth`를 줄 때만 뜹니다. 명령은 [docker-compose.dev.yml](../../docker-compose.dev.yml) 머리 주석이 원본입니다.

- `docker compose -f docker-compose.dev.yml up -d`로 Postgres와 MinIO가 뜹니다. 새 볼륨은 그 주석대로 `cutover-0076-platform-identity.sh all`과 `pnpm --filter @ap/platform-api db:seed`를 이어서 돌립니다.
- 개발 구성에서는 MinIO가 뜨지만 **버킷은 손으로 한 번 만듭니다**(운영과 달리 자동이 아닙니다). 이 명령은 `STORAGE_S3_ENDPOINT`·`STORAGE_S3_REGION`·`STORAGE_S3_BUCKET`·`STORAGE_S3_ACCESS_KEY_ID`·`STORAGE_S3_SECRET_ACCESS_KEY`·`STORAGE_S3_FORCE_PATH_STYLE`을 환경 변수로 읽습니다(값은 개발 compose의 MinIO 계정과 `localhost:9000`): `pnpm --filter @ap/platform-api exec tsx src/cli/storage-bootstrap.ts`
- 로그인 서버가 필요하면 `docker compose -f docker-compose.dev.yml --profile auth up -d`. 절차는 [keycloak-interim-idp.md](keycloak-interim-idp.md)입니다.

> 이 절은 compose 주석과 코드를 옮겨 쓴 것이고, 위 MinIO 이미지 문제([#1617](https://github.com/hjung3113/analytics-platform/issues/1617)) 때문에 이번에 따라 해 보지 못했습니다.

## 로컬 스모크 (release)

`bash scripts/release/image-smoke.sh`가 이미지를 만들고 Postgres, 가짜 로그인 서버, MinIO, backend를 순서대로 띄워 확인합니다. 정리는 `bash scripts/release/image-smoke.sh --down`입니다. 세부는 [oidc-and-images.md](oidc-and-images.md) 앞부분입니다. 이 구성은 배포하지 않습니다.

> 이 절도 같은 이유로 이번에 실행해 보지 못했습니다.

## 주의

- 프로젝트 이름을 바꿔도 볼륨 이름은 따로 정해져 있습니다. `RELEASE_POSTGRES_VOLUME`·`RELEASE_MINIO_VOLUME`의 기본값이 옛 설치(`feedbackops-release-1060_…`)를 가리키므로, 연습용으로 띄웠다가 `down -v` 하면 **같은 이름의 기존 데이터 볼륨이 지워집니다.** 연습 전에 두 변수를 다른 이름으로 지정하세요. 자세한 것은 oidc-and-images.md의 「Existing installs: data volumes」입니다.
- `.env.production`과 `docker compose config` 출력을 티켓이나 로그에 붙이지 않습니다.

## 메뉴 조립 연결 (선택, #1881)

기본 비활성입니다. 저장소 밖에서 만든 메뉴 조립(선언 묶음·스냅샷·데이터 서버 연결)을 운영 스택에 붙입니다. 운영 compose 원본이 이미 `MENU_*`를 비어 있는 기본값으로 backend에 넘기고 읽기 전용 마운트 둘을 갖고 있으므로, `.env.production`만 채우면 됩니다. override 파일 없이 원본 하나로 끝나게 하려고 원본에 둔 것입니다. 따로 쓰는 override 파일이 있으면 `upgrade.sh`와 `backup.sh`를 부를 때 `BK_COMPOSE_OVERRIDE`에 그 경로를 줍니다.

1. 호스트에 디렉터리 둘을 만듭니다. 선언 묶음(`menu-declarations.json`), 앱 빌드가 쓴 `menu-declarations.snapshot.json`, 교체할 `platform-systems.json`(선택)은 `MENU_ASSEMBLY_DIR`에, 전달기 신원 키는 `MENU_KEY_DIR`에 둡니다. 신원 키는 묶음에 envelope 목적지가 있을 때만 필요합니다(연결기만 쓰는 묶음은 키 없이 올라갑니다). 키 파일은 backend 컨테이너의 실행 사용자(이미지의 `USER node`, 보통 uid/gid 1000)가 읽어야 합니다. 마운트는 호스트의 소유자·모드를 그대로 가져가므로 `chown -R 1000:1000 "$MENU_KEY_DIR" && chmod 0700 "$MENU_KEY_DIR" && chmod 0600 "$MENU_KEY_DIR"/<키 파일>`처럼 맞춥니다. 운영자 계정으로 읽힌다고 컨테이너에서 읽히는 것은 아닙니다(root 소유 0600이면 읽지 못합니다). 다른 uid로 실행하면 `.env.production`에 `MENU_RUNTIME_UID`·`MENU_RUNTIME_GID`를 적어 preflight가 그 사용자로 검사하게 합니다.
2. `.env.production`에 [`.env.production.example`](../../.env.production.example)의 `MENU_*` 항목을 채웁니다. 파일 경로는 컨테이너 안 경로입니다(`/menu-assembly/…`, `/menu-identity/…`). 교체 업무 시스템 파일은 `PLATFORM_SYSTEMS_FILE=/menu-assembly/platform-systems.json`.
3. `scripts/release/production-preflight.sh .env.production`이 묶음·스냅샷이 호스트에 있고 읽히는지 봅니다. `MENU_IDENTITY_KEY_FILE`을 적었다면 그 파일이 있는지, world-readable이 아닌지, backend 실행 사용자가 읽을 수 있는지, 키 id가 함께 있는지도 봅니다. 키가 필요한지(envelope 목적지가 있는지)는 서버가 묶음을 읽고 판단하며, 필요한데 없으면 기동하지 않습니다(fail closed). 스냅샷에 있는데 서버가 제공하지 않는 엔드포인트도 이 단독 실행이 아니라 기동 때 거부됩니다. backend 로그의 `this server does not serve` 줄 끝에 빠진 id가 모두 JSON 배열로 나옵니다. id마다 정합니다. 제공할 id는 묶음의 `endpoints`와 `endpointOwners`에 추가하고, 일부러 제공하지 않을 id만 `unimplementedEndpoints`에 적습니다. 이미 도는 설치를 올릴 때는 `upgrade.sh`가 서비스를 멈추기 전에 새 이미지로 `backend` 서비스의 일회용 컨테이너를 띄워 묶음과 스냅샷을 검사하고, 빠진 id가 있으면 같은 줄을 보여 주고 멈춥니다. 검사하지 않는 것과 롤백은 [업그레이드 절차](backup-restore-upgrade.md#upgrade)를 따릅니다.
4. `$P up -d`로 backend를 다시 만듭니다. `P`는 [oidc-and-images.md의 「Production stack」](oidc-and-images.md#production-stack)에 있는 정의를 씁니다. 복원한 설치의 프로젝트 이름과 pin 파일이 들어갑니다. `restart backend`는 컨테이너를 만들 때의 환경 변수와 마운트를 그대로 쓰므로 `.env.production`을 고친 뒤에는 반영되지 않습니다. 같은 설정에서 마운트된 파일 내용만 바꿨을 때만 `restart backend`로 다시 읽힙니다.

`MENU_DECLARATIONS_FILE`을 비우면 서버의 조립 처리와 위 preflight 검사만 꺼집니다. 두 마운트는 compose에 그대로 남아 있어(비운 경우 빈 `menu-assembly/`) 디렉터리 내용은 backend에서 읽을 수 있는 상태이므로, 키를 쓰지 않는다면 `MENU_KEY_DIR`을 키가 없는 디렉터리로 두세요. `docker compose config`에는 키 경로·URL이 나오므로 [주의](#주의)대로 붙이지 않습니다.

### 이미 빌드한 web dist로 edge 이미지 만들기

저장소 밖 조립은 `vite build --mode real`로 만든 `dist/`(그 안에 `menu-declarations.snapshot.json`)를 갖습니다. 같은 커밋의 이 저장소에서 한 명령으로 같은 `apps/platform-web/Dockerfile`·nginx edge 설정에 얹습니다.

```sh
bash scripts/release/build-web-image.sh --dist /path/to/dist --tag <tag>   # platform-release-web:<tag>
```

베이스 이미지는 [운영](#운영-production) 3번과 같은 둘이 필요합니다. 릴리스의 이미지 묶음에는 이 `dist`가 없으므로, 레지스트리에 닿지 않는 서버라면 닿는 곳에서 이 명령으로 만든 뒤 `docker save`와 `docker load`로 옮깁니다. `--tag`를 생략하면 `:local`입니다(저장소 안 빌드와 같은 태그). `dist/index.html`이 없으면 빌드 전에 멈춥니다. `MENU_DECLARATIONS_FILE`을 설정한 설치에만 다음 조건이 적용됩니다. `upgrade.sh`가 서비스를 멈추기 전에 이 `dist`의 스냅샷, 그 스냅샷에 맞춰 소유자 행까지 채운 묶음, 새 backend 이미지가 서로 맞아야 합니다. 어긋나면 `upgrade.sh`가 서비스를 멈추기 전에 멈춥니다. 이전 묶음과 스냅샷은 덮어쓰지 말고 릴리스별 경로에 함께 두었다가 롤백할 때 둘 다 되돌립니다([절차](backup-restore-upgrade.md)). 설정하지 않은 설치에는 묶음과 스냅샷 준비도, 그 롤백도 필요 없습니다. 이어서 backend·migrate 이미지를 같은 `<tag>`로 준비하고 `BACKUP_ROOT=… bash scripts/release/upgrade.sh <tag>`를 실행하면 세 이미지가 함께 `:local`로 올라갑니다. 저장소 안 빌드 경로(인자 없음)는 바뀌지 않았습니다.

## 원문 창 Source 연결 (선택, #1817)

기본 비활성입니다. [서버 Source 설정](../../../../apps/platform-api/README.md#optional-source-window-provider-1817)의 세 환경 변수와 grant 파일을 준비합니다. 환경 변수의 경로는 backend 컨테이너 안의 경로입니다. 운영 compose 원본을 유지하고 배포별 override의 backend `environment`에 세 변수를 명시하며, Source 루트와 grant 파일의 부모 디렉터리를 읽기 전용으로 마운트합니다. 부모 디렉터리를 마운트해야 호스트의 grant 파일 원자 교체가 컨테이너에 반영됩니다. Linux `/proc/self/fd` 접근이 필요합니다.

Source 소유자별 루트에는 공개 가능한 fixture 또는 해당 소유자가 관리하는 원문만 둡니다. grant 파일은 일반 사용자에게 공개하지 않습니다. Round에 실제 바이트의 SHA-256·파일 순서를 등록한 뒤, 조회 권한과 정확한 workspace·actor·owner grant를 가진 계정으로 EvidenceRef 링크의 원문 창을 확인합니다. grant 제거 후 다음 요청과 읽기 도중 철회도 확인합니다. 실제 사내 mount·ACL 적합성 확인 전에는 운영 연동 완료로 판정하지 않습니다.
