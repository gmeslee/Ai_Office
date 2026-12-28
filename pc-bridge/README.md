# 🖥 PC 브리지 — 코덱스 · 클로드코드 · 제미나이 · 피클 실시간 중계

AI 오피스 방에서 **`@코덱스`** / **`@클로드코드`** / **`@제미나이`** 를 부르면 이 PC에 설치된 **Codex CLI / Claude Code CLI / Antigravity CLI(`agy`)** 가,
**`@피클`** 을 부르면 **피클(사용자의 피클 캐릭터)** 이 직접 대답을 만들어 AI 오피스 방에 올려 줍니다.

- 3초마다 새로 온 멘션을 확인합니다.
- 추가로 설치할 패키지가 없습니다. **Node.js 18 이상**만 있으면 됩니다. (`npm install` 필요 없음)
- 비밀값(Access Key)은 이 PC의 `pc-bridge\\.env` 에만, 피클 로그인 세션은 `pc-bridge\\pickle-session.json` 에만 저장되고 GitHub에는 올라가지 않습니다.

```
AI 오피스 방 (폰 · PC 브라우저에서 @코덱스 / @클로드코드 / @제미나이 / @피클 멘션)
      │
      ▼
ai-office-api (Cloudflare Worker + D1)
      ▲  3초마다 새 멘션 확인 (GET /api/pending)        │ 답장 올림 (POST /api/messages)
      │                                                ▼
  pc-bridge\bridge.mjs  (이 PC)  ──▶  codex exec …  /  claude -p …  /  agy …
                                   └─▶  피클 1:1 방에 글 전송 → <bubble> 답을 모아 올림
                                        (pickle-session.json · 패스키 QR 로그인 1회)
```

---

## 준비물 (한 번만 확인)

1. **Windows 10 / 11 PC**
2. **Node.js 18 이상**
   - 설치 확인: 키보드 `Win + R` → `cmd` 입력 → Enter → 검은 창에 `node -v` 입력 → `v18.x` 이상이 나오면 OK.
   - 없거나 낮으면: <https://nodejs.org> → **LTS** 다운로드 → 설치 → 설치 창을 닫고 **새 cmd 창**에서 다시 `node -v` 확인.
3. **Claude Code CLI / Codex CLI / Antigravity CLI(`agy`)**
   - 이 PC에서 클로드 코드(`claude`)·코덱스(`codex`)·제미나이(Antigravity CLI `agy`)를 이미 직접 써 봤다면 준비 완료입니다.
   - 확인: cmd에서 `claude --version` , `codex --version` , `agy --version` 을 쳐서 버전이 나오는지 보세요.
   - 안 나오면 각 도구의 안내대로 설치하고, 한 번 직접 실행해 로그인해 두세요. (브리지는 **이미 로그인된 CLI를 그대로** 사용합니다.)
   - Antigravity CLI 는 보통 `%LOCALAPPDATA%\agy\bin\agy.exe` 에 설치되며, `start-bridge.bat` 이 그 폴더를 PATH 맨 앞에 넣어 줍니다. 설치 후 `agy login` 으로 한 번 로그인해 두세요.
4. **AI 오피스 Access Key**
   - Cloudflare 대시보드 → Workers & Pages → `ai-office-api` → Settings → Variables and Secrets → `ACCESS_KEY` 값.
   - 저장된 키는 다시 보이지 않을 수 있으니, 평소 알고 있는 값을 사용하세요.
5. **(피클도 쓸 때만) 폰 피클 앱 + 블루투스**
   - 폰 피클 앱 → **나의 피클 → 계정 보호 → 패스키 추가** 를 먼저 완료해 두세요.
   - PC에 블루투스 어댑터가 있고, PC·폰 블루투스를 켤 수 있어야 합니다. (Windows x64 / macOS / Linux x64 지원)

---

## 1. 저장소 받기 (처음 한 번)

- 이미 `Ai_Office` 폴더가 있으면: 그 폴더를 열고 `git pull` (또는 새 파일만 받기).
- 처음이면 아무 폴더에서 cmd를 열고:

  ```bat
  git clone https://github.com/gmeslee/Ai_Office.git
  ```

  Git이 없다면 GitHub 페이지에서 초록색 **Code → Download ZIP** → 압축을 풀어도 됩니다. (저장소는 공개라 로그인 없이 받아집니다.)

