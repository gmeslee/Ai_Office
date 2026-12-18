# openpickle (vendored)

Pickle API client used by `pickle-bridge.mjs`. From https://github.com/junhoyeo/openpickle (MIT, see LICENSE).

- `src/*.ts` 의 타입스크립트를 plain ESM(`.mjs`)으로 컴파일해 넣었습니다. Node.js 18/20 에서도 별도 로더 없이 동작합니다.
- 동작·요청 경로·헤더는 원본과 같고, `node:crypto` 의 `randomUUID`/`getRandomValues`/`subtle` 를 import 해 전역 `crypto` 가 없는 Node 18 에서도 돌아가게 했습니다.
