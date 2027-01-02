---
name: verify-editor
description: SceneForge 에디터(apps/editor, 브라우저 웹 UI)를 검증 전용 서버로 띄우고 Playwright로 사용자처럼 조작해 변경이 실제로 동작함을 스크린샷·내보낸 JSON·다운로드 파일로 증명한다. 에디터 UI, 샷 편집, Motion 카메라 키, 휴대폰 촬영 페어링, 사진 액터, Kimodo 모션을 바꾼 뒤 "됐다"고 말하기 전에 쓴다.
---

# SceneForge 에디터 검증

사용자가 만지는 표면은 `apps/editor`의 웹 에디터다. Vite dev 서버가 React 앱과 서버 API(휴대폰 페어링, 사진 액터, Kimodo)를 함께 띄운다. 휴대폰 페이지 `mobile-camera.html`은 [phone-camera-take](features/phone-camera-take.md) 여정 안에서 모바일 컨텍스트로 몬다. Electron 셸(`apps/editor/electron/`)과 iOS 앱(`apps/ios/`)은 이 스킬로 몰 수 없다. iOS 앱은 Mac의 Xcode에서만 검증된다.

모든 명령은 저장소 루트(`C:\Users\juhyeong\sceneforge`)에서 실행한다.

## 준비 (한 번)

- `apps/editor/node_modules`가 없으면 `npm ci --prefix apps/editor`.
- Playwright: `.local/phase2-tools/package`에 `playwright-core@1.65.1`이 풀려 있어야 한다. 없으면:
  ```
  npm pack playwright-core@1.65.1 --pack-destination .local/phase2-tools
  tar -xzf .local/phase2-tools/playwright-core-1.65.1.tgz -C .local/phase2-tools
  ```
  다른 위치를 쓰면 `PLAYWRIGHT_MODULE`에 그 폴더를 준다.
- 브라우저: 시스템 Chrome(`C:\Program Files\Google\Chrome\Application\chrome.exe`). 다른 경로면 `CHROME_PATH`.

## Launch

```
node .claude/skills/verify-editor/scripts/serve.mjs start --port 4180
```

현재 체크아웃(커밋 안 된 변경 포함)으로 Vite 서버를 하나 더 띄운다. 포트는 기본 4180이고, 의존성 캐시는 `apps/editor/node_modules/.vite-verify-editor`를 따로 쓴다. 출력에 `{"ready":true,"origin":"http://localhost:4180",...}`가 나오면 준비된 것이다. 이때 서버는 식별 엔드포인트 `/__verify-editor`로 자기 PID를 답하고, 에디터 진입 모듈 `/src/main.tsx`의 컴파일까지 끝난 상태다. 로그는 `.local/verify-editor/server.log`에 쌓인다.

데이터 디렉터리는 없다. 프로젝트 상태는 브라우저 localStorage(`sceneforge-editor-state-v3`)에 있고, 각 여정은 새 브라우저 컨텍스트로 시작하므로 매번 빈 저장소와 데모 프로젝트에서 출발한다.

포트 4173은 사용자와 다른 세션이 쓰는 공유 dev 서버다. 절대 몰지 말고, 끄지도 말고, 그 포트로 증거를 남기지 않는다.

## Doctor

```
node .claude/skills/verify-editor/scripts/serve.mjs doctor
```

읽기만 한다. `worthDriving: true`일 때만 몬다. 무엇을 확인하는지와, 어떤 값이 나오면 무엇을 할지:

| 필드 | 뜻 | 실패하면 |
|---|---|---|
| `processAlive`, `portOwnedByThisRun` | 이 실행이 띄운 프로세스가 살아 있고 그 포트를 소유한다 | `stop` 후 `start` |
| `editorHtml`, `phonePairingRoute` | 에디터 HTML과 서버 플러그인(휴대폰 페어링 라우트가 무인증 요청에 404)이 살아 있다 | `server.log` 확인 |
| `commitMatchesServer` | 서버를 띄운 뒤 HEAD가 바뀌지 않았다 | 브랜치를 옮겼다면 재시작 |
| `photoAvatarBackend` | Pixal3D 전신 복원 서버 설정이 있다(정보용) | 전신 사진 액터만 막힌다 |
| `playwrightModule`, `chrome` | 하네스 도구가 있다 | 위의 준비 절차 |

