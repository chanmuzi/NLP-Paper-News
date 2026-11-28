# newsdesk 관심사 기준

`data/items.json` 게시 이력(1,928건, 2026년 하반기 92건) 분석에서 뽑은 선별 기준. 판단 로그(`data/candidates.jsonl`)가 쌓이면 범주별 일치율을 보고 갱신한다.

## 거의 항상 게시 (추천: post)

- frontier lab의 모델, 제품 릴리즈와 기술 리포트: OpenAI, Anthropic, Google, Google DeepMind, Meta, xAI
- 주요 open-weight 랩 릴리즈: Qwen (Alibaba), Moonshot (Kimi), Z.ai (GLM), MiniMax, NVIDIA Nemotron, Ai2, Liquid AI, Xiaomi MiMo, Thinking Machines, Reflection, Mistral, DeepSeek
- 한국 기업의 파운데이션 모델: Upstage, LG (EXAONE), Naver, Kakao 등

## 판단 필요 (추천과 함께 질문)

- arXiv 논문: 주당 약 1편 수준으로 비중이 줄었음(2024년 63% → 2026년 하반기 23%). 기업 소속 논문 비중이 높음(52%)
  - 우선: agent, reasoning, self-improvement, 평가 방법론, 효율(long context, compaction), 모델 내부 분석
  - 신호: HF Daily Papers upvotes, 여러 출처 동시 언급, frontier 또는 open-weight 랩 소속
  - 후순위: 좁은 응용(의료, 로보틱스 단일 과제, 3D, 비디오 생성 단독), 벤치마크만 새로 낸 논문
- 개발 도구, API 업데이트: Cursor, Codex, Claude Code 같은 coding agent 도구, 주요 API 신기능
- 업계 뉴스: 인수, IPO, 대형 투자. AI 연구와 직접 연결될 때만

## 거의 게시하지 않음 (추천: skip)

- 일반 IT 뉴스, AI와 무관한 GeekNews 항목, 개인 프로젝트 홍보
- 같은 랩의 사소한 점진 업데이트(버그 수정, 지역 확대)

## 분량

- 2026년 하반기 주당 평균 약 4.6건, 커밋 1회에 1~2건이 대부분
- 하루 제안은 최대 5건, 게시한 항목은 모두 리더에 정리 (원문 대역은 owner가 검토 화면에서 고른 논문)
