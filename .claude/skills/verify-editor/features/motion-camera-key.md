# Motion 카메라 키

사용자는 Motion 탭에서 같은 샷의 뷰포트를 카메라처럼 날려 원하는 프레임에 카메라 키를 찍는다. Scene 탭으로 돌아와도 같은 샷, 같은 프레임, 같은 뷰포트 캔버스가 유지되고, 액터와 배경은 바뀌지 않는다.

## Sub-features

- `motion-tab`: `Motion` 탭으로 바꾸면 `샷 편집` 패널이 숨고 `Camera view` 버튼이 나온다. 샷 선택은 그대로다.
- `fly`: 캔버스를 누른 뒤 `W`를 누르고 있으면 카메라가 앞으로 이동한다.
- `key`: `K`를 누르면 현재 프레임에 카메라 키가 저장된다.
- `shared-viewport`: 탭을 오가도 캔버스 요소가 다시 만들어지지 않고 프레임 슬라이더 값이 유지된다.

## How to get to it (user POV)

- 작업 영역 위 `Workspace mode`에서 `Motion`을 누른다.
- 3D 캔버스를 클릭해 포커스를 준 뒤 `W`, `A`, `S`, `D`로 날고 `K`로 키를 찍는다.
- `Scene`을 눌러 돌아온다.

## Driving it with drive.mjs

Preconditions:

- `doctor`가 `worthDriving: true`.
- 데모 샷이 열린 상태다(`shot()`).

- **매핑된 여정.** `node .claude/skills/verify-editor/scripts/drive.mjs feature motion-camera-key`. `verify-phase1.mjs` 전체를 돌리며, 후반부가 이 기능이다. `verification.json`에 `motionCameraKeyOnSameShot: 45`, `sharedViewport: true`가 있고 `motion-workspace.png`가 남는다.
- **키 확인.** 같은 폴더의 `scene-camera-before.json`과 `scene-camera-after.json`을 비교한다. `camera.take.keys`에 `frame: 45` 키가 새로 있고 위치가 첫 키와 다르다. `actorA`, `actorB`, `background`는 같다.
- **ad-hoc 여정.** 탭 전환만 빠르게 확인할 때:
  ```js
  export default async ({ stage, shot, capture }) => {
    await shot();
    await stage.getByRole("group", { name: "Workspace mode" }).getByRole("button", { name: "Motion", exact: true }).click();
    await stage.getByRole("button", { name: "Camera view" }).waitFor();
    await capture("motion-workspace", stage);
  };
  ```
  `drive.mjs journey <file> --feature motion-camera-key`. `passed: true`이고 `motion-workspace.png`가 남는다.

## Gotchas

- `W`를 누른 채로 rAF 세 번을 기다린 뒤 뗀다. SwiftShader에서는 프레임이 느려서 고정 시간 대기로는 이동량이 흔들린다.
- 키 저장은 localStorage 쓰기로 확인한다(`sceneforge-editor-state-v3`의 선택된 테이크 `keys`). 화면만 보고 저장됐다고 판단하지 않는다.
- 텍스트 입력에 포커스가 있으면 `K`, `W`가 글자로 들어간다. 먼저 캔버스를 클릭한다.
