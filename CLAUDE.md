# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

AI/NLP/ML 분야의 최신 논문, 개발자 블로그, 뉴스를 매주 큐레이션하는 풀스택 프로젝트. Astro SSG 기반 웹사이트 + GitHub Actions 기반 X 자동 포스팅 파이프라인으로 구성.

- 웹사이트: https://chanmuzi.github.io/NLP-Paper-News/
- 데이터 소스(SSOT): `data/items.json` (1,600+ 항목)

## Commands

### 프론트엔드 (web/)

```bash
cd web && npm install    # 의존성 설치
cd web && npm run dev    # 로컬 개발 서버 (localhost:4321)
cd web && npm run build  # 정적 빌드 (web/dist/)
cd web && npm run preview # 빌드 결과 미리보기
```

### 스크립트 (scripts/)

```bash
# 항목 추가 (대화형)
node scripts/add-item.mjs --interactive

# 항목 추가 (직접)
node scripts/add-item.mjs --org "OpenAI" --title "Title" --url "https://..." --bullets "point1" "point2"

# X 스레드 생성 (로컬 테스트)
node scripts/build-digest.mjs --input artifacts/new-items.json --out-dir artifacts --site-base-url "https://chanmuzi.github.io/NLP-Paper-News/"
```

## Architecture

### 데이터 흐름

```
data/items.json (단일 소스)
    ↓ 빌드타임 임포트
web/ (Astro SSG → 정적 HTML)
    ↓ GitHub Pages 배포
웹사이트 (검색/북마크는 클라이언트 JS)
```

### X 포스팅 파이프라인

```
[admin UI 흐름]
admin 페이지에서 항목 추가 → Git Data API로 main에 commit/push
    → admin UI가 notify.yml workflow_dispatch 명시 호출
    → notify.yml(Prepare X Thread Draft): extract-new-items → build-digest → 아티팩트 업로드
    → 웹 UI에서 승인
    → post-approved.yml: post-x.mjs → X API 게시

[/post 직접 게시 흐름]
Claude Code /post → X 직접 게시(post-x.mjs) → items.json commit/push
    → /post가 deploy.yml workflow_dispatch 명시 호출(gh workflow run)
    → deploy.yml: 사이트 빌드·배포
    (push 자동 트리거는 없음 — notify.yml은 push 트리거가 없고
     deploy.yml은 paths-ignore: ["data/items.json"]으로 items.json만 바뀐 commit 스킵.
     그래서 /post는 admin 흐름의 post-approved.yml과 대칭으로 배포를 명시 트리거한다)
```

### 프론트엔드 (web/)

- **Astro 5 SSG** + **Tailwind CSS 3.4** + **TypeScript**
- 주요 페이지: index(홈), search(검색), bookmarks(북마크), admin(항목 관리)
- 클라이언트 기능: 북마크(localStorage), 검색 필터링, 다크모드, GitHub API 연동(항목 추가/삭제)
- Astro 설정: `site: chanmuzi.github.io`, `base: /NLP-Paper-News`, `output: static`

### 스크립트 (scripts/)

Node.js ESM (.mjs) 유틸리티. CI에서 주로 사용:
- `add-item.mjs` - 항목 추가 CLI
- `extract-new-items.mjs` - 이전 커밋 대비 신규 항목 추출
- `build-digest.mjs` - X 스레드 생성 (규칙 기반 또는 OpenAI)
- `post-x.mjs` - X API 게시 (OAuth 1.0a)
- `rewrite-x-thread.mjs` - OpenAI 기반 X 스레드 편집

### CI/CD (.github/workflows/)

- `deploy.yml` - main push 시 GitHub Pages 자동 배포 (단 `paths-ignore: ["data/items.json"]` — items.json만 변경된 commit은 push 자동 빌드/배포 스킵). items.json만 바뀌는 두 흐름은 배포를 명시 트리거한다: admin 흐름은 `post-approved.yml`의 `Trigger deploy on success` 스텝, /post 흐름은 스킬이 push 직후 `gh workflow run deploy.yml --ref main` 호출. 그 외 수동 배포가 필요하면 동일 명령 사용
- `notify.yml` - X 스레드 드래프트 준비 (workflow 이름: `Prepare X Thread Draft`). admin UI의 `workflow_dispatch` 호출로만 트리거 — push 자동 트리거 없음
- `post-approved.yml` - 승인된 X 스레드 게시 (workflow_dispatch)
- `rewrite-x-draft.yml` - X 스레드 편집 (workflow_dispatch)

## Key Conventions

### 데이터 모델 (items.json)

```json
{
  "id": "unique-slug",
  "type": "paper|dev|news",
  "org": "기관명",
  "title": "제목",
  "url": "https://...",
  "date": "2026-02-W03",
  "year": "2026", "month": "2", "week": "3",
  "bullets": [{ "text": "설명", "level": 1 }],
  "tags": []
}
```

### X 글자수 계산

- Hard limit: 280자
- URL은 23자로 정규화
- 한글/이모지는 2배 가중 (Grapheme segmenter 사용)
- 안전 한도: `X_SAFE_LIMIT` (기본 260), 생성 여유: `X_GEN_MARGIN` (기본 16)

### 환경 변수

- `ENABLE_X_POST` - X 실제 게시 on/off
- `ENABLE_AI_X_COPY` - OpenAI 카피 생성 on/off
- `OPENAI_API_KEY` - AI 카피 생성 시 필요
- `X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_TOKEN_SECRET` - X API

