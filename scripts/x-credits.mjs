#!/usr/bin/env node
// X API pay-per-use 크레딧 잔액 조회 (GET /2/usage/credits).
// 게시용 앱 키(X_API_KEY, X_API_SECRET)로 app-only Bearer 토큰을 받아 호출한다. 키와 토큰은 출력하지 않는다.
// X_BEARER_TOKEN이 있으면 그 토큰을 쓴다.
//
// Usage: direnv exec . node scripts/x-credits.mjs [--json]
//   기본 출력: "$0.71" 한 줄 (완료 보고의 X 크레딧 줄에 그대로 사용)
//   --json: {"total_balance":..,"prepaid_balance":..,"free_balance":..}
// 실패 시 원인 한 줄을 stderr에 쓰고 exit 1.

const apiBase = process.env.X_API_BASE || 'https://api.x.com';

async function getBearer() {
  if (process.env.X_BEARER_TOKEN) return process.env.X_BEARER_TOKEN;
  const key = process.env.X_API_KEY;
  const secret = process.env.X_API_SECRET;
  if (!key || !secret) throw new Error('Missing X API credentials (X_API_KEY, X_API_SECRET)');
  const basic = Buffer.from(`${encodeURIComponent(key)}:${encodeURIComponent(secret)}`).toString('base64');
  const res = await fetch(`${apiBase}/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: 'grant_type=client_credentials',
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`Token request failed: HTTP ${res.status}`);
  return body.access_token;
}

try {
  const bearer = await getBearer();
  const res = await fetch(`${apiBase}/2/usage/credits`, { headers: { Authorization: `Bearer ${bearer}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.data) throw new Error(`Credits request failed: HTTP ${res.status}`);
  const { total_balance, prepaid_balance, free_balance } = body.data;
  if (process.argv.includes('--json')) console.log(JSON.stringify({ total_balance, prepaid_balance, free_balance }));
  else console.log(`$${Number(total_balance).toFixed(2)}`);
} catch (err) {
  console.error(String(err.message || err));
  process.exit(1);
}
