# 카메라 기준선 실행 계획 (2026-12-01)

[평가 프로토콜](../phase0/02-evaluation-protocol.md) §10 "카메라 기준선"을 실행하는 순서다. 결과는 두 가지를 정한다. 서버 등급의 카메라가 쓸 만한지, 그리고 H3 어댑터가 넘어야 할 기준선이 얼마인지다. H3 어댑터 학습은 이 계획이 끝난 뒤에 시작한다.

## 바뀌는 것

- 에디터가 백본별 규격(24 fps, 프레임 수, 해상도)으로 조건 번들을 낸다. 지금은 Wan2.1 규격(16 fps, 81프레임, 480p)만 낸다.
- 카메라가 움직이는 평가 샷 5개가 에디터에서 열린다. 지금 에디터가 여는 샷은 카메라가 고정된 `shot-phase1-edit-review` 하나다.
- 영상과 번들 매니페스트에서 `cam_trans_m`을 내는 측정 도구가 생긴다.
- 백본 네 개의 실행기가 같은 번들을 받아 영상을 낸다.

## 단위와 순서

| id | 단위 | 의존 | 손대는 곳 |
| --- | --- | --- | --- |
| P0 | 장비마다 로컬 백본이 도는지 (2080 Ti, 5080 끝남) | 없음 | `.local/` 만 |
| U1 | 카메라 측정 도구 | 없음 | `apps/editor/scripts/` |
| U2 | 백본별 조건 수출 규격 | 없음 | `apps/editor/src/domain/render/conditionPasses.ts`, `apps/editor/src/panels/stage/ConditionExport.tsx`, `StagePanel.tsx` |
| U3 | 이동 카메라 평가 샷 5개 | 없음 | `apps/editor/src/domain/shot/` 픽스처, 샷 로더 |
| U4 | 헤드리스 번들 수출 | U2, U3 | `apps/editor/scripts/` |
| U5 | 로컬 실행기 (Wan, H3) | P0, U4 | `apps/editor/scripts/` |
| U6 | 서버 실행기 (Seedance 2.5, MAGI-2) | U4, API 키 | `apps/editor/scripts/` |
| U7 | 실행, 표, 판정 | U1, U5, U6 | `docs/research/` |

U1, U2, U3은 서로 독립이고 각각 브랜치에서 바로 시작한다. U2는 수출 화면의 동작을 바꾸므로 병합 전에 사람 검토를 받는다.

## 장비

U1부터의 작업은 RTX 5080 16GB 장비에서 한다(2026-12-01 결정). [2026-11-29 프로토타입](2026-11-29-phase3-conditioning-prototype.md)을 돌린 장비다. 그 장비의 WSL `~/sf-video/`에 Wan 계열 가중치와 출력이 있다. 5080은 Blackwell이라 H3 텍스트 인코더의 NVFP4 빌드도 후보다.

이 계획을 쓴 PC는 RTX 2080 Ti 11GB(Turing), RAM 128GB다. Turing에는 bf16 텐서 코어, FP8, FP4가 없어서 H3는 GGUF만 후보다. P0은 이 2080 Ti에서 먼저 돌았다([기록](2026-12-02-p0-local-backbones-2080ti.md)). Wan은 클립당 약 9.3분이라 보조 실행 장비로 쓸 수 있다. H3는 fp32로만 돌아 832×480에서도 17분이 걸려서 이 장비에서 돌리지 않는다. U5에 쓸 H3 수치는 5080에서 P0을 다시 돌려 얻었다(아래 P0).

## P0. 장비마다 로컬 백본이 도는지

