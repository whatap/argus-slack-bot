#!/usr/bin/env bash
# deploy/ssm-run.sh 시험 — 가짜 aws 가 send-command 의 commands 를 그대로 sh 로 실행해 SSM 을 흉내 낸다.
#   bash deploy/test/ssm-run.test.sh
# 확인: jq 로 만든 명령의 따옴표, 주석 제거본 sha256 대조, mktemp 파일 정리, 인자 전달, 종료 코드.
# check 의 조건식은 eval 로 나중에 펼치므로 일부러 작은따옴표로 쓰고, RC 도 거기서 읽는다.
# shellcheck disable=SC2016,SC2034
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
RUN="$HERE/../ssm-run.sh"
T=$(mktemp -d "${TMPDIR:-/tmp}/asb-ssm.XXXXXX")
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

command -v jq >/dev/null || { echo "FAIL - jq 필요"; exit 1; }
mkdir -p "$T/bin" "$T/ssm" "$T/remote-tmp"

cat > "$T/bin/aws" <<'EOF'
#!/usr/bin/env bash
s="$ASB_T/ssm"
op="$1 $2"
shift 2
q=""
params=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --parameters) params=$2; shift 2 ;;
    --query) q=$2; shift 2 ;;
    *) shift ;;
  esac
done
case "$op" in
  "ssm send-command")
    printf '%s' "$params" > "$s/params.json"
    jq -r '.commands[]' "$s/params.json" > "$s/script.sh"
    if TMPDIR="$ASB_T/remote-tmp" sh "$s/script.sh" > "$s/stdout" 2> "$s/stderr"; then
      echo Success > "$s/status"
    else
      echo Failed > "$s/status"
    fi
    if [ -n "${ASB_STDOUT:-}" ]; then
      printf '%s\n' "$ASB_STDOUT" > "$s/stdout"
      echo "${ASB_RESULT:-Success}" > "$s/status"
    fi
    echo 'fixture-private: service log' >> "$s/stderr"
    echo 'fixture-private: aws send' >&2
    [ -z "${ASB_FAIL_SEND:-}" ] || exit 1
    echo cmd-0001 ;;
  "ssm get-command-invocation")
    echo "$q" >> "$ASB_T/queries"
    echo 'fixture-private: aws get' >&2
    case "$q" in
      Status) cat "$s/status" ;;
      StandardOutputContent)
        [ -z "${ASB_FAIL_READ:-}" ] || exit 1
        cat "$s/stdout"
        printf '%s\n' '::warning::fixture-private' 'CURRENT=fixture-private' 'DEPLOY-OK release=fixture-private' 's3://fixture-private/path' ;;
      StandardErrorContent) cat "$s/stderr" ;;
    esac ;;
  *) exit 1 ;;
esac
EOF

cat > "$T/bin/systemctl" <<'EOF'
#!/usr/bin/env bash
echo inactive
exit 3
EOF

# 원격 쪽 root 판정: ASB_FAKE_UID 로 정한다
cat > "$T/bin/id" <<'EOF'
#!/usr/bin/env bash
echo called >> "$ASB_T/id.log"
if [ "$#" -eq 1 ] && [ "$1" = -u ]; then echo "${ASB_FAKE_UID:-0}"; exit 0; fi
exit 1
EOF
if ! command -v sha256sum >/dev/null 2>&1; then
  printf '#!/usr/bin/env bash\nexec shasum -a 256 "$@"\n' > "$T/bin/sha256sum"
