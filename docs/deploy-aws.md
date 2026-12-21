# 운영 배포 (AWS EC2 · ALB · GitHub Actions → S3 → SSM)

Argus 운영 배포와 같은 모양이다. GitHub Actions 가 OIDC 로 AWS 역할을 받아 묶음을 S3 에 올리고, SSM RunCommand 로 서버에서 `deploy/remote-install.sh` 를 실행한다. 서버 요청은 DEVOPS-6837.

```
Slack 서버 · 사용자 브라우저
  → https://slack.whatap.io (ALB, TLS)
  → EC2 1대   :3000  /slack/*  /  /privacy  /terms  /support
              :3901  /oauth/start  /oauth/callback
EC2 → slack.com · service.whatap.io(와탭 로그인, 그리고 front /argus 를 거쳐 Argus)
```

봇은 Argus 를 직접 부르지 않는다. 사용자 토큰은 front 의 `/argus/v1/**` 로만 보내고, front 가 경로마다 scope 를 확인한 뒤 내부 Argus 로 넘긴다. 그래서 봇 서버에서 Argus 내부 ALB 로 가는 연결(보안그룹 규칙)은 필요 없다. 나가는 연결은 443 뿐이다.

반드시 1대다. SQLite 파일과 진행 중인 로그인 상태(메모리)를 프로세스 하나가 들고 있어서 여러 대·오토스케일·서버리스는 안 된다.

## 묶음

`deploy/package.sh <arm64|x64> <출력>` 이 만든다 (CI 와 배포 워크플로가 같은 스크립트를 쓴다).

- `node/bin/node`: nodejs.org 공식 linux 바이너리(Node 22, SHASUMS256 대조). 배포 확인(서비스 계정으로 Node 22·better-sqlite3 로드)과 `load-secrets.sh`·`backup.sh` 가 쓴다. 서비스를 실행하는 Node 는 서버 unit 의 `ExecStart` 가 정한다(운영 서버는 서버에 설치한 Node 22). better-sqlite3 는 Node 메이저 판마다 따로 빌드되므로 묶음의 메이저 판을 바꿀 때는 DevOps 와 맞춘다.
- `node_modules`: 운영 의존성만. better-sqlite3 는 대상 아키텍처 prebuilt 이고, 모든 `.node` 의 ELF 아키텍처를 확인한다.
- `BUILD-INFO`: 커밋·아키텍처·Node 판·필요한 glibc(현재 2.29 이상). 서버가 자기 아키텍처와 대조한다.
- 크기: 압축 약 55MB, 풀면 약 195MB. 서버에는 최근 5개 판을 남긴다.

CI(`ci.yml`)는 PR 마다 두 아키텍처 묶음을 만들어 ubuntu 22.04 컨테이너(arm64 는 QEMU)에서 실제 진입점을 띄워 본다 (`deploy/test/smoke.sh`).

## DevOps 가 준비할 것

1. EC2 1대
   - arm64·x86_64 둘 다 된다. 배포할 때 서버 아키텍처를 읽어 맞는 묶음을 고른다.
   - glibc 2.29 이상 (Ubuntu 20.04 이상, Amazon Linux 2023)
   - SSM agent 등록(AmazonSSMManagedInstanceCore), aws cli v2, curl
   - 서비스 계정 `whatap` (unit 의 `User=`). 비밀 읽기(`load-secrets.sh`)와 백업이 이 계정으로 돌며 IMDS 로 인스턴스 역할을 쓴다. IMDS 를 root 로만 제한하지 않는다.
   - `/data` 영속 디스크: 묶음 5개(약 1GB) + SQLite 3개 + 서버 백업 7개
2. 보안그룹
   - 인바운드 3000·3901: ALB 보안그룹만
   - 아웃바운드 443: slack.com, service.whatap.io (Argus 는 front 의 `/argus` 를 거치므로 따로 열지 않는다)
3. ALB (호스트 `slack.whatap.io`, 리스너 443, TLS 1.2 이상, `*.whatap.io` 인증서)
   - 대상 그룹 3000: `/slack/*`, `/`, `/privacy`, `/terms`, `/support`. 헬스체크 `/` 200
   - 대상 그룹 3901: `/oauth/*`. 헬스체크 `/oauth/callback`, 성공 코드 400 (state 없는 요청은 400 이 정상)
   - 요청 본문·헤더를 바꾸지 않는다 (Slack 서명 `X-Slack-Signature`, `X-Slack-Request-Timestamp`)
   - `/oauth/*`, `/slack/oauth_redirect` 는 접근 로그에 query 를 남기지 않는다 (일회용 code·state)
   - Cloudflare 를 거치면 `/slack/events` 에 봇 차단·챌린지를 걸지 않는다 (Slack 서버가 호출한다)