### artifacts/ 디렉토리

로컬 테스트/디버그 전용 출력 디렉토리. `build-digest.mjs`, `extract-new-items.mjs` 등 스크립트 실행 시 생성되는 산출물(digest.json, social-draft.md, email.html 등)이 저장된다. 모두 재생성 가능한 임시 파일이므로 `.gitignore`에 포함되어 있으며, 커밋하지 않는다.

### Git Push 전 체크

push 전에 로컬 브랜치가 리모트 대비 최신 상태인지 확인한다. 뒤처져 있으면 사용자에게 상황을 보고하고, 어떻게 진행할지(pull, rebase 등) 컨펌을 받은 뒤 실행한다. 임의로 판단하지 않는다.

### 디자인

- Anthropic/Claude 톤: 테라코타, 세이지 그린, 뮤티드 블루 색상 팔레트
- 다크모드: class 기반 (`tailwind.config.mjs`의 커스텀 색상 참조)
- 한국어 UI

## newsdesk (Orca 매일 큐레이션 자동화)

Orca의 `newsdesk` 봇이 매일 08:30(KST) 무료 출처에서 후보를 모아 게시 여부를 묻고, 판단을 기록하고, 승인된 항목을 `/post` 흐름으로 게시하고, 비공개 리더 아티팩트를 갱신한다. 절차 전체는 `automation/newsdesk/PLAYBOOK.md`.

| 경로 | 용도 | git |
|---|---|---|
| `automation/newsdesk/PLAYBOOK.md` | 봇 작업 절차, 판단 요청 형식, 리더 작성 규칙 | 추적 |
| `automation/newsdesk/interests.md` | 선별 기준 (게시 이력 분석 기반) | 추적 |
| `automation/newsdesk/sources.json` | 수집 출처 (무료, 로그인 불필요) | 추적 |
| `automation/newsdesk/reader/` | 리더 페이지 템플릿 | 추적 |
| `scripts/collect-candidates.mjs` | 후보 수집, 출처 간 중복 병합, `items.json` 중복 표시 | 추적 |
| `scripts/record-decision.mjs` | 후보별 에이전트 판단과 사용자 판단 기록 | 추적 |
| `scripts/reader-build.mjs` | 리더 빌드와 검사 | 추적 |
| `scripts/capture-page.mjs` | 뉴스 원문 페이지 전체 캡처 (headless Chrome) | 추적 |
| `scripts/newsdesk-pending.sh` | "판단 완료 처리" 자동화 precheck: 최근 라운드가 제출됐고 미처리일 때만 실행 | 추적 |
| `data/candidates.jsonl` | **판단 로그** (게시/넘김/보류, 사유 코드) | **gitignore** |
| `data/reader/` | 리더 데이터 (항목 JSON, index, 원문 그림·캡처 blob 목록) | **gitignore** |
| `artifacts/newsdesk/` | 날짜별 수집 결과 | gitignore |

- **판단 로그는 커밋하지 않는다.** 공개 레포라 넘긴 항목과 사유가 노출되지 않도록 `.gitignore`로 제외. 로컬에서만 쌓이며, 범주별 에이전트/사용자 일치율을 보고 자동 게시 범위를 넓히는 근거로 쓴다
- 리더 데이터도 원문 그림과 캡처를 포함하므로 커밋하지 않는다. 리더는 비공개 claude.ai 아티팩트
- **절대 규칙: 불필요한 텍스트 금지.** 리더와 모든 UI에 부제, 슬로건, 사용법 안내, 상태를 다시 읽어 주는 줄, 건수, 장식용 라벨을 넣지 않는다. 지워도 잃는 정보가 없는 줄은 넣지 않는다 (상세: `automation/newsdesk/PLAYBOOK.md`)

## Workflow / CI 변경 시 동기화

`.github/workflows/*.yml`의 정의(트리거/이름/inputs)를 변경할 때는 다음 파일·위치도 같은 PR에서 함께 갱신한다. 한 군데라도 누락되면 docs와 실제 동작이 어긋난다.

**갱신 대상 (사실 정합성)**
- `CLAUDE.md` — 위 "X 포스팅 파이프라인" 흐름도, "CI/CD" 섹션
- `README.md` — 자동 X 포스팅 섹션 (트리거/스위치 설명)
- `docs/notification-runbook.md` — 트리거 목록, 테스트 절차
- `.claude/commands/post.md` — Step 4c push trigger 동작 설명
- `web/src/pages/admin.astro` — 워크플로우 이름 비교(`run.name === '...'`), 폴링 fallback 쿼리(`event=...`), `dispatches` 호출 경로

**변경 직전 직접 확인 (Verify Before Acting)**
1. 대상 워크플로우의 모든 trigger (`on.push.paths`, `on.pull_request.paths`, `on.workflow_dispatch.inputs`) 정의를 파일에서 직접 읽는다 — 추정·메모리에 의존하지 않는다.
2. 의존하는 다른 워크플로우(예: `deploy.yml`의 `paths-ignore`, `post-approved.yml`의 inputs) 정의를 확인한다.
3. admin UI(`web/src/pages/admin.astro`)에서 그 워크플로우 이름·이벤트로 폴링·매칭하는 위치를 grep으로 찾아 함께 갱신한다.
