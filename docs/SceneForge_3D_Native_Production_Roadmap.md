---
title: "SceneForge — 3D-Native Generative Production 최소 기능 PRD"
version: "0.2"
status: "현재 기준 / 최소 기능 PRD"
updated: "2026-12-01"
source: "2026-10-29~30 SceneForge 아키텍처 및 경쟁 제품에 관한 대화"
---

# SceneForge — 3D-Native Generative Production 최소 기능 PRD

이 문서가 현재 기준이다. 에디터의 현재 상태와, 이전 통합 계획에서 보류한 범위(노드 그래프, 부분 재렌더, 멀티컷 IDE)는 [docs/sceneforge_PRD_full.md](sceneforge_PRD_full.md)에 있다. 최소 기능이 되기 전에는 그 범위를 구현하지 않는다.

> **North Star**  
> SceneForge는 **3D 제작 데이터의 편집 가능성과 수정 재현성을 유지하면서**, 음성으로 복수 인물·에셋의 행동을 연출하고 휴대폰으로 촬영한 카메라 움직임을 결합해, 생성형 모델로 최종 영상을 완성하는 **3D-native AI production system**을 지향한다.

**문서 목적:** 이 문서가 제품 설계, 모델 연구, 기술 검증, 개발 우선순위의 기준이다.  
**주의:** 아래의 `[확정 원칙]`은 대화에서 정리한 지향점이지 구현 완료를 뜻하지 않는다. `[설계 제안]`과 `[미결정]`은 실험 및 팀 논의를 통해 확정한다.

---

## 0. Executive Summary

### 반드시 가져갈 두 가지 능력

1. **3D-native, constraint-preserving generative rendering**  
   Mesh, rig, material, groom, facial controls, animation, camera, lighting, 객체 ID 등 **3D 제작 데이터 자체가 영속적으로 남아야 한다**. 생성 모델은 단순히 3D를 렌더링한 RGB/MP4를 참조하는 수준을 넘어 **기하·재질·표면 대응·객체 관계 등 구조적 3D 정보를 조건으로 활용**해야 한다. 감독이 지정한 세부 속성은 필요할 때 결정적으로 보존할 수 있어야 한다.
2. **Speech-directed, multi-actor 4D editing**  
   음성 명령을 여러 인물·에셋의 **명시적인 pose sequence, motion, contact event, object transform**으로 변환하고, 별도 휴대폰 모듈에서 취득한 **6DoF camera pose sequence**와 하나의 시간축에서 동기화한다. 생성된 영상에서도 객체의 identity와 동작·카메라 제어가 유지되어야 한다.

### 한 줄 전략

**3D를 AI 영상 생성용 프리비즈 도구로 취급하지 않는다. 3D가 제작의 Source of Truth이고, 생성 모델은 그 위에서 선택적으로 동작하는 렌더러다.**

### 해자 (2026-12-07, 2026-12-10에 1을, 2026-12-11에 아래 문단을 고침)

`[확정 원칙]` 코드 에이전트가 지은 프록시를 참조 영상 생성 모델에 넘기는 조합과 갈리는 자리는 셋이다.

1. **연출 충실도.** 사용자가 정한 것이 모두 생성 영상에 나타난다. 구조는 3D 프록시에서 온다. 카메라, 배치, 동선, 접촉이다. 표정과 몸짓은 사람이 연기한 영상에서 외부 어댑터로 들어온다. 프록시가 거칠어도 그 연기는 그대로 나타난다. 사람의 연기가 작품의 독창적인 IP다.
2. **수정 보존.** 1차 생성 뒤 프록시의 한 부분을 더하거나 지우거나 바꾸면 생성 영상에서 그 부분만 바뀐다. 나머지의 구조와 외형(색, 형상)은 1차 결과 그대로다.
3. **품질 하한.** 지시 준수, 시간 일관성, 모션의 자연스러움, 화질에서 끝에서 끝(텍스트-영상) 모델에 뒤지지 않는다.

자연스러움은 생성 모델과 사람의 연기에서 온다. 프록시는 사용자가 정한 구조만 싣고 가장 단순하게 둔다. 생성 모델은 그 구조를 지키고, 정해지지 않은 관절과 2차 운동을 채운다. 프록시의 딱딱한 모션은 따르지 않는다. 사람이 넣은 표정과 몸짓은 프록시에 미리보기로 보이고, 생성 모델은 그것을 프록시와 따로 받아 그대로 따른다.

12-07에는 1을 "프록시 충실도"로 적고 "생성 모델이 딱딱한 프록시를 고쳐 그리게 하지 않는다"고 적었다. 12-10에 연기를 프록시 밖으로 뺐고, 12-11에 프록시를 거칠게 되돌렸다. 바꾼 이유, 서베이 원문과의 대조, 남은 일은 [해자 점검](research/2026-12-07-moat-coverage.md)의 2026-12-10과 2026-12-11 덧붙임에 있다.

### 제품 및 연구의 구분

- **제품 핵심:** 음성·카메라로 지시할 수 있고, 자산·샷·타임라인이 계속 편집 가능하며, 기존 VFX/DCC 환경과 왕복할 수 있는 제작 시스템.
- **모델 핵심:** 알려진 3D scene state와 artist-authored constraints를 영상에 충실하게 반영하는 생성형 렌더링.
- **운영 핵심:** 바뀐 것만 다시 계산하고, 바뀌지 않은 것은 유지하는 versioning, dependency graph, cache 및 review workflow.

---

## 1. 문제 정의: 기존 제작 파이프라인과 AI 비디오 생성 사이의 간극

### 1.1 전통적인 3D/VFX 파이프라인이 제공하는 가치

`Preproduction → 3D Asset 구축(Modeling / Texturing / Rigging / Groom / CFX) → Shot Animation/Layout → Lighting & Rendering → Compositing → Review/Revision`

- 디테일한 geometry, 표정, 재질, 털, 동작, 카메라를 **어느 시점에든 지정·수정**할 수 있다.
- 객체와 에셋이 shot 간에 재사용되고 변경 이력을 관리할 수 있다.
- deterministic rendering을 중심으로 **수정 범위와 결과의 예측 가능성**이 높다.
- 반면 여러 부서 간 핸드오프, 무거운 렌더링, 반복 승인 때문에 변경 비용과 리드타임이 크다.

### 1.2 2D 중심 AI 비디오 파이프라인의 가치와 한계

- 장점: 빠른 탐색, 스타일 변화, 촬영되지 않은 디테일 생성, 낮은 초기 제작 비용.
- 한계: 픽셀/비디오만 출력되면 객체별 원본 데이터와 편집 의도가 소실되기 쉽다.
- 감독이 헤어 길이, 안면 표정, 특정 인물의 접촉 동작처럼 **정확한 속성**을 수정했을 때, 모델이 이를 따르도록 반복 생성하는 일은 3D 파이프라인의 확정적 편집과 다르다.
- 시드 고정이나 참조 영상만으로 편집 결과의 픽셀 단위 재현성이 보장되지는 않는다.

### 1.3 Autodesk Flow Studio와의 경계

Autodesk의 공개된 **3D Editor → Canvas** 워크플로에서는 편집 가능한 3D 장면을 만들어 렌더링된 영상을 Canvas에 전달하고, Seedance와 같은 생성 모델이 해당 영상을 **composition/animation reference**로 사용한다. 이는 유용한 3D 지향 워크플로이지만, 공개 튜토리얼에 나타난 **생성 모델과의 인터페이스**는 렌더된 비디오를 중심으로 한다. **Flow Studio에 3D 수정 기능이 없다는 뜻은 아니다.** [참고 1, 2]

SceneForge의 목표 차별화는 다음과 같다.

| 질문 | 일반적인 3D→참조 영상→AI 비디오 | SceneForge 목표 |
|---|---|---|
| 최종 생성까지 유지할 데이터는? | 렌더된 샷/참조 이미지가 중심 | **버전 관리되는 3D/4D scene state** |
| 특정 인물만 수정하면? | 참조를 갱신하고 결과를 재생성 | 인물·시간 구간별 의존성을 갱신하고 나머지는 가능한 한 유지 |
| 모델이 객체를 구별하는 근거는? | 영상 특징/마스크에 크게 의존 | persistent actor ID + rig + surface/part ID + motion/contact 정보 |
| 재질·털·표정 정확도가 절대적이면? | 프롬프트·참조 준수에 의존할 수 있음 | 결정적 3D 렌더/합성으로 잠그거나 검증을 통과해야 함 |
| 감독의 수정 명령은 어디에 남는가? | 노드 설정/프롬프트/참조 영상 | **구조화된 action/event + scene layer/shot override** |

---

## 2. 핵심 제품 원칙 (Non-negotiables)

