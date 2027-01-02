# 연기 take

사용자는 웹캠 앞에서 연기해 한 배우의 샷 구간 하나를 take로 남긴다. 카운트다운 뒤 샷이 구간 처음부터 재생되고, 그동안 웹캠 영상, 표정, 상체 몸이 샷 시계에 함께 저장된다. 저장된 take는 바로 적용돼 미리보기 리그와 조건 수출의 배우를 움직인다. 같은 구간에 take를 여럿 남기고 하나를 고른다. 리로드 뒤에도 take와 영상이 남는다.

## Sub-features

- `take-record`: `연기 시작 프레임`, `연기 끝 프레임 미포함`을 정하고 `연기 녹화`를 누르면 `녹화 카운트다운`이 3에서 내려가고 샷이 재생된다. 구간 끝에서 저장되고 상태 줄에 "연기 take를 저장하고 적용했습니다"가 뜬다.
- `take-pick`: `연기 take 목록`의 `Take N 적용` 버튼이 그 take를 적용하고 겹치는 take를 푼다. 적용된 버튼은 `aria-pressed="true"`다. 다시 누르면 풀려 샷의 모션으로 돌아간다.
- `take-playback`: 적용된 take의 구간 안에서 배우의 상체가 take를 따르고, 구간 밖과 하체는 샷의 Kimodo 모션 그대로다. `Take N 웹캠 영상`이 샷 시계에 맞춰 재생된다.
- `take-export`: 조건 수출의 매니페스트 `cameras[].people`이 take를 따른다.
- `take-persist`: 리로드 뒤 take 목록, 적용 상태, 영상이 남는다.

## How to get to it (user POV)

- Scene 워크스페이스에서 샷을 고르고 `샷 편집`을 연다. `모션 액터`에서 배우를 고른다.
- `웹캠 표정 켜기`를 누르고 상태 줄이 "상체 동작을 적용 중입니다"가 될 때까지 기다린다. `상체도 웹캠으로 움직이기`는 기본으로 켜져 있다.
- 구간을 정하고 `연기 녹화`를 누른다. 녹화가 끝나면 `웹캠 끄기`를 누른다. 웹캠이 켜져 있는 동안은 라이브 상체가 take보다 앞선다.

## Driving it with drive.mjs

Preconditions:

- `doctor`가 `worthDriving: true`. 사진 배우 샷(`eval-e-move` 등 평가 샷)을 쓴다. Phase 1 데모 샷의 만화 배우는 뼈 이름이 SOMA가 아니라서 매니페스트에 팔 점이 없다.
- `VERIFY_EDITOR_FAKE_CAMERA`에 사람이 나오는 Y4M을 준다. `drive.mjs`가 Chrome 가짜 카메라와 가짜 마이크로 연다. 저장소에는 사람이 연기한 영상이 없다. `artifacts/takes/sources.json`의 Pexels 클립을 ffmpeg로 바꿔 쓴다(`-vf scale=640:360,fps=24 -pix_fmt yuv420p`). 영상과 얼굴이 보이는 프레임은 커밋하지 않는다.
- `VERIFY_EDITOR_POSE_MODEL`, `VERIFY_EDITOR_FACE_MODEL`에 MediaPipe 모델 파일을 준다(이 머신은 `.local/face/pose_landmarker_lite.task`, `.local/face/face_landmarker.task`).

- **여정.** `node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-editor/journeys/performance-take.mjs --feature performance-take`. `eval-e-move`의 배우 A에 24–56 프레임 take를 두 번 녹화하고 Take 1을 고른 뒤 리로드한다. 앞뒤로 Wan2.1 VACE 조건 번들을 SwiftShader로 수출해 비교한다. `VERIFY_EDITOR_EXPORT=0`이면 수출을 건너뛴다.
- **증거.** `verification.json`의 `people`이 판정이다. 구간 밖 관절 변화 0, 구간 안 하체 변화 0, 구간 안 팔 변화가 있고, 매니페스트의 팔꿈치 각도가 take의 회전으로 계산한 각도와 맞는다(`elbowAngleLargestErrorDegrees`). `takes-after-reload.json`은 리로드 뒤 localStorage에서 읽은 take 그대로다. `viewportChangedPixels`는 구간 밖 0, 구간 안 양수다. 화면은 `baseline-inside.png`, `take-inside.png`, `after-reload-panel.png`다.

## Gotchas

- SwiftShader는 초당 몇 프레임만 그려서 재생 중 샷 프레임을 건너뛴다. 녹화기는 도달한 프레임만 표본하고 그 사이를 보간한다. 건너뛴 프레임은 몸을 놓친 프레임으로 세지 않는다.
- 웹캠 상태 줄이 "표정 추적 모델을 불러오지 못했습니다"면 `server.log`에서 "outside of Vite serving allow list"를 찾는다. node_modules를 링크한 worktree에서 생기며 `serve.mjs`가 링크의 실제 경로를 허용한다.
- 카운트다운은 메인 스레드 타이머라서 SwiftShader에서는 3초보다 길다. take의 `video.preRollMs`가 실제 길이를 적는다.
