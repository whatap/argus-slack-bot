#!/usr/bin/env bash
# deploy/remote-install.sh 시험.
# PATH 앞에 가짜 aws·systemctl·curl·runuser·id 를 두고 임시 디렉터리를 운영 서버처럼 쓴다.
#   bash deploy/test/remote-install.test.sh
# macOS 기본 bash(3.2)와 리눅스 bash 에서 모두 돈다.
# check 의 조건식은 eval 로 나중에 펼치므로 일부러 작은따옴표로 쓴다.
# shellcheck disable=SC2016,SC2034
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)

# 원본과, SSM 으로 실제 보내는 형태(deploy/ssm-run.sh --print-payload, 주석 제거본)를 둘 다 시험한다
if [ -z "${ASB_INSTALL_SCRIPT:-}" ]; then
  P=$(mktemp "${TMPDIR:-/tmp}/asb-payload.XXXXXX")
  bash "$HERE/../ssm-run.sh" --print-payload > "$P"
  size=$(gzip -9n < "$P" | base64 | tr -d '\n' | wc -c | tr -d ' ')
  rc=0
  echo "## remote-install.sh (원본)"
  ASB_INSTALL_SCRIPT="$HERE/../remote-install.sh" bash "$0" || rc=1
  echo "## SSM payload (주석 제거본, gzip+base64 ${size}B)"
  ASB_INSTALL_SCRIPT="$P" bash "$0" || rc=1
  if [ "$size" -gt 5408 ]; then echo "FAIL - SSM payload ${size}B > 5408B"; rc=1; else echo "ok   - SSM payload ${size}B <= 5408B"; fi
  rm -f "$P"
  exit "$rc"
fi
SCRIPT=$ASB_INSTALL_SCRIPT
REPO=$(cd "$HERE/../.." && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/asb-install.XXXXXX")
trap 'rm -rf "$T"' EXIT
PASSES=0
FAILS=0
RC=0

check() {  # <이름> <조건식>
  if eval "$2"; then
    PASSES=$((PASSES + 1)); echo "ok   - $1"
  else
    FAILS=$((FAILS + 1)); echo "FAIL - $1"; sed 's/^/       | /' "$T/out.log"
  fi
}

sha() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

owner_uid() { stat -c %u "$1" 2>/dev/null || stat -f %u "$1"; }

host_arch() {
  case "$(uname -m)" in aarch64|arm64) echo arm64 ;; x86_64|amd64) echo x64 ;; *) uname -m ;; esac
}

setup_shims() {
  mkdir -p "$T/bin" "$T/s3" "$T/state" "$T/units"
  : > "$T/calls.log"

  cat > "$T/bin/aws" <<'EOF'
#!/usr/bin/env bash
echo "aws $*" >> "$ASB_T/calls.log"
if [ "$1" = s3 ] && [ "$2" = cp ]; then
  src=${3#s3://}
  cp "$ASB_T/s3/${src#*/}" "$4"
  exit 0
fi
exit 1
EOF

  # 시작 횟수 제한 흉내: current 가 crash-<release> 로 표시한 판이면 restart/start 는 0 을 돌려주지만 곧 죽어
  # inactive 로 남고 제한(limit-hit)에 걸린다. 제한에 걸린 동안 restart/start 는 거부(1)하고 reset-failed 가 푼다.
  cat > "$T/bin/systemctl" <<'EOF'
#!/usr/bin/env bash
echo "systemctl $*" >> "$ASB_T/calls.log"
s="$ASB_T/state"
case "$1" in
  is-active)
    if [ -f "$s/active" ]; then [ "${2:-}" = --quiet ] || echo active; exit 0; fi
    [ "${2:-}" = --quiet ] || echo inactive
    exit 3 ;;
  show)
    [ "$3 $4 $5" = '-p MainPID --value' ] || exit 1
    [ -f "$s/active" ] || { echo 0; exit 0; }
    rel=$(basename "$(readlink "$APP_ROOT/current")")
    if [ -f "$s/pairs-$rel" ] && [ "$(grep -c '^systemctl show ' "$ASB_T/calls.log")" -gt 2 ]; then echo 43; exit 0; fi
    if [ -f "$s/bounce-$rel" ]; then
      if [ -e "$s/even" ]; then rm -f "$s/even"; echo 43; exit 0; fi
      touch "$s/even"
    fi
    echo 42 ;;
  restart|start)
    rel=$(basename "$(readlink "$APP_ROOT/current" 2>/dev/null || echo none)")
    # 거부되거나 실제 프로세스가 교체되지 않아도 기존 판은 계속 HTTP 응답을 보낸다.
    [ ! -f "$s/reject-$rel" ] || exit 1
    [ ! -f "$s/stale-$rel" ] || exit 0
    rm -f "$s/active"
    if [ -f "$s/limit-hit" ]; then echo "Job for ${2:-} failed: start request repeated too quickly" >&2; exit 1; fi
    if [ -f "$s/crash-$rel" ]; then touch "$s/limit-hit"; exit 0; fi
    # 재시작 중 링크가 바뀌면 새 프로세스도 요청과 다른 판에서 뜬다.
    if [ -f "$s/redirect-$rel" ]; then ln -sfn releases/wrong "$APP_ROOT/current" || exit 1; fi
    if [ -f "$s/replace-$rel" ]; then
      mv "$APP_ROOT/releases/$rel" "$APP_ROOT/releases/moved" || exit 1
      mkdir "$APP_ROOT/releases/$rel" || exit 1
    fi
    for pid in 42 43; do
      mkdir -p "$PROC_ROOT/$pid"
      ln -sfn "$(cd "$APP_ROOT/current" && pwd -P)" "$PROC_ROOT/$pid/cwd" || exit 1
    done
    if [ -f "$s/link-only-$rel" ]; then ln -sfn releases/wrong "$APP_ROOT/current" || exit 1; fi
    touch "$s/active" ;;
  stop) rm -f "$s/active" ;;
  reset-failed) rm -f "$s/limit-hit" ;;
  # 서버에 unit 이 설치돼 있는지 (no-unit 표시가 있으면 없는 것)
  cat) if [ -f "$s/no-unit" ]; then echo "No files found for ${2:-}." >&2; exit 1; fi ;;