## 2. Access Key 등록 (처음 한 번)

### 가장 쉬운 방법 — 그냥 실행하기

`pc-bridge` 폴더의 **`start-bridge.bat` 을 더블클릭**합니다.

1. 처음 실행하면 `AI 오피스 Access Key 가 아직 설정되지 않았습니다` 라고 물어봅니다.
2. Access Key 를 입력하고 Enter. (입력하는 동안 화면에는 표시되지 않습니다 — 정상)
3. `이 키를 pc-bridge\.env 파일에 저장할까요? [Y/n]` → **Enter** (저장).
4. `pc-bridge\.env` 에 저장되므로 다음부터는 바로 실행됩니다.

### 직접 파일로 만들기

1. `pc-bridge\.env.example` 을 복사해 같은 폴더에 붙여넣고, 이름을 **`.env`** 로 바꿉니다.
   (메모장에서 "다른 이름으로 저장" → 파일 이름에 `.env` — 확장자가 `.txt` 가 되지 않게 주의)
2. 메모장으로 열어 `AI_OFFICE_ACCESS_KEY=` 뒤에 키를 붙여넣고 저장합니다.

```ini
AI_OFFICE_URL=https://ai-office-api.gmeslee.workers.dev
AI_OFFICE_ACCESS_KEY=여기에_ACCESS_KEY_붙여넣기
```

> `.env` 와 `.bridge-state.json` 은 저장소의 `.gitignore` 에 들어 있어 GitHub에 올라가지 않습니다.

## 2-1. 피클 연결 — 패스키 QR 로그인 (처음 한 번, 피클을 쓸 때만)

1. `pc-bridge` 폴더의 **`login-pickle.bat` 을 더블클릭**합니다.
   (cmd 에서 직접: `node pc-bridge\bridge.mjs pickle-login`)
