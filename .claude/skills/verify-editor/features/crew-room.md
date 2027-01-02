# 제작실

사용자는 감독으로서 디렉션, 글 연출, 편집만 한다. `Scene`, `Motion` 옆의 `제작실`을 누르면 GEN Reference Team(프리비즈, 스토리보드, 보이스 레코딩, 레퍼런스 액팅, 애니메이션)과 AI Shot Generation Team(이펙트, 컴프, 컬러 그레이딩, 클린업, 업스케일, 마스터링)이 열린다. 두 팀은 샷의 프록시를 보고 샷을 제안하고, 룩을 두고 서로 묻고 답하고, 컷을 프록시와 견주고, 마스터를 만든다. 팀이 한 결정은 모두 프록시에서 읽은 사실에 묶이고, 그 사실이 바뀌면 프롬프트에서 빠진다.

## Sub-features

- `direction`: `디렉션`의 `관객이 느껴야 할 것`. 비트와 룩의 출발점이다. 빈 디렉션으로는 회의를 열 수 없다.
- `shot-proposals`: 분위기를 적고 `제안받기`를 누르면 웹에서 찾은 근거가 붙은 샷 셋이 나온다. 그림은 이 월드에서 그 카메라로 찍은 것이다. `월드에서 보기`는 뷰포트만 바꾸고 샷은 바꾸지 않는다. `이 샷으로`가 카메라를 샷에 넣는다. `아니요`의 이유는 다음 제안이 읽는다.
- `look-meeting`: `회의 열기`. 스토리보드가 뻔한 버전부터 적고, 두 팀이 서로 답하고, 남은 안만 감독에게 온다. `채택`한 안은 프롬프트의 문장이 된다.
- `writing`: `글 연출`에 쓰고 넘기면 비트와 대사가 샷 시계에 놓인다. 글과 프록시가 다르면 `글과 프록시가 다른 곳`에 나온다. 몸의 동작이 다르면 애니메이션의 새 동작이 붙고, `허락`하면 Kimodo가 만든다. 누구에게 걸어가는 동작이면 몸도 그 사람 쪽으로 돈다. 글에 누구를 본다거나 바닥을 본다고 쓰면 레퍼런스 액팅이 프록시의 고개를 돌리자고 한다. 넣은 시선은 `프록시에 넣은 시선`에 있고, `빼기`로 뺀다.
- `stale`: 프록시가 바뀌어 근거를 잃은 비트, 대사, 룩은 `프록시가 바뀌어 빠진 결정`에 전과 지금이 나온다. `그대로 유지`, `버리기`, 또는 다시 맞추기를 고른다.
- `prompt`: `영상 모델이 읽을 글`은 랩의 `h3_prompt.py`가 쓴 실제 프롬프트다. 지난 컷 뒤로 달라진 문장이 표시된다.
- `cuts`: `편집`의 `컷 만들기`. 컷이 오면 클린업이 프록시, 감독의 비트, 채택한 룩과 견주고, 다른 곳을 `고칠 곳`에 메모로 남긴다. 비트는 그 사람의 얼굴을 원본 크기로 잘라 비트의 처음, 가운데, 끝에서 본다. 켜 둔 메모는 다음 프롬프트에 들어간다. 시선이 틀렸으면 메모의 `프록시에 시선 넣기`가 씬의 고개를 돌린다. 컷에 안 나온 비트가 있으면 `몸짓으로 바꿔 줘`가, 얼굴이 작아서 뭉개졌으면 `샷 제안으로`가, 채택한 룩이 안 나왔으면 `룩 회의로`가 메모 위에 뜬다. 회의는 안 나온 룩을 같은 말로 다시 낼 수 없다. 메모를 모두 끄면 `감독님 차례`는 컷이 다른 곳을 그대로 말한다. 만드는 동안 페이지를 닫아도 다시 열면 컷이 샷에 붙는다.
- `finish`: `마무리 맡기기`. 컬러와 컴프가 값을 정하고 `finish.py`가 마스터 파일을 만든다. 줄마다 실제로 한 일의 수치가 나온다.