1. **3D is Source of Truth.** 최종 MP4는 결과물이지 원본 제작 데이터가 아니다.
2. **3D-native conditioning.** RGB 프리비즈만을 유일한 생성 입력으로 삼지 않는다. 적어도 geometry-derived structured conditions를 전달하고, 직접적인 3D feature 입력의 필요성과 효과를 실험한다.
3. **Art-directability over plausible generation.** '그럴듯함'보다 우선하는 지정 사항은 기하·동작·재질·카메라 차원에서 검증할 수 있어야 한다.
4. **Persistent identity.** 인물이 교차하거나 가려져도 actor ID, object ID, surface correspondence가 장면 상태와 생성 조건에서 유지되어야 한다.
5. **Non-destructive editing.** 음성 명령, 수동 수정, 샷별 override가 원본을 덮어쓰지 않도록 layer/version을 사용한다.
6. **Deterministic and generative lanes coexist.** 모든 픽셀을 생성 모델에 맡기지 않는다. 정확도 요구에 따라 확정적 렌더 패스와 생성 패스를 결합한다.
7. **One timeline, multiple representations.** 월드/샷/카메라/관절/접촉/생성 결과/승인 버전을 동일 시간축에 연결한다.
8. **Production interoperability.** 초기에 Maya, Houdini, Blender, Unreal 등을 대체하기보다 데이터를 입출력하고 기존 제작 결과를 보존한다.

### 오해하면 안 되는 기술적 구분

- **3D 정보를 모델에 넣는 것 ≠ 3D 정보를 모델이 항상 정확히 따르는 것.** 강한 보존 요구는 렌더링/합성 단계의 보장과 별도 검증이 필요하다.
- **2D 이미지 격자에 담긴 조건 ≠ 단순 RGB 참조.** World Position, Normal, Tracking/UV, Instance ID 등의 G-buffer는 3D 의미를 포함한 구조화된 신호다. 다만 단일 시점 G-buffer만으로 가려진 표면 전체와 자산의 모든 속성을 전달할 수는 없다.
- **Editable 4D ≠ 임의의 4D Gaussian을 자유롭게 리깅/편집 가능.** 편집의 기본 단위는 리깅 가능한 객체, 관계, 시간별 상태여야 한다.
- **재현 가능한 편집 ≠ 생성 픽셀 완전 동일.** 정확히 고정할 출력은 결정적 렌더와 캐시/합성으로 보호해야 한다.

---

## 3. 목표 사용자 경험과 최우선 데모

### 3.1 대표 시나리오

1. 아티스트가 **2명의 리깅된 캐릭터, 테이블, 컵, 실내 세트**를 배치한다.
2. 감독이 말한다.  
   > “A가 B에게 다가가 악수하고, B는 왼손에 든 컵을 테이블에 내려놔.”
3. SceneForge는 명령을 **actor별 action events, root/joint trajectories, contact constraints, object transforms**로 컴파일한다.
4. 감독이 휴대폰을 들고 이동해 가상 카메라의 **6DoF trajectory**를 녹화한다.
5. 3D viewport에서 동작·상호작용·카메라 구도를 **즉각적으로 프리뷰**한다.
6. 결정적 render passes + 3D-aware generative rendering으로 최종 샷을 만든다.
7. 감독이 말한다.  
   > “B가 오른손으로 악수하도록 바꿔. 카메라와 A의 동작은 유지해.”
8. 시스템은 **B의 제약 및 영향을 받는 동작/접촉만 갱신**하고, 변경 불필요한 샷 데이터와 보호된 출력은 유지한다. 최종 영상은 수정된 3D 상태로부터 다시 생성/합성한다.

**데모 합격의 본질:** 같은 장면을 다시 생성하는 것뿐 아니라, **무엇을 수정했고 무엇을 보존했는지 시스템이 설명하고 실제로 확인할 수 있어야 한다.**

### 3.2 MVP 범위

**포함**
- 1개 실내 세트, 리깅된 인물 2명, 소품 1~2개, 카메라 1대.
- 음성/텍스트 명령 → 구조화된 동작 이벤트 → 3D pose sequence.
- 휴대폰 6DoF 카메라 입력, 좌표 정합, 타임스탬프 정렬 및 재생.
- actor ID, 접촉 이벤트, 월드 좌표, 장면/샷 상태 저장 및 수정 이력.
- 실시간 3D viewport 프리뷰와 **오프라인/준오프라인** 생성형 최종 렌더.
- RGB 프리비즈 외에 **구조화된 3D 조건**을 생성 모델에 전달하는 실험.
- 한 객체/한 동작만 수정한 뒤 before/after 비교 및 export.

**초기 범위에서 제외**
- 완전 자동 모델링·리깅·CFX·Groom 제작, DCC 소프트웨어 전체 대체.
- 처음부터 별도 foundation video model 학습.
- 최종 생성 영상까지 즉시 30–60 FPS 출력하는 완전 실시간 neural generation.
- 수십 명의 군중, 장시간 연속 영상, 모든 종류의 사실적인 물리 상호작용.
- 모든 머티리얼/모든 형상의 신경 렌더러 기반 픽셀 완전 보장.

---

## 4. 제안 아키텍처

```mermaid
flowchart TD
  A[음성/텍스트 연출] --> B[Intent & Action Planner]
  DCC[Maya / Blender / Houdini 등] --> S[Canonical 3D/4D Scene State]
  B --> M[Motion Planner / IK / Contact Solver]
  M --> S
  PHONE[휴대폰 6DoF Camera Tracking] --> CAL[좌표 정합 / 시간 동기화]
  CAL --> S
  S --> V[Real-time 3D Viewport]
  S --> G[Renderer & Structured 3D Features]
  G --> R[Deterministic RGB / AOV / G-buffer]
  G --> E[3D Feature Encoder / Surface Memory - 연구]
  R --> GEN[Geometry-aware Generative Video Renderer]
  E --> GEN
  R --> COMP[Constraint-aware Compositing]
  GEN --> COMP
  COMP --> O[Final Shot / EXR Passes / Review]
  S --> DEP[Asset Version / Dependency Graph / Cache]
  DEP --> G
  O --> DEP
```

### 4.1 Canonical 3D/4D Scene State — 핵심 데이터 모델

**[설계 제안]** OpenUSD 중심의 persistent scene description을 검토한다. 계층별 layer, asset reference, variant, shot override는 기존 VFX 파이프라인과 자연스럽게 연결된다. 단, USD만으로 리깅 솔버/시뮬레이터가 완성되는 것은 아니다. [참고 7]

최소 상태 구성:

| 데이터 | 예시 속성 | 불변식 / 목적 |
|---|---|---|
| `Asset` | mesh, topology/UV, material, groom, rig, versions | 원본 및 버전 식별 |
| `ActorInstance` | persistent actor ID, asset ref, skeleton state | 인물별 정체성/애니메이션 분리 |
| `ObjectInstance` | object ID, transform, attachment | 소품 소유/접촉 상태 |
| `MotionClip/Event` | action type, joint trajectory, timing, constraints | 음성 편집의 재현 가능한 결과 |
| `ContactGraph` | actor/hand ↔ object/hand, frame interval | 악수·컵 잡기·가림 관계 검증 |
| `CameraTrack` | 6DoF pose, intrinsics, fps, timestamps | 실물 카메라 연출의 가상 장면 정합 |
| `Shot` | time range, lighting, overrides, render mode | 샷 단위 승인/렌더/재작업 |
| `Dependency/Version` | asset revision, model version, seed, pass hash | 영향 범위 계산 및 비교 가능한 재생성 |

**좌표계 계약:** world scale/unit, up axis, handedness, camera extrinsics/intrinsics, timestamp 기준을 명시해야 한다. 휴대폰 AR 추적 좌표계와 SceneForge world 좌표계를 변환하며 드리프트와 tracking loss를 기록한다.

### 4.2 Voice → Structured Action → Pose Sequence

음성 LLM이 모든 관절 프레임을 직접 생성하는 구조보다 다음 파이프라인을 우선 검증한다.

`Speech → Intent/Entity Resolution → Temporal Action Graph → Motion Generation/Retargeting → IK/Contact/Collision → Pose Sequence → Validation`

- **Entity resolution:** “A”, “B”, “그 컵”, “오른손”을 persistent ID와 rig part로 해석.
- **Temporal logic:** `before`, `after`, `while`, 정확한 frame/second offset을 표현.
- **Motion synthesis:** 모션 라이브러리 + 생성형 motion model의 역할 구분.
- **Physical constraints:** 양손 접촉, 소품 파지, 발 접지, 충돌 회피.
- **Human-in-the-loop:** 애매한 지시만 짧게 되묻고, 나머지는 즉시 3D preview로 확인.

음성 수정 이벤트 예시(개념 스키마):

```json
{
  "shot_id": "shot_003",
  "operation": "change_contact_effector",
  "actor_id": "actor_B",
  "target_actor_id": "actor_A",
  "contact_event_id": "handshake_01",
  "new_effector": "right_hand",
  "preserve": ["camera_track", "actor_A_root_motion", "set_layout"],
  "recompute": ["actor_B_motion", "contact_constraints", "dependent_render_passes"]
}
```

이 데이터가 저장되어야 Undo/Redo, shot variant, revert, 승인 히스토리, 협업이 가능해진다.

### 4.3 Mobile Camera → 3D Camera Track