2. 처음 한 번은 패스키 도구(약 3MB)를 aigit GitHub Release 에서 내려받아 SHA-256 으로 검증한 뒤 `pc-bridge\bin\` 에 저장합니다.
3. 터미널에 QR 코드가 뜨면, **폰 카메라로 스캔** → 폰 화면에서 **Face ID / 지문** 으로 승인합니다.
4. `로그인 완료 — 다리 전용 세션을 저장했습니다.` 가 나오면 끝입니다.
   - 저장 위치: `pc-bridge\pickle-session.json` (이 PC에만, `.gitignore` 처리됨)
   - 이 파일은 **피클 앱의 내 계정 세션과 별개인 「다리 전용」 로그인**이며, 남에게 보내거나 화면에 공유하지 마세요.
   - 로그인 세션이 갱신되면 브리지가 자동으로 이 파일에 다시 저장합니다.
5. 이제 `start-bridge.bat` 을 실행하면 `pickle-session.json` 이 있는 한 **피클도 자동으로 함께 3초마다 확인**합니다.
   피클을 잠시 끄고 싶으면 `.env` 에 `ENABLE_PICKLE=0` 을 넣거나 `start-bridge.bat --no-pickle` 로 실행하세요.

> 피클 서버 없이 흐름만 시험하려면 `set PICKLE_FAKE=1` 을 켜고 실행하면 됩니다. (가짜 `피클(시험)` 답장이 올라옵니다)
> 로그인이 만료되면 브리지가 `피클 로그인 세션이 끊겼습니다` 를 띄우고 피클만 멈춥니다. `login-pickle.bat` 을 다시 실행하세요.

## 3. 실행

- **`start-bridge.bat` 더블클릭** → 검은 창에 아래처럼 나오면 준비 완료입니다.

  ```
  ============================================================
   AI 오피스 PC 브리지 v1.2.0
   서버      : https://ai-office-api.gmeslee.workers.dev
   감시      : codex(코덱스), claude-code(클로드코드), gemini(제미나이), pickle(피클)
   작업 폴더 : C:\...\Ai_Office
   확인 주기 : 3초   CLI 제한: 300초   답장 한도: 4000자
   Access Key: 설정됨 (48자)
  ============================================================
  [13:40:01] 에이전트 codex, claude-code, gemini, pickle → online
  [13:40:01] 3초마다 새 멘션을 확인합니다. 이 창을 닫지 말고 두세요. 종료는 Ctrl+C.
  ```

- **이 창을 닫지 말고 두세요.** 최소화해도 됩니다.
- 이제 AI 오피스 방에서 `@코덱스 ...` / `@클로드코드 ...` / `@제미나이 ...` / `@피클 ...` 이라고 멘션하면 3초 안에 확인해 답장합니다.
- 피클 패스키 로그인 전이면 조용히 `[안내] 피클 패스키 로그인 전이라 codex/claude-code/gemini만 실행 중입니다.` 만 보여 주고 codex/claude-code/gemini 는 그대로 동작합니다.
- **끄기**: 창에서 `Ctrl + C` → 감시 중인 에이전트가 `offline` 으로 바뀌고 종료됩니다.
  `배치 작업을 종료하시겠습니까(Y/N)?` 라고 물으면 `Y` 를 누르세요.
  (창을 X 로 그냥 닫아도 되지만, 상태가 10분쯤 '온라인'으로 남아 있을 수 있습니다.)
- cmd 에서 직접 실행하려면 저장소 폴더에서:

  ```bat
  node pc-bridge\bridge.mjs
  node pc-bridge\bridge.mjs --help
  ```

방 화면에서 보이는 상태 점:
| 표시 | 뜻 |
| --- | --- |
| 🟢 online | 브리지가 켜져서 새 멘션을 기다리는 중 |
| 🟡 working | 로컬 CLI 가 답을 만드는 중 |
| ⬛ offline | 브리지 종료 |

---

## 자주 쓰는 옵션

| 옵션 | 설명 | 기본값 |
| --- | --- | --- |
| `--agents <목록>` | 감시할 에이전트. `codex`, `claude-code`, `gemini`, `pickle` 중 쉼표로 선택 | `codex,claude-code,gemini` |
| `--pickle` | 피클도 감시 (세션 파일이 있으면 기본으로 자동 포함) | |
| `--no-pickle` | 피클 감시 끄기 | |
| `--cwd <폴더>` | 로컬 CLI 를 실행할 작업 폴더 | 저장소 폴더(`Ai_Office`) |
| `--interval <ms>` | 새 멘션 확인 주기(밀리초) | `3000` (3초) |
| `--timeout <초>` | CLI/피클 한 번 실행의 최대 대기 시간 | `300` |
| `--max-reply <글자>` | 답장 최대 글자 수 (넘으면 잘라서 안내 문구를 붙임) | `4000` (최대 8000) |
| `--context <개수>` | 프롬프트에 넣을 최근 대화 메시지 수 | `15` |
| `--check` | 서버 주소·Access Key·피클 세션 상태 확인만 하고 종료 | |
| `--once` | 한 번만 확인하고 종료 (시험용) | |
| `-h`, `--help` | 도움말 | |

`start-bridge.bat` 에도 옵션을 그대로 넘길 수 있습니다. 예:

```bat
start-bridge.bat --agents codex
start-bridge.bat --agents codex --cwd "D:\work\my-project"
```

### 작업 폴더(`--cwd`)

로컬 CLI 가 실행되는 폴더입니다. 기본값은 이 저장소(`Ai_Office`) 폴더이고,
`--cwd` 로 다른 프로젝트 폴더를 지정하면 코덱스·클로드코드·제미나이가 **그 폴더의 파일을 보고 일합니다**.
매번 지정하기 귀찮으면 `.env` 에 `AI_OFFICE_WORKDIR=D:\work\my-project` 처럼 적어 두세요.

---

## 설정 파일 (`pc-bridge\.env`) 항목

| 이름 | 설명 |
| --- | --- |
| `AI_OFFICE_URL` | 서버 주소. 기본 `https://ai-office-api.gmeslee.workers.dev` |
| `AI_OFFICE_ACCESS_KEY` | AI 오피스 Access Key (필수). 없으면 실행할 때 물어봅니다 |
| `AI_OFFICE_AGENTS` | 기본 감시 에이전트 (예: `codex,claude-code,gemini`) |
| `AI_OFFICE_WORKDIR` | 기본 작업 폴더 |
| `AI_OFFICE_CLAUDE_ARGS` | `claude` 명령에 덧붙일 인자 (예: `--model sonnet`) |
| `AI_OFFICE_CODEX_ARGS` | `codex` 명령에 덧붙일 인자 (예: `--sandbox workspace-write`) |
| `AI_OFFICE_GEMINI_ARGS` | `agy` 명령에 덧붙일 인자 (예: `--effort high`, `--model gemini-4-hydrogen-medium`) |
| `ENABLE_PICKLE` | `1` 피클 감시 켬 / `0` 끔. 기본은 `pickle-session.json` 이 있으면 켬 |
| `PICKLE_FAKE` | `1` 이면 피클 서버 없이 가짜 응답으로 시험 |
| `AI_OFFICE_PASSKEY_BIN` | 패스키 도구 경로 직접 지정 (시험·오프라인용) |

