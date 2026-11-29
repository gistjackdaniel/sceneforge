# 사진 액터

사용자는 인물 사진 한 장으로 3D 사람을 샷에 추가한다. 얼굴 맞춤(HumanForge 기본 체형에 얼굴 적용)과 전신 복원(Pixal3D, WSL GPU) 중에서 고른다. 추가된 액터는 웹캠 표정과 Kimodo 모션을 받고, 리로드 뒤에도 남는다.

## Sub-features

- `photo-face`: `생성 방식` "사진으로 얼굴 맞춤 · HumanForge"와 `체형`(남성/여성)으로 액터를 만든다.
- `photo-full-body`: `생성 방식` "사진에서 전신 복원 · Pixal3D"로 액터를 만든다. 서버가 연결되지 않았으면 이 옵션이 꺼져 있다.
- `photo-webcam`: 새 액터에 `웹캠 표정 켜기`가 표정을 입히고 `웹캠 끄기`가 원래 얼굴로 되돌린다.
- `photo-kimodo`: 새 액터에 Kimodo 모션이 적용돼 몸이 움직인다.
- `photo-persist`: 리로드 뒤 `모션 액터` 목록에 액터가 남고 저장된 모션을 재생한다.

## How to get to it (user POV)

- Scene 워크스페이스에서 `Add assets`를 누른다. `사진으로 3D 사람 만들기` 영역이 열린다.
- `생성 방식`과 `체형`을 고르고 `인물 사진`에 파일을 넣은 뒤 `3D 사람 추가`를 누른다.
- `샷 편집` 패널의 `모션 액터`에서 새 액터(사진 파일 이름)를 고른다.

## Driving it with drive.mjs

Preconditions:

- `doctor`가 `worthDriving: true`. 전신 복원은 `photoAvatarBackend: true`도 필요하다(WSL 설정은 `apps/editor/scripts/photo_avatar_setup.md`).
- `SCENEFORGE_PHOTO`(정면 인물 사진)와 `SCENEFORGE_FAKE_CAMERA`(Y4M 얼굴 영상)를 준다. 이 머신에는 `.local/face/portrait.jpg`, `.local/face/portrait.y4m`, `.local/photo-actor/nasa-portrait.jpg`, `.local/photo-actor/nasa-face.y4m`이 있고, 저장소 루트에 전신 시험 사진 `mac miller.jpg`가 있다.
- Kimodo 백엔드가 필요하다. 여정 후반이 사진 액터에 Kimodo 모션을 생성한다.
- 선택: `SCENEFORGE_FACE_MODEL=.local/face/face_landmarker.task`, `SCENEFORGE_PHOTO_MODE=face|full-body`(기본 face), `SCENEFORGE_PHOTO_BODY=male|female`(기본 male), `SCENEFORGE_KIMODO_PROMPT`.

- **얼굴 맞춤.** `SCENEFORGE_PHOTO`, `SCENEFORGE_FAKE_CAMERA`, `SCENEFORGE_FACE_MODEL`을 설정하고 `node .claude/skills/verify-editor/scripts/drive.mjs feature photo-actor`를 실행한다. 생성은 최대 3분 걸린다. `verification.json`의 `webcamExpression.changed > 50`, `kimodoMotion.changed > 500`, `persistedAfterReload: true`를 본다.
- **전신 복원.** 위에 `SCENEFORGE_PHOTO_MODE=full-body`와 `SCENEFORGE_PHOTO="mac miller.jpg"`를 더한다. Pixal3D와 CPU 리깅으로 최대 20분 걸린다. `generationSeconds`가 기록된다.
- **화면 증거.** `face-webcam-off.png`, `face-webcam-on.png`, `face-webcam-off-again.png`, `body-before-kimodo.png`, `body-after-kimodo.png`, `body-after-reload.png`를 연다. 다른 액터는 숨기고 새 액터만 프레이밍한 화면이다.

## Gotchas

- 전신 복원이 실패하면 영역에 `alert`가 뜨고 여정이 그 문구로 실패한다. `server.log`의 `[photo avatar] <stage>:` 줄이 어느 단계(Pixal3D, 메시, 리깅)인지 알려 준다.
- 공유 4173 서버가 이미 전신 복원 중이면 두 서버가 같은 GPU를 쓴다. 사용자 작업이 끝날 때까지 기다린다.
- 픽셀 차이 임계값(50, 500)은 SwiftShader 1496×900 캔버스 기준이다. 뷰포트 크기를 바꾸면 다시 맞춘다. 임계값을 낮춰 통과시키지 않는다.
- 메시와 리깅을 고친 변경은 화면만으로 판단하지 않는다. WSL `~/photo-avatar/runs/` 출력에 대한 탐침(arms-up stretch, morph 크기)을 함께 돌린다.