4. Secrets Manager 비밀 1개 — JSON, 키 5개. 값은 따로 전달한다.
   - `SLACK_SIGNING_SECRET`, `SLACK_CLIENT_SECRET`, `SLACK_STATE_SECRET`, `SLACK_TOKENS_ENCRYPTION_KEY`, `WHATAP_OAUTH_CLIENT_SECRET`
   - 값은 영문·숫자와 `+ / = _ . ~ -` 만 쓴다. 다른 키가 섞이거나 하나라도 비면 서비스가 시작하지 않는다 (`deploy/secrets-to-env.mjs`).
5. S3 경로 두 개 (같은 버킷이어도 된다)
   - 배포 묶음 `S3_PREFIX`
   - 백업 `BACKUP_S3_URI`: 접근은 운영 계정만, 보관 기간은 lifecycle 로. 설치·사용자 토큰 DB만 백업하며 토큰은 암호화된 그대로다. 평문 대화 기록(`thread_history`)은 서버 백업과 S3 업로드에서 제외한다. 실행 중인 봇의 대화 기록 보관 정책은 바꾸지 않는다: 마지막 활동 후 30분이 지난 스레드는 다음 요청 때 지우고, 스레드마다 최근 메시지 40개(`MAX_HISTORY_TURNS` 10 × 4)까지만 남긴다 (`src/conversation.ts`).
6. IAM 역할 두 개
   - GitHub 배포 역할(`AWS_ROLE_ARN`)
     - trust: `token.actions.githubusercontent.com`, `aud = sts.amazonaws.com`, `sub = repo:whatap/argus-slack-bot:environment:production`
     - `s3:PutObject` on `arn:aws:s3:::<버킷>/<S3_PREFIX>/*`
     - `ssm:SendCommand` on `arn:aws:ssm:<region>::document/AWS-RunShellScript` 과 그 인스턴스
     - `ssm:GetCommandInvocation`
   - 인스턴스 역할
     - `AmazonSSMManagedInstanceCore`
     - `s3:GetObject` on `<버킷>/<S3_PREFIX>/*`
     - `secretsmanager:GetSecretValue` on 위 비밀
     - 비밀이 고객 관리형 KMS 키로 암호화돼 있으면 그 키의 `kms:Decrypt`
     - `s3:PutObject` on 백업 경로
7. GitHub environment `production` (저장소 Settings → Environments)
   - 환경 Secrets: `AWS_REGION`, `AWS_ROLE_ARN`, `S3_BUCKET`, `S3_PREFIX`, `INSTANCE_ID`. 공개 실행 로그에 값이 나오는 일반 변수는 쓰지 않는다. 운영 담당자가 같은 이름의 환경 Secrets를 등록하고, 기존 변수 정리는 따로 확인한다. 값은 이슈·명령행·로그에 남기지 않는다.
   - deployment branch: `main` 만 (필수). 다른 ref 에서 돌린 실행은 그 ref 의 스크립트를 운영 서버에서 root 로 실행한다. 워크플로의 main 검사는 실수 방지용이다.
   - 선택: 저장소 OIDC 의 sub 에 ref 를 넣어 IAM trust 로도 main 만 받을 수 있다. 먼저 IAM trust 의 sub 조건에 `repo:whatap/argus-slack-bot:environment:production:ref:refs/heads/main` 을 더하고(바꾸는 동안은 기존 값도 허용), `PUT /repos/{owner}/{repo}/actions/oidc/customization/sub` 에 `{"use_default": false, "include_claim_keys": ["repo", "context", "ref"]}` 를 보낸 뒤, 배포가 되면 기존 값을 뺀다.

## 서버 최초 준비 (1회, DevOps)

디렉터리, `conf/config.env`, systemd unit 은 DevOps 가 서버 규칙대로 둔다 (whatap 소유, 운영 Argus 와 같다).