- 카메라의 위치/회전뿐 아니라 intrinsics, focus/lens 정보(가능하면), 추적 품질, timestamp를 저장.
- 기기 추적 좌표계와 SceneForge 장면 좌표계의 정합을 명시하고, scale 및 origin을 캘리브레이션.
- 물리 카메라 이동과 가상 카메라 이동의 매핑(1:1 / gain / smoothing / retiming)을 분리.
- 기존 **Unreal VCam + Live Link**를 구현 비교 기준으로 사용. [참고 8]

### 4.4 Rendering의 두 가지 경로

**A. Deterministic 3D Lane**
- 정확한 Mesh/Rig/Camera/Material을 사용해 RGB, depth, normal, motion vector, instance ID, material AOV, shadow, alpha 등 필요 패스를 계산.
- 중요 형상/텍스처/표정 등은 렌더 패스를 **보호된 출력**으로 확정.

**B. Generative Rendering Lane**
- 3D 조건 + appearance reference + 필요시 audio/text를 사용해 사실감, 미세 질감, 보조 효과를 생성.
- 생성 자유도를 **속성별·객체별·영역별·시간별**로 제한.
- 하드 제약을 침범하는 영역은 재생성 대신 deterministic lane으로 fallback/합성.

**중요:** hair boundary, transparency, reflection, shadow처럼 서로 다른 렌더 경로가 만나는 곳은 합성 난제이므로, 단순 mask copy만으로 품질이 보장되지 않는다. AOV/deep compositing 및 경계 정합을 검증해야 한다.

### 4.5 수정 제약의 세 단계

| 제약 수준 | 예시 | 원칙 | 합격 기준 예시 |
|---|---|---|---|
| **Hard-locked** | 제품 형상, 로고, 중요 얼굴 형태, 확정 카메라 | 결정적 렌더/합성으로 보호 | 보호 패스의 픽셀/기하 변화가 없거나 정의된 오차 이내 |
| **Geometry-locked** | 두 인물의 동작, 손-컵 접촉, 가림 순서 | 구조적 3D condition + 제약 검증 | 포즈/접촉/객체 ID 지표 통과 |
| **Generative** | 배경 미세 디테일, 비핵심 texture, 분위기 | 제한된 생성 자유도 | 시각적 품질 및 시간적 안정성 확인 |

---

## 5. 핵심 연구 질문: 3D를 비디오 모델에 어떤 형태로 전달할 것인가?

> **Main RQ:** 이미 알려진 3D 객체의 identity, geometry, motion, material, camera trajectory를 어떠한 표현으로 Video Generative Model에 주입해야 **복수 객체 제어·외형 보존·수정 재현성**을 가장 효과적으로 달성할 수 있는가?

**연구 가설**

- **H1:** 단순 RGB 프리비즈보다 world position, surface tracking, normal, instance ID를 포함한 조건이 카메라/동작/identity 준수를 개선할 것이다.
- **H2:** 2D G-buffer에 **3D object/surface feature 또는 persistent memory**를 추가하면 시점 변화와 가려짐 이후의 identity 및 외형 일관성이 개선될 것이다.
- **H3:** 생성 모델에 모든 픽셀을 맡기는 방식보다 **constraint-aware deterministic/generative compositing**이 정확한 샷 수정에 유리할 것이다.
- **H4:** 음성→직접 비디오보다 **음성→구조화 action/contact graph→pose sequence→video**가 복수 인물의 편집 재현성을 높일 것이다.

### 5.1 비교해야 할 조건 인터페이스

| 실험군 | 입력 | 백본 | 목적 |
|---|---|---|---|
| **1. 참조만 (`1-ref`)** | 배우와 컵의 참조 스틸, 텍스트 | MiniMax H3 Base Ref2VA. 학습하지 않는다. | 기성 reference-to-video 기준선 |
| **2. 참조 + depth (`2-depth`)** | 1의 입력, 메시에서 렌더한 depth 영상 | H3 Ref2VA, 입력 어댑터, LoRA | depth만 더했을 때의 효과 |
| **3. 참조 + DAR (`3-dar`)** | 1의 입력, Plücker 광선, tracking, world position, normal. DAR식 단순 어댑터로 넣는다. | 2와 같은 어댑터와 LoRA 레시피 | 구조화 G-buffer와 명시적 카메라의 효과 |
| **4. 코드 렌더 (`4-code`)** | 3D 상태 전체를 three.js로 실사 렌더 | 생성 모델 없음 | 생성 없이 얻는 실사감, 구조 지표의 바닥 |

**의사결정 기준:** 3이 2보다 여섯 지표 가족 중 둘 이상에서 유의하게 나으면 3을 기본 조건으로 둔다(G1). 생성 렌더는 4보다 실사감이 분명히 높고 구조 지표가 허용폭 안일 때만 최종 렌더로 쓴다(G2). 세부 규칙은 [평가 프로토콜](phase0/02-evaluation-protocol.md) §10과 §11에 있다.

이전 실험군 C(오브젝트와 표면의 3D 피처 토큰)는 뺐다. 그래서 H2는 Phase 3에서 검정하지 않는다. 이전 D(하이브리드 합성)는 Phase 4에서 G1 승자 위에서 돈다.

### 5.2 평가해야 할 조건 (minimum benchmark)

**장면/동작 축**
- 두 인물 교차 및 가려짐 → 재등장.
- 악수(좌/우 손 교체), 컵 잡기/내려놓기, 시선/표정 변경.
- 정적 카메라, 이동 카메라, 인물 주위 orbit, 급격한 카메라 회전.
- 소재 변경(의상 색/재질, 털 길이/형상 등): soft generation으로 가능한 범위와 hard-lock 필요 범위 구분.

**지표**

| 평가 축 | 검증 방법 |
|---|---|
| Identity consistency | actor ID switch / actor별 appearance 일관성 / 가려짐 후 재식별 |
| Pose fidelity | 목표 joint trajectory를 projection한 2D keypoint와 생성 영상 추정 keypoint 오차 |
| Camera adherence | 목표 카메라 궤적에 따른 정적 배경 특징의 재투영 일치, 전문가 평가 |
| Contact & object state | 손-물체 접촉 타이밍/위치, 접촉 전후 소품 transform 일관성 |
| Geometry/material fidelity | 렌더 참조 대비 geometry silhouette, material/texture 및 고정 속성 유지 |
| Edit locality | 변경 요청 영역 밖의 영상 차이 및 시간적 안정성 |
| Rendering cost | VRAM, latency, GPU 시간, 변경당 재계산 비율 |
| Perceptual quality | 플리커/얼굴 품질/영상 자연스러움에 대한 블라인드 평가 |

측정치를 선언하기 전에 테스트셋, camera calibration, ground-truth/annotation 수준을 먼저 정의한다. **일반적인 FVD 단독으로 성공을 판단하지 않는다.**

### 5.3 연구 참고점

- **DAR (2026-07):** animated mesh로부터 **tracking + world position + normal**의 neural 4D G-buffer를 주입하는 4D renderer 연구. 실험군 3(`3-dar`)의 설계 출처. [참고 3]
  - 별도 백본이 아니라 조건 주입 방법이다. Wan2.2-Fun-5B-Control-Camera의 카메라 어댑터를 Plücker 24채널에서 24+9채널로 넓히고 LoRA(rank 256)를 붙인다. 480×832 고정.
  - 저자 합성 벤치마크 68클립에서 LoRA 버전 PSNR 23.22, Wan2.2-Depth 21.68. world position 대신 depth를 넣으면 1.26–1.55 dB 떨어진다. H1의 직접 근거다.
  - 한계: identity는 첫 프레임 참조 하나에 의존하고, 200프레임 이상이나 긴 가림에서 깜빡임이 생긴다. 재질 채널이 없다. 코드·가중치 공개는 미확인이고 논문은 CC BY-NC-SA.
