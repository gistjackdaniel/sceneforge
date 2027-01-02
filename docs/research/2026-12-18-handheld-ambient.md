# 손떨림 카메라 층과 감독하지 않은 배우의 대기 연기 (2026-12-18)

사용자 요청(2026-12-18)이다. 단기 기준선은 CodeV의 구조다. 고칠 한계는 셋이다. 세부 표정과 몸짓 제어, 사용자의 손떨림 같은 자연스러운 카메라 워크, 프롬프트가 말하지 않은 주변 인물이 굳는 문제다. 중장기에는 Film World Model의 실행 가능한 월드로 넓힌다. 첫째는 다른 연구 에이전트가 맡았다. 이 문서는 둘째와 셋째를 다룬다. 목표는 코드베이스를 근거로 이 세션이 정했다.

## 판정

1. **손떨림은 카메라 take 위에 얹는 층 하나다.** 카메라 = 의도한 경로 ⊕ 흔들림이다. 흔들림은 세 가지다. 실측 대역에 맞춘 절차적 프로파일 넷(steady, active, walk, run), 휴대폰 take에서 0.5 Hz 저역 통과로 떼어 낸 자기 손, 다른 take에서 빌린 손이다. 휴대폰 take는 자기 손(`{recorded, 0.5 Hz, gain 1}`)을 단 채 커밋되므로 처음부터 경로와 손이 나뉘어 있다. 그 take에 프로파일을 고르거나 명령으로 빌린 손을 얹으면, 프로파일은 0.5 Hz 위, 빌린 손은 그 층의 cutoff 위의 자기 손을 대신한다(빌린 층은 UI가 없다). 미리보기, 월드뷰 재생, 조건 번들은 `resolveCameraTakeFrames` 한 곳에서 이 층을 합성한다. 해시(`generateHash`, `upstreamPassRecord`)는 층 값을 따로 직접 넣는다. 번들은 흔들린 카메라 옆에 의도한 카메라(`intent_c2w`)를 함께 싣는다. 그래서 번들만 보고 실린 흔들림을 대역별로 잰다(아래 [번들 측정](#번들-측정)).
2. **감독하지 않은 배우는 씬 상태에서 대기 연기를 받는다.** motion span도 적용된 take의 몸도 없는 프레임만 채운다. Kimodo 대기 클립을 잘라 이은 루프, 다른 사람과 렌즈를 아는 고개 돌림, 호흡이다. 시드가 정하므로 다시 뽑아도 같다. 번들의 `people[].direction`이 프레임마다 directed, ambient, still을 적는다. 프롬프트는 이제 그 배우에게 "stays in place"라고 쓰지 않는다.
3. **생성 영상에 남는지는 아직 모른다.** GPU 생성은 하지 않았다. 랩 큐 둘을 만들었다([J1](../../artifacts/h3-lab/queue-j1.json), [AMB](../../artifacts/h3-lab/queue-amb.json)). 가설은 이렇다(추론). H3 VAE는 17프레임을 latent 5개로 줄인다. 블록의 첫 latent가 1프레임, 나머지가 4프레임씩이라 24 fps에서 latent 간격은 대개 4프레임이다. 그래서 약 3 Hz 위의 흔들림은 사라지기 쉽다. 대기 연기는 회색 프록시가 싣는다.
4. **CodeV는 규칙과 공식만 다시 썼다.** 저장소에 라이선스가 없고 렌더러는 공개되지 않았다. 손떨림 층과 화면 흔들림 측정은 CodeV의 `handheld()`와 shake 측정기를 출발점으로 삼되 고쳐 썼다. 아래 [외부 자료](#외부-자료에서-새로-확인한-것)에 이유가 있다.
5. **CodeV 기준선의 다음 빈칸은 에디터에서 H3 클립까지 한 번에 가는 길이다.** 지금 에디터의 "Generate video"는 H3가 아니라 다른 클라우드 백엔드(`VITE_LYRA_CLOUD_URL`)로 간다. H3 클립은 번들을 수출하고 `run_h3_ref2va.py`나 `h3_queue.py`를 손으로 돌려야 나온다.

## 해자: 씬 상태만 할 수 있는 것

[해자 우선 규칙](2026-12-07-moat-coverage.md)에 따라 단계마다 적는다.

| 단계 | 씬 상태가 하는 것 | 끝에서 끝 모델이나 CodeV가 못 하는 이유 |
| --- | --- | --- |
| 흔들림을 의도와 떼어 저장 | 경로의 키를 고쳐도 흔들림은 그대로다(테스트, 1e-9 안). 프로파일과 세기를 다시 찍지 않고 바꾼다. 한 사람의 손을 다른 경로에 빌려 준다. | 영상에는 의도와 흔들림이 섞여 있다. CodeV는 흔들림을 코드 안 사인으로만 쓰고 사람의 손을 받지 않는다. |
| 참값을 아는 측정 | 번들이 카메라의 참값(`c2w`)을 실어서 생성 영상의 회전을 대역마다 참값과 견준다(gain, correlation, lag). `intent_c2w`가 있으면 그중 얹은 흔들림을 대역별 각도로 따로 낸다. J1의 `eval-e-move`는 의도한 회전이 등속 팬(2.26°/s, 샷 전체 17.9°)뿐이라 0.1 Hz 위 대역에 들지 않는다(none 번들의 참값이 모든 대역에서 1e-13 deg/s 아래, 측정). 그래서 이 샷에서는 이 비교가 곧 흔들림의 비교다. 회전 속도가 바뀌는 샷에서는 경로와 흔들림이 한 비교에 섞인다. | CodeV의 측정기는 결과 영상의 흔들림 크기만 본다. 무엇을 넣었는지와 견주지 못한다. |
| 감독의 빈자리만 채움 | 누가 언제 감독받는지 프레임마다 안다. 빈 프레임만 대기 연기로 채우고 감독된 프레임은 바이트까지 그대로다(테스트). | 텍스트 모델은 말하지 않은 사람을 모른다. CodeV는 엑스트라에게 모션을 주지 않는다(`idle()`은 서 있기). |
| 시선이 장면을 앎 | 다른 사람의 위치(루트 위 1.6 m를 머리로 잡는다), 누가 감독받는지(span이나 적용된 take), 의도한 렌즈 경로를 읽어 고개를 돌린다. 렌즈 정면 15도는 피한다(머리 관절 기준, 테스트). 번들의 귀 키포인트로 재면 창 안에서 13.3–14.3°다(측정). 창이 바뀔 때는 예외다([남은 문제](#남은-문제)). | 생성 모델은 렌즈를 보는 엑스트라를 막을 근거가 없다. |
| 수정 보존 | 시드와 층이 상태에 있어 같은 샷을 다시 뽑으면 같은 조건이 나온다. 해시는 층이 있을 때만 바뀐다. HEAD에 있던 데모 샷 19개는 `generateHash`, `upstreamPassHash`, 해석된 카메라 프레임이 HEAD와 바이트까지 같다(일회성 비교 스크립트로 쟀고 저장소 테스트는 아니다). | 해자 2. 다시 생성하면 엑스트라와 손떨림이 새로 뽑힌다. |

## 무엇을 만들었나

커밋은 하지 않았다. 다른 세션이 같은 체크아웃에서 일하고 있어서, 아래 파일만 이 작업의 것이다.

**카메라**

- `apps/editor/src/domain/shot/handheld.ts`: 층의 스키마, 프로파일 표, `proceduralShake`(0초와 gain 0에서 정확히 0), `applyShake`, `lowpassPoses`(영위상 가우시안, 양 끝은 끝 자세에 점대칭 반사), `residualOffsets`, `sampleOffsets`, `bandRms`.
- `types.ts`, `schema.ts`, `queries.ts`, `evolve.ts`: `CameraTake.handheld`, 빌린 층의 출처 검사, `resolveCameraTakeFrames`의 `layers: "intent" | "all"`, 해시, `SET_CAMERA_HANDHELD`와 되돌리기, `APPLY_CAMERA_PRESET`의 `handheld`.
- `passHash.ts`: 층이 있을 때만 들어간다. 빌린 층은 take id 대신 출처의 키와 층 값을 넣는다.
- `playback.ts`: 월드뷰 재생도 같은 해석을 거친다.
- `mobileSession.ts`: 앞뒤 샘플이 모두 normal이면 그 사이를 보간한다. 30 Hz 기기를 24 fps 시계에 얹을 때 생기던 6 Hz 주기 오차(가장 가까운 샘플이면 30°/s 팬에서 0.5°)가 1e-6° 아래로 준다(테스트). 양 끝과 추적 손실에 맞닿은 프레임은 여전히 가까운 샘플을 그대로 쓴다. 첫 샘플과 마지막 샘플 사이의 모든 샷 프레임을 채워서, 느린 기기에서는 샘플이 예전보다 많다.
- `mobileCameraTake.ts`: `markAnchor`가 선택한 take의 0프레임을 `layers: "intent"`로 읽어 새 마크가 흔들림 위에 놓이지 않는다.
- `cameraRig.ts`: 옛 "handheld" 프리셋(키 4개의 느린 표류)이 정지 키 하나와 active 층이 된다.
- `handheld.ts`(2차): `handRecorded`(휴대폰 take = `captureId`가 있는 녹화 take, 또는 capture id가 생기기 전(11-30)에 저장된 휴대폰 take처럼 기기 보정(`arFramework`가 viewport가 아님)이 있는 녹화 take. 마우스로 녹화한 take는 viewport 보정이라 키 take처럼 다룬다. 빌린 손의 출처도 휴대폰 take여야 한다(`schema.ts`)), `RECORDED_HAND`, `takeHandheld`, `intentCutoffHz`, `handheldChoice`, `handheldForChoice`.
- `mobileCameraTake.ts`, `evolve.ts`, `types.ts`: 휴대폰 take가 `RECORDED_HAND`를 달고 커밋된다(`COMMIT_CAMERA_TAKE`의 `handheld`). gain 1은 정수 프레임에서 층 없는 경로와 1e-9 안에서 같다(테스트). 소수 프레임은 intent와 잔차를 선형 보간해서, 기본 보간(linear)에서 0.06 mm, catmull_rom에서 최대 4.3 mm 다르다(리뷰 측정).
- `queries.ts`(2차): 휴대폰 take 위의 프로파일과 빌린 손은 0.5 Hz(빌린 손은 그 cutoff) 저역 통과 intent 위에 얹혀 손을 대신한다. 경로 나누기를 take 객체마다 캐시하고 키 정렬을 한 번만 한다. 30 fps 휴대폰 take의 1프레임 resolve가 8 s 1.28→0.08 ms, 60 s 34.8→0.64 ms다(첫 호출 뒤, 측정). 편집 뒤 첫 호출은 60 s take에서 10–18 ms다.
- `StagePanel.tsx`: Camera trajectory 서랍에 `Handheld`(Off, Steady, Active, Walk, Run, 휴대폰 take면 My hand shake)와 `Shake gain`(0–2, 그보다 큰 gain은 덮어쓰지 않는다). 휴대폰 take의 Off는 `{recorded, 0.5 Hz, gain 0}`이고, 층이 없는 옛 휴대폰 take는 My hand shake로 보인다. Motion 작업 공간에서 멈춰 있을 때는 뷰포트 카메라를 intent에 둬서, K로 찍은 키에 그 프레임의 흔들림이 굳지 않는다. Camera movement 프리셋의 시작 자세도 intent에서 읽는다.
- `ConditionExport.tsx`: take가 움직이는 층(`takeHandheld`: 층이 없는 옛 휴대폰 take면 `RECORDED_HAND`)이 있으면 `cameras[].intent_c2w`와 `camera_handheld`.
- `evalShots.ts`: `eval-j1-none`, `eval-j1-steady`, `eval-j1-active`, `eval-j1-walk`. 모두 `eval-e-move` 위에 있다. none은 층이 없고 나머지 셋은 시드 1, gain 1이다.
- `apps/editor/scripts/camera_shake_metrics.py`: 번들 카메라의 각속도를 대역마다 생성 영상과 견준다. 영상 쪽은 배우를 가린 코너 추적과 RANSAC 안의 Kabsch 회전이다. `--rgb`는 번들 rgb로 잰 바닥이다. `intent_c2w`가 있으면 `layer`가 실린 흔들림을 프로파일 표와 같은 단위(대역별 각도 RMS)로 낸다.

**주변 인물**

- `apps/editor/src/domain/performance/ambient.ts`: `ambientSchema`(시드, energy 0–1, gaze auto/none/특정 인물), 대기 클립 구간(`eval-wave` 4.6–7.8 s, `eval-bow` 4.6–7.4 s), `idleLoop`(루트 표류와 heading을 빼고 0.5 s 교차 페이드, 속도 1 ± 0.15·energy), `gazeYaw`(시드로 정한 1.5–4 s 머무름, 시야 ±100° 안에서 감독받는 사람(span이나 적용된 take)을 먼저 보고, ±(40+30·energy)°로 자르고 렌즈 15° 회피, 0.4 s 섞기), `layGaze`(목 40%, 머리 60%), `defaultBreath`.
- `compose.ts`: StagePanel 안에 있던 포즈 합성을 꺼냈다. 감독된 프레임은 예전 순서 그대로다(클립, take의 몸, 호흡). 예전 인라인 합성과 모든 데모 샷에서 같다(테스트).
- `types.ts`, `schema.ts`, `evolve.ts`, `queries.ts`, `passHash.ts`: `PosedSubject.ambient`, `SET_SUBJECT_AMBIENT`와 되돌리기, 두 해시의 `ambient`.
- `kimodoMotion.ts`: `loadIdleLibrary`가 대기 클립을 페이지당 한 번 받는다. `SceneShotControls.tsx`의 `useIdleLibrary`가 ambient 배우가 있을 때만 부르고, 받기 전에는 `StagePanel.tsx`의 조건 수출 버튼이 꺼진다. 받기에 실패하면 체크박스를 껐다 켤 때까지 다시 받지 않는다.
- `actorMotionBinding.ts`(`ViewportActorMotion = ActorPose`), `sceneWorkspace.css`(체크박스 두 줄).
- Subjects 서랍: `Alive when undirected`와 `Ambient energy`.
- 매니페스트: `cameras[].people[].direction`.
- `evalShots.ts`: `eval-amb-still`(B에게 motion이 없다)과 `eval-amb-alive`(같은 샷에 B의 ambient, 시드 1, energy 0.5).
- `apps/editor/scripts/liveliness.py`: 사람마다 몸통 기준 점 속도로 still 비율, energy, 고개 돌림 횟수를 낸다. 번들, 클립, 짝지은 클립 세 모드다. `pose_metrics.match`는 헝가리안 배정으로 바꿨다.
- `apps/editor/scripts/h3_prompt.py`, `run_h3_ref2va.py`: 프롬프트가 번들이 보이는 대로 말한다. `ambient_spans`가 매니페스트의 `people[].direction`에서 사람마다 ambient 구간(0.5 s 이상)을 읽는다. span이 없고 샷 전체가 ambient인 배우는 "stays in place" 대신 "stands where they are through the whole shot, breathing, shifting their weight and glancing around now and then."을 받는다. span 앞뒤의 ambient 구간은 "From X s to Y s, … stands where they are, …"로 시간순 타임라인에 들어간다. gaze none은 둘러보는 절을 빼고, 특정 인물이면 "watching <Subject k>"다. 정지한 배우가 둘 이상이면 "stay in place"다. 선택한 take에 흔들림 층이 있거나 층 없는 휴대폰 take면 카메라 절이 손이나 프로파일을 말한다. 층과 ambient가 없는 번들의 프롬프트는 HEAD와 바이트까지 같다(`.local` 번들 48개 × 레시피 3개 가운데 다른 10개가 모두 `eval-amb-alive`의 B 문장과 `eval-j1-*`의 카메라 절, 리뷰 측정).
- `apps/editor/scripts/h3_queue.py`: `measure --families`에 `shake`(번들 rgb 바닥 `shake-floor-<shot>.json`과 클립마다 `camera_shake_metrics.py --video --floor`)와 `live`(`liveliness.py --video`)를 더했다. 큐 파일의 `pairs`가 대조 샷을 정하면 `live`가 같은 레시피와 시드의 대조 클립을 `--paired`로 준다.
- `liveliness.py`(2차): `--paired`이면 `head_turns_over_paired`를 낸다. 이 클립의 고개 yaw에서 대조 클립의 것을 프레임마다 뺀 돌림이다. 클립의 yaw는 카메라 기준이라 카메라 무브만으로 굳은 머리도 돈다. 두 클립은 카메라 경로를 공유하므로 차이에는 머리만 남는다. 번들의 2D 키포인트를 그대로 넣으면 카메라 기준 고개 돌림은 still B 1번, alive B 1번으로 가르지 못하고, `head_turns_over_paired`는 2번으로 번들의 세계 기준과 같다(측정).
- `liveliness.py`(3차): 0.5 s 창의 절반 넘게 yaw가 없으면(검출기가 코나 귀를 놓침) 고개 돌림을 0이 아니라 None으로 낸다. 두 AMB 번들은 B의 귀를 모든 프레임에서 가려짐으로 적는다. 보이는 점만 넣으면 `head_turns_over_paired`를 잴 수 없다(측정). `h3_queue.py`는 대조 클립이 아직 없으면 `live`를 재지 않고 그 이유를 찍는다.
- `joint_pass.py`: `label`이 없는 결과 파일(`shake-`, `live-`)을 건너뛴다. 전에는 KeyError로 멈췄다.
- `.claude/skills/verify-editor/`: `features/camera-handheld.md`, `features/ambient-performance.md`, `journeys/camera-handheld.mjs`, `journeys/ambient-performance.mjs`, README 두 줄.
- 테스트, `artifacts/h3-lab/queue-j1.json`, `queue-amb.json`, `bundles-j1-amb.sha256`, `2026-12-02-h3-adapter-plan.md`의 안내 절도 이 작업의 것이다. 체크아웃의 `phone-camera-take.md`, `verify-phase2.mjs`, `mobileCameraRelay.ts`, `PhoneCameraControls.tsx`, `docs/phase0/02-evaluation-protocol.md`, `2026-12-07-moat-coverage.md`의 변경은 다른 세션의 것이다.

## 증거

**테스트**(2026-12-18, 이 세션에서 다시 돌림).

- `apps/editor`: `npx tsc -p tsconfig.json --noEmit` 오류 없음. `npm test` 114 파일, 616개 통과.
- `apps/editor/scripts`: cv2가 필요 없는 테스트 모듈 20개, 198개 통과(`h3_prompt_test` 45, `run_h3_ref2va_test` 24, `pose_metrics_test` 17, `h3_queue_test` 13, `camera_shake_metrics_test` 11, `joint_pass_test` 9, `liveliness_test` 8 등). cv2가 필요한 `first_frame_test`와 `performance_mask_test`는 이 PC에 cv2가 없어 돌리지 않았다.
- `camera_shake_metrics_test`의 층 테스트는 카메라 기준 잔차와 세계 기준 잔차를 가른다. 세계 기준으로 바꾼 변이체 셋이 모두 실패한다(측정).
- 일부러 코드를 망가뜨려 테스트가 잡는지 확인했다(되돌림). 교차 페이드 0, 시선 섞기 0.05 s, 렌즈 회피 제거, heading 부호, 렌즈를 흔들린 경로로 읽기, 감독된 프레임 채우기, 시선 제거 모두 실패했다. 이 확인은 리뷰 수정 전 코드에서 했다.

**UI**(검증 서버 슬롯을 다른 세션의 서버가 써서, 같은 journey API로 따로 띄운 Vite를 Playwright로 몰았다. 증거는 `.local/verify-editor/runs/`에 있고 저장소에 넣지 않는다).

- `20261217T201328/`: 스킬에 넣은 여정 두 개를 리뷰 수정 뒤 코드로 돌렸다. 둘 다 통과했다(95 s, 101 s, SwiftShader, 페이지 오류 0). 그 뒤 `handheld.ts`, `StagePanel.tsx`, `schema.ts`, `ConditionExport.tsx`가 휴대폰 take 규칙 때문에 다시 바뀌었고, 여정은 그 뒤에 다시 돌리지 않았다. 두 여정은 키 take와 사람만 다루므로 그 변경의 경로를 지나지 않는다(추론). camera-handheld는 키 take의 목록, Active 저장, 0프레임 불변과 64프레임 이동, gain 0, Undo, 리로드, `Handheld` 프리셋 take, Off, `eval-j1-walk`를 본다. ambient-performance는 체크박스, 저장값, 대기 클립을 붙잡으면 수출 버튼이 꺼졌다 켜지는 것, 16·80프레임 변화, energy와 Undo, 끄면 still과 바이트까지 같음, 리로드, `people[].direction`을 본다. 매니페스트 값은 수출과 같은 함수로 계산했고, 그 함수가 실제 D3D11 번들 4개와 차이 0인 것을 따로 확인했다(`20261217T195652/export-path-check`). 실제 수출 분기는 GPU가 비었을 때 돌려야 한다.
- 휴대폰 take의 Handheld 목록(My hand shake, Off)은 여정이 없고 vitest(`handheldChoice`, `handheldForChoice`)로만 덮는다. `phone-camera-take`의 시뮬레이션 휴대폰(`verify-phase2.mjs`)도 `RECORDED_HAND`를 단 휴대폰 take를 커밋하므로 목록과 저장값은 실기기 없이 볼 수 있다. 그 경로에는 손이 없어서, 손을 줄이거나 바꾼 효과는 실기기 take로만 보인다. 아래 두 항목은 첫 구현 때의 실행이다.

- `20261217T174112/camera-handheld/`: 수동 take의 Handheld 목록, Active를 고르면 `{procedural, active, seed = take id의 FNV, gain 1}`이 저장된다. 0프레임 화면은 그대로이고 64프레임만 움직인다. gain 0은 층이 없는 화면과 같다. Undo, 리로드 뒤 유지, `eval-j1-walk`가 Walk로 열린다.
- `20261217T175905/ambient-layer/`, `20261217T183630/ambient-drawer/`: 체크박스를 켜면 B가 바인드 자세에서 팔을 내린 대기 자세로 바뀐다(16, 80프레임). 끄면 80프레임 화면이 still과 바이트까지 같다. energy 슬라이더, Undo, 리로드 뒤 유지. 이 여정의 마지막 조건 수출 단계는 30분 뒤 다운로드 대기 시간 초과로 실패했다(`run.json` passed false). 다른 세션이 서버 파일을 저장해 페이지가 다시 불러와진 탓으로 본다(추론). 앞의 확인은 `verification.json`에 있다. 번들은 `export_conditions.mjs`로 따로 뽑았다.
- 위 두 여정은 리뷰 수정 전 코드로 돌렸다.

**번들**: 아래 [번들 측정](#번들-측정)에 있다.

## 번들 측정

2026-12-18에 `export_conditions.mjs`로 6개를 수출했다(h3-ref2va, 192프레임, 1344×768, 문제 없음, 각 110–171 s). 이 PC의 WebGL 조건 렌더만이고 영상 생성은 없다. 측정 결과는 `.local/handheld-ambient/metrics/`에 있다(측정).

**J1: 번들에 실린 흔들림.** `camera_shake_metrics.py --truth-only`다. 번들의 흔들림은 생성기 `proceduralShake`의 출력과 소수점 여섯째 자리까지 같다(세 프로파일 모두). 아래 값은 yaw의 대역별 각도 RMS(°)이고, 괄호 안은 프로파일 표 값이다.

| 샷 | 0.05–0.5 Hz | 0.5–1 | 1–3 | 3–6 | 6–12 | 최대 각도 | 화면 흔들림 최대 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `eval-j1-none` | 층 없음 | 층 없음 | 층 없음 | 층 없음 | 층 없음 | 층 없음 | 0% |
| `eval-j1-steady` | 0.094 (0.12) | 0.036 (0.045) | 0.014 (0.013) | 0.003 (0.002) | 0.001 (0.001) | 0.35° | 0.02% |
| `eval-j1-active` | 0.59 (0.73) | 0.41 (0.52) | 0.20 (0.19) | 0.055 (0.045) | 0.013 (0.011) | 2.70° | 0.31% |
| `eval-j1-walk` | 0.15 (0.2) | 0.30 (0.3) | 0.20 (0.22) | 0.039 (0.015) | 0.005 (0.002) | 1.76° | 0.25% |

- 8초 샷에서는 표와 어긋나는 칸이 있다. 0.05–0.5 Hz는 낮게, 강한 이웃 띠 바로 위의 약한 띠는 높게 나온다. 생성기 탓이 아니다. 같은 생성기를 240 s로 재면, 번들과 같은 측정(`camera_shake_metrics.band_pass`, 24 fps, 시드 1)에서 walk yaw 3–6 Hz(+6.3%)와 6–12 Hz(+4.8%)를 빼고 모든 칸이 표와 2% 안이다. `handheld.ts`의 `bandRms`(Hann 창)로는 모든 칸이 2% 안이다(측정).
- walk 3–6 Hz의 0.039°는 원인이 둘이다(측정). 이 8 s 창의 실제 3–6 Hz 성분이 0.028°로, 8 s 창 30개(0.014–0.028°) 가운데 가장 크다. 그리고 8 s 창의 주파수 해상도가 0.125 Hz라서 1–3 Hz 성분이 위 띠로 0.021° 샌다(walk의 1–3 Hz는 프로파일 표에서 3–6 Hz의 15배이고, 이 창에서는 약 7배다).
- 이 누출은 생성 영상과 견주는 각속도 대역에도 있다. walk 3–6 Hz 참값 0.53 deg/s 가운데 0.27 deg/s가 3 Hz 아래에서 샌 것이다(측정). 그래서 3 Hz 위를 모두 지운 클립도 3–6 Hz gain이 0이 아니다. J1 참값에 3 Hz Butterworth 저역 통과를 걸면 0.20–0.43, latent 간격(4프레임마다)으로만 남기고 스플라인으로 되살리면 0.51–1.30이다(측정). J1의 판정은 3 Hz 아래 대역만 쓴다.
- 화면 흔들림은 CodeV 측정기 방식(5프레임 평균에서 벗어난 정도, 화면 폭 %)이다. 최대 2.7°를 흔드는 active도 0.31%로, CodeV의 'steady' 기준(0.3%) 바로 위다. steady와 walk는 그 아래라서 그 측정기는 흔들림이 없다고 본다. 흔들림의 대부분이 느린 띠에 있고, 5프레임 평균이 그 느린 움직임을 따라가 지우기 때문이다(추론). 이 측정기로는 실제 손떨림의 크기를 말하기 어렵다. 우리는 대역별로 잰다.
- 이동 RMS는 steady 2.3–3.0 mm, active 5.9–8.1 mm, walk 10.9–12.8 mm다.

**AMB: 주변 인물 B.** `liveliness.py --bundle`과 `motion_naturalness.py`다.

| 샷 | B의 방향 | still 비율 | energy(몸통 길이/s) | 고개 돌림 | 발 미끄러짐 | jerk |
| --- | --- | --- | --- | --- | --- | --- |
| `eval-amb-still` | still ×192 | 1.00 | 0.000 | 0 | 0 | 0 |
| `eval-amb-alive` | ambient ×192 | 0.012 | 0.026 | 2 | 5.4 mm/s | 3.5 |

- A는 두 번들에서 숫자가 모두 같다(directed, still 0.006, energy 0.082, 발 12.3 mm/s, jerk 14.5). 감독된 배우는 건드리지 않았다.
- B의 energy는 손을 흔드는 A의 3분의 1이다. 대기 연기는 작아야 한다. 그런데 클립에서 검출기 떨림을 넘을 만큼인지는 랩 클립으로 봐야 한다.
- 시트 `.local/handheld-ambient/metrics/amb-b-sheet.jpg`(0, 32, 64, 96, 128, 160, 190프레임의 B). still은 모든 프레임이 팔을 벌린 리그 자세 그대로다. alive는 팔을 내리고 체중을 옮기며 고개를 돌린다. B의 코는 두 귀의 중점보다 6.8–7.4 cm 위에 있다(앙각 40–45°, 192프레임). 바인드 자세의 B는 3.2 cm(18°)이고 손을 흔드는 A는 10–38°다. 대기 연기의 B는 바인드 자세보다 턱을 22–27° 들고 있고, `amb-b-heads.jpg`에서도 턱이 들려 보인다(측정). 같은 Kimodo 대기 구간을 쓰는 `eval-j1-none`의 B도 43°까지 들어서, 시선 층이 아니라 대기 클립 자체의 자세로 보인다(추론).

**프롬프트**(R2g5pf와 똑같이 만든 것: 방은 `--room-plate 0`의 plate, `--facing`, 매니페스트의 ambient 구간. `.local/handheld-ambient/metrics/prompt-<shot>-R2g5pf.txt`). `eval-amb-still`은 "<Subject 2> stays in place."를, `eval-amb-alive`는 "<Subject 2> stands where they are through the whole shot, breathing, shifting their weight and glancing around now and then."을 받는다. `eval-j1-active`의 요약은 "while a handheld camera, with the small sway and shake of the hands that hold it, moves along a set path."이고 `eval-j1-none`은 예전 그대로 "while the camera moves along a set path."다.

## 외부 자료에서 새로 확인한 것

12-11에 [CodeV 하네스를 대조](2026-12-02-h3-adapter-plan.md#두-단계와-조건-프록시의-세밀도-2026-12-11-codev-대조)한 뒤 바뀌었거나 그때 보지 않은 것만 적는다. 출처는 모두 2026-12-18에 열어 읽었고, 에이전트가 읽은 주장은 다른 에이전트가 출처를 다시 열어 대조했다.

### CodeV

| 사실 | 출처 |
| --- | --- |
| 저장소는 12-08의 커밋 `92f982c`에서 멈춰 있다. 릴리스, 태그, HF 가중치가 없다. README의 공개 목록 세 칸(하네스, CodeVid-Bench, CodeV-Render)이 모두 비어 있다. | GitHub API, HF API |
| 저장소에 LICENSE가 없다(GitHub API의 license가 null). 코드를 가져다 쓰지 않고 공식과 규칙만 우리 코드로 다시 쓴다(법적 해석은 추론). | GitHub API |
| 하네스가 쓰는 HY-Motion 1.0의 라이선스는 한국을 영역에서 뺀다. 그 출력도 영역 밖에서 쓰지 못한다(5(c)). 우리 모션은 계속 Kimodo다. | HY-Motion License.txt |
| 카메라 kit에 `handheld()`가 있다. 위치 xyz, heading, tilt, roll 여섯 채널마다 사인 셋을 더한 층이다. 기본값은 조준 0.6°, 롤 0.3°, 위치 1 cm, 0.48–1.28 Hz다. 기본 경로 위에 더하는 층이다. | `harness/pvgharness/render/threejs/kit/camera.js` L427-446 |
| 그 기본값을 다시 구현해 하네스의 흔들림 측정기로 재면 화면 폭의 0.075–0.157%다. 시드 10개 모두 측정기가 'steady'(0.3% 미만)로 본다. 코더 프롬프트가 말하는 가벼운 handheld 0.5–1%에 못 미친다(재구현 시뮬레이션, 추론). | `checks/summary.py` L48-84, `agents/prompts/coder.md` L60-65 |
| 0.48 Hz 아래에 에너지가 없다. 실제 손으로 든 카메라는 회전 분산의 56–96%가 0.5 Hz 아래에 있다(아래 Shakify 측정). | 위 둘 |
| 프롬프트 사실표는 순 변위로 카메라 움직임을 적는다. 흔들리는 고정 샷이 '固定镜头'로 적혀 프록시와 문장이 어긋난다. | `pe/facts.py` L55-102, `validate.py` L182 |
| 엑스트라에게 모션 사전을 주지 않는다. 대기와 서기는 'the animator writes those well'이고, `idle()`은 가만히 서 있기다. easy 구간을 쉬는 포즈로 얼리는 모드가 있다(기본은 꺼짐). 생기는 공개되지 않은 미세조정 렌더러가 채운다. | `motion/prior_agent.py` L39-63, `kit/mannequin.js` L319-325, `motion/simple.py` |
| 표 1에서 Motion Naturalness는 CodeV 0.733, Seedance 2.5 0.735, 에이전트 없는 CodeV-Render 0.676, H3 0.694다. 제약 충족에서 이기고 자연스러움에서는 이기지 못한다. | 논문 표 1 |

### Tier 3a 목록

[Awesome-Generative-Renderers](https://github.com/GenRender-Hub/Awesome-Generative-Renderers)의 Tier 3a는 2026-12-18에 40편이다(코드와 프로그래머블 프록시 13, G-buffer와 4D 스캐폴드 14, 시뮬레이터와 coarse-to-real 13). 손떨림이 생성 영상에 남는지 잰 연구는 없다. 주변 인물의 경직을 직접 다룬 것은 Coarse-to-Real 하나다. depth 조건이 사람을 거친 형상에 묶어 굳힌다고 보고한다(비상업 라이선스라 연구 비교로만 쓴다).

| 순위 | 연구 | 우리에게 주는 것 | 돌릴 곳 |
| --- | --- | --- | --- |
| 1 | SolarRenderer | 같은 백본(H3)의 공개 구조 LoRA. 학습 입력이 물체별 색 마스크 위에 인물마다 스켈레톤을 그린 영상이다. 엑스트라에게 스켈레톤을 주는 실험을 학습 없이 할 수 있다(추론). | 5080(ComfyUI 저메모리 14.5 GB, 시스템 RAM 64 GB) |
| 2 | CodeV 하네스 | 위 표의 카메라 층과 측정기, 연속성 검사 공식 | GPU 없음 |
| 3 | Coarse-to-Real | "depth가 사람을 굳힌다"는 관찰과 거친 입력의 2차 운동 | 랩 GPU, 비상업 |
| 4 | Design2Real | 물체마다 한 줄 문장을 그 물체의 영역에만 묶는 어텐션 라우팅(`routing.py`). 엑스트라마다 연기 문장을 묶는 데 대응한다. 가구로만 학습했다. 코드와 가중치는 12-11 공개. | 랩 GPU(H200에서 약 90 GiB) |
| 5 | Proxy2World | 구조는 앞 스텝에만, 카메라 안내는 끝까지 주는 스케줄. 코드 없음. | |

### Film World Model

[arXiv 2612.24488](https://arxiv.org/abs/2612.24488)(2026-12-15), [프로젝트 페이지](https://filmworldmodel.github.io/). 코드는 "검토와 내부 승인 중"이다.

- 월드 하나를 실행하고 모든 샷은 그 실행 위의 카메라 궤적과 시간 창이다. 컷이 바뀌어도 상태를 다시 만들지 않고 물려받는다(3.1절).
- 월드는 두 층이다. 정체성이 고정된 개체, 유효 구간이 있는 사실, 전제와 효과가 있는 사건으로 된 그래프와 결정적 상태 엔진(식 2). 그리고 씬마다 도는 3D 실행이다. 강체 프리미티브, 장소 블록아웃, 운반물의 기구학 결합이고 리깅은 없다(식 3, 7.3절).
- 카메라 오퍼레이터나 손떨림 모델이 없다. 프로젝트 페이지의 카메라 20개를 재 보면 키 2–7개를 선형으로 잇고 롤 값이 없다(측정).
- 주변 인물은 프롬프트와 참조로만 들어간다. 페이지 데이터의 손님 리그 6개는 한 포즈로 고정이고, 마부 셋은 1.5 m/s 등속으로 미끄러진다(측정).
- 9.4절: 관절까지 정교한 프록시는 경직을 생성 영상으로 옮긴다. 거친 프록시가 더 유연한 걸음을 냈다(사례 하나, 시드 하나).
- 11.1–11.2절: 공유 사실 하나를 고치면 연쇄 무효화와 재생성이 일어나고, 영향받는 것만 다시 하는 증분 수리는 미래 과제다. 우리 해자 2(수정 보존)의 자리다.
- Awesome 목록은 FWM을 CodeV와 같은 Tier 3a에 둔다. FWM으로 넓히는 것은 실시간(3b)으로 가는 것이 아니라 "샷마다 고정된 클립"을 "씬 시계 위의 한 번 실행과 그 창"으로 바꾸는 것이다.

### 손떨림의 실측 대역

공개 CC0 [Camera Shakify](https://github.com/EatTheFuture/camera_shakify) 트랙(24 fps)을 대역별로 쟀다(연구 에이전트의 측정, 스크립트는 세션 스크래치에 있고 저장소에 넣지 않았다).

- 서서 찍은 핸드헬드는 회전 분산의 56–96%가 0.5 Hz 아래에 있다. 6–12 Hz 떨림 대역의 RMS는 0.0007–0.016°다. 평가 샷 화각(28 mm, 1344 px 폭, fx 1045 px)에서 0.013–0.29 px라서 보이지 않는다(계산).
- 체감되는 덜컥임은 각도가 아니라 각속도에 있다. 3 Hz 이상의 각속도 분산은 서기와 걷기에서 0–20%, 달리기에서 13–58%다.
- 이미지 흔들림은 주로 회전에서 온다(CIPA는 yaw와 pitch만 쓴다).
- H3 VAE는 17프레임을 latent 5개로 줄인다(로컬 ComfyUI `comfy/sd.py`: 블록마다 첫 latent가 1프레임, 나머지가 4프레임씩). 24 fps에서 latent는 평균 초당 약 7개지만 대개 4프레임(1/6 s) 간격이라, 그 격자의 Nyquist는 약 3 Hz다(계산). 그 위의 흔들림은 latent 한 칸 안의 세부로 실려야 한다. 생성 뒤에 남는지는 아무도 재지 않았다.

## 랩에서 돌릴 것

번들은 이 PC의 `.local/handheld-ambient/bundles/`에 있고 체크섬은 [bundles-j1-amb.sha256](../../artifacts/h3-lab/bundles-j1-amb.sha256)이다. 레시피는 생성 기본값 R2g5pf다.

1. [queue-j1.json](../../artifacts/h3-lab/queue-j1.json): 6클립. `eval-j1-none`, `-active`, `-walk`, `-steady`를 시드 0, active는 시드 1–2를 더한다. 잴 것은 WSL 추정기 환경에서 `python h3_queue.py measure artifacts/h3-lab/queue-j1.json --families camera,shake --bundles B --runs R --metrics M`이다. 샷마다 번들 rgb의 바닥을 한 번 재고, 클립마다 그 바닥 위에서 대역별 gain과 correlation을 낸다. 판정(제안): active와 walk에서 3 Hz 아래의 판정 가능한 대역이 gain 0.7–1.3, correlation 0.7 이상이다. none에서는 판정 가능한 흔들림이 없다.
2. [queue-amb.json](../../artifacts/h3-lab/queue-amb.json): 6클립. `eval-amb-alive`와 `eval-amb-still`을 시드 0–2. 두 샷을 다 만든 뒤 `python h3_queue.py measure artifacts/h3-lab/queue-amb.json --families pose,live --bundles B --runs R --metrics M`을 돌린다. 큐의 `pairs`가 alive 클립마다 같은 시드의 still 클립을 `--paired`로 준다. 더해서 `motion_naturalness.py`의 B 발 미끄러짐과 48, 96, 144프레임의 B 시트를 본다. 판정(제안): 모든 시드에서 B의 `energy_gain` 1.5 이상, `head_turns_over_paired` 1 이상. None이면 검출기가 B의 코나 귀를 놓친 것이니(번들은 B의 귀를 모든 프레임에서 가려짐으로 적는다) 고개는 시트로 본다. A의 따라하기가 바뀌지 않는다. 사람이 늘지 않는다. 번들을 그대로 옮긴 클립이라면 `energy_gain` 2.2, `head_turns_over_paired` 2다(번들의 2D 키포인트로 측정).

클립 모드의 liveliness는 검출기 떨림을 탄다. 8 m에서 1 px 떨림이면 굳은 사람의 still 비율이 1에서 0으로 뒤집히고, 같은 떨림을 탄 대기 연기와의 energy 비가 약 1.2로 눌린다(합성 측정). 클립의 고개 돌림은 카메라 기준이라, 번들의 2D 키포인트를 그대로 넣어도 굳은 B가 카메라 무브만으로 1번을 센다(측정). 그래서 클립 숫자 하나로 판정하지 않고, 같은 시드의 still 클립과 짝지어 보고 시트로 본다.

## 남은 문제

리뷰 에이전트 셋이 찾은 버그 여섯은 고쳤다. 저역 통과의 끝 치우침(0.5 m/s 달리와 30°/s 팬에서 양 끝 잔차 5.95°, 9.9 cm), 그 버그에 기대 통과하던 테스트, 시선이 대기 클립의 머리 각도를 빼먹어 렌즈에 9.2°까지 다가간 것, 얼굴만 담은 take가 몸을 바인드 자세로 떨군 것, 측정 도구가 샷 끝 뒤의 카메라를 흔들림으로 읽은 것, 움직임이 없는 대역에서 의미 없는 gain을 낸 것이다. 남은 것은 이렇다.

- **시선이 렌즈를 가로지른다.** 대상이 없는 머무름 창이 바뀔 때 렌즈의 어느 쪽으로 밀지가 뒤집히면, 머리가 약 0.3 s 동안 렌즈 방향을 지나간다. `eval-amb-alive`에서 번들의 귀 키포인트로 재면 103–109프레임(16 fps)에 -13°에서 +15°로 가고, 105.3프레임에 1.0°다(측정). 창 사이에 상태를 두는 설계가 필요하다.
- **창 안의 시선 점프.** 대상이나 렌즈가 창 안에서 15° 띠를 먼 쪽으로 빠져나가면 머리가 한 프레임에 최대 30° 튄다. 대상이 등 뒤로 지나가면 ±도달각이 뒤집힌다(리뷰의 합성 측정).
- **대기 클립의 고개가 들려 있다.** 위 [번들 측정](#번들-측정)처럼 대기 연기의 B는 턱을 바인드 자세보다 22–27° 든다. 대기 클립의 평균 목 앙각을 빼서 고르게 하거나, 고개가 수평인 구간을 고른다(제안).
- **감독과 대기의 경계에 섞기가 없다.** span이 끝나는 프레임에서 클립의 마지막 자세가 대기 자세로 바로 바뀐다. 예전에는 바인드 자세로 튀었으니 나빠지지는 않았다. 일부 관절만 정하는 take도 대기 자세가 아니라 바인드 자세 위에 얹힌다.
- **대기 클립의 내용이 해시에 없다.** `eval-wave.json`이나 구간 상수를 바꾸면 포즈는 바뀌는데 해시는 그대로다. 클립 sha256이나 버전 상수를 넣는다.
- **절차적 프로파일의 이동량은 추정치다.** 회전은 Shakify로 맞췄지만 이동(3, 8, 12, 25 mm)은 실측이 없다. 녹화한 휴대폰 take로 바꾼다.
- **조건 프레임 일정이 샷 끝을 넘는다.** 128프레임 16 fps 샷을 24 fps로 뽑으면 마지막 카메라가 127.33에 놓이고 경로는 127에서 멈춘다. 기존 `.local/camera-baseline` 번들 23개 중 18개와 이번 J1, AMB 번들 6개 모두가 그렇다(카메라 192개 중 191개만 샷 안). 흔들림 측정은 잘라서 막았지만 `liveliness.py`, `motion_naturalness.py`, H3 조건에는 끝 프레임 감속이 남는다. 이번 변경 전부터 있던 문제다.
- **옛 그래프 경로.** 에이전트 명령 `APPLY_CAMERA_RIG`로 handheld를 적용하면 이제 멈춘 카메라다. 그래프에는 흔들림 층이 없다. UI에서는 닿지 않는다.
- **빌린 층은 UI가 없다.** 명령으로만 만든다. 출처 take를 지우면 일반 오류("Shot record is invalid.")로 거절된다.
- **모델 입력.** `ShotModelInput`은 아직 `camera.keys`만 넘긴다. 이 입력을 읽는 커넥터는 흔들림을 보지 못한다.
- **Shake gain과 Ambient energy 슬라이더는 드래그 한 번에 되돌리기 단계를 여러 개 남긴다.** 이웃한 렌즈와 조명 입력도 같다.
- **자기 손과 빌린 손은 0.5 Hz 위만이다.** 저역 통과 차단이 0.5 Hz라서, 서서 든 손 회전 분산의 대부분(절차적 steady와 active로 재면 52–79%)이 의도 경로에 남는다. gain 0은 떨림만 지우고 느린 흔들림은 남긴다. 빌린 층은 그 느린 흔들림을 옮기지 않는다(리뷰 측정). 차단을 낮추면 의도한 빠른 움직임도 함께 깎인다.
- **반사의 끝 구간.** 점대칭 반사는 intent의 첫 자세와 끝 자세를 raw에 고정한다. 그래서 휴대폰 take의 Off(`recorded` 층, gain 0)에서도 처음과 끝 약 0.27 s(가우시안 σ)에 흔들림 일부가 남고, 약 1.1 s(4σ)보다 짧은 take는 등속 무브도 조금 휜다(계산).
- **고개 돌림 측정의 기준.** `liveliness.py`의 `head_turns`는 번들에서 세계 기준, 클립에서 카메라 기준이라 몸 전체가 돌거나 카메라가 움직여도 센다. 클립의 카메라 몫은 `--paired`의 `head_turns_over_paired`가 빼지만, 몸 전체의 회전은 둘 다 센다. 귀 연결선의 yaw에서 어깨 연결선의 yaw를 빼서 센다(제안).
- **주변 요소(물체)는 여전히 굳는다.** 대기 연기는 사람에게만 있다. `Alive when undirected`는 사람을 고를 때만 보이고, 프롬프트는 물체마다 "A … stands in … and does not move."라고 쓴다. 커튼, 화면, 나뭇잎처럼 스스로 움직이는 요소의 생기는 이번 범위 밖이다.
- **캐스트 밖 배우는 번들에서만 산다.** 참조 사진이 없는 사람도 대기 연기를 받아 depth와 회색 프록시에서 움직이지만, 프롬프트에는 라벨이 없어 그 사람을 부르지 않는다. AMB는 두 배우가 모두 캐스트에 있는 샷만 잰다.
- **작은 것.** `SET_CAMERA_HANDHELD`와 `SET_SUBJECT_AMBIENT`의 같은 값 판정이 JSON 키 순서에 좌우된다. `layGaze`는 숙인 머리에서 약 5% 덜 돈다. 클립이 아직 오지 않은 span은 directed로 바인드 자세에 선다. 얼굴만 담은 take를 받은 ambient 없는 배우는 매니페스트에 directed로 적힌다.

## Film World Model로 가는 길

FWM의 핵심은 월드를 한 번 실행하고 샷은 그 위의 카메라 창이라는 것이다(3.1절). 이번 두 층은 그 방향의 첫 조각이다(추론).

1. **씬 시계.** 대기 루프와 시선은 초를 받는다(`idleLoop`, `gazeYaw`). 하지만 그 초는 샷의 0프레임에서 세고(`compose.ts`의 `frame / fps`), 호흡은 샷 프레임(`startFrame`)에 묶여 있다. 대기 층은 샷의 배우에 저장되고, UI 체크박스가 주는 시드는 샷마다 다른 instance id에서 나온다(같은 B라도 `eval-amb-still`에서 켜면 1129646527이고, `eval-amb-alive`의 instance id로는 1087502624다. `eval-amb-alive`의 B는 시드 1을 직접 받는다). 시선은 그 샷의 렌즈만 피한다. 그래서 오프셋 하나로는 컷을 넘어 이어지지 않는다. 대기 층과 시드를 씬의 배우로 옮기고, 호흡을 초로 정의하고, 시선이 그 씬을 찍는 카메라 모두를 피하게 해야 한다.
2. **샷 = 카메라 창.** 지금은 샷마다 카메라가 하나이고, 손떨림 층은 그 카메라의 take마다 하나다. 한 씬을 동시에 덮는 카메라 여럿은 아직 없다. 걸음 프로파일은 경로 속도와 상관없는 고정 주기다. 카메라마다 오퍼레이터(손떨림, 경로 속도에 묶인 걸음)를 두는 것이 다음이다. FWM에는 오퍼레이터가 없다.
3. **커버리지 수출.** 같은 씬 실행에서 카메라 창 여럿의 번들을 한 번에 낸다. 배우와 엑스트라의 상태가 같으니 컷 사이 연속성이 상태에서 나온다.
4. **사실 층과 증분 수리.** FWM이 미래 과제로 둔 자리다(11.1–11.2절). 우리는 해시와 의존 그래프로 어느 샷과 개체(배우, 카메라 take, 패스)가 바뀌었는지 안다. 어느 프레임이 바뀌었는지는 아직 모르고, 대기 클립 내용은 해시에 없다. 사실 하나(누가 어디 서 있나, 누가 감독받나)를 고치면 영향받는 샷과 프레임만 다시 뽑는 것이 해자 2와 겹친다.

## 다음

- 랩 큐 둘을 돌리고 위 판정으로 본다(사용자, 랩 서버).
- 에디터에서 H3 클립까지 한 번에 가는 길: "Generate video"가 번들 수출, `h3_queue.py`의 한 클립 생성, 측정까지 잇는다. CodeV의 하네스가 한 명령으로 하는 일이고 우리에게는 아직 손이 간다.
- 시선 창 사이의 상태와 감독 경계의 섞기.
