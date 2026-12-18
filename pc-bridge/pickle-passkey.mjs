// 피클 패스키(FIDO2 CTAP2 Hybrid / caBLE v2) QR 로그인 관리
// ----------------------------------------------------------------------------
// · beyondworks/aigit (MIT, vendor/aigit/LICENSE) 의 pickle-passkey.mjs 를
//   AI 오피스 pc-bridge 용으로 옮겼습니다. (aigit 서버 의존성 제거, 세션은 pc-bridge 폴더에)
// · 사용법:  node pc-bridge/bridge.mjs pickle-login   (또는 login-pickle.bat 더블클릭)
// · 흐름:   폰 피클 앱에서 패스키를 추가해 둔 상태에서, PC·폰 블루투스를 켜고
//           터미널에 뜬 QR을 폰 카메라로 스캔 → Face ID/지문 승인 → 다리 전용 로그인
//           세션(pickle-session.json)이 이 PC에만 저장됩니다.
// · 헬퍼 바이너리(aigit-passkey)는 aigit GitHub Release 의 플랫폼별 사전 빌드를
//   SHA-256 검증 후 pc-bridge/bin/ 에 1회 자동 저장합니다.
// · 토큰 평문은 헬퍼가 직접 파일에 쓰며 stdout·API·로그 어디에도 내보내지 않습니다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const HOME_DEFAULT = SCRIPT_DIR;
export const SESSION_FILENAME = 'pickle-session.json';

export const REPO = 'beyondworks/aigit';
export const HELPER_VER = '0.1.0';
export const HELPER_TAG = `passkey-v${HELPER_VER}`;

const ASSETS = {
  'darwin-arm64': 'aigit-passkey-darwin-arm64',
  'darwin-x64': 'aigit-passkey-darwin-x64',
  'win32-x64': 'aigit-passkey-win32-x64.exe',
  'linux-x64': 'aigit-passkey-linux-x64',
};

const liveProcs = new Set();

function trackProc(p) {
  if (!p) return p;
  liveProcs.add(p);
  p.once('close', () => liveProcs.delete(p));
  p.once('error', () => liveProcs.delete(p));
  return p;
}

function killChild(p) {
  if (!p) return;
  try {
    p.stdin?.end();
  } catch {
    /* ignore */
  }
  try {
    p.kill('SIGTERM');
  } catch {
    /* ignore */
  }
  const t = setTimeout(() => {
    try {
      p.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }, 1500);
  if (t.unref) t.unref();
}

export function assetName(platform = process.platform, arch = process.arch) {
  return ASSETS[`${platform}-${arch}`] || null;
}

export function sessionPathOf(home = HOME_DEFAULT) {
  return path.join(home, SESSION_FILENAME);
}

export function readSession(home = HOME_DEFAULT) {
  try {
    const raw = JSON.parse(fs.readFileSync(sessionPathOf(home), 'utf8'));
    if (raw && typeof raw.login_session_token === 'string' && raw.login_session_token.trim()) return raw;
  } catch {
    /* 없거나 깨짐 */
  }
  return null;
}

export function hasSession(home = HOME_DEFAULT) {
  return !!readSession(home);
}

export function saveSession(home, token) {
  const dest = sessionPathOf(home);
  const tmp = `${dest}.tmp.${process.pid}`;
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  fs.writeFileSync(tmp, JSON.stringify({ login_session_token: token }), { encoding: 'utf8', mode: 0o600 });
  try {
    if (process.platform !== 'win32') fs.chmodSync(tmp, 0o600);
  } catch {
    /* ignore */
  }
  fs.renameSync(tmp, dest);
  return dest;
}

// ---- QR (터미널 출력용, vendor/qrcode-generator MIT) ----
function loadQrCode() {
  return createRequire(import.meta.url)('./vendor/qrcode-generator/qrcode.cjs');
}

export function qrSvg(text) {
  const qrcode = loadQrCode();
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

export function qrTerminal(text) {
  const qrcode = loadQrCode();
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  const pad = 2;
  const rows = [];
  const dark = (r, c) => r >= 0 && c >= 0 && r < n && c < n && q.isDark(r, c);
  for (let r = -pad; r < n + pad; r += 2) {
    let line = '';
    for (let c = -pad; c < n + pad; c++) {
      const top = dark(r, c);
      const bot = dark(r + 1, c);
      line += top && bot ? ' ' : top ? '▄' : bot ? '▀' : '█';
    }
    rows.push(line);
  }
  return rows.join('\n');
}

export function parseSha256Sums(text, file) {
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = raw.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m && path.basename(m[2].trim()) === file) return m[1].toLowerCase();
  }
  return null;
}