- **4Director (2026):** rigid object mesh와 trajectory를 scene에 유지하지만 생성 모델에는 depth video를 활용하는 접근. scene control과 appearance preservation을 분리해서 살펴볼 사례. [참고 4]
- **TRON (2026):** 3D Gaussian/PBR/조명 제어와 neural renderer를 결합한 연구. material/lighting control 연구 트랙에 적합. [참고 5]
- **DiffusionRenderer (CVPR 2025):** geometry/material/lighting 관련 렌더 조건과 video diffusion을 연계한 연구. [참고 6]
- **DanceTogether! (2025):** 복수 인물 identity와 각 pose stream의 결합을 다루는 연구. 연구 H4의 비교 참고점. [참고 9]
- **RGBX-Next (NVIDIA, 2026-08):** Wan2.1 14B 전체 학습으로 albedo/normal/depth/roughness/metallic/transparency와 조명 버퍼에서 RGB를 만든다. DiffusionRenderer(Cosmos판)·VACE보다 좋다고 보고. 참조 이미지와 world position은 없고 17프레임에 약 400초(A100). 재질·조명 채널 설계의 참고점. [참고 10]
- **NeuralSRender (2026-10):** Wan2.2-TI2V-5B + LoRA(rank 32)로 G-buffer 5채널에서 RGB를 만든다. 24GB GPU로 학습 가능하고 FVD에서 Cosmos-Transfer2.5보다 좋다. 주행 영상 전용이지만 코드·가중치가 공개돼 5B G-buffer LoRA 재현의 출발 코드로 쓸 수 있다. [참고 11]
- **AlayaRenderer-Flash (2026-07):** G-buffer→RGB 렌더러를 4-step 증류와 스트리밍으로 832×448, 31.5 FPS(H200 1장)까지 올렸다. 생성 렌더의 준실시간 프리뷰 가능성. [참고 12]
- **UniMoCa (2026-08):** Wan2.2 I2V에 identity 없는 다인 인체 proxy 렌더와 카메라 마커를 넣는다. 2인 상호작용과 카메라를 함께 제어하는 비교 대상. [참고 13]
- **WorldCast (2026-10):** Wan2.1-I2V-14B에 포인트클라우드 렌더, Plücker, 캐릭터 앞·뒤·좌·우 참조 메모리를 넣는다. 큰 각도 orbit에서 identity를 유지한다. H2 실험과 DAR의 첫 프레임 의존을 보완할 후보. [참고 14]
- **UniCaMo (Qualcomm, 2026-10):** Wan2.1-I2V-14B에 3D point track과 6DoF 카메라를 넣는다. 물체·카메라 동시 제어 참고. [참고 15]
- **MeshToken (2026-06):** SMPL 메시를 렌더하지 않고 토큰으로 직접 넣는다. Phase 3에서 뺀 3D 피처 토큰 방식을 다시 열 때의 후보. [참고 16]

위 연구들은 **서로 다른 문제 설정**을 가지고 있으며 어느 하나가 SceneForge의 전체 요구조건을 이미 해결했다는 뜻은 아니다. 2026-11-24 기준으로 DAR와 같은 문제 설정(animated mesh + camera + 참조 이미지 → 영상)에서 DAR와 직접 비교해 앞선 연구는 찾지 못했다.

### 5.4 Video backbone (2026-12-01 결정)

실험군 1–3의 백본은 **MiniMax H3 Base Ref2VA**다. MiniMax H3 Community License는 적용 지역에서 한국을 빼지만, 팀은 한국 사용에 대한 별도 라이선스 허가를 받았다. 허가는 사용자 PC에서 도는 양자화본까지 덮는다(2026-12-01 팀 확인). [참고 18, 20]

제품은 백본을 GPU 등급 두 개로 나눠 제공한다. 실험 백본은 H3이고, 카메라 어댑터는 양자화본에서 돌게 만든다. 카메라 열의 값은 에디터의 `DirectionSupportMode`(`prompt`, `reference`, `exact`)다. 정의는 `apps/editor/src/domain/rendering/capabilities.ts`에 있다. 이 값은 입력의 형태다. 출력이 궤적을 얼마나 따르는지는 camera 가족 지표로 따로 잰다.

| 등급 | 백본 | 라이선스 | 카메라 궤적 | 메모 |
|---|---|---|---|---|
| 로컬 (소비자 GPU) | **Wan2.2-TI2V-5B** (`Wan2.2-Fun-5B-Control-Camera`) | Apache 2.0 | `exact`. Plücker 광선을 받는다. 학습이 필요 없다. | 24 fps, 720p. RTX 4090 한 장에서 돈다. Wan 2.2에 6B는 없고 5B가 경량판이다. [참고 19] |
| 로컬 (소비자 GPU) | **MiniMax H3 양자화본** | H3 라이선스, 한국 별도 허가(로컬 포함) | 지금은 `prompt`. 카메라 어댑터를 양자화본에서 돌게 개발해 `exact`로 올린다. | NVFP4 pruned가 RTX 5090 32GB에서 10초 864×480 클립에 약 175초라는 2차 자료가 있다. Q4 GGUF는 11–15GB다. [참고 24] |
| 서버 (API) | **Seedance 2.5** (ByteDance) | API만 있다. 가중치가 없다. | `reference`. 참조 영상이 카메라 경로를 옮긴다. 3D 화이트 모델 블록아웃으로 카메라 위치를 고정하는 기능이 있다는 보도가 있다. 어댑터를 붙일 수 없다. | 참조 영상 10개(합계 30초), 참조 이미지 30장. 30초 생성. 출시일과 미국 제공 여부는 출처마다 다르다. [참고 26] |
| 서버 (API) | **MAGI-2** (Sand AI, 480B MoE, 활성 약 28B) | Higgsfield API만 있다. 가중치는 공개 약속만 있고 날짜가 없다. | `reference`(미검증). 참조 영상 5개를 받지만 카메라를 옮기는지 문서가 없다. 가중치가 나오면 어댑터 후보다. | 2026-11-24 공개. 30초, 1080p, 25 fps. 공개 가중치는 MAGI-2-preview(114B, Apache 2.0, Hopper GPU 8장)뿐이다. [참고 27] |

보류는 Cosmos 3(OpenMDW-1.1)다. [참고 17] HunyuanVideo 1.5는 이전 Hunyuan 라이선스가 한국, EU, 영국을 빼므로 제외한다. 1.5 원문은 재확인 필요. LTX-2.5는 상업용 카메라 제어가 없어 뺐다. [참고 22, 23]

서버 등급의 두 모델은 API뿐이라 카메라가 `reference`에서 멈춘다. 숫자 궤적이 그대로 들어가는 것은 로컬 등급뿐이다. 두 API의 한국 제공 여부와 출력 이용 약관은 확인하지 않았다.

#### 카메라 궤적을 H3에 넣는 경로

에디터는 카메라 궤적을 숫자로 갖는다. 프레임별 `K`와 `c2w`가 조건 번들 `manifest.json`의 `cameras[]`에 있다. H3 공개 체크포인트, Seedance 2.5, MAGI-2 모두 이 값을 받는 입력이 없다. 숫자 카메라 값을 받는 H3용 LoRA도 2026-12-01 기준으로 찾지 못했다. 경로는 넷이다.

| 경로 | 방법 | 수준 | 학습 | 상태 |
|---|---|---|---|---|
| 1. 프롬프트 | 궤적을 "오른쪽으로 천천히 돌며 다가간다" 같은 문장으로 바꾼다. | `prompt` | 없음 | 지금 된다. 속도와 각도는 맞지 않는다. 실험군 `1-ref`. |
| 2. 기성 카메라 LoRA | 360° Orbit LoRA(FL2VA), 3인칭 카메라 LoRA(Ref2VA), H3-World의 방향키 LoRA. | `prompt` | 없음 | 궤도가 고정이거나 방향키뿐이다. 에디터 궤적을 재현하지 못한다. [참고 25] |
| 3. 궤적 렌더를 참조 영상으로 | 에디터가 궤적대로 렌더한 depth 영상이나 회색 프리비즈를 Ref2VA의 `<Video 1>`로 준다. | `reference` | 없음, 또는 카메라 전용 LoRA | 학습 없이 따르는지는 미검증이다. 따르지 않으면 LTX Cameraman IC-LoRA처럼 궤적 렌더와 목표 영상의 쌍으로 LoRA를 학습한다. |
| 4. 기하 렌더 + Plücker 어댑터 | depth, world position, normal 렌더와 프레임별 `K`, `c2w`에서 계산한 Plücker 광선을 학습한 입력 어댑터로 넣는다. 실험군 `3-dar`. | `exact` | 어댑터 | 궤적을 공간 정렬된 입력으로 넣는 경로는 이것 하나다. 가중치가 공개된 백본에만 붙는다. 어댑터 코드는 직접 짠다. |

카메라 정확도를 싣는 것은 행렬보다 기하 렌더다. Uni3C는 Wan2.1-I2V 위에서 같은 컨트롤러에 입력만 바꿔 비교했다. ATE는 Plücker만 넣으면 0.402, 점구름 렌더만 넣으면 0.091, 둘 다 넣으면 0.102다. [참고 28] Uni3C의 점구름은 첫 프레임의 단안 depth에서 만든다. 에디터는 실제 메시를 렌더하므로 가림과 빈 곳이 없는 더 정확한 렌더를 낸다. 그래서 경로 3과 4는 같은 렌더를 쓴다. 차이는 렌더가 모델에 들어가는 방식이다. 경로 3은 모델이 참조 영상을 흉내 내고, 경로 4는 학습한 어댑터가 픽셀 단위로 정렬해 넣는다.

이 결과는 입력이 숫자로 정확해도 출력 카메라가 정확하다는 보장이 없다는 뜻이다. `Wan2.2-Fun-5B-Control-Camera`도 Plücker만 받으므로 `exact`라고 가정하지 않고 같은 지표로 잰다. Uni3C 컨트롤러 자체는 Wan2.2-5B에 붙지 않는다. Uni3C는 Wan2.1-14B(hidden 5120)용이고 Wan2.2-TI2V-5B는 hidden 3072, latent 48채널이다. ComfyUI의 Uni3C 노드는 차원이 다르면 오류를 낸다. [참고 28]

