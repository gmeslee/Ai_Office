#!/usr/bin/env node
// ============================================================================
// AI 오피스 PC 브리지 (pc-bridge) — 코덱스 · 클로드코드 · 제미나이 · 피클 실시간 중계
// ----------------------------------------------------------------------------
// · Node.js 18 이상의 내장 모듈만 사용합니다. (npm install 불필요)
// · 3초마다 AI 오피스 서버에 새 멘션이 왔는지 확인하고, 있으면 이 PC의
//   로컬 CLI(claude / codex / agy)를 비대화형으로 실행해 답장을 방에 올립니다.
// · 피클은 패스키(QR) 로그인 세션(pickle-session.json)이 있으면 함께 3초마다
//   확인해, 피클 1:1 방에 글을 보내고 <bubble> 답을 방(reply_to)에 올립니다.
// · 피클 로그인(1회):  node pc-bridge/bridge.mjs pickle-login
// · 도움말:  node pc-bridge/bridge.mjs --help
// ============================================================================

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  PickleBridge,
  filterPicklePending,
  buildPicklePrompt,
  sanitizePickleReply,
  PICKLE_AGENT,
} from './pickle-bridge.mjs';
import { hasSession as hasPickleSession } from './pickle-passkey.mjs';

const VERSION = '1.2.0';
const IS_WIN = process.platform === 'win32';
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ENV_PATH = path.join(SCRIPT_DIR, '.env');
const STATE_PATH = path.join(SCRIPT_DIR, '.bridge-state.json');
const PICKLE_SESSION_PATH = path.join(SCRIPT_DIR, 'pickle-session.json');

const DEFAULT_URL = 'https://ai-office-api.gmeslee.workers.dev';
const DEFAULT_AGENTS = 'codex,claude-code,gemini';
const DEFAULT_INTERVAL_MS = 3000;
const MIN_INTERVAL_MS = 500;
const DEFAULT_TIMEOUT_SEC = 300;
const DEFAULT_MAX_REPLY = 4000; // Worker 저장 한도(8000자)보다 여유 있게
const WORKER_MAX_TEXT = 8000;
const DEFAULT_CONTEXT_LIMIT = 15;
const MAX_CONTEXT_ITEMS = 50;
const HEARTBEAT_MS = 4 * 60 * 1000;
const MAX_SEEN_PER_AGENT = 300;
const FETCH_TIMEOUT_MS = 15000;

// Antigravity CLI(agy) --output-format stream-json 출력(NDJSON)에서 마지막 result 이벤트를 꺼냅니다.
// (성공: { text }, 실패: { error })
function parseAgyStreamOutput(stdout) {
  let last = null;
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const ev = JSON.parse(trimmed);
      if (ev && ev.event === 'result' && ev.result && typeof ev.result === 'object') last = ev.result;
    } catch {
      /* JSON 이 아닌 줄은 무시 */
    }
  }
  if (!last) return { error: 'agy 응답에서 result 이벤트를 찾지 못했습니다.' };
  if (String(last.status || '').toUpperCase() !== 'SUCCESS') {
    const detail = last.error || last.status || '알 수 없는 오류';
    return { error: `agy 실행 실패: ${clip(oneLine(detail), 300)}` };
  }
  return { text: String(last.response ?? '') };
}

// 에이전트 id → 로컬 CLI 실행 규격.
// 프롬프트는 항상 stdin 으로 넘깁니다(긴 프롬프트·따옴표·한글 인용 문제 회피).
// stdinJson: true 인 에이전트는 프롬프트를 NDJSON 한 줄로 감싸 stdin 으로 보냅니다.
const CLI_SPECS = {
  codex: {
    display: '코덱스',
    posixCmd: 'codex',
    posixArgs: ['exec', '--ephemeral', '--skip-git-repo-check', '-'], // '-' = stdin 전체를 프롬프트로 읽음
    winLine: 'codex exec --ephemeral --skip-git-repo-check -',
    extraArgsVar: 'AI_OFFICE_CODEX_ARGS',
  },
  'claude-code': {
    display: '클로드코드',
    posixCmd: 'claude',
    posixArgs: ['-p'], // -p(print) 모드: stdin 을 프롬프트로 읽음
    winLine: 'claude -p',
    extraArgsVar: 'AI_OFFICE_CLAUDE_ARGS',
  },
  gemini: {
    display: '제미나이',
    posixCmd: 'agy',
    // Antigravity CLI: -p 없이 --input-format stream-json 을 주면 print 모드로 stdin 에서
    // {"event":"user","message":{"content":"..."}} 한 줄을 읽고, stdout 으로 NDJSON 이벤트를 냅니다.
    // (-p 는 프롬프트를 명령줄 인자로만 받아 Windows 에서 길이·따옴표 문제가 생깁니다)
    posixArgs: ['--input-format', 'stream-json', '--output-format', 'stream-json'],
    winLine: 'agy --input-format stream-json --output-format stream-json',
    extraArgsVar: 'AI_OFFICE_GEMINI_ARGS',
    stdinJson: true,
    parseStdout: parseAgyStreamOutput,
  },
};

const AGENT_ALIASES = {
  codex: 'codex',
  코덱스: 'codex',
  'claude-code': 'claude-code',
  claudecode: 'claude-code',
  claude_code: 'claude-code',
  클로드코드: 'claude-code',
  클코: 'claude-code',
  gemini: 'gemini',
  제미나이: 'gemini',
  제미니: 'gemini',
  제미나이ai: 'gemini',
  agy: 'gemini',
  antigravity: 'gemini',
  pickle: 'pickle',
  피클: 'pickle',
};

// 프롬프트·로그에 쓰는 표시 이름 (이 브리지가 실행하지 않는 멤버도 포함)
const MEMBER_NAMES = {
  pickle: '피클',
  muse: '뮤즈',
  dots: '닷츠',
  duet: '듀엣',
  codex: '코덱스',
  'claude-code': '클로드코드',
  gemini: '제미나이',
};

/* ------------------------------------------------------------------ 상태 */

