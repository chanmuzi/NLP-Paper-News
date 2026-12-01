#!/bin/bash
# newsdesk "판단 완료 처리" 자동화의 precheck.
#   exit 0: 가장 최근 검토 라운드가 제출됐고 아직 처리되지 않음 → 자동화 실행
#   exit 1: 처리할 것 없음 → 건너뜀
#   exit 2: 상태를 읽지 못함(claude CLI 실패, 응답 파싱 실패) → RETRY_WAIT초 간격으로 RETRY_MAX회까지 시도한 뒤 건너뜀, stderr와 로그에 원인 기록
# 판정은 이 스크립트가 한다. claude는 rounds/<date> 문서를 JSON으로 가져오는 역할만 한다.
# 잠금: processing이 true여도 processing_at이 STALE_MIN분보다 오래됐고 processed가 아니면 멈춘 잠금으로 보고 실행.
set -u
ROOT="/Users/chanmuzi/coding/workspace/NLP-Paper-News"
READER="https://claude.ai/artifact/Si7ZTLiM6d5eN6wM44a13Z"
CLAUDE_BIN="${CLAUDE_BIN:-/Users/chanmuzi/.local/bin/claude}"
STALE_MIN="${STALE_MIN:-90}"
RETRY_MAX="${RETRY_MAX:-3}"
RETRY_WAIT="${RETRY_WAIT:-20}"
LOG="$ROOT/artifacts/newsdesk/precheck.log"
mkdir -p "$(dirname "$LOG")"
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG" >&2; }

DATE=$(python3 -c "import json;r=json.load(open('$ROOT/data/reader/index.json')).get('reviews') or [];print(r[0] if r else '')" 2>/dev/null)
[ -z "$DATE" ] && exit 1
[ -f "$ROOT/data/reader/review/$DATE.processed" ] && exit 1
cd "$ROOT" || exit 2

PROMPT="ArtifactData 도구로 url $READER 의 collection rounds, doc_id $DATE 문서를 get 하라. 해석하지 말고, 문서의 data 객체를 JSON 한 줄로만 출력하라. 문서가 없으면 {\"__missing__\": true} 만 출력하라. 다른 글자는 출력하지 마라."

# RAW(claude 응답)를 읽어 VERDICT를 정한다: PENDING* | NONE* | ERROR*
judge() {
  VERDICT=$(RAW="$RAW" STALE_MIN="$STALE_MIN" python3 - <<'PY'
import json, os, re, sys
from datetime import datetime, timezone
raw = os.environ["RAW"]
m = re.search(r"\{.*\}", raw, re.S)
if not m:
    print("ERROR no-json"); sys.exit()
try:
    d = json.loads(m.group(0))
except Exception as e:
    print(f"ERROR bad-json {e}"); sys.exit()
if d.get("__missing__") or not d.get("submitted"):
    print("NONE not-submitted"); sys.exit()
if d.get("processed") is True:
    print("NONE processed"); sys.exit()
if d.get("processing") is True:
    at = d.get("processing_at")
    try:
        age = (datetime.now(timezone.utc) - datetime.fromisoformat(str(at).replace("Z", "+00:00"))).total_seconds() / 60
    except Exception:
        age = None
    if age is not None and age >= float(os.environ["STALE_MIN"]):
        print(f"PENDING stale-lock {age:.0f}min"); sys.exit()
    print(f"NONE processing {'' if age is None else f'{age:.0f}min'}"); sys.exit()
print("PENDING submitted")
PY
  )
}

# claude가 문서를 못 가져온 경우(CLI 실패, ArtifactData 미로딩으로 JSON 없음)만 재시도한다.
# headless 시작 직후 claude-artifacts MCP 서버가 아직 연결 중이면 도구가 안 보일 수 있다.
ERR=$(mktemp)
trap 'rm -f "$ERR"' EXIT
ATTEMPT=1
while :; do
  RAW=$("$CLAUDE_BIN" -p --model haiku --allowedTools ArtifactData -- "$PROMPT" 2>"$ERR")
  CODE=$?
  if [ $CODE -ne 0 ]; then
    VERDICT="ERROR cli-exit-$CODE"
    DETAIL=$(head -c 400 "$ERR" | tr '\n' ' ')
  else
    judge
    DETAIL=$(echo "$RAW" | head -c 300 | tr '\n' ' ')
  fi
  case "$VERDICT" in
    PENDING*) log "rounds/$DATE: $VERDICT"; exit 0 ;;
    NONE*) exit 1 ;;
  esac
  if [ "$ATTEMPT" -ge "$RETRY_MAX" ]; then
    log "rounds/$DATE: cannot judge ($VERDICT) after $ATTEMPT attempts: $DETAIL"
    exit 2
  fi
  log "rounds/$DATE: attempt $ATTEMPT/$RETRY_MAX failed ($VERDICT), retry in ${RETRY_WAIT}s"
  sleep "$RETRY_WAIT"
  ATTEMPT=$((ATTEMPT + 1))
done