## Drive

기능 맵 [features/README.md](features/README.md)를 먼저 읽고, 해당 기능 파일을 레시피로 쓴다. 두 가지 방법으로 몬다.

**1. 매핑된 기능 여정**: 저장소의 `apps/editor/scripts/verify-*.mjs`를 검증 서버와 증거 폴더에 묶어 실행한다.

```
node .claude/skills/verify-editor/scripts/drive.mjs feature <id> [스크립트 플래그]
```

`<id>`는 `shot-editing`, `motion-camera-key`, `phone-camera-take`, `photo-actor`, `kimodo-motion` 중 하나다. 이 스크립트들을 직접 `node`로 돌리지 않는다. 직접 돌리면 기본 증거 폴더가 git이 추적하는 `artifacts/phase1`, `artifacts/photo-actor`라서 커밋된 증거를 덮어쓴다.

**2. 새 변경을 위한 ad-hoc 여정**: 매핑된 여정이 바뀐 동작을 다루지 않을 때 쓴다. 스크래치 폴더에 아래 형태의 모듈을 쓰고 실행한다.

```js
// journey.mjs
export default async ({ page, stage, origin, evidence, assert, shot, capture }) => {
  await shot();                       // 데모 샷 shot-phase1-edit-review를 열고 data-ready까지 기다린다
  await stage.getByRole("button", { name: "B 인사하기" }).click();
  await page.locator(".production-checks li[data-pass='true']").last().waitFor({ timeout: 20_000 });
  await capture("after-wave", stage); // evidence/after-wave.png
};
```

```
node .claude/skills/verify-editor/scripts/drive.mjs journey <journey.mjs 경로> --feature <id>
```

실행기는 SwiftShader 플래그로 Chrome을 띄운다. `VERIFY_EDITOR_GPU=1`을 주면 D3D11로 로컬 GPU에서 WebGL을 그린다. 조건 번들 수출처럼 렌더가 많은 여정은 GPU로 몬다. `run.json`의 `webgl`에 어느 쪽으로 몰았는지 남는다. `VERIFY_EDITOR_FAKE_CAMERA=<Y4M>`을 주면 Chrome이 그 영상을 웹캠으로, 시험음을 마이크로 쓴다. 실패하면 `failure.png`를 남기고, 페이지 예외(`pageerror`)가 하나라도 있으면 실패로 본다.

안정 핸들(접근성 이름은 UI 문자열 그대로, 한국어 포함):

| 무엇 | 핸들 |
|---|---|
| 작업 영역 | `getByRole("region", { name: "Scene workspace" })` |
| Scene / Motion 탭 | `getByRole("group", { name: "Workspace mode" })` 안의 버튼 `Scene`, `Motion` |
| 샷 선택 | `getByRole("combobox", { name: "샷 선택" })`, 데모 샷 값 `shot-phase1-edit-review` |
| 샷 편집 패널 | `getByRole("complementary", { name: "샷 편집" })` |
| 3D 뷰포트 캔버스 | `getByLabel("편집 가능한 3D 샷", { exact: true })` |
| 준비 완료 | `.production-controls[data-ready='true']` |
| 프레임 | `getByRole("slider", { name: "샷 프레임" })`, 표시 `"<n> / 119f"` |
| 상태 덤프 | 버튼 `검증 상태 내보내기`를 누르면 샷 상태 JSON이 다운로드된다 |
| 실행 취소 | 버튼 `Undo`, `Redo`(상단 바) |
| 모션 버전 | `getByRole("combobox", { name: "샷 모션 버전" })` |

## Evidence

증거는 `.local/verify-editor/runs/<run>/<feature>/`에 남는다. `<run>`은 `VERIFY_EDITOR_RUN` 환경 변수이고, 없으면 시작 시각(UTC)이다. 폴더마다 `run.json`(명령, 플래그, origin, 종료 코드, 소요 시간)이 생기고, 기능 여정은 `verification.json`과 스크린샷, 다운로드한 JSON·tar를 함께 남긴다. `.local/`은 git이 무시하는 폴더다.

증명 기준:

