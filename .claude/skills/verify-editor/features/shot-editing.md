# 샷 편집

사용자는 Scene 워크스페이스에서 샷을 고르고, 액터 B의 동작을 바꾸고, 모션 버전을 오가고, 되돌리고, 리로드해도 같은 샷 상태를 다시 본다. 바꾸지 않은 카메라, 배경, 액터 A는 그대로 남아야 한다.

## Sub-features

- `shot-open`: 샷 선택 콤보박스로 데모 샷을 열고 뷰포트가 준비된다.
- `motion-edit`: `B 인사하기`가 새 모션 버전을 만들고 4개 검사가 통과한다. 액터 B만 바뀐다.
- `revisions`: `샷 모션 버전`, `Undo`, `Redo`로 이전·다음 버전을 오간다.
- `persistence`: 리로드 뒤 같은 버전과 같은 상태 JSON이 복원된다. 예전 저장 형식(독립 샷)도 복원된다.
- `exports`: `검증 상태 내보내기`와 `생성 조건 내보내기`가 JSON을 다운로드한다.
- `background-swap`: `3D 배경 가져오기`로 GLB를 올리면 `배경 버전`이 늘고, 이전 버전으로 되돌릴 수 있다(`--extended`).
- `webcam-expression`: `웹캠 표정 켜기`가 액터 얼굴에 표정을 적용한다(가짜 카메라 필요).

## How to get to it (user POV)

- 작업 영역 위 `Scene` 탭을 누르고 `샷 선택`에서 "Phase 1 검증 샷"을 고른다.
- 오른쪽 `샷 편집` 패널의 버튼(`B 손 흔들기`, `B 인사하기`, `웹캠 표정 켜기`, `검증 상태 내보내기`, `생성 조건 내보내기`)을 쓴다.
- 상단 바의 `Undo`, `Redo`를 누르거나, `샷 모션 버전`에서 버전을 고른다.
- `3D 배경 가져오기`를 펼쳐 GLB 파일을 고른다.

## Driving it with drive.mjs

Preconditions:

- `doctor`가 `worthDriving: true`.
- 웹캠 표정까지 몰려면 `SCENEFORGE_FAKE_CAMERA=.local/face/portrait.y4m`과 `SCENEFORGE_FACE_MODEL=.local/face/face_landmarker.task`를 준다.
- `--extended`는 Kimodo 백엔드가 필요하다([kimodo-motion](./kimodo-motion.md)).

- **기본 여정.** `node .claude/skills/verify-editor/scripts/drive.mjs feature shot-editing`. 약 1분 걸리고 종료 코드는 0이다. `verification.json`에 `undo`, `redo`, `revert`, `browserReload`, `standaloneShotRestored`가 모두 `true`이고 `actorBSkeletonChangedAtFrame: 45`가 있다.
- **수정 전후 화면.** 같은 폴더의 `before.png`, `after.png`를 연다. 프레임 45에서 액터 B 자세가 다르고 카메라와 배경은 같다.
- **상태 비교.** `before.json`, `after.json`(검증 상태 내보내기 결과)을 비교한다. `revisionId`가 다르고 `actorA`, `camera`, `background`는 같다.
- **확장 여정.** `drive.mjs feature shot-editing --extended`. Kimodo로 60–105 프레임 구간을 다시 만들고, `color_block_room/mesh.glb`로 배경을 교체한 뒤 되돌린다. `verification.json`에 `generatedPartialMotion`과 `backgroundVersions` 두 해시가 있다.
- **웹캠.** 위 환경 변수를 주고 기본 여정을 실행한다. `webcamTracked: true`이고 `webcam-stage.png`가 남는다.
- **녹화용 프레임.** `--capture`를 붙이면 `video/before-frames`, `video/after-frames`에 32장씩 JPEG가 남는다.

## Gotchas

- 여정은 프레임 표시 `"<n> / 119f"`를 기다린다. 샷 길이를 바꾸는 변경이면 이 assert가 먼저 실패한다. 동작이 깨진 것으로 단정하기 전에 확인한다.
- `--extended`에서 Kimodo가 없으면 `Kimodo 모션 생성 중`이 사라지지 않거나 오류가 뜬다. 그 결과는 실패로 보고하고 원인을 적는다. 기본 여정의 통과로 대신하지 않는다.
- `웹캠 표정 켜기`는 MediaPipe 모델을 storage.googleapis.com에서 받는다. `SCENEFORGE_FACE_MODEL`이 없으면 네트워크가 필요하다.
- 독립 샷 복원 단계는 일부러 localStorage를 예전 형식으로 고친다. 새 여정에서 상태를 만드는 방법으로 따라 하지 않는다.