| 백본 | 지금 경로 | 목표 경로 |
|---|---|---|
| Wan2.2-5B Fun-Control-Camera | 4 (Plücker만, 학습 없음) | 같음 |
| H3 양자화본 | 1, 3 | 4 |
| Seedance 2.5 | 3 (회색 프리비즈를 참조 영상으로) | 같음 |
| MAGI-2 | 3 (미검증) | 가중치가 나오면 4를 검토 |

**[결정 2026-12-01]** 학습 없는 비교를 먼저 한다. H3 양자화본, Seedance 2.5, MAGI-2에는 에디터 렌더를 참조 영상으로 주고, Wan Fun-Control-Camera는 그대로 돌린다. 네 백본 모두 같은 평가 샷에서 `cam_trans_m`을 재서 한 표에 적는다. 이 표로 서버 등급의 카메라가 쓸 만한지와 H3 어댑터의 기준선을 정한다. 그다음 H3 어댑터를 학습한다. 어댑터가 참조 영상 방식보다 오차를 뚜렷이 줄이지 못하면 출시하지 않는다. "뚜렷이"의 수치와 판정은 [평가 프로토콜](phase0/02-evaluation-protocol.md) §10 "카메라 기준선"에, 실행 순서는 [카메라 기준선 계획](research/2026-12-01-camera-baseline-plan.md)에 있다.

**[설계 제안]** H3 어댑터는 백본을 얼리고 옆에 붙이는 Uni3C식 컨트롤러로 짠다. 백본 가중치를 바꾸지 않으므로 NVFP4나 GGUF처럼 양자화 형식이 달라도 어댑터 파일 하나를 같이 쓴다. Uni3C는 얼린 백본에서 학습한 컨트롤러가 미세조정한 다른 Wan 백본에서도 재학습 없이 카메라 제어를 유지한다고 보고한다. [참고 28] 양자화도 가중치를 흔드는 것이라 같은 성질을 기대하지만 추정이다. 그래서 학습은 BF16에서 하고, 평가는 제품이 쓰는 양자화본과 BF16 둘 다에서 한다. 두 `cam_trans_m`의 차이가 양자화 오차다. 차이가 크면 양자화본을 통과시키며 컨트롤러만 짧게 더 학습한다. 비용 참고로 Uni3C 컨트롤러(0.95B)는 Wan2.1-14B 위에서 H100 64장으로 약 40시간 학습했다(논문 요약 기준). DAR는 카메라 제어가 이미 학습된 모델 위라서 H100 2장으로 약 36시간이었다. H3에는 카메라 사전 학습이 없다.

H3를 쓰면 바뀌는 것:

- **카메라 입력이 없다.** 위 경로 1–4로 넣는다. `1-ref`는 경로 1, `2-depth`는 학습한 어댑터로 넣는 depth 영상, `3-dar`는 경로 4다.
- **공식 학습 코드가 없다.** 공식 저장소는 추론만 제공한다. LoRA는 ostris/ai-toolkit이 H3와 H3 Ref2V를 지원한다. 360° Orbit LoRA는 이 도구로 A100 80GB 한 장에서 rank 16, 3000스텝, 약 10시간에 학습됐다. 새 입력 어댑터는 이 도구 밖이라 직접 짠다. AnyGameRenderer는 Ref2VA에 LoRA(rank 128)를 H200 16장으로 약 48시간 학습했다. [참고 21, 25]
- **어댑터 구조는 옮길 수 있다.** H3 VAE는 공간 16배, 시간 4배 축소에 patch 1×2×2다. 토큰 격자가 Wan2.2-5B와 같은 공간 32배, 시간 4배 축소라 DAR 어댑터의 다운샘플 구조를 그대로 쓴다.
- **BF16 원본은 이 PC에서 돌지 않는다.** 공식 서빙 예시는 GPU 4장이다. 트랜스포머 33B는 BF16 가중치만 약 66GB이고, 텍스트 인코더 Qwen3-VL-32B가 따로 있다(계산값). 어댑터 학습은 빌린 GPU에서 한다. 제품은 양자화본으로 돌므로 평가도 양자화본으로 하고 BF16은 대조로 둔다.
- **출력 규격이 고정이다.** 24 fps, 짧은 변 768px다. 실험군 4도 같은 규격으로 렌더한다.

라이선스 조건 중 설계에 걸리는 것(커뮤니티 라이선스 기준이며, 별도 허가서의 조건이 우선한다):

- H3 출력으로 다른 AI 모델을 학습하지 않는다(V.3). 프리뷰용 증류는 H3에서 파생한 모델로만 만든다.
- 상용 제품은 UI에 "MiniMax H3"를 표시한다(IV.2).
- 연 매출 2천만 달러를 넘으면 별도 서면 허가가 필요하다(IV.1).

**[설계 제안]** `1-ref`를 먼저 돈다. 학습이 없어 가장 싸다. `2-depth`와 `3-dar`는 같은 학습 데이터, 같은 스텝 수, 같은 어댑터 구조로 학습하고 입력 채널만 바꾼다. 3이 2를 이겨도 Plücker와 G-buffer 중 무엇이 이겼는지는 이 실험으로 가르지 못한다. 가르려면 2에 Plücker만 더한 절제를 따로 돈다. 재질 변경이 필요하면 RGBX-Next식 재질 채널을, 가림이나 orbit 뒤 identity가 무너지면 WorldCast식 다시점 참조 메모리를 다음 실험으로 더한다.

---

## 6. 전체 제작 워크플로: Pre → Production → Post의 통합

| 단계 | SceneForge가 관리할 것 | 아티스트의 편집 지점 | 출력/승인 단위 |
|---|---|---|---|
| **Preproduction** | script, storyboard, shot plan, asset references, blocking | 대사/동작 의도, 인물 배치, 컷 길이 | shot plan / blocking version |
| **Production** | 리깅된 asset, canonical scene, action graph, phone camera take, lighting, shot overrides | 관절·접촉·카메라·장면 속성 | 버전된 4D shot state |
| **Postproduction** | deterministic AOV, structured conditions, generative output, comp, QC | 마스크/재질/외형/합성/디테일 | EXR passes + final shot + provenance |
| **Revision Loop** | 의존성 추적, patch, 캐시, 비교, 승인 이력 | 음성 또는 DCC에서 부분 변경 | 변경 이력과 before/after |

**핵심 UX:** 아티스트가 “다시 생성” 버튼을 누르는 시스템이 아니라, “이 3D 상태를 어떤 범위에서 수정할 것인가”를 지정하고 **영향 받은 결과만 다시 계산하는** 시스템.

---

## 7. 단계별 실행 로드맵 (초안 / 일정은 리소스 확인 후 확정)

### Phase 0 — 제품 정의와 측정 기준 고정

**구현 대상**: 2 actor + 1 prop + 1 room + 1 camera의 5~10초 샷.  
**산출물**: 장면 데이터 스키마 v0, 성공/실패 데모 스크립트, 정량·정성 평가 프로토콜.  
**Exit criterion**: 어떤 속성을 수정·보호해야 하는지, 프리뷰와 최종 렌더의 책임을 명시한다.

### Phase 1 — Editable 3D Core + Voice-directed Motion

- photo realistic 3d scene을 하나 import 해온다. 추후에 image to location 기능을 개발한다.
- 임포트한 photo realistic 3d scene에 Geometry Buffer를 가진 textured rigged actor mesh에 persistent ID 할당.
- Kimodo-SOMA-RP-ArdyRep-v1.2를 이용하여 임의의 행동에 대하여 생성한 SMPL-X 또는 SOMA 스켈레톤 애니메이션을 캐릭터 리깅에 적용.
- 생성한 SMPL-X 또는 SOMA 스켈레톤 애니메이션은 Generative AI에 condition으로 들어갈 수 있도록 타임라인 프레임, persistent ID 등에 대응되는 graph로 저장된다.
- Kimodo로 만든 전신 모션에 실시간으로 표정을 입힐건데 NVIDIA Audio2Face-3D를 이용하여 음성을 통해 표정을 또는 실시간 웹캠의 표정을 rigged actor에 적용.
- shot/asset versioning + undo/revert + 타임라인 오버라이드 구현.

**Exit criterion**: actor B의 행동을 수정해도 지정된 카메라, 배경, A의 root motion 원본이 유지되는 것을 3D scene state에서 확인한다.

### Phase 2 — Mobile Camera Integration + Deterministic Rendering

- 모바일 6DoF 추적과 SceneForge world calibration.
- FPS/timecode 동기화, tracking loss/드리프트 대응.
- viewport와 녹화된 카메라 take를 동일하게 재생.
- RGB + depth/normal/world position/instance ID/tracking 등 필요한 render pass 출력.

**Exit criterion**: 동일한 저장된 scene + camera state로 동일한 카메라 경로와 구조화된 render pass를 복원할 수 있다.

### Phase 3 — 3D-aware Video Model Baselines