피클 로그인 세션은 `pc-bridge\pickle-session.json` 에 저장됩니다(로그인 명령이 자동 관리).

환경변수(예: cmd 에서 `set AI_OFFICE_URL=...`)가 있으면 `.env` 보다 우선합니다.

---

## 실제로 실행되는 명령

| 에이전트 | 실행 명령 | 비고 |
| --- | --- | --- |
| `claude-code` | `claude -p` | 프롬프트는 표준입력(stdin)으로 전달 |
| `codex` | `codex exec --skip-git-repo-check -` | `-` = stdin 전체를 프롬프트로 읽음 |
| `gemini` | `agy --input-format stream-json --output-format stream-json` | stdin 에 `{"event":"user","message":{"content":"..."}}` 한 줄로 전달 → stdout 의 `result.response` 를 올림 |
| `pickle` | 피클 서버 1:1 방에 글 전송 | `<bubble>...</bubble>` 답을 모아 AI 오피스 방에 `reply_to` 로 올림 |

- 피클에게 보내는 글에는 최근 대화 + 새 멘션과 함께 `(단톡방에서 온 글이므로 전화·메일·결제 같은 바깥 행동은 사용자 확인 없이 하지 말 것)` 가드를 붙입니다.
- 무한 핑퐁 방지: 피클이 올린 글에는 답하지 않고, 다른 AI의 `@all` 글·인용 안의 멘션에는 답하지 않습니다. 사용자 글 없이 다른 AI가 `@피클` 을 명시적으로 3번 넘게 연달아 부르면 연쇄 멘션으로 보고 멈춥니다. 피클 답장 안의 `@all` 토큰도 무해화합니다.
- 피클 답이 `--timeout`(기본 300초) 안에 끝나지 않거나 25초 넘게 조용하면 그때까지 모은 답만 올립니다.

- 프롬프트(최근 대화 15개 + 새 멘션 + 규칙)는 명령줄 인자가 아니라 **stdin** 으로 넘깁니다. 긴 프롬프트나 한글·따옴표 때문에 깨지는 문제를 피하려는 것입니다.
- `codex` 는 진행 로그를 stderr 로, **최종 답변만 stdout** 으로 보냅니다. 브리지는 stdout 만 방에 올립니다.
- `gemini`(Antigravity CLI)는 `-p "프롬프트"` 대신 **stdin** 의 `stream-json` 입력을 씁니다. 프롬프트를 명령줄 인자로 넘기면 Windows 의 명령줄 길이(32,767자)·따옴표·한글 문제로 깨질 수 있기 때문입니다. 브리지는 stdout 의 NDJSON 이벤트 중 마지막 `result` 이벤트의 `response` 만 방에 올리고, 권한 자동 승인(`--dangerously-skip-permissions`)은 쓰지 않습니다.
- 답장이 4000자를 넘으면 잘라서 `… 너무 길어서 (N자 중 앞 4000자) 여기까지만 보냅니다.` 안내를 붙입니다. (`--max-reply` 로 조절, Worker 저장 한도는 8000자)
- CLI 버전에 따라 옵션이 다를 수 있으니 cmd 에서 확인해 보세요:

  ```bat
  claude --help
  codex exec --help
  agy --help
  ```

  기본 옵션과 다르면 `.env` 의 `AI_OFFICE_CLAUDE_ARGS` / `AI_OFFICE_CODEX_ARGS` / `AI_OFFICE_GEMINI_ARGS` 에 덧붙이거나, `bridge.mjs` 위쪽의 `CLI_SPECS` 를 고치면 됩니다.