esac
exit 0
EOF

  # 현재 release 에 bad-<id> 표시가 있으면 연결 실패(000), 아니면 3000 → 200, 3901 /oauth/callback → 400
  cat > "$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
url=""
for a in "$@"; do case "$a" in http://*) url=$a ;; esac; done
rel=$(basename "$(readlink "$APP_ROOT/current" 2>/dev/null || echo none)")
if [ -f "$ASB_T/state/bad-$rel" ]; then printf 000; exit 7; fi
case "$url" in
  *:3000/)
    if [ -f "$ASB_T/state/once-$rel" ]; then
      [ ! -e "$ASB_T/state/seen-$rel" ] || { printf 000; exit 7; }
      touch "$ASB_T/state/seen-$rel"
    fi
    printf 200 ;;
  *:3901/oauth/callback)
    # 두 번째 응답 직전에 링크와 cwd가 함께 바뀌어도 PID와 HTTP는 그대로다.
    if [ -f "$ASB_T/state/late-$rel" ]; then
      if [ -f "$ASB_T/state/probed-$rel" ]; then
        ln -sfn releases/wrong "$APP_ROOT/current" || exit 1
        ln -sfn "$APP_ROOT/releases/wrong" "$PROC_ROOT/42/cwd" || exit 1
        echo redirected >> "$ASB_T/calls.log"
      fi
      touch "$ASB_T/state/probed-$rel"
    fi
    printf 400 ;;
  *) printf 404 ;;
esac
EOF

  # 서비스 계정으로 실행 — runuser 를 거친 명령에만 ASB_RUNUSER=<계정> 표시가 붙는다
  cat > "$T/bin/runuser" <<'EOF'
#!/usr/bin/env bash
u=""
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do
  if [ "$1" = -u ]; then u=$2; shift; fi
  shift
done
shift
export ASB_RUNUSER="$u"
exec "$@"
EOF

  cat > "$T/bin/id" <<'EOF'
#!/usr/bin/env bash
if [ "$#" -eq 1 ] && [ "$1" = -u ]; then echo 0; exit 0; fi
if [ "${1:-}" = -u ] && [ "${2:-}" = whatap ]; then echo 1000; exit 0; fi
exit 1
EOF

  printf '#!/usr/bin/env bash\necho "journalctl $*" >> "$ASB_T/calls.log"\n' > "$T/bin/journalctl"
  # history 는 기록을 남긴 뒤 소유자를 맞추는지 보려고, chown 할 때 history 의 마지막 줄도 남긴다
  cat > "$T/bin/chown" <<'EOF'