- §5.1의 실험군 네 개를 같은 샷, 같은 시드, 같은 해상도(1344×768, 24 fps)에서 비교한다.
  1. `1-ref`. 참조 이미지만 준다.
  2. `2-depth`. 참조 이미지와 depth 영상을 준다.
  3. `3-dar`. 참조 이미지, 단순 3D 어댑터, Plücker 광선을 준다(DAR 방식).
  4. `4-code`. three.js 같은 코드 렌더러로 실사 렌더한다.
- 1–3의 백본은 MiniMax H3 Base Ref2VA다. 4는 생성 모델을 쓰지 않는다.
- 복수 인물 교차, 접촉, 카메라 회전을 테스트한다.
- identity, pose, camera, contact, 실사감, 비용을 평가한다.

**Exit criterion**: G1(3이 2보다 나은가)과 G2(생성 렌더가 코드 렌더보다 실사감에서 나으면서 구조를 지키는가)를 판정해 최종 렌더 경로를 정한다. 판정 규칙은 [평가 프로토콜](phase0/02-evaluation-protocol.md) §11이다.

### Phase 4 — Constraint-aware Generative Rendering + Partial Edit

- 객체/속성별 hard-lock, geometry-lock, generative policy 구현.
- 생성 경로와 AOV/합성 경로를 함께 사용.
- dependency invalidation과 before/after 비교 UI 도입.
- DCC 왕복 export와 최종 shot / AOV / state bundle 출력.

**Exit criterion**: 음성 수정 이후 **보호할 정보는 보호하면서** 최종 샷을 다시 생성하고, 어떤 부분이 변경되었는지 보여주는 end-to-end 데모.

### 초기 2주에 먼저 할 일 (실행 가능한 백로그)

- [ ] **North Star 데모 샷 고정:** 인물 A/B, 테이블/컵, 악수, 카메라 orbit, 손 변경 시나리오.
- [ ] **Canonical state 스키마 v0 작성:** actor ID, event, contact, camera take, shot revision.
- [ ] **기존 렌더 엔진 선정:** Blender 또는 Unreal 중 현재 팀이 빠르게 실험 가능한 쪽으로 결정.
- [ ] **Phone camera prototype:** 6DoF pose 저장/재생 + world alignment 오차를 기록.
- [ ] **음성→동작 structured output:** 한 문장 → action graph → 간단한 rigged 애니메이션.
- [ ] **기준 실험 준비:** 같은 5~10초 샷에서 실험군 1–4의 입력(참조 스틸, depth, G-buffer와 Plücker, three.js 실사 렌더)을 24 fps로 export.
- [ ] **평가 시트 정의:** actor identity, pose, camera, contact, edit locality, latency.
- [ ] **경쟁 제품 직접 테스트:** Flow Studio에서 3D 장면 수정 → Canvas 재생성 시 원본 자산과 최종 결과가 어떻게 관리되는지 기록.

---

## 8. 주요 위험과 기술적 대응

| 위험 | 왜 중요한가 | 대응 / 검증 |
|---|---|---|
| 생성 모델이 3D condition을 무시 | 감독이 수정한 속성이 결과에 반영되지 않음 | condition strength 실험 + constraint metric + deterministic fallback |
| 3D feature encoder의 비용 | 고해상도 장시간 영상에서 GPU/메모리 증가 | G-buffer baseline 대비 개선폭으로 도입 여부 결정 |
| occlusion 이후 identity drift | 여러 인물/자산의 정체성 손상 | actor/instance ID + surface tracking + feature memory 실험 |
| 접촉 동작의 물리 불일치 | 악수/컵 동작이 실제로 성립하지 않음 | contact graph + IK/retargeting + 이벤트 시간 검증 |
| 휴대폰 tracking drift 및 좌표 오차 | 실제 촬영 의도와 가상 샷 불일치 | calibration, relocalization, time sync, 품질 로그 |
| hair/alpha/reflection의 경계 | 3D-생성 합성의 일관성 저하 | AOV/deep pass, boundary-aware composite 연구 |
| 재생성의 비결정성 | revert/edit 후 승인된 샷 일부가 달라짐 | 모델/시드/설정/자산 버전 기록 + 캐시 + 보호된 렌더 영역 |
| 텍스트 프롬프트와 프록시의 충돌 | 프롬프트가 프록시와 다른 것을 말하면 모델이 둘 중 하나를 고른다 | 한 신호는 한 경로로만 넣는다. 프록시가 싣는 것은 프롬프트에서 뺀다. 요소별 준수 지표로 충돌을 잰다 |
| 프록시의 기계적인 모션과 카메라 | 프록시를 충실히 따를수록 영상이 딱딱해진다 | 모션은 Kimodo, 카메라는 휴대폰 take로 만든다. 생성 전에 프록시의 정지 비율과 자연스러움을 잰다 |
| 사람의 연기가 프록시를 거치며 깎인다 | 표정과 몸짓이 리그의 블렌드셰이프와 스켈레톤으로 줄고, 그 프록시의 표정은 생성 영상에 닿지 않았다(2026-12-08 측정) | 연기 take를 프록시와 다른 스트림으로 넣는다. 스트림마다 정하는 것과 우선순위를 조건 계약에 적는다. take를 정답으로 연기 준수와 누출을 잰다 |
| DCC와 SceneForge 사이 데이터 손실 | 실제 VFX 파이프라인에 못 들어감 | OpenUSD/FBX/Alembic 등 범위를 명시하고 왕복 테스트 |
| 프로젝트 범위 과대 | 월드 생성·모션·영상 foundation 모델을 동시에 구현 | 초기에는 기존 모델/엔진 재사용, 한 샷의 vertical slice 완성 |

---

## 9. 지금 확정할 것과 아직 열어둘 것

### 대화에서 도출된 핵심 제품 원칙 — 유지

- **3D 자산과 편집 가능성을 최종 생성보다 상위에 둔다.**
- **여러 actor와 object를 명시적인 pose/motion/contact sequence로 제어한다.**
- **휴대폰 6DoF 카메라 시퀀스를 장면과 같은 시간축에 입력한다.**
- **프리프로덕션–프로덕션–포스트프로덕션을 관통하는 재편집 가능한 workflow를 지향한다.**
- **최종 영상의 외형 품질과 감독의 수정 정확성을 별개 평가 항목으로 다룬다.**

### 현재 단계의 설계 제안 — 실험으로 결정

- Canonical representation으로 OpenUSD 계열을 사용할지, 더 가벼운 scene graph와 병행할지.
- MVP preview를 Blender/Unreal 중 어디에 구현할지.
- Video backbone을 무엇으로 할지, fine-tuning 가능한 라이선스/환경이 확보되는지. 제품은 로컬 등급(Wan2.2-5B Fun-Control-Camera, H3 양자화본)과 서버 등급(Seedance 2.5, MAGI-2)으로 백본을 제공한다. Phase 3은 H3로 하고 어댑터는 양자화본에서 돌게 만든다(§5.4). 남은 질문은 어댑터 학습 코드와 학습 GPU, 제품이 쓸 양자화 형식, 서버 두 API의 한국 제공 여부와 출력 약관이다.
- G-buffer만으로 충분한지, direct 3D feature tokens 또는 surface memory가 필수인지.
- object별 hard-lock 적용 범위와 compositing 방법.
- 생성 영상의 시간 길이, 레이턴시, 해상도 목표를 어디에 둘지.

### 다음 기술 회의에서 반드시 결정할 5가지

1. **최초 고객/사용자:** 전문 VFX 아티스트·감독이 주 사용자군인가, 초보 크리에이터인가?
2. **첫 vertical slice:** 어떤 샷과 어떤 편집 명령을 성공 사례로 보일 것인가?
3. **데이터 계약:** asset/shot/actor/contact/camera의 최소 스키마는 무엇인가?
4. **모델 비교:** RGB-only vs structured 3D vs direct 3D features 중 최초로 무엇을 실험할 것인가?
5. **정확성의 경계:** 무엇을 생성해도 되고 무엇은 반드시 결정적 렌더로 보호해야 하는가?

---

## 10. 완료 정의 (Definition of Done)

SceneForge의 첫 핵심 데모는 다음을 모두 보여줄 때 성공으로 본다.

- [ ] 음성으로 두 인물의 동작·접촉을 변경할 수 있다.
- [ ] 실제 휴대폰 카메라의 움직임을 가상 샷으로 기록·재생할 수 있다.
- [ ] 모든 수정이 구조화된 3D/4D 제작 상태와 이력에 남는다.
- [ ] 최종 영상 모델이 **RGB 프리비즈 외의 구조적 3D 정보**를 조건으로 사용한다.
- [ ] 기존 3D 렌더와 생성 결과의 fidelity/latency/editability 차이를 평가할 수 있다.
- [ ] 중요 객체/속성은 필요시 deterministic rendering 또는 보호된 compositing으로 보존한다.
- [ ] 수정하지 않은 영역의 변화량과 수정한 영역의 목표 달성 여부를 비교·보고한다.
- [ ] 최종 영상뿐 아니라 재편집 가능한 scene state와 필요한 제작 패스도 export할 수 있다.

---

## 11. 검증한 외부 참고 자료 (2026-10-30 확인, 10번 이후 2026-11-24 추가)