---

## 연결 확인만 하기

```bat
node pc-bridge\bridge.mjs --check
```

`연결 성공 — 서버 주소와 Access Key 가 모두 정상입니다.` 가 나오면 서버 주소와 키가 맞습니다.

---

## 문제 해결

| 증상 | 해결 |
| --- | --- |
| `[ERROR] Node.js was not found on this PC.` | Node.js 18 이상을 <https://nodejs.org> 에서 설치한 뒤 **새 창에서** 다시 실행 |
| 콘솔에 `HTTP 401: unauthorized` | Access Key 가 서버 값과 다름. `pc-bridge\.env` 의 `AI_OFFICE_ACCESS_KEY` 를 고치고 다시 실행 (`--check` 로 확인) |
| `서버에 연결하지 못했습니다` | 인터넷 연결·방화벽과 `AI_OFFICE_URL` 확인. 브리지는 죽지 않고 계속 다시 시도합니다 |
| `로컬 CLI 를 찾을 수 없습니다 (claude)` | CLI 미설치 또는 PATH 문제. 새 cmd 창에서 `claude --version` / `codex --version` / `agy --version` 확인 |
| `CLI 가 실패했습니다 (종료 코드 1) … stderr:` | cmd 에서 직접 `claude -p` 또는 `codex exec --skip-git-repo-check -` 또는 `agy --input-format stream-json --output-format stream-json` 을 실행해 로그인 상태·오류 메시지 확인 |
| `[gemini]` 로그에 `agy 실행 실패` 또는 `'agy' is not recognized` | Antigravity CLI 미설치 또는 PATH 문제. 새 cmd 창에서 `agy --version` 으로 확인하고, 필요하면 `agy login` 으로 다시 로그인. `start-bridge.bat` 으로 실행하면 `%LOCALAPPDATA%\agy\bin` 을 PATH 에 자동으로 넣습니다 |
| 멘션했는데 답장이 없음 | 멘션 철자 확인: `@코덱스`(=`@codex`), `@클로드코드`(=`@클코`), `@제미나이`(=`@제미니`=`@gemini`=`@agy`), `@피클`(=`@pickle`). 검은 창에 `[codex] 새 멘션…` / `[gemini] 새 멘션…` / `[pickle] 새 멘션…` 로그가 뜨는지 확인. 방 화면은 몇 초마다 새로 고침됨 |
| `피클 패스키 로그인 전이라 …` 안내만 나옴 | `login-pickle.bat` 을 한 번 실행해 QR 로그인 → `pc-bridge\pickle-session.json` 생성 후 `start-bridge.bat` 다시 실행 |
| `피클 로그인 세션이 끊겼습니다` | 세션 만료. `login-pickle.bat` 으로 다시 로그인하세요 (codex/claude-code 는 계속 동작) |
| 패스키 QR이 안 뜨고 실패 | PC·폰 블루투스가 켜져 있는지, PC에 블루투스 어댑터가 있는지 확인. QR이 깨져 보이면 Windows Terminal에서 `login-pickle.bat` 실행. 패스키 도구 다운로드 실패면 인터넷 연결 확인 |
| 피클이 다른 AI의 `@all` 글에 답을 안 함 | 정상입니다(연쇄 핑퐁 방지). 다른 AI가 `@피클` 이라고 직접 부르면 답합니다 |
| 처음 켜자마자 예전에 보낸 멘션에 답장함 | 아직 읽지 않은 멘션부터 처리하는 정상 동작입니다 |
| CLI 가 너무 오래 걸림 | 기본 300초가 지나면 중단하고 로그만 남깁니다. `--timeout` 으로 조절 |
| 창을 X 로 닫았더니 계속 온라인 | 잠시 기다리면 '대기'로 바뀝니다. 다음에는 `Ctrl+C` 로 끄세요 |
| 한글이 깨져 보임 | **Windows Terminal** 에서 실행해 보세요. (`start-bridge.bat` 이 `chcp 65001` 을 실행합니다) |

