# H3 학습 없는 재실행 결과 (2026-12-03)

[H3 어댑터 계획](2026-12-02-h3-adapter-plan.md) A5의 실행 기록이다. 학습 없는 재실행 R0p–R4를 평가 샷 다섯, 시드 0으로 돌렸다. 장비는 RTX 5080 16GB, RAM 64GB(WSL 30GB)다. 기준선은 [카메라 기준선 결과](2026-12-02-camera-baseline.md)의 R0다.

## 판정

A5는 끝나지 않았다. R4는 `eval-h-cross`와 `eval-p-occlude` 두 샷만 나왔고, R3s1과 R3s2도 두 샷만 돌렸다. 남은 일은 랩 서버에서 잇는다([계획의 "랩 서버로 이어가기"](2026-12-02-h3-adapter-plan.md#랩-서버로-이어가기-2026-12-03)). 아래는 2026-12-03 15:05 기준의 중간 판정이다.

| 가족 | 선 | 지금까지 가장 나은 실행 | 상태 |
| --- | --- | --- | --- |
| camera | 5샷 평균 `cam_trans_m` ≤ 바닥 + 0.05 m. 사실적인 배우의 바닥은 0.0102 m라서 선은 0.0602 m다. 계획의 0.0628 m는 만화 배우의 바닥에서 왔다. | R2 0.0492 m | depth 1.0만 주면 선 안이다. 포즈 0.7을 더한 R3s1은 두 샷 평균 0.0743 m로 선 밖이다. 같은 두 샷에서 R2는 0.0612 m다. depth 0.3인 R3, R3b는 1.3 m로 무너진다. |
| pose 타이밍 | 시차 ≤ 2프레임 | R3s1 0프레임(배우 3명), R2 0.5프레임(6명) | 상관 0.5 이상인 배우만 센 값이다. 두 실행 모두 선 안이지만 R3s1은 두 샷뿐이다. |
| pose 위치 | 몸 PCK ≥ 바닥 − 10퍼센트 포인트 | R3s1 0.931(두 샷, 같은 샷의 선 0.887) | R2는 0.853으로 선 0.864에 못 미친다. |
| identity | 루브릭 "신원" 다섯 샷 모두 4 이상 | 매기지 않음 | 프로토콜 §8은 블라인드 리뷰어 3명 이상을 요구한다. 아래 "눈으로 본 것"은 한 사람의 비블라인드 관찰이다. |
| 모션 | 루브릭 "포즈"가 R0보다 1점 이상 높다 | 매기지 않음 | 위와 같다. |
| cost | 적기만 한다 | R2 11.2분, R3s1 16.1분 | R0(72.1분)의 15–22%다. |

어댑터의 목표 가족은 아직 정하지 않았다. 후보는 둘이다.

- camera. 포즈 제어를 더하면 depth 제어만 줄 때보다 카메라가 나빠진다(두 샷, 측정). 오차는 경로의 모양이나 거리가 아니라 카메라 방향에서 온다("숫자 읽기" 8). 회색 프리비즈를 참조 영상으로 준 R0는 같은 궤도 샷에서 0.019 m였다.
- identity. 등을 보인 배우가 있는 `eval-p-occlude`에서 사람이 복제된다. R3에서는 유령 같은 세 번째 사람이 생겼고, R4에서는 A가 정면을 본 채 두세 명으로 늘었다(관찰). 제어가 약하면 참조 사진의 방이 장면을 가져간다(관찰). 루브릭으로 매기지 않았다.

이 판단은 R4와 블라인드 루브릭 전에는 추측이다.

## 결과

시드 0, 샷마다 한 클립이다. 카메라 측정 JSON과 포즈 측정 JSON은 [artifacts/h3-a5/metrics/](../../artifacts/h3-a5/metrics/)에 있다. 실행 기록(프롬프트 전문, 참조 이미지 해시, 제어 설정, 시간)은 [artifacts/h3-a5/runs/](../../artifacts/h3-a5/runs/)에 있다.

| 실행 | 배우 | `cam_trans_m` 평균(m) | 바닥 대비 (95% 구간) | 몸 PCK | 손 PCK | 시차 중앙값 | 범위 끝, r<0.5 | 시차 중앙값, r≥0.5 | 클립당 분 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 바닥 | 만화 | 0.0128 (5샷) | | | | | | | |
| R0 | 만화 | 0.0210 (5샷) | +0.0082 [−0.0011, +0.0145] | | | | | | 72.1 |
| R0p | 만화 | 0.0208 (5샷) | +0.0080 [−0.0019, +0.0162] | | | | | | 28.8 |
| 바닥 | 사실적 | 0.0102 (5샷) | | 0.964 | 0.958 | 0.0 | 0/9, 0/9 | 0.0 (9명) | |
| R1 | 사실적 | 0.3451 (5샷) | +0.3349 [+0.0243, +0.7284] | 0.795 | 0.757 | 8.0 | 5/10, 1/10 | 9.0 (9명) | 31.8 |
| R2 | 사실적 | 0.0492 (5샷) | +0.0390 [+0.0088, +0.0705] | 0.853 | 0.757 | 5.5 | 2/10, 4/10 | 0.5 (6명) | 11.2 |
| R3 | 사실적 | 1.3352 (5샷) | +1.3249 [+0.6646, +1.9150] | 0.634 | 0.503 | 4.0 | 1/10, 3/10 | 2.0 (7명) | 14.8 |
| R3b | 사실적 | 1.3585 (5샷) | +1.3483 [+0.7684, +1.7568] | 0.543 | 0.485 | 8.5 | 6/10, 3/10 | 12.0 (7명) | 15.2 |
| R3n | 사실적 | 0.3173 (2샷) | +0.3050 [+0.1225, +0.4875] | 0.349 | 0.412 | 5.8 | 1/4, 4/4 | | 16.1 |
| R3s1 | 사실적 | 0.0743 (2샷) | +0.0619 [+0.0349, +0.0888] | 0.931 (2샷) | 0.874 | 3.2 | 1/4, 1/4 | 0.0 (3명) | 16.1 |
| R3s2 | 사실적 | 0.0814 (2샷) | +0.0690 [+0.0067, +0.1313] | 0.843 (2샷) | 0.785 | 2.2 | 0/4, 1/4 | 0.0 (3명) | 21.0 |
| R4 | 사실적 | 1.5255 (2샷) | +1.5116 [+0.0366, +2.9866] | 0.778 (2샷) | 0.573 | 9.0 | 3/4, 3/4 | 0.0 (1명) | 15.1 |

샷별 `cam_trans_m`(m)이다.

| | `eval-h-cross` | `eval-p-occlude` | `eval-both-orbit` | `eval-e-move` | `eval-e-cross` |
| --- | --- | --- | --- | --- | --- |
| 바닥, 사실적 | 0.0162 | 0.0116 | 0.0086 | 0.0063 | 0.0084 |
| R1 | 1.1101 | 0.0146 | 0.0785 | 0.0292 | 0.4931 |
| R2 | 0.0262 | 0.0222 | 0.0962 | 0.0863 | 0.0150 |
| R3 | 1.4301 | 1.5239 | 0.1409 | 2.3036 | 1.2775 |
| R3b | 1.4571 | 1.9501 | 0.2485 | 1.7177 | 1.4192 |
| R3n | 0.5037 | | | | 0.1309 |
| R3s1 | 0.0511 | | 0.0975 | | |
| R3s2 | 0.0229 | | 0.1400 | | |
| R4 | 0.0528 | 2.9982 | | | |

- 시차는 배우마다 정답 손목·발목 궤적과 검출 궤적의 교차 상관이 가장 큰 프레임 차다. 탐색 범위는 ±12프레임이다. "범위 끝"은 그 끝에 걸린 배우 수이고, 실제 시차가 12보다 클 수 있다. "r<0.5"는 최대 상관이 0.5 미만인 배우 수다. 몸짓이 작거나 검출이 다른 사람에게 붙으면 상관이 낮아진다. 판정에는 r≥0.5인 배우만 쓴다.
- 클립당 시간은 중앙값이다. 평균을 쓰지 않은 이유는 "비용"에 있다.
- 바닥 대비 구간은 같은 샷끼리 짝지은 부트스트랩 95% 구간이다. 만화 배우 실행은 만화 바닥과, 사실적인 배우 실행은 사실적인 바닥과 짝짓는다.

## 숫자 읽기

1. **PDD는 카메라를 바꾸지 않는다.** R0p와 R0의 차는 0.0002 m다(측정). 시간은 72.1분에서 28.8분으로 줄었다(측정). PDD 하나만 바꾼 비교라서 이후 실행은 모두 PDD로 돌렸다.
2. **R1에서는 참조 이미지가 참조 영상을 이긴다.** 평균 0.345 m는 두 샷에서 온다. `eval-h-cross` 1.11 m, `eval-e-cross` 0.49 m이고 나머지 세 샷은 0.015–0.079 m다(측정). 두 샷의 클립은 3D 교실 대신 방 사진의 구도를 그 시점 그대로 그렸다(관찰). 두 샷은 칠판을 정면으로 보는 시점으로 시작해 방 사진과 구도가 겹친다(관찰). 그래서 H3가 방 사진을 장면으로 고른 것으로 본다(추론). 계획 A1은 방 사진의 배치가 에디터 교실과 같다고 적었는데, R1이 그 전제를 깼다. 몸짓은 자연스러워졌지만(관찰) 늦다. `eval-e-move`에서 두 배우 모두 시차가 범위 끝 12프레임이고 상관은 0.96–0.98이다(측정). 그래서 생성된 몸짓이 0.5초 이상 늦은 것으로 본다(추론).
3. **depth 1.0이면 참조 영상 없이 카메라가 선 안에 든다.** R2는 0.0492 m다(측정). 시차도 r≥0.5 배우 여섯 명의 중앙값이 0.5프레임이다(측정). 번들 `depth`에는 배우의 윤곽이 들어 있어서 몸짓의 시각도 함께 실린 것으로 본다(추론). 몸 PCK는 0.853으로 선 0.864에 조금 못 미친다(측정). `eval-p-occlude`의 손 PCK가 0.372로 가장 낮다(측정).
4. **depth 0.3이면 장면이 무너진다.** R3, R3b의 카메라는 1.3 m대다(측정). 방 사진이 다섯 샷의 장면과 구도를 가져갔다(관찰). 미터값 자체는 부풀었을 수 있다. 측정기는 0번 프레임의 번들 depth와 추정 depth의 비로 스케일을 맞추는데, 다른 방을 그리면 그 비가 틀린다(추론). 그래서 이 값은 "장면을 따르지 않았다"로만 읽는다. depth 채널은 R3(`depth`)가 R3b(`depth_background`)보다 몸 PCK(0.634 대 0.543)와 시차(2.0 대 12.0)에서 낫다(측정). 그래서 이후 실행은 `depth`를 쓴다. 계획은 배경 depth가 강하면 배우를 지울 수 있다고 봤다. 이 비교는 강도 0.3에서만 했다.
5. **방 사진만의 문제가 아니다.** R3n은 방 사진을 뺀 R3다. 교실이 사라지고 회색 스튜디오 배경이 나왔다(관찰). 배우 사진의 프롬프트가 "Plain light gray seamless studio backdrop"이다. depth 0.3은 어떤 참조 이미지에도 밀리고, 장면은 참조 이미지의 배경을 따른다(추론).
6. **depth 1.0과 포즈 0.7을 함께 주면 장면과 몸짓이 맞지만 카메라는 선 밖이다.** R3s1은 두 샷에서 3D 교실의 배치를 따르고, 몸짓이 정답 시각에 나온다(관찰). `eval-both-orbit`의 몸 PCK는 1.0, 시차는 0과 −1프레임이다(측정). 카메라는 두 샷 평균 0.0743 m로 선 0.0602 m를 넘는다(측정). `eval-h-cross`에서 R2의 0.0262 m가 0.0511 m로 늘었다(측정). R3s2(depth 0.7, 포즈 0.3)는 몸 PCK 0.843, 카메라 0.0814 m로 R3s1보다 못하다(측정). 커뮤니티 노드 저자는 강도 합을 1.0으로 두라고 적었지만, 이 두 샷에서는 합 1.7이 합 1.0보다 낫다(측정, 두 샷). 그래서 R4는 R3s1의 강도를 쓴다.
7. **R1의 질문에 대한 답.** "프롬프트와 참조 이미지만으로 외형이 붙고 모션이 풀리는가"에 외형과 모션은 그렇다(관찰). 그러나 `weak_reference`로 적은 참조 영상은 카메라와 타이밍을 지키지 못한다(측정). 기준선의 딱딱한 모션은 참조 영상을 강하게 따르라는 프롬프트에서 온 것으로 본다(추론).
8. **depth 제어의 카메라 오차는 방향에서 온다.** depth 1.0을 준 R2, R3s1, R3s2의 두 샷에서 경로 길이 비(0번 프레임 depth 스케일 ÷ sim3 스케일)는 0.97–1.03이다. sim3 정렬 뒤 중앙값은 0.005–0.020 m다(측정). 경로의 모양과 이동 거리는 맞다는 뜻이다. 반면 회전 오차 중앙값은 0.4–1.2°로 바닥(0.07–0.08°)의 다섯 배 이상이다(측정). 첫 프레임에서 정렬하므로, 궤도 샷에서는 1° 안팎의 방향 오차가 0.1 m 안팎의 위치 오차로 번진다(추론). 그래서 `eval-both-orbit`가 0.096–0.140 m로 가장 크다.
9. **R4는 쉬운 샷에서 R3s1과 같고, 가림 샷에서 무너진다.** `eval-h-cross`는 카메라 0.0528 m, 몸 PCK 0.853으로 R3s1(0.0511 m, 0.862)과 거의 같다(측정). `eval-p-occlude`는 카메라 3.0 m, 회전 오차 중앙값 40.8°다(측정). 클립에서는 등을 보여야 할 A가 정면을 본 채 복제되고, 방이 클립 중간에 바뀐다(관찰). 두 배우의 시차는 상관이 0.04와 0.18이라 믿을 수 없다(측정). 포즈 제어를 0.6에서 끝내면 마지막 40%의 스텝은 참조 사진의 정면 모습을 채운다고 본다(추론). R3에서도 같은 샷에 유령이 생겼으므로 원인은 끝 시점만이 아니다(추론). 등을 보인 사람과 정면 참조 사진의 짝은 identity 가족의 실패다.
   - 2026-12-06 정정: 포즈 제어를 끝까지 건 R3s1도 `eval-p-occlude`에서 같이 무너진다. 카메라 2.88 m, 회전 오차 중앙값 42.4°이고, 시트에서 R4와 거의 같은 클립이다(측정, 관찰). 끝 시점 0.6은 원인이 아니다. [프로브 결과](2026-12-06-realgen-probes.md)에 있다.

## 비용

| 실행 | 클립당 시간(초) | 최대 GPU 메모리(전체 프로세스) |
| --- | --- | --- |
| R0p | 1721–1855 | 15.1–15.4 GB |
| R1 | 1901–1907 | 15.1–15.6 GB |
| R2 | 657–726 | 15.5 GB |
| R3 | 868–983, 재시도 프로세스의 두 번째 클립 1470 | 15.5 GB |
| R3b | 898–923 | 15.5 GB |
| R3n | 878–1059 | 15.5–15.6 GB |
| R3s1 | 958–973 | 15.5 GB |
| R3s2 | 1073, 같은 프로세스의 두 번째 클립 1445 | 15.4–15.5 GB |
| R4 | 968, 재시도 프로세스의 첫 클립 842 | 15.5 GB |

- 참조 영상을 빼면 클립당 시간이 R1의 31.8분에서 R2의 11.2분으로 줄었다(측정). 참조 영상의 토큰이 어텐션 비용의 대부분이라고 본다(추론).
- 제어 분기를 하나 더 이으면 약 3.6분이 는다(측정, R2 대 R3).
- 제어 분기 두 개를 단 실행에서 VRAM 할당이 네 번 실패했다(R3 두 번, R4 두 번). 네 번 모두 같은 오류다. ComfyUI 로그에 `aimdo: VRAM Allocation failed (non OOM)`과 `VRAM grow failed: 77091840 bytes`가 남았다. 실패는 모두 한 ComfyUI 프로세스의 두 번째 이후 클립에서 났다. 첫 클립은 11번 중 0번, 두 번째 이후 클립은 14번 중 4번 실패했다(측정). 실패한 클립은 다음 프로세스의 첫 클립으로는 모두 성공했다. 두 번째 클립이 1445–1470초로 느려진 경우도 두 번 있다. R3b는 다섯 클립을 한 프로세스에서 실패 없이 돌았다. 그래서 프로세스 안에 남는 VRAM 상태가 원인이라고 보지만, 표본이 작아 확정하지 않았다(추론). 실행기에는 가드를 넣지 않았다. 16 GB 카드에서는 클립마다 실행기를 따로 띄우면 이 상태를 피한다. 실행기는 이미 있는 클립을 건너뛰므로 번들 하나씩 돌리면 된다. 이 그래프의 VRAM 여유는 0.7 GB뿐이다(측정).

## 눈으로 본 것

한 사람(이 문서의 작성자)이 조건 이름을 알고 본 관찰이다. 루브릭 점수가 아니다. 샷마다 "번들 `rgb` 네 프레임 | 생성 클립 같은 네 프레임"을 위아래로 놓은 비교 이미지가 [artifacts/h3-a5/sheets/](../../artifacts/h3-a5/sheets/)에 있다.

- 사실적인 배우의 실행에서는 본 모든 샷에서 셔츠 색이 맞다. 기준선 R0의 `eval-h-cross`에서는 색이 바뀌었다.
- 인물은 참조 사진과 닮은 사실적인 사람이다. 손가락이 펴진 손 흔들기와 인사가 나온다.
- R1 `eval-both-orbit`는 회색 영상의 배치, 카메라, B의 인사를 따른다. 밤이던 창밖이 낮이 된다.
- R2 `eval-h-cross`는 3D 교실의 문, 창, 천장 등을 따르지만 구도가 번들보다 넓고 A가 작다.
- R3 `eval-p-occlude`에 유령 같은 세 번째 사람이 생긴다. 등을 보인 A의 포즈 골격을 정면의 두 참조 인물과 따로 그린 것으로 본다(추론). R3b `eval-p-occlude`에서는 등을 보여야 할 A가 정면을 본다.
- R3s1에서는 방이 어두운 실내로 바뀌고 창의 빛이 번들과 다르다. 재질과 조명은 방 사진이 아니라 3D 교실을 닮았다.
- R4 `eval-p-occlude`는 첫 프레임에 방 사진의 방과 A 세 명이 겹쳐 나오고, 이후 다른 방으로 바뀐다. 등을 보여야 할 A가 정면을 본다.

클립(29개, 160 MB)은 이 PC의 `.local/camera-baseline/runs/h3-a5/`에만 있고 커밋하지 않았다.

## 무엇을 돌렸나

| 실행 | 번들 | 참조 영상 `<Video 1>` | 참조 이미지 | 제어 영상(강도, 끝) | 프롬프트 |
| --- | --- | --- | --- | --- | --- |
| R0 | 만화 배우 | 회색 프리비즈 | 없음 | 없음 | 기준선 문장, 20스텝 |
| R0p | 만화 배우 | 회색 프리비즈 | 없음 | 없음 | 기준선 문장 |
| R1 | 사실적인 배우 | 회색 프리비즈 | A, B, 방 | 없음 | 참조 형식, `<Video 1>`은 `weak_reference` |
| R2 | 사실적인 배우 | 없음 | A, B, 방 | `depth` 1.0 | 참조 형식 |
| R3 | 사실적인 배우 | 없음 | A, B, 방 | `depth` 0.3, `pose_visible` 0.7 | 참조 형식 |
| R3b | 사실적인 배우 | 없음 | A, B, 방 | `depth_background` 0.3, `pose_visible` 0.7 | 참조 형식 |
| R3n | 사실적인 배우, 두 샷 | 없음 | A, B | `depth` 0.3, `pose_visible` 0.7 | 참조 형식, 방 문장 없음 |
| R3s1 | 사실적인 배우 | 없음 | A, B, 방 | `depth` 1.0, `pose_visible` 0.7 | 참조 형식 |
| R3s2 | 사실적인 배우, 두 샷 | 없음 | A, B, 방 | `depth` 0.7, `pose_visible` 0.3 | 참조 형식 |
| R4 | 사실적인 배우 | 없음 | A, B, 방 | `depth` 1.0, `pose_visible` 0.7(끝 0.6) | 참조 형식 |

- R0 말고는 모두 PDD 8스텝이다. ComfyUI `2d06125c9`(0.47.0), `minimax_h3_ref2va_pruned_int8_convrot`, 텍스트 인코더 `qwen3vl_32b_minimax_h3_nvfp4_awq`, 어텐션 pytorch, `MiniMax-H3-Ref2VA-Acc-8Step.safetensors`, euler다. 제어 분기는 `minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot`이다.
- R3n, R3s1, R3s2는 계획에 없던 실행이다. R3n은 방 사진이 카메라를 가져가는지 가르려고, R3s1과 R3s2는 계획이 R3에서 고르라고 한 강도 조합이다. R3s2는 두 샷에서만 돌렸다.
- 프롬프트는 `h3_prompt.py`가 번들의 `scene.json`에서 만든다. 실행 기록마다 전문과 참조 이미지의 sha256이 있다.
- 번들은 사실적인 배우로 다시 수출한 H3 번들이다. 192프레임, 1344×768, 24 fps, 채널은 `rgb`, `depth`, `depth_background`, `normal`, `world_position`, `instance`, `tracking`, `pose`, `pose_visible`이다.
- 카메라는 `camera_metrics.py`, VGGT-1B, 128프레임으로 쟀다. 기준선과 같은 방법이다.
- 포즈는 `pose_metrics.py`로 쟀다. 검출기는 RTMW(rtmlib Wholebody `performance`, CPU)다. PCK 임계값은 대각선의 0.05인 77.4 px다.

### 참조 이미지

세 장 모두 Z-Image-Turbo(Apache 2.0, ComfyUI 공식 템플릿, 8스텝)가 그린 합성 이미지다. 실존 인물이 아니다. 배우 두 장은 사진 액터 메시(`apps/editor/public/meshes/photoreal/`)의 입력이기도 하다.

| 파일 | 시드 | 크기 | 프롬프트 |
| --- | --- | --- | --- |
| `actor-a-s2.png` | 2 | 768×1344 | A photorealistic full-body photograph of an East Asian woman in her late twenties standing upright and facing the camera, arms relaxed and held slightly away from the sides of the body in an A-pose, open hands with relaxed, separated fingers clearly visible, wearing a plain teal short-sleeve crew-neck t-shirt, dark navy jeans and white sneakers, shoulder-length straight dark brown hair, natural skin texture, neutral friendly expression, the entire body from the top of the head to the feet in frame with margin, centered. Plain light gray seamless studio backdrop, soft even studio lighting, sharp focus, 50mm lens, high detail. |
| `actor-b-s2.png` | 2 | 768×1344 | A photorealistic full-body photograph of a man in his early thirties standing upright and facing the camera, arms relaxed and held slightly away from the sides of the body in an A-pose, open hands with relaxed, separated fingers clearly visible, wearing a plain orange short-sleeve crew-neck t-shirt, khaki chino trousers and brown leather shoes, short dark brown hair, light stubble, natural skin texture, neutral friendly expression, the entire body from the top of the head to the feet in frame with margin, centered. Plain light gray seamless studio backdrop, soft even studio lighting, sharp focus, 50mm lens, high detail. |
| `room-s1.png` | 1 | 1344×768 | A photorealistic photograph of an old-fashioned empty classroom with dark wooden floorboards, rows of vintage wooden school desks with metal chairs, a large blackboard on the far wall with an alphabet banner above it, a round wall clock, a cork notice board with pinned papers, tall windows with white blinds along the right wall, old cast-iron radiators under the windows, beige plaster walls with dark wooden wainscoting, soft daylight, eye level, wide angle. |

이미지와 프롬프트 기록(`photos.json`), 생성 스크립트는 `.local/camera-baseline/actors/`에 있다.

## 다시 돌리기

```
node apps/editor/scripts/export_conditions.mjs --specs h3-ref2va --out .local/camera-baseline/bundles-photoreal
.local/comfyui/venv/Scripts/python apps/editor/scripts/run_h3_ref2va.py --bundle <번들 5개> --out .local/camera-baseline/runs/h3-a5 --seeds 0 \
  --pdd MiniMax-H3-Ref2VA-Acc-8Step.safetensors --tag R4 --cast cast.json --video none \
  --control depth:1.0 --control pose_visible:0.7:0.6
python apps/editor/scripts/camera_metrics.py --estimator vggt --bundle B.tar --video V.mp4 --label R4 --seed 0 --out M.json   # WSL ~/sf-cam
python apps/editor/scripts/pose_metrics.py --bundle B.tar --video V.mp4 --label R4 --seed 0 --out P.json                     # WSL ~/sf-cam
```

`cast.json`은 참조 이미지마다 `subject`(배우 이름 또는 `room`), `file`, `description`을 적은 목록이다. 실행 순서를 묶은 스크립트(`chain-a5*.sh`, `measure-a5.sh`)와 표 스크립트(`table_a5.py`)는 `.local/camera-baseline/`에 있고 버려도 되는 코드다.

## 아직 증명되지 않은 것

- R4의 나머지 세 샷(`eval-both-orbit`, `eval-e-move`, `eval-e-cross`). R3s1의 나머지 세 샷(`eval-p-occlude`, `eval-e-move`, `eval-e-cross`). R3s1 `eval-p-occlude` 시드 0은 2026-12-06에 5080에서 돌았다([프로브 결과](2026-12-06-realgen-probes.md)).
- 등을 보인 배우의 복제. 배우의 뒷모습 참조 이미지를 더하면 줄어드는지 보지 않았다.
- VRAM 실패의 원인.
- 포즈 제어가 카메라 방향을 흔드는 이유. 포즈 영상은 카메라가 움직여도 배우의 화면 위치를 따라가므로, 배경의 시차와 다른 움직임을 싣는다(추측).
- 루브릭. 블라인드 리뷰어 3명 이상이 identity와 포즈 칸을 매겨야 identity와 모션 가족을 판정한다.
- 시드 1, 2. 프로토콜 §1은 시드 3개를 요구한다.
- 3D 포즈 수치 `mpjpe_root`. 지금 포즈 수치는 2D라서 보조다.
- 세트와 배치가 맞는 방 참조 이미지. 예를 들어 배우를 숨긴 에디터 렌더를 실사로 바꾼 이미지다. 방 사진이 장면을 가져가는 문제를 depth 강도 대신 참조 쪽에서 푸는 방법이다.
- 평가 샷의 가림 사건. 배우가 바뀌어 몸이 가늘어졌으므로 `.local/camera-baseline/occlusion.py`로 다시 재야 한다.