- `/data/whatap/plugin/argus-slack-bot/conf/config.env`: `deploy/config.env.example` 을 채운다. 비밀값은 넣지 않는다.
- systemd 서비스 unit 1개(`argus-slack-bot.service`): `deploy/systemd/` 를 참고해 설치·활성화한다. `User=whatap` 과 샌드박스 설정(`NoNewPrivileges`, `ProtectSystem=strict`, `ReadWritePaths` 는 `data/`·`backups/` 만)은 그대로 둔다.
- 백업은 Jenkins 잡이 매일 00:05 KST에 `current/deploy/backup.sh`를 직접 실행한다. 서비스 계정으로 실행하고 `conf/config.env`의 백업 설정을 환경변수로 전달한다. 실패는 Jenkins에서 확인한다. 기존 백업 service·timer 참고 파일은 운영 서버에 설치·활성화하지 않는다.

배포는 기존 디렉터리·설정 파일의 소유·권한을 검사하지 않고 unit 도 설치·교체하지 않는다. 새로 푼 판의 파일은 `SERVICE_USER` 소유로 맞추고, 배포·되돌리기 때 `current` 링크 자체와 `history`(기록을 남긴 뒤)도 같은 소유자로 맞춘다. 앱이 침해됐을 때 `conf/`·`releases/`·`history` 를 바꾸지 못하게 막는 것은 unit 의 샌드박스다. 서비스 unit 이 없으면 배포·되돌리기가 S3 를 부르기 전에 `UNIT-MISSING` 으로 멈춘다. `releases/`, `data/`, `backups/` 는 없으면 첫 배포가 만든다. unit 을 바꿔야 하면(실행 옵션, 설정 파일 위치) DevOps 에 요청한다.

## 배포·상태·되돌리기

실행 전 확인:
- `status`도 공개 로그가 생긴다. 실행할 `main`의 워크플로와 SSM 출력 필터, `production`의 `main` 전용 규칙과 AWS의 OIDC 신뢰 조건을 먼저 확인한다. 안전하게 바뀌기 전의 실행을 다시 돌리지 않는다. 이미 공개된 로그는 그대로 남는다.
- Settings → Environments → `production`에서 위 5개 이름이 모두 **환경 Secrets**에 있는지 확인한다. CLI에서는 `gh secret list -R whatap/argus-slack-bot --env production --json name`으로 이름만 본다. 워크플로의 형식 검사만으로는 같은 이름의 저장소·조직 Secret을 물려받았는지 구별할 수 없다. 하나라도 확인할 수 없으면 실행하지 않는다.
- 서버 담당자에게 서비스의 `WorkingDirectory`가 `current`이고 systemd의 `MainPID`가 실제 앱인지, SSM 실행 주체가 `/proc/<MainPID>/cwd`를 검사할 수 있는지 확인한다. 다르면 새 판과 복구 모두 정상 판정을 받지 못하므로 배포 전에 멈춘다.
- 운영 계정 없이 `bash deploy/test/remote-install.test.sh`, `bash deploy/test/ssm-run.test.sh`, `python3 deploy/test/workflow-output.test.py`(PyYAML 필요)를 실행한다. 셸 단계만 시험하는 마지막 검사는 실제 OIDC·AWS 동작이나 GitHub의 마스킹을 보장하지 않는다.
- 위 조건을 확인한 뒤 `status`로 아키텍처·현재 판·서비스와 두 포트의 응답을 본다. 상태 조회가 성공해도 로그인이나 복구 가능 여부는 알 수 없다. 공개 결과에는 배포 이력이 없다.
- 기존 서버는 담당자가 비공개로 확인한다. `current`는 현재 판의 `releases/<판>`을 가리키는 심볼릭 링크여야 한다. 일반 디렉터리나 끊어진 링크면 다운로드·재시작 전에 중단한다. `releases`, 각 대상 디렉터리와 `history` 자체에는 심볼릭 링크를 쓰지 않는다.
- `history`의 마지막 판이 `current`와 일치하는지 확인한다. 새 배포에 실패할 때는 지금 실행 중인 판으로 복구한다. 수동 복귀 대상은 `history`에서 연속 중복을 제외한 직전 판이다. 각각 돌아갈 디렉터리가 남아 있고 설정·서비스 unit·DB가 호환되는지 확인할 수 없으면 중단한다. 첫 배포에는 복구할 판이 없다.

```sh
gh workflow run deploy-prod.yml --ref main -f action=status     # 서버 상태만 읽기
gh workflow run deploy-prod.yml --ref main -f action=deploy
gh workflow run deploy-prod.yml --ref main -f action=rollback
```

