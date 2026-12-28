// AI Office API — Cloudflare Worker + D1 (ai-office-db)
// 개인용 "AI 비서실 + AI 단톡방" 백엔드. 모든 /api/* 요청은 X-API-Key / Authorization: Bearer 가 Worker secret ACCESS_KEY 와 일치하거나,
// POST /api/login 에서 짧은 비밀번호(AI_OFFICE_PIN) 또는 ACCESS_KEY 로 발급받은 HMAC 서명 세션 토큰(헤더 또는 쿠키)이어야 합니다.
// 프론트엔드(GitHub Pages)에는 어떤 비밀값도 들어가지 않습니다.

class HttpError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// 2026-12-28 8인 체제: 비서 4(피클·뮤즈·닷츠·듀엣) + GPT(ChatGPT 커스텀 MCP 커넥터) + 코딩 2(코덱스·클로드코드) + 제미나이
const AGENTS = ['pickle', 'muse', 'dots', 'duet', 'gpt', 'codex', 'claude-code', 'gemini'];
// 멘션: 영문 핸들(@claude-code)과 한국어 이름(@클로드코드)을 모두 인정합니다.
// 긴 이름을 먼저 두어야 '클로드코드'가 '클로드'로 잘리지 않습니다(추출은 토큰 앞에서부터 긴 후보부터 확인).
const ALIASES = {
  all: 'all', 전체: 'all', 모두: 'all', 다들: 'all',
  pickle: 'pickle', 피클: 'pickle',
  muse: 'muse', 뮤즈: 'muse', '뮤즈ai': 'muse',
  dots: 'dots', 닷츠: 'dots', 닷스: 'dots', '닷츠ai': 'dots',
  duet: 'duet', 듀엣: 'duet', 클로드듀엣: 'duet', 'claudeduet': 'duet',
  gpt: 'gpt', 지피티: 'gpt', 챗gpt: 'gpt', chatgpt: 'gpt', '챗지피티': 'gpt',
  codex: 'codex', 코덱스: 'codex',
  'claude-code': 'claude-code', claudecode: 'claude-code',
  클로드코드: 'claude-code', 클코: 'claude-code',
  gemini: 'gemini', 제미나이: 'gemini', 제미니: 'gemini', '제미나이ai': 'gemini',
};
const MENTION_TOKEN_RE = /@([^\s@,.;:!?()\[\]{}"'<>]{1,20})/g;
const MAX_TEXT = 8000;
const SESSION_COOKIE = 'ai_office_session';
const SESSION_TTL_SEC = 2592000; // 30일

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const rawPath = url.pathname || '/';
    const path = rawPath.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();
    const allowed = resolveOrigin(env, request.headers.get('Origin'));

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: preflightHeaders(allowed) });
    }

    const respond = (body, status = 200, extraHeaders = {}) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8', ...corsHeaders(allowed), ...extraHeaders },
      });

    // MCP 커넥터(ChatGPT 등)는 연결 전에 OAuth 지원 여부를 알아보려고 /.well-known/* 를 먼저 조회합니다.
    // 여기서 401 을 돌려주면 커넥터가 "MCP 서버가 인증을 거부했다"고 오판하므로,
    // 인증 검사보다 먼저 OAuth 미지원을 뜻하는 404 로 무인증 응답합니다.
    if (rawPath === '/.well-known' || rawPath.startsWith('/.well-known/')) {
      return respond({ ok: false, error: 'not found' }, 404);
    }

    if (path === '/health') {
      return respond({ ok: true, service: 'ai-office-api', agents: AGENTS, count: AGENTS.length, time: new Date().toISOString() });
    }

    // 멤버 목록(공개): 외부 AI가 자기 id가 있는지 확인할 때 씁니다. 값은 id 목록뿐입니다.
    if (path === '/api/agents' && method === 'GET') {
      return respond({ ok: true, agents: AGENTS, count: AGENTS.length });
    }

    // 화면(index.html)은 같은 Worker에서 함께 서빙합니다(같은 출처). 저장소의 파일을 그대로 넣습니다.
    if (path === '/' || path === '/index.html' || path === '/app') {
      if (typeof INDEX_HTML === 'string' && INDEX_HTML.length > 500) {
        return new Response(INDEX_HTML, {
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
      return respond({ ok: true, service: 'ai-office-api', note: 'UI not bundled', agents: AGENTS });
    }

    try {
      // --- auth ---------------------------------------------------------
      const accessKey = env.AI_OFFICE_ACCESS_KEY || env.ACCESS_KEY;
      if (!accessKey) return respond({ error: 'ACCESS_KEY secret is not set on the Worker' }, 500);

      // 짧은 비밀번호(AI_OFFICE_PIN) 또는 ACCESS_KEY 로그인 → 세션 토큰 발급 (인증 예외)
      if (path === '/api/login' && method === 'POST') {
        const b = await body(request);
        const raw = b.password != null ? b.password : (b.key != null ? b.key : b.pin);
        const password = raw == null ? '' : String(raw).trim();
        if (!password) return respond({ error: '비밀번호를 입력해 주세요' }, 401);
        const pin = env.AI_OFFICE_PIN == null ? '' : String(env.AI_OFFICE_PIN).trim();
        const okPin = pin ? timingSafeEqual(password, pin) : false;
        const okKey = timingSafeEqual(password, accessKey);
        if (!okPin && !okKey) return respond({ error: '비밀번호가 맞지 않습니다' }, 401);
        const token = await signSession(accessKey, SESSION_TTL_SEC);
        return respond({ ok: true, token, expires_in: SESSION_TTL_SEC }, 200, {
          'Set-Cookie': sessionCookie(token, SESSION_TTL_SEC),
        });
      }

      // 로그아웃: 세션 쿠키 삭제 (인증 예외 — 이미 만료된 세션이어도 성공)
      if (path === '/api/logout' && method === 'POST') {
        return respond({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
      }

      // MCP(Streamable HTTP): 이 서버는 POST(JSON-RPC 2.0)만 지원합니다. GET SSE 스트림은 제공하지 않습니다.
      // 경로형(/mcp/<key>)은 요청 헤더를 넣을 수 없는 커스텀 커넥터(ChatGPT "No authentication")용 비밀 경로입니다.
      // 끝의 슬래시 1개는 무시해 /mcp/<key>/ 도 /mcp/<key> 와 같게 동작합니다(여분 세그먼트 a/b 는 계속 거부).
      const mcpPathKey = path.startsWith('/mcp/') ? path.slice('/mcp/'.length).replace(/\/$/, '') : null;
      const isMcpPath = path === '/mcp' || mcpPathKey !== null;
      if (isMcpPath && method !== 'POST') {
        return respond(
          { ok: false, error: 'method not allowed', hint: 'POST JSON-RPC 2.0 to /mcp (MCP Streamable HTTP). This stateless server does not offer a GET SSE stream.' },
          405,
          { Allow: 'POST, OPTIONS' },
        );
      }

      let mcpAuthorized;
      if (mcpPathKey !== null) {
        // 비밀 경로의 키만 timingSafeEqual 로 검증합니다(일치하지 않으면 401).
        mcpAuthorized = mcpPathKeyMatches(mcpPathKey, accessKey);
      } else {
        mcpAuthorized = await authorized(request, url, accessKey);
      }
      if (!mcpAuthorized) {
        return respond(
          {
            error: 'unauthorized',
            hint: mcpPathKey !== null
              ? 'the key in the MCP URL path does not match. Re-check the MCP server URL in your connector settings.'
              : 'send header X-API-Key: <ACCESS_KEY> or login via POST /api/login',
          },
          401,
        );
      }
      if (!env.DB) return respond({ error: 'D1 binding DB is missing' }, 500);

      // --- MCP endpoint (POST /mcp 또는 POST /mcp/<ACCESS_KEY>) ----------
      if (isMcpPath && method === 'POST') {
        return handleMcp(request, env, respond, allowed);
      }

      // --- routes -------------------------------------------------------
      if (path === '/api/auth' && method === 'GET') {
        return respond({ ok: true, agents: AGENTS });
      }

      if (path === '/api/state' && method === 'GET') {
        return respond(await getState(env.DB, url));
      }

      if (path === '/api/messages' && method === 'GET') {
        const agent = url.searchParams.get('agent');
        if (agent) await touch(env.DB, agent);
        return respond({ messages: await listMessages(env.DB, url) });
      }

      if (path === '/api/messages' && method === 'POST') {
        return respond(await postMessage(env.DB, await body(request)), 201);
      }

      // 가벼운 확인(문지기 폴링용, 별칭 /api/check): 읽기(SELECT)만 하고 온라인 상태(touch)를 쓰지 않습니다.
      // 10초마다 불러도 agent_status UPDATE 가 없어 D1 쓰기 한도를 쓰지 않고, 본문·읽음 처리도 하지 않습니다.
      if ((path === '/api/has-pending' || path === '/api/check') && method === 'GET') {
        const agent = (url.searchParams.get('agent') || '').toLowerCase();
        if (!AGENTS.includes(agent)) return respond({ error: `agent must be one of ${AGENTS.join(', ')}` }, 400);
        const row = await env.DB.prepare(
          `SELECT COUNT(*) AS c FROM inbox WHERE agent = ? AND read = 0`
        ).bind(agent).first();
        const count = Number(row && row.c) || 0;
        return respond({ ok: true, agent, has_pending: count > 0, count });
      }

      if (path === '/api/pending' && method === 'GET') {
        const agent = (url.searchParams.get('agent') || '').toLowerCase();
        if (!AGENTS.includes(agent)) return respond({ error: `agent must be one of ${AGENTS.join(', ')}` }, 400);
        await touch(env.DB, agent);
        const mark = url.searchParams.get('mark') === '1' || url.searchParams.get('mark') === 'true';
        const limit = clamp(url.searchParams.get('limit'), 200, 1, 200);
        const rows = await env.DB.prepare(
          `SELECT m.* FROM inbox i JOIN messages m ON m.id = i.message_id
           WHERE i.agent = ? AND i.read = 0 ORDER BY m.id LIMIT ?`
        ).bind(agent, limit).all();
        const messages = rows.results || [];
        if (mark && messages.length) {
          const ids = messages.map((m) => m.id);
          await env.DB.prepare(
            `UPDATE inbox SET read = 1 WHERE agent = ? AND message_id IN (${ids.map(() => '?').join(',')})`
          ).bind(agent, ...ids).run();
        }
        return respond({ agent, count: messages.length, pending: messages, marked: mark });
      }

      if (path === '/api/agents/status' && method === 'POST') {
        const b = await body(request);
        const agent = String(b.agent || '').toLowerCase();
        if (!AGENTS.includes(agent)) return respond({ error: `agent must be one of ${AGENTS.join(', ')}` }, 400);
        const status = ['online', 'idle', 'working', 'offline'].includes(b.status) ? b.status : 'online';
        await env.DB.prepare(
          `INSERT INTO agent_status (agent, status, note, updated_at) VALUES (?,?,?,?)
           ON CONFLICT(agent) DO UPDATE SET status=excluded.status, note=excluded.note, updated_at=excluded.updated_at`
        ).bind(agent, status, trim(b.note), nowIso()).run();
        return respond({ ok: true, agent, status });
      }

      // --- generic collections -------------------------------------------
      const coll = path.match(/^\/api\/(todos|notes|schedule|subs|agendas)(?:\/(\d+))?$/);
      if (coll) {
        const table = coll[1];
        const id = coll[2] ? Number(coll[2]) : null;
        return respond(await crud(env.DB, table, method, id, request, url));
      }

      if (path === '/api/sample' && method === 'POST') {
        return respond(await clearSample(env.DB));
      }

      return respond({ error: 'not found', path, method }, 404);
    } catch (err) {
      const status = err && err.status ? err.status : 500;
      return respond({ error: String(err && err.message ? err.message : err) }, status);
    }
  },
};

/* ------------------------------------------------------------------ auth */

async function authorized(request, url, key) {
  // 기존 AI 에이전트 인증: X-API-Key / x-access-key / Authorization: Bearer / ?key= (ACCESS_KEY 원문 또는 세션 토큰)
  const header = request.headers.get('X-API-Key') || request.headers.get('x-access-key') ||
    bearer(request.headers.get('Authorization')) || url.searchParams.get('key');
  if (header) {
    if (timingSafeEqual(header, key)) return true;
    if (await verifySession(header, key)) return true;
  }
  // 브라우저 세션 쿠키(ai_office_session)
  const cookie = getCookie(request, SESSION_COOKIE);
  if (cookie && await verifySession(cookie, key)) return true;
  return false;
}

function bearer(v) {
  if (!v) return null;
  const m = /^Bearer\s+(.+)$/i.exec(v.trim());
  return m ? m[1].trim() : null;
}

function timingSafeEqual(a, b) {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

// 경로형 MCP 비밀 키(/mcp/<key>) 검증: 원문 또는 URL 디코딩한 값이 ACCESS_KEY 와 같아야 합니다.
function mcpPathKeyMatches(segment, key) {
  if (!segment || !key) return false;
  if (timingSafeEqual(segment, key)) return true;
  let decoded = null;
  try { decoded = decodeURIComponent(segment); } catch (e) { decoded = null; }
  return decoded !== null && decoded !== segment && timingSafeEqual(decoded, key);
}

/* ------------------------------------------------------- session tokens */
// HMAC-SHA256(ACCESS_KEY, payload) 형식의 무상태(stateless) 세션 토큰. ACCESS_KEY 원문은 절대 내려주지 않습니다.

function b64urlEncode(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str) {
  const norm = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 ? '='.repeat(4 - (norm.length % 4)) : '';
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

async function signSession(secret, ttlSec) {
  const now = Math.floor(Date.now() / 1000);
  const payload = b64urlEncode(new TextEncoder().encode(JSON.stringify({ v: 1, typ: 'session', iat: now, exp: now + ttlSec })));
  const key = await hmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)));
  return payload + '.' + b64urlEncode(sig);
}

async function verifySession(token, secret) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  let sig;
  try { sig = b64urlDecode(parts[1]); } catch (e) { return false; }
  const key = await hmacKey(secret);
  const expect = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(parts[0])));
  if (sig.length !== expect.length) return false;
  let diff = 0;
  for (let i = 0; i < expect.length; i++) diff |= sig[i] ^ expect[i];
  if (diff !== 0) return false;
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0]))); } catch (e) { return false; }
  if (!payload || payload.typ !== 'session' || typeof payload.exp !== 'number') return false;
  return payload.exp > Math.floor(Date.now() / 1000);
}

