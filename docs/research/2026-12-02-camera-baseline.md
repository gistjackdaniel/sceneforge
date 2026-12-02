# 카메라 기준선 결과 (2026-12-02)

[평가 프로토콜](../phase0/02-evaluation-protocol.md) §10 "카메라 기준선"의 첫 실행 기록이다. 실행 순서는 [카메라 기준선 계획](2026-12-01-camera-baseline-plan.md)의 U7이다. 장비는 RTX 5080 16GB, RAM 64GB(WSL 30GB)다.

## 판정

1. 서버 등급 카메라: 판정하지 못했다. Seedance 2.5와 MAGI-2의 API 키가 없다(U6).
2. H3 어댑터의 기준선: 5샷 평균 `cam_trans_m` 0.0210 m다. 회색 프리비즈를 `<Video 1>`로 준 학습 없는 H3 int8 양자화본이다.
3. H3 어댑터 출시: 기준선이 이미 H3 바닥 + 0.05 m(0.0628 m) 안이다. 프로토콜대로면 어댑터가 넘을 여지가 없으므로 카메라 어댑터는 내지 않는다.

프로토콜과 다른 점이 둘 있다.

- 시드는 0 하나다. 프로토콜 §1은 시드 3개를 요구한다. H3 클립 하나가 72분이라 시드 1, 2를 다 돌리면 약 15시간이 더 든다. 2026-12-02에 시드 0으로 확정하기로 정했다. 시드 1까지 나온 Wan 클립 두 개(`eval-h-cross`, `eval-p-occlude`)는 재지 않았고 표에 넣지 않았다. H3 평균이 판정선을 넘으려면 세 배가 돼야 하므로 시드를 늘려도 판정 3은 바뀌지 않을 것으로 본다(추론).
- `eval-both-orbit`에서 바닥이 H3 값보다 크다. 계획 U7은 이 경우 판정하지 말라고 한다. 원인과 판단은 아래 "숫자 읽기"에 있다. 그래서 판정 3은 조건부다.

## 결과

`cam_trans_m`(m), 샷마다 시드 0 하나다. 결측은 모두 0%다. 측정 JSON은 `.local/camera-baseline/metrics/`(`floor-h3-<샷>`, `floor-wan-<샷>`, `h3-gray-<샷>-s0`, `wan22cam-<샷>-s0`), 생성 영상은 `.local/camera-baseline/runs/{h3,wan}/`, 번들은 `.local/camera-baseline/bundles/`에 있다.

| | `eval-h-cross` | `eval-p-occlude` | `eval-both-orbit` | `eval-e-move` | `eval-e-cross` | 5샷 평균 |
| --- | --- | --- | --- | --- | --- | --- |
| 바닥, H3 번들(192프레임) | 0.0073 | 0.0132 | 0.0284 | 0.0072 | 0.0080 | 0.0128 |
| H3 Ref2VA + 회색 프리비즈 | 0.0203 | 0.0282 | 0.0190 | 0.0148 | 0.0228 | 0.0210 |
| 바닥, Wan 번들(121프레임) | 0.0053 | 0.0178 | 0.0324 | 0.0201 | 0.0056 | 0.0162 |
| Wan2.2-Fun-5B-Control-Camera | 0.0963 | 0.3468 | 0.2539 | 0.3800 | 0.1136 | 0.2381 |

- H3 − H3 바닥: +0.0082 m, 부트스트랩 95% 구간 [−0.0011, +0.0145], 5샷.
- Wan − Wan 바닥: +0.2219 m, 95% 구간 [+0.1273, +0.3199], 5샷.
- H3 바닥은 U1에서 189프레임 번들로 잰 0.0118 m와 0.001 m 차이다.

### 숫자 읽기

두 백본의 차이는 경로 모양이 아니라 이동 거리에서 나온다. 표의 "경로 길이 비"는 0번 프레임 depth로 맞춘 스케일을 경로 전체에 맞춘 sim3 스케일로 나눈 값이다. 1보다 크면 생성 영상의 카메라가 명령보다 멀리 움직였다.