다음은 **대화의 기술 방향을 보완하기 위해 확인한 외부 자료**다. 제품 기능과 논문 성능은 각 자료의 발표 당시 조건에 한정된다.

1. **Autodesk Flow Studio — 3D Editor + Canvas 공식 튜토리얼** (2026-10-06): 3D 장면에서 `Send to Canvas` 시 렌더 비디오를 사용하고, Seedance 2.5 Reference에 연결하는 흐름.  
   https://blogs.autodesk.com/media-and-entertainment/2026/10/06/getting-started-with-3d-editor-canvas-in-autodesk-flow-studio-how-to-build-your-first-scene/
2. **Autodesk Flow Studio — Timeline and Rendering 도움말**: 카메라별 렌더 설정, Clay Render, Canvas 전달 방식.  
   https://help.wonderdynamics.com/create-new-project/3d-editor/timeline-and-rendering/
3. **DAR — Video Models as Native 4D Renderers: World-Grounded Conditioning from Animated Mesh** (2026): animated mesh, camera, tracking/world-position/normal G-buffer.  
   https://arxiv.org/abs/2608.00094
4. **4Director — Controlling Video World Models with Rigid 3D Geometry** (2026): rigid mesh, trajectory, depth video와 motion adapter.  
   https://stability-ai.github.io/4director/
5. **TRON — Tracing Rays to Orchestrate a Neural Renderer for 3D Gaussian Reconstructions** (2026): 3D/material/lighting control과 neural renderer 결합.  
   https://research.nvidia.com/labs/sil/projects/tron/
6. **DiffusionRenderer — Neural Inverse and Forward Rendering with Video Diffusion Models** (CVPR 2025).  
   https://research.nvidia.com/labs/toronto-ai/DiffusionRenderer/
7. **OpenUSD — Introduction / USD terms**: scene composition, layers, references, overrides. `UsdSkel`은 일반 리깅 실행 엔진을 제공하지 않음.  
   https://openusd.org/25.11/glossary.html  
   https://www.forum.openusd.org/release/api/_usd_skel__intro.html
8. **Unreal Engine — Virtual Camera with Live Link**: 모바일 추적 기반 카메라 제어의 비교 기준.  
   https://dev.epicgames.com/documentation/ko-kr/unreal-engine/controlling-a-virtual-camera-actor-using-live-link-in-unreal-engine
9. **DanceTogether! — Identity-Preserving Multi-Person Interactive Video Generation** (2025).  
   https://arxiv.org/abs/2505.18078
10. **RGBX-Next — Towards Realistic Generative Rendering from G-Buffers** (NVIDIA, 2026-08): Wan2.1 14B, 재질·조명 G-buffer → RGB.  
   https://arxiv.org/abs/2608.13929
11. **NeuralSRender — G-Buffer Guided Video Diffusion for Sim-to-Real Rendering** (2026-10): Wan2.2-TI2V-5B LoRA, 코드·가중치 공개.  
   https://arxiv.org/abs/2610.29200
12. **Generative World Renderer at the Speed of Play** (2026-07): AlayaRenderer-Flash, G-buffer 렌더러 31.5 FPS.  
   https://huggingface.co/papers/2607.18703
13. **UniMoCa — Unifying Motion and Camera Controls as Visual Proxies for Faithful Human Video Generation** (2026-08).  
   https://arxiv.org/abs/2608.01944
14. **WorldCast — World-Consistent Character Video Generation with Large-Angle Camera Control** (2026-10).  
   https://arxiv.org/abs/2610.33135
15. **UniCaMo — Unified Camera and Motion Control for Video Diffusion Models** (Qualcomm, 2026-10).  
   https://arxiv.org/abs/2611.00810
16. **MeshToken — Towards 3D-Aware Video Diffusion Models: Render-Free Human Motion Control with Mesh Tokenization** (2026-06).  
   https://arxiv.org/abs/2606.02000
17. **Cosmos 3 기술 보고서** (NVIDIA, 2026-05-31): OpenMDW-1.1, Nano/Super 가중치 공개.  
   https://research.nvidia.com/labs/cosmos-lab/cosmos3/technical-report.pdf
18. **MiniMax H3 라이선스 Q&A**: 적용 지역에서 한국·미국·EU·영국 제외.  
   https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/QA-about-License.md
19. **Wan 오픈 가중치는 2.2가 최신** (2026-07): Wan-Video 공식 저장소 기준.  
   https://howaiworks.ai/alibaba-wan-open-weights-stopped-at-2-2/
20. **MiniMax H3 모델 카드와 라이선스** (2026-08-02): FL2VA와 Ref2VA 체크포인트, 입력 제한, VAE 구조, 커뮤니티 라이선스 원문.  
   https://huggingface.co/MiniMaxAI/MiniMax-H3  
   https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE
21. **AnyGameRenderer** (2026-10): H3 Ref2VA에 LoRA를 학습한 사례.  
   https://arxiv.org/abs/2610.31466  
   https://github.com/AlayaLab/AnyGameRenderer
22. **LTX-2.5 모델 카드** (Lightricks): 22B, distilled와 dev 체크포인트, fp8과 CPU 오프로드 옵션, LTX-2.x Community License.  
   https://huggingface.co/Lightricks/LTX-2.5
23. **LTX-2.3 IC-LoRA Cameraman v2** (Cseti): 참조 영상의 카메라 움직임을 옮긴다. 연구용이며 상업 사용 불가. LTX-2.5 호환은 명시되지 않음.  
   https://huggingface.co/Cseti/LTX2.3-22B_IC-LoRA-Cameraman_v2
24. **MiniMax H3 로컬 실행 보고** (2차 자료): 양자화본의 VRAM과 렌더 시간.  
   https://runaihome.com/blog/minimax-h3-open-weights-local-ai-hardware-guide-2026/  
   https://hellogen.ai/blog/minimax-h3-local-deployment/
25. **H3 카메라 LoRA와 학습 도구**: 360° Orbit LoRA, 3인칭 카메라 LoRA, H3-World(2차 요약), ostris/ai-toolkit.  
   https://huggingface.co/pablodawson/MiniMax-H3-360-Orbit-LoRA  
   https://huggingface.co/WarmBloodAban/Minimax_H3_LoRAs  
   https://hackernoon.com/h3-world-a-33b-parameter-model-for-controllable-video-worlds  
   https://github.com/ostris/ai-toolkit
26. **Seedance 2.5** (ByteDance, API): 참조 영상의 카메라 경로 전달, 참조 입력 한도, 3D 화이트 모델 블록아웃 보도. 출시일은 출처마다 다르다(2026-07 또는 2026-08).  
   https://runware.ai/docs/models/bytedance-seedance-2-5/guides/motion-control  
   https://www.cined.com/bytedance-seedance-2-5-api-goes-live-30-second-single-shot-clips-50-reference-inputs-and-3d-camera-blockouts/
27. **MAGI-2** (Sand AI, 2026-11-24): 480B MoE, Higgsfield API. 가중치는 공개 약속만 있다. 공개 가중치는 MAGI-2-preview(114B, Apache 2.0)다.  
   https://higgsfield.ai/announcing-magi-2  
   https://chinaaidispatch.substack.com/p/sandais-video-model-leads-by-four  
   https://huggingface.co/sand-ai/MAGI-2-preview
28. **Uni3C** (Alibaba DAMO, arXiv 2504.14899): 점구름 렌더와 Plücker를 받는 PCDController(0.95B), 얼린 Wan2.1-I2V-14B, 입력 절제(Table 1). 코드 Apache 2.0. Wan2.2-TI2V-5B의 차원은 공식 config 기준.  
   https://arxiv.org/abs/2504.14899  
   https://github.com/alibaba-damo-academy/Uni3C  
   https://docs.comfy.org/built-in-nodes/WanUni3CControlnetApply  
   https://huggingface.co/Wan-AI/Wan2.2-TI2V-5B/blob/main/config.json

---

## 12. 의사결정 기록 (Decision Log)

