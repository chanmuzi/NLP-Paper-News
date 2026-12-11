#!/bin/bash
# newsdesk "판단 완료 처리" 자동화의 precheck.
#   exit 0: 가장 최근 검토 라운드가 제출됐고 아직 처리되지 않음 → 자동화 실행
#   exit 1: 처리할 것 없음 → 건너뜀
#   exit 2: 상태를 읽지 못함 → RETRY_WAIT초 간격으로 RETRY_MAX회까지 시도한 뒤 건너뜀
# 판정은 이 스크립트가 한다. claude는 db_get 도구를 호출하는 역할만 하고,
# 문서는 claude의 답변이 아니라 스트림에 찍힌 도구 결과에서 직접 읽는다.
# 도구를 호출한 흔적이 없으면 답변에 무엇이 적혀 있든 ERROR다.
# NONE은 연속 두 번 같은 상태로 읽혔을 때만 확정한다.
# 모든 판정은 사용한 DATE, 읽은 원문 앞부분과 함께 로그에 남긴다.
# 잠금: processing이 true여도 processing_at이 STALE_MIN분보다 오래됐고 processed가 아니면 멈춘 잠금으로 보고 실행.
set -u
ROOT="${NEWSDESK_ROOT:-/Users/chanmuzi/coding/workspace/NLP-Paper-News}"
READER="https://claude.ai/artifact/Si7ZTLiM6d5eN6wM44a13Z"
# 리더 아티팩트의 slug(UUID). 2026-12-11부터 ArtifactData 대신 claude-artifacts MCP의 db_get을 쓴다.
SLUG="${READER_SLUG:-d03200e7-e6f9-4c2b-a461-e374f58c36cc}"
TOOL="mcp__claude-artifacts__db_get"
CLAUDE_BIN="${CLAUDE_BIN:-/Users/chanmuzi/.local/bin/claude}"
MODEL="${PRECHECK_MODEL:-haiku}"
STALE_MIN="${STALE_MIN:-90}"
RETRY_MAX="${RETRY_MAX:-3}"
RETRY_WAIT="${RETRY_WAIT:-20}"
# 자동화의 precheck 제한 시간은 120초. 그 안에 끝나도록 전체와 호출 한 번의 한도를 둔다.
BUDGET="${PRECHECK_BUDGET:-105}"
CALL_TIMEOUT="${PRECHECK_CALL_TIMEOUT:-40}"
LOG="${PRECHECK_LOG:-$ROOT/artifacts/newsdesk/precheck.log}"
mkdir -p "$(dirname "$LOG")"
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" | tee -a "$LOG" >&2; }

DATE=$(python3 -c "import json;r=json.load(open('$ROOT/data/reader/index.json')).get('reviews') or [];print(r[0] if r else '')" 2>/dev/null)
if [ -z "$DATE" ]; then log "rounds/-: NONE no-review-date"; exit 1; fi
if [ -f "$ROOT/data/reader/review/$DATE.processed" ]; then log "rounds/$DATE: NONE local-processed-file"; exit 1; fi
cd "$ROOT" || { log "rounds/$DATE: ERROR cannot-cd $ROOT"; exit 2; }

PROMPT="$TOOL 도구로 slug $SLUG 의 path rounds/$DATE 문서를 읽어라. 해석하지 말고, 문서의 data 객체를 JSON 한 줄로만 출력하라. 문서가 없으면 {\"__missing__\": true} 만 출력하라. 다른 글자는 출력하지 마라."

# ArtifactData는 CLAUDE_CODE_ENTRYPOINT=orca 인 세션에만 실린다(Orca 터미널이 넣어 주는 값).
# 자동화 precheck는 이 값 없이 실행돼 도구가 한 번도 로딩되지 않았으므로 직접 지정한다.
export CLAUDE_CODE_ENTRYPOINT="${PRECHECK_ENTRYPOINT:-orca}"

