# 에디터의 Generate video를 랩의 H3로 (2026-12-18)

사용자 요청(2026-12-18)이다. 다섯 가지다.

1. 에디터의 Generate video가 Lyra 클라우드 백엔드가 아니라 H3로 가게 한다. 실행은 랩 서버에 제출한다. 월드뷰에서 뽑은 프록시, depth, 따로 주는 참조 이미지로 영상을 만들 때 SolarRenderer를 백본으로 쓰는 안도 본다.
2. CodeV 하네스는 코드베이스와 연동할 수 있으면 쓰고, 충돌하면 쓰지 않는다.
3. 입력 조건의 정렬이 중요하다. 오디오, 프록시, 텍스트 프롬프트, 이미지, 월드뷰 상태, 카메라가 타임라인 구간마다 월드뷰 미리보기(사용자 의도)와 맞아야 한다.
4. 감독하지 않은 배우의 리액션이 정해지는 로직(`people[].direction`)을 설명한다.
5. `queue-j1.json`과 `queue-amb.json`이 무엇을 돌리는지 설명한다.

## 판정

1. **Generate video는 랩의 H3로 간다.** 브라우저는 열린 뷰포트에서 h3-ref2va 조건 번들을 렌더한다. Export video conditions와 같은 렌더라서 번들은 월드뷰가 보여 준 프레임이다. 번들은 `/api/h3/jobs`로 가고, `MODEL_SERVER_URL`이 있으면 랩의 에디터로 넘어간다. 랩의 에디터는 `h3_queue.py generate`로 한 클립을 만든다. 레시피는 생성 기본값 R2g5pf다. 작업은 한 번에 하나씩 돈다. 에디터에서 취소하면 랩의 실행기도 멈춘다. 랩에 H3 실행 환경이 없으면 파일을 만들지 않고 그 이유를 담은 `stubbed` 영수증을 남긴다.
2. **SolarRenderer는 백본을 바꾸지 않고 레시피 하나로 둔다(제안).** 같은 H3 위의 LoRA 둘이고 4스텝이다. 입력은 구조 영상 하나, 첫 프레임, 여섯 단락 프롬프트다. 우리 번들(1344×768, 24 fps, 192프레임)이 맞고, 회색 프록시는 학습한 `scene_graybox`다. 그러나 오디오를 만들지 않는다(`scripts/render.py`가 `audio_vae=False`로 연다). 배우마다 참조 사진을 받지도 않는다. 백본을 바꾸면 판정 4의 오디오와 이미지 정렬을 잃는다. 대사가 없는 샷에서 구조를 얼마나 따르는지 견주는 레시피로 쓴다. 가중치는 MiniMax H3 Community License를 따르고 그 라이선스는 대한민국을 허용 지역에서 뺀다([조건 조사](2026-12-16-proxy-conditions.md#라이선스-사용자가-확인할-것)).
3. **CodeV 하네스는 들이지 않는다.** 프롬프트와 스테이징 그림에서 LLM 에이전트(Tencent Copilot이나 CodeBuddy)가 씬을 새로 짠다. 월드뷰의 씬 상태 옆에 두 번째 씬이 생겨 판정 4의 정렬과 부딪친다. 저장소에 라이선스가 없고(코드를 가져오지 않는다), 모션의 HY-Motion은 대한민국을 영역에서 뺀다. 렌더러 CodeV-Render는 공개되지 않았다. 규칙만 우리 코드로 다시 쓸 후보는 둘이다. 프롬프트 문장을 실행 기록과 대조하는 검사기(`pe/validate.py`)와, GPU 전에 접지, 발 미끄러짐, 관통을 재는 프록시 검사다.
4. **정렬은 한 스냅샷에서 나온다. 오디오만 빠져 있다.**

| 입력 | 출처 | 상태 |
| --- | --- | --- |
| 프록시(depth, gray), 카메라(`c2w`, `intent_c2w`), 월드뷰 상태(`scene.json`) | 뷰포트 캡처 한 번, 번들 하나 | 정렬 |
| 텍스트 | 같은 번들의 manifest와 scene에서 `h3_prompt.py` | 정렬 |
| 방 그림 | 같은 번들의 `rgb_background` 0프레임(`--room-plate 0`) | 정렬 |
| 배우 그림 | 씬의 에셋 핀(`assetRef.assetId`)으로 [cast-registry.json](../../artifacts/h3-lab/cast-registry.json) | 정렬. 리비전은 가르지 않는다 |
| 대사, 목소리 | 씬 상태에 없다. 랩 파일(`lines-*.json`)에 초로 적는다 | 어긋남. 샷을 고쳐도 대사 시각이 따라오지 않는다 |

   샷 상태(`generateHash`)는 세 곳에서 견준다. 렌더를 마친 뷰포트, 커넥터, 랩 서버다. 재생이나 녹화 중, 다른 월드를 미리 보는 중, 대기 클립을 받기 전에는 렌더하지 않는다.
5. **대기 연기는 대사를 모른다.** `actorDirection`은 프레임마다 몸을 무엇이 움직이는지 적는다. motion span이나 적용된 take의 몸이면 directed, 둘 다 없고 ambient가 켜져 있으면 ambient, 아니면 still이다. 시선은 시야 안에서 지금 감독받는 사람 가운데 가장 가까운 사람을 고른다. 감독받는 사람은 말하는 사람이 아니라 몸이 움직이는 사람이다. 그래서 말하는 사람을 보는 것은 그 사람이 모션으로 움직일 때만 맞는다. 끄덕임이나 표정 반응은 없고 얼굴은 건드리지 않는다. 대사를 샷 시계에 올리면 말하는 구간을 시선의 대상 선택에 넣을 수 있다(제안).

## 랩 서버

이 세션이 일한 랩 서버의 사실이다(측정, 2026-12-18).

- 호스트 이름 `cgmark15`의 도커 개발 컨테이너다. GPU는 RTX A6000 48 GB 여덟 장이다.
- 드라이버는 호스트의 커널 모듈 `525.147.05`다. 컨테이너의 `nvidia-smi`와 `libcuda.so.525.147.05`는 호스트에서 마운트된 것이다. `nvidia-smi`의 "CUDA Version: 12.0"은 이 드라이버가 받는 최대 CUDA다.
- 이미지의 CUDA 툴킷도 12.0이다(`CUDA_VERSION=12.0.0`, nvcc 12.0). 출처가 다르다. 이미지를 CUDA 13으로 바꿔도 드라이버가 막는다. cu130 torch는 자기 CUDA 라이브러리를 싣고 오므로 드라이버만 580 이상이면 된다.
- 드라이버를 올리는 일은 호스트의 일이다. GPU 0, 1, 4, 5에는 이 컨테이너 밖의 작업이 돌고 있었다.
- 저장소의 `.env.local`은 `MODEL_SERVER_URL=http://127.0.0.1:4180`이다. H3를 돌릴 에디터는 이 값이 없어야 한다.
- 사용자 결정(2026-12-18): 드라이버를 두고 CUDA 12.6 torch로 H3를 설치한다. 그러면 ComfyUI의 양자화 CUDA 커널이 꺼지고 INT8 가중치가 일반 torch 연산으로 돈다([h3_setup.md](../../apps/editor/scripts/h3_setup.md#check-the-machine)).

## 만든 것

- [h3LabJob.ts](../../apps/editor/src/domain/render/h3LabJob.ts): 브라우저와 서버가 함께 쓰는 작업 계약.
- [createVideoConnector.ts](../../apps/editor/src/infrastructure/connectors/video/createVideoConnector.ts): `h3-lab` 커넥터. Lyra 커넥터를 대신한다.
- [ConditionExport.tsx](../../apps/editor/src/panels/stage/ConditionExport.tsx), [StagePanel.tsx](../../apps/editor/src/panels/stage/StagePanel.tsx), [editorStore.tsx](../../apps/editor/src/state/editorStore.tsx): 번들 렌더를 다운로드와 Generate video가 함께 쓴다.
- [h3Jobs.ts](../../apps/editor/server/h3Jobs.ts): 랩의 작업 서버. 업로드, 캐스트 해석, 대기열, 취소, 클립 제공.
- [editor-recipe.json](../../artifacts/h3-lab/editor-recipe.json), [cast-registry.json](../../artifacts/h3-lab/cast-registry.json).
- [h3_setup.md](../../apps/editor/scripts/h3_setup.md#generate-video-from-the-editor)의 설정 절.

## 증거

- `apps/editor`에서 `npx tsc -p tsconfig.json --noEmit` 오류 없음, `npm test` 117파일 634개 통과. 새 테스트는 서버 6, 커넥터 5, `runShotRender` 2다.
- 랩 서버에서 Vite 서버 둘로 몰았다. 사용자 PC 역할(4182)이 `MODEL_SERVER_URL`로 랩 역할(4181)에 넘긴다. `h3_queue.py` 자리에는 같은 인자를 받아 검사하고 클립을 쓰는 가짜 스크립트를 두었다. 다른 샷 상태는 409, 캐스트에 없는 배우는 422, 다른 사이트의 요청은 403이었다. 작업은 running에서 succeeded로 갔고 클립은 200과 206(바이트 범위)으로 왔다. 캐스트는 `actor-a-s2.png`, `actor-b-s2.png`, `room-s1.png`로 풀렸고 `CUDA_VISIBLE_DEVICES=7`이 실행기에 갔다. 대기 중인 작업과 도는 작업의 취소가 모두 `cancelled`가 되었고 실행기 프로세스가 사라졌다.

## 남은 문제

- 브라우저에서 몰지 않았다. 이 컨테이너에는 Chromium이 쓰는 시스템 라이브러리(libnss3, libgbm 등)가 없다. 뷰포트가 번들을 렌더하는 것과 상단 바의 링크는 화면으로 확인하지 않았다.
- 실제 H3 클립은 아직 없다. 이 저장소의 H3는 랩 서버에 설치되지 않았다.
- 대사와 목소리를 씬 상태에 넣는 일. 판정 4의 빈칸이다.
- 캐스트 목록은 asset id만 본다. 같은 에셋의 리비전이 생김새를 바꾸면 그림이 맞지 않는다.
- `server/h3Jobs.test.ts`는 vitest의 `include`에 `server/**/*.test.ts`가 있어야 `npm test`에서 돈다. 다른 세션의 커밋하지 않은 `vitest.config.ts`가 그것을 더한다.
- `evalShots.test.ts`의 한 테스트(`holds A's head and hands still through each expression`)가 부하 아래 5초 제한에 걸린다. 세 번 가운데 한 번이었다.
