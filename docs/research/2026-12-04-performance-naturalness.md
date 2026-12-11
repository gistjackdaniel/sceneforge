# 연기의 자연스러움 (2026-12-04)

[H3 어댑터 계획](2026-12-02-h3-adapter-plan.md)의 A5 결과를 보다가 두 가지를 확인했다. 평가 샷의 배우는 샷의 절반 동안 멈춰 있다. 웹캠 표정은 생성 모델에 닿지 않는다. 이 문서는 연기 입력(배우 영상, 모션 캡처, 2D 키)을 넓히기 전에 이 둘부터 고치자고 제안한다.

## 배우가 멈춰 있다

A5와 같은 사실적인 배우의 H3 번들 다섯 개에서 쟀다(`.local/camera-baseline/bundles-photoreal/`). 매니페스트 `people[].world`의 몸 18점이 한 프레임에 움직인 평균 거리에 24를 곱해 속도로 보고, 5 mm/s 미만을 정지로 셌다.

| 샷 | 정지 프레임 비율 (A, B) | 속도가 0.000 m/s인 구간 |
| --- | --- | --- |
| `eval-h-cross` | 50%, 74% | 마지막 4초. B는 첫 1초도 |
| `eval-p-occlude` | 49%, 50% | 마지막 3–4초 |
| `eval-both-orbit` | 50%, 49% | 마지막 3–4초 |
| `eval-e-move` | 50%, 49% | 마지막 3–4초 |
| `eval-e-cross` | 50%, 50% | 마지막 4초 |

- 정지 구간의 속도는 소수 셋째 자리까지 0이다. 임계값을 바꿔도 비율은 그대로다(측정).
- 샷은 8초(192프레임)이고 Kimodo 클립은 4–5초에 끝난다(실행 기록의 프롬프트). 클립은 한 번 재생된 뒤 마지막 포즈를 유지한다. 그 뒤로는 숨도 무게 이동도 없다.
- R3s1과 R4는 depth 1.0과 pose 0.7로 이 정지를 따르라고 지시한 셈이다(추론). 기준선의 "딱딱한 모션"의 상당 부분이 여기서 왔다고 본다(추론). 루브릭으로 가르지 않았다.
- A5의 PCK와 몸짓 시차도 이 구간을 포함한다. 정답 프레임의 절반은 정지한 포즈다(측정).

## 웹캠 표정은 생성 모델에 닿지 않는다

- 조건 렌더의 셰이더는 morph target을 적용한다([conditionPasses.ts](../../apps/editor/src/domain/render/conditionPasses.ts)). 표정은 depth, normal, tracking의 메시 변형에는 들어간다.
- pose에는 얼굴 점이 없다([poseKeypoints.ts](../../apps/editor/src/domain/render/poseKeypoints.ts)). 프롬프트([h3_prompt.py](../../apps/editor/scripts/h3_prompt.py))는 Kimodo 클립의 시각만 적는다.
- depth의 얼굴 변형은 회색 한 단계보다 작다. 실행기는 프레임마다 역깊이를 255단계로 펼친다. 방 깊이를 1–10 m로 두면 3 m 거리에서 1 cm 변형은 0.3단계다(계산).
- 평가 번들의 `scene.json`에는 표정 트랙이 없다(측정). A5의 얼굴은 H3가 참조 사진과 프롬프트에서 지었다.
- 미리보기에서 웹캠 표정의 품질은 재지 않았다.

## pose_visible의 좌표계

- 화면 좌표다. 프레임마다 관절의 월드 좌표를 그 프레임 카메라의 `K`, `c2w`로 투영해 그린다. 궤적이 바뀌면 수출기가 다시 그린다. H3는 월드 좌표도 카메라도 받지 않는다.
- 2D 스켈레톤은 세 가지를 잃는다. 관절이 빠진 이유(가림, 화면 밖), 겹친 팔다리의 앞뒤, 몸의 앞뒤다. R4 `eval-p-occlude`에서 등을 보여야 할 A가 정면으로 복제된 것이 마지막 경우다(관찰).
- world position도 카메라에서 래스터한 격자라서 가린 표면은 싣지 않는다([로드맵](../SceneForge_3D_Native_Production_Roadmap.md) 90행). 몸의 어느 부분인지는 `tracking`이, 누구인지는 `instance`가 싣는다. 어댑터가 identity를 겨냥하면 이 둘이 먼저다(추론).
- 손가락과 얼굴은 화면에서 픽셀이 적어 G-buffer로는 뭉개질 수 있다. 그 부분은 스켈레톤을 남긴다(추론).

## 제안

결정하지 않은 제안이다.

2026-12-07에 아래 역할 나눔을 방향으로 정했다([로드맵](../SceneForge_3D_Native_Production_Roadmap.md) §12). 순서 1–2는 계획의 단위 N1, 순서 3은 X1이 됐다. 점검은 [해자 점검](2026-12-07-moat-coverage.md)에 있다.

