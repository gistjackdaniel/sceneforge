# H3 어댑터 개발 계획 (2026-12-02)

[카메라 기준선 결과](2026-12-02-camera-baseline.md)의 H3 실행은 회색 프리비즈 영상 하나를 `<Video 1>`로 주었다. H3는 카메라를 따랐다. 그러나 프리비즈의 딱딱한 모션과 마네킹 같은 외형도 그대로 그렸다. 이 문서는 H3가 입력마다 다른 것을 가져오게 만드는 순서를 정한다.

- 프리비즈에서는 카메라 궤적과 배치만 가져온다.
- 외형은 인물, 물체, 배경의 실사 참조 이미지에서 가져온다.
- 몸짓과 표정의 타이밍은 Kimodo가 만든 4D 씬 메시에서 가져온다.
- 나머지는 텍스트 프롬프트에서 가져온다.

2026-12-07에 첫 줄의 읽기를 고쳤다. 프리비즈의 회색 표면은 가져오지 않는다. 연출한 몸짓과 표정은 타이밍만이 아니라 모두 가져온다. [해자에 맞춘 변경](#해자에-맞춘-변경-2026-12-07)에 있다.

순서는 두 단계다. 먼저 학습 없이 H3가 이미 받는 입력만으로 다시 돈다(A 단위). 그 결과가 판정선에 못 미치는 가족에 대해서만 어댑터를 학습한다(B 단위).

## 결정

1. 프리비즈 영상은 H3의 참조 영상으로 주지 않는다. 카메라와 배치는 제어 영상으로 준다. R0p와 R1은 예외다. R0p는 PDD의 영향을, R1은 프롬프트와 참조 이미지의 효과를 따로 보는 실행이다.
2. 학습 없는 재실행 R0p–R4를 먼저 돈다. 어댑터는 R4가 아래 [판정](#판정)의 선을 넘지 못한 가족을 목표로 학습한다. R4가 모든 선을 넘으면 학습하지 않는다.
3. 어댑터는 처음부터 짜지 않는다. `MiniMax-H3-Fun-Controlnet-Union-2.0`의 제어 분기를 넓혀 만들고, VideoX-Fun의 `scripts/minimax_h3_fun/train_control.py`로 학습한다.
4. 어댑터의 출시 판정은 camera 가족이 아니라 pose와 identity 가족으로 한다. camera는 나빠지지 않아야 하는 조건으로 둔다. 기준선 결과의 판정 3("카메라 어댑터는 내지 않는다")은 그대로다.
5. 샘플링은 8스텝 PDD 증류로 한다. 20스텝 실행은 대조로만 돈다.

## 기준선 실행이 딱딱한 모션을 낸 이유

기준선 실행의 입력은 `apps/editor/scripts/run_h3_ref2va.py`에 있다. 원인 후보는 셋이다.

- **프롬프트가 모션을 유지하라고 지시했다.** `REFERENCE` 문장은 "keep the room layout and the two characters' positions and movements from `<Video 1>`"이다.
- **참조 이미지를 주지 않았다.** `MiniMaxH3ReferenceToVideo` 노드는 `ref_images.ref_image_0`부터 참조 이미지를 받는다. 기준선 그래프는 `ref_videos.ref_video_0`만 연결했다. 외형의 출처가 회색 영상과 텍스트뿐이었다.
- **프롬프트가 H3의 참조 형식이 아니었다.** H3 Ref2VA는 `subject_definitions`, `summary`, `retention_analysis`, `detailed_description`으로 나뉜 프롬프트를 받는다. `retention_analysis`가 참조마다 무엇을 유지할지 적는 자리다. 기준선 프롬프트는 자유 문장 두 개였다.

이 셋이 원인이라는 것은 추론이다. R1이 이 추론을 시험한다.

회색 프리비즈 영상은 카메라, 배치, 관절 움직임, 마네킹 표면을 한 영상에 섞어 싣는다. 프롬프트를 고쳐도 H3가 넷을 얼마나 갈라 읽는지는 알 수 없다. 그래서 R2부터는 프리비즈 영상을 참조에서 뺀다.

참조 영상은 비용도 크다. 1344×768, 192프레임 클립은 영상 토큰이 57,456개다(latent 57프레임 × 24 × 42). 같은 크기의 참조 영상이 같은 수의 토큰을 더한다(계산). 기준선 결과가 스텝당 212초의 원인으로 추론한 것이 이 토큰이다. 참조 이미지는 생성 해상도에서 한 장에 1,008토큰이다.

## 조건 계약

한 신호는 한 경로로만 들어간다.

| 신호 | 에디터의 원천 | 싣는 것 | 싣지 않는 것 | 학습 없는 경로 | 어댑터 경로 |
| --- | --- | --- | --- | --- | --- |
| 카메라 궤적 | 조건 번들 `manifest.json`의 `cameras[]`(`K`, `c2w`) | 시점, 화각, 이동 | 피사체의 모습 | depth 제어 영상의 시차 | Plücker 광선, world position |
| 배치 | 번들 `instance` 채널, 배우의 루트 경로 | 누가 화면 어디에 있는지, 방의 구조 | 관절 움직임, 외형 | depth 제어 영상, 포즈 영상의 위치 | `instance`, world position |
| 외형 | 인물, 물체, 배경의 실사 참조 이미지 | 얼굴, 옷, 재질, 방의 모습 | 자세, 위치 | `<Picture i>`를 `<Subject N>`으로 정의 | 같다. 학습하지 않는다. |
| 몸짓 타이밍 | Kimodo 클립의 SOMA-77 관절(월드 좌표, 30 fps) | 언제 어떤 자세인지 | 옷과 머리카락의 움직임, 무게 이동의 세부 | 포즈 제어 영상 | 포즈 영상, `tracking`, `normal` |
| 표정 타이밍 | 배우의 표정 채널 | 언제 어떤 표정인지 | 얼굴 생김새 | 포즈 영상의 얼굴 점, 프롬프트의 시각 표기 | 정하지 않았다 |
| 그 밖 | 텍스트 프롬프트 | 조명, 분위기, 대사, 소리 | 위 다섯 신호 | `detailed_description` | 같다 |

depth 제어 영상은 이 계약을 완전히 지키지 못한다. 번들의 `depth`에는 배우가 들어 있어서 마네킹 윤곽의 움직임을 같이 싣는다. 배우를 숨기고 렌더한 "배경 depth"는 윤곽을 싣지 않는다. 그러나 배우가 설 자리에 벽과 바닥의 depth를 주므로, 강도가 높으면 모델이 배우를 지울 수 있다(추론). 어느 쪽을 쓸지는 R3에서 비교해 정한다.

4D 씬 메시는 두 가지를 요구하고, 둘은 반대로 당긴다. 몸짓이 정확한 시각에 나와야 하고, 딱딱한 모션은 자연스럽게 고쳐져야 한다. 그래서 잠그는 것과 풀어 주는 것을 나눈다.

- **잠그는 것.** 루트 경로, 키 포즈의 시각, 접촉 프레임이다.
- **풀어 주는 것.** 키 포즈 사이의 보간, 옷과 머리카락의 2차 운동, 무게 이동이다.

학습 없는 단계에서 수단은 제어 강도(`strength`)와 제어 구간(`end_percent`)이다. 구조가 정해지는 앞쪽 스텝에만 포즈를 걸고 뒤쪽 스텝은 모델에 맡긴다. 어댑터 단계의 수단은 [학습 데이터](#b2-학습-데이터)에 있다.

2026-12-04에 이 나눔을 다시 보자는 제안을 [연기의 자연스러움](2026-12-04-performance-naturalness.md)에 적었다. 평가 샷의 배우는 샷의 절반 동안 멈춰 있고, 웹캠 표정은 생성 모델에 닿지 않는다.

### 정밀도와 묶기 (2026-12-06)

[RealGen.der 방향](2026-12-05-realgen-der-direction.md)의 순서 1이다. 위 표의 신호마다 두 가지를 더 적는다. 정밀도는 신호를 얼마나 좁게 따르는지다. 묶기는 신호가 화면의 어느 개체에 붙는지다.

| 신호 | 정밀도 | 묶기 |
| --- | --- | --- |
| 카메라 궤적 | 프레임마다 `K`, `c2w` | 장면 전체에 붙는다. |
| 배치 | 프레임마다. depth 제어 영상은 픽셀 단위다. | `instance` 색과 매니페스트 `instances[].persistentId`. H3는 `instance`를 받지 않는다. |
| 외형 | 예시. 참조 이미지에 보이는 면만 정한다. | `<Picture i>`, `<Subject N>`(`cast.json`의 순서), `subject` 이름, `scene.json`의 `subjects[].name`, `persistentId`, `instance` 색의 사슬이다. 학습 없는 H3는 앞의 둘만 읽는다. |
| 몸짓 타이밍 | 배우와 구간마다 `full`, `keypose`, `root`(이름은 임시). 지금 수단인 제어 강도와 끝 시점은 클립 전체에 하나라서 배우마다 다르게 줄 수 없다. 평가의 PCK와 시차는 `full`을 전제로 잰다. | 매니페스트 `cameras[].people[].persistentId`. 포즈 영상의 색은 OpenPose 관절 색이라 사람을 가르지 않는다. |
| 표정 타이밍 | 정하지 않았다 | 정하지 않았다 |
| 그 밖 | 말로 묘사 | 프롬프트의 `<Subject N>` |

- 두 칸은 아직 매니페스트에 싣지 않는다. 지금 이 값을 읽는 코드가 없다. B1의 어댑터가 `instance`를 읽게 되면 `instances[]`에 `subject` 이름과 정밀도를 더한다.
- 외형의 묶기는 학습 없는 경로에서 프롬프트 문장뿐이다. 그래서 등을 보이는 배우에게 정면 사진이 붙는다. 2026-12-06 프로브의 결과는 [프로브 결과](2026-12-06-realgen-probes.md)에 있다.

### 해자에 맞춘 변경 (2026-12-07)

[로드맵](../SceneForge_3D_Native_Production_Roadmap.md) §0의 해자에 맞춰 이 절의 네 가지를 고친다. 근거는 [해자 점검](2026-12-07-moat-coverage.md)에 있다.

- **기본 정밀도는 `full`이다.** 연출한 몸짓과 표정은 관절과 시각까지 따른다. 위의 "풀어 주는 것" 중 키 포즈 사이의 보간과 무게 이동은 이제 프록시가 정한다. 생성 모델에 남는 것은 옷과 머리카락의 2차 운동, 피부, 조명이다. `keypose`와 `root`는 사용자가 자리표시로 표시한 배우와 구간에만 쓴다.
- **프록시가 먼저 자연스러워야 한다.** 평가 샷의 배우는 샷의 절반 동안 멈춰 있다. 단위 N1이 그것을 고친다.
- **텍스트는 프록시가 싣지 않는 것만 말한다.** 위 표의 "그 밖" 행이 이미 그렇게 적는다. 프롬프트는 그렇지 않았다. `h3_prompt.py`는 제어 영상이 있어도 동작과 시각을 다시 적었다. `--proxy-prompt`가 그것을 뺀다.
- **포즈 제어는 끝까지 건다.** 포즈 제어를 앞쪽 스텝에만 거는 `end_percent`는 모델이 모션을 채우게 하는 수단이었다. `full`에서는 쓰지 않는다. 그래서 [판정](#판정)의 후보는 R4가 아니라 R3s1이다. R4는 대조로 남긴다. A5는 두 실행을 모두 돌리므로 다시 돌릴 클립은 없다.

| 텍스트에 남는 것 | 프록시로 넘기는 것 |
| --- | --- |
| 외형의 출처(`subject_definitions`, `retention_analysis`), 조명과 분위기, 소리 | 카메라 궤적. depth 제어 영상이 싣는다. |
| 몸의 앞뒤(`--facing`). depth와 포즈 영상이 싣지 못한다. | 누가 어디에 있는지. depth와 포즈 제어 영상이 싣는다. |
| 손가락과 무게 이동이 사람 같아야 한다는 문장 | 언제 어떤 자세인지. 포즈 제어 영상이 싣는다. |

## H3가 지금 받는 입력

| 입력 | 한도와 동작 | 출처 |
| --- | --- | --- |
| 참조 이미지 `<Picture i>` | 9장 이하. `ref_image_size`가 `match`면 생성 해상도의 면적으로 줄인다. `max`면 짧은 변 2048까지 쓰고, 토큰이 늘어 몇 배 느려진다. | [H3 모델 카드](https://huggingface.co/MiniMaxAI/MiniMax-H3), ComfyUI `comfy_extras/nodes_minimax_h3.py` |
| 참조 영상 `<Video k>` | 3개 이하. 각 2–15초, 합계 15초 이하. 24 fps, `17k + 5` 프레임으로 자른다. | 같다 |
| 참조 합계 | 이미지, 영상, 오디오를 합쳐 12개 이하. | H3 모델 카드 |
| 프롬프트 형식 | 구역은 `subject_definitions`, `summary`, `retention_analysis`, `detailed_description`, `overall_soundscape`, `non_diegetic_music`의 여섯이다. 참조 영상이 카메라 움직임만 줄 때의 작업 유형은 `reference generation`이다. | [참조 프롬프트 가이드](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md) |
| 제어 영상 | Fun ControlNet Union 2.0. 조건은 Canny, Depth, HED, MLSD, Pose, Scribble, Layout, Gray 여덟 가지다. 마스크 인페인트도 한다. | [Union 2.0 모델 카드](https://huggingface.co/alibaba-pai/MiniMax-H3-Fun-Controlnet-Union-2.0) |
| 제어 영상의 ComfyUI 경로 | `MiniMaxH3FunControlNetApply` 노드. 입력은 `strength`, `start_percent`, `end_percent`, `control_video`, `mask`, `source_video`다. 노드를 이으면 제어가 더해진다. | `nodes_minimax_h3.py`, [ComfyUI 문서](https://docs.comfy.org/tutorials/video/minimax/minimax-h3-fun-controlnet) |
| 제어 분기의 구조 | `control_proj_in` 하나와 제어 블록 10개(0, 5, …, 45층). 블록마다 0으로 초기화한 투영으로 본체에 더한다. 입력은 49채널이다. 제어 latent 24, 가시 마스크 1, 마스크된 영상 latent 24. | Union 2.0 모델 카드, VideoX-Fun `videox_fun/models/minimax_h3_transformer3d_control.py` |
| 제어 분기의 학습 코드 | VideoX-Fun `scripts/minimax_h3_fun/train_control.py`. `--trainable_modules "control"`이 제어 분기만 학습한다. | [VideoX-Fun](https://github.com/aigc-apps/VideoX-Fun) |
| 8스텝 증류 | PDD. euler 샘플러, 시그마 시프트 12/3, 노드가 내는 시그마, CFG 1.0을 써야 한다. 다른 증류 LoRA와 겹쳐 쓰지 않는다. | [alibaba-pai/MiniMax-H3-Acc-LoRAs](https://huggingface.co/alibaba-pai/MiniMax-H3-Acc-LoRAs), [노드 팩](https://github.com/Jalen-Brunson/ComfyUI-MiniMax-H3-PDD-Acc) |

이 표로 바뀌는 것이 둘 있다.

- [로드맵](../SceneForge_3D_Native_Production_Roadmap.md) §5.4와 [프로토콜](../phase0/02-evaluation-protocol.md) §10은 공식 저장소에 학습 코드가 없어서 입력 어댑터의 학습 코드를 직접 짠다고 적는다. 제어 분기의 구조와 학습 코드는 Alibaba PAI의 VideoX-Fun에 있다. 직접 짜는 것은 입력 채널을 넓히는 부분뿐이다. MiniMax 공식 저장소는 이번에 다시 확인하지 않았다.
- 로드맵 §5.4의 경로 4는 depth 렌더를 학습한 입력 어댑터로 넣는다. depth 영상과 포즈 영상은 Union 2.0이 학습 없이 받는다. 숫자 카메라(`K`, `c2w`)를 받는 입력은 여전히 없다.

2차 자료가 하나 있다. 커뮤니티 노드 [ComfyUI-H3-FunControl](https://github.com/wyzborrero/ComfyUI-H3-FunControl)의 저자는 Union 제어 분기가 fl2va 본체에서 학습됐다고 적는다. ComfyUI 공식 문서는 ref2va에서도 돈다고 적는다. ref2va에서의 준수도는 R2가 잰다.

## 학습 없는 재실행

기준선 결과의 "무엇을 돌렸나"를 아래 행들로 바꿔 다시 돈다. 한 행은 앞 행에서 하나만 바꾼다. 샷은 기준선과 같은 다섯 샷, 시드는 0, 해상도는 1344×768, 192프레임이다.

| 실행 | 참조 영상 | 참조 이미지 | 제어 영상 | 프롬프트 | 샘플링 | 보려는 것 |
| --- | --- | --- | --- | --- | --- | --- |
| R0 | 회색 프리비즈 | 없음 | 없음 | 자유 문장 | 20스텝 | 기준선. 이미 돌았다. |
| R0p | 회색 프리비즈 | 없음 | 없음 | 자유 문장 | PDD 8스텝 | PDD가 카메라 준수를 바꾸는가 |
| R1 | 회색 프리비즈 | 배우 A, 배우 B, 방 | 없음 | 참조 형식. `<Video 1>`은 카메라와 배치만 준다고 적는다. | PDD 8스텝 | 프롬프트와 참조 이미지만으로 외형이 붙고 모션이 풀리는가 |
| R2 | 없음 | R1과 같다 | 번들 `depth`, `strength` 1.0 | 참조 형식 | PDD 8스텝 | 참조 영상 없이 카메라가 유지되는가. 스텝 시간이 얼마나 주는가. |
| R3 | 없음 | R1과 같다 | depth 0.3 + 포즈 0.7. depth는 번들 `depth`와 배경 depth 둘 다 돈다. | 참조 형식 | PDD 8스텝 | 몸짓이 정답 시각에 나오는가. 어느 depth가 모션을 덜 묶는가. |
| R4 | 없음 | R1과 같다 | R3에서 포즈의 `end_percent`만 0.6 | 참조 형식 | PDD 8스텝 | 타이밍을 지키면서 모션이 자연스러워지는가 |
| Rref | 없음 | R1과 같다 | 없음 | 참조 형식 | PDD 8스텝 | 끝에서 끝 기준선. 프록시 없이 네 축이 어디까지 가는가(2026-12-07, A7) |
| R3s1p | 없음 | R1과 같다 | depth 1.0 + 포즈 0.7 | 참조 형식에서 제어 영상이 싣는 것을 뺀다 | PDD 8스텝 | 텍스트와 프록시의 충돌이 주는가(2026-12-07, A6) |

- R3의 0.3과 0.7은 커뮤니티 노드 저자가 적은 조합이다. 제어 분기 두 개를 이으면 강도가 더해지므로 합을 1.0으로 둔다(2차 자료). R3에서 강도 조합을 두세 개 더 돌려 고른다.
- R4의 0.6도 같은 저자의 값이다. 제어를 0.6에서 끝내면 구조는 고정되고 질감은 모델이 채운다고 적는다.
- 참조 이미지는 세 장으로 시작한다. 한도는 9장이다. 피사체 하나의 다시점 이미지를 내는 모델을 연결하면 남는 여섯 장을 배우의 측면과 뒷면에 쓴다. 가림 뒤의 신원과 등을 돌린 자세가 그 이미지의 목표다.
- R1의 프롬프트에서 `<Video 1>`의 `retention_analysis` 줄은 `weak_reference`로 적고, 유지하는 것을 카메라 움직임과 피사체 위치로 한정한다.

## 단위와 순서

| id | 단위 | 의존 | 손대는 곳 |
| --- | --- | --- | --- |
| A0 | 실행 환경. PDD 8스텝, 양자화 어텐션, 장비 점검 | 없음 | `apps/editor/scripts/run_h3_ref2va.py`, `check_h3_runtime.py`, `h3_setup.md` |
| A1 | 참조 이미지와 참조 형식 프롬프트 | A0 | `run_h3_ref2va.py`, 프롬프트를 만드는 새 모듈 |
| A2 | 포즈 채널과 배경 depth 수출 | 없음 | `apps/editor/src/domain/render/conditionPasses.ts`, `apps/editor/src/panels/stage/ConditionExport.tsx` |
| A3 | 제어 영상 실행 | A1, A2 | `run_h3_ref2va.py` |
| A4 | pose 측정 도구 | A2 | `apps/editor/scripts/` |
| A5 | R0p–R4 실행, 표, 판정 | A0–A4 | `docs/research/` |
| A6 | 프록시 인지 프롬프트 | A3 | `h3_prompt.py`, `run_h3_ref2va.py` |
| A7 | 끝에서 끝 기준선과 네 축 비교 | A1 | `artifacts/h3-lab/`, 프로토콜 §11 |
| E1 | 수정 보존. 앵커, 마스크 재생성, 합성 | A3 | `run_h3_ref2va.py`, 국소성 측정 스크립트 |
| N1 | 자연스러운 프록시. 정지 제거와 생성 전 검사 | 없음 | 에디터의 모션 타임라인, `apps/editor/scripts/` |
| X1 | 표정 경로 | N1 | `conditionPasses.ts`, `poseKeypoints.ts`, `h3_prompt.py` |
| C1 | 휴대폰 take로 찍은 평가 샷 | 없음 | `evalShots.ts` |
| B1 | 어댑터 구조와 초기화 | A5의 판정 | VideoX-Fun 포크 |
| B2 | 학습 데이터 | A5의 판정 | 정하지 않았다 |
| B3 | 학습 | B1, B2, 빌린 GPU | VideoX-Fun 포크 |
| B4 | 양자화본 이식과 평가 | B3 | ComfyUI 커스텀 노드, `apps/editor/scripts/` |

A1과 A2는 서로 독립이다. A2는 수출 화면의 동작을 바꾸므로 병합 전에 사람 검토를 받는다.

### 배우 교체 (2026-12-03)

A5 전에 평가 샷 다섯의 배우 A와 B를 바꿨다. 이전 배우는 Quaternius의 저폴리 캐릭터이고 손이 주먹 본 하나(`Fist.L/R`)라서 Kimodo 클립의 손가락 관절이 버려졌다.

- 합성 스틸: Z-Image-Turbo(Apache 2.0, ComfyUI 공식 템플릿, 768×1344, 8스텝)가 전신 A-포즈 사진을 그렸다. 실존 인물이 아니다. 한 장에 5초다.
- 메시: 에디터의 사진 액터 경로(`POST /api/photo-avatar`, Pixal3D, Make-It-Animatable, SOMA 몸, ICT-FaceKit)가 스틸마다 SOMA-77 골격(손가락 포함)과 ARKit 표정 52개를 가진 GLB를 냈다. 한 명에 139–146초다.
- 에디터: `phase1Demo.ts`의 `CLASSROOM_CASTS`가 배우 묶음을 표로 갖는다. 평가 샷은 `photoreal`, Phase 1 데모 샷은 그대로 `cartoon`이다. 크기는 `importPhotoActor`처럼 키 1.72 m로 맞춘다. 메시는 `apps/editor/public/meshes/photoreal/`에 있다.
- 실검증: GPU 브라우저로 평가 샷을 열어 손을 편 채 흔드는 손가락과 인사를 확인했다(`.local/verify-editor/runs/photoreal/eval-shots/`). 화면 위의 "매핑되지 않은 본" 경고는 리그 부위 매핑(`skinnedMeshBones`)에 SOMA 이름이 없어서 뜬다. 이전 배우에서도 뜨던 경고이고 조건 번들에는 들어가지 않는다.
- 바뀌는 것: R0과 R0p는 이전 배우의 번들로 돈다. 그래야 R0p가 PDD 하나만 바꾼다. R1부터는 새 배우의 번들이다. 그래서 R0p와 R1 사이에는 배우와 참조가 함께 바뀐다.

### A0. 실행 환경

- [x] 의존 없음.
- [x] 파일: `run_h3_ref2va.py`, `run_h3_ref2va_test.py`, `check_h3_runtime.py`, [h3_setup.md](../../apps/editor/scripts/h3_setup.md).
- [x] 변경: 실행기가 `--pdd <파일>`을 받으면 PDD 레시피로 그래프를 바꾼다. `--attention`이 ComfyUI의 어텐션 백엔드를 고르고, `--models`가 모델 파일을 바꾼다. 점검 스크립트가 장비마다 torch의 CUDA 빌드, 양자화 어텐션, 노드 팩, 모델 파일을 PASS와 FAIL로 낸다.
- [x] 5080에서 점검 스크립트를 돌렸다(2026-12-03). 모든 줄이 PASS이고 `trunk fits vram`만 WARN이다(19.5 GB 트렁크, 15.9 GB 카드). 쓸 수 있는 양자화 어텐션은 `--attention ck`(Comfy Kitchen INT8)다. `sageattention`은 설치하지 않았다. Windows의 스마트 앱 컨트롤이 `triton-windows`의 DLL을 막기 때문이다. 같은 정책이 torch의 `shm.dll`을 한 번 막았다가 다음 실행에서 통과시켰다.
- [x] 5080에서 R0p 스텝 시간을 쟀다. PDD 8스텝은 스텝당 240–253초다. 기준선 20스텝은 212초였다. 클립 하나는 약 36분으로 기준선(72분)의 절반이다. 어텐션은 R0과 같이 pytorch로 둔다. `ck`로 바꾸면 R0과의 비교에 연산 경로가 하나 더 섞이기 때문이다.
- [x] `lowvram patches`: PDD를 붙이면 로그가 트렁크에 "308 patches attached"를 적는다. PDD 없이는 0이다. 스텝이 15% 느려진 것은 오프로드된 모듈에 LoRA를 스텝마다 다시 적용하기 때문으로 본다(추론). 트렁크를 합치지는 않았다.
- [ ] 랩 서버 설치. 순서는 `h3_setup.md`에 있다. 2026-12-02에는 설치하지 못했다. `mark15`가 공개키 뒤에 OTP를 요구해 자동으로 로그인할 수 없었다.
- 검증은 아래 [A0에서 확인한 것](#a0에서-확인한-것)에 있다.

### A1. 참조 이미지와 참조 형식 프롬프트

- [x] 의존: A0.
- [x] 변경: `run_h3_ref2va.py --cast cast.json`이 배우와 방마다 참조 이미지를 `ref_images.ref_image_N`에 잇는다. 프롬프트는 `h3_prompt.py`가 번들의 `scene.json`에서 만든다. 배우와 방이 `<Subject N>`이 되고, Kimodo 클립마다 "From 0.0 s to 4.0 s, …"의 시각 문장이 된다. 동작의 끝은 스팬이 아니라 클립 길이다. 클립은 한 번 재생된 뒤 마지막 포즈를 유지하기 때문이다.
- [x] 형식은 참조 프롬프트 가이드를 따랐다. 여섯 구역을 `키: 문장`으로 쓰고, 작업 유형은 `[reference generation]`, 참조 영상은 `retention_analysis`에서 `weak_reference`다.
- [x] 참조 이미지의 원천: 배우 A와 B를 사실적인 사람으로 바꿨다(위 "배우 교체"). 같은 합성 스틸이 사진 액터 메시의 입력이고 `<Picture 1>`, `<Picture 2>`다. 그래서 메시와 참조의 신원이 같다.
- [x] 방의 참조 이미지: Z-Image-Turbo가 그린 교실 사진 한 장이다. 칠판이 정면, 창이 오른쪽이라 에디터 교실과 배치가 같다고 봤다. R1이 이 전제를 깼다. 칠판을 정면으로 보는 두 샷에서 H3는 3D 교실 대신 방 사진의 구도를 그렸다.
- [x] 결과: R1 다섯 샷. [결과 문서](2026-12-03-h3-untrained-reruns.md)에 있다.
- [x] 검증: 실행 기록이 참조 이미지의 sha256과 프롬프트 전문을 적는다(`artifacts/h3-a5/runs/`). 프롬프트 함수는 `scene.json`과 배역만 읽는다. `h3_prompt_test.py` 4개가 구역 순서, 참조와 피사체의 짝, 클립 길이로 정한 시각, 참조 영상 문장의 유무를 본다.

### A2. 포즈 채널과 배경 depth 수출

- [x] 의존 없음.
- [x] 변경: 조건 번들에 채널 셋을 더한다. `pose_visible`은 가려진 관절을 뺀 `pose`다.
  - `pose`: 관절을 샷 카메라로 투영해 그린 스켈레톤 영상. Union의 Pose 조건은 DWPose 스켈레톤이므로 그 색과 관절 순서를 따른다. 검출기를 쓰지 않으므로 가려진 관절의 위치도 정확하다.
  - `depth_background`: 배우를 숨기고 렌더한 depth. R3의 변형에 쓴다.
- [x] 변경: 매니페스트의 카메라마다 `people`을 싣는다. 배우별로 몸 18점과 손 21점씩, 점마다 월드 좌표, 화면 좌표, 카메라 depth, 가시 여부다. 이름표는 매니페스트의 `pose`에 있다.
- [x] 가려진 관절: 둘 다 수출한다. 점의 픽셀에 다른 인스턴스가 있거나, 배우 자신의 표면이 관절보다 0.15 m 넘게 앞에 있으면 가려진 것이다. R3는 DWPose 학습 분포와 같은 `pose_visible`을 쓴다.
- [x] 대응: `apps/editor/src/domain/render/poseKeypoints.ts`. 몸은 SOMA의 어깨(`Arm`), 팔꿈치(`ForeArm`), 손목(`Hand`), 골반(`Leg`), 무릎(`Shin`), 발목(`Foot`), 눈에서 온다. SOMA에 없는 코와 귀는 눈과 머리 관절에서 정한다. 목은 두 어깨의 중점이다. 손은 `Hand`와 손가락 `2, 3, 4, End`(엄지는 `1, 2, 3, End`)다. 얼굴 68점은 내지 않는다. 관절은 리그의 본에서 이름으로 읽는다. 그래서 SOMA 이름의 리그만 pose를 낸다.
- [x] 검증: `poseKeypoints.test.ts` 6개(대응, 투영, 그리기, 가림). 실검증 이미지는 `.local/camera-baseline/a2-channels-f40.png`다. `rgb` 위의 skeleton이 두 배우의 몸과 손에 맞고, 책상에 가린 B의 정강이가 `pose_visible`에서 빠진다. 다섯 샷의 H3 번들은 192프레임, 79–82초, 1.0–1.1 GB다.

### A3. 제어 영상 실행

- [x] 의존: A1, A2.
- [x] 변경: `--control CHANNEL:STRENGTH[:END]`마다 `MiniMaxH3FunControlNetApply`를 하나씩 잇는다. 사슬은 시그마 시프트 뒤, PDD 앞이다. 노드가 `end_percent`를 적용 시점 모델의 시그마로 바꾸므로, 시프트 뒤에 두어야 샘플러가 쓰는 곡선에서 끊긴다. `--video none`은 참조 영상을 뺀다. 제어 영상, 강도, 구간은 실행 기록에 적는다.
- [x] 모델: `minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors`(4.53 GB)를 받았다.
- [x] 확인할 것: PDD와 제어 분기를 같이 쓸 수 있는지. 같이 돈다. PDD 8스텝에서 `depth` 1.0의 R2가 카메라를 선 안(0.0492 m)에 지켰다. 강도 0.3에서는 참조 이미지에 밀린다.
- [ ] 결과: R2, R3, R3b는 다섯 샷을 돌렸다. 계획에 없던 R3n(방 사진 없음)과 강도 조합 R3s1, R3s2를 더했다. R4는 남았다. [결과 문서](2026-12-03-h3-untrained-reruns.md)에 있다.

### A4. pose 측정 도구

- [x] 의존: A2.
- [x] 변경: `apps/editor/scripts/pose_metrics.py`. 검출기는 rtmlib Wholebody `performance`(RTMW, COCO-WholeBody 133점, CPU onnxruntime)이고 클립당 45–51초다. 수치는 둘이다.
  - 2D PCK. 임계값은 프로토콜 §3대로 이미지 대각선의 0.05다.
  - 몸짓 시차. 정답 관절 궤적과 검출 궤적의 교차 상관이 최대가 되는 프레임 차다. 손목과 발목에서 잰다.
- [ ] 프로토콜 §3의 대표 수치는 3D인 `mpjpe_root`다. 3D 추정기를 고르기 전까지 이 도구의 수치는 보조다.
- [x] 검증: `pose_metrics_test.py` 4개. 3프레임 늦춘 합성 궤적이 시차 3을 낸다. 검출 순서가 바뀌어도 사람 짝이 맞고, 검출이 없으면 틀린 것으로 센다. 시차는 손목을 어깨 중심, 발목을 골반 중심에 대한 상대 위치로 재서 카메라 움직임을 뺀다.
- [x] 바닥: 번들 `rgb`(사실적인 배우)에서 `eval-h-cross` 몸 PCK 0.973, 손 0.933, 시차 0프레임, `eval-p-occlude` 몸 0.965, 손 0.978, 시차 0.5프레임이다. 나머지 샷은 결과 문서에 있다.

### A5. 실행, 표, 판정

- [x] 의존: A0–A4.
- [ ] 변경: R0p–R4 × 5샷 × 시드 0을 돌려 `cam_trans_m`, 2D PCK, 몸짓 시차, 클립당 시간을 한 표에 적는다. 정성 루브릭은 프로토콜 §8을 따른다. R0p–R3b는 끝났고 표는 [결과 문서](2026-12-03-h3-untrained-reruns.md)에 있다. R4와 루브릭이 남았다.
- [ ] 결과: [판정](#판정)의 선마다 통과와 실패. 어댑터의 목표 가족. 중간 판정은 결과 문서에 있다.
- R4의 강도는 R3가 아니라 R3s1에서 가져온다. 계획의 R3 강도(depth 0.3, 포즈 0.7)는 다섯 샷 모두에서 장면을 잃었다. R4는 `--control depth:1.0 --control pose_visible:0.7:0.6`이다.

### 랩 서버로 이어가기 (2026-12-03)

2026-12-03 15:05에 5080에서 멈추고 랩 서버에서 잇는다. 5080에서는 R4가 `eval-h-cross`, `eval-p-occlude` 두 샷까지 나왔다. 그 뒤 두 번째 클립의 VRAM 실패로 체인이 멈췄다.

2026-12-07 갱신. 아래 1–5의 명령은 [h3_setup.md의 "Run on the lab server"](../../apps/editor/scripts/h3_setup.md#run-on-the-lab-server)가 대신한다.
- 번들은 다시 수출하지 않고 5080의 `bundles-photoreal` 다섯 개를 복사한다. `artifacts/h3-a5/bundles-photoreal.sha256`으로 같은 파일인지 확인한다.
- 생성과 측정은 큐 파일과 [h3_queue.py](../../apps/editor/scripts/h3_queue.py)로 돈다. `artifacts/h3-lab/queue-facing.json`은 방향 문장 시험으로, 두 샷 × 두 레시피 × 시드 셋이다. `queue-a5.json`은 아래 4의 남은 클립이다.
- 랩 서버는 INT8 텍스트 인코더를 쓴다. 5080은 NVFP4를 썼다. 그래서 같은 시드도 다른 클립이 된다. 레시피 비교는 한 기계의 클립끼리만 한다. 방향 큐의 시드 0 클립으로 기계 차이를 재고, 시드 차이 안이면 5080 결과와 한 표에 둔다.

1. 설치. `apps/editor/scripts/h3_setup.md`의 순서대로 ComfyUI 0.47.0(`2d06125c9`), 모델 네 개, PDD 파일, Union 2.0 int8(`minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors`)을 받는다. `check_h3_runtime.py`가 모두 PASS인지 본다.
2. 번들. `node apps/editor/scripts/export_conditions.mjs --specs h3-ref2va --out <dir>`로 다섯 샷을 다시 수출한다. 사실적인 배우의 메시는 커밋돼 있다. 수출은 GPU 브라우저로 한 샷에 약 80초, 번들 하나에 약 1 GB다.
3. 참조. `--cast artifacts/h3-a5/cast.json`. 경로는 저장소 기준이므로 저장소 루트에서 돌린다.
4. 실행. 비교를 지키려면 5080과 같은 int8 트렁크, PDD 8스텝, `--attention pytorch`로 돈다. 랩 GPU에서 BF16이나 다른 어텐션을 쓰면 R0p–R3s1을 다시 돌려 같은 조건에서 비교한다. 클립당 시간은 GPU가 달라 비교하지 않는다.
   - R4: `--tag R4 --video none --control depth:1.0 --control pose_visible:0.7:0.6`. 남은 샷은 `eval-both-orbit`, `eval-e-move`, `eval-e-cross`다. 랩 GPU가 달라 비교가 흔들리면 다섯 샷을 다시 돈다.
   - R3s1 나머지 세 샷: `--tag R3s1 --video none --control depth:1.0 --control pose_visible:0.7`. 남은 샷은 `eval-p-occlude`, `eval-e-move`, `eval-e-cross`다. `eval-p-occlude` 시드 0은 2026-12-06에 5080에서 돌았다. 클립은 그 PC의 `.local/camera-baseline/runs/h3-probes/`에, 측정은 `artifacts/h3-probes/metrics/`에 있다.
   - VRAM이 16 GB 안팎이면 클립마다 실행기를 따로 띄운다. 한 프로세스의 두 번째 이후 클립에서 `VRAM grow failed`가 났다(결과 문서의 "비용").
5. 측정. `camera_metrics.py --estimator vggt`, `pose_metrics.py`. 바닥은 새 번들에서 다시 잰다. 기존 측정은 `artifacts/h3-a5/metrics/`에 있다.
6. 루브릭. 블라인드 리뷰어 3명 이상이 R0, R1, R2, R3s1, R4의 identity와 포즈 칸을 매긴다.
7. 판정과 목표 가족을 결과 문서에 적고 이 절의 A5를 닫는다.

### 해자에 맞춘 단위 (2026-12-07)

[해자 점검](2026-12-07-moat-coverage.md)에서 나온 단위다. A6과 A7은 A5와 같은 번들로 돈다.

#### A6. 프록시 인지 프롬프트

- [x] 변경: `run_h3_ref2va.py --proxy-prompt`. depth 제어가 있으면 카메라 구절을, 포즈 제어가 있으면 시각이 붙은 동작 문장과 "stays in place"를 프롬프트에서 뺀다. 실행 기록의 `prompt_delegates`가 뺀 신호를 적는다.
- [x] 검증: `h3_prompt_test.py`의 테스트 2개. 옵션을 끈 프롬프트는 이전과 글자까지 같다.
- [ ] 실행: [queue-proxy-prompt.json](../../artifacts/h3-lab/queue-proxy-prompt.json). `R3s1p`와 `R3s1facep`를 두 샷, 시드 0–2로 돈다. 같은 기계에서 돈 `queue-facing.json`의 `R3s1`, `R3s1face`와 같은 샷, 같은 시드끼리 짝짓는다.
- [ ] 판정(제안): 방향 일치, 몸 PCK, 몸짓 시차, 복제, 첫 프레임 끊김을 견준다. 시드 폭 넘게 나빠지는 것이 없으면 기본으로 켠다. `eval-h-cross`의 B가 번들과 같은 쪽으로 걷는지도 시트에서 본다.

#### A7. 끝에서 끝 기준선

- [ ] 실행: [queue-ref-only.json](../../artifacts/h3-lab/queue-ref-only.json). `Rref`는 참조 이미지와 텍스트만 준다. 다섯 샷, 시드 0이다.
- [ ] 루브릭: 블라인드 리뷰어가 `Rref`와 R3s1을 같은 샷끼리 매긴다. 칸은 [프로토콜](../phase0/02-evaluation-protocol.md) §11의 G0이 적는 넷이다.
- [ ] 수치: `Rref`의 camera와 pose도 잰다. 선 밖일 것으로 본다(추측). R3s1과의 차가 프록시가 주는 지시 준수다.

#### E1. 수정 보존

해자 2의 H3 경로다. 결과는 [12-08 문서](2026-12-08-moat-units.md#e1-수정-보존)에 있다.

- [x] 측정 도구: [edit_locality.py](../../apps/editor/scripts/edit_locality.py)의 `measure`가 프로토콜 §6의 `lpips_out`, 누출 비율, 마스크 안팎의 차를 낸다.
- [x] 앵커: `eval-e-move`의 N1 번들로 만든 R3s1 시드 0 클립이다.
- [x] 마스크: `edit_locality.py mask`가 편집 전후 번들의 `instance`에서 바뀐 개체를 합치고 넓힌다.
- [x] 재생성: `run_h3_ref2va.py --edit ANCHOR MASK`가 첫 제어 노드의 `source_video`와 `mask`를 채운다. Union 2.0의 마스크 입력은 ref2va 본체와 PDD 8스텝에서 돈다(측정). 흰색이 다시 생성할 영역이다.
- [x] 합성: `edit_locality.py composite`다. 마스크 밖은 앵커와 다시 인코딩한 손실(평균 차 1.33–1.39)만큼 다르다(측정).
- [x] 대조: 같은 시드의 전체 재생성이다. 동작 변경에서 마스크 밖 `lpips_out`이 0.204로, 합성의 0.020보다 열 배 크다(측정).
- [x] 편집 셋: 동작 변경과 물체 삭제는 마스크 재생성과 합성으로 된다. 물체 추가는 마스크 재생성이 상자를 그리지 않는다. 전체 재생성의 마스크 안을 붙이면 된다(측정, 시드 하나). 물체는 프롬프트가 이름을 불러야 그려진다. [h3_prompt.py](../../apps/editor/scripts/h3_prompt.py)가 이제 부른다.
- [ ] 붙인 경계의 이음매. 동작 변경에 전체 재생성을 붙이면 윤곽에 테두리가 보인다(관찰). 이음매를 재는 수치와, 경계 띠만 다시 생성하는 두 번째 패스가 남았다(제안).
- [ ] 그림자와 머리카락의 경계(로드맵 §4.4). 이번 편집 셋의 시트에서는 보이지 않았지만 따로 겨냥해 보지 않았다.

#### N1. 자연스러운 프록시

결과는 [12-08 문서](2026-12-08-moat-units.md#n1-정지를-없앤다)에 있다.

- [x] [12-04 문서](2026-12-04-performance-naturalness.md)의 순서 1과 2다. 클립이 끝난 뒤의 정지를 없애고, 정지 비율과 접지 중 발 속도와 저크를 잰다. 정지는 49–74%에서 0–1%가 됐다. `eval-h-cross`의 B는 걷는 동안 발이 미끄러진다(0.571 m/s).
- [x] 생성 전 검사로 둔다. `motion_naturalness.py --max-still 0.2`다. 20%는 제안이다.
- [ ] 걷기 클립의 발 미끄러짐. 걷기 구간을 늘리거나 Kimodo 후처리를 켜서 다시 만든다.

#### X1. 표정 경로

결과는 [12-08 문서](2026-12-08-moat-units.md#x1-표정-경로)에 있다.

- [x] 12-04 문서의 순서 3이다. 샷의 표정 트랙을 재생, 수출, 매니페스트, 프롬프트가 읽는다. 웹캠 표정을 트랙으로 녹화한다.
- [x] 측정: `expression_timing.py`와 `expression_landmarker.mjs`. 미리보기에서 미소는 읽히고(상관 0.79) 놀람은 읽히지 않는다.
- [x] 시험: 프롬프트의 표정 시각과 `pose_visible`의 얼굴 점 모두 생성한 얼굴을 움직이지 못했다. 표정 없는 대조와 차가 0.1 안쪽이다(시드 하나).
- [ ] 다음 시험(제안): 얼굴이 250 px 넘는 가까운 샷, 몸동작이 없는 표정 구간, 무표정 참조 사진.

#### C1. 휴대폰 take로 찍은 평가 샷

2026-12-08: 하지 않았다. 저장소의 휴대폰 take는 모두 시뮬레이션이다. 사람이 휴대폰을 들고 찍어야 한다.

- [ ] 평가 샷 하나 이상을 휴대폰으로 찍은 take(`source: "record"`)로 생성한다. 지금 다섯 샷의 카메라는 선형 키다([evalShots.ts](../../apps/editor/src/domain/sceneAuthoring/evalShots.ts)).
- [ ] 손으로 든 궤적에서 camera 가족이 선 안에 남는지 본다.

### B1. 어댑터 구조와 초기화

설계 제안이다. A5의 판정이 목표 가족을 정한 뒤에 확정한다.

- 본체는 얼린다. 학습하는 것은 제어 분기뿐이다. 로드맵 §5.4가 제안한 "백본을 얼리고 옆에 붙이는 컨트롤러"와 같은 구조다.
- 출발 가중치는 Union 2.0이다. 제어 블록 10개와 `control_proj_in`의 기존 49채널 열을 그대로 쓴다.
- 새 채널은 `control_proj_in`의 입력을 넓혀 받는다. 새 열은 0으로 초기화한다. 그러면 학습 시작 시점의 출력이 Union 2.0과 같다(계산).
- 기존 제어 latent 24채널에는 R3에서 고른 depth를 넣는다. depth는 Union 2.0이 이미 아는 조건이다.

| 새 입력 | 인코딩 | 겨냥하는 실패 |
| --- | --- | --- |
| 포즈 영상 | 영상 VAE, 24채널 | 몸짓 타이밍 |
| `normal` | 영상 VAE, 24채널 | 앞뒤 구분. 2D 스켈레톤과 depth는 등을 돌린 사람과 마주 선 사람을 가르지 못한다. 2026-12-06 정정: `normal`도 가르지 못한다. 앞뒤는 `tracking`에 있다([프로브 결과](2026-12-06-realgen-probes.md#다음), 측정). |
| `instance` | 영상 VAE, 24채널 | 참조 이미지와 사람의 짝. 기준선의 `eval-h-cross`에서 두 배우의 셔츠 색이 바뀌었다. |
| `tracking` | 영상 VAE, 24채널 | 표면의 시간 대응, 가림 뒤의 신원 |
| world position | 영상 VAE, 24채널 | 월드 좌표의 배치, 접촉 |
| Plücker 광선 | VAE 없이 latent 격자로 내린다 | 카메라. 지금 선 안이므로 마지막에 더한다. |

- 채널은 한꺼번에 더하지 않는다. A5가 실패로 판정한 가족의 채널부터 더한다. 프로토콜 §10의 `2-depth`와 `3-dar`는 이 표의 두 지점이다.
- 학습 중 채널 묶음마다 따로 0으로 떨어뜨린다. 추론에서 일부 채널만 줘도 돌게 하려는 것이다. VideoX-Fun은 배치의 10%에서 제어 latent를 0으로 둔다.
- `control_apply_audio`는 `false`로 둔다. 제어가 오디오 행에 닿지 않는다.
- 확인할 것: Plücker를 latent의 시간 격자에 내리는 규칙. H3 VAE는 17프레임을 latent 5프레임으로 줄인다.

### B2. 학습 데이터

정하지 않았다. 후보는 셋이다.

| 후보 | 조건의 정확도 | 걸리는 것 |
| --- | --- | --- |
| 에디터 씬의 실사 렌더(`4-code`) | 정확하다 | `4-code` 렌더 경로가 아직 없다. 실사감이 낮으면 어댑터가 CG 모양을 배운다. |
| 실사 영상과 추정한 조건 | 추정 오차가 있다 | 학습 조건은 추정, 평가 조건은 렌더라서 분포가 다르다. |
| 게임 엔진 G-buffer 데이터 | 정확하다 | 로드맵 참고 21의 AnyGameRenderer 방식이다. 데이터를 구해야 한다. |

딱딱한 모션을 고치려면 제어 신호를 일부러 망가뜨려 학습한다(설계 제안, 검증하지 않았다). 실사 영상의 포즈를 SOMA 리그로 옮기고 저역 통과시켜 프리비즈처럼 만든다. 그것을 제어 신호로 쓰고 원본 실사 영상을 정답으로 둔다. 어댑터는 딱딱한 제어에서 자연스러운 영상으로 가는 대응을 배운다. 키 포즈의 시각은 망가뜨리지 않는다.

2026-12-07에 쓰는 범위를 좁혔다. 이 학습은 `keypose`와 `root`로 표시한 구간과 프록시의 겉모습(저폴리 윤곽)에만 쓴다. 연출한 연기는 `full`로 따르므로, 그 타이밍과 보간을 망가뜨린 제어로 학습하지 않는다. [해자 점검](2026-12-07-moat-coverage.md)의 "적응형 참조 열화"가 이 항목이다.

라이선스 조건은 로드맵 §5.4를 따른다.

### B3. 학습

- VideoX-Fun은 FSDP `FULL_SHARD`를 권한다. BF16 본체가 약 62 GB, Qwen3-VL 인코더가 약 62 GB라서 한 GPU에 가중치가 다 올라가지 않는다.
- 예시 스크립트 `train_control.sh`의 값은 학습률 2e-5, 배치 1, 311프레임이다.
- 텍스트 인코더 출력은 미리 계산해 둘 수 있다. `scripts/minimax_h3/generate_ref2va_request_cache.py`가 있다. 학습 중 인코더를 내릴 수 있는지는 확인하지 않았다.
- 학습 GPU는 빌린다(로드맵 §5.4). Union의 학습 시간은 공개 자료에서 찾지 못했다.

### B4. 양자화본 이식과 평가

- ComfyUI의 제어 분기 로더는 `control_in_dim`을 49로 고정한다(`comfy_extras/nodes_model_patch.py`). 넓힌 어댑터는 그 로더로 읽을 수 없다. 로더와 적용 노드를 커스텀 노드로 따로 둔다.
- 평가는 제품이 쓰는 양자화본과 BF16 둘 다에서 한다. 두 수치의 차가 양자화 오차다(로드맵 §5.4).

## 판정

수치는 팀이 확인하기 전의 제안이다. 비교는 프로토콜 §11의 공통 규칙을 따른다. 같은 샷끼리 짝을 짓고 부트스트랩 95% 구간을 쓴다.

| 가족 | 수치 | R4가 넘어야 하는 선 |
| --- | --- | --- |
| camera | 5샷 평균 `cam_trans_m` | H3 바닥 + 0.05 m(0.0628 m) 이하. 프로토콜 §10과 같은 선이다. |
| pose 타이밍 | 몸짓 시차의 샷 중앙값 | 2프레임(24 fps에서 83 ms) 이하 |
| pose 위치 | 2D PCK | 번들 `rgb`에서 잰 바닥 − 10퍼센트 포인트 이상 |
| identity | 정성 루브릭 "신원" 중앙값 | 다섯 샷 모두 4 이상 |
| 모션 | 정성 루브릭 "포즈" 중앙값 | R0보다 1점 이상 높다 |
| cost | 클립당 시간 | 적기만 한다 |
| 동시 통과 | camera, pose 타이밍, pose 위치를 한 클립이 함께 넘는가. 선은 샷마다 그 샷의 바닥에서 잰다. | 선을 정하지 않았다. 다섯 샷 중 몇 샷인지 적는다. |
| 끝에서 끝 대비 | 루브릭의 지시 준수(포즈, 접촉, 카메라), 시간 안정, 자연스러움, 실사감 | 네 축 모두 `Rref`보다 낮지 않다. 프로토콜 §11의 G0이다(2026-12-07 제안, 팀 확인 전). |

- identity의 정량 도구(`id_occ`)는 아직 없다. 생기면 루브릭을 대신한다.
- 동시 통과는 [joint_pass.py](../../apps/editor/scripts/joint_pass.py)가 센다(2026-12-06 제안). 가족별 평균이 선 안이어도 한 클립이 모든 선을 함께 넘는 경우는 드물 수 있다. 12-03 측정에서 함께 넘은 클립은 R1 `eval-p-occlude` 하나다(포즈까지 잰 28클립 중). 2026-12-06의 14클립에서는 없다. R3s1 시드 0은 `eval-both-orbit`에서 camera, `eval-h-cross`에서 pose 위치, `eval-p-occlude`에서 세 가족 모두 실패한다([프로브 결과](2026-12-06-realgen-probes.md#동시-통과)).
- 모션의 자연스러움은 프로토콜 §8에 "자연스러움" 칸으로 더했다(2026-12-06 제안, 팀 확인 전). 이전에는 "포즈" 칸의 3점("관절이 꺾이거나 미끄러진다")이 가장 가까웠다.

어댑터의 출시 판정은 이렇게 바꾼다. 어댑터를 붙인 H3가 R4보다 목표 가족의 대표 수치에서 유의하게 낫고, 나머지 가족이 위 선 안에 남을 때만 낸다.

## A0에서 확인한 것

이 문서를 쓴 PC는 RTX 2080 Ti 11GB, 드라이버 560.94, torch 2.14.1+cu126, ComfyUI 0.47.0이다. 5080과 랩 서버에서는 아무것도 돌리지 않았다.

- **단위 테스트.** `apps/editor/scripts`에서 `python -m unittest run_h3_ref2va_test camera_metrics_test camera_baseline_table_test`가 11개를 통과한다. 새 테스트 3개는 기본 레시피가 그대로인지, PDD 레시피가 euler와 PDD 노드의 시그마와 12/3 시프트를 쓰는지, `.gguf` 파일이 GGUF 로더로 가는지를 본다.
- **점검 스크립트.** 이 PC에서 `cuda kernels`와 `attention` 두 줄이 FAIL이고 종료 코드가 1이다. torch가 cu126이라 ComfyUI가 양자화 CUDA 커널을 끈다. `sageattention`도 없다.
- **PDD 그래프.** 실행기를 `--pdd`로 이 PC의 ComfyUI에 돌렸다. 입력은 P0의 회색 클립을 384×224, 39프레임으로 줄인 번들이고 모델은 Q3_K_M GGUF다. ComfyUI가 그래프를 받았다. PDD 노드는 `partition check ok: ref2va file on ref2va model`, `steps=8 blocks=4,4,4,4,4,4,4,4, 258 lora modules, heads fused`, `pruned model: 50 adaln modules rebased onto the ref2va curve basis`를 로그에 남겼다.
- **8스텝 완주.** 실행기가 종료 코드 0으로 끝나고 영상과 기록을 썼다. 영상은 39프레임, 384×224, 24 fps이고 32 kHz 스테레오 오디오가 있다. 기록의 `sampler`는 `euler`, `scheduler`는 `pdd`, `steps`는 8이다. 접촉 시트에서 출력은 색이 있는 교실이고 칠판, 교탁, 창문의 자리가 회색 입력과 같다. 출력의 화각은 입력보다 넓다. P0 기록이 적은 것과 같은 현상이다.
- **시간.** 클립 하나에 911초다(실행 1회, 모델 적재 포함). 4–8스텝은 스텝당 39–62초였다. 2스텝과 3스텝은 267초와 300초였는데, 그 사이에 점검 스크립트와 단위 테스트를 같은 GPU에서 돌렸다. 무엇이 스텝 시간을 묶는지는 재지 않았다. 이 수치는 그래프가 도는지 본 것이고 속도 비교가 아니다.
- **보지 않은 것.** 39프레임은 H3의 학습 범위(약 124–362프레임)보다 짧다. 화질과 카메라 준수는 이 실행으로 판단하지 않는다. INT8 트렁크와 `--attention ck`, `--attention sage`는 이 PC에서 돌 수 없어 돌리지 않았다.

영상과 접촉 시트는 [artifacts/h3-pdd-smoke/](../../artifacts/h3-pdd-smoke/)에 있다. 실행 기록과 ComfyUI 로그는 그 PC의 `.local/h3-pdd-smoke/runs/`에만 있다. 그 기록의 `graph` 칸은 PDD 실행인데도 "turbo LoRA off"라고 적었다. 실행기는 이제 PDD 실행에 "PDD recipe"라고 적는다.

## 아직 증명되지 않은 것

- 기준선의 딱딱한 모션이 프롬프트에서 왔는지. R1에서는 모션이 풀렸지만(관찰) 카메라와 타이밍도 함께 풀렸다. 루브릭으로 매기지 않았다.
- 제어 분기 두 개를 이었을 때 화질이 유지되는지. 루브릭으로 매기지 않았다.
- 5080에서 양자화 어텐션(`--attention ck`)을 켠 스텝 시간.
- 표정을 어느 채널로 넣을지. 프레임별 값은 이제 매니페스트로 수출된다. 텍스트와 얼굴 점은 머리가 116 px인 샷에서 생성한 얼굴을 움직이지 못했다([X1](2026-12-08-moat-units.md#x1-표정-경로)).
- 다시점 참조 이미지가 가림 뒤의 신원을 고치는지.
- 학습 데이터와 학습 GPU.
- 랩 서버의 GPU, 드라이버, 디스크. 로그인하지 못해 보지 못했다.
- `--proxy-prompt`가 텍스트와 프록시의 충돌을 줄이는지. 클립을 만들지 않았다.
- 물체 추가를 마스크 재생성 한 번으로 하는 법. 12-08에는 마스크 안에 상자가 그려지지 않았다. 동작 변경과 삭제는 됐다([E1](2026-12-08-moat-units.md#e1-수정-보존)).