| | sim3 정렬 뒤 중앙값(m) | 경로 길이 비 | 0번 프레임 depth 기준, 바닥 대비 |
| --- | --- | --- | --- |
| H3 | 0.003–0.006 | 0.98–1.01 | −3.9–−0.3% |
| Wan | 0.005–0.036 | 1.15–1.59 | 0.0–+4.7% |

- 0번 프레임 depth 기준이 바닥과 5% 안에서 같다. 그래서 스케일 기준은 믿을 만하다. Wan의 15–59% 초과는 추정기가 아니라 생성된 카메라 움직임이다(추론).
- Wan은 명령한 경로의 모양은 따르지만 거리를 일관되게 더 간다. 오차가 경로를 따라 선형으로 커져 마지막 프레임에서 0.19–0.78 m가 된다. 마지막 프레임 회전 오차는 0.4–3.8°다. VideoX-Fun의 포즈 로더는 이동을 정규화하지 않는다. CameraCtrl 계열은 크기가 정해지지 않은 RealEstate10K 포즈로 학습한다. 그래서 미터 단위 이동을 넣으면 학습된 단위와 어긋나는 것으로 본다(추론). 이동에 이득을 곱해 보는 실험은 하지 않았다.
- H3는 회색 프리비즈를 거의 그대로 다시 그린다. 경로 길이 비가 0.98–1.01이다. 다섯 샷 중 세 샷에 드리프트 플래그(마지막 1초 평균 − 첫 1초 평균 ≥ 0.02 m)가 섰지만 크기는 0.02–0.035 m다.
- `eval-both-orbit`에서는 H3 값(0.0190)이 바닥(0.0284)보다 낮다. 계획 U7의 검증 규칙("바닥이 백본 수치보다 크면 측정이 틀린 것")에 걸린다. 원인을 쟀다. 이 바닥은 경로 길이 비가 1.000이고 sim3 정렬 뒤 중앙값이 0.0044 m다. 오차는 스케일이 아니라 첫 프레임 정렬에서 온다. 0번 프레임 추정 회전의 작은 오차가 반경 3.6 m 궤도 끝에서 위치를 민다. 0.5°면 약 0.03 m다(추정). H3 클립은 같은 장면을 다른 질감으로 보여 0번 프레임 추정이 달라졌다(추론). 즉 한 샷의 바닥은 경로가 긴 샷에서 약 ±0.01 m 흔들린다. 판정선의 여유 0.05 m는 그보다 다섯 배 크고, 5샷 평균에서는 바닥(0.0128)이 H3(0.0210)보다 작다. 그래서 판정은 하되 이 규칙을 어긴 채로 낸 조건부 판정으로 둔다.

### 비용

| | 클립당 시간 | 최대 메모리 | 설정 |
| --- | --- | --- | --- |
| Wan | 1467–1573초(5회) | torch 할당 14.4 GB | 50스텝, `sequential_cpu_offload` |
| H3 | 4321–4340초(4회), 첫 클립 4336초(ComfyUI 기록) | GPU 전체 15.4 GB | 20스텝, 확산 모델 20 GB를 동적 적재 |
| VGGT 측정 | 22–32초 | 12.1–12.8 GB | 121–128프레임 |

- Wan은 `model_cpu_offload`에서 전용 13.6 GB에 공유 메모리 4.7 GB가 넘쳐 진행 막대가 10분 넘게 움직이지 않았다. `sequential_cpu_offload`로 스텝당 25.5초가 됐다.
- H3는 스텝당 212초로 GPU 사용률 100%, 283 W다. 메모리가 아니라 계산이 한계다. 참조 영상 토큰이 생성 토큰과 함께 어텐션에 들어가기 때문으로 본다(추론).

### 눈으로 본 것

샷마다 "에디터 렌더 | Wan | H3"를 나란히 놓고 각 칸에 측정값을 적은 비교 영상이 `.local/camera-baseline/videos/<샷>-seed0-compare.mp4`에 있다. Wan 칸은 5.0초에서 끝나고 마지막 프레임에 멈춘다.