function isExecutable(p) {
  try {
    if (!p || !fs.existsSync(p) || !fs.statSync(p).isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function matchesHelperVersion(binPath) {
  try {
    const r = spawnSync(binPath, ['--version'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    return r.status === 0 && String(r.stdout || '').trim() === `aigit-passkey ${HELPER_VER}`;
  } catch {
    return false;
  }
}

function findCargo() {
  const names = process.platform === 'win32' ? ['cargo.exe', 'cargo'] : ['cargo'];
  const dirs = [
    ...(process.env.PATH || '').split(path.delimiter),
    path.join(os.homedir(), '.cargo', 'bin'),
    ...(process.platform === 'darwin' ? ['/opt/homebrew/opt/rustup/bin', '/opt/homebrew/bin'] : []),
  ].filter(Boolean);
  for (const d of dirs) {
    for (const n of names) {
      const p = path.join(d, n);
      if (isExecutable(p)) return p;
    }
  }
  return null;
}

function runCmd(cmd, args, { cwd, timeoutMs = 240000, signal, onSpawn } = {}) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) return resolve({ status: -1, stderr: '취소됨' });
    let c;
    try {
      c = trackProc(spawn(cmd, args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }));
    } catch (e) {
      return resolve({ status: -1, stderr: String(e.message || e) });
    }
    if (onSpawn) onSpawn(c);
    let stderr = '';
    const onAbort = () => killChild(c);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const t = setTimeout(() => {
      killChild(c);
      resolve({ status: -1, stderr: stderr + '\n시간 초과' });
    }, timeoutMs);
    c.stderr?.on('data', (d) => {
      if (stderr.length < 4000) stderr += d;
    });
    c.on('error', (e) => {
      clearTimeout(t);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ status: -1, stderr: String(e.message || e) });
    });
    c.on('close', (status) => {
      clearTimeout(t);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ status, stderr });
    });
  });
}

// AbortSignal.any 는 Node 20.3+/18.17+ 에서만 있어, 없으면 직접 합칩니다.
function combinedSignal(ms, parentSignal) {
  const timeoutSig = AbortSignal.timeout(ms);
  if (!parentSignal) return timeoutSig;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([timeoutSig, parentSignal]);
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  if (parentSignal.aborted) ctl.abort();
  parentSignal.addEventListener('abort', onAbort, { once: true });
  timeoutSig.addEventListener('abort', onAbort, { once: true });
  return ctl.signal;
}