| 일자 | 상태 | 내용 | 이유/후속 |
|---|---|---|---|
| 2026-10-29 | **방향 확정** | SceneForge를 단순 3D-previs→AI video 서비스로 정의하지 않는다 | 제작 데이터의 영속성·제어·재편집이 핵심 |
| 2026-10-29 | **방향 확정** | 음성 기반 복수 actor/object pose sequence + 휴대폰 camera take를 결합 | 감독이 입력한 연출을 구조적으로 저장 |
| 2026-10-29 | **방향 확정** | 3D 정보 자체를 생성 조건으로 제공하고 정확성을 별도로 검증 | 영상 참조만으로는 속성 준수 보장 불가 |
| 2026-10-30 | **아키텍처 제안** | Editable scene state + deterministic renderer + 3D-aware generative renderer + compositing | 제어 가능성과 사실감의 분리 |
| 2026-10-30 | **실험 필요** | G-buffer vs direct 3D features vs hybrid를 비교 | 가장 효율적인 생성 모델 인터페이스 결정 |
| 2026-10-30 | **실험 필요** | USD/렌더 엔진/video backbone/하드락 정책 결정 | 기존 툴 재사용과 제작 호환성 확보 |
| 2026-11-24 | **설계 제안** | Video backbone은 Wan2.2-5B + DAR 레시피로 시작하고 Wan2.2-A14B 또는 Cosmos 3로 확장 | DAR와 직접 비교해 앞선 연구 없음. Apache 2.0. §5.4 |
| 2026-11-24 | **설계 제안** | 라이선스에서 한국을 빼는 모델(MiniMax H3, HunyuanVideo)은 백본 후보에서 제외 | 한국에서 fine-tuning·상업 사용 불가 |
| 2026-12-01 | **방향 확정** | Phase 3 실험군을 `1-ref`, `2-depth`, `3-dar`, `4-code`로 바꾼다. 이전 C와 D는 Phase 3에서 뺀다. | §5.1. H2는 Phase 3에서 검정하지 않는다. |
| 2026-12-01 | **방향 확정** | 실험군 1–3의 백본은 MiniMax H3 Base Ref2VA다. 위 11-24 행의 H3 제외를 대체한다. | 한국 사용 별도 라이선스 허가를 받았다. §5.4 |
| 2026-12-01 | **방향 확정** | 백본을 로컬 등급(Wan2.2-TI2V-5B, LTX-2.5, H3 양자화본)과 서버 등급(H3 BF16)으로 나눠 제공한다. 실험은 서버 등급 H3로 한다. | §5.4. 로컬 H3는 사용자 지역의 라이선스를 확인해야 한다. |
| 2026-12-01 | **방향 확정** | 백본 등급을 다시 정한다. 로컬은 Wan2.2-5B Fun-Control-Camera와 H3 양자화본, 서버는 Seedance 2.5와 MAGI-2다. LTX-2.5와 서버 H3는 뺀다. 카메라 어댑터는 H3 양자화본에서 돌게 만든다. 위 행을 대체한다. | 로컬 양자화본까지 라이선스 허가를 받았다. 서버 두 모델은 API뿐이라 카메라가 `reference`에서 멈춘다. §5.4 |
| 2026-12-01 | **방향 확정** | H3 어댑터 학습 전에 네 백본의 학습 없는 `cam_trans_m`을 잰다. 어댑터는 이 기준선보다 5샷 평균 0.05 m 이상 낮고 유의할 때만 출시한다. | 프로토콜 §10 "카메라 기준선", `docs/research/2026-12-01-camera-baseline-plan.md` |
| 2026-12-07 | **방향 확정** | 해자를 셋으로 적는다. 프록시 충실도, 수정 보존, 끝에서 끝 모델 대비 품질 하한이다. | §0. 점검은 `docs/research/2026-12-07-moat-coverage.md` |
| 2026-12-07 | **방향 확정** | 자연스러움은 프록시에서 만든다. 생성 모델은 연출한 몸짓과 표정을 그대로 따른다. H3 어댑터 계획의 "보간과 무게 이동은 모델에 맡긴다"를 대체한다. | 프록시가 딱딱하면 충실할수록 영상이 어색하다. 정지 제거와 표정 경로가 먼저다. |
| 2026-12-07 | **방향 확정** | 텍스트 프롬프트는 프록시가 싣지 않는 것만 말한다. | 같은 신호가 두 경로로 들어가면 부딪친다. 효과는 `run_h3_ref2va.py --proxy-prompt`로 잰다. |
| 2026-12-07 | **설계 제안** | 수정 보존은 승인한 클립을 앵커로 두고 마스크 재생성과 합성으로 한다. 끝에서 끝 모델 대비 판정선 G0을 더한다. | 시드만 고정하면 입력이 바뀔 때 샘플 전체가 다시 뽑힌다(2026-12-06 측정). 프로토콜 §6, §11 |
| 2026-12-10 | **방향 확정** | 사람의 표정과 몸짓은 외부 영상으로 받아 외부 어댑터로 생성 모델에 넣는다. 프록시가 거칠어도 생성 영상에 그대로 나타나야 한다. 위 12-07 행의 "자연스러움은 프록시에서 만든다"를 사람이 연기한 배우에 대해 대체한다. | 사람의 연기가 독창적인 IP다. 프록시를 거친 표정은 생성 클립에 닿지 않았다(2026-12-08 측정). §0 |
| 2026-12-10 | **설계 제안** | 구조, 연기, 외형, 텍스트 스트림이 정하는 것과 겹칠 때의 우선순위를 조건 계약에 적는다. 학습 없는 프로브 P1을 먼저 돌고, 못 넘으면 연기 어댑터를 학습한다. | 서베이 10.2절의 첫 방향이다. `docs/research/2026-12-02-h3-adapter-plan.md`의 "연기 경로와 우선순위" |
| 2026-12-11 | **방향 확정** | 프록시는 가장 단순하게 둔다. 생성 모델은 구조를 지키고 자리표시 관절을 채운다. 사람이 넣은 표정과 몸짓은 프록시에 미리보기로 넣고, 생성 모델에는 거친 프록시와 따로 준다. 위 12-07 행의 "자연스러움은 프록시에서 만든다"를 모든 배우에 대해 대체한다. | 프록시를 부드럽게 만드는 데는 한계가 있다. 서베이 원문도 딱딱한 자리표시 모션을 베끼지 말라고 적는다(5.4절, 11장). §0 |
| 2026-12-11 | **설계 제안** | 연기 스트림의 표현을 셋으로 둔다. 연기 마스크 영상, 표정 트랙에서 만든 미세 표정 문장, 대사와 전달 태그다. 문장과 대사는 `run_h3_ref2va.py --expression micro`와 `--lines`로 넣는다. 미리보기 프록시와 조건 프록시를 가른다. | 마스크의 원형은 Emotion Control 워크플로다. 태그는 H3 가이드에 없는 보고라 프로브로 잰다. `docs/research/2026-12-02-h3-adapter-plan.md`의 X2, K1, P1 |
| 2026-12-11 | **설계 제안** | 조건 프록시의 세밀도를 low, mid, high로 둔다. 배우가 그 샷에서 잠근 것(접촉, 포즈 키, 손)이 세밀도를 정한다. 미리보기와 최종 영상의 일치는 요소마다 약속한다. 잠근 요소는 일치하고 풀린 요소는 생성 모델이 채운다. | CodeV(Tencent)의 두 단계와 하네스를 대조했다. CodeV는 세밀도를 섞은 쌍으로 H3를 미세조정했고 그 렌더러는 공개되지 않았다. 사전학습 H3에서 되는지는 K1이 잰다. 같은 문서의 "두 단계와 조건 프록시의 세밀도" |
| 2026-12-11 | **구현** | 연기 마스크를 FLAME과 SPECTRE 없이 만든다. DAViD(MIT)의 표면 법선을 점토로 음영하는 `performance_mask.py`와 H3에 주는 `--performance`다. 예시 take로 RTX 2080 Ti에서 돌렸다. H3 클립은 만들지 않았다. | FLAME 2020과 SPECTRE는 비상업 라이선스다. 같은 문서의 M1 |
| 2026-12-11 | **결정** | 연기 마스크의 법선은 Sapiens2 Normal이 낸다. 미리보기 프록시의 얼굴은 GNM Head다. 프록시를 만들어 모델에 넘기는 일은 K1을 기준으로 하고 프로브를 먼저 돈다. | GNM Head는 Apache 2.0이다. Sapiens2 License는 사용자가 쓸 수 있다고 판단했다. 같은 문서의 M1, G1, K1 |
| 2026-12-11 | **구현** | `performance_mask.py --surface sapiens2`와 `gnm_head.py`다. Sapiens2 0.4B와 1B를 RTX 2080 Ti에서 돌렸다. GNM 머리는 에디터의 `faceRig.ts`가 표정 트랙의 52채널로 구동한다. 에디터에는 넣지 않았고 H3 클립은 만들지 않았다. | 표정 트랙의 눈썹 값이 약해서 찡그림은 GNM 머리에도 나오지 않는다(관찰, take 하나). 같은 문서의 M1, G1 |
| 2026-12-12 | **구현** | 조건 수출이 배우마다 세밀도 low, mid, high를 낸다. mid는 관절 위의 캡슐 마네킹이고 low는 그 마네킹이 팔을 내리고 루트만 따른다. 얼굴은 어느 세밀도에서나 무표정이다. `eval-e-move`를 세 세밀도로 냈다. H3 클립은 만들지 않았다. | `eval-e-move`는 걷기 샷이 아니다. 두 배우가 제자리에 서므로 이 프로브는 루트 경로를 재지 못한다(측정, 루트의 이동 4 cm와 19 cm). 같은 문서의 K1 |

---

### 최종 정의

> **SceneForge = An editable, 3D-native production environment where artists direct actors and cameras in space and time, while generative rendering remains accountable to persistent 3D assets and explicit creative constraints.**
>
> **3D는 레퍼런스가 아니라 원본이다. 생성은 연출을 대체하지 않고, 연출의 시각적 완성을 돕는다.**