let stopping = false;
let shuttingDown = false;
let runningChild = null;
let activeAgent = null;
let pickleBusy = false;
const pickleGuard = { agentChain: 0 };
const state = { processed: {} };

/* ---------------------------------------------------------------- 유틸리티 */

function nowClock() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function log(message) {
  console.log(`[${nowClock()}] ${message}`);
}
function errLog(message) {
  console.error(`[${nowClock()}] ${message}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function clip(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)) + '…';
}
function oneLine(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}
function clipReply(text, max) {
  if (text.length <= max) return text;
  const note = `\n\n… 너무 길어서 (${text.length}자 중 앞 ${max}자) 여기까지만 보냅니다.`;
  const keep = Math.max(0, max - note.length);
  return text.slice(0, keep).replace(/\s+$/, '') + note;
}

function fail(message) {
  console.error(`오류: ${message}`);
  console.error('도움말: node pc-bridge/bridge.mjs --help');
  process.exit(1);
}

/* ------------------------------------------------------------ 명령줄 옵션 */

function usage() {
  return `AI 오피스 PC 브리지 v${VERSION}

사용법:
  node pc-bridge/bridge.mjs [옵션]
  node pc-bridge/bridge.mjs pickle-login     피클 패스키(QR) 로그인 1회
  (Windows 에서는 pc-bridge\\start-bridge.bat / login-pickle.bat 을 더블클릭)

옵션:
  --agents <목록>      감시할 에이전트 (쉼표로 구분). 기본: ${DEFAULT_AGENTS}
                       사용 가능: codex(코덱스), claude-code(클로드코드), gemini(제미나이·agy), pickle(피클)
  --pickle             피클도 감시 (pickle-session.json 이 있으면 기본으로 자동 포함)
  --no-pickle          피클 감시 끄기
  --cwd <폴더>         로컬 CLI 를 실행할 작업 폴더. 기본: 현재 폴더
  --url <주소>         AI 오피스 서버 주소. 기본: ${DEFAULT_URL}
  --interval <ms>      새 멘션 확인 주기(밀리초). 기본: ${DEFAULT_INTERVAL_MS} (최소 ${MIN_INTERVAL_MS})
  --timeout <초>       CLI/피클 한 번 실행의 최대 대기 시간(초). 기본: ${DEFAULT_TIMEOUT_SEC}
  --max-reply <글자>   답장 최대 글자 수(넘으면 잘라서 안내 문구를 붙임). 기본: ${DEFAULT_MAX_REPLY} (최대 ${WORKER_MAX_TEXT})
  --context <개수>     프롬프트에 넣을 최근 대화 메시지 수. 기본: ${DEFAULT_CONTEXT_LIMIT}
  --once               한 번만 확인하고 종료 (시험용)
  --check              서버 주소와 Access Key 가 맞는지 확인만 하고 종료
  -h, --help           이 도움말
  -v, --version        버전 표시

환경변수 / pc-bridge/.env:
  AI_OFFICE_URL           서버 주소 (기본값 ${DEFAULT_URL})
  AI_OFFICE_ACCESS_KEY    Access Key (없으면 실행할 때 물어보고 .env 저장 여부를 묻습니다)
  AI_OFFICE_AGENTS        기본 감시 에이전트 (예: codex,claude-code,gemini)
  AI_OFFICE_WORKDIR       기본 작업 폴더
  AI_OFFICE_CLAUDE_ARGS   claude 명령에 덧붙일 인자 (예: --model sonnet)
  AI_OFFICE_CODEX_ARGS    codex 명령에 덧붙일 인자 (예: --sandbox workspace-write)
  AI_OFFICE_GEMINI_ARGS   agy 명령에 덧붙일 인자 (예: --model gemini-4-hydrogen-medium, --effort high)
  ENABLE_PICKLE           1 이면 피클 감시 켬, 0 이면 끔 (기본: pickle-session.json 이 있으면 켬)
  PICKLE_FAKE             1 이면 피클 서버 없이 시험용 가짜 응답
  AI_OFFICE_PASSKEY_BIN   패스키 도구 경로 직접 지정 (시험용)

이 PC 에서 실행되는 명령 (프롬프트는 stdin 으로 전달):
  claude-code → claude -p
  codex       → codex exec --ephemeral --skip-git-repo-check -
  gemini      → agy --input-format stream-json --output-format stream-json  (stdin 에 JSON 한 줄)
  pickle      → 피클 서버 1:1 방에 글 전송 → <bubble> 답을 모아 방에 올림

종료: Ctrl+C  (감시 중인 에이전트를 offline 으로 바꾸고 종료합니다)
`;
}

function printHelpAndExit() {
  process.stdout.write(usage());
  process.exit(0);
}

function parseIntOpt(raw, flag, { min, max }) {
  const n = Number(raw);
  if (!Number.isFinite(n) || Math.trunc(n) !== n) fail(`${flag} 값은 정수여야 합니다: ${raw}`);
  if (n < min || n > max) fail(`${flag} 값은 ${min} ~ ${max} 사이여야 합니다: ${raw}`);
  return n;
}

function parseArgs(argv) {
  const opts = {
    help: false,
    version: false,
    once: false,
    check: false,
    pickle: false,
    noPickle: false,
    agents: null,
    cwd: null,
    url: null,
    intervalMs: null,
    timeoutSec: null,
    maxReply: null,
    contextLimit: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (!raw.startsWith('-')) fail(`알 수 없는 인자: ${raw}`);
    let flag = raw;
    let inline;
    const eq = raw.indexOf('=');
    if (raw.startsWith('--') && eq > 0) {
      flag = raw.slice(0, eq);
      inline = raw.slice(eq + 1);
    }
    const takeValue = () => {
      if (inline !== undefined) return inline;
      i += 1;
      if (i >= argv.length) fail(`${flag} 옵션 뒤에 값이 필요합니다.`);
      return argv[i];
    };
    switch (flag) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '-v':
      case '--version':
        opts.version = true;
        break;
      case '--once':
        opts.once = true;
        break;
      case '--check':
        opts.check = true;
        break;
      case '--pickle':
        opts.pickle = true;
        break;
      case '--no-pickle':
        opts.noPickle = true;
        break;
      case '--agents':
        opts.agents = takeValue();
        break;
      case '--cwd':
      case '--workdir':
        opts.cwd = takeValue();
        break;
      case '--url':
        opts.url = takeValue();
        break;
      case '--interval':
        opts.intervalMs = parseIntOpt(takeValue(), flag, { min: MIN_INTERVAL_MS, max: 3600000 });
        break;
      case '--timeout':
        opts.timeoutSec = parseIntOpt(takeValue(), flag, { min: 5, max: 7200 });
        break;
      case '--max-reply':
        opts.maxReply = parseIntOpt(takeValue(), flag, { min: 100, max: WORKER_MAX_TEXT });
        break;
      case '--context':
        opts.contextLimit = parseIntOpt(takeValue(), flag, { min: 1, max: MAX_CONTEXT_ITEMS });
        break;
      default:
        fail(`알 수 없는 옵션: ${raw}`);
    }
  }
  return opts;
}

/* ------------------------------------------------------- .env / 설정 값 */

function parseEnvText(text) {
  const out = {};
  for (let line of String(text).split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice(7).trim();
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function readDotEnv() {
  try {
    return parseEnvText(fs.readFileSync(ENV_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function saveEnvFile(filePath, updates) {
  let lines = [];
  try {
    lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  } catch {
    lines = [];
  }
  const pendingUpdates = { ...updates };
  const out = lines.map((line) => {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (m && Object.prototype.hasOwnProperty.call(pendingUpdates, m[1])) {
      const v = pendingUpdates[m[1]];
      delete pendingUpdates[m[1]];
      return `${m[1]}=${v}`;
    }
    return line;
  });
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  if (!out.some((line) => line.trim().startsWith('#'))) {
    out.unshift('# AI 오피스 PC 브리지 설정 — 이 파일은 절대 GitHub에 올리지 마세요 (.gitignore 처리됨)');
  }
  for (const [k, v] of Object.entries(pendingUpdates)) out.push(`${k}=${v}`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, out.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
}

function looksLikePlaceholderKey(key) {
  const k = String(key || '').trim();
  if (!k) return true;
  if (k.startsWith('여기에')) return true;
  return ['your_access_key', 'your-api-key', 'your_api_key', 'changeme', 'placeholder'].includes(
    k.toLowerCase()
  );
}

function parseAgentsList(raw) {
  const out = [];
  for (const part of String(raw).split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const id = AGENT_ALIASES[trimmed.toLowerCase()] || AGENT_ALIASES[trimmed];
    if (!id || (id !== PICKLE_AGENT && !CLI_SPECS[id])) {
      fail(`감시할 수 없는 에이전트: "${trimmed}" — 사용 가능: ${Object.keys(CLI_SPECS).join(', ')}, pickle`);
    }
    if (!out.includes(id)) out.push(id);
  }
  if (!out.length) fail(`감시할 에이전트가 없습니다. 예: --agents ${DEFAULT_AGENTS}`);
  return out;
}

function buildConfig(opts) {
  const dotenv = readDotEnv();
  const getVar = (...names) => {
    for (const n of names) if (process.env[n]) return process.env[n];
    for (const n of names) if (dotenv[n]) return dotenv[n];
    return '';
  };
  const url = String(opts.url || getVar('AI_OFFICE_URL') || DEFAULT_URL)
    .trim()
    .replace(/\/+$/, '');
  if (!/^https?:\/\/\S+$/i.test(url)) fail(`AI_OFFICE_URL 이 올바른 http(s) 주소가 아닙니다: ${url}`);

  const key = String(getVar('AI_OFFICE_ACCESS_KEY', 'AI_OFFICE_KEY')).trim();
  const parsedAgents = parseAgentsList(opts.agents || getVar('AI_OFFICE_AGENTS') || DEFAULT_AGENTS);
  const agents = parsedAgents.filter((a) => CLI_SPECS[a]);
  const explicitPickle = parsedAgents.includes(PICKLE_AGENT);

  // 피클 자동 켜기: pickle-session.json 이 있고 ENABLE_PICKLE 이 꺼져 있지 않으면 함께 감시
  const envEnable = String(getVar('ENABLE_PICKLE')).trim().toLowerCase();
  const envOn = ['1', 'true', 'on', 'yes', 'y'].includes(envEnable);
  const envOff = ['0', 'false', 'off', 'no', 'n', 'disabled'].includes(envEnable);
  const pickleSessionReady = process.env.PICKLE_FAKE === '1' || hasPickleSession(SCRIPT_DIR);
  const pickleWanted = !opts.noPickle && !envOff && (opts.pickle || explicitPickle || envOn || pickleSessionReady);
  const pickle = pickleWanted && pickleSessionReady;
  const pickleNotice =
    !pickle && !opts.noPickle && !envOff
      ? '피클 패스키 로그인 전이라 codex/claude-code/gemini만 실행 중입니다. (피클 연결: pc-bridge\\login-pickle.bat 1회 실행)'
      : '';

  if (!agents.length && !pickle) {
    if (opts.pickle || explicitPickle) {
      fail('피클을 감시하려면 먼저 pc-bridge\\login-pickle.bat 으로 패스키 로그인을 해 주세요.');
    }
    fail(`감시할 에이전트가 없습니다. 예: --agents ${DEFAULT_AGENTS}`);
  }

  const workdir = path.resolve(opts.cwd || getVar('AI_OFFICE_WORKDIR') || process.cwd());
  let st;
  try {
    st = fs.statSync(workdir);
  } catch {
    fail(`작업 폴더가 없습니다: ${workdir}`);
  }
  if (!st.isDirectory()) fail(`작업 폴더가 아닙니다: ${workdir}`);

  return {
    url,
    key,
    agents,
    pickle,
    pickleNotice,
    workdir,
    intervalMs: opts.intervalMs ?? DEFAULT_INTERVAL_MS,
    timeoutSec: opts.timeoutSec ?? DEFAULT_TIMEOUT_SEC,
    maxReply: opts.maxReply ?? DEFAULT_MAX_REPLY,
    contextLimit: opts.contextLimit ?? DEFAULT_CONTEXT_LIMIT,
    extras: Object.fromEntries(
      Object.keys(CLI_SPECS).map((agentId) => [agentId, getVar(CLI_SPECS[agentId].extraArgsVar)])
    ),
  };
}

/* ------------------------------------------------------- 키 입력 (대화형) */

function askLine(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(String(answer || '').trim());
    });
  });
}

function askHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    if (!stdin.isTTY) {
      resolve('');
      return;
    }
    stdout.write(question);
    let value = '';
    let finished = false;

    const onData = (chunk) => {
      const text = String(chunk).replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''); // 방향키 등 이스케이프 시퀀스 무시
      for (const ch of text) {
        if (ch === '\r' || ch === '\n') {
          finish(true);
          return;
        }
        if (ch === '\u0003') {
          finish(false);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        if (ch >= ' ') value += ch;
      }
    };
    const finish = (ok) => {
      if (finished) return;
      finished = true;
      stdin.removeListener('data', onData);
      try {
        stdin.setRawMode(false);
      } catch {
        /* ignore */
      }
      stdin.pause();
      stdout.write('\n');
      resolve(ok ? value : '');
    };
    try {
      stdin.setRawMode(true);
    } catch {
      resolve('');
      return;
    }
    stdin.resume();
    stdin.setEncoding('utf8');
    stdin.on('data', onData);
  });
}

async function ensureKey(cfg) {
  if (!looksLikePlaceholderKey(cfg.key)) return cfg.key;

  if (!process.stdin.isTTY) {
    console.error('AI 오피스 Access Key 가 없습니다.');
    console.error(`  ${ENV_PATH} 파일에 아래처럼 넣거나, 터미널에서 직접 실행해 키를 입력하세요:`);
    console.error('  AI_OFFICE_ACCESS_KEY=<Access Key>');
    console.error('  (예시 파일: pc-bridge/.env.example)');
    process.exit(1);
  }

  console.log('');
  console.log('AI 오피스 Access Key 가 아직 설정되지 않았습니다.');
  console.log('(Cloudflare → Workers & Pages → ai-office-api → Settings → Variables and Secrets → ACCESS_KEY 값)');
  console.log('');
  const entered = await askHidden('Access Key 입력 (화면에 표시되지 않음): ');
  const key = String(entered || '').trim();
  if (!key) {
    console.error('키가 비어 있어 종료합니다.');
    process.exit(1);
  }
  const answer = (
    await askLine('\n이 키를 pc-bridge\\.env 파일에 저장할까요? 다음부터는 바로 실행됩니다. [Y/n]: ')
  ).toLowerCase();
  const yes = answer === '' || answer === 'y' || answer === 'yes' || answer === '예' || answer === '네';
  if (yes) {
    try {
      saveEnvFile(ENV_PATH, { AI_OFFICE_URL: cfg.url, AI_OFFICE_ACCESS_KEY: key });
      console.log(`저장했습니다: ${ENV_PATH}`);
      console.log('(이 파일은 .gitignore 처리되어 GitHub에 올라가지 않습니다)');
    } catch (err) {
      console.error(`.env 저장 실패: ${err.message} — 이번 실행에는 입력한 키를 그대로 사용합니다.`);
    }
  } else {
    console.log('저장하지 않고 이번 실행에만 사용합니다.');
  }
  cfg.key = key;
  return key;
}

/* ----------------------------------------------------------------- API */

class ApiError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function createApi(baseUrl, key) {
  const call = async (pathname, { method = 'GET', body, timeoutMs = FETCH_TIMEOUT_MS } = {}) => {
    const url = baseUrl + pathname;
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          'X-API-Key': key,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new ApiError('서버 응답 시간 초과');
      }
      const cause = err && err.cause ? err.cause.code || err.cause.message || String(err.cause) : '';
      throw new ApiError(`서버에 연결하지 못했습니다${cause ? ` (${cause})` : ''}`);
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!res.ok) {
      const detail = data && data.error ? data.error : text ? text.slice(0, 200) : '';
      throw new ApiError(`HTTP ${res.status}${detail ? `: ${detail}` : ''}`, res.status);
    }
    return data;
  };
  return { call };
}

function describeError(err) {
  if (!err) return '알 수 없는 오류';
  if (err.name === 'ApiError') return err.message;
  return err.message || String(err);
}

function errorHint(err) {
  if (!err) return '';
  if (err.name === 'ApiError') {
    if (err.status === 401) {
      return 'Access Key 가 서버의 ACCESS_KEY 와 다릅니다. pc-bridge\\.env 의 AI_OFFICE_ACCESS_KEY 를 확인하세요.';
    }
    if (err.status === 404) return '서버 주소(AI_OFFICE_URL)가 맞는지 확인하세요.';
    if (err.status === 400) return '요청 값이 서버 규칙과 다릅니다. 에이전트 id(--agents)를 확인하세요.';
    if (err.status >= 500) return 'AI 오피스 서버 쪽 오류입니다. 잠시 뒤 자동으로 다시 시도합니다.';
    if (err.message.includes('연결하지 못했습니다')) {
      return '인터넷 연결과 서버 주소(AI_OFFICE_URL)를 확인하세요. 계속 자동으로 다시 시도합니다.';
    }
    if (err.message.includes('시간 초과')) return '네트워크가 느립니다. 계속 자동으로 다시 시도합니다.';
  }
  return '';
}

async function apiPostStatus(api, agent, status, note) {
  try {
    await api.call('/api/agents/status', {
      method: 'POST',
      body: { agent, status, note },
      timeoutMs: status === 'offline' ? 4000 : FETCH_TIMEOUT_MS,
    });
    return true;
  } catch (err) {
    errLog(`상태 갱신 실패 (${agent} → ${status}): ${describeError(err)}`);
    return false;
  }
}

/* ----------------------------------------------------- 처리한 메시지 기록 */

function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    if (raw && raw.processed && typeof raw.processed === 'object') {
      for (const [agentId, ids] of Object.entries(raw.processed)) {
        if (!Array.isArray(ids)) continue;
        state.processed[agentId] = ids.map(Number).filter((n) => Number.isFinite(n));
      }
    }
  } catch {
    /* 첫 실행이거나 파일이 깨졌으면 새로 시작 */
  }
}

function saveState() {
  try {
    fs.writeFileSync(STATE_PATH, JSON.stringify({ processed: state.processed }), 'utf8');
  } catch (err) {
    errLog(`상태 파일 저장 실패: ${err.message}`);
  }
}

function seenHas(agentId, messageId) {
  return (state.processed[agentId] || []).includes(Number(messageId));
}

function markProcessed(agentId, messageId) {
  const list = state.processed[agentId] || (state.processed[agentId] = []);
  list.push(Number(messageId));
  while (list.length > MAX_SEEN_PER_AGENT) list.shift();
  saveState();
}

/* ------------------------------------------------------------ 프롬프트 */

function authorLabel(message) {
  if (message.agent === 'user') return '사용자';
  const name = MEMBER_NAMES[message.agent] || message.agent;
  return `${name}(${message.agent})`;
}

function buildPrompt(agentId, pendingMessages, contextMessages) {
  const spec = CLI_SPECS[agentId];
  const pendingIds = new Set(pendingMessages.map((m) => Number(m.id)));

  let nowText;
  try {
    nowText = new Intl.DateTimeFormat('ko-KR', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: 'Asia/Seoul',
    }).format(new Date());
  } catch {
    nowText = new Date().toISOString();
  }

  const history = contextMessages.map((m) => {
    const body = clip(String(m.content ?? '').replace(/\r\n/g, '\n'), 1000);
    const flag = pendingIds.has(Number(m.id)) ? '   ← 새 멘션(답장 대상)' : '';
    const reply = m.reply_to ? ` (↪ #${m.reply_to}에 답장)` : '';
    return `#${m.id} ${authorLabel(m)}${reply}: ${body}${flag}`;
  });

  const targets = pendingMessages.map((m) => {
    const body = clip(String(m.content ?? '').replace(/\r\n/g, '\n'), 4000);
    return `#${m.id} ${authorLabel(m)}: ${body}`;
  });

  return [
    `너는 'AI 오피스' 단톡방에 참여한 '${spec.display}'(${agentId})이다.`,
    `사용자와 다른 AI들이 한국어로 대화하는 방에서, 방금 너를 @멘션한 메시지에 답장해야 한다.`,
    '',
    '[답장 규칙]',
    '- 최근 대화 흐름을 참고해 한국어로 간결하게 답한다.',
    '- 출력은 단톡방에 그대로 올라갈 답장 본문만 쓴다. 인사말·메타 설명·"답장:" 같은 머리말을 붙이지 않는다.',
    '- 확인하지 않은 사실은 추측하지 않는다. 모르면 모른다고 답한다.',
    '- 필요하면 현재 작업 폴더의 파일을 읽거나 명령을 실행해 확인해도 된다.',
    `- 지금 시각: ${nowText} (Asia/Seoul)`,
    '',
    '[최근 대화 (오래된 것 → 최신)]',
    ...(history.length ? history : ['(대화 없음)']),
    '',
    '[너에게 새로 온 멘션 — 이 메시지들에 대한 답장을 쓴다]',
    ...targets,
    '',
    '이제 위 새 멘션에 대한 답장 본문만 출력하라.',
  ].join('\n');
}