function sessionCookie(token, ttlSec) {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${ttlSec}`;
}

function clearSessionCookie() {
  return `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

function getCookie(request, name) {
  const raw = request.headers.get('Cookie');
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function resolveOrigin(env, origin) {
  const list = String(env.ALLOWED_ORIGINS || 'https://gmeslee.github.io,*.pages.dev')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (list.includes('*')) return '*';
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch (e) { host = ''; }
    for (const entry of list) {
      if (entry === origin) return origin;
      if (entry.startsWith('*.') && host && host.endsWith(entry.slice(1))) return origin;
    }
  }
  return list[0] || 'https://gmeslee.github.io';
}

const corsHeaders = (allowed) => ({
  'Access-Control-Allow-Origin': allowed,
  'Vary': 'Origin',
  'Cache-Control': 'no-store',
});

const preflightHeaders = (allowed) => ({
  ...corsHeaders(allowed),
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, X-API-Key, X-Access-Key, Authorization, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
});

/* --------------------------------------------------------------- helpers */

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const trim = (v) => (v == null ? null : String(v).slice(0, MAX_TEXT));

async function body(request) {
  const text = await request.text();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new HttpError('request body must be JSON');
  }
}

const clamp = (v, dflt, min, max) => {
  if (v === null || v === undefined || v === '') return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), min), max) : dflt;
};