계획의 [조건 계약](2026-12-02-h3-adapter-plan.md#조건-계약)은 키 포즈 사이의 보간과 무게 이동을 생성 모델에 맡긴다. B2는 제어 신호를 일부러 망가뜨려 학습하자고 적는다. 둘 다 생성 모델이 모션을 고치는 방향이다. 아티스트의 연기를 그대로 전달하려면 이 방향과 부딪친다. 모델이 모션을 고치도록 배우면 의도한 스타일라이즈 타이밍도 고친다(추론). 그래서 역할을 나눈다.

- 몸짓과 표정의 자연스러움은 3D 연기에서 고치고 미리보기에서 확인한다.
- 생성 단계는 몸짓과 표정을 따르고, 3D에 없는 것만 더한다. 옷과 머리카락의 2차 운동, 피부, 조명이다.

순서는 이렇다.

0. A5는 지금 번들로 랩에서 끝낸다. 아래 작업이 만드는 번들은 새 기준선이다.
1. 정지를 없앤다. 클립이 끝난 뒤 대기 동작이 이어지게 한다. 클립 길이를 샷에 맞추는 것이 가장 작은 변경으로 보인다(추측, Kimodo의 길이 한도는 확인하지 않았다). 확인은 정지 비율과 미리보기 영상이다.
2. 미리보기 자연스러움을 수치로 잰다. 정지 비율, 접지 중 발 속도, 저크다. 루브릭에 자연스러움 칸을 더한다(계획의 [판정](2026-12-02-h3-adapter-plan.md#판정) 아래 메모).
3. 표정 경로를 만든다. 프레임별 표정 값을 번들에 싣는다. 학습 없는 경로로 pose의 얼굴 랜드마크와 프롬프트의 표정 시각을 시험한다. Union의 Pose 조건이 얼굴 점을 학습했는지는 확인하지 않았다.
4. 새 번들로 R3s1 설정을 다시 돈다.
5. 그 뒤에 배우 영상, 모션 캡처, 2D 키 입력을 넓힌다. 지금 코드에는 [plan.ts](../../apps/editor/src/domain/performance/plan.ts)의 출처 타입(URI 자리)만 있고, 동작으로 바꾸는 코드와 화면은 없다. [2026-08-31 조사](2026-08-31-shot-performance-control-landscape.md)의 품질 게이트를 함께 붙인다.

2026-12-08: 순서 1–4를 돌렸다. 결과는 [해자 단위](2026-12-08-moat-units.md)에 있다. 정지는 사라졌고, 표정은 프롬프트로도 얼굴 점으로도 생성 클립에 닿지 않았다(측정).

2026-12-10: 위 역할 나눔의 첫 줄을 고쳤다. 사람이 연기한 배우의 표정과 몸짓은 3D 연기를 거치지 않고 연기 영상에서 생성 모델로 바로 들어간다. 3D 연기는 그 배우의 미리보기다. 순서 5의 배우 영상 입력이 맨 앞으로 왔고, 영상을 동작으로 바꾸는 일이 아니게 됐다. 계획의 [연기 경로와 우선순위](2026-12-02-h3-adapter-plan.md#연기-경로와-우선순위-2026-12-10)와 단위 P1에 있다.

2026-12-11: 위 역할 나눔을 버렸다. 생성 단계는 프록시의 몸짓을 그대로 따르지 않는다. 프록시는 루트 경로, 사건의 시각, 접촉만 정하고, 관절은 생성 모델이 채운다. 3D 연기는 사람이 보는 미리보기다. 이 문서가 부딪친다고 적은 계획의 처음 계약(보간과 무게 이동을 생성 모델에 맡긴다)으로 돌아간 것이다. 순서 3의 표정 경로는 표정 트랙에서 미세 표정 문장을 만드는 `--expression micro`로 이어졌다. 계획의 [거친 조건 프록시와 연기의 표현](2026-12-02-h3-adapter-plan.md#거친-조건-프록시와-연기의-표현-2026-12-11)에 있다.

## 다시 재기

저장소 루트에서 돌린다. 번들 하나에 수 초다.

```python
# python joint_speed.py .local/camera-baseline/bundles-photoreal/*.tar
import json, sys, tarfile
import numpy as np

for path in sys.argv[1:]:
    with tarfile.open(path) as tar:
        manifest = json.load(tar.extractfile(next(m for m in tar if m.name.endswith("manifest.json"))))
    actors = {}
    for camera in manifest["cameras"]:
        for person in camera.get("people", []):
            actors.setdefault(person["persistentId"], []).append([p["world"] if p else [np.nan] * 3 for p in person["body"]])
    for actor, frames in actors.items():
        xyz = np.array(frames, dtype=float)
        speed = np.nanmean(np.linalg.norm(np.diff(xyz, axis=0), axis=-1), axis=1) * manifest["fps"]
        print(path, actor, f"still {np.mean(speed < 0.005):.0%}")
```
