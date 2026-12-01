#!/usr/bin/env node
// newsdesk 후보 수집: automation/newsdesk/sources.json의 무료 출처를 돌아 최근 소식을 모으고,
// URL 정규화로 출처 간 중복을 합치고, data/items.json에 이미 있는 항목을 표시한다.
// 선별(관심사 판단)은 하지 않는다. 판단은 newsdesk 에이전트가 PLAYBOOK.md 기준으로 수행.
//
// Usage:
//   node scripts/collect-candidates.mjs [--hours 36] [--date YYYY-MM-DD] [--out <path>] [--no-state]
//   --no-state: HF trending의 '본 모델' 기록을 갱신하지 않음(시험 실행용)
// 후보마다 already_posted(items.json에 있음), already_decided(data/candidates.jsonl에 판단 기록 있음)를 표시한다.
// Output (default): artifacts/newsdesk/candidates-<date>.json

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { normalizeUrlForComparison } from './lib/normalize-url.mjs';
import { findDuplicatesByUrl } from './lib/check-duplicates.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function parseArgs(argv) {
  const args = { hours: 36, date: '', out: '', noState: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--hours') args.hours = Number(argv[++i]);
    else if (a === '--date') args.date = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--no-state') args.noState = true;
    else if (a === '--help' || a === '-h') { console.log('node scripts/collect-candidates.mjs [--hours 36] [--date YYYY-MM-DD] [--out <path>] [--no-state]\n  --no-state  HF trending 본 모델 기록을 갱신하지 않음(시험 실행용)'); process.exit(0); }
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!Number.isFinite(args.hours) || args.hours <= 0) throw new Error('--hours must be a positive number');
  if (args.date && (!/^\d{4}-\d{2}-\d{2}$/.test(args.date) || (toIso(`${args.date}T00:00:00Z`) || '').slice(0, 10) !== args.date)) {
    throw new Error(`--date must be a valid YYYY-MM-DD date: ${args.date}`);
  }
  return args;
}

function kstDate(d = new Date()) {
  return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

async function fetchText(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*' }, signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      throw new Error(`HTTP ${res.status}${body ? ` ${body}` : ''}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

const decode = (s = '') => s
  .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&amp;/g, '&');
const stripTags = (s = '') => decode(s).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1].trim()) : '';
};