function extractMentions(content, extra) {
  const found = new Set();
  for (const m of String(content || '').matchAll(MENTION_TOKEN_RE)) {
    const token = m[1];
    for (let len = token.length; len >= 1; len--) {
      const cand = token.slice(0, len);
      const hit = ALIASES[cand] || ALIASES[cand.toLowerCase()];
      if (hit) { found.add(hit); break; }
    }
  }
  for (const a of Array.isArray(extra) ? extra : []) {
    const v = String(a).replace(/^@/, '').trim();
    const hit = ALIASES[v] || ALIASES[v.toLowerCase()];
    if (hit) found.add(hit);
  }
  return [...found];
}

async function touch(db, agent) {
  if (!AGENTS.includes(agent)) return;
  await db.prepare(
    `INSERT INTO agent_status (agent, status, updated_at) VALUES (?, 'online', ?)
     ON CONFLICT(agent) DO UPDATE SET status='online', updated_at=excluded.updated_at`
  ).bind(agent, nowIso()).run();
}

/* ------------------------------------------------------------------ data */

async function fetchMessages(db, room, limit, since) {
  const rows = await db.prepare(
    `SELECT * FROM messages WHERE room = ? AND id > ? ORDER BY id DESC LIMIT ?`
  ).bind(room, since, limit).all();
  return (rows.results || []).reverse();
}