fi
# 원격 임시 파일 위치를 기록하는 mktemp — 정리 여부를 OS 와 상관없이 확인한다
cat > "$T/bin/mktemp" <<'EOF'
#!/usr/bin/env bash
f="$ASB_T/remote-tmp/tmp.$$.$RANDOM"
if [ "${1:-}" = -d ]; then mkdir "$f"; else : > "$f"; fi
echo "$f" >> "$ASB_T/mktemp.log"
echo "$f"
EOF
chmod +x "$T"/bin/*

tmp_cleaned() {  # 이번 실행에서 만든 원격 임시 파일이 하나 이상 있었고 모두 지워졌다
  [ -s "$T/mktemp.log" ] || return 1
  while IFS= read -r f; do [ ! -e "$f" ] || return 1; done < "$T/mktemp.log"
}

run() {
  : > "$T/mktemp.log"
  set +e
  (
    export PATH="$T/bin:$PATH" ASB_T="$T" AWS_REGION=ap-northeast-2 INSTANCE_ID=i-0123456789abcdef0 \
      SSM_POLL_INTERVAL=0 APP_ROOT="$T/app" CONFIG_FILE="$T/none/config.env"
    bash "$RUN" "$@"
  ) > "$T/out.log" 2>&1
  RC=$?
  set -e
}

run status
check "status → Success, 원격 출력 전달" '[ "$RC" -eq 0 ] && grep -q "^STATUS-OK" "$T/out.log" && grep -q "^CONFIG=missing" "$T/out.log"'
check "정상 스크립트는 원격 상태 조회를 실제로 실행" 'grep -qx called "$T/id.log"'
check "원격 임시 파일 정리" 'tmp_cleaned'
check "executionTimeout 900" '[ "$(jq -r ".executionTimeout[0]" "$T/ssm/params.json")" = 900 ]'
check "payload 크기 기록" 'grep -Eq "payload=[0-9]+B" "$T/out.log"'

sha=$(printf '%064d' 0 | tr 0 a)
ASB_FAKE_UID=1000 run deploy --bucket my-bucket.v2 --key argus/x/argus-slack-bot-abc-linux-arm64.tar.gz \
  --sha256 "$sha" --release 20261106000000-abcdef123456 --region ap-northeast-2
check "deploy 인자가 원격까지 전달 (root 검사에서 멈추고 사유 원문은 숨김)" '[ "$RC" -ne 0 ] && grep -q "^DEPLOY-FAILED root" "$T/ssm/stdout" && grep -qx DEPLOY-FAILED "$T/out.log" && grep -q "status=Failed" "$T/out.log" && ! grep -q "fixture-private" "$T/out.log"'
check "실패해도 원격 임시 파일 정리" 'tmp_cleaned'

: > "$T/ssm/status"
run deploy --bucket 'b;rm -rf /' --key k
check "위험한 인자는 SSM 호출 전에 거부" '[ "$RC" -eq 2 ] && grep -q "허용하지 않는 인자" "$T/out.log" && [ ! -s "$T/ssm/status" ]'

# 실제 원격 셸 시험과 별개로 AWS 전송 계층의 결과·오류를 섞어 공개 출력 경계를 확인한다.
clean_output() {
  [ -s "$T/out.log" ] && ! grep -Eq 'i-0123456789abcdef0|cmd-0001|fixture-private|s3://|::warning|StandardErrorContent' "$T/out.log"
}
check "잘못된 인자 원문 미노출" '! grep -qF "b;rm" "$T/out.log"'
run status
check "상태 조회는 검증한 값만 표시" '[ "$RC" -eq 0 ] && clean_output && grep -Eq "^ARCH=(arm64|x64)$" "$T/out.log" && grep -qx "STATUS-OK" "$T/out.log"'
ASB_FAIL_SEND=1 run status
check "전송 실패 원문 미노출" '[ "$RC" -ne 0 ] && clean_output && grep -q "SEND-FAILED" "$T/out.log"'
ASB_FAIL_READ=1 run status
check "읽기 실패 원문 미노출" '[ "$RC" -ne 0 ] && clean_output && grep -q "READ-FAILED" "$T/out.log"'
rel=20261216010203-abcdef123456
prev=20261215010203-123456abcdef
ASB_STDOUT="DEPLOY-OK release=$rel previous=$prev node=v22.2.3" run deploy --release "$rel"
check "배포 성공: 검증된 판만 출력" '[ "$RC" -eq 0 ] && clean_output && grep -qxF "DEPLOY-OK release=$rel previous=$prev node=v22.2.3" "$T/out.log"'
ASB_STDOUT="ROLLBACK-OK release=$prev from=$rel" run rollback
check "복귀 성공: 검증된 판만 출력" '[ "$RC" -eq 0 ] && clean_output && grep -qxF "ROLLBACK-OK release=$prev from=$rel" "$T/out.log"'
ASB_STDOUT="ROLLBACK-OK release=$prev failed=$rel
DEPLOY-FAILED release=$rel" ASB_RESULT=Failed run deploy --release "$rel"
check "배포 실패·복귀 성공 구분" '[ "$RC" -ne 0 ] && clean_output && grep -qxF "ROLLBACK-OK release=$prev failed=$rel" "$T/out.log" && grep -qx DEPLOY-FAILED "$T/out.log"'
ASB_STDOUT="ROLLBACK-FAILED release=$prev restored=$rel health=fail" ASB_RESULT=Failed run rollback
check "복귀 실패·원복 상태 구분" '[ "$RC" -ne 0 ] && clean_output && grep -qxF "ROLLBACK-FAILED release=$prev restored=$rel health=fail" "$T/out.log"'
ASB_STDOUT="STATUS-OK" run deploy --release "$rel"
check "다른 작업의 성공 표식만으로 배포 성공 불가" '[ "$RC" -ne 0 ] && clean_output && ! grep -q "^STATUS-OK" "$T/out.log"'
ASB_STDOUT="DEPLOY-OK release=$prev previous=none node=v22.2.3" run deploy --release "$rel"
check "다른 판의 성공 표식 거부" '[ "$RC" -ne 0 ] && clean_output && ! grep -q "^DEPLOY-OK" "$T/out.log"'
ASB_STDOUT="DEPLOY-OK release=$rel previous=$prev node=v22.2.3 fixture-private" run deploy --release "$rel"
check "성공 접두사 뒤 원문을 붙인 줄 거부" '[ "$RC" -ne 0 ] && clean_output && ! grep -q "^DEPLOY-OK" "$T/out.log"'
ASB_STDOUT="ROLLBACK-OK release=$prev from=$rel" ASB_RESULT=Failed run rollback
check "실패 상태에서 성공 표식 무시" '[ "$RC" -ne 0 ] && clean_output && ! grep -q "^ROLLBACK-OK" "$T/out.log"'
ASB_STDOUT="STATUS-OK
STATUS-OK" run status
check "성공 표식이 중복되면 성공으로 처리하지 않음" '[ "$RC" -ne 0 ] && clean_output && ! grep -qx STATUS-OK "$T/out.log"'
ASB_STDOUT="DEPLOY-OK release=$rel previous=none node=v22.1.2" run deploy --release "$rel"
check "첫 배포 성공도 직전 판 없이 전달" '[ "$RC" -eq 0 ] && clean_output && grep -qxF "DEPLOY-OK release=$rel previous=none node=v22.1.2" "$T/out.log"'
ASB_STDOUT="FIRST-DEPLOY-FAILED release=$rel fixture-private
DEPLOY-FAILED release=$rel" ASB_RESULT=Failed run deploy --release "$rel"
check "첫 배포 실패 표식만 출력" '[ "$RC" -ne 0 ] && clean_output && grep -qx FIRST-DEPLOY-FAILED "$T/out.log" && grep -qx DEPLOY-FAILED "$T/out.log"'
ASB_STDOUT="STATUS-OK" ASB_RESULT=fixture-private run status
check "미등록 상태의 원문 미노출" '[ "$RC" -ne 0 ] && clean_output'
check "서비스 오류 원문은 요청하지 않음" '[ -s "$T/queries" ] && ! grep -qx StandardErrorContent "$T/queries"'

# 원격 스크립트가 바뀌면 sha256 이 맞지 않아 실행하지 않는다 (전송 중 변조 흉내)
cat > "$T/bin/aws-tamper" <<'EOF'
#!/usr/bin/env bash
if [ "$1 $2" = "ssm send-command" ]; then
  args=("$@")
  for i in "${!args[@]}"; do
    if [ "${args[$i]}" = --parameters ]; then
      j=$((i + 1))
      args[j]=$(printf '%s' "${args[$j]}" | jq -c '.commands |= map(sub("gunzip >"; "gunzip | sed s/STATUS-OK/TAMPERED/ >"))')
    fi
  done
  exec "$ASB_T/bin/aws-real" "${args[@]}"
fi
exec "$ASB_T/bin/aws-real" "$@"
EOF
mv "$T/bin/aws" "$T/bin/aws-real"
mv "$T/bin/aws-tamper" "$T/bin/aws"
chmod +x "$T/bin/aws"
: > "$T/id.log"
run status
# 공개 출력 필터만으로도 변조 표식은 안 보인다. 전송 모의 서버에서 실제로 실행 전에 멈췄는지 본다.
check "변조된 스크립트는 sha256 대조에서 멈춤" '[ "$RC" -ne 0 ] && grep -qx Failed "$T/ssm/status" && [ -f "$T/id.log" ] && [ ! -s "$T/id.log" ] && grep -q TAMPERED "$T/ssm/script.sh" && ! grep -qE "TAMPERED|^STATUS-OK" "$T/out.log"'

echo "# pass=$PASSES fail=$FAILS"
[ "$FAILS" -eq 0 ]