// 해석할 수 없는 날짜는 null (RangeError로 출처 전체가 실패하지 않도록)
function toIso(value) {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function parseFeed(xml) {
  const items = [];
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const blocks = xml.match(isAtom ? /<entry[\s>][\s\S]*?<\/entry>/gi : /<item[\s>][\s\S]*?<\/item>/gi) || [];
  for (const b of blocks) {
    let link = '';
    if (isAtom) {
      const alt = b.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i) || b.match(/<link[^>]*href=["']([^"']+)["']/i);
      link = alt ? decode(alt[1]) : '';
    } else {
      link = tag(b, 'link') || (b.match(/<guid[^>]*isPermaLink=["']true["'][^>]*>([^<]+)</i) || [])[1] || '';
    }
    const date = tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date');
    const summary = stripTags(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content:encoded') || tag(b, 'content')).slice(0, 600);
    items.push({ title: stripTags(tag(b, 'title')), url: link.trim(), published: toIso(date), summary });
  }
  return items;
}

const HF_MODEL_EXCLUDE_AUTHORS = new Set(['unsloth', 'bartowski', 'mradermacher', 'lmstudio-community', 'thebloke', 'quantfactory']);
const HF_MODEL_EXCLUDE_NAME = /(gguf|awq|gptq|mlx|abliterated|quantized)/i;
const HF_MODEL_MAX_AGE_DAYS = 7;
// trending에 처음 등장한 모델을 고르기 위한 기록 { model id: 처음 본 날짜(KST, 수집 기준일) }. artifacts/는 gitignore 대상
// 수집 기준일 D에서는 D보다 이전 날짜에 본 모델만 '본 모델'로 친다. 같은 날 재실행해도 그날 새로 본 모델은 다시 후보가 된다.
const HF_MODELS_SEEN_PATH = path.join(ROOT, 'artifacts/newsdesk/hf-models-seen.json');
function loadSeen() { try { return JSON.parse(fs.readFileSync(HF_MODELS_SEEN_PATH, 'utf8')); } catch { return {}; } }
const hfModelState = { seen: loadSeen(), current: [], date: '' };
const HF_DAYS = 3; // 주말에는 빈 결과([])가 정상이라 최근 3일을 본다

// HF Daily Papers는 date를 UTC 기준 오늘까지만 허용한다(미래 날짜는 400).
// 08:30 KST는 UTC로 전날 23:30이므로, 기준일(KST)과 UTC 오늘 중 이른 날부터 거슬러 HF_DAYS일을 조회한다.
function hfDates(baseDate) {
  const utcToday = new Date().toISOString().slice(0, 10);
  const start = baseDate < utcToday ? baseDate : utcToday;
  const t = Date.parse(`${start}T00:00:00Z`);
  return Array.from({ length: HF_DAYS }, (_, i) => new Date(t - i * 86400000).toISOString().slice(0, 10));
}

// 반환: { items, errors } — errors는 일부 요청(HF 날짜, HN 키워드)만 실패한 경우의 부분 실패 목록
async function collectSource(src, sinceMs, dateStr) {
  if (src.type === 'hf-daily') {
    const items = [];
    const errors = [];
    const seen = new Set();
    for (const d of hfDates(dateStr)) {
      let json;
      try {
        json = JSON.parse(await fetchText(`${src.url}?date=${d}&limit=100`));
      } catch (err) {
        errors.push(`${d}: ${String(err.message || err)}`);
        continue;
      }
      for (const e of Array.isArray(json) ? json : []) {
        const p = e.paper || {};
        if (!p.id || seen.has(p.id)) continue;
        seen.add(p.id);
        items.push({
          title: (p.title || e.title || '').trim(),
          url: `https://arxiv.org/abs/${p.id}`,
          published: toIso(e.publishedAt || p.publishedAt),
          summary: (p.ai_summary || p.summary || '').replace(/\s+/g, ' ').slice(0, 600),
          signals: { hf_upvotes: p.upvotes ?? null, hf_org: p.organization?.fullname || p.organization?.name || null, hf_date: d },
        });
      }
    }
    if (errors.length === HF_DAYS) throw new Error(errors.join(' | '));
    return { items, errors };
  }
  if (src.type === 'hf-models') {
    // HF trending models: trending에 처음 등장했고 생성 7일 이내인 모델만. 양자화와 파생 사본 제외
    const list = JSON.parse(await fetchText(src.url));
    const maxAgeMs = Date.now() - HF_MODEL_MAX_AGE_DAYS * 86400000;
    const eligible = (Array.isArray(list) ? list : [])
      .filter((m) => m.id && !HF_MODEL_EXCLUDE_AUTHORS.has(m.id.split('/')[0].toLowerCase()) && !HF_MODEL_EXCLUDE_NAME.test(m.id));
    hfModelState.current = eligible.map((m) => m.id);
    const items = eligible
      .filter((m) => !(hfModelState.seen[m.id] && hfModelState.seen[m.id] < dateStr) && m.createdAt && Date.parse(m.createdAt) >= maxAgeMs)
      .map((m) => ({
        title: m.id,
        url: `https://huggingface.co/${m.id}`,
        published: toIso(m.createdAt),
        summary: [m.pipeline_tag, m.library_name].filter(Boolean).join(', '),
        signals: { hf_trending_score: m.trendingScore ?? null, hf_likes: m.likes ?? null, hf_downloads: m.downloads ?? null },
      }));
    return { items, errors: [] };
  }
  if (src.type === 'hn-algolia') {
    // HN 검색 API(Algolia)는 query에 OR를 쓸 수 없어 키워드별로 요청하고 objectID로 중복을 합친다
    // typoTolerance=false: 기본값은 오타 허용이라 GPT가 GPU에, GLM이 LLM에 매칭된다
    const keywords = Array.isArray(src.keywords) ? src.keywords : [];
    if (!keywords.length) throw new Error('hn-algolia source needs a non-empty keywords array');
    const filters = `points>${src.min_points ?? 150},created_at_i>${Math.floor(sinceMs / 1000)}`;
    const settled = await Promise.allSettled(keywords.map(async (kw) => {
      const qs = new URLSearchParams({ tags: 'story', query: kw, numericFilters: filters, hitsPerPage: '100', typoTolerance: 'false' });
      const json = JSON.parse(await fetchText(`${src.url}?${qs}`));
      if (!Array.isArray(json.hits)) throw new Error('unexpected response: hits missing');
      return json.hits;
    }));
    const errors = settled.flatMap((r, i) => (r.status === 'rejected' ? [`${keywords[i]}: ${String(r.reason?.message || r.reason)}`] : []));
    if (errors.length === keywords.length) throw new Error(errors.join(' | '));
    const byId = new Map();
    for (const r of settled) {
      for (const h of r.status === 'fulfilled' ? r.value : []) {
        if (!h.objectID || byId.has(h.objectID)) continue;
        const hnUrl = `https://news.ycombinator.com/item?id=${h.objectID}`;
        byId.set(h.objectID, {
          title: (h.title || '').trim(),
          url: h.url || hnUrl,
          published: toIso(h.created_at),
          summary: stripTags(h.story_text || '').slice(0, 600),
          signals: { hn_points: h.points ?? null, hn_comments: h.num_comments ?? null, hn_url: hnUrl },
        });
      }
    }
    const items = [...byId.values()].sort((a, b) => (b.signals.hn_points || 0) - (a.signals.hn_points || 0));
    return { items, errors };
  }
  const items = parseFeed(await fetchText(src.url));
  return { items: items.filter((it) => it.url && (!it.published || Date.parse(it.published) >= sinceMs)), errors: [] };
}

// data/candidates.jsonl(판단 로그, gitignore)에서 url_norm별 가장 최근 사람 판단
function loadDecisions() {
  const map = new Map();
  let text = '';
  try { text = fs.readFileSync(path.join(ROOT, 'data/candidates.jsonl'), 'utf8'); } catch { return map; }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const key = row.url_norm || normalizeUrlForComparison(row.url || '');
    if (!key || !row.human_decision) continue;
    const date = String(row.decided_at || '').slice(0, 10);
    const prev = map.get(key);
    if (!prev || date >= prev.date) map.set(key, { date, human_decision: row.human_decision });
  }
  return map;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dateStr = args.date || kstDate();
  const sinceMs = Date.now() - args.hours * 3600 * 1000;
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'automation/newsdesk/sources.json'), 'utf8'));
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/items.json'), 'utf8'));
  const existing = Array.isArray(data) ? data : data.items;

  const results = await Promise.all(cfg.sources.map(async (src) => {
    try {
      const { items, errors } = await collectSource(src, sinceMs, dateStr);
      return { src, ok: true, items, ...(errors.length ? { partial: errors } : {}) };
    } catch (err) {
      return { src, ok: false, error: String(err.message || err), items: [] };
    }
  }));

  const byKey = new Map();
  const digests = [];
  for (const { src, items } of results) {
    for (const it of items) {
      if (src.kind === 'digest') {
        digests.push({ source: src.id, source_name: src.name, tier: src.tier, ...it });
        continue;
      }
      const key = normalizeUrlForComparison(it.url) || it.url;
      const prev = byKey.get(key);
      if (prev) {
        prev.sources.push(src.id);
        prev.tier = Math.min(prev.tier, src.tier);
        prev.signals = { ...prev.signals, ...(it.signals || {}) };
      } else {
        byKey.set(key, { url_norm: key, url: it.url, title: it.title, published: it.published, summary: it.summary,
          sources: [src.id], tier: src.tier, signals: it.signals || {} });
      }
    }
  }

  const candidates = [...byKey.values()];
  const dupes = findDuplicatesByUrl(candidates.map((c) => c.url), existing);
  for (const d of dupes) candidates[d.index].already_posted = { id: d.match.id, date: d.match.date };
  for (const c of candidates) if (!c.already_posted) c.already_posted = false;
  const decided = loadDecisions();
  for (const c of candidates) {
    const d = decided.get(c.url_norm);
    c.already_decided = d ? { date: d.date, human_decision: d.human_decision } : false;
  }

  candidates.sort((a, b) => (a.tier - b.tier) || ((b.signals.hf_upvotes || 0) - (a.signals.hf_upvotes || 0)));

  const out = {
    generated_at: new Date().toISOString(),
    date_kst: dateStr,
    window_hours: args.hours,
    sources: results.map(({ src, ok, error, partial, items }) => ({ id: src.id, ok, count: items.length, ...(error ? { error } : {}), ...(partial ? { partial } : {}) })),
    counts: { candidates: candidates.length, already_posted: candidates.filter((c) => c.already_posted).length, already_decided: candidates.filter((c) => c.already_decided).length, digests: digests.length },
    candidates,
    digests,
  };
  if (!args.noState && hfModelState.current.length) {
    const seen = { ...hfModelState.seen };
    for (const id of hfModelState.current) if (!seen[id] || seen[id] > dateStr) seen[id] = dateStr;
    fs.mkdirSync(path.dirname(HF_MODELS_SEEN_PATH), { recursive: true });
    fs.writeFileSync(HF_MODELS_SEEN_PATH, JSON.stringify(seen, null, 1));
  }
  const outPath = args.out || path.join(ROOT, 'artifacts/newsdesk', `candidates-${dateStr}.json`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  const failed = out.sources.filter((s) => !s.ok);
  const failedSources = [
    ...failed.map((s) => `${s.id}: ${s.error}`),
    ...out.sources.filter((s) => s.ok && s.partial).flatMap((s) => s.partial.map((p) => `${s.id} (partial) ${p}`)),
  ];
  console.log(JSON.stringify({ out: path.relative(ROOT, outPath), ...out.counts, failed_sources: failedSources }, null, 2));
}

main().catch((err) => { console.error(err); process.exit(1); });