/* ----------------------------------------------------------- 로컬 CLI 실행 */

function splitArgs(text) {
  const args = [];
  let cur = '';
  let quote = null;
  let touched = false;
  for (const ch of String(text || '')) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      touched = true;
    } else if (/\s/.test(ch)) {
      if (cur || touched) {
        args.push(cur);
        cur = '';
        touched = false;
      }
    } else {
      cur += ch;
      touched = true;
    }
  }
  if (cur || touched) args.push(cur);
  return args;
}

function winArg(arg) {
  return /[\s"&|<>^()]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

function killTree(child) {
  if (!child || !child.pid) return;
  try {
    if (IS_WIN) {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill('SIGTERM');
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
      }, 3000);
      if (timer.unref) timer.unref();
    }
  } catch {
    /* ignore */
  }
}

function runCli(agentId, prompt, cfg, note, api) {
  const spec = CLI_SPECS[agentId];
  const extraArgs = splitArgs(cfg.extras[agentId] || '');

  return new Promise((resolve) => {
    let child;
    try {
      if (IS_WIN) {
        // Windows: .cmd/.exe 어느 쪽이든 PATH 에서 찾도록 셸을 거칩니다.
        // 사용자 입력(프롬프트)은 명령줄이 아니라 stdin 으로만 들어가므로 인용 문제가 없습니다.
        const line = [spec.winLine, ...extraArgs.map(winArg)].join(' ');
        child = spawn(line, {
          cwd: cfg.workdir,
          env: process.env,
          shell: true,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } else {
        child = spawn(spec.posixCmd, [...spec.posixArgs, ...extraArgs], {
          cwd: cfg.workdir,
          env: process.env,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      }
    } catch (err) {
      resolve({ error: err });
      return;
    }

    runningChild = child;
    activeAgent = agentId;

    let stdout = '';
    let stderr = '';
    let done = false;
    let timedOut = false;

    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(pulse);
      if (runningChild === child) runningChild = null;
      if (activeAgent === agentId) activeAgent = null;
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, Math.max(5, cfg.timeoutSec) * 1000);

    // 오래 걸리는 작업 중에도 서버에 'working' 을 계속 알려 대기 상태로 보이지 않게 함
    const pulse = setInterval(() => {
      if (!stopping) apiPostStatus(api, agentId, 'working', note);
    }, 60 * 1000);
    if (pulse.unref) pulse.unref();

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 500000) stdout = stdout.slice(-500000);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > 50000) stderr = stderr.slice(-50000);
    });
    child.on('error', (err) => finish({ error: err, stdout, stderr }));
    child.on('close', (code, signal) => finish({ code, signal, stdout, stderr, timedOut }));
    child.stdin.on('error', () => {
      /* EPIPE 등 무시 */
    });
    try {
      // gemini(agy)는 stdin 에 NDJSON 사용자 메시지 한 줄을 요구합니다.
      const stdinText = spec.stdinJson
        ? JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n'
        : prompt;
      child.stdin.end(stdinText, 'utf8');
    } catch {
      /* ignore */
    }
  });
}

