# 카메라 손떨림

사용자는 Camera trajectory 서랍의 `Handheld`에서 선택한 카메라 take의 손떨림을 고른다. 키로 만든 take에는 프로파일(Steady, Active, Walk, Run)의 시드 흔들림이 얹힌다. 휴대폰 take는 녹화된 자기 손을 그대로 두거나, 줄이거나, 프로파일로 바꾼다. `Shake gain`이 크기를 정한다(0은 흔들림 없음, 1은 그대로, 2는 두 배). 흔들림은 0프레임에서 0이라 첫 구도는 그대로다. 조건 수출의 매니페스트에는 흔들린 카메라 `cameras[].c2w`와 함께 흔들림을 뺀 `cameras[].intent_c2w`, 층 `camera_handheld`가 실린다.

## Sub-features

- `keyed-profile`: 키 take(수동 키, 프리셋)의 `Handheld` 목록은 `Off`, `Steady`, `Active`, `Walk`, `Run`이다. 프로파일을 고르면 take에 `{kind: "procedural", profile, seed, gain: 1}`이 저장되고 `Shake gain`이 1로 나타난다. 시드는 take id의 32비트 FNV-1a 해시다. 프로파일끼리 바꾸면 시드와 gain이 이어진다. `Off`는 층을 지우고 슬라이더를 감춘다.
- `shake-gain`: `Shake gain`은 0–2, 0.05 단위다. gain 0인 화면은 층이 없는 화면과 바이트까지 같고, 목록은 프로파일 이름을 그대로 보인다.
- `frame-zero`: 0프레임 화면은 층을 켜도 바이트까지 같다.
- `undo-persist`: 층과 gain 변경은 상단 `Undo`로 되돌아가고 리로드 뒤에도 남는다.
- `preset`: `Motion presets & interpolation` → `Camera movement`의 `Handheld`는 새 take(`source: "preset"`)를 만든다. 그 take는 지금 프레임의 intent 자세에 키 하나로 서 있고, 새 take id로 시드한 Active 층을 단다. 이전 take의 층은 그대로다.
- `eval-variants`: `eval-j1-steady`, `eval-j1-active`, `eval-j1-walk`는 `eval-e-move`에 시드 1, gain 1의 프로파일을 얹은 샷이다. 열면 목록이 그 프로파일을 보인다. `eval-j1-none`은 층이 없다.
- `phone-take`: 휴대폰 take는 녹화된 손을 `{kind: "recorded", cutoffHz: 0.5, gain: 1}` 층으로 들고 커밋된다. 목록 끝에 `My hand shake`가 붙고, 처음에는 그것이 골라져 있다. 0.5 Hz 아래의 느린 움직임은 경로(intent)이고, 그 위가 손이다. 휴대폰 take는 `captureId`가 있는 녹화 take다(`handRecorded`). 뷰포트에서 마우스로 녹화한 take는 `captureId`가 없어서 키 take처럼 다룬다(`My hand shake` 없음, `Off`는 층을 지운다).
- `motion-keys`: Motion 작업 공간에서 멈춰 있을 때 뷰포트 카메라는 intent에 선다. `K`로 찍은 키에 그 프레임의 흔들림이 굳지 않는다.
- `manifest`: take에 층이 있으면 매니페스트에 `camera_handheld`(take의 층 그대로)와 프레임마다 `intent_c2w`가 붙는다. 키 take의 intent는 키 경로 그대로다. 녹화 take의 intent는 경로를 층의 cutoff(프로파일이면 0.5 Hz)에서 저역 통과한 것이다. 층이 없는 take의 매니페스트는 예전과 같다.

## How to get to it (user POV)

- 작업 영역에서 `Scene`을 누르고 샷을 고른다. 화면으로 흔들림을 보려면 `샷 카메라`를 켠다.
- 왼쪽 도구 막대의 `Camera trajectory`를 연다. `Handheld`에서 고르고 `Shake gain` 슬라이더를 옮긴다. `샷 프레임` 슬라이더나 `재생`으로 본다.
- 프리셋은 같은 서랍의 `Motion presets & interpolation`을 펼쳐 `Camera movement`에서 `Handheld`를 고른다.
- 수출은 `Scene output` → `Video model` → `Export video conditions`다.

## Driving it with drive.mjs

Preconditions:

- `doctor`가 `worthDriving: true`.
- 실제 번들까지 보려면 `VERIFY_EDITOR_EXPORT=1 VERIFY_EDITOR_GPU=1`. GPU를 다른 작업이 쓰고 있으면 아래 Gotchas를 본다.

