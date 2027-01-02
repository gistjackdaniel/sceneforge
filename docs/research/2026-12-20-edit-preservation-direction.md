# 방향 전환: 고친 곳만 바뀌고, 그걸 증명하는 렌더러 (2026-12-20)

사용자 결정(2026-12-20)이다. 방향 검토의 권고를 따르고, 그 우선순위대로 진행한다. 같은 날 두 번째 결정: 라이선스는 해결됐고(서면 허가), P1 파일럿 측정은 뒤로 미루고 P2까지 먼저 진행한다. 이 문서가 [로드맵](../SceneForge_3D_Native_Production_Roadmap.md)의 해자 서술과 다르면 이 문서가 앞선다.

한 줄로 줄이면 **"더 정확한 연기"가 아니라 "더 싼 수정"을 판다.**

## 해자를 하나로 고정한다

> 사용자가 고친 곳만 다시 만들어지고, 나머지 픽셀이 그대로라는 것을 수치로 보여 주는 AI 렌더러.

- 씬 상태를 아는 도구만 할 수 있다. 마스크는 편집 전후 번들의 `instance` 채널에서, 무엇이 바뀌었는지는 샷 상태의 차이에서 나온다. 생성된 영상만 가진 도구는 어느 픽셀이 상자인지 모른다([E1](2026-12-08-moat-units.md#e1-수정-보존)).
- 지금까지의 해자 후보(샷/연기 연출 분리, 30% 연기 보존, 수정 기록 데이터, 미세 표정, 정체성 보존, 승인한 연기의 소유)는 이 해자의 부속이거나 연구 트랙으로 간다. 한 달 동안 정의가 여섯 번 넘게 바뀌었다. 다음 파일럿 측정 전에는 바꾸지 않는다.
- 미세 표정은 부가 기능으로 내린다. [X1](2026-12-08-moat-units.md#x1-표정-경로)에서 텍스트도 얼굴 점도 생성 얼굴을 트랙의 시각에 움직이지 못했다(측정, 시드 하나). 이 영역은 end2end 모델(Muse Video 2 등)이 가장 강한 곳이다.

### 근거와 그 한계

| 방법 | 마스크 밖 누출 | 출처 |
| --- | --- | --- |
| 전체 재생성, VACE 1.3B | 62.7% | [11-29](2026-11-29-phase3-conditioning-prototype.md#측정) |
| 마스크 재생성 그대로, VACE | 19.0% | 11-29 |
| 마스크 재생성 + 합성, VACE | 0% (메모리 안) | 11-29 |
| 전체 재생성, H3 R3s1 (동작 변경) | 51.1% | [12-08 E1](2026-12-08-moat-units.md#편집-셋) |
| 마스크 재생성 그대로, H3 | 39.8% | 12-08 E1 |
| 마스크 재생성 + 합성, H3 | 0.03% (mp4 재인코딩 손실과 같음) | 12-08 E1 |

- **0%를 만드는 것은 합성이다. 모델의 마스크 입력이 아니다.** 마스크를 줘도 H3와 VACE는 마스크 밖을 바꾼다. 그래서 보존은 백본에 묶이지 않는다. 마스크 입력이 없는 API 모델도 "전체 재생성의 마스크 안을 앵커에 붙이기"로 같은 보존을 얻는다. E1의 물체 추가가 이 길로 됐다(측정, 시드 하나).
- 동작 변경과 물체 삭제는 마스크 재생성 + 합성으로 된다. 물체 추가는 전체 재생성을 붙여야 된다.
- 붙인 경계의 이음매는 수치가 재지 못한다. 동작 변경에 붙이기를 쓰면 이음매가 보였다(관찰). 경계 띠 수치와 경계 패스가 남았다.
- 모두 시드 하나, 샷 하나(`eval-e-move`)의 결과다.

## 우선순위

| 순서 | 할 일 | 트랙 | 맡는 쪽 | 끝의 증거 |
| --- | --- | --- | --- | --- |
| P0 | 수정 보존을 에디터 기능으로 만든다: "바뀐 곳만 다시 생성"과 보존 영수증 | 제품 | 코드 | 에디터에서 샷 하나를 고치고 다시 생성한 클립과, 마스크 밖 누출이 적힌 영수증 |
| ~~P0~~ | ~~MiniMax H3 라이선스를 서면으로 확인한다~~ | 제품 | 사용자 | 해결(2026-12-20): 서면 사용 허가를 받았다고 사용자가 확인했다 |
| P1 (미룸) | 1월 파일럿: 광고사의 실제 작업 하나를 끝까지 돌려 기존 도구와 나란히 잰다 | 제품 | 사용자 + 코드 | 아래 측정표를 채운 기록 |
| P2 | 백본을 갈아 끼울 수 있게 한다(H3 외에 Muse, Kling 같은 API 모델) | 제품 | 코드 | 같은 샷을 두 백본으로 만들고 둘 다 보존 영수증이 나오는 것 |
| P3 | SIGGRAPH와 표정·정체성 실험을 기간을 정한 연구 트랙으로 분리한다 | 연구 | 사용자 | 연구 트랙의 마감일과 제품 트랙에 넘길 조건 |

v1 출시는 P0의 첫 항목이 끝난 `feat/shot-record`를 `main`에 병합하는 것으로 정의한다. `main`의 마지막 병합은 11월 29일이고, 그 뒤 102개 커밋이 그 브랜치에 있다(2026-12-20 확인).

### P0. 바뀐 곳만 다시 생성

에디터의 Generate video는 이미 랩의 H3로 간다([12-18](2026-12-18-editor-h3-lab.md)). E1은 CLI로만 있다. 둘을 잇는다.

1. 샷에 성공한 랩 클립이 있고 샷이 그 뒤로 바뀌었으면, 그 클립을 앵커로 삼아 다시 생성할 수 있다.
2. 무엇이 바뀌었는지는 앵커 번들의 `scene.json`과 새 번들의 `scene.json`을 견줘 정한다. `generateHash`가 보는 subject 기록을 subject id마다 견준다.
   - 카메라, 샷 시간, 월드, 조명이 바뀌면 화면 전체가 달라지므로 국소 편집이 아니다. 이유를 적고 거절한다. 전체 생성은 기존 버튼으로 한다.
   - 더한 subject가 있으면 "전체 재생성 + 붙이기" 길, 아니면 "마스크 재생성 + 합성" 길이다(E1의 판정).
3. 랩은 마스크를 만들고(`edit_locality.py mask`), 생성하고, 합성하고, 잰다(`edit_locality.py measure`). 마스크는 바뀐 subject의 instance 픽셀을 편집 전후로 합친 것이다.
4. 작업은 합성한 클립과 영수증을 돌려준다. 영수증에는 다시 만든 영역의 비율, 마스크 밖 누출, 마스크 밖 평균 차, 바뀐 subject, 앵커 작업이 있다. 이것이 "증명"이다.

#### 만든 것 (2026-12-20)

- [editScope.ts](../../apps/editor/src/domain/shot/editScope.ts): 앵커 샷과 지금 샷을 견줘 국소 편집인지, 어느 subject가 어떻게 바뀌었는지, 어느 길인지 정한다. `editAnchor`는 샷의 마지막 성공한 랩 클립이 지금 샷과 다를 때 그 클립을 준다. `generateHash`의 subject 기록과 카메라 기록을 같이 쓰도록 [queries.ts](../../apps/editor/src/domain/shot/queries.ts)에서 꺼냈다. 해시 값은 그대로다.
- [editReceipt.ts](../../apps/editor/src/domain/shot/editReceipt.ts): 보존 영수증의 형식. 랩 작업과 샷의 렌더 기록(`renders[].edit`)이 같이 쓴다.
- [h3Jobs.ts](../../apps/editor/server/h3Jobs.ts): `POST /api/h3/jobs?anchor=<작업 id>`. 앵커 작업의 번들과 새 번들의 `scene.json`으로 범위를 정하고, 바뀐 것이 없거나 화면 전체가 바뀌면 409로 이유를 돌려준다. 작업은 `edit_job.py`로 돌고, 합성한 `edited.mp4`와 `locality.json`이 있어야 성공이다.
- [edit_job.py](../../apps/editor/scripts/edit_job.py): 마스크, `h3_queue.py generate`(마스크 길은 `--edit`), 합성, 측정을 한 번에 한다. LPIPS는 `lpips`가 설치된 곳에서만 잰다.
- [createVideoConnector.ts](../../apps/editor/src/infrastructure/connectors/video/createVideoConnector.ts), [runShotRender.ts](../../apps/editor/src/application/services/runShotRender.ts), [TopBar.tsx](../../apps/editor/src/app/TopBar.tsx): 앵커가 있으면 상단 바에 `Regenerate changes only`가 생긴다. 작업 메시지가 다시 만든 비율과 마스크 밖 변화를 적는다.

증거: `apps/editor`에서 `npx tsc -p tsconfig.json --noEmit` 오류 없음, `npm test` 117파일 639개 통과(새 테스트: 범위 7, 서버 3, 커넥터 1). `scripts`에서 `python -m unittest edit_job_test edit_locality_test` 11개 통과. 랩의 H3로 실제 편집 클립을 만들지는 않았다. 브라우저에서 버튼을 눌러 보지도 않았다.

#### 두 번째 단계 (2026-12-20)

- `generateHash`가 숨긴 subject와 표정 트랙(배우의 트랙과 적용된 take의 얼굴)을 본다. 둘 다 있을 때만 기록에 넣으므로, 모두 보이고 표정이 없는 샷의 해시와 그 영수증은 그대로다. 표정 트랙이 있는 샷의 예전 영수증은 지난 것으로 보인다.
- 경계 이음매 수치: [edit_locality.py](../../apps/editor/scripts/edit_locality.py)의 `seam`. 마스크 경계 양쪽 픽셀에서 합성 클립의 밝기 기울기가 두 원본(앵커, 다시 만든 클립)보다 큰 만큼이다. 원본에 있던 경계(벽 모서리 등)는 세지 않는다. 영수증의 `seamExcess`(8비트 단위 평균)와 `seamShare`(8을 넘는 경계 픽셀 비율).
- 영수증을 상단 바에 한 줄로 보인다: "보존 영수증 · 다시 만든 영역 · 그 밖의 픽셀 변화 · 경계 이음매". 다시 만든 subject는 에디터의 이름(A, B)으로 적는다.

#### 남은 일

- 랩에서 H3로 실제로 한 번 돌린다: `eval-e-move`를 생성하고, B의 동작을 바꾸고, `Regenerate changes only`를 누른다. E1의 수치(마스크 밖 누출 0.03%)와 견준다.
- 경계 패스(붙인 경계를 띠 마스크로 다시 생성). `seamShare`가 높은 붙이기 편집에서 필요한지 먼저 잰다.
- 실제 키로 Muse와 Kling을 한 번씩 돌린다. 미리보기 렌더를 실사로 바꾸면서 카메라와 배우 위치를 지키는지, 그리고 붙인 경계의 `seamShare`를 본다.
- 합성 클립은 소리를 싣지 않는다(`write_mp4`가 영상만 쓴다). H3와 Muse가 만든 소리를 앵커에서 가져올지 정해야 한다.

### P0. 라이선스 (해결)

사용자 확인(2026-12-20): MiniMax로부터 서면 사용 허가를 받았다. 아래는 그때 물을 항목으로 적었던 것이다. 허가서의 범위는 저장소 밖에 있다.

[조건 조사](2026-12-16-proxy-conditions.md#라이선스-사용자가-확인할-것)의 질문:

- 한국 허가가 **유료 상업 서비스**(광고 제작사에 판매)를 덮는가.
- **랩 서버**(POSTECH cgmark15)에서의 실행을 덮는가.
- **LoRA 학습**과 그 가중치 배포, **SolarRenderer 같은 남의 파생 가중치**를 덮는가.

보존은 합성에서 나오므로 백본을 바꿔도 해자는 남는다. P2는 라이선스 때문이 아니라 백본에 묶이지 않기 위해 한다.

### P1. 1월 파일럿 측정 (미룸)

사용자 결정(2026-12-20): P2 뒤로 미룬다. 측정표는 그대로 둔다.

파일럿 광고사의 실제 작업 하나(제품이나 마스코트가 나오는 15–30초)를 끝까지 돌린다. 같은 작업을 그 회사가 지금 쓰는 도구로 한 기록과 나란히 둔다.

| 항목 | 우리 | 기존 도구 | 재는 법 |
| --- | --- | --- | --- |
| 저작 시간 | | 없음 | 씬, 배우, 카메라, 연기를 준비한 사람 시간 |
| 첫 승인까지 생성 횟수 | | | 영수증 수 |
| 수정 요청 수 | | | 고객의 "여기만 고쳐 주세요" 수 |
| 수정 한 번의 생성 횟수와 시간 | | | 요청에서 승인까지 |
| 수정 뒤 마스크 밖 누출 | | | `edit_locality.py measure` (기존 도구의 클립도 같은 마스크로 잰다) |
| 제품·마스코트 정확도 | | | 고객이 고른 프레임의 블라인드 판정(`review_pack.py`) |
| GPU 시간과 비용 | | | 작업 폴더의 실행 기록, API 청구액 |

판정: 저작 시간 + 수정 비용의 합이 기존 도구의 "서너 번 재생성"보다 작으면 해자가 돈으로 증명된 것이다. 크면 저작 비용을 줄이는 일(템플릿 씬, 사진 한 장 배우)이 P1의 다음이 된다. 이것은 [방향 문서 §7](2026-12-05-realgen-der-direction.md#7-접는-조건을-잰다)의 접는 조건 3이다.

### P2. 백본 갈아 끼우기

- 지금의 계약은 H3 하나다(`h3LabJob.ts`, `h3_queue.py`). 렌더러 계약을 "조건 번들 → 클립"으로 일반화한다.
- 마스크 입력이 없는 백본은 "전체 재생성 + 붙이기" 길만 쓴다. 보존 영수증은 같다.

#### 고른 API (2026-12-20 조사)

| 백엔드 | API | 받는 것 | 제약 | 값 |
| --- | --- | --- | --- | --- |
| `muse-video-2` | Meta Model API `POST /v1/videos`, 모델 `muse-video-2.0` ([문서](https://dev.meta.ai/docs/muse-video)) | 프롬프트, 참조 사진 20장, 참조 영상 5개(편집), 소리 | 4–30초, 720p 여섯 크기, 입력과 출력 24 fps | 초당 $0.08 (입력과 출력 영상, [출처](https://superpowerdaily.com/posts/meta-releases-muse-video-2-for-editable-clips-and-longer-multi-scene-stories)) |
| `kling-o1-edit` | fal `fal-ai/kling-video/o1/video-to-video/edit` ([문서](https://fal.ai/models/fal-ai/kling-video/o1/video-to-video/edit/llms.txt)) | 프롬프트, 영상, 참조 사진과 요소 합쳐 4개 | 3–10.05초, 720–2160 px, 24–60 fps | 초당 $0.168 |

- 둘 다 마스크, depth, pose를 받지 않는다. 그래서 번들의 미리보기 렌더(`rgb`)를 "다시 칠할 영상"으로 주고, 캐스트 사진을 참조로 준다.
- 둘 다 원본 영상의 타이밍을 프레임 단위로 지킨다고 약속하지 않는다. Kling은 "원래 움직임 구조를 유지한다"고만 적고, Muse 문서는 길이와 비율을 `duration`과 `ratio`로 정한다. 그래서 붙이기 길의 보존 영수증(특히 `seamShare`와 `madIn`)이 실제로 맞았는지 보여 주는 유일한 수치다.
- 카메라 제어를 받는 Kling Motion Control(`.../v3/pro/motion-control`)은 사람의 동작만 따르고 카메라와 타이밍을 약속하지 않아 고르지 않았다. Runway Aleph 2도 video-to-video를 받지만 사용자가 이름을 든 둘을 먼저 붙였다.
- Muse는 유명인과 실존 인물 편집을 막는다(`content_policy_violation`). 광고 모델 사진을 참조로 줄 때 걸릴 수 있다.

#### 만든 것

- [h3LabJob.ts](../../apps/editor/src/domain/render/h3LabJob.ts): `labBackendSchema`와 `LAB_BACKENDS`. 작업에 `backend`가 붙고, 예전 작업은 H3로 읽는다. 가용성 응답이 백엔드마다 이유를 싣는다.
- [api_render.py](../../apps/editor/scripts/api_render.py): 번들의 미리보기 렌더를 백엔드의 크기와 fps에 맞춰 보내고, 돌아온 클립을 번들의 크기, fps, 프레임 수로 되돌린다(잘린 가장자리는 가장 가까운 픽셀을 늘인다). Muse는 표준 라이브러리 HTTP로, Kling은 `fal-client`로 부른다.
- [edit_job.py](../../apps/editor/scripts/edit_job.py) `--render api --backend B`: 전체를 API로 다시 만들고 바뀐 곳만 앵커에 붙인다. 앵커는 어느 백엔드가 만들었든 된다.
- [h3Jobs.ts](../../apps/editor/server/h3Jobs.ts): `?backend=`. API 백엔드는 ComfyUI 없이 `META_API_KEY`나 `FAL_KEY`만 있으면 돈다(`.env.local`의 `META_API_`, `FAL_`, `LAB_` 값도 읽는다). 파이썬은 `LAB_API_PYTHON`, 없으면 `H3_PYTHON`이다.
- [TopBar.tsx](../../apps/editor/src/app/TopBar.tsx): 렌더러 선택. 랩이 못 쓰는 백엔드는 `unavailable`과 이유를 붙인다. 고른 값은 브라우저에 남는다.

설정(랩 에디터의 `.env.local`):

```text
META_API_KEY=...            # Muse Video 2
FAL_KEY=...                 # Kling O1 Edit, 그리고 pip install fal-client
LAB_API_PYTHON=python3      # numpy, pillow, av, scipy가 있는 파이썬
```

증거(2026-12-20): `npx tsc` 오류 없음, `npm test` 118파일 649개 통과, Python `edit_job_test edit_locality_test api_render_test` 25개 통과. 검증 서버(포트 4180)의 실제 `/api/h3/jobs`에 `eval-e-move`의 번들 두 개(B를 숨기기 전과 후)를 보내 끝까지 돌렸다. `scene.json`, 인스턴스 표, `generateHash`는 에디터 코드로 만들고 프레임만 합성했다. Muse만 가짜 HTTP 서버(받은 미리보기 영상을 되돌려 줌)로 바꿨다. 첫 작업은 `clip.mp4`를 만들었고, 앵커를 준 두 번째 작업은 `edited: B removed, path: paste`로 `api_render.py` → 합성 → 영수증까지 갔다: "보존 영수증 · 다시 만든 영역 23.57% (B) · 그 밖의 픽셀 변화 0.37% · 경계 이음매 0.00%". 마스크 밖 0.37%는 합성 프레임의 날카로운 사각형 경계에서 생긴 mp4 재인코딩 손실이다.

몰지 못한 것: 실제 Muse, Kling API 호출(이 환경의 네트워크가 `api.meta.ai`와 fal을 막는다). 브라우저에서 번들을 수출하는 경로(소프트웨어 WebGL이 1344×768 조건 프레임 하나에 약 1분 걸려 192프레임 번들 두 개를 그리지 못했다). 렌더러 선택 화면은 브라우저에서 확인했고, 상단 바의 영수증 줄은 테스트로만 확인했다.

#### 프록시 검토 루프 (AuraWorld에서 가져온 것, 2026-12-20)

[AuraWorld](https://github.com/NoizAI/AuraWorld)(arXiv 2612.26709, MIT)도 H3 Ref2VA에 프록시 영상을 넣어 클립을 만든다. 거기서 가져온 것은 "만든 클립을 프록시와 나란히 놓고 독립 검토자가 판정하고, 고칠 말을 다음 프롬프트에 붙여 다시 만드는" 루프다. 보존 영수증이 "고치지 않은 곳이 그대로인가"를 증명한다면, 이 검토는 "만든 곳이 프록시를 따랐는가"를 본다.

가져온 것:

- 검토자와 제안자를 나눈다. 검토자는 PASS/REWORK와 고정 체크(카메라, 배치, 연기, 정체성, 실사감, 연속성, 수정이면 이음매)를 답하고, 결함을 `{video_frame, subject, check, error_type, reason}`로 낸다. 판정과 체크가 어긋나면 코드가 거부한다. 제안자는 결함 프레임만 보고 900자 안의 긍정형 보정 한 단락을 쓴다(프레임 번호 대신 초).
- 볼 프레임은 모델이 아니라 코드가 고른다: 고르게 8장 + 카메라가 가장 빨리 도는 프레임 + 사람마다 가장 빨리 움직이는 프레임 + 수정 영역이 가장 큰 프레임, 최대 12장. 이유가 기록에 남는다.
- 보정은 프롬프트 끝에 `Correction: …`으로 붙고, 시도 횟수는 랩 설정으로 제한한다(기본 2, 최대 4). 마지막까지 통과하지 못하면 체크를 가장 많이 통과한 시도를 남긴다.
- 프롬프트 문구: 프록시의 평평한 색, 단순한 모양, 마네킹 몸은 자리표시라서 진짜 표면과 사람으로 그리라고 적는다.

가져오지 않은 것: 월드마다 LoRA를 스스로 학습하는 루프와 사진에서 월드를 만드는 에이전트. 둘 다 GPU 시간이 크고 P1 측정 전에는 값을 알 수 없어 P3 연구 트랙으로 둔다.

만든 것:

- [clip_review.py](../../apps/editor/scripts/clip_review.py): `review`(한 번 판정)와 `loop`(생성기 명령을 `--` 뒤에 받아 판정 → 보정 → 재생성). 시도마다 `attempts/<n>/`에 클립과 기록을 남기고 `review.json`을 쓴다. 검토자는 Claude(`claude-opus-5-5`, 공식 `anthropic` SDK, 구조화 출력, 거절 시 서버 측 대체 모델)이고 `LAB_REVIEW_MODEL`로 바꾼다.
- `api_render.py`, `run_h3_ref2va.py`, `edit_job.py`: `--correction`. 세 생성기 모두 같은 보정을 받는다.
- [h3Jobs.ts](../../apps/editor/server/h3Jobs.ts): `?review=1`이면 생성기를 검토 루프로 감싸고, 작업에 판정 요약(`review`)을 싣는다. 이때 `.env.local`의 `META_API_`, `FAL_`, `ANTHROPIC_`, `LAB_REVIEW_` 값을 러너 프로세스에 넘긴다. 전에는 이 값을 서버만 읽고 러너에 넘기지 않아, `.env.local`에만 키를 둔 랩에서 API 백엔드가 키 없이 돌았을 것이다.
- [proxyReview.ts](../../apps/editor/src/domain/shot/proxyReview.ts)와 [TopBar.tsx](../../apps/editor/src/app/TopBar.tsx): `Review vs proxy` 토글과 영수증 아래 한 줄("프록시 검토 · 통과 (2번 만들어 2번째를 남김)", "고칠 곳 남음 · B, 2.5초: …"). 랩이 검토를 못 하면 토글에 이유가 붙고, 켠 채로 보내면 503을 받는다.

설정(랩 에디터의 `.env.local`):

```text
ANTHROPIC_API_KEY=...       # 또는 ant auth login으로 로그인하고 LAB_REVIEW=1
LAB_REVIEW_ATTEMPTS=2       # 1–4
LAB_REVIEW_MODEL=claude-opus-5-5
```

`LAB_API_PYTHON`(없으면 `H3_PYTHON`)에 `pip install anthropic`이 필요하다.

증거(2026-12-20): `npx tsc` 오류 없음, `npm test` 119파일 659개 통과, Python `clip_review_test edit_job_test api_render_test edit_locality_test` 35개 통과(scripts 폴더 전체는 241개 중 7개가 이 환경에 `cv2`가 없어 오류, 이번 변경과 무관). 검증 서버의 실제 `/api/h3/jobs`에 `review=1`로 위의 두 번들을 다시 보냈다. Muse와 Claude는 가짜 HTTP 서버다(Claude 가짜는 홀수 번째 판정을 REWORK, 짝수 번째를 PASS로 답한다). 새 클립: 1차 REWORK(B가 1.88초에 카메라를 봄) → 보정 "From 1.30 s to the end, B keeps his back to the camera…"가 Muse 두 번째 요청의 프롬프트 끝에 실림 → 2차 PASS, "프록시 검토 · 통과 (2번 만들어 2번째를 남김)". 수정 클립(B 삭제): 같은 순서로 2차 PASS, 보존 영수증과 검토 줄이 함께 나왔고 `edit_blend` 체크와 "edited region largest" 프레임이 들어갔다.

몰지 못한 것: 실제 Claude 판정의 질(이 환경에 키가 없다), 실제 Muse, Kling, H3 생성. 합성 번들에는 카메라 행렬과 사람 키포인트가 없어서 "카메라가 가장 빨리 도는 프레임"은 단위 테스트로만 확인했다. 판정 한 번에 사진 10–14장이 들어가므로 실제 비용은 랩에서 처음 돌릴 때 잰다.

2026-12-21: 실제 H3 생성으로 두 샷을 돌렸다. 판정은 API 대신 Claude Code 세션이 했다. 교차 샷은 보정 한 번으로 통과했다([결과](2026-12-21-review-loop-session.md)).

### P3. 연구 트랙

- SIGGRAPH 제출(1월)과 표정(X1), 정체성(I1–I8), 손떨림·대기 연기 실험은 연구 트랙이다. 마감일을 정하고, 그 뒤로는 제품 트랙의 검사(P0의 영수증)를 깨지 않는 범위에서만 들인다.
- 연구 결과가 제품으로 오는 조건: P1의 측정표에서 그 기능이 수정 요청 수나 저작 시간을 줄인다는 증거.
- AuraWorld의 월드별 LoRA 자가 학습 루프는 여기서 실험한다. 들이는 조건은 위와 같고, 재는 값은 프록시 검토의 첫 시도 통과율과 시도당 GPU 시간이다.

## 하지 않는 것

- 해자 정의를 P1 측정 전에 다시 바꾸지 않는다.
- 미세 표정을 판매 문구의 앞에 두지 않는다.
- 연구 실험을 이유로 `main` 병합을 미루지 않는다.