- [x] 2080 Ti: 알려진 궤적의 회색·depth 클립과 매니페스트를 만들어 H3 Ref2VA Q3_K_M GGUF와 Wan2.2-Fun-5B-Control-Camera를 돌렸다([기록](2026-12-02-p0-local-backbones-2080ti.md)). 아래는 5080 결과다.
- [x] 5080 클립과 매니페스트: 따로 만들지 않고 U4의 번들을 썼다.
- [x] H3 Ref2VA: "돌지만 느리다". 연산은 bf16이고 1344×768에서 돌았다. 2080 Ti 기록이 권한 `--reserve-vram` 없이 VRAM이 넘치지 않았다. 5080에서 1344×768, 192프레임 클립 하나가 4321–4340초다. 스텝당 212초, GPU 전체 메모리 최대 15.4 GB다. `<Video 1>`을 받고 그 카메라를 따른다.
- [x] Wan2.2-Fun-5B-Control-Camera: "돌지만 느리다". 1280×704, 121프레임 클립 하나가 1467–1573초다. 스텝당 25.5초, torch 최대 할당 14.4 GB다. 사용자 정의 궤적을 받는다.
- [x] 장비: U5는 이 5080의 Windows 쪽에서 돌린다. WSL 메모리 한도 30 GB에서 Wan 파이프라인(CPU 메모리 약 26 GB)이 다른 세션의 Pixal3D 작업을 OOM으로 밀어냈다.
- 계획과 다른 점: H3는 GGUF 대신 ComfyUI 공식 템플릿의 `minimax_h3_ref2va_pruned_int8_convrot`(21 GB)과 NVFP4 텍스트 인코더(15.7 GB)를 썼다. Hugging Face의 Ref2VA GGUF(`Abiray/MiniMax-H3-GGUF`)는 가지치기 전 모델의 양자화라 Q3도 15.6 GB다. 공식 템플릿의 int8 파일이 더 작다.

## U1. 카메라 측정 도구

- [x] 의존 없음.
- [x] 파일: `apps/editor/scripts/camera_metrics.py`, `camera_metrics_test.py`.
- [x] 변경: 출력 영상과 번들 `manifest.json`을 받아 §4의 회전, 이동(`cam_trans_m`), 유사 변환 보조 수치, 드리프트 플래그, 결측률을 JSON으로 낸다. 정렬은 첫 프레임 하나에서만 한다. 스케일은 첫 프레임의 추정 depth와 번들 depth의 비율로 맞춘다. 정렬 기준인 0번 프레임은 오차가 0이므로 통계에서 뺀다.
- [x] 추정기: VGGT로 고정한다. 아래 표와 라이선스 항목을 본다. P0(2080 Ti)에서 H3 출력의 첫 프레임 화각이 입력보다 넓었다. 그래서 추정기는 영상마다 내부 파라미터를 추정해야 한다. VGGT는 프레임마다 외부와 내부 파라미터를 함께 추정한다(`pose_encoding_to_extri_intri`). 지표는 외부 파라미터만 쓴다.
- [x] 결과: 샷마다 `cam_trans_m` 한 줄이 나온다.
- [x] 단위 검증: `python -m unittest camera_metrics_test` 5개가 통과한다. 다른 좌표계와 스케일로 옮긴 같은 경로는 0을 낸다. 0번 뒤 프레임에 5 cm를 더한 경로는 0.05 m를 낸다. 커지는 오차는 드리프트로 표시된다. 결측 프레임은 세고 통계에서 뺀다.
- [x] 실검증: P0의 회색 클립은 2080 Ti PC에만 있다. 그래서 U3 다섯 샷의 H3 규격 번들 `rgb` 채널로 바닥을 냈다.
- [x] 성능: VGGT 128프레임은 샷당 25–28초, 최대 VRAM 12.8 GB다(모델 로드 포함, 5회).

추정기 비교. 다섯 샷의 뷰포트 렌더에서 잰 `cam_trans_m`(m)이다. 샷마다 1회, 결측은 모두 0%다.

| 샷 | VGGT 64프레임 | MapAnything 64프레임 | VGGT 128프레임 |
| --- | --- | --- | --- |
| `eval-h-cross` | 0.0060 | 0.0728 | 0.0076 |
| `eval-p-occlude` | 0.0087 | 0.1132 | 0.0128 |
| `eval-both-orbit` | 0.0210 | 0.1469 | 0.0241 |
| `eval-e-move` | 0.0085 | 0.0451 | 0.0069 |
| `eval-e-cross` | 0.0066 | 0.1064 | 0.0075 |
| 평균 | 0.0102 | 0.0969 | 0.0118 |