/* ---------------------------------------------------------- 멘션 처리 */

async function fetchContext(api, limit) {
  const data = await api.call(`/api/messages?limit=${encodeURIComponent(limit)}`);
  const list = Array.isArray(data && data.messages) ? data.messages : [];
  return list.slice(-limit);
}

async function handleAgent(agentId, cfg, api) {
  const query = `/api/pending?agent=${encodeURIComponent(agentId)}&mark=1`;
  const data = await api.call(query);
  const pending = Array.isArray(data && data.pending) ? data.pending : [];
  if (!pending.length) return;

  // 같은 메시지 ID 는 한 번만 처리 (이미 처리한 ID 는 건너뜀)
  const fresh = pending.filter((m) => m && m.id != null && !seenHas(agentId, m.id));
  if (!fresh.length) return;
  fresh.sort((a, b) => Number(a.id) - Number(b.id));

  // CLI 를 실행하기 전에 기록해 두어 같은 메시지를 두 번 답하지 않게 함
  for (const m of fresh) markProcessed(agentId, m.id);

  const last = fresh[fresh.length - 1];
  const ids = fresh.map((m) => `#${m.id}`).join(', ');
  log(`[${agentId}] 새 멘션 ${fresh.length}건 (${ids}): ${clip(oneLine(last.content), 80)}`);

  await apiPostStatus(api, agentId, 'working', `#${last.id} 처리 중`);
  try {
    const contextMessages = await fetchContext(api, cfg.contextLimit);
    const prompt = buildPrompt(agentId, fresh, contextMessages);
    const result = await runCli(agentId, prompt, cfg, `#${last.id} 처리 중`, api);
    const spec = CLI_SPECS[agentId];

    if (result.error) {
      if (result.error.code === 'ENOENT') {
        log(
          `[${agentId}] 로컬 CLI 를 찾을 수 없습니다 (${spec.posixCmd}). 설치와 PATH 를 확인하세요.`
        );
      } else {
        log(`[${agentId}] CLI 실행 오류: ${result.error.message}`);
      }
      return;
    }
    if (result.timedOut) {
      log(
        `[${agentId}] CLI 가 ${cfg.timeoutSec}초 안에 끝나지 않아 중단했습니다 (--timeout 으로 늘릴 수 있음).`
      );
      return;
    }
    if (result.code !== 0) {
      const tail = (result.stderr || '')
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-3)
        .join(' | ');
      log(
        `[${agentId}] CLI 가 실패했습니다 (종료 코드 ${result.code ?? result.signal}).${tail ? ` stderr: ${clip(tail, 300)}` : ''}`
      );
      return;
    }

    const parsed = spec.parseStdout ? spec.parseStdout(result.stdout) : null;
    if (parsed && parsed.error) {
      log(`[${agentId}] ${parsed.error}`);
      const tail = (result.stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' | ');
      if (tail) log(`  stderr: ${clip(tail, 300)}`);
      return;
    }
    const answer = String(parsed ? parsed.text : result.stdout || '').replace(/\r\n/g, '\n').trim();
    if (!answer) {
      log(`[${agentId}] CLI 가 빈 답변을 냈습니다 — 방에 올리지 않았습니다.`);
      const tail = (result.stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' | ');
      if (tail) log(`  stderr: ${clip(tail, 300)}`);
      return;
    }

    const content = clipReply(answer, cfg.maxReply);
    const posted = await api.call('/api/messages', {
      method: 'POST',
      body: { agent: agentId, content, reply_to: Number(last.id) },
    });
    const newId = posted && posted.message ? posted.message.id : '?';
    log(`[${agentId}] 답장을 올렸습니다 (#${last.id} → #${newId}, ${content.length}자)`);
  } finally {
    await apiPostStatus(api, agentId, 'online', 'PC 브리지 대기 중');
  }
}

