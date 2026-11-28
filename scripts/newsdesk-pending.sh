#!/bin/bash
# newsdesk "판단 완료 처리" 자동화의 precheck.
# 가장 최근 검토 라운드가 "제출됨, 아직 처리 안 됨"이면 exit 0(자동화 실행), 아니면 exit 1(건너뜀).
# 1) 로컬 완료 표시(data/reader/review/<date>.processed)가 있으면 Claude 호출 없이 바로 건너뜀
# 2) 없으면 headless Claude(Haiku)로 리더 db의 rounds/<date>를 읽어 판정
set -u
ROOT="/Users/chanmuzi/coding/workspace/NLP-Paper-News"
READER="https://claude.ai/artifact/Si7ZTLiM6d5eN6wM44a13Z"
CLAUDE_BIN="/Users/chanmuzi/.local/bin/claude"
DATE=$(python3 -c "import json;r=json.load(open('$ROOT/data/reader/index.json')).get('reviews') or [];print(r[0] if r else '')" 2>/dev/null)
[ -z "$DATE" ] && exit 1
[ -f "$ROOT/data/reader/review/$DATE.processed" ] && exit 1
cd "$ROOT" || exit 1
OUT=$("$CLAUDE_BIN" -p --model haiku --allowedTools ArtifactData -- "ArtifactData 도구로 url $READER 의 collection rounds, doc_id $DATE 문서를 get 하라. 문서가 있고 submitted가 true이며 processed와 processing이 모두 true가 아니면 정확히 PENDING, 그 외에는 정확히 NONE 한 단어만 출력하라." 2>/dev/null | tr -d '[:space:]')
[ "$OUT" = "PENDING" ] && exit 0
exit 1
