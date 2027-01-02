# Kimodo 모션 생성

사용자는 텍스트 지시와 프레임 구간을 적어 선택한 액터의 그 구간만 새 모션으로 바꾼다. 구간 밖의 프레임, 다른 액터, 카메라, 배경은 그대로다. 생성된 클립은 내용 해시로 저장돼 같은 URI로 다시 읽힌다.

## Sub-features

- `kimodo-ui`: `Kimodo 지시`, `시작 프레임`, `끝 프레임 미포함`, `모션 생성 및 적용`으로 구간 모션을 만든다.
- `kimodo-span`: 구간 안의 평가값만 바뀌고 구간 밖은 같다.
- `kimodo-api`: `POST /api/kimodo/generate`가 60프레임 30 fps SOMA 클립 매니페스트를 돌려주고, 클립 URI의 SHA-256이 매니페스트와 같다.

## How to get to it (user POV)

- Scene 워크스페이스의 `샷 편집` 패널에서 `모션 액터`를 고른다.
- `Kimodo 지시`에 문장을 쓰고 `시작 프레임`과 `끝 프레임 미포함`을 넣은 뒤 `모션 생성 및 적용`을 누른다.
- `Kimodo 모션 생성 중`이 사라지면 `B 동작 변경` 같은 변경 항목이 나타난다.

## Driving it with drive.mjs

Preconditions:

- `doctor`가 `worthDriving: true`.
- Kimodo Python이 있다. `KIMODO_PYTHON`, 또는 `VIRTUAL_ENV`, 또는 `%LOCALAPPDATA%\Programs\Python\Python312\python.exe` 순서로 찾는다. 체크포인트는 `CHECKPOINT_DIR`(기본 `.local/checkpoints`)에 있다.
- 서버를 띄우기 전에 저장소 루트 `.env`에 이 값들이 있으면 서버가 읽는다. 값을 출력하거나 증거에 남기지 않는다.

- **API.** `node .claude/skills/verify-editor/scripts/drive.mjs feature kimodo-motion`. 최대 10분 걸린다. 표준 출력에 `model: "Kimodo-SOMA-RP-ArdyRep-v1.2"`, `frameCount: 60`, `joints: 77`이 찍히고 종료 코드는 0이다.
- **UI 구간 적용.** `drive.mjs feature shot-editing --extended`. 60–105 프레임을 "A person raises both hands above their head, then lowers both arms gently."로 다시 만든다. `new-motion.json`에서 구간 안 평가값만 바뀌고, `verification.json`의 `generatedPartialMotion`에 클립 해시가 남는다.

## Gotchas

- Kimodo 상태를 묻는 가벼운 엔드포인트는 없다. 백엔드가 있는지는 생성 요청 하나로만 알 수 있고, 그 요청은 몇 분 걸린다.
- 생성된 클립은 `.local/poses/clips/<sha256>.json`에 쌓이고 공유 4173 서버와 함께 쓴다. 내용 주소라서 충돌하지 않는다.
- 4173과 4180의 `busy` 잠금은 서로 모른다. 두 서버가 동시에 생성하면 CPU 텍스트 인코더가 두 번 돈다.
- 생성이 10분을 넘으면 서버가 중단한다. 느린 머신에서는 `seconds`를 줄인 요청으로 먼저 확인한다.