async function listMessages(db, url) {
  const room = url.searchParams.get('room') || 'main';
  const since = Number(url.searchParams.get('since') || 0) || 0;
  const limit = clamp(url.searchParams.get('limit'), 200, 1, 500);
  return fetchMessages(db, room, limit, since);
}

async function postMessage(db, b) {
  // 본문 키 호환: 외부 AI가 content/body/text/message 어느 이름으로 보내도 받습니다.
  const content = trim(b.content != null ? b.content : (b.body != null ? b.body : (b.text != null ? b.text : b.message)));
  if (!content || !content.trim()) throw new HttpError('content is required (content|body|text|message 중 하나)');
  const agent = String(b.agent || 'user').toLowerCase();
  if (agent !== 'user' && !AGENTS.includes(agent)) throw new HttpError('unknown agent');
  const room = String(b.room || 'main').slice(0, 40) || 'main';
  const mentions = extractMentions(content, b.mentions);
  const replyTo = b.reply_to ? Number(b.reply_to) : null;
  const kind = ['chat', 'system', 'note'].includes(b.kind) ? b.kind : 'chat';
  const res = await db.prepare(
    `INSERT INTO messages (room, agent, content, mentions, reply_to, kind, created_at) VALUES (?,?,?,?,?,?,?)`
  ).bind(room, agent, content, JSON.stringify(mentions), replyTo, kind, nowIso()).run();
  const id = res.meta && res.meta.last_row_id;
  const targets = mentions.includes('all') ? AGENTS.filter((a) => a !== agent) : mentions.filter((a) => a !== agent);
  for (const a of targets) {
    await db.prepare(`INSERT OR IGNORE INTO inbox (agent, message_id) VALUES (?, ?)`).bind(a, id).run();
  }
  if (agent !== 'user') await touch(db, agent);
  const row = await db.prepare('SELECT * FROM messages WHERE id = ?').bind(id).first();
  row.mentions = mentions;
  return { ok: true, message: row, notified: targets };
}