/* -------------------------------------------------------- 피클 처리 */

async function handlePickle(cfg, api, pb, { background = true } = {}) {
  if (!pb || pb.broken || pb.closed || pickleBusy) return;
  const data = await api.call(`/api/pending?agent=${PICKLE_AGENT}&mark=1`);
  const raw = Array.isArray(data && data.pending) ? data.pending : [];
  if (!raw.length) return;

  const fresh = raw.filter((m) => m && m.id != null && !seenHas(PICKLE_AGENT, m.id));
  if (!fresh.length) return;
  fresh.sort((a, b) => Number(a.id) - Number(b.id));

  // 처리 여부와 상관없이 받은 메시지는 처리한 것으로 기록 (안전장치로 건너뛴 글을 다시 받지 않게)
  for (const m of fresh) markProcessed(PICKLE_AGENT, m.id);

  const { accepted, state: nextGuard } = filterPicklePending(fresh, pickleGuard, { log });
  Object.assign(pickleGuard, nextGuard);
  if (!accepted.length) return;

  const last = accepted[accepted.length - 1];
  const lastUser = [...accepted].reverse().find((m) => String(m.agent || 'user').toLowerCase() === 'user');
  const replyTarget = lastUser || last;
  const ids = accepted.map((m) => `#${m.id}`).join(', ');
  log(`[pickle] 새 멘션 ${accepted.length}건 (${ids}): ${clip(oneLine(last.content), 80)}`);

  const run = async () => {
    pickleBusy = true;
    await apiPostStatus(api, PICKLE_AGENT, 'working', `#${replyTarget.id} 처리 중`);
    try {
      const contextMessages = await fetchContext(api, cfg.contextLimit);
      const prompt = buildPicklePrompt({ pending: accepted, context: contextMessages });
      const turn = await pb.ask(prompt);
      if (turn.notes && turn.notes.length) log(`[pickle] 참고: ${turn.notes.join(' ')}`);
      if (pb.broken) {
        errLog('[pickle] 피클 로그인이 끊겨 있습니다. pc-bridge\\login-pickle.bat 을 다시 실행하세요.');
        await apiPostStatus(api, PICKLE_AGENT, 'offline', '피클 재로그인 필요');
        return;
      }
      const answer = sanitizePickleReply(turn.texts.join('\n\n'));
      if (!answer) {
        log('[pickle] 피클이 빈 답을 보냈습니다 — 방에 올리지 않았습니다.');
        return;
      }
      const content = clipReply(answer, cfg.maxReply);
      const posted = await api.call('/api/messages', {
        method: 'POST',
        body: { agent: PICKLE_AGENT, content, reply_to: Number(replyTarget.id) },
      });
      const newId = posted && posted.message ? posted.message.id : '?';
      log(`[pickle] 답장을 올렸습니다 (#${replyTarget.id} → #${newId}, ${content.length}자)`);
    } finally {
      pickleBusy = false;
      if (!pb.broken) await apiPostStatus(api, PICKLE_AGENT, 'online', 'PC 브리지 대기 중');
    }
  };

  if (background) {
    run().catch((err) => {
      const sig = describeError(err);
      errLog(`[pickle] 처리 오류: ${sig}`);
      const hint = errorHint(err);
      if (hint) errLog(`  → ${hint}`);
    });
  } else {
    await run();
  }
}