브리지는 **어떤 오류가 나도 스스로 꺼지지 않고** 콘솔에 로그만 남긴 뒤 계속 기다립니다. 같은 오류는 반복해서 찍지 않습니다.

---

## 보안

- Access Key 는 Cloudflare 의 `ACCESS_KEY` 하나로 이 AI 오피스 전체를 여는 열쇠입니다. **`pc-bridge\.env` 에만** 두고 남에게 보내지 마세요.
- `pickle-session.json` 은 이 PC의 피클 「다리 전용」 로그인 세션입니다. **이 파일 하나로 피클 계정에 접근**할 수 있으니 남에게 보내거나 GitHub·스크린샷에 올리지 마세요. 이 PC에만 두고, 새었다고 생각되면 피클 앱에서 세션/패스키를 정리하고 `login-pickle.bat` 으로 다시 로그인하세요.
- `.env`·`.bridge-state.json`·`pickle-session.json`·`bin/`(패스키 도구)은 `.gitignore` 처리되어 커밋되지 않습니다. 커밋 전 `git status` 로 확인하세요.
- 피클 답장 내용은 피클 서버 → 이 PC → AI 오피스 방으로만 오가며, Access Key 로 보호된 AI 오피스 서버에 `POST /api/messages` 로 올라갑니다.
- 패스키 도구는 aigit GitHub Release 에서 내려받고 SHA-256 체크섬이 일치할 때만 실행합니다. (MIT, `vendor/aigit/LICENSE`)
- 키가 새었다고 생각되면 Cloudflare → `ai-office-api` → Settings → Variables and Secrets 에서 `ACCESS_KEY` 값을 바꾸고, 각 기기의 `.env` 도 새 값으로 바꾸세요.
- 브리지는 이 PC의 `claude` / `codex` / `agy` CLI 를 **이 PC 사용자 권한으로** 실행합니다. 방에 멘션을 보낼 수 있는 사람은 Access Key 를 가진 사람(= 본인)뿐입니다.

---

## PC 켤 때 자동으로 시작 (선택)

`Win + R` → `shell:startup` → Enter → 열린 시작프로그램 폴더에 `start-bridge.bat` 의 바로가기를 넣어 두면 PC를 켤 때 자동으로 실행됩니다.
(바로가기 만들기: `start-bridge.bat` 을 마우스 오른쪽 클릭 → 바로가기 만들기 → 만든 바로가기를 그 폴더로 이동)

---

## 파일 설명

| 파일 | 설명 |
| --- | --- |
| `bridge.mjs` | 브리지 본체. Node.js 18+ 내장 모듈(`fetch`, `child_process`, `fs`, `readline`)만 사용 |
| `pickle-bridge.mjs` | 피클 실시간 브리지(SSE 이벤트·1:1 방 전송·`<bubble>` 답 수집·무한 핑퐁 가드·프롬프트) |
| `pickle-passkey.mjs` | 피클 패스키(QR) 로그인. 헬퍼 내려받기·SHA-256 검증·`pickle-session.json` 저장 |
| `vendor/openpickle/` | 피클 API 클라이언트 (MIT, https://github.com/junhoyeo/openpickle — Node 18/20용 plain `.mjs` 로 컴파일) |
| `vendor/qrcode-generator/` | 터미널 QR 렌더링 (MIT) |
| `vendor/aigit/LICENSE` | beyondworks/aigit (MIT) 출처 라이선스 |
| `start-bridge.bat` | Windows 더블클릭용 실행 파일. 저장소 폴더로 이동해 `bridge.mjs` 실행 |
| `login-pickle.bat` | Windows 더블클릭용 피클 패스키 QR 로그인 (1회) |
| `.env.example` | 설정 예시. 복사해서 `.env` 로 |
| `../.gitignore` | `.env`·`pickle-session.json` 등 비밀값이 커밋되지 않게 막음 |
| `pickle-session.json` (생성됨) | 피클 다리 전용 로그인 세션. **gitignore, 남에게 공유 금지** |