- 바닥은 VGGT 128프레임의 5샷 평균 0.0118 m다. 서버 등급 판정선(바닥 + 0.05 m)은 0.062 m다.
- MapAnything은 다섯 샷 모두 드리프트 플래그가 섰다. `eval-h-cross`에서 첫 프레임 depth 비율 스케일(1.229)과 경로 전체에 맞춘 스케일(1.138)이 7.4% 어긋난다. VGGT는 1.4% 어긋난다. 오차가 경로를 따라 선형으로 커지는 것도 스케일 불일치와 맞다.
- 같은 입력을 VGGT로 두 번 돌린 차는 0.6%다. 64프레임과 128프레임의 차(`eval-p-occlude`에서 0.0041 m)가 그보다 크다. 그래서 백본 출력도 같은 128프레임으로 잰다.
- 189프레임 전부를 넣으면 15.8 GB를 쓰고 319초가 걸린다. 128프레임의 11배다.
- MegaSaM은 돌리지 않았다. 검증된 스택이 CUDA 11.8과 PyTorch 2.0.1이라 Blackwell(sm_120) 커널이 없다. 또 UniDepth와 DepthAnything에 의존한다. 대신 가중치가 Apache 2.0인 `facebook/map-anything-apache`를 두 번째 후보로 돌렸다.
- 라이선스: VGGT 코드는 상업 사용이 허용된다. 그러나 이번에 쓴 `facebook/VGGT-1B` 가중치는 CC BY-NC 4.0이다. 상업 사용이 되는 `facebook/VGGT-1B-Commercial`은 신청 승인이 필요한 gated 저장소다. 이 PC에는 Hugging Face 토큰이 없어서 받지 못했다.

환경: WSL `~/sf-cam/`(`env`, `models/VGGT-1B`, `models/map-anything-apache`). 설치 스크립트는 `.local/camera-baseline/setup-estimators.sh`다. VGGT 커밋은 `a288dd0`, MapAnything 커밋은 `3d10cf7`, torch는 2.7.1+cu128이다. 결과 JSON은 `.local/camera-baseline/floor/`에 있다.

## U2. 백본별 조건 수출 규격

- [x] 의존 없음.
- [x] 파일: `conditionPasses.ts`, `conditionPasses.test.ts`, `ConditionExport.tsx`, `StagePanel.tsx`, `StageViewport.tsx`.
- [x] 변경: `CONDITION_SPECS` 표가 백본 id마다 fps, 최소·최대 프레임 수, 프레임 격자(`frameStep * k + frameOffset`), 해상도 목록을 갖는다. 행은 `wan2.2-fun-5b-camera`(24 fps, 최대 121프레임, `4k + 1`, 1280×704), `h3-ref2va`(24 fps, 107–362프레임, `17k + 5`, 1344×768), `wan2.1-vace-1.3b`(기존 규격)다. Wan2.2의 해상도는 VideoX-Fun `predict_v2v_control_camera_5b.py`의 `sample_size = [704, 1280]`이다. H3의 격자는 ComfyUI `comfy_extras/nodes_minimax_h3.py`가 길이를 `17k + 5`로 맞추는 데서 왔고(P0에서도 노드가 97프레임 참조 영상을 90프레임으로 잘랐다), 학습 범위는 같은 파일의 설명대로 약 124–362프레임이다. 매니페스트는 `formatVersion: 2`이고, `spec`과 카메라마다 `shotFrame`(소수)과 `seconds`를 적는다.
- [x] 확인할 것: 플레이헤드는 소수 프레임을 받지 않는다. `shotLocalFrame`이 반올림한다. 카메라, 소품 키, 모션 클립 샘플러는 이미 소수 프레임을 받는다. 그래서 수출 중에만 `StagePanel`이 플레이헤드 대신 소수 시각을 평가한다. 플레이헤드는 움직이지 않는다.
- [x] 결과: **Scene output** 서랍의 **Video model**에서 규격을 고르면 그 규격의 번들이 나온다. 샷이 최소 프레임보다 짧으면 "MiniMax H3 Ref2VA needs at least 107 frames at 24 fps. This 4.00 s shot gives 90."처럼 프레임 수로 거절한다.
- [x] 단위 검증: 16 fps 128프레임 샷을 24 fps로 뽑으면 192프레임(17 × 11 + 5)이다. 시각은 반복 없이 늘고, 마지막 시각은 127.33프레임이다. 시각은 샷 길이(128프레임) 안에만 둔다. 16 fps 샷의 127번 프레임은 7.9375–8.0초를 덮고, 카메라와 모션 클립은 마지막 키를 넘으면 그 값을 유지한다. 샷 프레임 128개 모두가 §1의 짝 `floor(1.5i + 0.5)`를 1/48초 안에 갖는다.
- [x] 실검증: `eval-h-cross`의 H3 번들 매니페스트가 24 fps, 1344×768, 192프레임을 적는다. 첫 구현(189프레임) 때 렌더한 `c2w`와 `K`는 `resolveCameraTakeFrames`의 정답과 이동 오차 0, 회전 오차 5.6e-17로 같았다.
- [x] 화면 비율: 카메라 뷰는 16:9(1.778), 번들은 1.75다. 번들 K는 그 크기에서 다시 계산해 fx = fy(1045.33)다. 가로 화각이 같고 번들이 위아래로 1.6% 더 보인다. 이전 번들은 16:9 투영을 832×480에 그대로 써서 fx/fy가 0.975였다.
- [x] 성능: 검증 브라우저를 GPU(D3D11)로 몰았다. Wan2.1 번들(61 × 832×480)은 12–16초(3회), Wan2.2 번들(121 × 1280×704)은 39–42초(3회), H3 번들(189 × 1344×768)은 65–73초(9회)다. 이전 Wan2.1 번들은 SwiftShader에서 393초였다. H3 번들 하나는 약 790 MB다.