- **여정.** `node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-editor/journeys/camera-handheld.mjs --feature camera-handheld`. SwiftShader로 94 s 걸렸다(2026-12-18). `eval-e-move`의 키 take에서 목록과 `Off`를 확인하고 `Active`를 고른 뒤, 0프레임과 64프레임 화면, gain 0, `Undo`, 리로드, 매니페스트 값, `Handheld` 프리셋, `Off`를 차례로 본다. 끝으로 `eval-j1-walk`를 연다. `motion-keys`와 `phone-take`는 몰지 않는다.
- **증거.** `verification.json`이 판정이다. `storedLayer`의 시드가 take id의 FNV-1a이고, `frame0Unchanged`, `frame64Moved`, `gainZeroMatchesOff`가 모두 `true`다. `layerAfterUndo`와 `layerAfterReload`는 `storedLayer`와 같다. `manifestByCodePath`는 Wan2.1 VACE 81프레임 모두에 `intent_c2w`가 있고, 키 take의 intent가 층 없는 경로와 같으며(`intentVersusPathWithoutLayer: 0`), 0프레임 흔들림이 0이고, `largestShake`가 0.1°보다 크다는 기록이다(2026-12-18: 3.63°, 3.2 cm). `presetTake`의 시드는 새 take id의 FNV-1a다. `layerAfterOff: null`, `j1WalkChoice: "walk"`. `manifest-camera-by-code-path.json`은 수출이 쓸 `c2w`와 `intent_c2w`다.
- **화면.** `before-frame-64.png`와 `active-frame-64.png`는 구도가 다르다. `gain-0-frame-64.png`는 `before-frame-64.png`와 같다. `drawer-off.png`, `drawer-active.png`(목록 `Active`, 슬라이더 1), `after-reload.png`, `preset-handheld.png`(상단 `Take 1 · 1 keys`), `eval-j1-walk.png`(목록 `Walk`)를 연다.
- **매니페스트 값.** 기본은 수출하지 않고, `ConditionExport`가 부르는 대로 저장된 샷에 `resolveCameraTakeFrames`를 불러 값을 얻는다. 이 경로는 실제 수출과 같다. 2026-12-18 D3D11 번들 4개(`.local/handheld-ambient/bundles/`의 `eval-j1-walk`, `eval-j1-active`, `eval-amb-still`, `eval-amb-alive`, h3-ref2va 192프레임)를 각 번들의 `scene.json`에서 다시 계산하면 `c2w`와 `intent_c2w`의 차이가 0이고 `camera_handheld`가 같다.
- **수출.** `VERIFY_EDITOR_EXPORT=1`이면 Wan2.1 VACE 번들을 내려받아 `manifest.json`을 따로 저장한다. `camera_handheld`가 저장된 층과 같은지, `intent_c2w`와 `c2w`가 코드 경로와 1e-12 안에서 같은지 본다.
- **휴대폰 take.** 여정이 없다. 실기기로 찍은 take에서 아래를 확인하고, 화면 녹화나 스크린샷을 증거로 받는다.
  - 커밋 직후 목록이 `Off`, `Steady`, `Active`, `Walk`, `Run`, `My hand shake`이고 `My hand shake`가 골라져 있다. `Shake gain`은 1이고 문구는 "Gain scales your hand's shake above 0.5 Hz: 0 steadies the take, 1 keeps it as recorded. The slow sway of your hands stays with the path."다.
  - gain 1의 재생은 녹화 그대로다(정수 프레임에서 층이 없는 경로와 위치·회전이 1e-9 안, vitest `cameraHandheld.test.ts`). 소수 프레임은 intent와 잔차를 선형 보간해서, 기본 보간(linear)에서 0.06 mm, catmull_rom에서 최대 4.3 mm 다르다(리뷰 측정).
  - `Off`를 고르면 `검증 상태 내보내기`의 take에 `{kind: "recorded", cutoffHz: 0.5, gain: 0}`이 남고, 목록은 `Off`, 슬라이더는 0으로 남는다. 화면에서 떨림이 빠지고 느린 흔들림은 남는다.
  - 프로파일을 고르면 문구가 "The profile replaces your hand's shake above 0.5 Hz."로 바뀐다. 녹화된 손 대신 그 프로파일이 0.5 Hz 저역 통과 경로 위에 얹힌다(vitest `cameraHandheld.test.ts`).
  - 조건 번들의 `camera_handheld`가 그 층이고, `intent_c2w`가 있다.
  - 이 변경 전에 찍은 녹화 take는 층이 없다. 목록은 `My hand shake`를 보이지만 매니페스트에는 `intent_c2w`와 `camera_handheld`가 없다.

## Gotchas

- 휴대폰 take는 실기기 페어링이 필요해서 이 여정은 키 take만 몬다. `drive.mjs feature phone-camera-take`의 휴대폰은 시뮬레이션이고 손이 없는 매끈한 경로를 그린다. 그 take도 녹화 층을 달고 커밋되지만, 그 여정은 `Handheld` 목록을 보지 않고, 손을 줄이거나 바꾼 효과는 실제 손이 있어야 보인다.
- SwiftShader는 조건 프레임 하나를 약 15 s에 그린다(2026-12-18, `eval-e-move`, Wan2.1 VACE). 81프레임이면 20분이라 기본 실행은 수출하지 않는다. 측정 기록은 `.local/verify-editor/runs/20261217T195652/export-timing/probe.json`이다.
- ComfyUI가 GPU를 잡고 있으면 `VERIFY_EDITOR_GPU=1` 수출을 미룬다. 2026-12-18에는 ComfyUI가 16.3 GB 중 15.7 GB를 쓰고 있었다. `nvidia-smi`로 먼저 본다.
- 수출 중 다른 세션이 `apps/editor/src`나 서버 파일을 저장하면 페이지가 리로드되고 수출이 사라진다. 여정은 그때 "The page reloaded during the export"로 바로 끝난다. 다시 돌린다.
- 캔버스 비교 스크린샷은 서랍을 `visibility: hidden`으로 감추고 찍는다. 서랍이 캔버스 위에 겹쳐서, 감추지 않으면 0프레임 비교가 서랍 때문에 달라진다.