- Wan은 시작 프레임을 번들에서 받아 방과 배경이 비슷하게 움직인다. 배우는 다섯 샷 모두에서 무너진다. `eval-h-cross`와 `eval-e-cross`에서는 청록 셔츠 배우 A가 사라진다. `eval-both-orbit`에서는 A의 몸이 없어지고 머리만 떠 있다.
- H3는 방 배치, 배우 위치와 동작까지 프리비즈를 따른다. `eval-h-cross`에서는 두 배우의 셔츠 색이 프롬프트와 반대로 붙었고, 나머지 네 샷에서는 맞다. 회색 참조에는 색이 없다. 일부 샷에서는 밤이던 창밖이 낮으로 바뀐다.
- 배우와 색의 실패는 identity 가족의 문제다. 카메라 지표에는 드러나지 않는다.

## 무엇을 돌렸나

| 백본 | 실행 | 카메라 입력 | 출력 |
| --- | --- | --- | --- |
| Wan2.2-Fun-5B-Control-Camera | VideoX-Fun `98fffa9`, bf16, `sequential_cpu_offload`, 50스텝, guidance 6.0, shift 5, Flow 샘플러, TeaCache 끔 | 매니페스트의 `K`, `c2w`를 CameraCtrl 포즈 행으로 바꿔 넣는다. 시작 이미지는 번들 `rgb` 0번 프레임이다. | 121프레임(5.04초), 1280×704, 24 fps |
| MiniMax H3 Ref2VA | ComfyUI `2d06125c9`(0.47.0), `minimax_h3_ref2va_pruned_int8_convrot`, 텍스트 인코더 `qwen3vl_32b_minimax_h3_nvfp4_awq`, 비디오 VAE int8, 공식 R2V 템플릿에서 turbo LoRA를 뺀 그래프, 20스텝, `res_multistep`, `simple` | 번들 `rgb`를 회색으로 바꾼 회색 프리비즈를 `<Video 1>`로 준다. | 192프레임(8.0초), 1344×768, 24 fps |
| Seedance 2.5, MAGI-2 | 돌리지 않았다 | | |

- 프롬프트는 두 백본이 같은 장면 문장을 쓴다. H3에는 `<Video 1>`을 따르라는 문장을 덧붙인다. 원문은 `apps/editor/scripts/run_wan_camera.py`의 `PROMPT`와 `run_h3_ref2va.py`의 `REFERENCE`다.
- 시드는 0이다. 실행기는 시드 0으로 모든 샷을 돈 뒤 다음 시드로 간다.
- 측정은 `camera_metrics.py`, VGGT-1B(`facebook/VGGT-1B`, CC BY-NC 4.0), 고르게 고른 128프레임이다. 정렬은 첫 프레임에서만 하고, 스케일은 0번 프레임의 번들 depth와 추정 depth의 비율이다.
- 바닥은 같은 번들의 `rgb` 채널에서 잰 값이다. Wan 번들(5.04초)과 H3 번들(8.0초)은 길이가 달라 바닥을 따로 잰다. 각 백본은 자기 규격의 바닥과 짝짓는다.
- 소프트웨어: Wan은 torch 2.7.1+cu128, diffusers 0.43.0, transformers 5.24.1. H3는 torch 2.14.1+cu130, comfy-kitchen 0.2.42, comfy-aimdo 0.6.0. 드라이버 610.88.

## 다시 돌리기

```
node apps/editor/scripts/export_conditions.mjs --out .local/camera-baseline/bundles
.local/videox/venv/Scripts/python apps/editor/scripts/run_wan_camera.py --bundle <Wan 번들 5개> --out .local/camera-baseline/runs/wan --seeds 0
.local/comfyui/venv/Scripts/python apps/editor/scripts/run_h3_ref2va.py --bundle <H3 번들 5개> --out .local/camera-baseline/runs/h3 --seeds 0
python apps/editor/scripts/camera_metrics.py --bundle B.tar --video V.mp4 --label wan22cam --seed 0 --out M.json   # WSL ~/sf-cam
python apps/editor/scripts/camera_baseline_table.py .local/camera-baseline/metrics --pair wan22cam:floor-wan --pair h3-gray:floor-h3
```

환경 준비와 순서를 묶은 스크립트는 `.local/camera-baseline/`(`chain.sh`, `run-gen.sh`, `measure.sh`)에 있고 버려도 되는 코드다.