고친 것: 첫 구현은 H3에도 `4k + 1`을 쓰고 시각을 마지막 샷 프레임(127) 이하로 묶어 189프레임을 냈다. 그러면 §1의 짝 맞춤에서 샷 프레임 126과 127이 짝을 잃는다. H3의 실제 격자 `17k + 5`와 "샷 길이 안" 규칙으로 바꾸자 192프레임이 되어 짝이 모두 생겼다.

## U3. 이동 카메라 평가 샷 5개

- [x] 의존 없음.
- [x] 파일: `apps/editor/src/domain/sceneAuthoring/evalShots.ts`(샷 표), `demoShots.ts`(샷 선택기가 설치하는 내장 샷 등록표), `phase1Demo.ts`의 `createClassroomShot`. 설치 명령은 `INSTALL_PHASE1_DEMO`에서 `INSTALL_DEMO_SHOT { shotId }`로 바꿨다. 리팩터 뒤 Phase 1 데모 샷 JSON은 바이트 단위로 같다.
- [x] 변경: 다섯 샷은 16 fps, 128프레임이다. 카메라는 `source: "manual"`, 선형 키다.
- [x] 출발점을 바꿨다. `shot-handshake-cup`의 방(`apartment_livingroom`)에는 `room.glb`가 없다. 테이블과 컵 메시도 저장소에 없다. 그래서 실제 메시가 있는 Phase 1 교실, 배우 A·B 리그를 쓴다.
- [x] 확인할 것: H, P, E 연기 데이터는 없다. 정지 배우 대신 교실의 Kimodo 클립(손 흔들기, 인사, 걷기)을 대역으로 쓴다. 교차 샷은 배우가 움직여야 성립하기 때문이다. 대역 연기는 `EVAL_SHOTS[id].performance`에 적었다.
- [x] 결과: 샷 선택기에 다섯 샷이 있고, 각 샷을 열어 **샷 카메라**로 재생할 수 있다.
- [x] 단위 검증: `evalShots.test.ts`가 다섯 샷의 설치, `parseShot` 왕복, 16 fps·128프레임, `manual` 테이크, 서로 다른 키 2개 이상을 확인한다.
- [x] 실검증: 첫 프레임과 마지막 프레임 스크린샷이 `.local/verify-editor/runs/eval-shots/export-h3/`에 있다. `eval-p-occlude`의 첫 카메라가 창문 벽에 걸려 x 3.6 m에서 3.0 m로 옮겼다.
- [x] 가림: 번들 instance 채널에 §2 규칙(가시 면적이 중앙값의 5% 미만으로 8 샷 프레임 이상, 앞뒤로 보임)을 적용해 쟀다. 스크립트는 `.local/camera-baseline/occlusion.py`다.

| 샷 | 카메라 | 대역 연기 | B 가림 사건 |
| --- | --- | --- | --- |
| `eval-h-cross` | 돌리 0.6 m, 오른쪽 1.2 m | A 손 흔들기, B가 A 뒤로 걸어가 멈춤 | 23.3 샷 프레임 |
| `eval-p-occlude` | 트럭 2.2 m | A 인사(등을 보임), B 손 흔들기 | 12.0 샷 프레임 |
| `eval-both-orbit` | 궤도 60°, 반경 3.6 m | A 손 흔들기, B 인사 | 없음(의도) |
| `eval-e-move` | 밀어 들어가며 팬, 2.1 m | A 손 흔들기, B 인사 | 없음(의도) |
| `eval-e-cross` | 트럭 1.2 m | A 손 흔들기, B 인사 뒤 A 뒤로 가려짐 | 16.7 샷 프레임 |

