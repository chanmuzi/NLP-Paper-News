#!/usr/bin/env node
// newsdesk 리더 빌드: automation/newsdesk/reader의 템플릿과 data/reader/items/*.json으로
// 게시용 파일(data/reader/index.html, data/reader/index.json)을 만든다.
// 게시는 에이전트가 Artifact 도구로 수행(PLAYBOOK.md 참고). 금지 기호 검사도 함께 실행.
//
// Usage: node scripts/reader-build.mjs

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'automation/newsdesk/reader');
const DATA = path.join(ROOT, 'data/reader');
const REQUIRED = ['id', 'date', 'published', 'category', 'depth', 'title', 'org', 'kicker', 'deck', 'summary', 'links'];
// depth별 추가 검사. deep은 원문 대역 본문, scrap은 본문 없이 썸네일과 요약(points 최대 3줄 또는 summary)만.
// body_html이 있는 scrap은 이전 항목 호환용이라 그대로 둔다.
function checkDepth(f, it) {
  const out = [];
  if (it.depth === 'deep' && !it.body_html) out.push(`${f}: missing body_html`);
  if (it.depth !== 'scrap') return out;
  if (!it.links?.length) out.push(`${f}: scrap needs at least one link`);
  if (it.points !== undefined) {
    const ok = Array.isArray(it.points) && it.points.length >= 1 && it.points.length <= 3 && it.points.every((p) => typeof p === 'string' && p.trim());
    if (!ok) out.push(`${f}: points must be 1~3 non-empty strings`);
  }
  if (!it.body_html && (it.quiz || []).length) out.push(`${f}: scrap without body_html must not have quiz`);
  return out;
}

// 후보 카드 검사. 새 형식은 points(1~3줄 불릿), 이전 형식(what, key, why)은 what만 있으면 통과.
// caution(특이사항 한 줄)은 있으면 비지 않은 문자열.
function checkCandidate(f, c) {
  const id = c.cid || '?';
  const out = ['cid', 'category', 'title', 'url', 'recommend'].filter((k) => !c[k]).map((k) => `${f}: ${id} missing ${k}`);
  if (c.points !== undefined) {
    const ok = Array.isArray(c.points) && c.points.length >= 1 && c.points.length <= 3 && c.points.every((p) => typeof p === 'string' && p.trim());
    if (!ok) out.push(`${f}: ${id} points must be 1~3 non-empty strings`);
  } else if (!c.what) out.push(`${f}: ${id} missing points`);
  if (c.caution !== undefined && !(typeof c.caution === 'string' && c.caution.trim())) out.push(`${f}: ${id} caution must be a non-empty string (omit when none)`);
  return out;
}

// class가 cls인 div를 중첩 깊이를 세어 닫는 태그까지 통째로 지운다.
// 원문 블록 안의 구성(문단만, 그림, 표)에 따라 지워지는 범위가 달라지지 않게 한다.
function stripDivs(html, cls) {
  const open = new RegExp(`<div\\b[^>]*\\bclass="(?:[^"]*\\s)?${cls}(?:\\s[^"]*)?"[^>]*>`, 'g');
  const tag = /<(\/?)div\b[^>]*>/g;
  let out = '';
  let pos = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    out += html.slice(pos, m.index);
    tag.lastIndex = open.lastIndex;
    let depth = 1;
    let end = html.length;
    for (let t = tag.exec(html); t; t = tag.exec(html)) {
      depth += t[1] ? -1 : 1;
      if (depth === 0) { end = tag.lastIndex; break; }
    }
    pos = end;
    open.lastIndex = end;
  }
  return out + html.slice(pos);
}

const tpl = fs.readFileSync(path.join(SRC, 'page.tpl.html'), 'utf8');
const css = fs.readFileSync(path.join(SRC, 'base.css'), 'utf8');
fs.writeFileSync(path.join(DATA, 'index.html'), tpl.replace('{{BASE_CSS}}', css));

const problems = [];
const items = fs.readdirSync(path.join(DATA, 'items')).filter((f) => f.endsWith('.json')).map((f) => {
  const it = JSON.parse(fs.readFileSync(path.join(DATA, 'items', f), 'utf8'));
  for (const k of REQUIRED) if (it[k] === undefined || it[k] === '') problems.push(`${f}: missing ${k}`);
  if (`${it.id}.json` !== f) problems.push(`${f}: id must match file name`);
  if (!['paper', 'news', 'dev'].includes(it.category)) problems.push(`${f}: bad category ${it.category}`);
  if (!['deep', 'scrap'].includes(it.depth)) problems.push(`${f}: bad depth ${it.depth}`);
  problems.push(...checkDepth(f, it));
  // 금지 기호(가운뎃점, en dash, em dash). 원문 그대로 인용한 .alg 코드 블록과 원문 표 셀은 예외라 경고만.
  const text = [it.title, it.deck, it.summary, it.kicker, it.kicker_sub, it.notice, ...(it.byline || []), ...(Array.isArray(it.points) ? it.points : []),
    JSON.stringify(it.quiz || [])].join('\n');
  if (/[·–—]/.test(text)) problems.push(`${f}: forbidden symbol (· – —) in metadata or quiz`);
  const outsideVerbatim = stripDivs(stripDivs(String(it.body_html || ''), 'alg'), 'orig');
  if (/[·–—]/.test(outsideVerbatim)) problems.push(`${f}: WARN forbidden symbol in body outside original excerpts`);
  const { body_html, quiz, ...meta } = it;
  return meta;
});
items.sort((x, y) => y.date.localeCompare(x.date));
// 후보 검토 파일: data/reader/review/<YYYY-MM-DD>.json
const reviewDir = path.join(DATA, 'review');
const reviews = fs.existsSync(reviewDir) ? fs.readdirSync(reviewDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map((f) => f.slice(0, 10)).sort().reverse() : [];
for (const d of reviews) {
  const r = JSON.parse(fs.readFileSync(path.join(reviewDir, `${d}.json`), 'utf8'));
  for (const c of r.candidates || []) problems.push(...checkCandidate(`review/${d}.json`, c));
  if (/[·–—]/.test(JSON.stringify(r))) problems.push(`review/${d}.json: forbidden symbol (· – —)`);
}
fs.writeFileSync(path.join(DATA, 'index.json'), JSON.stringify({ updated: new Date().toISOString(), reviews, items }, null, 1));
console.log(JSON.stringify({ items: items.length, out: ['data/reader/index.html', 'data/reader/index.json'], problems }, null, 2));
if (problems.some((p) => !p.includes('WARN'))) process.exit(1);