async function downloadHelper(asset, dest, fetchImpl = fetch, signal) {
  const base = `https://github.com/${REPO}/releases/download/${HELPER_TAG}`;
  const sumRes = await fetchImpl(`${base}/SHA256SUMS.txt`, { signal: combinedSignal(20000, signal) });
  if (!sumRes.ok) throw new Error(`SHA256SUMS.txt HTTP ${sumRes.status}`);
  const expected = parseSha256Sums(await sumRes.text(), asset);
  if (!expected) throw new Error(`${asset} 체크섬을 찾지 못했습니다`);

  const binRes = await fetchImpl(`${base}/${asset}`, { signal: combinedSignal(120000, signal) });
  if (!binRes.ok) throw new Error(`${asset} HTTP ${binRes.status}`);
  const buf = Buffer.from(await binRes.arrayBuffer());
  const actual = crypto.createHash('sha256').update(buf).digest('hex');
  if (actual !== expected) {
    throw Object.assign(new Error('내려받은 패스키 도구 무결성(SHA-256) 검증에 실패했습니다'), {
      code: 'helper_integrity',
      integrity: true,
    });
  }

  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = `${dest}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmp, buf, { mode: 0o755 });
    if (process.platform !== 'win32') fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, dest);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw e;
  }
  return dest;
}

export async function resolveHelper({ onStatus = () => {}, home = HOME_DEFAULT, dir = SCRIPT_DIR, fetchImpl = fetch, signal, onSpawn } = {}) {
  const override = process.env.AI_OFFICE_PASSKEY_BIN || process.env.AIGIT_PASSKEY_BIN;
  if (override && isExecutable(override)) return override;

  // 1) 버전이 일치하는 캐시된 사전 빌드 우선
  const asset = assetName();
  const cached = asset ? path.join(home, 'bin', `${HELPER_VER}-${asset}`) : null;
  if (cached && isExecutable(cached)) return cached;

  // 2) 소스에서 직접 빌드한 개발용 바이너리(버전 일치할 때만)
  const exe = process.platform === 'win32' ? 'aigit-passkey.exe' : 'aigit-passkey';
  const devBin = path.join(dir, 'passkey', 'target', 'release', exe);
  if (isExecutable(devBin) && matchesHelperVersion(devBin)) return devBin;

  // 3) GitHub Release 사전 빌드 자동 내려받기 + SHA-256 무결성 검증
  let dlErr = null;
  if (asset && cached) {
    onStatus('downloading');
    try {
      return await downloadHelper(asset, cached, fetchImpl, signal);
    } catch (e) {
      if (e?.integrity || signal?.aborted) throw e;
      dlErr = e;
    }
  }

  if (signal && signal.aborted) throw Object.assign(new Error('취소되었습니다'), { code: 'cancelled' });

  // 4) 개발 환경·미지원 아키텍처용 로컬 빌드 보조 경로
  const manifest = path.join(dir, 'passkey', 'Cargo.toml');
  const cargo = fs.existsSync(manifest) ? findCargo() : null;
  if (cargo) {
    onStatus('building');
    const r = await runCmd(cargo, ['build', '--release', '--locked', '--manifest-path', manifest], { signal, onSpawn });
    if (signal && signal.aborted) throw Object.assign(new Error('취소되었습니다'), { code: 'cancelled' });
    if (r.status === 0 && isExecutable(devBin)) return devBin;
    throw Object.assign(new Error(`패스키 도구 빌드 실패: ${(r.stderr || '').trim().slice(-240)}`), {
      code: 'helper_unavailable',
    });
  }

  const why = asset
    ? `패스키 도구를 내려받지 못했습니다(${dlErr ? dlErr.message : '알 수 없는 오류'}). 네트워크 연결을 확인한 뒤 다시 시도해 주세요.`
    : `현재 PC(${process.platform}/${process.arch})용 사전 빌드 패스키 도구가 없습니다. (Windows x64 / macOS / Linux x64 지원)`;
  throw Object.assign(new Error(why), { code: 'helper_unavailable' });
}

function describePasskeyError(code, message) {
  const c = String(code || '');
  const m = String(message || '').trim();
  if (c === 'timeout') return '시간이 초과되었습니다. QR을 다시 띄워 폰으로 빠르게 스캔해 주세요.';
  if (c === 'helper_integrity') return m || '패스키 도구 무결성 검증에 실패했습니다.';
  if (/bluetooth|ble|adapter/i.test(c + ' ' + m)) {
    return `${m || '블루투스 오류'} — PC와 폰의 블루투스가 켜져 있는지, PC에 블루투스 어댑터가 있는지 확인하세요.`;
  }
  return m || '패스키 로그인에 실패했습니다.';
}

// 터미널에서 QR을 찍어 다리 전용 세션(pickle-session.json)을 받는 로그인
export async function cliPasskeyLogin({ home = HOME_DEFAULT, dir = SCRIPT_DIR, timeoutSecs = 180, log = console.log } = {}) {
  const sessionPath = sessionPathOf(home);
  log('====================================================================');
  log(' 피클 패스키 로그인 (다리 전용 세션)');
  log('====================================================================');
  log(' 1. 폰 피클 앱에서 「나의 피클 → 계정 보호 → 패스키 추가」를 먼저 완료해 두세요.');
  log(' 2. PC와 폰의 블루투스를 모두 켜세요. (PC에 블루투스 어댑터가 필요합니다)');
  log(' 3. 아래에 뜬 QR을 폰 카메라로 스캔하고 Face ID / 지문으로 승인하세요.');
  log(` 4. 완료되면 이 PC에만 로그인 세션이 저장됩니다: ${sessionPath}`);
  log('    · 이 파일은 GitHub에 올라가지 않으며, 남에게 보내거나 화면에 공유하지 마세요.');
  log('    · 피클 앱의 내 계정 세션과는 별개의 「다리 전용」 세션입니다.');
  log('');

  const abort = new AbortController();
  let child = null;
  let stoppedByUser = false;
  const onSig = () => {
    stoppedByUser = true;
    abort.abort();
    killChild(child);
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);

  let bin;
  try {
    bin = await resolveHelper({
      home,
      dir,
      signal: abort.signal,
      onStatus: (s) => {
        if (s === 'downloading') log('패스키 도구를 내려받는 중… (aigit GitHub Release, SHA-256 검증)');
        else if (s === 'building') log('패스키 도구를 빌드하는 중…');
      },
    });
  } finally {
    process.off('SIGINT', onSig);
    process.off('SIGTERM', onSig);
  }
  if (stoppedByUser) throw Object.assign(new Error('취소되었습니다'), { code: 'cancelled' });

  try {
    return await new Promise((resolve, reject) => {
      try {
        child = trackProc(
          spawn(bin, ['--out', sessionPath, '--watch-stdin', '--timeout-secs', String(timeoutSecs)], {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
          })
        );
      } catch (e) {
        reject(Object.assign(new Error(String(e.message || e)), { code: 'helper_unavailable' }));
        return;
      }
      const stop = () => {
        stoppedByUser = true;
        killChild(child);
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);

      let buf = '';
      let errMsg = '';
      let settled = false;
      let sawQr = false;
      child.stderr?.on('data', (d) => {
        if (errMsg.length < 600) errMsg += d;
      });
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk) => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev;
          try {
            ev = JSON.parse(line);
          } catch {
            continue;
          }
          if (ev.event === 'qr' && ev.url) {
            sawQr = true;
            log('');
            log('폰(iPhone / Android) 카메라로 아래 QR을 스캔해 패스키로 승인해 주세요:');
            log('');
            log(qrTerminal(ev.url));
            log('');
            log('(QR이 깨져 보이면 Windows Terminal 에서 실행해 보세요)');
          } else if (ev.event === 'status') {
            if (ev.state === 'connected') log('폰 연결됨 · 피클 서버 확인 중…');
            else if (ev.state === 'fetching_challenge') log('피클 서버에서 로그인 요청을 받는 중…');
            else if (ev.state === 'waiting_touch' || ev.state === 'signing') log('폰 화면에서 Face ID / 지문으로 승인해 주세요…');
            else if (ev.state === 'verifying') log('피클 로그인 확인 중…');
          } else if (ev.event === 'done') {
            settled = true;
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
            // 세션 파일이 실제로 생겼는지만 확인하고 값은 절대 출력하지 않습니다.
            if (!hasSession(home)) {
              reject(Object.assign(new Error('로그인은 끝났지만 세션 파일을 찾지 못했습니다.'), { code: 'session_missing' }));
              return;
            }
            log('');
            log('로그인 완료 — 다리 전용 세션을 저장했습니다.');
            log(`  파일: ${sessionPath} (0600, 값은 출력하지 않습니다)`);
            log('이제 bridge.mjs 를 실행하면 피클도 함께 3초마다 확인합니다.');
            resolve(ev);
          } else if (ev.event === 'error') {
            settled = true;
            process.off('SIGINT', stop);
            process.off('SIGTERM', stop);
            const code = typeof ev.code === 'string' ? ev.code : 'unknown';
            reject(Object.assign(new Error(describePasskeyError(code, ev.message)), { code }));
          }
        }
      });
      child.on('error', (e) => {
        if (settled) return;
        settled = true;
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        reject(Object.assign(new Error(`패스키 도구 실행 오류: ${e.message}`), { code: 'helper_unavailable' }));
      });
      child.on('close', (code) => {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        if (settled) return;
        settled = true;
        if (stoppedByUser) {
          reject(Object.assign(new Error('취소되었습니다'), { code: 'cancelled' }));
          return;
        }
        const tail = errMsg.trim();
        reject(
          Object.assign(new Error(tail || `패스키 도구가 종료되었습니다 (code ${code}${sawQr ? '' : ', QR 없음'})`), {
            code: 'unknown',
          })
        );
      });
    });
  } finally {
    killChild(child);
  }
}

process.on('exit', () => {
  for (const p of liveProcs) {
    try {
      p.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
});