- `demo`: 주소에 `?demo=crew-room`을 붙이면 컷 5까지 끝난 샷이, `&from=start`를 더하면 카메라도 없는 처음 샷이 열린다. 2026-12-25의 실제 기록을 재생하므로 Claude도 H3도 부르지 않는다. 처음부터 하면 제안, 글, 회의, 채택, 컷, 마무리를 직접 누른다. 그때와 같은 샷일 때만 그 컷을 주고, 다르면 무엇이 다른지 말한다. 사용자의 프로젝트는 읽지도 쓰지도 않는다. `&pace=N`은 기다림을 N배로 줄인다. `&lang=en`은 제작실을 영어로 연다. 기록은 `en.json`의 번역으로 바꿔 읽고, 프롬프트와 해시는 그대로다.

## How to get to it (user POV)

- 작업 영역에서 샷을 고르고 `제작실`을 누른다. 오른쪽 위 `감독님 차례`가 다음에 할 일을 알려 주고, 누르면 그 자리로 간다.
- 자리는 `디렉션`, `글 연출`, `편집` 셋이다.

## Driving it with drive.mjs

Preconditions:

- `doctor`가 `worthDriving: true`.
- 서버의 `.env.local`에 `ANTHROPIC_API_KEY`나 `LAB_CLAUDE=code`. `H3_PYTHON`도 있어야 프롬프트가 보인다([h3_setup.md](../../../../apps/editor/scripts/h3_setup.md#claude-for-the-review-and-the-production-room)).
- 컷까지 보려면 H3 설치와 `VERIFY_EDITOR_GPU=1`이 필요하다. 컷은 이 여정에 없다.

- **여정.** `VERIFY_EDITOR_GPU=1 node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-editor/journeys/crew-room.mjs --feature crew-room`. `eval-k1-high`에서 제안을 월드에서 보고, 룩을 모두 채택하고, 카메라를 바꾸고, 리로드한다. `.local/crew`에 이 샷의 지난 회의가 있으면 그것을 쓰고, 없으면 제안과 회의를 새로 연다(Claude 호출 약 20번).
- **데모 여정.** `VERIFY_EDITOR_GPU=1 node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-editor/journeys/crew-demo.mjs --feature demo`. 한국어와 영어를 나란히 열어 빈 샷에서 마스터까지 누르고, 두 언어의 프롬프트가 같은지, 영어 화면에 한국어가 남지 않았는지, 채택 전에는 컷을 주지 않는지, 사용자의 저장된 프로젝트가 그대로인지 본다. 약 30초. Claude 키와 H3 설치가 없어도 된다.
- **증거.** `prompt-0-plain.txt`부터 `prompt-3-reloaded.txt`까지 네 파일이 단계마다의 실제 프롬프트다. `diff`로 견준다. `verification.json`의 `droppedByCamera`가 카메라 때문에 빠진 결정이다.
- **화면.** `1-direction.png`, `2-proposal-in-the-world.png`, `3-adopted.png`, `4-camera-changed.png`를 연다.

## Gotchas

- 데모 기록은 [public/demo/crew-room](../../../../apps/editor/public/demo/crew-room)에 있고 [crew_demo_pack.mjs](../../../../apps/editor/scripts/crew_demo_pack.mjs)가 만든다. 샷 스키마나 `generateHash`가 바뀌면 `src/demo/crewDemo.test.ts`가 깨진다. 그때는 기록을 다시 만든다. 기록의 한국어 문장이 바뀌면 [en.json](../../../../apps/editor/public/demo/crew-room/en.json)에도 그 문장의 번역을 넣는다. 빠진 문장은 같은 테스트가 찾는다.
- 회의 기록은 서버의 `.local/crew`에 남고, 채택은 브라우저의 샷에 남는다. 새 브라우저 컨텍스트에서는 지난 회의가 보이지만 채택한 안은 없다.
- 카메라를 바꿔도 프롬프트에 카메라 문장은 늘지 않는다. 카메라는 depth 영상이 나른다. 달라지는 것은 옛 화면에 기댄 문장이 빠지는 것이다.
- 컷을 만드는 동안 에디터 페이지를 열어 두면 VRAM 16 GB 카드에서 약 두 배 걸린다. 닫고 기다린다.
- 서버 파일을 고치면 Vite가 다시 뜨고 도는 H3 작업이 끊긴다. 컷을 만드는 동안 `server/`, `src/domain/`을 고치지 않는다.