async function runPickleLogin() {
  const { cliPasskeyLogin } = await import('./pickle-passkey.mjs');
  try {
    await cliPasskeyLogin({ home: SCRIPT_DIR, dir: SCRIPT_DIR, log: (s) => console.log(s) });
    console.log('');
    console.log('다음 단계: pc-bridge\\start-bridge.bat 을 실행하면 피클도 함께 3초마다 확인합니다.');
    process.exit(0);
  } catch (err) {
    console.error('');
    console.error(`로그인 실패: ${err && err.message ? err.message : err}`);
    if (err && err.code === 'helper_unavailable') {
      console.error('  → 인터넷 연결을 확인하세요. (패스키 도구를 aigit GitHub Release 에서 내려받습니다)');
    }
    console.error('  → 다시 시도: pc-bridge\\login-pickle.bat');
    process.exit(1);
  }
}

/* ------------------------------------------------------------- 종료 처리 */

async function goOffline(api, cfg, agents) {
  let timer;
  try {
    await Promise.race([
      Promise.allSettled(
        agents.map((agentId) =>
          api.call('/api/agents/status', {
            method: 'POST',
            body: { agent: agentId, status: 'offline', note: 'PC 브리지 종료' },
            timeoutMs: 4000,
          })
        )
      ),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 4500);
      }),
    ]);
  } catch {
    /* 종료 중 오류는 무시 */
  } finally {
    clearTimeout(timer);
  }
}

