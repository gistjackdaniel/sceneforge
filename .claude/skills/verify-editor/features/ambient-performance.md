# 대기 연기

사용자는 Subjects 서랍에서 사람 배우를 골라 `Alive when undirected`를 켠다. 그 배우는 모션 구간도, 몸을 가진 적용 take도 없는 프레임마다 숨 쉬고, 체중을 옮기고, 주위를 둘러본다. 끄면 그 프레임에서 예전처럼 리그 자세로 멈춰 선다. `Ambient energy`가 크기를 정한다. 조건 수출은 사람마다 프레임별 `direction`(`directed`, `ambient`, `still`)을 매니페스트에 남긴다.

## Sub-features

- `toggle`: 사람 배우를 고르면 레이블 왼쪽에 `Alive when undirected` 체크박스가 한 줄로 보인다. 켜면 배우에 `{version: 1, seed, energy: 0.5, gaze: "auto"}`가 저장된다. 시드는 배우의 instance id(없으면 subject id)에서 나온다(`defaultAmbient`). 끄면 지워지고, 화면은 켜기 전과 바이트까지 같다.
- `idle-clips`: 켜면 대기 클립 `/motions/eval-wave.json`, `/motions/eval-bow.json`을 페이지당 한 번 받는다. 받기 전에는 `Scene output`의 `Export video conditions`가 꺼져 있다. 받기에 실패하면 서랍 문구가 "대기 모션을 불러오지 못했습니다."가 되고, 체크박스를 껐다 켤 때까지 다시 받지 않는다.
- `energy`: `Ambient energy`는 0–1, 0.05 단위다. 화살표 키 한 번이 명령 하나라서 `Undo`가 한 칸씩 되돌린다.
- `persist`: 체크와 energy가 리로드 뒤에도 남는다.
- `direction`: 매니페스트 `cameras[].people[].direction`은 대기 연기가 채운 프레임이면 `ambient`, 모션 구간이나 적용 take가 있으면 `directed`, 둘 다 아니면 `still`이다. 얼굴만 있는 take는 몸을 대기 연기에 맡긴다. 한 배우를 켜도 다른 배우의 방향은 그대로다.
- `eval-variants`: `eval-amb-still`은 `eval-e-move`에서 B의 모션을 뺀 샷이다(B는 모든 프레임 `still`). `eval-amb-alive`는 같은 샷에 B의 대기 연기(시드 1, energy 0.5)를 켠 샷이다(B는 모든 프레임 `ambient`).

## How to get to it (user POV)

- 작업 영역에서 `Scene`을 누르고 샷을 고른다. 화면으로 보려면 `샷 카메라`를 켠다.
- 왼쪽 도구 막대의 `Subjects`를 열고 배우(예: `B`)를 누른다. `Alive when undirected`를 켜고 `Ambient energy`를 옮긴다.
- 수출은 `Scene output` → `Video model` → `Export video conditions`다.

## Driving it with drive.mjs

Preconditions:

- `doctor`가 `worthDriving: true`.
- 실제 번들까지 보려면 `VERIFY_EDITOR_EXPORT=1 VERIFY_EDITOR_GPU=1`. GPU 사정은 [camera-handheld](./camera-handheld.md)의 Gotchas와 같다.

- **여정.** `node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-editor/journeys/ambient-performance.mjs --feature ambient-performance`. SwiftShader로 106 s 걸렸다(2026-12-18). `eval-amb-still`에서 B를 고르고 켠 뒤, 수출 버튼, 16·80프레임 화면, energy, `Undo`, 끄기, 리로드, 매니페스트 방향을 차례로 본다. 끝으로 `eval-amb-alive`를 연다.
- **증거.** `verification.json`이 판정이다. `storedAmbient`의 시드가 `instanceId`로 계산한 `defaultAmbient` 시드와 같다(`instanceId`는 subject id `inst_fixture_actor_b`와 다르다). `idleRequestsHeld`에 클립 둘, `exportEnabledWhileIdleLoads: false`, `exportEnabledAfterIdleLoads: true`. `frame16Changed`, `frame80Changed`, `aliveFramesDiffer`, `offMatchesStill`이 `true`다. energy는 화살표 여섯 번에 0.8, `Undo` 뒤 0.75, 리로드 뒤 0.75다. `directionsStill`은 B가 81프레임 모두 `still`, `directionsAlive`는 B가 81프레임 모두 `ambient`이고 A는 두 경우 모두 `directed` 81이다(`othersUnchanged: true`). `evalAmbAlive`는 체크 켜짐, energy 0.5, B 모두 `ambient`다. `directions-by-code-path.json`은 프레임별 방향이다.
- **화면.** `still-frame-80.png`의 B는 팔을 벌린 리그 자세이고 `alive-frame-80.png`의 B는 팔을 내리고 서 있다. `off-frame-80.png`는 `still-frame-80.png`와 같다. `export-waiting-for-idle.png`는 꺼진 `Export video conditions`, `export-ready.png`는 켜진 버튼이다. `drawer-off.png`, `drawer-on.png`, `after-reload.png`, `drawer-eval-amb-alive.png`를 연다.
- **매니페스트 방향.** 기본은 수출하지 않고, `ConditionExport`가 부르는 대로 저장된 샷의 stage(`actorStage`, 대기 클립 포함)에 `actorDirection`을 불러 얻는다. 이 경로는 실제 수출과 같다. 2026-12-18 D3D11 번들 4개(`.local/handheld-ambient/bundles/`, h3-ref2va 192프레임)를 각 번들의 `scene.json`에서 다시 계산하면 방향 1536개가 모두 같다.
- **수출.** `VERIFY_EDITOR_EXPORT=1`이면 Wan2.1 VACE 번들을 내려받아 `manifest.json`을 따로 저장하고, `people[].direction`이 코드 경로와 프레임마다 같은지 본다.

## Gotchas

- 여정은 `page.route`로 대기 클립 요청을 붙잡아 수출 버튼이 꺼진 순간을 찍고, 곧 그 요청을 그대로 서버로 보낸다. 응답은 서버의 실제 파일이다.
- `eval-e-move` 계열에서 A의 모션 파일도 `/motions/eval-wave.json`이다. 대기 클립을 붙잡는 route는 샷이 준비된 뒤에 건다. 먼저 걸면 A의 모션도 멈춘다.
- 대기 클립을 받는 중이거나 받기에 실패하면 대기 연기를 켠 샷은 수출할 수 없다. 버튼이 꺼진 채면 서랍 문구와 `server.log`를 본다.
- SwiftShader 수출은 조건 프레임 하나에 약 15 s다(2026-12-18). 기본 실행은 수출하지 않는다. 수출 중 다른 세션의 파일 저장으로 페이지가 리로드되면 여정은 "The page reloaded during the export"로 끝난다. 스크래치 실행 `runs/20261217T175905/ambient-layer`는 이 리로드 때문에 30분을 기다린 뒤 실패했다.
- 캔버스 비교 스크린샷은 서랍과 리그 경고를 `visibility: hidden`으로 감추고 찍는다.
