# T1 조사: 영상의 몸 연기를 리그로 옮기는 모델 (2026-12-14)

[H3 어댑터 계획](2026-12-02-h3-adapter-plan.md)의 T1 1번 "영상에서 3D 몸을 읽는 모델을 고른다"를 조사한 기록이다. 웹캠이나 휴대폰 영상에서 몸과 손을 읽을 모델을 고르고, 그 출력이 배우의 리그에 닿는 길을 적는다. 모델은 하나도 설치하거나 돌리지 않았다. RTX 5080은 H3 큐가 쓰고 있었다. 그래서 이 문서의 속도, VRAM, 품질은 남이 적은 수치이거나 재지 않은 추론이다.

웹 원문은 모두 2026-12-14에 읽었다. 원문은 페이지를 요약해 돌려주는 도구(WebFetch)로 읽었다. 따옴표 안의 문장은 그 도구가 원문 그대로라고 돌려준 것이다. 라이선스를 법적으로 판단하기 전에는 링크의 원문과 다시 대조한다.

## 검토 (2026-12-14, 합친 세션)

이 문서를 쓴 에이전트와 다른 세션이 핵심 주장을 다시 확인했다.

- 저장소 쪽 주장은 코드와 맞는다(관찰). 리그의 입력은 `somaMotionSchema`의 SOMA-77이고 프레임 상한은 300이다. `c2829fc`는 패널을 지운 커밋이고, SOMA 모션을 SMPL-X 리그에 거는 커밋은 `cbf1ef5`다.
- GEM-X는 세 페이지(GitHub README, 모델 카드, `PRETRAINED_MODELS.md`)를 다시 읽어 대조했다.
  - 확인한 것: 저장소가 있고 NVIDIA의 단안 영상 모델이다. 모델 카드가 "GEM v1.1", 공개일 2026-10-30을 적는다. "The model outputs 77-joint poses using the SOMA parametric body model"이다. 카메라 좌표와 세계 좌표를 낸다. 코드는 Apache 2.0이고 파일별 예외가 있다. 가중치는 NVIDIA Open Model License다. 지원 운영체제에 Windows가 있다.
  - 그 세 페이지에서 찾지 못한 것: 출력 30 Hz, 최대 60초, SOMA-X가 Apache 2.0이라는 줄, SMPL 계열 파일이 필요 없다는 줄. 다른 페이지에 있을 수 있다. 다시 읽지 않았다.
  - 다르게 읽히는 것: EgoHand 체크포인트의 라이선스는 "managed by the EgoHand-v1 model card"다. OpenMDW-1.1은 옮겨 온 손 처리 파일에 붙은 표기다. 손 모델을 쓰기 전에 EgoHand-v1 모델 카드를 읽는다.
  - 걸리는 것: 모델 카드의 하드웨어 칸은 "NVIDIA Ampere A100 80GB"뿐이다. 최소 VRAM과 속도는 적혀 있지 않다. 16 GB 카드에서 도는지는 통합 단계 1이 잰다.
- SMPL 계열을 비교 팔로 돌리는 일은 하지 않는다(제안). GEM-X의 품질이 모자랄 때 다시 본다. 그때 라이선스 판단은 사용자의 일이다.

## 판정