function makeShutdown(api, cfg, statusAgents, pickleBridge) {
  return async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    stopping = true;
    log(`종료합니다 (${signal}) — 상태를 offline 으로 바꿉니다…`);
    if (runningChild) killTree(runningChild);
    if (pickleBridge) pickleBridge.close();
    await goOffline(api, cfg, statusAgents());
    process.exit(0);
  };
}

/* ------------------------------------------------------------------ main */

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'pickle-login' || argv[0] === 'login-pickle') {
    await runPickleLogin();
    return;
  }
  const opts = parseArgs(argv);
  if (opts.help) printHelpAndExit();
  if (opts.version) {
    console.log(VERSION);
    return;
  }
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(nodeMajor) || nodeMajor < 18) {
    console.error(`Node.js 18 이상이 필요합니다. 현재: ${process.version}`);
    process.exit(1);
  }

  const cfg = buildConfig(opts);
  await ensureKey(cfg);
  loadState();

  const api = createApi(cfg.url, cfg.key);

  let pickleBridge = null;
  let pickleReady = false;
  let pickleNextInitAt = 0;
  const statusAgents = () => [...cfg.agents, ...(cfg.pickle && pickleReady ? [PICKLE_AGENT] : [])];
  const plannedAgents = () => [...cfg.agents, ...(cfg.pickle ? [PICKLE_AGENT] : [])];

  if (cfg.pickle) {
    pickleBridge = new PickleBridge({
      home: SCRIPT_DIR,
      sessionPath: PICKLE_SESSION_PATH,
      log,
      errLog,
      replyTimeoutMs: cfg.timeoutSec * 1000,
      fake: process.env.PICKLE_FAKE === '1',
    });
  }

  async function ensurePickleReady() {
    if (!cfg.pickle || !pickleBridge || pickleReady || pickleBridge.broken) return pickleReady;
    if (Date.now() < pickleNextInitAt) return false;
    try {
      await pickleBridge.init();
      pickleReady = true;
      log('[pickle] 피클 브리지 준비 완료 — 피클 1:1 방과 이벤트 줄기를 연결했습니다.');
      await apiPostStatus(api, PICKLE_AGENT, 'online', 'PC 브리지 연결됨');
    } catch (err) {
      if (err && (err.code === 'no_session' || err.code === 'auth_dead' || err.code === 'no_room')) {
        errLog(`[pickle] ${err.message}`);
        cfg.pickle = false;
      } else {
        errLog(`[pickle] 연결 대기 중: ${err && err.message ? err.message : err} (잠시 뒤 다시 시도)`);
        pickleNextInitAt = Date.now() + 15000;
      }
    }
    return pickleReady;
  }

  console.log('');
  console.log('============================================================');
  console.log(` AI 오피스 PC 브리지 v${VERSION}`);
  console.log(` 서버      : ${cfg.url}`);
  const watchLabels = [
    ...cfg.agents.map((a) => `${a}(${CLI_SPECS[a].display})`),
    ...(cfg.pickle ? [`${PICKLE_AGENT}(피클)`] : []),
  ];
  console.log(` 감시      : ${watchLabels.join(', ')}`);
  console.log(` 작업 폴더 : ${cfg.workdir}`);
  console.log(
    ` 확인 주기 : ${cfg.intervalMs / 1000}초   CLI 제한: ${cfg.timeoutSec}초   답장 한도: ${cfg.maxReply}자`
  );
  console.log(` Access Key: 설정됨 (${cfg.key.length}자)`);
  console.log('============================================================');
  if (cfg.pickleNotice) console.log(`[안내] ${cfg.pickleNotice}`);

  if (opts.check) {
    try {
      const data = await api.call('/api/auth');
      console.log('연결 성공 — 서버 주소와 Access Key 가 모두 정상입니다.');
      const serverAgents = Array.isArray(data && data.agents) ? data.agents : [];
      console.log(`서버가 아는 에이전트: ${serverAgents.join(', ') || '(없음)'}`);
      const unknown = plannedAgents().filter((a) => !serverAgents.includes(a));
      if (unknown.length) console.log(`주의: 서버가 모르는 감시 대상이 있습니다: ${unknown.join(', ')}`);
      if (cfg.pickle) {
        console.log(
          `피클      : 감시 켬 (${process.env.PICKLE_FAKE === '1' ? 'PICKLE_FAKE=1 시험 모드' : '패스키 로그인 세션 있음'})`
        );
      } else if (cfg.pickleNotice) {
        console.log(`피클      : 꺼짐 — ${cfg.pickleNotice}`);
      } else {
        console.log('피클      : 꺼짐 (ENABLE_PICKLE=0 또는 --no-pickle)');
      }
      console.log(`감시 예정: ${plannedAgents().join(', ')}`);
      return;
    } catch (err) {
      console.error(`연결 실패: ${describeError(err)}`);
      const hint = errorHint(err);
      if (hint) console.error(`  → ${hint}`);
      process.exit(1);
    }
  }

  const shutdown = makeShutdown(api, cfg, statusAgents, pickleBridge);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  if (IS_WIN) process.on('SIGBREAK', shutdown);
  process.on('unhandledRejection', (err) => {
    errLog(`처리되지 않은 오류: ${err && err.stack ? err.stack : err}`);
  });

  // 피클은 세션을 읽고 1:1 방을 찾을 수 있으면 함께 online
  if (cfg.pickle && pickleBridge) await ensurePickleReady();

  // 시작: online
  const onlineNote = 'PC 브리지 연결됨';
  const onlineResults = [];
  for (const agentId of statusAgents()) {
    onlineResults.push(await apiPostStatus(api, agentId, 'online', onlineNote));
  }
  if (onlineResults.some(Boolean)) {
    log(`에이전트 ${statusAgents().join(', ')} → online`);
  }

  if (opts.once) {
    for (const agentId of cfg.agents) {
      try {
        await handleAgent(agentId, cfg, api);
      } catch (err) {
        errLog(`오류: ${describeError(err)}`);
        const hint = errorHint(err);
        if (hint) errLog(`  → ${hint}`);
      }
    }
    if (cfg.pickle && pickleBridge && pickleReady && !pickleBridge.broken) {
      try {
        await handlePickle(cfg, api, pickleBridge, { background: false });
      } catch (err) {
        errLog(`[pickle] 오류: ${describeError(err)}`);
        const hint = errorHint(err);
        if (hint) errLog(`  → ${hint}`);
      }
    }
    await goOffline(api, cfg, statusAgents());
    return;
  }

  // 오래 작업하는 동안에도 나머지 에이전트가 '대기'로 보이지 않게 가끔 상태를 갱신
  const idleBeat = setInterval(() => {
    if (stopping) return;
    for (const agentId of statusAgents()) {
      if (agentId === activeAgent) continue;
      if (agentId === PICKLE_AGENT && (pickleBusy || pickleBridge?.broken)) continue;
      apiPostStatus(api, agentId, 'online', 'PC 브리지 대기 중');
    }
  }, HEARTBEAT_MS);
  if (idleBeat.unref) idleBeat.unref();

  log(`${cfg.intervalMs / 1000}초마다 새 멘션을 확인합니다. 이 창을 닫지 말고 두세요. 종료는 Ctrl+C.`);

  let failCount = 0;
  let lastSig = '';

  while (!stopping) {
    for (const agentId of cfg.agents) {
      if (stopping) break;
      try {
        await handleAgent(agentId, cfg, api);
        if (failCount) {
          log('서버 연결이 정상으로 돌아왔습니다.');
          failCount = 0;
          lastSig = '';
        }
      } catch (err) {
        failCount += 1;
        const sig = describeError(err);
        if (sig !== lastSig || failCount === 1 || failCount % 20 === 0) {
          errLog(`오류${failCount > 1 ? ` (연속 ${failCount}회)` : ''}: ${sig}`);
          if (sig !== lastSig) {
            const hint = errorHint(err);
            if (hint) errLog(`  → ${hint}`);
          }
        }
        lastSig = sig;
      }
    }
    if (!stopping && cfg.pickle && pickleBridge && !pickleBridge.broken) {
      try {
        const ready = await ensurePickleReady();
        if (ready) await handlePickle(cfg, api, pickleBridge, { background: true });
        if (failCount) {
          log('서버 연결이 정상으로 돌아왔습니다.');
          failCount = 0;
          lastSig = '';
        }
      } catch (err) {
        failCount += 1;
        const sig = describeError(err);
        if (sig !== lastSig || failCount === 1 || failCount % 20 === 0) {
          errLog(`오류${failCount > 1 ? ` (연속 ${failCount}회)` : ''}: ${sig}`);
          if (sig !== lastSig) {
            const hint = errorHint(err);
            if (hint) errLog(`  → ${hint}`);
          }
        }
        lastSig = sig;
      }
    }
    if (stopping) break;
    await sleep(cfg.intervalMs);
  }
}

main().catch((err) => {
  errLog(`치명적 오류: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