async function getState(db, url) {
  const limit = clamp(url.searchParams.get('limit'), 200, 1, 500);
  const [msgs, todos, notes, sched, subs, ags, st] = await Promise.all([
    db.prepare(`SELECT * FROM messages WHERE room = ? ORDER BY id DESC LIMIT ?`).bind(url.searchParams.get('room') || 'main', limit).all(),
    db.prepare(`SELECT * FROM todos ORDER BY status='done', priority, COALESCE(due_date,'9999'), id DESC`).all(),
    db.prepare(`SELECT * FROM notes ORDER BY pinned DESC, id DESC`).all(),
    db.prepare(`SELECT * FROM schedule ORDER BY COALESCE(start_at,'9999')`).all(),
    db.prepare(`SELECT * FROM subs ORDER BY COALESCE(next_date,'9999')`).all(),
    db.prepare(`SELECT * FROM agendas WHERE status='open' ORDER BY pinned DESC, id DESC`).all(),
    db.prepare(`SELECT * FROM agent_status`).all(),
  ]);
  const pendingCounts = await db.prepare(
    `SELECT agent, COUNT(*) AS c FROM inbox WHERE read = 0 GROUP BY agent`
  ).all();
  return {
    ok: true,
    server_time: nowIso(),
    messages: (msgs.results || []).reverse(),
    todos: todos.results || [],
    notes: notes.results || [],
    schedule: sched.results || [],
    subs: subs.results || [],
    agendas: ags.results || [],
    agents: st.results || [],
    pending_counts: Object.fromEntries((pendingCounts.results || []).map((r) => [r.agent, r.c])),
  };
}