1. **리그가 받는 것은 SOMA-77 모션이다. SMPL-X 모션이 아니다.** 뷰포트에서 배우의 뼈를 움직이는 타입은 `SomaMotion` 하나다([somaMotion.ts](../../apps/editor/src/domain/sceneAuthoring/somaMotion.ts)). 관절 77개, 30 fps, 관절마다 부모 기준 쿼터니언이다. 저장소에는 SMPL-X 모션을 이 리그로 옮기는 코드가 없다. 있는 것은 반대 방향이다. [somaRetarget.ts](../../apps/editor/src/presentation/scene/somaRetarget.ts)가 SOMA 모션을 SMPL-X로 변환한 사진 액터에 건다(커밋 `cbf1ef5`)(관찰). 그래서 영상 모델이 SOMA를 바로 내면 변환할 것이 거의 없다.
2. **GEM-X가 SOMA-77을 바로 내고, SMPL 계열 몸 모델을 쓰지 않는다.** NVIDIA GEM-X v1.1(2026-10-30)은 단안 영상에서 SOMA 77관절 몸 모션을 카메라 좌표와 세계 좌표로, 30 Hz로 낸다. 손은 같은 저장소의 Hand Pose(EgoHand-v1)가 SOMA 손 25관절로 낸다. 코드는 Apache 2.0, 가중치는 NVIDIA Open Model License, 몸 모델 SOMA-X는 Apache 2.0이다(관찰, 원문). 지금 쓰는 Kimodo SOMA 가중치도 NVIDIA Open Model License다. 새 라이선스 계열이 늘지 않는다(추론).
3. **SMPL 계열 후보는 모두 몸 모델에서 상업 사용이 막힌다.** GVHMR, WHAM, TRAM, PromptHMR, SMPLest-X, 4D-Humans는 SMPL이나 SMPL-X 파일을 요구한다. HaMeR와 WiLoR는 MANO를 요구한다. 세 몸 모델의 라이선스는 모두 "non-commercial scientific research" 전용이다. 코드도 GVHMR, PromptHMR, SMPLest-X는 비상업이고 WiLoR 가중치는 CC-BY-NC-ND다(관찰, 원문).
4. **녹화 중 미리보기는 브라우저의 MediaPipe가 맡는다. 남는 몸 트랙은 녹화 뒤 처리가 낸다.** 실시간을 문서로 밝힌 3D 몸 후보는 MediaPipe와 Human3R(약 15 fps, RTX 4090)뿐이다. Human3R은 SMPL-X다. GEM-X 문서에는 온라인 모드가 없다(관찰). 녹화하는 동안 GPU는 H3 생성과 다툰다(추론).
5. **품질은 모른다.** GEM-X가 공개한 수치는 NVIDIA 내부 합성 셋의 W-MPJPE 100.2 mm뿐이다. EMDB 같은 공개 셋에서 GVHMR와 견준 수치는 찾지 못했다. 상체만 보이는 영상에서의 동작은 어느 후보의 문서에도 없다(관찰). 그래서 첫 일은 대역 영상 일곱 편으로 GEM-X를 재는 것이다(제안). 비교 팔로 GVHMR를 돌릴지는 라이선스 판단에 달렸다([위험](#위험) 1).

## 후보

### 몸

| 모델 | 출력 | 좌표 | 손가락 | 속도, 메모리 | 실시간 | 코드 | 가중치 | 몸 모델 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GEM-X Body Motion | SOMA 77관절, 30 Hz, 최대 60초 | 카메라, 세계 | 없다. Hand Pose가 따로 낸다 | 문서에 없다. 모션망 4,676만 파라미터 | 문서에 없다 | Apache 2.0 | NVIDIA Open Model | SOMA-X, Apache 2.0 |
| GEM-X Body Pose | SOMA 국소 회전 76개, 정체 계수 128개, 프레임마다 | 카메라 | 없다 | 문서에 없다 | 문서에 없다 | Apache 2.0 | NVIDIA Open Model | SOMA-X, Apache 2.0 |
| SAM 3D Body | MHR 몸, 발, 손. 사진 한 장 | 카메라 | 있다 | 8.4억 또는 6.3억 파라미터 | 문서에 없다 | SAM License | SAM License, 신청제 | MHR, Apache 2.0 |
| GVHMR | SMPL-X 몸 | 카메라, 중력 세계 | 문서에 없다 | 프레임당 0.205초(제3자 표) | 아니다 | 비상업 | 확인 못함 | SMPL-X, SMPL. 비상업 |
| WHAM | SMPL | 카메라, 세계 | 없다 | 문서에 없다 | 아니다 | MIT | 확인 못함 | SMPL. 비상업 |
| TRAM | SMPL | 세계(SLAM과 깊이) | 없다 | 문서에 없다 | 아니다 | MIT(저장소 표시) | 확인 못함 | SMPL. 비상업 |
| PromptHMR, PromptHMR-video | SMPL-X | 카메라, 세계 | 확인 못함 | 문서에 없다 | 아니다 | 비상업(Meshcapade) | 확인 못함 | SMPL-X. 비상업 |
| SMPLest-X | SMPL-X 전신. 사진 한 장 | 카메라(추론) | 있다(SMPL-X 손) | Huge 가중치 8.2 GB | 아니다 | S-Lab 1.0, 비상업 | 확인 못함 | SMPL-X, SMPL. 비상업 |
| 4D-Humans(HMR2) | SMPL. 사진 한 장과 추적 | 카메라 | 없다 | 문서에 없다 | 아니다 | MIT | 확인 못함 | SMPL. 비상업 |
| Human3R | SMPL-X, 온라인 | 세계 | 확인 못함 | 약 15 fps, 약 8 GB(RTX 4090, 논문) | 가깝다 | 확인 못함 | 확인 못함 | SMPL-X. 비상업 |
| MediaPipe Pose(지금 씀) | 33점 위치. 회전이 없다 | 이미지, 엉덩이 원점 미터 | 손목, 엄지, 검지, 새끼 끝 4점뿐 | lite 5.78 MB, Pixel 3 CPU 약 44 FPS | 그렇다 | Apache 2.0 | Apache 2.0 | 없다 |

### 손

| 모델 | 출력 | 좌표 | 속도 | 코드 | 가중치 | 손 모델 |
| --- | --- | --- | --- | --- | --- | --- |
| GEM-X Hand Pose(EgoHand-v1) | SOMA 손. 손목 회전, 손가락 회전 24개, 정체 계수 5개 | 카메라 | 문서에 없다 | Apache 2.0(일부 파일 OpenMDW-1.1) | OpenMDW-1.1 | SOMA 손. MHR 파일을 쓴다. Apache 2.0 |
| HaMeR | MANO | 카메라 | 문서에 없다 | MIT | 확인 못함 | MANO. 비상업 |
| WiLoR | MANO | 카메라 | 손 검출이 "real-time". `--fast`가 최대 1.6배 | 확인 못함 | CC-BY-NC-ND | MANO. 비상업 |
| MediaPipe Hand Landmarker | 손마다 21점 위치 | 이미지와 세계 | 브라우저에서 실시간(추론) | Apache 2.0 | 확인 못함 | 없다 |

표의 출처는 [라이선스 원문](#라이선스-원문)과 아래 메모다. "문서에 없다"는 README, 모델 카드, docs를 읽고도 찾지 못한 것이다.

### 후보별 메모

- **GEM-X.** [NVlabs/GEM-X](https://github.com/NVlabs/GEM-X), [모델 카드](https://huggingface.co/nvidia/GEM-X/blob/main/README.md)(관찰).
  - 모델은 셋이다. Body Pose(프레임마다), Hand Pose(프레임마다), Body Motion(시간축)이다. 2026-10-21에 Hand Pose가 더해졌다. 원래 GEM 코드는 2025-05에 나왔고, 그 연구는 GENMO(ICCV 2025)다.
  - Body Motion의 입력은 사람 상자, SOMA 배치의 2D 점 77개(`vitpose.pth`), Body Pose의 고정 특징, 카메라 내부 값이다. 카메라 모드는 `static`, `background`(기본), `vipe`, `provided`다. 내부 값을 주지 않으면 대각선에서 초점 거리를 어림한다.
  - 출력은 `.pt` 사전이다. 주요 키는 `pred_soma_params_incam`, `pred_soma_params_global`이다. `--postprocess`가 발 접촉으로 세계 이동을 고치고 두 번의 CCD IK를 돈다. BVH, FBX, GLB 수출은 없다.
  - Body Motion에는 학습된 손 모션이 없다. 손가락은 Hand Pose를 프레임마다 돌려 얻는다. Hand Pose에는 `exo`(기본)와 `ego` 시점이 있고, `ego`만 추적과 평활을 더한다.
  - 사람 검출은 OpenMMLab의 `yolox_humanart.onnx`, 손 검출은 `nvidia/RT-DETR-Hand-Detector-v1`이다. 영상 경로는 한 사람만 검출하고 추적한다.
  - 학습 데이터는 NVIDIA 사내 모캡을 렌더한 합성 영상과 실제 데이터다. 약 100만 장과 300시간이다. 평가는 겹치지 않는 합성 클립 5,000개에서 W-MPJPE 100.2 mm다. 검색 결과 하나는 115.2 mm를 적었다. 이전 판의 수치로 보인다(추측).
  - 운영체제는 모델 카드가 Linux, Windows, macOS라고 적는다. 설치 문서는 Linux 명령만 보이고, 메시 렌더는 Linux x86-64가 필요하다. 참조 하드웨어는 A100 80GB다. VRAM과 속도는 어디에도 없다.
  - 상체만 보이는 영상, 잘린 몸, 가림에 대한 말은 없다.
- **SAM 3D Body.** [facebookresearch/sam-3d-body](https://github.com/facebookresearch/sam-3d-body)(관찰). 사진 한 장에서 MHR 몸, 발, 손을 낸다. 2D 점과 마스크를 프롬프트로 받는다. 영상 평활과 세계 궤적은 없다. 체크포인트는 신청해서 받는다. 우리 리그에 쓰려면 MHR 자세를 SOMA로 바꾸는 단계와 시간 평활을 따로 만들어야 한다(추론). SOMA-X가 MHR을 정체 백엔드로 갖는 것은 확인했다. 자세 변환이 있는지는 확인하지 못했다.
- **GVHMR.** [zju3dv/GVHMR](https://github.com/zju3dv/GVHMR)(관찰). SMPL-X 파라미터를 카메라와 세계 좌표로 `hmr4d_results.pt`에 낸다. 전처리는 YOLOv8x, ViTPose-H, HMR2 특징, SimpleVO(기본) 또는 DPVO다. `inputs/checkpoints/body_models/`에 SMPL과 SMPL-X 파일을 둬야 한다. Human3R 논문의 표 5가 프레임당 0.205초를 적었다(ViTPose 0.067, 특징 0.059, DPVO 0.037). 이 수치는 검색 요약으로 읽었고 GPU는 확인하지 못했다. `yolov8x.pt`는 ultralytics의 가중치로 보이고 ultralytics는 AGPL-3.0이다(추론, 확인하지 않았다).
- **WHAM, TRAM, 4D-Humans.** 코드는 MIT다. 셋 다 SMPL 파일을 받으려면 SMPL 사이트 가입이 필요하다(관찰). TRAM은 마스크를 더한 DROID-SLAM, Detectron2, Segment-Anything, DEVA, ZoeDepth를 묶는다. 16 GB에서 가장 무거운 축일 것이다(추측).
- **PromptHMR, SMPLest-X.** 둘 다 코드부터 비상업이다(관찰). SMPLest-X는 프레임마다 SMPL-X 전신(몸, 손, 얼굴)을 낸다. 영상 평활은 문서에 없다.
- **Human3R.** CUT3R 위에 사람 층만 미세조정한 온라인 4D 재구성이다. 논문은 RTX 4090에서 약 15 FPS, 약 8 GB를 적는다(관찰, 검색 요약). SMPL-X 계열이고 라이선스는 찾지 못했다.
- **새로 찾았지만 쓸 수 없는 것.** PEAR(2026-01)는 SMPL-X와 FLAME을 100 FPS 넘게 낸다고 적었다. 코드 공개는 확인하지 못했다. DanceHMR(2026-06)는 손을 챙기는 SMPL-X 영상 모델이다. 코드는 확인하지 못했다. ExMR(2026)는 SMPL-X이고 가중치가 교육, 연구, 비영리 전용이다(관찰, 검색 요약).
- **MediaPipe Pose.** [모델 안내](https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker)(관찰). 세계 점은 엉덩이 가운데를 원점으로 한 미터 단위다. 점마다 `visibility`가 있다. 뼈의 회전이 없어서 팔뚝의 비틀림 같은 축 회전은 읽지 못한다(추론). 지금 코드는 엉덩이 두 점이 보여야 가슴 방향을 낸다. [upperBody.ts](../../apps/editor/src/presentation/scene/upperBody.ts)의 `readUpperBodyAims`가 어깨 둘과 엉덩이 둘의 `visibility`가 모두 0.5 이상일 때만 `Chest`를 정한다(관찰). 가슴 위만 보이는 웹캠에서는 가슴이 자주 빠질 것이다(추론).
- **상체만 보이는 영상.** 위 후보 가운데 이 경우를 문서로 다룬 것은 없다. 시험 계획의 첫 줄이 이것을 잰다.

## 라이선스 원문

모두 2026-12-14에 읽었다. 상업 사용 칸은 원문에서 읽은 것이고 법률 검토가 아니다.

**몸 모델과 손 모델**

- SMPL-X. [Model License](https://smpl-x.is.tue.mpg.de/modellicense.html). "To use the Model & Software for the sole purpose of performing non-commercial scientific research," 그리고 "Any other use, in particular any use for commercial, pornographic, military, or surveillance, purposes is prohibited." 학습에 대해서는 "This license also prohibits the use of the Software to train methods/algorithms/neural networks/etc. for commercial, pornographic, military, surveillance, or defamatory use of any kind." 상업 길은 "The software/data is also available for commercial licensing through Meshcapade.com."이다. 상업 사용은 막힌다.
- SMPL. [SMPL-Model License](https://smpl.is.tue.mpg.de/modellicense.html). "Any other use, in particular any use for commercial purposes, is prohibited." 그리고 "This license also prohibits the use of the Software to train methods/algorithms/neural networks/etc. for commercial use". 상업 라이선스는 Meshcapade로 열려 있다. 상업 사용은 막힌다.
- MANO. [License](https://mano.is.tue.mpg.de/license.html). "To use the Software for the sole purpose of performing non-commercial scientific research," 상업 사용은 막힌다.
- SOMA-X. [모델 카드](https://huggingface.co/nvidia/SOMA-X). "SOMA is released under the Apache 2.0 License" 그리고 "This model is ready for commercial use." 정체 백엔드 여섯 가운데 SMPL, SMPL-X가 있다. GEM-X가 고른 정체 모델은 MHR과 SOMA 자체다([PRETRAINED_MODELS.md](https://github.com/NVlabs/GEM-X/blob/main/docs/PRETRAINED_MODELS.md)). MANO 연동만 "separately licensed user-supplied model files"를 쓴다고 적혀 있다.
- MHR. [facebookresearch/MHR](https://github.com/facebookresearch/MHR). "MHR is licensed under the Apache Software License 2.0, as found in the LICENSE file." LICENSE 첫 줄도 "Apache License"다. 상업 사용이 열려 있다.

**SOMA 쪽 모델**

- GEM-X 코드. [README의 License](https://github.com/NVlabs/GEM-X). "The default source license is Apache 2.0." 예외는 "Adapted Hand processing files and the source-camera restoration function retain their `LicenseRef-OpenMDW-1.1` notices."이다.
- GEM-X 가중치. [모델 카드](https://huggingface.co/nvidia/GEM-X/blob/main/README.md). "Use of the associated model is governed by the NVIDIA Open Model License Agreement."
- NVIDIA Open Model License. [원문](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/), Last Modified October 24, 2025. 허락은 "NVIDIA hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, revocable" 라이선스다. 머리 요약은 "Models are commercially usable."이다. 출력은 "An output is not a Derivative Model." 그리고 "NVIDIA claims no ownership rights in outputs."이다. 안전 장치를 우회하면 "your rights under this Agreement will automatically terminate." 모델을 배포하면 이 계약의 사본과 Notice 파일이 필요하다. 상업 사용이 열려 있다. 우리는 모델을 배포하지 않고 출력(리그 트랙)만 쓴다(추론).
- EgoHand-v1(Hand Pose 가중치). [모델 카드](https://huggingface.co/nvidia/EgoHand-v1). "Use of the associated model is governed by the OpenMDW License Agreement, version 1.1" 그리고 "This model is ready for commercial or non-commercial use." [OpenMDW-1.1](https://github.com/OpenMDW/OpenMDW/blob/main/1.1/LICENSE.OpenMDW-1.1)은 "permission is hereby granted, free of charge, to deal in the Model Materials without restriction"이고, 출력에는 "does not impose any restrictions or obligations"이다.
- Kimodo. [nv-tlabs/kimodo](https://github.com/nv-tlabs/kimodo). "This codebase is licensed under Apache-2.0." 그리고 "Note that model checkpoints and data are licensed separately as indicated on the HuggingFace download pages." SOMA 모델은 NVIDIA Open Model, Kimodo-SMPLX-RP-v1은 NVIDIA R&D Model로 적혀 있다. R&D Model 원문은 읽지 않았다.

**SMPL 계열 모델의 코드**

- GVHMR. [LICENSE](https://github.com/zju3dv/GVHMR/blob/main/LICENSE). "Permission to use, copy, modify and distribute this software and its documentation for educational, research and non-profit purposes only." 그리고 "Any modification based on this work must be open-source and prohibited for commercial use." 상업 사용은 막힌다.
- WHAM. [LICENSE](https://github.com/yohanshin/WHAM/blob/main/LICENSE). MIT License, "to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software". 코드는 열려 있다. SMPL 파일이 필요하다.
- TRAM. [yufu-wang/tram](https://github.com/yufu-wang/tram). 저장소가 MIT라고 표시한다. LICENSE 본문은 읽지 못했다. 페이지는 "Thirdparty models have their own licenses"라고 적는다. SMPL 파일이 필요하다.
- PromptHMR. [LICENSE](https://github.com/yufu-wang/PromptHMR/blob/main/LICENSE). 제목이 "PromptHMR License (Non-Commercial Scientific Research Use Only)"이고 "Any other use, in particular any use for commercial, pornographic, military, or surveillance, purposes is prohibited."이다. 상업 사용은 막힌다.
- SMPLest-X. [LICENSE.txt](https://github.com/SMPLCap/SMPLest-X/blob/main/LICENSE.txt). "S-Lab License 1.0", "Redistribution and use for non-commercial purpose in source and binary forms". 상업 사용은 막힌다.
- 4D-Humans. [LICENSE.md](https://github.com/shubham-goel/4D-Humans/blob/main/LICENSE.md). MIT License. 코드는 열려 있다. SMPL 파일이 필요하다.
- HaMeR. [LICENSE.md](https://github.com/geopavlakos/hamer/blob/main/LICENSE.md). MIT License. 코드는 열려 있다. MANO 파일이 필요하다.
- WiLoR. [README](https://github.com/rolpotamias/WiLoR). "WiLoR models fall under the CC-BY-NC--ND License." 그리고 ultralytics와 MANO에 대해 "you must also comply with the terms of these external licenses." 가중치는 상업 사용이 막힌다.

**그 밖**

- SAM 3D Body. [README](https://github.com/facebookresearch/sam-3d-body). "The SAM 3D Body model checkpoints and code are licensed under SAM License." [SAM License](https://github.com/facebookresearch/sam-3d-body/blob/main/LICENSE), Last Updated November 19, 2025. "You are granted a non-exclusive, worldwide, non-transferable and royalty-free limited license" 제한은 "end uses prohibited by Trade Controls, including those related to military or warfare purposes" 같은 용도다. 비상업 조항은 찾지 못했다.
- DINOv3. [LICENSE.md](https://github.com/facebookresearch/dinov3/blob/main/LICENSE.md), Last Updated August 19, 2025. "You are granted a non-exclusive, worldwide, non-transferable and royalty-free limited license" GEM-X의 Body Pose와 Hand Pose는 DINOv3 구조를 쓴다. GEM-X 가중치에 DINOv3 가중치가 섞였는지, 섞였다면 이 조건이 따라오는지는 확인하지 못했다.
- MediaPipe. [LICENSE](https://github.com/google-ai-edge/mediapipe/blob/master/LICENSE)는 "Apache License" "Version 2.0, January 2004"다. Pose lite 모델 카드는 "License: apache-2.0"이다([카드](https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Lite)).
- rtmlib. [Tau-J/rtmlib](https://github.com/Tau-J/rtmlib). 코드는 Apache-2.0이다. 가중치에 대해서는 "For model weights trained on non-commercial datasets" 이슈를 보라고 적는다. RTMW는 COCO-WholeBody로 학습했다.

## 라이선스가 깨끗한 길

SMPL, SMPL-X, MANO를 쓰지 않는 길은 셋이다.

| 길 | 리그까지 | 잃는 것 | 남은 확인 |
| --- | --- | --- | --- |
| A. GEM-X Body Motion과 Hand Pose | SOMA-77을 그대로 쓴다. 형식만 바꾼다 | 공개 셋에서 SMPL 계열과 견준 기록이 없다. 합성 위주 학습이라 실제 웹캠과 차이가 날 수 있다(추측) | 검출기 가중치 셋의 라이선스. DINOv3 조건. Windows 설치 |
| B. SAM 3D Body | MHR을 SOMA로 바꾸고 시간 평활을 직접 만든다 | 시간축 모델과 세계 궤적이 없다. 변환과 평활을 우리가 짓는다 | MHR에서 SOMA로의 자세 변환이 있는지. 신청제 체크포인트 |
| C. MediaPipe Pose와 Hand(브라우저), 또는 rtmlib RTMW3D | 3D 점에서 SOMA 회전을 IK로 푼다 | 뼈의 축 회전(팔뚝, 머리 일부), 깊이의 잡음, 세계 궤적. 손가락은 손마다 21점에서 푼다(추론) | RTMW 가중치의 학습 데이터 조건 |

- 권하는 것은 A다(제안). 리그와 같은 골격을 내는 유일한 후보다. 라이선스는 Kimodo SOMA와 같은 계열이다.
- Sapiens2(이미 쓰고, 사용자가 라이선스를 쓸 만하다고 봤다)는 2D 점 308개, 부위 분할, 법선, 포인트맵을 낸다. 3D 몸이나 회전은 내지 않는다(관찰, [sapiens2](https://github.com/facebookresearch/sapiens2)). 그래서 3D 몸의 출처는 못 되고, 길 C의 2D 입력이나 재투영 검사의 정답으로 쓸 수 있다(추론).
- rtmlib RTMW(이미 씀)도 같은 자리다. 지금처럼 2D 정답을 내고, take와 리그 사이의 손실을 재는 데 쓴다(제안. [통합 단계](#통합-단계) 3).
- 길 A가 SMPL 계열보다 얼마나 못한지는 모른다. 공유하는 공개 수치가 없기 때문이다. 우리 대역 영상에서 같은 검사로 잰다. 비교 팔이 필요하면 GVHMR이다. 이것도 비상업 연구 범위 밖이면 라이선스를 벗어난다([위험](#위험) 1).

## 저장소에 맞추기

### 리그가 받는 것

코드에서 읽은 것이다(관찰).

- **골격.** SOMA-77이다. `joints[0]`은 `Hips`이고 루트다. 몸통 11개(`Hips`, `Spine1`, `Spine2`, `Chest`, `Neck1`, `Neck2`, `Head`, `HeadEnd`, `Jaw`, `LeftEye`, `RightEye`), 팔마다 4개(`Shoulder`, `Arm`, `ForeArm`, `Hand`), 손가락마다 4개나 5개(`Thumb1`–`3`과 `End`, 나머지는 `1`–`4`와 `End`), 다리마다 5개(`Leg`, `Shin`, `Foot`, `ToeBase`, `ToeEnd`)다. `public/motions/*.json`의 `joints`와 `jointParents`에서 읽었다. 손은 `Hand`를 넣어 25관절이다. SOMA-X의 손 25관절과 수가 같다.
- **회전.** 프레임마다 `localRotations` 77개다. 부모 기준 쿼터니언이고 순서는 `[x, y, z, w]`다. [kimodo_motion.py](../../apps/editor/scripts/kimodo_motion.py)가 scipy `as_quat()`(스칼라 마지막)로 쓰고, three.js `Quaternion.fromArray`가 같은 순서로 읽는다. 항등 회전은 SOMA 바인드 자세다. `rootRotation`은 `localRotations[0]`과 같아야 한다(스키마의 refine).
- **루트.** `rootPosition`(미터, Y 위)과 `rootHeading`(+Y 축 회전, +Z가 앞)이다. [sampleTimelineMotion.ts](../../apps/editor/src/domain/sceneAuthoring/sampleTimelineMotion.ts)의 `placeSomaSample`이 클립의 첫 프레임을 배우의 배치에 놓고, 그 뒤의 루트 이동을 첫 프레임 방향 기준으로 얹는다.
- **프레임 레이트와 길이.** `fps`는 리터럴 30이다. 프레임은 1–300개, 곧 10초까지다.
- **출처.** `model`은 `Kimodo-SOMA-RP-ArdyRep-v1.2`와 `ARDY-SOMA-RP-30FPS-KimodoRep-Horizon60` 둘만 받는다. 클립 URI는 `/api/kimodo/clips/<sha256>.json`이나 `/motions/<이름>.json`만 받는다.
- **샷에 붙는 법.** 샷의 `motionSources`와 리비전의 `motionSpans`다([motionConditions.ts](../../apps/editor/src/domain/shot/motionConditions.ts)). `motionSpanAt`은 배우와 프레임마다 소스 하나를 고른다. 나중 구간이 이긴다. 관절별로 두 소스를 섞는 자리는 데이터에 없다.
- **리타깃.** `applySomaFrame`은 관절마다 세계 회전을 구하고, 뼈 방향을 소스의 관절 위치 방향으로 한 번 더 돌린다. SOMA 리그(사진 액터)는 손가락까지 묶는다. SMPL-X로 바꾼 리그는 몸 22관절만 묶는다(`smplxJoints` 표). 그래서 손가락은 SOMA 리그에만 닿는다. 평가 배우(`photoreal/actor-a.glb`, `actor-b.glb`)는 손가락이 있는 SOMA-77이다(커밋 `dfd4e2f`).
- **지금의 웹캠 몸.** 녹화되지 않는다. [faceControl.tsx](../../apps/editor/src/presentation/scene/faceControl.tsx)가 MediaPipe Pose lite의 세계 점에서 `Chest`, 두 `Arm`, 두 `ForeArm`의 방향을 읽고, `aimUpperBody`가 그 뼈만 돌린다. 뼈의 축 회전은 없다.
- **SMPL-X 곡선.** `Motion.explicit.body`(`BodyCurve`, SMPL-X 축-각)는 speech2motion이 쓰고 `exportBackbone.ts`가 내보낸다. 뷰포트의 리그는 이것을 읽지 않는다(grep). take를 이 형식으로 두면 리그가 움직이지 않는다.

### 몸 트랙이 가져야 할 것

`Take` 타입을 만드는 쪽에 주는 요구다(제안). 계획의 `Take.body`가 이것이다.

1. **골격과 회전.** `somaMotionSchema`와 같은 SOMA-77 `joints`, `jointParents`, `jointOffsets`와 프레임마다 `localRotations` 77개(`[x, y, z, w]`)다. 리그에 거는 길이 Kimodo 클립과 같아지고, 렌더 코드는 바뀌지 않는다.
2. **덮는 관절.** 관절마다 take가 정하는지를 적는 마스크다. `upper`, `full`, 손가락 포함 여부가 그 요약이다. 프레임마다 관절 무리(몸, 왼손, 오른손)의 관측 여부와 신뢰도도 둔다. 관측되지 않은 관절은 아래 모션(Kimodo나 바인드 자세)을 따른다.
3. **프레임 레이트.** 30 fps로 다시 표본한다(slerp). 원본 fps와 원본 프레임 시각을 함께 남긴다. 대역 영상은 23.98, 24, 25, 29.97, 30 fps다.
4. **시계.** take의 0초가 샷의 몇 프레임인지와 원본 영상의 시작 오프셋이다. 웹캠 녹화는 샷 프레임마다 브라우저 시각을 남기고, 녹화기의 시작 시각과 맞춘다. 오차는 아래 [통합 단계](#통합-단계) 6이 검사한다.
5. **루트.** take의 원래 루트 궤적은 진단용으로 따로 둔다. 리그에 거는 클립의 수평 루트와 방향은 씬이 정한다([루트 규칙](#루트-규칙)).
6. **길이.** 지금 스키마로는 클립 하나가 300프레임(10초)까지다. 52초인 `pexels-30400393`은 들어가지 않는다. 스키마를 늘리거나 구간을 나눠야 한다.
7. **출처.** 원본 영상의 sha256, 모델과 체크포인트 이름과 sha256, 후처리 옵션, 변환기 판이다. `model` 열거에 take 값이 하나 더 필요하다. 클립 URI 규칙에도 take 저장 경로가 필요하다.
8. **얼굴.** 몸 트랙에 넣지 않는다. `Jaw`, `LeftEye`, `RightEye`는 아래 모션을 따르고 얼굴은 `FaceTrack`(ARKit)과 F1이 싣는다.

### 상체 take를 Kimodo 하체 위에 얹기

제안이다. 돌려 보지 않았다.

- take가 정하는 관절은 `Chest`, `Neck1`, `Neck2`, `Head`, 두 팔의 `Shoulder`, `Arm`, `ForeArm`, `Hand`, 손가락이다.
- Kimodo가 정하는 관절은 `Hips`(루트 포함)와 두 다리다.
- `Spine1`, `Spine2`, `Chest`는 take의 절대 회전 대신 기준 자세에서 벗어난 만큼을 Kimodo의 회전 위에 곱한다. 웹캠 연기자는 대개 앉아서 노트북 쪽으로 숙인다(추론). 절대 회전을 그대로 쓰면 서 있는 배우도 숙인다. 기준 자세는 녹화 첫 1초의 중립 자세다.
- 섞는 일은 `applySomaFrame` 앞에서 국소 회전으로 한다. 부모 기준 회전이므로 Kimodo의 엉덩이 아래에 take의 팔을 그대로 붙일 수 있다.
- 데이터에는 관절별 섞기 자리가 없다. 그래서 적용할 때 섞은 `SomaMotion`을 새 클립으로 굽는다. 출처에 take id와 Kimodo 클립 sha256을 둘 다 적는다. 렌더 코드는 바뀌지 않는다. Kimodo 클립을 바꾸면 다시 구워야 한다. 그 대가로 리그와 수출 경로를 건드리지 않는다.

### 루트 규칙

12-10 규칙 1(씬이 루트를 정한다)을 take에 옮긴 것이다(제안).

- 상체 take. 루트는 전부 Kimodo 클립이나 Stage 키에서 온다.
- 제자리 전신 take(손짓, 제자리걸음, 춤). take 루트의 수평 이동에서 느린 성분(표류)을 빼고 흔들림만 씬의 경로 위에 얹는다. 높이(쪼그려 앉기, 점프)는 take의 것을 쓴다. 방향은 take의 첫 프레임 대비 회전만 씬의 방향에 더한다.
- 이동하는 전신 take(가로질러 걷기). 씬의 경로와 take의 걸음이 맞지 않으면 발이 미끄러진다(추론). T1의 첫 판은 제자리 take만 받는다. 걷는 연기는 take의 자세 몇 개를 Kimodo 전신 제약(클립당 16개까지, `MAX_CONSTRAINTS`)으로 넘겨 씬의 경로 위에서 다시 생성하는 길이 후보다(추측, 시험하지 않았다).

### SMPL 계열을 비교로 돌릴 때의 변환

GVHMR 같은 SMPL-X 출력을 같은 리그에서 견주려면 SMPL-X에서 SOMA로 가는 변환이 필요하다. 저장소에 없다(관찰). 만든다면 이렇다(추론).

- 관절 표는 `somaRetarget.ts`의 `smplxJoints`를 뒤집는다. `Neck2`에는 짝이 없어서 `neck` 회전을 `Neck1`과 나눈다.
- 손은 SMPL-X 손 15관절을 SOMA 손에 붙인다. 검지에서 새끼까지 SOMA의 `1`은 손바닥뼈라서 항등으로 두고 `2`–`4`에 SMPL-X `1`–`3`을 둔다. 엄지는 `1`–`3`이 짝이다.
- 두 골격의 영점 자세 차이는 관절마다 고정 회전 하나로 바꾼다. 그 값은 저장소에 이미 있는 두 자산에서 구한다. [smplx22_joints.json](../../apps/editor/scripts/assets/smplx22_joints.json)과 `soma_skin_standard.npz`다.
- 이 변환을 돌리려면 SMPL-X 모델 파일이 필요하다. 라이선스는 위와 같다.

## 권하는 파이프라인

### 웹캠 상체 take

1. **녹화 중, 브라우저.** 지금의 MediaPipe Pose lite가 `aimUpperBody`로 리그를 움직여 보여 준다. 남지 않는다. 웹캠 원본 영상을 `MediaRecorder`로 남기고, 샷 프레임마다 브라우저 시각과 MediaPipe 방향을 함께 남긴다. 표정은 지금처럼 `FaceTrack`으로 남는다.
2. **녹화 뒤, GEM-X.** Body Motion(`static` 카메라)과 Body Pose(프레임마다)를 둘 다 돌려 상체 영상에서 어느 쪽이 나은지 첫 시험에서 고른다. Hand Pose를 `exo`로 돌린다. 변환기가 30 fps `SomaMotion`과 관절 마스크를 내고, 상체 마스크로 Kimodo 클립 위에 굽는다.
3. **어디서.** 첫 시험은 Windows Python의 별도 venv다(제안). 모델 카드가 Windows를 적었고, Kimodo도 에디터 서버가 Windows Python을 띄워 돈다([kimodo.ts](../../apps/editor/server/kimodo.ts)). 설치가 막히면 WSL로 간다. 그때는 WSL이 30 GB를 잡아 다른 세션이 죽었던 일을 기억한다. 운영은 랩 서버의 모델 서버 Docker 이미지에 Kimodo와 나란히 둔다(`MODEL_SERVER_URL`). 브라우저에서는 돌리지 않는다. PyTorch 모델이고 크다.
4. **GPU.** H3 생성이 16.3 GB 중 15.6 GB를 쓴다(K1 기록). 그동안 처리는 랩 서버나 CPU로 보낸다. GEM-X는 CPU 추론을 적었지만 속도는 모른다.

### 휴대폰 전신 영상 파일

1. **받기.** 영상을 올리고 샷 구간에 맞춰 자른다. 시작 시각을 맞추는 손잡이가 있다(계획 T1 3번).
2. **처리.** GEM-X Body Motion이다. 삼각대면 `static`, 손에 들었으면 `vipe`다. `--postprocess`로 발 접촉을 고친다. Hand Pose를 돌린다. 변환기가 전신 마스크와 루트 규칙을 적용한다.
3. **미리보기.** 처리 전에는 브라우저에서 같은 파일에 MediaPipe Pose를 돌려 거친 미리보기를 줄 수 있다(제안). 처리 뒤에는 에디터에서 리그로 재생한다.
4. **어디서.** 웹캠과 같다.

### 통합 단계

각 단계는 검사로 끝난다. 앞 단계가 통과해야 다음으로 간다. GPU가 필요한 단계는 H3 큐가 빈 뒤에 한다.

1. **설치.** GEM-X를 venv에 깔고 `pexels-10474610`(17.1초)에 `motion-video`를 돌린다. 검사. `.pt`에 `pred_soma_params_global`이 있고 길이가 약 513프레임(17.1초 × 30)이다. 처리 시간, 최대 VRAM, 최대 RAM을 적는다.
2. **변환기.** GEM-X 출력을 `SomaMotion` JSON으로 바꾸는 스크립트다. 검사 둘이다. 출력이 `somaMotionSchema`(늘린 판)를 통과한다. 우리 `somaJointPose`로 계산한 관절 위치가 GEM-X 자신의 관절 위치와 루트를 맞춘 뒤 1 cm 안이다. 이 검사가 관절 순서와 영점 자세가 Kimodo의 `somaskel77`과 같은지를 가른다.
3. **take와 리그의 차이.** 리그 관절을 GEM-X의 카메라(`pred_soma_params_incam`)로 원본 프레임에 투영하고, rtmlib RTMW의 2D 점과 PCK로 견준다. 계획 T1 8번이 "그 도구는 없다"고 적은 도구다. 검사. 바닥값으로 같은 영상에서 GEM-X 자신의 2D 투영과 RTMW의 PCK를 함께 낸다. 리그의 PCK가 그 바닥보다 0.05 넘게 낮지 않다(제안).
4. **에디터에서 재생.** 변환한 클립을 `photoreal/actor-a`에 걸고 verify-editor로 원본 프레임과 나란한 시트를 낸다. 검사. 시트에서 손을 드는 프레임이 원본과 같다. 좌우가 뒤바뀌지 않았다.
5. **손.** `pexels-30400393`에 Hand Pose를 돌린다. 검사. 손가락 회전이 리그에 닿는다. 손이 화면을 벗어난 구간은 관측 없음으로 표시되고 아래 모션으로 부드럽게 돌아간다. 손이 뒤집히는 프레임이 없다.
6. **상체 얹기와 시계.** `pexels-4586958`을 Y4M으로 바꿔 가짜 웹캠으로 녹화한다(`verify-webcam-body.mjs`와 같은 방식). 처리한 상체 take를 `eval-wave` Kimodo 클립 위에 굽는다. 검사 셋이다. 다리와 루트 관절이 Kimodo 클립과 비트까지 같다. 팔 관절이 take와 같다. 녹화 시각과 처리 결과의 손목 궤적을 상관으로 맞춘 시차가 1프레임 안이다.
7. **루트 규칙.** `pexels-10474610`(제자리걸음)을 씬의 고정 자리에 건다. 검사. 루트의 수평 위치가 씬의 자리에서 5 cm 안에 머문다. 접촉 구간의 발 속도가 N1의 발 속도 검사를 통과한다. 루트를 씬이 정하면 take의 발이 미끄러질 수 있어서, 이 단계가 루트 규칙의 대가를 잰다.
8. **high 번들과 H3.** take를 쓴 샷을 high로 수출하고 H3 R2를 돌린다. 검사. `pose_metrics.py`의 동작 따라하기와 몸짓 시차를 잰다. 매니페스트의 `people`이 곧 take의 몸이 되는지도 확인한다(계획 T1 6, 8번의 추론).

## 시험 계획

### 대역 영상

사용자가 찍기 전에 쓸 영상이다. 목록은 메인 체크아웃의 `artifacts/takes/sources.json`(커밋되지 않음)이고 파일은 `.local/takes/candidates/<id>/clip.mp4`다. 모두 고정 카메라다. 얼굴이 보이는 사람이므로 프레임과 시트는 공개 저장소에 넣지 않는다(그 목록의 메모).

| 클립 | 종류, 형식 | 재는 위험 | 보는 수치 |
| --- | --- | --- | --- |
| `pexels-4586958` | 가슴 위, 25 fps, 12.9초 | 상체만 보일 때 몸이 무너지는가. 손이 얼굴을 지날 때 손이 튀는가. 25에서 30 fps로 다시 표본. `eval-e-move`의 A와 같은 손 흔들기라서 Kimodo 모션과 바로 견준다 | 재투영 PCK, 손의 관측 비율, 지터 |
| `pexels-30400393` | 가슴 위, 29.97 fps, 52.2초 | 손이 화면 밖으로 나가는 구간. 두 손의 손가락. 10초 상한을 넘는 긴 take | 손의 관측 비율, 관측이 끊긴 구간의 처리, 손 뒤집힘 |
| `pexels-10149176` | 허리 위, 24 fps, 22.8초 | 엉덩이가 일부 보일 때. 머리 기울임과 두 손을 펴는 동작 | 목과 머리의 회전, 손가락 벌림 |
| `pexels-10474610` | 전신 정면, 30 fps, 17.1초, 세로 | 발 접촉과 발 고정. 루트 규칙(제자리걸음이 루트를 움직이지 않는가). 손이 머리와 어깨에 닿는 자기 접촉 | 발 속도, 루트 표류, 재투영 PCK |
| `pexels-8377696` | 전신, 23.98 fps, 15.8초 | 큰 동작, 숙이기, 회전(take의 방향과 씬의 방향), 빠른 움직임의 흐림 | 방향 오차, 재투영 PCK, 관측 비율 |
| `pexels-9034585` | 전신, 23.98 fps, 12.0초 | 거의 서 있을 때의 지터와 발 고정의 바닥값. N1의 정지 비율이 자연스러운 미동을 정지로 읽지 않는가 | 관절 각가속도 중앙값, 발 속도, 정지 비율 |
| `pexels-7117426` | 전신 옆모습, 30 fps, 30.1초 | 옆에서 본 깊이 모호함, 먼 쪽 팔다리의 가림, 쪼그려 앉을 때 루트 높이 | 먼 쪽 관절의 PCK, 엉덩이 높이 곡선 |

### 사용자가 찍을 영상

- 웹캠 상체 하나. 노트북 웹캠, 앉은 자세다. 첫 1초는 중립 자세로 둔다. 손을 한 번 화면 밖으로 뺀다. 10초 안이다. 상체 얹기의 기준 자세 보정과 앉은 자세의 숙임을 이것으로 잰다.
- 휴대폰 전신 하나. 세로, 삼각대다. 제자리에서 손짓하고 한 번 90도 돈다. 10초 안이다.
- 두 영상 모두 대역 영상과 같은 표의 수치로 잰다.

### 수치

- 재투영 PCK. 통합 단계 3의 도구다. 리그와 원본의 차이를 잰다.
- 지터. 관절 각가속도의 중앙값이다. `pexels-9034585`가 바닥이다.
- 발 미끄러짐. 접촉 구간의 발 속도다. N1의 발 속도와 같은 식이다.
- 놓친 비율. 몸, 왼손, 오른손이 관측되지 않은 프레임의 비율이다.
- 처리 비용. 영상 1초당 처리 초, 최대 VRAM, 최대 RAM이다.
- H3 뒤. 동작 따라하기와 몸짓 시차다.

### 판정

제안이다.

- 재투영 PCK가 통합 단계 3의 바닥보다 0.05 넘게 낮지 않다.
- 서 있는 클립의 지터가 Kimodo 클립의 지터보다 크지 않다. 측정 단위와 Kimodo 쪽 바닥은 시험 전에 정한다.
- 손이 보이는 프레임에서 손가락이 리그에 닿는다. 손이 사라지면 뒤집힘 없이 아래 모션으로 돌아간다.
- H3에서 동작 따라하기와 시차가 K1의 high R2(A 1.00, B 0.98, 0–2프레임)와 같은 폭이다.
- 하나라도 떨어지면 그 클립과 위험을 적고, 길 C(MediaPipe와 IK)나 비교 팔(GVHMR, 라이선스 판단 뒤)로 같은 클립을 돌려 차이를 본다.

## 해자에 비추어

- **SOMA 트랙으로 남긴다.** take가 Kimodo 클립과 같은 종류의 데이터가 된다. 그래서 다른 카메라, 다른 샷, 다른 배우의 외형으로 다시 렌더할 수 있다. 원본 영상 참조로는 할 수 없다(추론).
- **루트는 씬이 정한다.** 같은 take를 다른 자리와 다른 경로에 다시 쓸 수 있다. 원본 영상에는 연기자가 선 자리가 박혀 있다(12-10 규칙 1).
- **상체 take를 Kimodo 하체에 얹는다.** 연기자의 손짓과 생성한 걸음을 한 몸에 합친다. 두 모션이 같은 골격의 트랙일 때만 된다(추론).
- **관측 마스크.** 손이 화면 밖일 때 무엇이 빠졌는지를 씬이 안다. 빠진 곳은 Kimodo가 채운다. 생성 모델이 빈 곳을 지어내게 두지 않는다(추론).
- **리그와 원본의 차이를 잰다.** 씬이 3D 리그와 카메라를 함께 가지므로 take에서 리그로의 손실을 숫자로 잴 수 있다. 원본 영상 참조에는 잴 대상이 없다(추론).

## 위험

1. **비교 팔의 라이선스.** SMPL-X 원문은 "non-commercial scientific research"만 허락하고 상업 목적의 학습도 막는다. 상업 제품을 위한 사내 비교가 그 안에 드는지는 사용자 판단이다. 들지 않으면 GVHMR 비교도 하지 않는다.
2. **SOMA 판의 차이.** GEM-X는 `py-soma-x==0.3.3`을, 우리 리그는 Kimodo 1.0.0의 `somaskel77`을 쓴다. 관절 이름, 순서, 영점 자세가 같은지 확인하지 못했다. 관절 수(77, 손 25)는 같다(관찰). 통합 단계 2가 이것을 가른다.
3. **실제 웹캠과의 차이.** GEM-X는 합성 영상 위주로 학습했다. 노트북 웹캠의 낮은 화질, 역광, 가슴 위만 보이는 구도는 공개 평가가 없다(관찰). 대역 영상은 밝은 단색 배경이 많아서 실제보다 쉬울 수 있다(추론).
4. **손.** Body Motion에 손 모션이 없어서 손가락은 프레임마다 읽는다. `exo` 시점에는 평활이 없다(관찰). 손가락이 떨릴 수 있다(추론). EgoHand라는 이름처럼 1인칭 데이터에 치우쳤을 수 있다(추측).
5. **넓은 샷에서의 손.** 머리 116 px의 샷에서 H3가 손가락 움직임을 그리는지는 모른다. 손을 읽는 비용이 넓은 샷에서는 결과에 닿지 않을 수 있다(추측). K1의 high는 손을 잠근다고 적었지만 손가락을 따로 재지는 않았다.
6. **앉은 연기자.** 웹캠 연기자는 앉아서 숙인다. 기준 자세 보정이 없으면 서 있는 배우가 숙인다(추론).
7. **걷는 take.** 씬의 경로와 take의 걸음이 다르면 발이 미끄러진다. 첫 판은 제자리 take만 받는다.
8. **스키마.** 300프레임 상한, `model` 열거, 클립 URI 규칙이 take를 받지 않는다. Take 타입을 맡은 쪽의 일이다.
9. **SMPL-X 리그.** SMPL-X로 바꾼 사진 액터에는 손가락 뼈가 없다. 손가락 연기는 SOMA 리그에만 닿는다.
10. **시계.** 녹화기의 시작 지연만큼 take가 샷과 어긋난다. 통합 단계 6이 잰다.
11. **설치와 메모리.** GEM-X 설치 문서는 Linux 기준이다. WSL로 가면 메모리 상한을 둔다. ComfyUI가 약 40 GB를 잡고 있을 때 다른 큰 작업을 겹치지 않는다.
12. **GPU 다툼.** 녹화 뒤 처리가 H3 큐와 같은 5080을 쓴다. 처리를 랩 서버나 CPU로 보내는 길이 없으면 take 하나를 위해 큐를 멈춰야 한다.
13. **NVIDIA Open Model License의 조건.** 허락이 "revocable"이고, 안전 장치를 우회하면 권리가 끝난다. 우리 쓰임에 해당하는 안전 장치가 무엇인지 확인하지 않았다.

## 확인하지 못한 것

- 모든 후보의 16 GB 카드 VRAM과 속도. GEM-X, SAM 3D Body, HaMeR, WiLoR, WHAM, TRAM, PromptHMR는 문서에 수치가 없다. GVHMR의 0.205초와 Human3R의 15 FPS는 검색 요약으로 읽은 남의 수치다.
- GEM-X를 공개 셋(EMDB, RICH, 3DPW)에서 GVHMR, WHAM, TRAM과 견준 수치. GEM-X의 벤치마크 문서에는 표가 없었다.
- 상체만 보이는 영상에서 어느 후보든 어떻게 동작하는지.
- GEM-X가 Windows에서 깔리는지.
- 검출기 가중치 셋의 라이선스. `yolox_humanart.onnx`(OpenMMLab), `vitpose.pth`(nvidia/GEM-X에 있다), `nvidia/RT-DETR-Hand-Detector-v1`이다.
- GEM-X 가중치에 DINOv3 가중치가 들었는지와 그 조건.
- EgoHand-v1이 신청제인지. GEM-X의 PRETRAINED_MODELS는 접근을 그 저장소가 관리한다고 적고, 모델 카드에는 신청 조건이 없다.
- SOMA-X의 Hugging Face 저장소에 있는 `SMPL/`, `SMPLX/` 폴더가 SMPL에서 나온 데이터인지. GEM-X가 고른 정체 모델(MHR, SOMA)과는 다른 백엔드로 보인다(추론).
- Sapiens2 License와 Kimodo의 NVIDIA R&D Model 원문. 읽지 않았다.
- TRAM, WiLoR 코드의 LICENSE 본문.
- MediaPipe Hand Landmarker 모델 카드의 라이선스.
- GEM-X 출력의 회전 형식. SOMA-X는 축-각이라고 적었고, GEM-X 문서는 형식을 적지 않았다. 통합 단계 1에서 `.pt`를 열어 본다.