`eval-e-cross`는 세 번 고쳤다. B가 숙인 채 A 뒤를 지나면 머리가 A의 목과 겨드랑이 틈으로 비쳐 가시 면적이 5.6–6.0%에서 멈췄다. 인사를 0–4초에 끝내고 A를 카메라 쪽으로 당겨 해결했다.

## U4. 헤드리스 번들 수출

- [x] 의존: U2, U3.
- [x] 파일: `apps/editor/scripts/export_conditions.mjs`. 새 의존성은 없다. 기존 `verify-*.mjs`처럼 `playwright-core`를 `PLAYWRIGHT_MODULE`에서 찾는다.
- [x] 변경: 스크립트가 자기 Vite 서버(포트 4182, 따로 쓰는 최적화 캐시)를 띄우고, GPU(D3D11) Chrome에서 샷과 규격을 골라 수출을 누르고 tar를 저장한다. 저장한 매니페스트를 Vite로 불러온 `conditionPasses.ts`의 `conditionFrameSchedule`과 규격 표로 검사한다. 검사를 통과한 번들이 이미 있으면 다시 내지 않는다.
- [x] 결과: `node apps/editor/scripts/export_conditions.mjs --out .local/camera-baseline/bundles` 한 줄로 5샷 × 2규격 번들 10개가 나온다. H3 번들은 192프레임, 69–75초, Wan2.2 번들은 121프레임, 40–46초다. 페이지 오류는 없다. 기록은 `.local/camera-baseline/bundles/exports.json`이다.
- [x] 검증: 열 개 매니페스트가 규격의 프레임 수, 해상도, fps, 샷 시각과 맞는다. `eval-h-cross` Wan2.2 번들을 검증 하네스가 UI로 낸 번들(`.local/verify-editor/runs/eval-shots/spec-compare/`)과 파일마다 비교했다. 파일 728개 중 매니페스트와 depth, normal, world_position, instance, tracking은 바이트가 같다. 다른 것은 `scene.json`(그 사이 바뀐 샷 이름과 생성 시각)과 rgb 7장이다. rgb 7장은 각각 한 픽셀만 다르다. GPU 래스터화의 경계 픽셀로 본다(추론).

## U5. 로컬 실행기

- [x] 의존: P0, U4.
- [x] 파일: `apps/editor/scripts/run_wan_camera.py`, `apps/editor/scripts/run_h3_ref2va.py`. 모델과 환경은 `.local/videox/`, `.local/comfyui/`에 둔다.
- [x] 변경: 두 실행기 모두 번들 여러 개를 받아 모델을 한 번 올리고, 시드 0으로 모든 샷을 돈 뒤 다음 시드로 간다. 영상과 기록이 있는 클립은 건너뛴다.
  - Wan은 매니페스트의 `K`, `c2w`를 CameraCtrl 포즈 행으로 바꾸고 VideoX-Fun의 `process_pose_params`에 원본 크기 = 번들 크기로 넘긴다. 그래서 K가 그대로 돌아온다.
  - H3는 번들 `rgb`를 회색으로 바꿔 `<Video 1>`로 넣고, ComfyUI 공식 R2V 템플릿 그래프를 API로 돈다.
- [x] 정한 것: Wan에 줄 첫 프레임은 번들 `rgb` 0번, 즉 색이 있는 뷰포트 렌더다. P0(2080 Ti)에서 회색 렌더를 주면 출력이 끝까지 회색이었고, H3 출력의 첫 프레임을 주면 화각이 `K`와 어긋났다. 번들 `rgb`는 둘 다 피한다. 5080 결과에서 Wan 출력 0번 프레임의 depth 기준은 바닥과 5% 안이었다.
- [x] 결과: 두 백본 다섯 샷의 시드 0 영상과 기록이 나왔다. 시드는 0 하나로 확정했다(2026-12-02 결정, 결과 문서 참고).
- [ ] 검증: 번들 렌더와 나란히 놓은 비교 영상(`.local/camera-baseline/videos/<샷>-seed0-compare.mp4`)과 이미지는 남겼다. 같은 시드로 두 번 돌려 같은 영상이 나오는지는 보지 않았다.
- [x] 성능: Wan 1467–1573초, torch 최대 할당 14.4 GB. H3 4321–4340초, GPU 전체 최대 15.4 GB.
- 실행 중 고친 것:
  - Windows 앱 제어 정책이 `triton-windows`의 DLL을 막았다. Wan 실행기는 Wan2.2가 부르지 않는 Triton 희소 어텐션 모듈을 스텁으로 바꾼다.
  - H3 실행기가 ComfyUI 기록에서 `LoadVideo`의 입력 미리보기를 결과로 집었다. `SaveVideo` 노드의 출력만 읽게 고쳤다. 첫 클립(72분)은 ComfyUI 출력 폴더에서 복구했다.