#!/usr/bin/env bash
echo "chown $*" >> "$ASB_T/calls.log"
f=""
for a in "$@"; do f=$a; done
case "$f" in */history) echo "history-at-chown $(tail -n 1 "$f" 2>/dev/null || echo none)" >> "$ASB_T/calls.log" ;; esac
exit 0
EOF
  if ! command -v sha256sum >/dev/null 2>&1; then
    printf '#!/usr/bin/env bash\nexec shasum -a 256 "$@"\n' > "$T/bin/sha256sum"
  fi
  chmod +x "$T"/bin/*
}

make_bundle() {  # <release> [ok|env|otherarch|oldnode]
  local name=$1 kind=${2:-ok} b="$T/build/$1" node_version=v22.23.4 arch
  arch=$(host_arch)
  rm -rf "$b"
  mkdir -p "$b/node/bin" "$b/dist" "$b/deploy/systemd"
  [ "$kind" = oldnode ] && node_version=v20.18.0
  [ "$kind" = otherarch ] && arch=riscv64
  # 묶음의 node 는 실행될 때마다 runuser 표시와 함께 node.log 에 남긴다 (root 로 실행되지 않는지 본다)
  cat > "$b/node/bin/node" <<EOF
#!/usr/bin/env bash
echo "node \$* runuser=\${ASB_RUNUSER:-none}" >> "\$ASB_T/node.log"
case "\${1:-}" in
  --version) echo $node_version ;;
  -e) echo SQLITE-OK ;;
esac
EOF
  chmod +x "$b/node/bin/node"
  echo "// $name" > "$b/dist/index.js"
  cp "$HERE/../systemd/"* "$b/deploy/systemd/"
  cp "$SCRIPT" "$b/deploy/remote-install.sh"
  cp "$HERE/../load-secrets.sh" "$HERE/../backup.sh" "$b/deploy/"
  chmod 0755 "$b"/deploy/*.sh
  [ "$kind" = noexec ] && chmod 0644 "$b/deploy/load-secrets.sh"
  printf 'rev=%s\narch=%s\nnode=%s\n' "$name" "$arch" "$node_version" > "$b/BUILD-INFO"
  [ "$kind" = env ] && echo "SLACK_TRANSPORT=socket" > "$b/.env"
  tar -czf "$T/s3/$name.tar.gz" -C "$b" .
}

run() {  # remote-install.sh 인자… → 출력 $T/out.log, 종료 코드 $RC. CFG 로 CONFIG_FILE 을 바꾸고, NOCFG=1 이면 넘기지 않는다(기본 위치). NOROOT=1 이면 APP_ROOT 도 기본값
  set +e
  (
    export PATH="$T/bin:$PATH" ASB_T="$T" APP_ROOT="${ROOT:-$T/app}" CONFIG_FILE="${CFG:-$T/app/conf/config.env}" \
      UNIT_DIR="$T/units" PROC_ROOT="$T/proc" HEALTH_TRIES=2 HEALTH_INTERVAL=0 KEEP_RELEASES="${KEEP:-5}"
    [ -z "${NOCFG:-}" ] || unset CONFIG_FILE
    [ -z "${NOROOT:-}" ] || unset APP_ROOT
    bash "$SCRIPT" "$@"
  ) > "$T/out.log" 2>&1
  RC=$?
  set -e
}

deploy() {  # <release> [sha256 덮어쓰기]
  local s
  s=${2:-$(sha "$T/s3/$1.tar.gz")}
  run deploy --bucket b --key "$1.tar.gz" --sha256 "$s" --release "$1" --region ap-northeast-2
}

current() { basename "$(readlink "$T/app/current" 2>/dev/null || echo none)"; }

[ -f "$SCRIPT" ] || { echo "FAIL - $SCRIPT 없음"; exit 1; }
setup_shims

# 설정 파일이 없으면 S3 를 부르기 전에 멈춘다. 기본 위치는 APP_ROOT/conf/config.env
make_bundle r00
NOCFG=1
deploy r00
NOCFG=""
check "config.env 없음 → 실패, 기본 위치 APP_ROOT/conf/config.env 를 알림" '[ "$RC" -ne 0 ] && grep -qF "CONFIG-MISSING $T/app/conf/config.env " "$T/out.log"'
check "config.env 없음 → S3 다운로드 안 함" '! grep -q "aws s3 cp" "$T/calls.log"'
# 서버 규칙(DEVOPS-6837): 앱은 /data/whatap/plugin 아래에 둔다
NOROOT=1
NOCFG=1
deploy r00
NOROOT=""
NOCFG=""
check "APP_ROOT 기본값 = /data/whatap/plugin/argus-slack-bot" '[ "$RC" -ne 0 ] && grep -qF "CONFIG-MISSING /data/whatap/plugin/argus-slack-bot/conf/config.env " "$T/out.log"'
mkdir -p "$T/app/conf"
printf 'SLACK_HTTP_PORT=3000\nWHATAP_OAUTH_PORT=3901\n' > "$T/app/conf/config.env"
# 문서대로 conf/ 0750, config.env 0640 (부른 쪽 umask 와 상관없이)
chmod 755 "$T/app"
chmod 750 "$T/app/conf"
chmod 640 "$T/app/conf/config.env"

# 첫 배포가 헬스체크에 실패하면 되돌릴 곳이 없다
touch "$T/state/bad-r00"
deploy r00
check "첫 배포 실패 → 실패 표식" '[ "$RC" -ne 0 ] && grep -q "^FIRST-DEPLOY-FAILED" "$T/out.log" && grep -q "^DEPLOY-FAILED" "$T/out.log"'
check "첫 배포 실패 → 재시작 여부를 단정하지 않음" '[ -s "$T/out.log" ] && ! grep -q "계속 재시도" "$T/out.log"'
check "서비스 로그를 공개 실행 결과로 가져오지 않음" '[ -s "$T/calls.log" ] && ! grep -q "^journalctl " "$T/calls.log"'

# 정상 배포
make_bundle r01
deploy r01
check "배포 성공 표식" '[ "$RC" -eq 0 ] && grep -q "^DEPLOY-OK release=r01" "$T/out.log"'
check "current → r01" '[ "$(current)" = r01 ]'
check "배포 파일은 서비스 계정 소유로 맞춤" 'grep -qxF "chown -R whatap:whatap $T/app/releases/r01" "$T/calls.log"'
check "current 링크 자체를 서비스 계정 소유로 맞춤" 'grep -qxF "chown -h whatap:whatap $T/app/current" "$T/calls.log"'
check "배포 이력 history 도 서비스 계정 소유로 맞춤" 'grep -qxF "chown whatap:whatap $T/app/history" "$T/calls.log"'
check "history 소유자는 기록을 남긴 뒤 맞춤" 'grep -qx "history-at-chown r01" "$T/calls.log"'
# 서버 디렉터리·설정은 whatap 소유가 규칙이다 (시험에서는 이 시험을 돌리는 계정 소유)
check "APP_ROOT·conf/·config.env 가 root 소유가 아니어도 배포" '[ "$RC" -eq 0 ] && { [ "$(id -u)" = 0 ] || [ "$(owner_uid "$T/app/conf/config.env")" != 0 ]; }'
check "배포는 unit 을 설치·활성화하지 않는다 (서버에 DevOps 가 둔다)" '[ -z "$(ls -A "$T/units")" ] && ! grep -Eq "^systemctl (enable|daemon-reload)" "$T/calls.log"'
# deploy/systemd/ 는 서버 unit 의 참고본이다
U="$REPO/deploy/systemd/argus-slack-bot.service"
check "참고 unit: 시작 횟수 제한 없이 5초마다 재시작" 'grep -qx "StartLimitIntervalSec=0" "$U" && ! grep -q "^StartLimitBurst=" "$U" && grep -qx "RestartSec=5" "$U"'
check "참고 unit: ExecStartPre 도 서비스 계정으로 (+ 없음)" 'grep -qx "ExecStartPre=/data/whatap/plugin/argus-slack-bot/current/deploy/load-secrets.sh" "$U" && ! grep -q "^ExecStartPre=[-@:!+]*+" "$U"'
check "참고 unit: 서비스·백업의 설정 파일 = /data/whatap/plugin/argus-slack-bot/conf/config.env" 'grep -qx "EnvironmentFile=/data/whatap/plugin/argus-slack-bot/conf/config.env" "$U" && grep -qx "EnvironmentFile=/data/whatap/plugin/argus-slack-bot/conf/config.env" "$REPO/deploy/systemd/argus-slack-bot-backup.service"'
check "옛 경로 /data/whatap/argus-slack-bot 이 배포 파일·문서에 남지 않는다" '! grep -rnF --exclude-dir=test "/data/whatap/argus-slack-bot" "$REPO/deploy" "$REPO/docs" "$REPO/README.md"'
check "data·backups 디렉터리" '[ -d "$T/app/data" ] && [ -d "$T/app/backups" ]'

: > "$T/calls.log"
make_bundle r02
deploy r02
check "두 번째 배포 → r02" '[ "$RC" -eq 0 ] && [ "$(current)" = r02 ]'
check "unit 을 건드리지 않으니 daemon-reload 안 함" '! grep -q "daemon-reload" "$T/calls.log"'
check "재시작" 'grep -q "systemctl restart argus-slack-bot.service" "$T/calls.log"'

# 헬스체크 실패 → 직전 release 로 자동 복귀, 실패한 release 는 지운다
make_bundle r03
touch "$T/state/bad-r03"
: > "$T/calls.log"
deploy r03
check "실패 배포 → 종료 코드 1" '[ "$RC" -ne 0 ] && grep -q "^DEPLOY-FAILED" "$T/out.log"'
check "자동 복귀 표식" 'grep -q "^ROLLBACK-OK release=r02" "$T/out.log"'
check "자동 복귀도 기록을 남긴 뒤 history 를 서비스 계정 소유로" 'grep -qxF "chown whatap:whatap $T/app/history" "$T/calls.log" && grep -qx "history-at-chown r02" "$T/calls.log"'
check "current → r02 복귀" '[ "$(current)" = r02 ]'
check "실패한 r03 삭제" '[ ! -e "$T/app/releases/r03" ]'

# 시작하자마자 죽는 판: 헬스 대기 중에 시작 횟수 제한에 걸려도 직전 판으로 되돌린다
make_bundle r20
touch "$T/state/crash-r20"
deploy r20
check "크래시 루프 판 배포 → 실패" '[ "$RC" -ne 0 ] && grep -q "^DEPLOY-FAILED release=r20" "$T/out.log"'
check "크래시 루프 판 배포 → 직전 판 r02 로 ROLLBACK-OK" 'grep -q "^ROLLBACK-OK release=r02 failed=r20" "$T/out.log" && [ "$(current)" = r02 ]'
check "크래시 루프 판 배포 → 실패한 r20 삭제" '[ ! -e "$T/app/releases/r20" ]'
rm -f "$T/state/crash-r20" "$T/state/limit-hit"

# 묶음 검사 실패는 current 를 건드리지 않는다
make_bundle r04
deploy r04 0000000000000000000000000000000000000000000000000000000000000000
check "sha256 불일치 거부" '[ "$RC" -ne 0 ] && grep -q "SHA-MISMATCH" "$T/out.log" && [ "$(current)" = r02 ] && [ ! -e "$T/app/releases/r04" ]'
make_bundle r05 env
deploy r05
check ".env 든 묶음 거부" '[ "$RC" -ne 0 ] && [ "$(current)" = r02 ] && [ ! -e "$T/app/releases/r05" ] && [ ! -e "$T/app/releases/r05.partial" ]'
make_bundle r06 otherarch
deploy r06
check "아키텍처 다른 묶음 거부" '[ "$RC" -ne 0 ] && grep -q "ARCH-MISMATCH" "$T/out.log" && [ "$(current)" = r02 ]'
make_bundle r07 oldnode
deploy r07
check "node 22 아닌 묶음 거부" '[ "$RC" -ne 0 ] && [ "$(current)" = r02 ] && [ ! -e "$T/app/releases/r07" ]'
make_bundle r09 noexec
deploy r09
check "systemd 실행 스크립트에 실행 권한 없는 묶음 거부" '[ "$RC" -ne 0 ] && grep -q "실행 권한 없음" "$T/out.log" && [ "$(current)" = r02 ] && [ ! -e "$T/app/releases/r09" ]'
deploy r02
check "이미 있는 release 이름 거부" '[ "$RC" -ne 0 ] && [ "$(current)" = r02 ]'
run deploy --bucket b --key "r08.tar.gz" --sha256 "$(sha "$T/s3/r02.tar.gz")" --release 'r08;rm -rf /' --region ap-northeast-2
check "release 이름 형식 검사" '[ "$RC" -ne 0 ] && [ "$(current)" = r02 ]'

# rollback = 지금 판 직전에 돌던 판으로
: > "$T/calls.log"
run rollback
check "rollback → r01" '[ "$RC" -eq 0 ] && grep -q "^ROLLBACK-OK release=r01" "$T/out.log" && [ "$(current)" = r01 ]'
check "rollback도 current 링크 자체의 소유자를 맞춤" 'grep -qxF "chown -h whatap:whatap $T/app/current" "$T/calls.log"'
check "rollback도 기록을 남긴 뒤 history 를 서비스 계정 소유로" 'grep -qxF "chown whatap:whatap $T/app/history" "$T/calls.log" && grep -qx "history-at-chown r01" "$T/calls.log"'
run rollback
check "rollback 한 번 더 → r02 (직전 판)" '[ "$RC" -eq 0 ] && [ "$(current)" = r02 ]'
touch "$T/state/bad-r01"
run rollback
check "되돌린 판도 실패 → 원래 판 유지" '[ "$RC" -ne 0 ] && grep -q "^ROLLBACK-FAILED" "$T/out.log" && [ "$(current)" = r02 ]'
rm -f "$T/state/bad-r01"
# 되돌릴 판이 시작하자마자 죽어 시작 횟수 제한에 걸려도 원래 판은 다시 띄운다
touch "$T/state/crash-r01"
run rollback
check "rollback 대상이 크래시 루프 → ROLLBACK-FAILED, 원래 판 r02 health=ok" '[ "$RC" -ne 0 ] && grep -q "^ROLLBACK-FAILED release=r01 restored=r02 health=ok" "$T/out.log" && [ "$(current)" = r02 ]'
rm -f "$T/state/crash-r01" "$T/state/limit-hit"
touch "$T/state/bad-r01" "$T/state/bad-r02"
run rollback
check "rollback 대상과 원래 판 모두 실패 → ROLLBACK-FAILED health=fail" '[ "$RC" -ne 0 ] && grep -q "^ROLLBACK-FAILED release=r01 restored=r02 health=fail" "$T/out.log" && [ "$(current)" = r02 ]'
rm -f "$T/state/bad-r01" "$T/state/bad-r02"

# 중단된 실행이 남긴 .partial 은 다음 배포가 지운다
mkdir -p "$T/app/releases/r19.partial/dist"
KEEP=3
make_bundle r10
deploy r10
check "남은 r19.partial 을 다음 배포가 지움" '[ "$RC" -eq 0 ] && [ ! -e "$T/app/releases/r19.partial" ]'
rm -rf "$T/app/releases/r19.partial"  # 남았더라도 뒤의 보관 개수 검사에 번지지 않게 한다

# 보관 개수: current·직전 판은 항상 남긴다
for r in r11 r12 r13 r14; do make_bundle "$r"; deploy "$r"; done
KEEP=5
check "보관 개수 3" '[ "$(find "$T/app/releases" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d " ")" = 3 ]'
check "current·직전 판 보관" '[ "$(current)" = r14 ] && [ -d "$T/app/releases/r14" ] && [ -d "$T/app/releases/r13" ]'

run status
check "status 출력" '[ "$RC" -eq 0 ] && grep -q "^CURRENT=r14" "$T/out.log" && grep -q "^ARCH=" "$T/out.log" && grep -q "^UNIT=present" "$T/out.log" && grep -q "^STATUS-OK" "$T/out.log"'
ROOT="$T/nowhere/app"
run status
ROOT=""
check "status: APP_ROOT 의 상위 디렉터리가 없어도 DISK_FREE_KB=unknown, STATUS-OK" '[ "$RC" -eq 0 ] && grep -q "^DISK_FREE_KB=unknown" "$T/out.log" && grep -q "^STATUS-OK" "$T/out.log"'

# 서비스 unit 은 서버에 미리 설치돼 있어야 한다. 없으면 S3 를 부르기 전에 멈춘다 (배포는 unit 을 설치하지 않는다)
make_bundle r21
touch "$T/state/no-unit"
: > "$T/calls.log"
deploy r21
check "서비스 unit 없음 → UNIT-MISSING, S3 다운로드 안 함" '[ "$RC" -ne 0 ] && grep -qF "DEPLOY-FAILED UNIT-MISSING argus-slack-bot.service" "$T/out.log" && ! grep -q "aws s3 cp" "$T/calls.log"'
check "UNIT-MISSING → current 그대로" '[ "$(current)" = r14 ] && [ ! -e "$T/app/releases/r21" ]'
run rollback
check "서비스 unit 없음 → rollback 도 UNIT-MISSING, current 그대로" '[ "$RC" -ne 0 ] && grep -qF "ROLLBACK-FAILED UNIT-MISSING argus-slack-bot.service" "$T/out.log" && [ "$(current)" = r14 ]'
run status
check "서비스 unit 없음 → status 는 UNIT=missing 을 보여 주고 STATUS-OK" '[ "$RC" -eq 0 ] && grep -q "^UNIT=missing" "$T/out.log" && grep -q "^STATUS-OK" "$T/out.log"'
rm -f "$T/state/no-unit"

# 소유·권한은 서버 규칙(whatap 소유)을 따르고 배포는 검사하지 않는다: group 이 쓸 수 있는 conf/·config.env 여도 배포한다
make_bundle r23
chmod g+w "$T/app" "$T/app/conf" "$T/app/conf/config.env"
deploy r23
chmod g-w "$T/app" "$T/app/conf" "$T/app/conf/config.env"
check "소유·권한 검사 없음 → 배포" '[ "$RC" -eq 0 ] && grep -q "^DEPLOY-OK release=r23" "$T/out.log" && ! grep -q "UNSAFE" "$T/out.log"'

# APP_ROOT 의 상위가 다른 디스크로 가는 심볼릭 링크여도 된다
mkdir -p "$T/real"
(umask 000 && ln -s "$T/real" "$T/lnk")
make_bundle r22
ROOT="$T/lnk/app"
deploy r22
ROOT=""
check "APP_ROOT 의 상위가 심볼릭 링크 → 배포" '[ "$RC" -eq 0 ] && grep -q "^DEPLOY-OK release=r22" "$T/out.log"'

# current 만 바뀌고 이전 판이 응답해도 성공으로 기록하지 않는다.
make_bundle r24
deploy r24
check "정상 재시작은 같은 프로세스에서 연속 확인" '[ "$RC" -eq 0 ] && grep -q "HEALTH-OK attempt=2" "$T/out.log"'
touch "$T/state/reject-r23"
run rollback
check "수동 복귀 재시작 거부 → 원래 판이 정상인지 확인" '[ "$RC" -ne 0 ] && [ "$(current)" = r24 ] && grep -qx "ROLLBACK-FAILED release=r23 restored=r24 health=ok" "$T/out.log"'
# 원래 판 프로세스가 여전히 응답해도 양쪽 재시작이 거부된 경우 원복 성공으로 기록하면 안 된다.
touch "$T/state/reject-r24"
run rollback
check "원래 판도 재시작 거부 → 이전 프로세스 응답을 원복 성공으로 오인하지 않음" '[ "$RC" -ne 0 ] && [ "$(current)" = r24 ] && grep -qx "ROLLBACK-FAILED release=r23 restored=r24 health=fail" "$T/out.log"'
rm -f "$T/state/reject-r23" "$T/state/reject-r24"
for mode in reject stale bounce once; do
  prev=$(current)
  name="r25-$mode"
  make_bundle "$name"
  touch "$T/state/$mode-$name"
  deploy "$name"
  check "$mode: 이전 프로세스·일시적 성공으로 배포 성공을 판정하지 않음" '[ "$RC" -ne 0 ] && ! grep -q "^DEPLOY-OK" "$T/out.log" && grep -qx "ROLLBACK-OK release=$prev failed=$name" "$T/out.log" && [ "$(current)" = "$prev" ] && [ ! -d "$T/app/releases/$name" ]'
  rm -f "$T/state/$mode-$name"
done
prev=$(current)
make_bundle r26
touch "$T/state/bad-r26" "$T/state/reject-$prev"
deploy r26
check "자동 복귀도 재시작 거부 → 두 판 모두 보존" '[ "$RC" -ne 0 ] && grep -qx "ROLLBACK-FAILED release=$prev failed=r26" "$T/out.log" && [ -d "$T/app/releases/$prev" ] && [ -d "$T/app/releases/r26" ]'
check "복구 시에도 서버 로그는 읽지 않음" '[ -s "$T/calls.log" ] && ! grep -q "^journalctl " "$T/calls.log"'

# 사례마다 독립된 두 판과 이력으로 시작한다. 잘못된 성공도 다음 사례에 영향을 주지 않는다.
direction_case() {
  ROOT="$T/case-$1"
  mkdir -p "$ROOT/releases/old" "$ROOT/releases/live" "$ROOT/releases/wrong"
  ln -s releases/live "$ROOT/current"
  printf 'old\nlive\n' > "$ROOT/history"
  cp "$ROOT/history" "$T/before"
  : > "$T/calls.log"
}

make_bundle next
for action in deploy rollback; do
  direction_case "dir-$action"
  rm "$ROOT/current"
  mkdir "$ROOT/current"
  echo keep > "$ROOT/current/original"
  if [ "$action" = deploy ]; then deploy next; else run rollback; fi
  check "$action: current가 디렉터리면 다운로드·재시작 전에 중단" '[ "$RC" -ne 0 ] && grep -Eq "^(DEPLOY|ROLLBACK)-FAILED" "$T/out.log" && ! grep -Eq "^(aws |systemctl restart |chown )" "$T/calls.log"'
  check "$action: current 내용과 history 보존" '[ ! -L "$ROOT/current" ] && [ "$(ls -A "$ROOT/current")" = original ] && grep -qx keep "$ROOT/current/original" && cmp -s "$T/before" "$ROOT/history"'
done

for mode in redirect link-only late pairs; do
  direction_case "$mode"
  touch "$T/state/$mode-next"
  deploy next
  check "$mode: 다른 실행 판 또는 연속 검사 사이 PID 교체 → 배포 실패, 직전 판만 기록" '[ "$RC" -ne 0 ] && grep -qx "DEPLOY-FAILED release=next" "$T/out.log" && ! grep -q "^DEPLOY-OK" "$T/out.log" && grep -qx "ROLLBACK-OK release=live failed=next" "$T/out.log" && [ "$ROOT/current" -ef "$ROOT/releases/live" ] && [ "$T/proc/42/cwd" -ef "$ROOT/releases/live" ] && [ "$(cat "$ROOT/history")" = "$(printf "old\nlive\nlive")" ]'
  if [ "$mode" = late ]; then check "두 번째 OAuth 응답까지 도달" 'grep -qx redirected "$T/calls.log"'; fi
  rm "$T/state/$mode-next"
done

for mode in redirect replace; do
  direction_case "manual-$mode"
  touch "$T/state/$mode-old"
  run rollback
  check "$mode: 수동 복귀 대상의 물리 디렉터리가 바뀌면 원래 판의 복구만 확인" '[ "$RC" -ne 0 ] && grep -qx "ROLLBACK-FAILED release=old restored=live health=ok" "$T/out.log" && [ "$ROOT/current" -ef "$ROOT/releases/live" ] && [ "$T/proc/42/cwd" -ef "$ROOT/releases/live" ] && cmp -s "$T/before" "$ROOT/history"'
  rm "$T/state/$mode-old"
done

touch "$T/state/redirect-live" "$T/state/bad-old" "$T/state/bad-next"
for action in deploy rollback; do
  direction_case "restore-$action"
  if [ "$action" = deploy ]; then
    deploy next
    check "자동 복구가 다른 판으로 향하면 실패, 새 판 보존" '[ "$RC" -ne 0 ] && grep -qx "ROLLBACK-FAILED release=live failed=next" "$T/out.log" && [ -d "$ROOT/releases/next" ]'
  else
    run rollback
    check "수동 복귀 후 복구가 다른 판으로 향하면 health=fail" '[ "$RC" -ne 0 ] && grep -qx "ROLLBACK-FAILED release=old restored=live health=fail" "$T/out.log" && [ -d "$ROOT/releases/old" ]'
  fi
  check "$action: 복구 실패 시 기존 판·이력 보존, 성공 표식 없음" '[ -d "$ROOT/releases/live" ] && cmp -s "$T/before" "$ROOT/history" && ! grep -Eq "^(DEPLOY|ROLLBACK)-OK" "$T/out.log"'
done
rm "$T/state/redirect-live" "$T/state/bad-old" "$T/state/bad-next"

for mode in alias escape outside history-link; do
  direction_case "$mode"
  case "$mode" in
    alias) rmdir "$ROOT/releases/old"; ln -s wrong "$ROOT/releases/old" ;;
    escape) mkdir "$ROOT/escape"; printf '../escape\nlive\n' > "$ROOT/history" ;;
    outside) mkdir "$ROOT/live"; ln -sfn live "$ROOT/current" ;;
    history-link) mv "$ROOT/history" "$ROOT/other"; ln -s other "$ROOT/history" ;;
  esac
  cp "$ROOT/history" "$T/before"
  run rollback
  check "$mode: 별칭·경로 이탈은 복귀 대상으로 사용하지 않음" '[ "$RC" -ne 0 ] && grep -q "^ROLLBACK-FAILED" "$T/out.log" && ! grep -Eq "^(systemctl restart |chown )" "$T/calls.log" && cmp -s "$T/before" "$ROOT/history"'
done
ROOT=""

# 묶음의 코드는 root 로 실행하지 않는다
check "묶음의 node 는 늘 runuser 로 서비스 계정이 실행" '[ -s "$T/node.log" ] && ! grep -qv " runuser=whatap$" "$T/node.log"'

echo "# pass=$PASSES fail=$FAILS"
[ "$FAILS" -eq 0 ]