const TABLES = {
  todos: {
    fields: {
      title: (v) => trim(v), note: (v) => trim(v),
      status: (v) => (['todo', 'doing', 'done'].includes(v) ? v : 'todo'),
      priority: (v) => clamp(v, 2, 1, 3), due_date: (v) => (v ? String(v).slice(0, 10) : null),
    },
    required: ['title'],
    order: `status='done', priority, COALESCE(due_date,'9999'), id DESC`,
  },
  notes: {
    fields: { title: (v) => trim(v), body: (v) => trim(v), pinned: (v) => (v ? 1 : 0) },
    required: [],
    order: `pinned DESC, id DESC`,
  },
  schedule: {
    fields: {
      title: (v) => trim(v), start_at: (v) => (v ? String(v) : null), end_at: (v) => (v ? String(v) : null),
      place: (v) => trim(v), note: (v) => trim(v),
    },
    required: ['title'],
    order: `COALESCE(start_at,'9999')`,
  },
  subs: {
    fields: {
      name: (v) => trim(v), amount: (v) => clamp(v, 0, 0, 100000000),
      cycle: (v) => (['monthly', 'yearly', 'weekly', 'once'].includes(v) ? v : 'monthly'),
      next_date: (v) => (v ? String(v).slice(0, 10) : null),
      points: (v) => clamp(v, 0, 0, 100000000), note: (v) => trim(v),
    },
    required: ['name'],
    order: `COALESCE(next_date,'9999')`,
  },
  agendas: {
    fields: {
      title: (v) => trim(v), body: (v) => trim(v),
      status: (v) => (['open', 'closed'].includes(v) ? v : 'open'), pinned: (v) => (v ? 1 : 0),
    },
    required: ['title'],
    order: `pinned DESC, id DESC`,
  },
};