deploy 순서:
1. 테스트·타입·빌드 → arm64·x64 묶음 → 컨테이너 실행 확인
2. 서버 상태 읽기(아키텍처 확인) → 맞는 묶음을 S3 로
3. 서버(root): config.env·서비스 계정·서비스 unit 확인 → sha256 대조 → `releases/<UTC시각>-<커밋>` 에 풀기 → 묶음 검사(.env 없음, 아키텍처) → 해당 판을 `chown -R "$SERVICE_USER:$SERVICE_USER"` → 서비스 계정으로 Node 22·better-sqlite3 로드 확인. 묶음의 앱 코드(node)는 root 로 실행하지 않는다. 중단된 배포가 남긴 `*.partial` 은 이때 지운다.
4. 전환 직전 요청한 판의 실제 디렉터리 고정 → `current` 교체 → `chown -h`로 링크 소유자 변경 → 서비스 재시작. 요청한 `releases/<판>`을 기준으로 `current`의 실제 대상과 `MainPID`의 작업 디렉터리를 각각 대조한다. 두 경로가 서로 같아도 요청한 판이 아니면 실패다. 같은 `MainPID`에서 3000 `/` 200과 3901 `/oauth/callback` 400을 두 번 연속 확인하고 각 검사 전후에 판과 PID가 일치할 때만 `history`에 기록하고 소유자를 맞춘다. 기본 20회, 검사 간격 3초다. 검사와 검사 사이에 다른 작업이 링크를 잠시 바꿨다가 되돌리는 경우까지 감지하지는 못한다. 배포 중 다른 절차로 링크나 릴리스 디렉터리를 바꾸지 않는다.
5. 실패하면 직전 판으로 되돌린다. 직전 판이 같은 재시작·확인 절차를 통과할 때만 실패한 판을 지우고, 아니면 둘 다 남긴다. 워크플로는 실패로 끝난다. 서비스 로그와 AWS 원문은 Actions에 전달하지 않는다. 상세 진단은 서버 담당자가 비공개 경로에서 한다.
6. 첫 배포라 되돌릴 판이 없으면(`FIRST-DEPLOY-FAILED`) 서버에서 서비스 상태와 설정을 확인한다. 재시작 요청 자체가 거부된 경우에는 자동으로 복구되지 않을 수 있다.

참고 unit은 `Restart=always`, `RestartSec=5`, `StartLimitIntervalSec=0`이다. 배포·되돌리기는 매번 `systemctl reset-failed`를 먼저 시도하고, `systemctl restart`가 실패하면 이전 프로세스의 HTTP 응답으로 성공 처리하지 않는다.

수동 복귀는 `history`에 기록된 직전 판을 대상으로 똑같이 검사한다. 두 번 성공하면 원래 판으로 돌아온다. 복귀에 실패하면 원래 판을 다시 시작하고 원래 판을 기준으로 검사한다 (`ROLLBACK-FAILED release=<대상> restored=<원래 판> health=ok|fail`). 이때 워크플로는 실패로 끝난다. 공개 로그에는 정해진 형식의 결과만 남는다. 표식이 빠졌거나 예상과 다르면 실제 상태를 확인하기 전에 같은 작업을 반복하지 않는다.

평소에는 워크플로의 `status`·`rollback` 을 쓴다. 서버에서 직접 해야 하면: `sudo bash /data/whatap/plugin/argus-slack-bot/current/deploy/remote-install.sh status` (또는 `rollback`). 설치 스크립트 자체라 root 로 돌린다.

서버 경로:

```
/run/argus-slack-bot/secrets.env         시작할 때 서비스 계정이 Secrets Manager 에서 만든다 (whatap 0600). 메모리(tmpfs)라 디스크·스냅샷에 남지 않고, 서비스가 멈추면 지워진다
/data/whatap/plugin/argus-slack-bot/     whatap 소유 (서버 규칙, 운영 Argus 와 같다)
  conf/config.env                        비밀이 아닌 설정 (conf/ 0750). 배포가 바꾸지 않는다
  releases/<UTC시각>-<커밋>/              배포(root)가 푼 뒤 whatap 소유로 맞춘다. group·other 쓰기 없음
  current -> releases/...                 링크 자체도 whatap 소유
  data/                                  SQLite (whatap 0700)
  backups/                               백업 (whatap 0700)
  history                                current 가 된 판 기록. 배포(root)가 기록한 뒤 whatap 소유로 맞춘다
```

