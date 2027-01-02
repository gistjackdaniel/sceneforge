# SceneForge 에디터 검증 맵

이 폴더는 에디터의 사용자 기능을 검증하는 유지 관리 소스다. 에디터를 몰기 전에 이 목록을 읽고, 맞는 기능 파일을 레시피로 쓴다. 맵에 진입점이 여러 개인 기능은 편한 하나만 몰고 끝내면 증명이 불완전하다.

## 기본 전제

- 검증 서버를 `node .claude/skills/verify-editor/scripts/serve.mjs start --port 4180`으로 띄웠고, `doctor`가 `worthDriving: true`를 보고한다.
- 각 여정은 새 브라우저 컨텍스트에서 시작하므로 localStorage가 비어 있다. 에디터는 데모 프로젝트로 열리며 샷 `shot-phase1-edit-review`("Phase 1 검증 샷", 30 fps, 120프레임, 배경 Classroom v1, 액터 A·B)를 갖는다.
- 공유 4173 서버는 몰지 않는다. 이 실행이 띄우지 않은 인스턴스는 몰지 않는다.

## 조작 규칙

- 매핑된 여정은 `drive.mjs feature <id>`로만 실행한다. 증거 폴더가 git 추적 폴더로 새지 않게 막는다.
- 새 동작은 `drive.mjs journey <file> --feature <id>`로 몬다. 같은 `<id>` 폴더에 증거가 쌓인다.
- ARIA 역할과 접근성 이름을 쓴다. 좌표, 탭 순서, CSS 위치는 캔버스 조작처럼 다른 핸들이 없을 때만 쓴다.
- 따옴표 안의 이름과 플래그는 글자 그대로 쓴다. 한국어 레이블도 마찬가지다.

## 증명과 건너뜀 보고

- 사용자 동작과 그 결과 상태를 함께 잡는다. 최종 화면만으로는 부족하다.
- 바뀐 값은 두 번째 경로로 다시 읽는다. 리로드 뒤 복원, `검증 상태 내보내기` JSON, 다운로드 바이트가 그것이다.
- 증거마다 기능 ID와 진입점을 `run.json`에 남긴다. `drive.mjs`가 자동으로 기록한다.
- 몰지 못한 경로는 시도한 명령과 충족하지 못한 전제를 함께 보고한다. 다른 경로로 대신 검증한 것을 그 경로의 검증으로 보고하지 않는다.

## 기능 파일 계약

각 파일은 H1 제목과 사용자에게 보이는 동작을 설명하는 한 문단으로 시작한다. 그다음 H2 네 개를 이 순서로 둔다: `Sub-features`, `How to get to it (user POV)`, `Driving it with drive.mjs`, `Gotchas`. 구현 세부는 넣지 않는다. 사용자 경로, 안정 핸들, 필요한 상태, 명령, 관찰 가능한 증거만 적는다.

## 기능

- [샷 편집](./shot-editing.md): 샷 열기, 액터 B 모션 수정, 모션 버전·Undo/Redo, 리로드 복원, 상태·조건 내보내기, 3D 배경 교체.
- [Motion 카메라 키](./motion-camera-key.md): Motion 탭에서 카메라를 날려 키를 찍고 Scene 탭과 같은 샷·프레임을 공유한다.
- [휴대폰 촬영 테이크](./phone-camera-take.md): USB·QR 페어링, 휴대폰 AR·마커·iPhone 앱 경로, 테이크 저장, 렌더 패스 내보내기.
- [사진 액터](./photo-actor.md): 사진으로 얼굴 맞춤 또는 전신 복원, 웹캠 표정, Kimodo 모션, 리로드 복원.
- [Kimodo 모션 생성](./kimodo-motion.md): 텍스트 지시로 구간 모션을 생성해 적용한다. UI 경로와 API 경로가 있다.
- [연기 take](./performance-take.md): 웹캠 연기를 배우와 구간에 묶은 take로 녹화하고, 골라 적용하고, 조건 수출과 리로드 뒤까지 따라간다.
- [영상 파일로 연기 take](./video-file-take.md): 사람이 연기한 영상을 올려 GEM-X가 읽은 전신이나 상체 take를 배우의 구간에 붙인다.
- [카메라 손떨림](./camera-handheld.md): 카메라 take에 프로파일 흔들림이나 휴대폰의 녹화된 손을 얹고, `Shake gain`, 프리셋, 매니페스트의 `intent_c2w`와 `camera_handheld`까지 따라간다.
- [제작실](./crew-room.md): 두 팀과 샷을 제안받고, 룩 회의를 열고, 글 연출을 넘기고, 컷을 프록시와 견주고, 마스터를 만든다.
- [대기 연기](./ambient-performance.md): 감독하지 않은 배우를 `Alive when undirected`로 살리고, energy, 대기 클립을 기다리는 수출, 매니페스트의 `people[].direction`까지 따라간다.