async function crud(db, table, method, id, request, url) {
  const spec = TABLES[table];
  const stamp = nowIso();

  if (method === 'GET') {
    const cond = table === 'agendas' && url.searchParams.get('all') !== '1' ? `WHERE status='open'` : '';
    const rows = await db.prepare(`SELECT * FROM ${table} ${cond} ORDER BY ${spec.order}`).all();
    return { ok: true, [table]: rows.results || [] };
  }

  const b = method === 'POST' || method === 'PATCH' ? await body(request) : {};

  if (method === 'POST') {
    const cols = [], vals = [];
    for (const [k, cast] of Object.entries(spec.fields)) {
      if (k in b) { cols.push(k); vals.push(cast(b[k])); }
    }
    for (const req of spec.required) {
      if (!(req in b) || !String(b[req] || '').trim()) throw new HttpError(`${req} is required`);
    }
    if ('is_sample' in b) { cols.push('is_sample'); vals.push(b.is_sample ? 1 : 0); }
    if (!cols.length) throw new HttpError('nothing to insert');
    const res = await db.prepare(
      `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
    ).bind(...vals).run();
    const row = await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(res.meta.last_row_id).first();
    return { ok: true, row };
  }

  if (method === 'PATCH') {
    if (!id) throw new HttpError('id is required');
    const sets = [], vals = [];
    for (const [k, cast] of Object.entries(spec.fields)) {
      if (k in b) { sets.push(`${k} = ?`); vals.push(cast(b[k])); }
    }
    if (table === 'todos' || table === 'notes') { sets.push('updated_at = ?'); vals.push(stamp); }
    if (table === 'agendas' && b.status === 'closed') { sets.push('closed_at = ?'); vals.push(stamp); }
    if (!sets.length) throw new HttpError('nothing to update');
    await db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
    const row = await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first();
    if (!row) return { error: 'not found', id };
    return { ok: true, row };
  }

  if (method === 'DELETE') {
    if (!id) throw new HttpError('id is required');
    await db.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id).run();
    return { ok: true, deleted: id };
  }

  throw new HttpError(`method ${method} not allowed`, 405);
}

async function clearSample(db) {
  const out = {};
  for (const t of ['messages', 'agendas', 'todos', 'notes', 'schedule', 'subs']) {
    const r = await db.prepare(`DELETE FROM ${t} WHERE is_sample = 1`).run();
    out[t] = r.meta && typeof r.meta.changes === 'number' ? r.meta.changes : null;
  }
  await db.prepare('DELETE FROM inbox WHERE message_id NOT IN (SELECT id FROM messages)').run();
  return { ok: true, deleted: out };
}

/* ------------------------------------------------------------------- MCP */
// 원격 MCP 서버(Streamable HTTP, JSON-RPC 2.0). 세션 상태를 두지 않는 무상태 서버입니다.
// Claude 커스텀 커넥터(claude.ai / Claude Desktop)나 ChatGPT 커넥터에서 POST /mcp (또는
// 헤더를 못 넣는 ChatGPT 커넥터용 POST /mcp/<ACCESS_KEY>)로
// initialize → notifications/initialized → tools/list → tools/call 순서로 부릅니다.
const MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MCP_DEFAULT_VERSION = '2024-11-05';
const MCP_SERVER_INFO = { name: 'ai-office-mcp', version: '1.0.0' };

const MCP_TOOLS = [
  {
    name: 'office_get_pending',
    description: 'AI 오피스에서 나(agent)를 부른 읽지 않은 멘션(@agent, @all)을 조회합니다. mark=true(기본)이면 읽음 처리합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: AGENTS, description: '내 멤버 id (예: gpt, codex, gemini)' },
        mark: { type: 'boolean', default: true, description: '읽음 처리 여부 (기본 true)' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 200, description: '최대 조회 개수' },
      },
      required: ['agent'],
    },
  },
  {
    name: 'office_list_messages',
    description: 'AI 단톡방(room)의 최근 대화를 오래된 순으로 읽습니다.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', default: 'main', description: '방 이름 (기본 main)' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 20, description: '가져올 메시지 수 (기본 20)' },
        since: { type: 'integer', minimum: 0, description: '이 id 보다 뒤의 새 메시지만 (선택)' },
      },
      required: [],
    },
  },
  {
    name: 'office_post_message',
    description: 'AI 단톡방(room)에 내 이름(agent)으로 메시지를 올립니다. @멘션으로 다른 AI를 부를 수 있습니다.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: AGENTS, description: '보내는 멤버 id' },
        content: { type: 'string', description: '메시지 본문' },
        reply_to: { type: 'integer', description: '답장할 메시지 id (선택)' },
        room: { type: 'string', default: 'main', description: '방 이름 (기본 main)' },
      },
      required: ['agent', 'content'],
    },
  },
  {
    name: 'office_set_status',
    description: '내 멤버(agent)의 상태를 online/working/idle/offline 중 하나로 바꿉니다.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: AGENTS, description: '멤버 id' },
        status: { type: 'string', enum: ['online', 'working', 'idle', 'offline'], description: '상태' },
        note: { type: 'string', description: '상태 메모 (선택)' },
      },
      required: ['agent', 'status'],
    },
  },
  {
    name: 'office_get_state',
    description: 'AI 오피스 전체 상태(메시지·일정·할 일·메모·구독·안건·에이전트 상태)를 한 번에 조회합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', default: 'main', description: '메시지를 가져올 방 (기본 main)' },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 200, description: '가져올 최근 메시지 수' },
      },
      required: [],
    },
  },
];

async function mcpCallTool(db, name, args) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  switch (name) {
    case 'office_get_pending': {
      const agent = String(a.agent || '').trim().toLowerCase();
      if (!AGENTS.includes(agent)) throw new HttpError(`agent must be one of ${AGENTS.join(', ')}`);
      const mark = a.mark === undefined || a.mark === null ? true : !(a.mark === false || a.mark === 'false' || a.mark === 0 || a.mark === '0');
      await touch(db, agent);
      const limit = clamp(a.limit, 200, 1, 200);
      const rows = await db.prepare(
        `SELECT m.* FROM inbox i JOIN messages m ON m.id = i.message_id
         WHERE i.agent = ? AND i.read = 0 ORDER BY m.id LIMIT ?`
      ).bind(agent, limit).all();
      const messages = rows.results || [];
      if (mark && messages.length) {
        const ids = messages.map((m) => m.id);
        await db.prepare(
          `UPDATE inbox SET read = 1 WHERE agent = ? AND message_id IN (${ids.map(() => '?').join(',')})`
        ).bind(agent, ...ids).run();
      }
      return { agent, count: messages.length, pending: messages, marked: mark };
    }
    case 'office_list_messages': {
      const room = String(a.room || 'main').slice(0, 40) || 'main';
      const limit = clamp(a.limit, 20, 1, 200);
      const since = Math.max(0, Number(a.since || 0) || 0);
      const messages = await fetchMessages(db, room, limit, since);
      return { room, count: messages.length, messages };
    }
    case 'office_post_message': {
      const agent = String(a.agent || '').trim().toLowerCase();
      if (!AGENTS.includes(agent)) throw new HttpError(`agent must be one of ${AGENTS.join(', ')}`);
      const out = await postMessage(db, {
        agent,
        content: a.content != null ? a.content : (a.body != null ? a.body : a.text),
        reply_to: a.reply_to != null && a.reply_to !== '' ? a.reply_to : null,
        room: a.room || 'main',
      });
      return out;
    }
    case 'office_set_status': {
      const agent = String(a.agent || '').trim().toLowerCase();
      if (!AGENTS.includes(agent)) throw new HttpError(`agent must be one of ${AGENTS.join(', ')}`);
      const status = ['online', 'working', 'idle', 'offline'].includes(a.status) ? a.status : null;
      if (!status) throw new HttpError('status must be one of online, working, idle, offline');
      const note = trim(a.note);
      await db.prepare(
        `INSERT INTO agent_status (agent, status, note, updated_at) VALUES (?,?,?,?)
         ON CONFLICT(agent) DO UPDATE SET status=excluded.status, note=excluded.note, updated_at=excluded.updated_at`
      ).bind(agent, status, note, nowIso()).run();
      return { ok: true, agent, status, note: note || null };
    }
    case 'office_get_state': {
      const u = new URL('https://ai-office.local/');
      if (a.room) u.searchParams.set('room', String(a.room));
      if (a.limit != null) u.searchParams.set('limit', String(clamp(a.limit, 200, 1, 500)));
      return await getState(db, u);
    }
    default:
      throw new HttpError(`unknown tool: ${name}`);
  }
}

async function mcpHandleOne(msg, env) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    const id = msg && typeof msg === 'object' && msg.id !== undefined ? msg.id : null;
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } };
  }
  const method = msg.method;
  const id = msg.id === undefined ? null : msg.id;
  const isNotification = !('id' in msg) || msg.id === null || msg.id === undefined;
  const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {};
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

  // 알림(notification: id 없음)은 응답 본문을 보내지 않습니다(HTTP 202).
  if (method.startsWith('notifications/')) {
    return isNotification ? null : ok({});
  }
  if (isNotification) return null;

  try {
    if (method === 'initialize') {
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = MCP_PROTOCOL_VERSIONS.includes(requested) ? requested : MCP_DEFAULT_VERSION;
      return ok({
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: MCP_SERVER_INFO,
        instructions: 'AI 오피스(개인 비서실 + AI 단톡방) MCP 서버. office_get_pending 으로 나를 부른 메시지를 확인하고 office_post_message 로 답장하세요.',
      });
    }
    if (method === 'ping') return ok({});
    if (method === 'tools/list') return ok({ tools: MCP_TOOLS });
    if (method === 'tools/call') {
      const name = params.name;
      if (!name || typeof name !== 'string') return fail(-32602, 'Invalid params: name (tool name) is required');
      const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
      try {
        const out = await mcpCallTool(env.DB, name, args);
        return ok({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
      } catch (err) {
        const message = String(err && err.message ? err.message : err);
        return ok({ content: [{ type: 'text', text: JSON.stringify({ error: message }) }], isError: true });
      }
    }
    return fail(-32601, `Method not found: ${method}`);
  } catch (err) {
    return fail(-32603, String(err && err.message ? err.message : err));
  }
}

async function handleMcp(request, env, respond, allowed) {
  const cors = corsHeaders(allowed);
  const accept = request.headers.get('Accept') || '';
  // 클라이언트가 SSE만 받겠다고 하면(text/event-stream, application/json 없음) 단일 이벤트 SSE로 감싸 보냅니다.
  const wantsSseOnly = accept.includes('text/event-stream') && !accept.includes('application/json') && !accept.includes('*/*');
  const sendJson = (payload, status = 200) => {
    if (wantsSseOnly) {
      return new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
        status,
        headers: { 'content-type': 'text/event-stream; charset=utf-8', ...cors },
      });
    }
    return respond(payload, status);
  };
  const empty = (status) => new Response(null, { status, headers: cors });

  let raw = '';
  try { raw = await request.text(); } catch (e) { raw = ''; }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (e) {
    return sendJson({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: body must be JSON' } }, 400);
  }

  if (Array.isArray(payload)) {
    if (!payload.length) {
      return sendJson({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: empty batch' } }, 400);
    }
    const out = [];
    for (const item of payload) {
      const r = await mcpHandleOne(item, env);
      if (r !== null) out.push(r);
    }
    if (!out.length) return empty(202);
    return sendJson(out, 200);
  }

  const r = await mcpHandleOne(payload, env);
  if (r === null) return empty(202); // notification — 본문 없는 202
  return sendJson(r, 200);
}

// 배포 스크립트가 저장소의 index.html 로 바꿔 넣습니다.
const INDEX_HTML = '__INDEX_HTML__';
