# SceneForge 에디터 PRD

기준일은 2026-12-02다. 코드 기준은 `feat/shot-record` 브랜치의 커밋 `89f6164`다.

방향과 연구 순서는 [로드맵](SceneForge_3D_Native_Production_Roadmap.md)이 정한다. 이 문서는 에디터(`apps/editor`)가 지금 하는 일, 데이터를 저장하는 자리, 아직 없는 것을 적는다. 두 문서가 다르면 로드맵을 따른다.

이전 판은 노드 그래프를 중심에 둔 통합 계획이었다. 그 계획은 보류했다. 보류한 항목은 [보류한 범위](#보류한-범위)에 있다. 이전 판의 원문은 `git show 56bfa35:docs/archive/sceneforge_PRD_full.md`로 읽는다.

## 제품이 하는 일

SceneForge는 샷 하나를 3D 상태로 만들고, 그 상태를 영상 모델의 조건으로 넘기는 편집기다. 원본은 3D 상태다. 생성된 MP4는 결과이고 원본을 대신하지 않는다.

샷은 다음 순서로 만든다.

1. 세트와 피사체를 놓는다. 세트는 가져온 GLB다. 피사체는 리깅된 사람, 사물, 조명이다.
2. 동작을 준다. 방법은 셋이다. Kimodo 타임라인에 프롬프트와 자세 제약을 적는다. 웹캠으로 표정과 상체를 입힌다. 동작 지시를 말하거나 입력한다.
3. 카메라를 찍는다. 휴대폰을 들고 움직여 테이크를 녹화한다. 뷰포트에서 `K`로 포즈를 하나씩 찍을 수도 있다.
4. 조건을 내보낸다. 샷 카메라에서 본 스테이지 메시를 여섯 채널로 렌더한다.
5. 영상 모델을 돌린다. 지금은 에디터 밖의 스크립트가 돌린다.
6. 한 사람의 한 동작만 고친다. 바뀐 항목과 유지된 항목을 비교한다.

샷의 크기는 로드맵 §3.2를 따른다. 실내 세트 1개, 리깅된 인물 2명, 소품 1개 또는 2개, 카메라 1대다.

## 로드맵 단계별 상태

단계의 정의와 exit criterion은 로드맵 §7에 있다. 아래 표는 2026-12-02의 코드와 문서에서 확인한 것이다.

| 단계 | 에디터에 있는 것 | 아직 없는 것 | 기록 |
| --- | --- | --- | --- |
| Phase 0. 측정 기준 | 데모 스크립트, 평가 프로토콜, 속성별 잠금 수준을 적은 문서 | | [Phase 0 문서](phase0/README.md) |
| Phase 1. 편집할 수 있는 3D와 동작 | 세트 GLB와 리깅된 액터 가져오기. 사진으로 만든 전신 액터. 사람과 사물마다 `instanceId`와 자산 리비전 고정. Kimodo 타임라인의 프롬프트, 전신과 손발 자세 제약, 경로점. ARDY 실시간 조종. 웹캠 표정과 상체. 모션 리비전과 되돌리기. | 음성으로 표정을 만드는 Audio2Face-3D. 동작 지시 입력은 Action Graph를 저장하지만, 그 경로의 모션 모델은 스텁(`StubMotionModel`)이다. Kimodo와 이어져 있지 않다. | [Phase 1 편집 검증](phase1/review.md), `artifacts/phase1/` |
| Phase 2. 휴대폰 카메라와 확정 렌더 | QR 페어링. iPhone Safari의 마커 촬영과 iPhone ARKit 앱. 테이크는 원본 샘플, 보정, 추적 이벤트, 스크래치 오디오를 가상 카메라 키와 따로 저장한다. 렌더 패스 내보내기. | exit criterion을 확인한 기록 문서 | [샷 작성 플로우](user-flows/shot-authoring.md)의 휴대폰 절, `apps/editor/scripts/verify-phase2.mjs` |
| Phase 3. 영상 모델 기준선 | 조건 번들 내보내기. 카메라가 움직이는 평가 샷 5개. 카메라 기준선의 실행기와 측정 도구. | 실험군 `1-ref`, `2-depth`, `3-dar`, `4-code`의 비교와 G1, G2 판정. pose, identity, contact 측정 도구. | [카메라 기준선 결과](research/2026-12-02-camera-baseline.md), [H3 어댑터 계획](research/2026-12-02-h3-adapter-plan.md), [해자 점검](research/2026-12-07-moat-coverage.md) |
| Phase 4. 제약을 지키는 생성과 부분 수정 | 데이터만 있다. 수정 이벤트의 `preserve`와 `recompute` 목록, 출력의 제약 수준 `hard_locked`, `geometry_locked`, `generative`. | 잠금 정책의 실행. 확정 렌더와 생성 렌더의 합성. DCC 왕복. | |

Phase 3의 첫 결과는 카메라 기준선이다. 학습하지 않은 H3 양자화본에 회색 프리비즈를 참조 영상으로 주면 5샷 평균 `cam_trans_m`이 0.0210 m다. 판정선 0.0628 m 안이라서 카메라 어댑터는 내지 않는다. 이 판정은 시드 하나로 낸 조건부 판정이다. 같은 실행에서 H3는 프리비즈의 딱딱한 모션과 마네킹 같은 외형도 따라 그렸다. 다음 작업은 그 문제를 다루는 H3 어댑터 계획이다.

## 화면

화면은 Stage 하나다. `src/app/App.tsx`는 상단 바와 `StagePanel`만 붙인다.

- 상단 바에는 **Generate video**, **Undo**, **Redo**, 샷 이름, 선택한 테이크가 있다.
- 모드는 둘이다. **Scene**에서 피사체를 놓고 동작을 준다. **Motion**에서 카메라를 찍는다. 두 모드는 같은 샷의 같은 프레임을 본다.
- 위쪽의 **동작 지시** 입력은 마이크와 글자를 받는다.
- 서랍은 넷이다. **Add assets**, **Subjects**, **Camera trajectory**, **Scene output**이다.
- 아래쪽은 모드마다 다르다. Scene에는 샷 프레임 슬라이더와 Kimodo 타임라인이 있다. Motion에는 테이크 목록이 붙은 타임라인이 있다.

화면에 보여 줄 것과 숨길 것은 [에디터 UI 규칙](../.cursor/rules/sceneforge-editor-ui.mdc)에 있다.

## 저장하는 것

### 샷 기록

샷 하나의 원본은 `project.shots[샷 id]`의 `Shot`이다. 타입은 [domain/shot/types.ts](../apps/editor/src/domain/shot/types.ts)에, 설계 이유는 [RATIONALE.md](../apps/editor/src/domain/shot/RATIONALE.md)에 있다.

| 필드 | 담는 것 |
| --- | --- |
| `time` | fps와 길이. 샷의 시계는 이것 하나다. 프레임은 정수다. |
| `subjects` | 사람, 사물, 조명. 각각 배치를 가진다. 사람과 사물은 `motion`, `instanceId`, 자산 리비전 고정(`assetRef`)도 가진다. |
| `camera` | 렌즈, 보간, 테이크 목록, 선택한 테이크. |
| `environment` | 세트의 `worldId`와 리비전. |
| `contacts`, `overrides` | 접촉 목록과, 접촉을 바꾼 수정 이벤트. 수정 이벤트는 유지할 항목(`preserve`)과 다시 계산할 항목(`recompute`)을 적는다. |
| `revisions`, `headRevisionId` | 모션 수정 이력. 리비전마다 어느 배우가 어느 클립을 어느 프레임에 쓰는지(`motionSpans`)를 적는다. |
| `motionSources` | 모션 클립. 키는 클립의 sha256이다. |
| `renders` | Generate 영수증. 렌더가 끝날 때마다 하나를 덧붙인다. |

규칙은 셋이다.

- 모든 수정은 `ShotCommand`다. Command 버스가 적용하고 Undo와 Redo도 Command 단위다.
- 모델에 보내는 값 `ShotModelInput`은 저장하지 않는다. `prepareModelInput`이 샷에서 매번 만든다. 그래서 커넥터를 바꿔도 샷 필드는 바뀌지 않는다.
- 렌더는 영수증을 덧붙이고 끝난다. 피사체와 카메라를 바꾸지 않는다.

### 씬 상태

`project.sceneStates[worldId]`는 세트 하나에 놓인 자산과 인스턴스의 기록이다. 자산, 자산 리비전, 액터 인스턴스, 사물 인스턴스를 persistent ID로 적는다. 좌표 계약도 여기에 있다. 스키마는 [domain/worlds/sceneState.ts](../apps/editor/src/domain/worlds/sceneState.ts)의 `sceneStateSchema`다. 로드맵 §4.1의 `Asset`, `ActorInstance`, `ObjectInstance`가 이 스키마다.

### 프로젝트 파일

프로젝트는 브라우저 localStorage의 `sceneforge-editor-state-v3` 키에 저장한다. envelope 버전은 2다. 불러올 때 Zod 스키마로 검증한다. 가져온 GLB와 테이크 오디오는 크기 때문에 IndexedDB에 둔다.

## 그래프라는 말이 가리키는 것

이 저장소에서 그래프는 다섯 가지를 가리킨다. 앞의 넷은 지금 쓰는 작은 데이터다. 이름은 그래프이지만 모양은 id로 서로를 가리키는 목록이다. 다섯째가 이전 계획의 노드 그래프다.

| 이름 | 담는 것 | 코드 | 쓰는 곳 |
| --- | --- | --- | --- |
| Action Graph | 동작 지시 한 문장을 배우별 이벤트로 풀어 쓴 목록이다. 이벤트 하나는 누가, 무엇을, 몇 프레임부터 몇 프레임까지 하는지를 적는다. | `domain/speech2motion/actionGraph.ts` | 동작 지시 입력이 만든다. `project.speech2motion[샷 id]`에 저장한다. |
| Contact graph | 접촉 목록이다. 한 줄은 누구의 어느 부위가 누구 또는 무엇에 몇 프레임 동안 닿는지를 적는다. | Action Graph 안의 `contact_graph` | 동작 파이프라인이 접촉 솔버에 넘긴다. 수정 범위를 계산할 때도 읽는다. |
| Motion condition graph | 영상 모델에 넘길 모션 조건이다. 어느 배우가 어느 모션 클립을 어느 프레임 구간에 쓰는지를 적는다. | `domain/shot/motionConditions.ts` | 저장하지 않는다. 샷의 현재 리비전에서 계산해 `ShotModelInput`에 싣는다. |
| Dependency fingerprint | 출력 하나를 만든 입력의 지문이다. 자산 리비전, 모델 버전, 시드, 패스 해시 넷이다. 지문이 달라지면 그 출력을 낡은 것으로 본다. | `core/dependency/fingerprint.ts` | 렌더 패스 해시와 수정 뒤의 보존 검사가 쓴다. |
| 노드 그래프 | 이전 계획의 저장 구조다. 아래에 설명한다. | `domain/graph/` | 여는 화면이 없다. |

### 노드 그래프는 무엇이었나

이전 계획은 컷 하나를 노드의 그래프로 저장했다.

- 노드는 컷을 만드는 재료 하나다. 카메라 경로, 배우 배치, 조명이 각각 노드다.
- 엣지는 한 노드의 출력이 다른 노드의 입력이라는 연결이다.
- 컷마다 그래프가 하나 있다.
- 여러 컷이 노드 하나를 같이 쓰는 방법은 셋이다. Shared는 같은 노드를 같이 쓴다. 그 노드를 고치면 쓰는 컷이 모두 바뀐다. Instance는 원본을 따르고 일부 값만 그 컷에서 덮어쓴다. Local은 복사본이고 원본과 끊긴다.
- 목적은 부분 재렌더다. 노드를 고치면 엣지를 따라가서 그 노드를 쓰는 컷만 다시 렌더한다.

이 구조는 컷 여러 개가 재료를 공유할 때 쓸모가 있다. 로드맵의 최소 범위는 샷 하나다. 로드맵이 말하는 부분 수정의 단위도 노드가 아니다. 단위는 인물, 접촉, 프레임 구간이고, 수정 이벤트의 `preserve`와 `recompute` 목록이 그 범위를 적는다. 그래서 노드 그래프를 보류했다.

### 노드 그래프의 지금 상태

- Stage는 배치, 사물 궤적, 카메라를 노드에 쓰지 않는다. 샷 기록에 쓴다.
- 예외가 하나 있다. 뷰포트의 관절 기즈모는 SMPL-X 키를 아직 `ActorPoseNode`에 쓴다. 명령은 `SET_JOINT_ROTATION`과 `ADD_POSE_KEYFRAME` 계열이고 [application/commands/apply.ts](../apps/editor/src/application/commands/apply.ts)가 적용한다.
- 저장 파일에는 `nodes`, `clipGraphs`, `references`, `dependencyMap` 필드가 남아 있다. 옛 프로젝트를 열면 `projectWithShots`가 노드에서 샷 기록을 만든다. 반대 방향의 변환은 없다.
- 그래프, Inspector, Library 패널은 커밋 `c2829fc`에서 지웠다.
- `domain/graph/`, `core/cache/`, `core/dependency/`의 노드 쪽 코드와 테스트는 남아 있다. 지우지도 않고 새 기능의 기준으로 쓰지도 않는다. 이 규칙은 [개요 규칙](../.cursor/rules/sceneforge-overview.mdc)과 [엔지니어링 규칙](../.cursor/rules/sceneforge-engineering.mdc)에 있다.

## 생성 경로

경로는 둘이다. 지금 실험은 둘째 경로로 한다.

**Generate video 버튼.** `prepareModelInput`이 막는 경우가 셋이다. 테이크를 고르지 않았다. 세트가 이미지나 비디오 프록시다. 마커만 있고 세트의 지오메트리가 없다. 이때는 이유를 돌려준다. 막지 않으면 커넥터 `h3-lab`([createVideoConnector.ts](../apps/editor/src/infrastructure/connectors/video/createVideoConnector.ts))이 열린 뷰포트에서 h3-ref2va 조건 번들을 렌더한다. Export video conditions와 같은 렌더이고, 월드뷰가 보여 준 프레임이다. 번들의 `generateHash`가 영수증의 샷과 다르면 보내지 않는다. 번들은 `/api/h3/jobs`로 가고, `MODEL_SERVER_URL`이 있으면 랩의 에디터로 넘어간다. 랩의 에디터([h3Jobs.ts](../apps/editor/server/h3Jobs.ts))는 `h3_queue.py`로 한 클립을 만든다. 레시피는 [editor-recipe.json](../artifacts/h3-lab/editor-recipe.json)이다. 배우 사진은 씬의 에셋 핀으로 [cast-registry.json](../artifacts/h3-lab/cast-registry.json)에서 찾는다. 랩에 H3 실행 환경이 없으면 파일을 만들지 않고 그 이유를 담은 `stubbed` 영수증을 남긴다. 설정은 [h3_setup.md](../apps/editor/scripts/h3_setup.md#generate-video-from-the-editor)에 있다.

**조건 번들과 스크립트.** **Scene output** 서랍의 **Export video conditions**가 `<샷 id>-<규격>-conditions.tar`를 내려받는다. 번들은 `rgb`, `depth`, `normal`, `world_position`, `instance`, `tracking` 채널과 `manifest.json`이다. `manifest.json`의 `cameras[]`에 프레임별 `K`와 `c2w`가 있다. 프레임 수와 해상도는 모델 규격을 따른다. 규격은 [conditionPasses.ts](../apps/editor/src/domain/render/conditionPasses.ts)의 `CONDITION_SPECS`에 있고 지금은 Wan2.2 Fun 5B Control-Camera, MiniMax H3 Ref2VA, Wan2.1 VACE 1.3B 셋이다. `apps/editor/scripts/`의 `run_wan_camera.py`와 `run_h3_ref2va.py`가 번들을 받아 모델을 돌리고, `camera_metrics.py`가 출력 영상의 카메라 오차를 잰다.

백본의 등급과 카메라를 넣는 경로는 로드맵 §5.4에 있다.

## 코드가 놓인 자리

경로는 `apps/editor/` 아래다.

| 경로 | 내용 |
| --- | --- |
| `src/app/`, `src/panels/stage/`, `src/presentation/` | 화면. 상단 바와 Stage. |
| `src/state/editorStore.tsx` | 스토어와 리듀서. 저장과 불러오기를 부른다. |
| `src/application/commands/` | Command 버스. 적용, Undo, Redo. |
| `src/application/services/`, `src/application/voice/` | 가져오기, 휴대폰 테이크, Kimodo, 샷 렌더, 동작 지시의 계획. |
| `src/domain/shot/` | 샷 기록, `ShotCommand`, 카메라 테이크, 모델 입력. |
| `src/domain/worlds/` | 씬 상태, 자산 리비전, 좌표 계약, 세트 가져오기. |
| `src/domain/sceneAuthoring/` | Kimodo 초안, SOMA 모션, 접촉, 보존 검사, 데모 샷과 평가 샷. |
| `src/domain/speech2motion/` | Action Graph, 접촉 솔버, 보존 검증. |
| `src/domain/render/` | 렌더 패스와 조건 채널. |
| `src/infrastructure/` | 저장, 영상 커넥터, 사진 액터, 음성 입력. |
| `src/mobile-camera/`, `mobile-camera.html` | 휴대폰 브라우저의 촬영 페이지. |
| `server/` | Vite 개발 서버의 API. Kimodo, ARDY, 사진 액터, 휴대폰 릴레이. |
| `scripts/` | 모델 실행기, 측정 도구, 검증 스크립트. |
| `../ios/SceneForgeCamera/` | iPhone ARKit 촬영 앱. |

`src/core/`, `src/domain/graph/`, `src/domain/timeline/`, `src/domain/rendering/`, `src/domain/performance/`, `src/domain/direction/`, `src/domain/editorial/`, `src/domain/workflow/`는 이전 계획에서 온 폴더다. 전부 죽은 코드는 아니다. 샷 경로가 그 일부를 부른다. `core/dependency/fingerprint.ts`와 `domain/rendering/capabilities.ts`가 그 예다.

계층과 의존 방향은 [개요 규칙](../.cursor/rules/sceneforge-overview.mdc)에 있다. 검사는 `apps/editor`에서 `npx tsc -p tsconfig.json --noEmit`와 `npm test`다.

## 보류한 범위

이전 계획의 항목 가운데 지금 만들지 않는 것이다.

| 항목 | 이전 계획의 내용 | 지금 |
| --- | --- | --- |
| 노드 그래프 편집기 | 컷의 노드와 엣지를 보고 고치는 화면. Inspector와 Library가 딸려 있다. | 화면을 지웠다. 타입과 연산은 `domain/graph/`에 있다. |
| 부분 재렌더 승인 | Shared 노드를 고치면 영향받는 컷의 목록을 먼저 보여 준다. 승인하면 그 컷만 다시 렌더한다. | 화면을 지웠다. 계산 코드는 `core/dependency/`와 `core/cache/`에 있다. |
| 멀티컷 IDE | 타임라인에 컷을 늘어놓는다. 컷들이 월드와 노드를 공유한다. 컷마다 Variant를 둔다. | 타임라인 패널을 지웠다. 샷 선택기가 샷을 하나씩 연다. 타입은 `domain/timeline/`에 있다. |
| 월드 생성 | 이미지 한 장에서 Lyra 2.0으로 3D 월드를 만든다. | 세트는 가져온다. 로드맵 Phase 1은 image to location을 나중으로 둔다. 커넥터 코드는 `core/lyra/`에 있다. |
| 연기 계획과 편집 교환 | 컷별 Performance Plan. CAM, AUD, PERF 트랙. OTIO, Premiere XML, EDL 왕복. | Direction 패널을 지웠다. 코드는 `domain/performance/`와 `domain/editorial/`에 있다. |
| 단계 안내와 Assistant | World, Stage, Camera, Performance, Render 순서의 상단 안내. 채팅 패널. | 둘 다 지웠다. `domain/workflow/shotWorkflow.ts`가 남아 있고 부르는 곳이 없다. |

로드맵 §3.2의 최소 범위가 끝나기 전에는 이 항목을 다시 열지 않는다. 로드맵 Phase 4의 부분 수정은 이 항목을 다시 여는 작업이 아니다.

이전 계획의 상세 설계는 [node_graph_architecture.md](archive/node_graph_architecture.md)와 [blueprint_sceneforge.md](archive/blueprint_sceneforge.md)에 있다. 두 문서는 고치지 않았고 현재 코드와 맞지 않는다.
