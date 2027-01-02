# 영상 파일로 연기 take

사용자는 사람이 연기한 영상 파일을 올려 한 배우의 샷 구간에 take로 붙인다. 영상의 어느 시각이 구간의 첫 프레임인지 고르고, 전신인지 상체인지 고른 뒤 `몸 읽기`를 누른다. 에디터 서버가 GEM-X로 영상의 몸을 SOMA-77로 읽고, take가 저장되며 바로 적용된다. 전신 take는 엉덩이와 다리까지 정하고, 배우가 서는 자리와 방향은 샷이 정한다.

## Sub-features

- `file-align`: `영상 파일로 연기 take`를 누르고 파일을 고르면 `영상 파일로 연기 take` 그룹이 열린다. `영상의 연기 시작 (초)`와 `지금 위치를 시작으로`가 구간의 첫 프레임에 맞출 영상 시각을 정한다. 아래 줄이 "샷 0–128f ↔ 영상 2.00–10.00초"처럼 짝을 보인다. 영상이 짧으면 채울 수 있는 데까지만 잡는다고 적는다.
- `file-parts`: `움직인 부위만 얹기`(기본 켬)가 켜져 있으면 take는 몸통, 왼팔, 오른팔, 다리 가운데 몸짓을 한 부분만 정하고, 나머지는 샷의 모션을 따른다. 몸짓을 한 부분은 관절이 12° 넘게, 그리고 가장 많이 돈 부분의 3분의 1 넘게 돈 부분이다. 웹캠 밖에 있어 GEM-X가 짐작한 팔은 9–13° 흔들려도 빠진다. 앉아서 찍은 사람의 쉬는 팔이 서 있는 배우에게 옮겨지지 않게 한다. 끄면 고른 범위를 모두 정한다.
- `file-read`: `몸 읽기`를 누르면 버튼이 `몸 읽기 취소 (N초)`가 되고, 끝나면 상태 줄에 "영상에서 연기 take를 만들고 적용했습니다"가 뜬다. 취소하면 정렬 화면으로 돌아간다.
- `file-playback`: take가 적용된 구간에서 배우의 몸이 영상의 연기를 따르고, `Take N 웹캠 영상`이 고른 시각부터 샷 시계에 맞춰 재생된다.
- `file-export`: 조건 수출 매니페스트의 `cameras[].people`에서 팔꿈치와 무릎의 굽힘이 take의 회전과 같다.

## How to get to it (user POV)

- Scene 워크스페이스에서 샷을 고르고 `샷 편집`을 연다. `모션 액터`에서 배우를 고른다.
- `연기 시작 프레임`, `연기 끝 프레임 미포함`으로 구간을 정한다.
- `영상 파일로 연기 take`를 누르고 사람이 한 명 보이는 영상을 고른다. 시작 시각과 `전신 (다리까지)` 또는 `상체 (다리는 샷의 모션)`를 고르고 `몸 읽기`를 누른다.

## Driving it with drive.mjs

Preconditions:

- `.env.local`에 `GEMX_PYTHON`이 GEM-X 체크아웃 venv의 Python을 가리킨다(이 머신은 WSL `~/gem-x`). 없으면 서버가 503과 "GEM-X가 없습니다"를 돌려준다.
- GPU에 GEM-X가 쓸 4 GB가 비어 있다. H3 생성 중에는 돌리지 않는다.
- `VERIFY_EDITOR_TAKE_VIDEO`에 사람이 나오는 MP4를 준다. 저장소에는 없다. `artifacts/takes/sources.json`의 Pexels 클립(전신은 `pexels-10474610`)을 `.local/takes/candidates/<id>/clip.mp4`에서 쓴다. 영상과 얼굴이 보이는 프레임은 커밋하지 않는다.

- **여정.** `node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-editor/journeys/video-file-take.mjs --feature video-file-take`. `eval-k1-high`의 배우 A에 샷 전체(128프레임) 전신 take를 영상의 `VERIFY_EDITOR_TAKE_START`초(기본 2)부터 붙인다. `VERIFY_EDITOR_EXPORT=1`이면 take 전후로 H3 조건 번들을 수출해 비교한다. `VERIFY_EDITOR_TAKE_SPAN=시작,끝`, `VERIFY_EDITOR_TAKE_COVERS=upper|full`, `VERIFY_EDITOR_TAKE_PARTS=moving|all`이 구간, 몸 범위, 움직인 부위만 얹기를 정한다. 수출은 `VERIFY_EDITOR_GPU=1`일 때 빠르다.
- **증거.** `verification.json`의 `take`가 localStorage에서 읽은 take 요약이다(`source: "file"`, `covers: "full"`, 관절 수, 관측 프레임, `video.preRollMs`). 수출했다면 `people`의 `limbAngleLargestErrorDegrees`가 판정이다. `take.tar`는 take가 들어간 H3 번들로 그대로 생성에 쓴다. 화면은 `aligning.png`, `saved.png`(미리보기 영상은 가림), `baseline-inside.png`, `take-inside.png`다.

## Gotchas

- 몸 읽기는 GEM-X의 7 GB 가중치를 매번 읽는다. 17초 영상이 RTX 5080에서 169초 걸렸다. 같은 영상과 같은 구간을 다시 읽으면 서버가 `.local/takes/bodies`의 결과를 바로 돌려준다.
- 서버는 한 번에 영상 하나만 읽는다. 다른 읽기가 돌고 있으면 409다.
- GEM-X Body Motion에는 손가락과 얼굴 모션이 없다. take는 손가락, 턱, 눈을 정하지 않고 샷의 모션에 맡긴다.
- 전신 take의 엉덩이 위치는 샷이 정한다. 연기자가 걸어서 움직인 거리는 따라가지 않아 발이 미끄러질 수 있다.
