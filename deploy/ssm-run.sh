#!/usr/bin/env bash
# deploy/remote-install.sh 를 SSM RunCommand 로 인스턴스에서 root 로 실행하고 결과를 출력한다 (deploy-prod.yml 이 쓴다).
#   deploy/ssm-run.sh <status|deploy|rollback> [remote-install.sh 인자...]
#   deploy/ssm-run.sh --print-payload      실제로 보내는 스크립트(주석 제거본)를 출력 — 시험용
# 환경: AWS_REGION, INSTANCE_ID, OIDC 로 받은 AWS 자격. 필요: aws cli v2, jq, gzip, base64, sha256sum
# 스크립트는 주석 줄을 빼고 gzip+base64 로 명령에 실어 보내고, 인스턴스에서 sha256 을 맞춘 뒤 실행한다 (S3 를 거치지 않는다).
# 종료 코드: SSM 이 Success 이고 작업과 대상이 일치하는 결과 표식이 정확히 하나여야 0.
set -euo pipefail

# SendCommand 파라미터 한도는 문서로 확인되지 않는다. Argus 운영 배포가 실어 본 크기(gzip+base64 5,408바이트)를 넘기지 않는다.
MAX_PAYLOAD=5408
script="$(cd "$(dirname "$0")" && pwd)/remote-install.sh"

# 첫 줄(shebang)은 두고 빈 줄과 주석만 있는 줄을 뺀다. heredoc 안의 줄까지 지울 수 있어 remote-install.sh 에는 heredoc 을 쓰지 않는다.
payload() { awk 'NR == 1 || !/^[[:space:]]*(#|$)/' "$script"; }

if [ "${1:-}" = --print-payload ]; then payload; exit 0; fi
: "${AWS_REGION:?}" "${INSTANCE_ID:?}"
case "${1:-}" in status|deploy|rollback) ;; *) echo '허용하지 않는 작업' >&2; exit 2 ;; esac
expected=""
prev=""
for a in "$@"; do
  case "$a" in *[!A-Za-z0-9._/:=-]*|'') echo "허용하지 않는 인자" >&2; exit 2 ;; esac
  if [ "$prev" = --release ]; then expected=$a; fi
  prev=$a
done
if [ "$1" = deploy ] && ! [[ $expected =~ ^[0-9]{14}-[0-9a-f]{12}$ ]]; then
  echo '허용하지 않는 배포판 이름' >&2
  exit 2
fi
if grep -q '<<' "$script"; then echo "remote-install.sh 에 heredoc 이 있으면 주석 제거가 안전하지 않아요" >&2; exit 1; fi

sha=$(payload | sha256sum | cut -d' ' -f1)
b64=$(payload | gzip -9n | base64 | tr -d '\n')
if [ "${#b64}" -gt "$MAX_PAYLOAD" ]; then
  echo "SSM 으로 보낼 스크립트가 커요: ${#b64} > $MAX_PAYLOAD 바이트 (remote-install.sh 를 줄이거나 S3 경유로 바꿔야 해요)" >&2
  exit 1
fi
params=$(jq -nc --arg b64 "$b64" --arg sha "$sha" --arg args "$*" '{
  commands: [
    "set -eu",
    "f=$(mktemp)",
    "trap \"rm -f $f\" EXIT",
    ("echo " + $b64 + " | base64 -d | gunzip > \"$f\""),
    ("echo \"" + $sha + "  $f\" | sha256sum -c --quiet -"),
    ("bash \"$f\" " + $args)
  ],
  executionTimeout: ["900"]
}')

# AWS 오류와 원격 stdout·stderr에는 운영 식별자나 서비스 내용이 있을 수 있다.
# 공개 로그에는 해당 작업에서 기대한 형식을 온전히 만족하는 결과만 남긴다.
if ! cid=$(aws ssm send-command --region "$AWS_REGION" --instance-ids "$INSTANCE_ID" \
  --document-name AWS-RunShellScript --comment "argus-slack-bot $1 run=${GITHUB_RUN_ID:-manual}" \
  --parameters "$params" --query Command.CommandId --output text 2>/dev/null); then
  echo '[ssm] SEND-FAILED' >&2
  exit 1
fi
echo "[ssm] $1 payload=${#b64}B" >&2

read_field() {
  aws ssm get-command-invocation --region "$AWS_REGION" --command-id "$cid" --instance-id "$INSTANCE_ID" \
    --query "$1" --output text 2>/dev/null
}
status=Pending
for _ in $(seq 1 200); do
  sleep "${SSM_POLL_INTERVAL:-5}"
  status=$(read_field Status) || { status=Pending; continue; }
  case "$status" in
    Success|Failed|Cancelled|TimedOut) break ;;
    Pending|Delayed|InProgress|Cancelling) ;;
    *) status=Unknown; break ;;
  esac
done
echo "[ssm] status=$status" >&2
out=$(read_field StandardOutputContent) || { echo '[ssm] READ-FAILED' >&2; exit 1; }

# 작업·종료 상태·배포 대상이 다르면 유효한 성공 표식이라도 사용하지 않는다.
rel='[0-9]{14}-[0-9a-f]{12}'
if [ "$status" != Success ]; then
  while IFS= read -r line; do
    case "$1" in
      deploy)
        pattern="^ROLLBACK-OK release=$rel failed=$rel$"
        if [[ $line =~ $pattern && $line == *" failed=$expected" ]]; then printf '%s\n' "$line"; fi
        case "$line" in
          ROLLBACK-FAILED\ *) echo ROLLBACK-FAILED ;;
          FIRST-DEPLOY-FAILED\ *) echo FIRST-DEPLOY-FAILED ;;
        esac ;;
      rollback)
        pattern="^ROLLBACK-FAILED release=$rel restored=$rel health=(ok|fail)$"
        if [[ $line =~ $pattern ]]; then printf '%s\n' "$line"; fi ;;
    esac
  done <<< "$out"
  case "$1" in deploy) echo DEPLOY-FAILED ;; rollback) echo ROLLBACK-FAILED ;; status) echo STATUS-FAILED ;; esac
  exit 1
fi

case "$1" in
  status) pattern='^STATUS-OK$' ;;
  deploy) pattern="^DEPLOY-OK release=$rel previous=($rel|none) node=v22[.][0-9]+[.][0-9]+$" ;;
  rollback) pattern="^ROLLBACK-OK release=$rel from=$rel$" ;;
esac
marker=""
while IFS= read -r line; do
  if [[ $line =~ $pattern ]]; then
    [ -z "$marker" ] || { echo '[ssm] DUPLICATE-RESULT' >&2; exit 1; }
    if [ "$1" = deploy ] && [[ $line != "DEPLOY-OK release=$expected "* ]]; then
      echo '[ssm] RELEASE-MISMATCH' >&2
      exit 1
    fi
    marker=$line
  elif [ "$1" = status ]; then
    safe="^(ARCH=(arm64|x64)|CURRENT=($rel)?|(CONFIG|UNIT|SERVICE_USER)=(present|missing)|SERVICE=(active|inactive|failed|activating|deactivating)|HEALTH slack=[0-9]{3} oauth=[0-9]{3})$"
    if [[ $line =~ $safe ]]; then printf '%s\n' "$line"; fi
  fi
done <<< "$out"
[ -n "$marker" ] || { echo '[ssm] RESULT-MISSING' >&2; exit 1; }
printf '%s\n' "$marker"