# claude를 한 번 실행하고 세 줄을 출력한다: 판정(PENDING*|NONE*|ERROR*), 상태 키, 읽은 원문 앞부분.
read_round() {
  CLAUDE_BIN="$CLAUDE_BIN" MODEL="$MODEL" PROMPT="$PROMPT" DATE="$DATE" TOOL="$TOOL" STALE_MIN="$STALE_MIN" TIMEOUT="$1" python3 - <<'PY'
import json, os, re, subprocess, sys
from datetime import datetime, timezone

DATE = os.environ["DATE"]
TOOL = os.environ["TOOL"]


def head(s, n=300):
    return re.sub(r"\s+", " ", str(s))[:n]


def done(verdict, key="", raw=""):
    print(verdict)
    print(key)
    print(head(raw))
    sys.exit()


try:
    p = subprocess.run(
        [os.environ["CLAUDE_BIN"], "-p", "--model", os.environ["MODEL"], "--allowedTools", TOOL,
         "--output-format", "stream-json", "--verbose", "--", os.environ["PROMPT"]],
        capture_output=True, text=True, timeout=float(os.environ["TIMEOUT"]), stdin=subprocess.DEVNULL,
    )
except subprocess.TimeoutExpired:
    done(f"ERROR cli-timeout {os.environ['TIMEOUT']}s")
except OSError as e:
    done("ERROR cli-spawn", raw=e)
if p.returncode != 0:
    done(f"ERROR cli-exit-{p.returncode}", raw=p.stderr or p.stdout)

init_tools, call_id, result, text = None, None, None, ""
for line in p.stdout.splitlines():
    try:
        ev = json.loads(line)
    except ValueError:
        continue
    if ev.get("type") == "system" and ev.get("subtype") == "init":
        init_tools = ev.get("tools")
    if ev.get("type") == "result":
        text = ev.get("result") or text
    content = (ev.get("message") or {}).get("content")
    if not isinstance(content, list):
        continue
    for c in content:
        if not isinstance(c, dict):
            continue
        if c.get("type") == "tool_use" and c.get("name") == TOOL:
            i = c.get("input") or {}
            if i.get("path") == f"rounds/{DATE}":
                call_id, result = c.get("id"), None
        elif c.get("type") == "tool_result" and call_id and c.get("tool_use_id") == call_id:
            result = c

answer = f"answer={head(text, 200)}"
if isinstance(init_tools, list) and TOOL not in init_tools:
    done("ERROR tool-not-loaded", raw=answer)
if result is None:
    done("ERROR tool-not-called", raw=answer)
body = result.get("content")
if isinstance(body, list):
    body = "\n".join(b.get("text", "") for b in body if isinstance(b, dict))
body = str(body or "")
# 로그에는 안내문(notice)과 태그를 뺀 도구 결과를 남긴다.
raw = "tool=" + head(" ".join(l for l in body.splitlines() if l.strip().startswith("{") and "notice" not in l), 280)
if result.get("is_error"):
    done("ERROR tool-error", raw=raw)

# db_get 결과: 요약 JSON 한 줄(exists, version), 그다음 untrusted-document 태그 안에 data 한 줄.
d, summary = None, None
lines = [l.strip() for l in body.splitlines() if l.strip().startswith("{")]
for line in lines:
    try:
        obj = json.loads(line)
    except ValueError:
        continue
    if not isinstance(obj, dict):
        continue
    if summary is None and "exists" in obj:
        summary = obj
    elif summary is not None and d is None:
        d = obj
if summary is not None and summary.get("exists") is False:
    done("NONE missing", "missing", raw)
if d is None:
    done("ERROR tool-result-unparsed", raw=raw)

key = json.dumps(d, sort_keys=True, ensure_ascii=False)
if not d.get("submitted"):
    done("NONE not-submitted", key, raw)
if d.get("processed") is True:
    done("NONE processed", key, raw)
if d.get("processing") is True:
    try:
        at = datetime.fromisoformat(str(d.get("processing_at")).replace("Z", "+00:00"))
        age = (datetime.now(timezone.utc) - at).total_seconds() / 60
    except Exception:
        age = None
    if age is not None and age >= float(os.environ["STALE_MIN"]):
        done(f"PENDING stale-lock {age:.0f}min", key, raw)
    done(f"NONE processing {'' if age is None else f'{age:.0f}min'}".rstrip(), key, raw)
done("PENDING submitted", key, raw)
PY
}

START=$SECONDS
READ=0
ERRORS=0
PREV_KEY=""
while :; do
  LEFT=$((BUDGET - (SECONDS - START)))
  if [ "$LEFT" -lt 10 ]; then
    log "rounds/$DATE: ERROR out-of-time after $READ reads ($((SECONDS - START))s)"
    exit 2
  fi
  T=$CALL_TIMEOUT
  [ "$LEFT" -lt "$T" ] && T=$LEFT
  READ=$((READ + 1))
  OUT=$(read_round "$T")
  VERDICT=$(echo "$OUT" | sed -n 1p)
  KEY=$(echo "$OUT" | sed -n 2p)
  RAW=$(echo "$OUT" | sed -n 3p)
  [ -z "$VERDICT" ] && VERDICT="ERROR reader-no-output"
  log "rounds/$DATE: read $READ $VERDICT | $RAW"
  case "$VERDICT" in
    PENDING*) exit 0 ;;
    NONE*)
      # 같은 상태가 연속 두 번 읽혀야 NONE으로 확정한다.
      if [ -n "$PREV_KEY" ] && [ "$KEY" = "$PREV_KEY" ]; then exit 1; fi
      PREV_KEY="$KEY"
      ;;
    *)
      PREV_KEY=""
      ERRORS=$((ERRORS + 1))
      if [ "$ERRORS" -ge "$RETRY_MAX" ]; then
        log "rounds/$DATE: cannot judge after $ERRORS errors ($VERDICT)"
        exit 2
      fi
      sleep "$RETRY_WAIT"
      ;;
  esac
done