- 실제 사용자 경로를 몬다. 내부 setter, 테스트 전용 엔드포인트, localStorage 직접 수정으로 상태를 만들지 않는다. 기존 여정이 localStorage를 고치는 것은 "예전 저장 형식 복원"을 재현하려는 의도된 단계뿐이다.
- 동작과 그 결과 상태를 함께 잡는다. 전후 스크린샷과 `검증 상태 내보내기` JSON의 차이로 보인다.
- 보이는 것과 함께 부수 효과를 확인한다. 다운로드 파일 바이트, 리로드 뒤 복원, 서버 API 응답 코드가 그것이다.
- mock은 실제 경계가 이미 외부 시스템을 막는 곳에만 쓴다. 휴대폰의 WebXR, 카메라, ARKit은 브라우저나 기기 경계라서 시뮬레이션한다. 그 밖의 앱 로직은 진짜로 돈다.
- 몰지 못한 경로는 몬 것으로 보고하지 않는다. 시도한 명령과 충족하지 못한 전제를 그대로 적는다.
- 스크린샷은 최종 보고 전에 직접 열어 본다. 통과한 assert만으로 화면이 맞다고 가정하지 않는다.

## Cleanup

```
node .claude/skills/verify-editor/scripts/serve.mjs stop
```

`server.json`에 기록된, 이 실행이 띄운 PID의 프로세스 트리만 끝낸다(Windows는 `taskkill /T`). 프로세스 이름으로 죽이지 않는다. `.local/verify-editor/runs/`의 증거는 남는다. 의존성 캐시 `apps/editor/node_modules/.vite-verify-editor`는 다음 실행을 빠르게 하려고 남긴다. 실패한 시도 뒤에도 매번 `stop`을 실행한다.

## Helpers

| 스크립트 | 호출 |
|---|---|
| `scripts/serve.mjs` | `start [--port N]`, `doctor`, `stop` |
| `scripts/drive.mjs` | `feature <id> [플래그]`, `journey <file> --feature <id>` |

## Gotchas

- `apps/editor/server/*.ts`와 `vite.config.ts`는 Vite 설정 의존성이다. 이 파일들을 저장하면 공유 4173 서버뿐 아니라 검증 서버도 재시작되고, 진행 중인 여정의 페이지가 리로드된다. 다른 세션이 이 파일들을 고치는 중이면 별도 git worktree에서 `npm ci --prefix apps/editor` 후 이 스킬을 실행한다.
- 서버 재시작은 진행 중인 휴대폰 페어링(`pairs` 메모리)을 모두 잃는다. 페어링 여정 도중 서버 파일을 저장하지 않는다.
- 여정이 도는 동안 `apps/editor/src`의 모듈을 저장하면 HMR이 실패하고 페이지가 통째로 리로드된다(`useEditorStore` export 때문에 Fast Refresh가 안 된다). 진행 중인 수출이나 다운로드 대기는 끝나지 않는다. 여정을 돌리는 동안에는 `src`를 고치지 않는다.
- Vite는 서버를 시작할 때 `apps/editor/public`의 파일 목록을 만든다. 서버가 뜬 뒤 넣은 메시나 모션은 404가 아니라 `index.html`(200, `text/html`)로 응답하고, 배우는 바닥의 흰 원판만 남는다. `public`에 파일을 더했으면 `stop` 후 `start`한다.
- 사진 액터와 Kimodo 작업의 `busy` 잠금은 서버 프로세스마다 따로 있다. 4173과 4180이 같은 GPU와 WSL에서 Pixal3D를 동시에 돌릴 수 있으므로, 사용자가 4173에서 생성 중이면 기다린다.
- SwiftShader 소프트웨어 WebGL은 초당 몇 프레임만 그린다. 카메라 감쇠나 애니메이션은 고정 대기 대신 화면 변화가 멈출 때까지 기다린다(`verify-photo-actor.mjs`의 `settle` 참고).
- 뷰포트 위의 "리깅되지 않은 본 …" 경고는 캔버스가 아닌 DOM 텍스트다. 렌더 결과만 비교할 때는 `.viewport-rig-warnings`를 숨기고 찍는다.
- PowerShell 5.1의 `Get-Content`는 UTF-8 한국어를 깨뜨린다. 셀렉터를 복사할 때는 파일을 Read 도구나 `-Encoding UTF8`로 읽는다.
