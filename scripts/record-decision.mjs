#!/usr/bin/env node
// newsdesk 판단 로그: 후보 하나에 대한 에이전트 판단과 사용자 판단을 data/candidates.jsonl에 한 줄로 추가.
// data/candidates.jsonl은 .gitignore 대상(공개 레포에 넘긴 항목과 사유를 남기지 않기 위함).
//
// Usage:
//   node scripts/record-decision.mjs --url <url> --title <title> --agent post|skip --human post|skip|later \
//     [--org <org>] [--source hf-daily-papers] [--kind model_release|paper|tool|api|business|other] \
//     [--org-class frontier|open_lab|bigtech|academic|startup|media] [--topics a,b] [--score 0.8] \
//     [--agent-reason "..."] [--reason too_niche|incremental|duplicate_topic|off_domain|low_quality|quota] \
//     [--item-id <items.json id>] [--hf-upvotes N] [--note "owner 코멘트"]

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { normalizeUrlForComparison } from './lib/normalize-url.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG = path.join(ROOT, 'data/candidates.jsonl');
const ENUMS = {
  agent: ['post', 'skip'], human: ['post', 'skip', 'later'],
  kind: ['model_release', 'paper', 'tool', 'api', 'business', 'other'],
  'org-class': ['frontier', 'open_lab', 'bigtech', 'academic', 'startup', 'media'],
  reason: ['too_niche', 'incremental', 'duplicate_topic', 'off_domain', 'low_quality', 'quota'],
};

const a = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) throw new Error(`Unexpected argument: ${argv[i]}`);
  a[argv[i].slice(2)] = argv[i + 1]; i++;
}
for (const req of ['url', 'title', 'agent', 'human']) if (!a[req]) throw new Error(`--${req} is required`);
for (const [k, vals] of Object.entries(ENUMS)) if (a[k] && !vals.includes(a[k])) throw new Error(`--${k} must be one of ${vals.join('|')}`);
if (a.human === 'skip' && !a.reason) throw new Error('--reason is required when --human skip');

const row = {
  decided_at: new Date().toISOString(),
  url: a.url, url_norm: normalizeUrlForComparison(a.url), title: a.title, org: a.org || '',
  source: a.source || '', kind: a.kind || '', org_class: a['org-class'] || '',
  topics: a.topics ? a.topics.split(',').map((t) => t.trim()).filter(Boolean) : [],
  signals: { hf_upvotes: a['hf-upvotes'] ? Number(a['hf-upvotes']) : null },
  agent_score: a.score ? Number(a.score) : null, agent_decision: a.agent, agent_reason: a['agent-reason'] || '',
  human_decision: a.human, human_reason_code: a.reason || '', human_note: a.note || '', item_id: a['item-id'] || null,
};
fs.mkdirSync(path.dirname(LOG), { recursive: true });
fs.appendFileSync(LOG, JSON.stringify(row) + '\n');
console.log(JSON.stringify({ appended: path.relative(ROOT, LOG), agree: row.agent_decision === row.human_decision }));
