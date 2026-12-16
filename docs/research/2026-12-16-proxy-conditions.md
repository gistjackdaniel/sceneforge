# 3D 프록시로 영상을 만들 때 어떤 조건을 어떻게 넣는가 (2026-12-16)

R2g5p(`depth` 1.0, 회색 프록시 0.5, 월드뷰 배경)는 등을 보이는 배우를 정면으로 뒤집는다([확인](2026-12-14-proxy-reference.md#r2g5p-확인-2026-12-16)). 사용자는 normal, depth, instance, 프록시를 함께 참조하자고 제안했다. 이 문서는 그 제안을 우리 측정과 논문에 맞대어 보고, 랩 서버에서 돌릴 순서를 적는다.

논문은 원문을 받아 읽었다. 서베이의 표에서만 옮긴 것은 따로 표시한다. 우리 쪽의 새 생성 결과는 없다.

## 판정

1. **방향은 맞다. 다만 앞뒤를 가르는 채널은 normal이 아니라 `tracking`이다.** 몸 표면의 어느 점인지를 색으로 적은 맵이고, 논문에서는 canonical correspondence나 canonical coordinate map이라고 부른다. 번들이 이미 내보낸다. BodyBridge에서 normal 맵을 이것으로 바꾸면 가까운 보행자의 앞뒤 뒤집힘이 21.6% 줄고, depth와 함께 쓰면 27.2% 준다.
2. **normal은 빼지 않고 함께 준다.** 하는 일이 다르다. DAR에서는 `tracking`, 월드 위치, normal 가운데 하나만 빼도 PSNR이 3.5–4.5 dB 떨어진다. 코드로 움직이는 엔진을 쓰는 MemoRenderer는 normal, instance, 월드 좌표, canonical 좌표 넷을 함께 준다. 제안한 조합에 가장 가까운 선행 연구다.
3. **instance는 누가 누구인지를 가른다.** 앞뒤는 싣지 않는다. 두 배우의 외형이 바뀌는 실패에 쓴다.
4. **지금 H3의 제어 분기에는 normal과 instance를 받는 자리가 없다.** Union 2.0이 학습한 조건은 Canny, Depth, HED, MLSD, Pose, Scribble, Layout, Gray 여덟이다. Layout은 배우마다 색을 달리한 박스다. normal을 그대로 넣는 것은 학습하지 않은 입력이다.
5. **학습 없이 먼저 해 볼 길이 둘 있다.** H3로 프록시를 그리는 시스템 셋(Code Video Model, Code World Model, SolarRenderer)이 모두 프록시의 한 프레임을 자세와 방향을 지킨 채 실사 그림으로 바꿔 함께 준다. 뒤의 둘은 첫 프레임이다. 그리고 SolarRenderer가 H3용 구조 LoRA를 공개했다. 우리 회색 프록시, 그리고 `instance`에 스켈레톤을 겹친 영상이 그 LoRA가 학습한 입력이다.

## 우리 번들에서 앞뒤는 어디에 있는가

[facing-channels.jpg](../../artifacts/moat-units/w1/sheets/facing-channels.jpg)는 같은 배우의 등(위)과 정면(아래)을 모든 채널로 자른 것이다. 배우 픽셀의 평균색을 프레임 0에서 쟀다(측정).

| 배우 | 방향 | `normal` 평균 RGB | `tracking` 평균 RGB |
| --- | --- | --- | --- |
| A, `eval-k1-high` | 정면 | 164, 135, 218 | 138, 134, **153** |
| A, `eval-k1-h-cross-high` | 정면 | 116, 136, 225 | 125, 136, **158** |
| A, `eval-p-occlude` | 등 | 162, 140, 219 | 117, 133, **87** |
| B, `eval-k1-high` | 정면 | 146, 135, 223 | 134, 135, **157** |
| B, `eval-k1-h-cross-high` | 등 | 131, 133, 225 | 115, 152, **81** |

- `normal`의 평균은 방향을 가르지 못한다. 보이는 면은 가슴이든 등이든 카메라를 향하기 때문이다. 12-06의 측정과 같다([프로브 결과](2026-12-06-realgen-probes.md#다음)).
- `tracking`의 파란 값은 정면 153–158, 등 81–87이다. 몸 전체의 색이 달라서 작은 배우에게도 남는다(추론).
- **제안에 유리한 점이 하나 있다.** high 프록시의 normal에는 얼굴과 뒷머리의 요철이 또렷하다(관찰). BodyBridge의 normal은 얼굴과 머리카락이 없는 SMPL 몸이라 그 단서가 없다. 그래서 우리 프록시에서는 normal이 논문보다 나을 수 있다. 재 보아야 안다.
- 반대되는 점도 있다. 회색 프록시에도 얼굴과 뒷머리가 보이는데 0.5 세기에서 H3는 정면을 그렸다. 단서가 있다는 것과 모델이 따른다는 것은 다르다.

## 다른 시스템은 무엇을 어떻게 넣는가

### 에이전트나 코드가 장면을 짓는 시스템

| 시스템 | 장면을 짓는 쪽 | 영상 모델에 주는 조건 | 넣는 길 | 학습 |
| --- | --- | --- | --- | --- |
| [Code Video Model](https://code-video-model.github.io/) | 코딩 에이전트, Three.js | 프록시 영상, 대표 프레임을 실사로 바꾼 그림, 문장 | H3 참조 영상. 첫 25% 스텝에만 | 없다 |
| [Code World Model](https://arxiv.org/abs/2608.25927) | 코딩 에이전트, 게임 엔진 | depth와 의미 ID를 합친 336×192 영상, 실사 첫 프레임, 문장 | H3 참조 영상과 LoRA(rank 128) | 5초 클립 9,420개, H800 8장 |
| [SolarRenderer](https://arxiv.org/abs/2610.28630) | 엔진이나 에이전트 | 구조 영상 하나(회색 블록아웃, 의미 맵, depth, 물체 마스크와 스켈레톤, SMPL 몸), 첫 프레임, 문장 | H3 참조 영상과 LoRA(rank 384) | 13.6만 개. 가중치와 코드 공개 |
| [MemoRenderer](https://arxiv.org/abs/2611.37359) | 코딩 에이전트와 엔진 | normal, instance, 월드 좌표, canonical 좌표, 첫 프레임, 문장 | 채널 결합(16에서 80채널) | Wan2.1-1.3B, UE와 Blender 2만 클립 |
| [Programmable World Model](https://arxiv.org/abs/2609.10540) | 프로그램이 상태를 굴린다 | 3D 박스에 그린 신원, 종류, 움직이는 방향 맵과 카메라 | ControlNet 분기 | LingBot-World |
| [LiVER](https://arxiv.org/abs/2604.07966) | LLM 에이전트, Blender | 확산, 거친 반사, 매끈한 반사 렌더(조명) | 인코더와 어댑터 | Wan2.2-5B |
| VideoCoCo, Video-Coder, AnyGameRenderer(서베이의 표) | 코딩 에이전트 | 클레이나 화이트박스 초안 영상 | 초안 편집, 얼린 H3 참조, H3 참조와 LoRA | 다르다 |

### 사람이나 시뮬레이터가 장면을 짓는 시스템

| 시스템 | 조건 | 넣는 길 | 우리에게 걸리는 결과 |
| --- | --- | --- | --- |
| [BodyBridge](https://arxiv.org/abs/2610.24436) | depth, SMPL 표면 대응 | Cosmos 2B의 몸 분기와 depth 분기를 더한다(1.0, 0.5) | 앞뒤 뒤집힘은 depth만 0.530, 둘을 합치면 0.162다(가까운 트랙 390개) |
| [DAR](https://arxiv.org/abs/2608.00094) | `tracking`, 월드 위치, normal, 카메라 광선 | 넓힌 카메라 분기와 LoRA(rank 256), Wan2.2-5B | 월드 위치를 depth로 바꾸면 PSNR이 1.26–1.55 dB 떨어진다 |
| [OmniStage](https://arxiv.org/abs/2612.06925) | normal, instance 색, 참조 사진에도 같은 instance 색 | 채널 결합과 LoRA(rank 64), Wan2.2-14B | 참조 사진과 사람을 색으로 묶는다. 앞뒤와 depth 비교는 없다 |

[서베이](https://arxiv.org/abs/2612.02428)의 54개 시스템을 넣는 길로 세면 H3 참조 경로 14, 입력 결합 18, 병렬 제어 분기나 어댑터 13, 다른 문맥 토큰 4, 교차 어텐션 3, 기타 2다. 같은 H3에서 참조 경로와 ControlNet 분기를 견준 수치는 제어 48.0 대 46.8, 화질 59.6 대 60.2다(SolarRenderer).

### 여기서 읽히는 것

- **방향은 세 길로 들어간다.** 구조 채널, 첫 프레임 그림, 문장이다. Code World Model은 첫 프레임을 만들 때 "object orientations"를 지키라고 시키고, SolarRenderer의 안내는 구조 영상을 보고 인물의 수와 facing을 문장에 쓰라고 한다. 우리는 구조 채널만 쓰고 있었다. 첫 프레임이 없고, 방향 문장은 12-16에야 R2g5p에 붙였다.
- **참조 사진이 정면뿐인 것도 원인일 수 있다(추론).** [ReImagine](https://arxiv.org/abs/2604.19720)은 앞 사진과 뒤 사진을 따로 준다. 12-06에 넣어 본 뒤 사진은 다른 사람의 것이었고 고치지 못했다.
- **채널을 더한다고 늘 낫지는 않다.** DAR의 LoRA에서 normal 하나는 22.16 dB인데 normal과 depth 둘은 21.26 dB다. 셋을 갖춘 전체가 23.22 dB다. 조합마다 재야 한다.
- 앞뒤 뒤집힘을 사람에 대해 잰 곳은 BodyBridge뿐이다. 보행자, 한 시뮬레이터, 2B 모델의 결과이고 H3의 것이 아니다.

## 랩 서버에서 할 순서 (제안)

앞 단계가 방향을 고치면 뒤의 학습은 범위가 준다. 판정은 같다. `eval-p-occlude`의 A와 `eval-k1-h-cross-high`의 B가 등을 보인다. 정면 샷 `eval-k1-high`의 따라하기 1.00과 카메라 오차가 나빠지지 않는다.

0. [ ] **R2g5pf.** 방향 문장을 붙인 R2g5p다. 5080에서 도는 중이다. 결과는 [R2g5p 확인](2026-12-14-proxy-reference.md#r2g5p-확인-2026-12-16)에 적는다.
1. [ ] **첫 프레임을 실사로 바꿔 준다.** 프록시의 프레임 0을 이미지 편집 모델로 바꾼다. 카메라, 자리, 자세, 방향은 그대로 두고 배우의 외형은 참조 사진을 따른다. 먼저 그 그림에서 A가 등을 보이는지 본다. 거기서 뒤집히면 영상까지 가지 않는다. 방의 회색조도 함께 풀릴 수 있다(추론). 실행기에 첫 프레임 인자가 필요하다.
2. [ ] **SolarRenderer의 LoRA.** 구조 영상을 한 번에 하나씩 바꿔 같은 샷을 돌린다.
   - 학습한 입력: 회색 프록시, `instance` 색 위에 스켈레톤을 그린 영상.
   - 학습하지 않은 입력: `normal`(논문이 결과 그림을 보인다), `tracking`(논문에 없다).
   - 받는 영상은 1344×768, 24 fps, 158프레임 이상이라 우리 번들(192프레임)이 그대로 맞는다. 학습에 배우별 참조 사진이 없었다. 신원은 첫 프레임이 싣는다. 우리 `cast`와 함께 쓸 수 있는지는 모른다.
   - 아래 라이선스를 먼저 확인한다. 가중치는 받지 않았다.
3. [ ] **그래도 뒤집히면 채널을 학습한다.** [B1](2026-12-02-h3-adapter-plan.md#b1-어댑터-구조와-초기화)의 순서를 `tracking`, `normal`, `instance`로 둔다. `depth`는 그대로 둔다. 네 팔로 견준다: `depth`만, `depth`와 `normal`, `depth`와 `tracking`, 셋 모두. 둘째와 셋째 팔의 차이가 사용자의 제안과 이 문서의 판정 1을 가른다.

| 학습 선례 | 모델 | 데이터 | 장비와 시간 |
| --- | --- | --- | --- |
| BodyBridge | Cosmos 2B의 제어 분기 | 1,650클립 | A100, 분기마다 약 24 GPU시간 |
| DAR | Wan2.2-5B, LoRA | 자산 묶음 다섯 종류 | H100 80 GB 2장, 약 36시간 |
| Code World Model | H3 33B, LoRA | 9,420클립 | H800 8장, 3,534스텝 |

H3 33B를 학습하려면 80 GB급 GPU 여러 장이 필요할 것으로 본다(추론). 랩 서버의 GPU 수와 메모리를 먼저 적는다.

옮길 번들은 셋이다. `.local/w1/bundles`에 있고 체크섬은 [bundles-w1.sha256](../../artifacts/h3-lab/bundles-w1.sha256)이다. 설치와 큐는 [h3_setup.md](../../apps/editor/scripts/h3_setup.md#run-on-the-lab-server)를 따른다.

## 해자에 비추어

normal, instance, `tracking`은 편집할 수 있는 3D 씬에서만 정확하게 나온다. 원본 영상에서 추정하면 오차가 있고, 배우의 방향이나 카메라를 바꾼 뒤의 값은 추정할 영상이 없다. 씬은 어느 배우가 언제 등을 보이는지도 안다. 그래서 같은 사실을 채널, 첫 프레임, 문장에 한 번에 실을 수 있다(추론). 채널을 넣는 일 자체는 위 시스템들이 이미 한다. 해자는 채널의 수가 아니라 고친 씬에서 다시 나오는 정확한 값이다.

## 라이선스: 사용자가 확인할 것

- MiniMax H3 Community License는 허용 지역에서 EU, 영국, 대한민국, 미국을 뺀다([원문](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE)). [로드맵](../SceneForge_3D_Native_Production_Roadmap.md) §5.4는 팀이 한국 사용을 따로 허가받았고 사용자 PC의 양자화본까지 덮는다고 적는다.
- 그 허가가 **랩 서버**에서의 사용, **LoRA 학습**, **SolarRenderer처럼 남이 만든 파생 가중치**까지 덮는지는 문서에 없다. SolarRenderer의 가중치도 같은 라이선스이고 README가 같은 제외 지역을 적는다.

## 확인하지 못한 것

- BodyBridge의 normal 단독, 스켈레톤 단독의 앞뒤 뒤집힘 비율. 그림에만 있다. 코드와 가중치는 공개하겠다고만 적혀 있다.
- SolarRenderer가 사람의 방향을 얼마나 지키는지. 논문에 그 수치가 없다.
- 구조 LoRA와 Union 2.0 제어 분기를 함께 쓰는 조합. 시험한 곳을 찾지 못했다.

## 정정

[12-05 문서](2026-12-05-realgen-der-direction.md#3-학습은-묶기에-쓴다)는 BodyBridge의 18%를 앞뒤 뒤집힘이라고 적었다. 원문의 18.4%는 몸의 좌우가 통째로 바뀌는 비율이다. 앞뒤는 21.6%(단독)와 27.2%(depth와 함께)다.