## 비밀값

- `SLACK_TOKENS_ENCRYPTION_KEY` 는 Slack 설치 토큰과 와탭 연결 토큰의 암호화 키다. 바꾸면 기존 DB 의 토큰을 읽지 못한다(모든 워크스페이스 재설치·재로그인). 백업을 복구할 때도 같은 키가 필요하다.
- `load-secrets.sh`(unit 의 `ExecStartPre`)는 root 가 아니라 서비스 계정 `whatap` 으로 unit 의 샌드박스 안에서 돈다. 그래서 `whatap` 이 IMDS 로 인스턴스 역할을 쓸 수 있어야 하고, 비밀이 고객 관리형 KMS 키를 쓰면 인스턴스 역할에 그 키의 `kms:Decrypt` 가 필요하다. 비밀을 못 읽으면 서비스는 시작하지 않고 계속 다시 시도한다.
- 비밀을 바꾼 뒤에는 `sudo systemctl restart argus-slack-bot`. 시작할 때마다 다시 읽는다.
- 봇은 dotenv override 로 작업 디렉터리의 `.env` 를 환경변수보다 우선한다. 운영 디렉터리에 `.env` 를 두지 않는다(배포 스크립트가 `.env` 든 묶음을 거부한다).

## 백업·복구

- Jenkins 잡이 매일 00:05 KST에 설치·사용자 토큰 SQLite 2개를 온라인 백업해 `backups/<UTC시각>/` 에 두고(서버에 7개) `BACKUP_S3_URI` 로 올린다. 사본마다 `integrity_check` 를 본다.
- 백업에 필요한 config.env 값은 `SLACK_INSTALLATIONS_DB`, `SLACK_USER_TOKENS_DB`다. 둘 중 하나라도 없으면 실패로 끝나고 S3 업로드와 오래된 백업 정리를 하지 않는다. 이전 백업은 그대로 남는다. `SLACK_THREAD_HISTORY_DB`의 설정·파일 유무는 백업 조건이 아니다.
- 지금 바로 실행할 때도 Jenkins 백업 잡을 사용한다. 서버의 백업 service·timer는 사용하지 않는다.
- 같은 시각의 백업 디렉터리가 이미 있으면 재사용하지 않고 실패한다. 옛 디렉터리에 남은 대화 기록이 새 업로드에 섞이는 것을 막는다.
- 복구: `sudo systemctl stop argus-slack-bot` → 설치·사용자 토큰 DB만 백업본으로 바꾸고(소유자 `whatap`, 권한 0600 유지) 교체한 DB와 같은 이름의 `-wal`·`-shm` 을 지운다 → `sudo systemctl start argus-slack-bot`. 대화 기록은 복구 대상이 아니다.
- 전환 전에 생성한 대화 기록 포함 백업은 이 스크립트가 소급 삭제하지 않는다. 새 백업의 내용 확인 후 기존 서버·S3 백업 정리는 DevOps가 별도로 진행한다.

## 확인 기준

배포 뒤 (DEVOPS-6837):

- `https://slack.whatap.io/`, `/privacy` 200
- `/slack/install` → `slack.com/oauth/v2/authorize` 로 302
- 서명 없는 `POST /slack/events` 401
- state 없는 `/oauth/callback` 400
- 3000·3901 은 외부에서 직접 접근 불가

CI 의 `smoke.sh` 가 앞의 네 항목을 묶음 단위로 확인한다. 로그: `journalctl -u argus-slack-bot -f`

## 함께 필요한 것 (이 저장소 밖)

- 운영 와탭 로그인 서버 활성화와 봇 클라이언트 등록 (콜백 `https://slack.whatap.io/oauth/callback`)
- front 운영 반영: 토큰을 확인한 뒤 그 계정의 짧은 세션으로 바꿔 Argus 에 넘기는 변경, 쓰기 경로의 `whatap:write` 확인, 봇 client 의 허용 경로(`oauth_surface.<client_id>`) 설정. Argus 는 토큰을 다루지 않으므로 인증 때문에 바꿀 것은 없다
- OPM 조치 버튼과 자동 대응: argus#1066(`/v1/opm/actions/*`)이 들어간 Argus 와, 대상 서버를 관리하는 OPM
- Slack 앱을 Socket Mode 에서 HTTP 로 전환: [http-rollout.md](http-rollout.md)