## U6. 서버 실행기

- [ ] 의존: U4, Seedance 2.5와 MAGI-2 API 키, 두 API의 한국 제공 여부와 출력 약관 확인.
- [ ] 파일: `apps/editor/scripts/run_seedance.py`, `apps/editor/scripts/run_magi2.py`.
- [ ] 변경: 번들 렌더를 참조 영상으로 올리고 결과를 받는다. Seedance는 3D 화이트 모델 블록아웃 입력이 있는지 공식 문서로 먼저 확인한다.
- [ ] 결과와 검증: U5와 같다. 비용은 클립당 요금으로 적는다.
- 키가 없으면 U7은 로컬 두 백본으로 먼저 돌고, 서버 판정은 비워 둔다.
- 2026-12-02: 키가 없다. `.env`, `.env.local`, WSL 환경 변수에 Seedance, MAGI-2, BytePlus, Higgsfield 이름의 키가 없다(값은 보지 않고 이름만 확인). 실행기는 돌려 볼 수 없어서 쓰지 않았다.

## U7. 실행, 표, 판정

- [x] 의존: U1, U5. 서버 판정은 U6.
- [x] 파일: [2026-12-02-camera-baseline.md](2026-12-02-camera-baseline.md). 표는 `apps/editor/scripts/camera_baseline_table.py`가 측정 JSON에서 만든다(시드 평균, 10% 결측 규칙, 짝지은 부트스트랩 95% 구간 1만 회).
- [x] 변경: 두 백본 × 5샷 × 시드 0을 돌려 쟀다. 시드 3개 대신 시드 0 하나로 확정했다(2026-12-02 결정). 바닥은 규격마다(H3 192프레임, Wan 121프레임) 따로 쟀다.
- [x] 결과: 서버 등급은 판정하지 못했다. H3 기준선은 0.0210 m이고 H3 바닥 + 0.05 m(0.0628) 안이다. 그래서 프로토콜대로면 카메라 어댑터는 내지 않는다.
- [ ] 검증: 표의 수치마다 측정 JSON, 영상, 번들 경로를 결과 문서에 달았다. 그러나 `eval-both-orbit`에서 H3 바닥(0.0284)이 H3 값(0.0190)보다 커서 "판정하지 않는다" 규칙에 걸린다. 원인은 첫 프레임 정렬의 회전 오차가 긴 궤도에서 커지는 것이고 스케일은 맞다(경로 길이 비 1.000). 5샷 평균에서는 바닥이 작다. 결과 문서에는 조건부 판정으로 적었다. 규칙을 5샷 평균 비교로 고칠지는 정하지 않았다.

## 아직 증명되지 않은 것

- 판정에 VGGT 비상업 가중치(`VGGT-1B`)를 써도 되는지. 2026-12-02에는 우선 계속 쓰기로 했다. 상업 판정에는 `VGGT-1B-Commercial` 접근 신청이 필요하다.
- 서버 두 API를 한국에서 쓸 수 있는지.
- 같은 시드에서 같은 영상이 나오는지(U5 검증).
- Wan의 이동 과다(경로 길이 1.15–1.59배)가 이동에 이득을 곱하면 줄어드는지.

- 시드를 늘려도 판정이 같은지. 시드 0 하나로 확정했다.

2026-12-02에 증명된 것: 5080에서 H3 int8 양자화본이 돈다(클립당 72분). H3는 학습 없이 회색 프리비즈 `<Video 1>`의 카메라를 경로 길이 2% 안으로 따른다(시드 0, 경로 길이 비 0.98–1.01). 생성 영상 10개에서 VGGT 결측은 0%다. P0(2080 Ti)의 빈 방 클립에서 본 "회전이 1.4배 크다"는 5080의 배우 샷 다섯에서는 보이지 않았다(H3 회전 오차 중앙값 0.06–0.26°).
