# 사진 월드와 3면 시트로 만든 다섯 클립 (2026-12-21)

교실 대신 사실적인 장소 다섯 곳에서 같은 두 사람이 표정과 몸짓을 연기하는 H3 클립 다섯 개를 만들었다. 장소는 사진 한 장을 MoGe-2로 실제 크기 메시로 바꿔 에디터에 샷의 3D 배경으로 넣었다. 그래서 에디터의 월드 뷰와 H3가 받는 배경판이 같은 사진이다. 두 사람은 Z-Image-Turbo가 만든 가상 인물이고, 사람마다 얼굴 클로즈업, 앞, 뒤를 담은 시트 한 장을 참조로 줬다. 장소마다 시드 0 하나씩이다.

![장소별 1.7, 4.6, 7.5초 생성 프레임과 4.6초 프록시](../../artifacts/realworld/sheet.jpg)

행마다 장소 하나다. 왼쪽 세 열은 생성 클립의 1.7, 4.6, 7.5초이고, 맨 오른쪽 열은 같은 샷의 4.6초 프록시(H3 번들의 `rgb`)다.

## 판정

1. **사진 월드는 월드 뷰와 생성 비디오에 같은 장소를 준다.** 번들의 배경판이 사진과 같다(확인). 다섯 클립 모두 사진의 가구, 창, 벽이 제자리에 있다(관찰).
2. **3면 시트 한 장은 한 사람으로 읽힌다.** 패널이 복제된 사람이 나오지 않았다. 다섯 장소에서 얼굴, 머리, 옷이 같다(관찰). 프록시 몸은 예전 A, B 리그라 옷 색이 다른데도 H3는 시트를 따랐다.
3. **표정과 몸짓이 정해 둔 순서대로 나온다.** 아래 표는 sheet.jpg와 1초 간격 프레임을 보고 적었다(관찰).
4. **피부 미세 질감은 클립까지 오지 않는다.** 시트 원본(1920×1088)에는 주근깨, 모공, 눈가 주름, 수염 결이 보인다. 허리 위 두 사람 샷(1344×768)에서는 얼굴이 약 100 px이라 모공이 남지 않는다(관찰). 질감을 보려면 X2처럼 얼굴 클로즈업 샷이 필요하다(추론).

| 장소 | A (여성) | B (남성) | H3 생성 |
| --- | --- | --- | --- |
| 카페 | 손짓하며 이야기하다 크게 웃음 | 듣다가 놀라 손뼉, 그리고 웃음 | 978초 |
| 사무실 | 팔짱 끼고 찌푸림, 이마를 짚고, 웃음 | 손가락을 세며 설명, 손바닥을 펴고 으쓱, 미소 | 923초 |
| 공원 | 턱을 괴고 생각, 손가락을 들고, 열심히 설명 | 듣다가 미소 | 918초 |
| 거리 | 두 손을 볼에 대고 놀람, 손을 흔들고 웃음 | 두 팔을 넓게 벌림, 가리키며 웃음 | 928초 |
| 서점 | 궁금해하다 입을 가리고 웃음 | 책을 보여 주고 귓속말, 미소 | 918초 |

생성 시간은 측정값이다(RTX 5080 16 GB, 192프레임 24 fps). GPU 최대 사용량은 다섯 클립 모두 15.5 GB였다.

## 어떻게 만들었나

### 사람

Z-Image-Turbo에 "한 실존 인물의 사진 캐릭터 레퍼런스 시트" 프롬프트를 줘서, 얼굴 클로즈업, 앞모습 전신, 뒷모습 전신을 한 장(1920×1088)에 그렸다. 피부 묘사(모공, 주근깨, 잔주름, 화장 없음)를 프롬프트에 적었다. 사람마다 시드 두 개를 만들어 하나씩 골랐다([sheet-a.png](../../artifacts/realworld/people/sheet-a.png), [sheet-b.png](../../artifacts/realworld/people/sheet-b.png)). 프롬프트와 시드는 [prompts.json](../../artifacts/realworld/prompts.json)에 있다.

H3 캐스트의 설명문 끝에 "seen in a three-view reference sheet (face close-up, front, back)"을 붙였다([h3/cast-*.json](../../artifacts/realworld/h3/)).

### 월드

[world_mesh.py](../../artifacts/realworld/world_mesh.py)가 사진 한 장을 에디터가 가져올 수 있는 GLB로 바꾼다. WSL의 Pixal3D 환경(MoGe-2가 있다)에서 돈다.

1. MoGe-2가 사진의 실제 크기 점 지도와 화각을 읽는다.
2. 사진 아래쪽 38%에서 RANSAC으로 바닥 평면을 찾고 SVD로 다듬는다. 바닥을 y = 0에 둔다.
3. 카메라를 (0, h, 2.2)에 두고 −Z를 보게 한다. h는 MoGe가 본 카메라 높이를 1.35–1.65 m로 자른 값이고, 점 전체를 같은 비율로 키우거나 줄인다.
4. 하늘처럼 MoGe가 버린 픽셀은 50 m 뒤 먼 면으로 보낸다.
5. 사진을 텍스처로 쓰는 조명 없는(unlit) 양면 격자 메시 하나로 쓴다. 정점 약 46만, 삼각형 약 91만, 파일 약 20 MB다. 조명이 없으니 에디터가 그린 방이 곧 사진이다.

이 GLB를 샷 편집 서랍의 "3D 배경 가져오기"로 넣고 H3 번들을 내보냈다. 이 과정을 사용자처럼 누르는 스크립트가 [export-worlds.mjs](../../artifacts/realworld/export-worlds.mjs)다. 공유 4180 검증 서버는 다른 세션 것이어서, 같은 스크립트를 상태 폴더만 따로 두고 4181에서 돌렸다.

| 장소 | MoGe 화각 | MoGe 카메라 높이 | 배율 | 옆으로 돌릴 여유 |
| --- | --- | --- | --- | --- |
| 카페 | 75.2° | 1.23 m | 1.10 | ±4.8° |
| 사무실 | 85.2° | 1.32 m | 1.02 | ±9.9° |
| 공원 | 74.4° | 1.62 m | 1.00 | ±4.5° |
| 거리 | 80.2° | 1.73 m | 0.95 | ±7.3° |
| 서점 | 79.2° | 1.27 m | 1.06 | ±6.9° |

"옆으로 돌릴 여유"는 (MoGe 화각 − 샷 화각 65.5°) / 2다. 카메라가 제자리에서 이보다 더 돌면 화면 가장자리가 사진 밖으로 나간다(계산).

월드를 고르며 알게 된 것:

- **화각은 MoGe에 맡긴다.** Z-Image는 사진을 화각 74–89°로 그린다. 처음에 MoGe를 샷 화각 65.5°에 맞춰 강제했더니 기하가 휘어 카메라 높이가 1.78–2.67 m로 나왔다. 화각을 풀자 1.2–1.7 m가 됐다.
- **거실은 서점으로 바꿨다.** 거실 사진 여섯 장 모두 카메라 높이가 0.7–1.0 m였다. 이 높이에서는 서 있는 두 사람을 가슴 위로 잡을 수 없다.
- **"No people"이 가끔 무시된다.** 거리 한 장과 사무실 한 장에 남자가 있어서 버렸다. 쓰기 전에 사진을 봐야 한다.
- **SVD는 `full_matrices=False`로 부른다.** 바닥 점 약 6만 개에 전체 행렬을 만들면 WSL이 31.6 GB를 쓰다 죽는다.

### 샷

[evalShots.ts](../../apps/editor/src/domain/sceneAuthoring/evalShots.ts)에 `eval-rw-{cafe,office,park,street,bookstore}` 변형 다섯 개를 더했다.

- 두 사람이 1 m 떨어져 서로 23° 돌아선다(`TWO_SHOT`).
- 카메라는 8초 동안 2.2 m에서 1.8 m로 밀어 들어간다(`pushIn`). 높이와 내려다보는 각은 장소의 사진에 맞췄다. 허벅지 위에서 시작해 허리 위로 끝난다.
- 모션은 Kimodo로 새로 만든 10개다(`apps/editor/public/motions/eval-rw-*.json`). 사람마다 세 동작을 이어 붙였고, 동작 문장은 `EVAL_MOTIONS`의 `rw*` 항목에 있다.
- 표정은 A와 B의 얼굴 트랙(미소, 웃음, 놀람, 찌푸림)이다. H3 프롬프트에 시간이 붙은 문장으로 들어간다.
- 변형이 배치(`placement`), A의 모션(`motions.a`), B의 얼굴(`faceB`)을 따로 받게 했다. `EVAL_SHOTS`는 프로토콜 샷 다섯 개 그대로다(테스트가 확인한다).

### 생성

레시피는 생성 기본값 R2g5pf(깊이 1.0 + 회색 프록시 0.5 + 0프레임 배경판 + `--facing`)에 캐스트만 시트로 바꿨다([h3/queue-*.json](../../artifacts/realworld/h3/)).

```text
# WSL, Pixal3D 환경
python artifacts/realworld/world_mesh.py artifacts/realworld/worlds/cafe.png .local/realworld/meshes --camera-z 2.2
# 에디터에서 GLB를 넣고 번들을 내보낸다
VERIFY_EDITOR_GPU=1 node .claude/skills/verify-editor/scripts/drive.mjs journey artifacts/realworld/export-worlds.mjs --feature realworld
# H3
<comfy venv python> -u apps/editor/scripts/h3_queue.py generate artifacts/realworld/h3/queue-cafe.json \
  --bundles <번들 폴더> --runs <출력 폴더> --comfy-dir .local/comfyui/ComfyUI
```

## 열린 질문: 옆에서 봐도 월드가 유지되나

> 답(2026-12-25): 사진 하나로는 유지되지 않는다. ±30° 돌면 화면의 16–37%가 깨진다. 옆에서도 버티게 키운 월드는 [2026-12-25-persistent-world.md](2026-12-25-persistent-world.md)에 있다.

이번 카메라는 사진의 시선 방향으로 0.4 m만 앞으로 갔다. 이 움직임에서는 사진에 없는 곳이 드러나지 않는다. 옆으로 크게 움직이는 카메라에서는 아래 세 가지가 문제가 될 것이다.

- **사진 밖.** 위 표의 여유(±4.5–9.9°)보다 카메라가 더 돌면 사진 바깥이 비어 보인다(계산).
- **가려졌던 곳.** MoGe는 사진에 보이는 면만 준다. 카메라가 옆으로 가면 앞 물체 뒤에 숨었던 곳이 드러나는데, 그곳에는 정보가 없다. world_mesh.py는 구멍 대신 깊이 경계를 가로지르는 삼각형을 남기므로, 그 자리는 늘어난 줄무늬로 보일 것이다(구성에서 추론, 렌더로 확인하지 않음).
- **물체의 뒷면.** 사진이 보지 않은 면은 메시에 없다.

다음 확인: 각 GLB를 두 사람 중심을 축으로 ±15°, ±30° 돌린 카메라와 옆으로 0.5 m, 1 m 옮긴 카메라에서 렌더해, 어디서부터 깨지는지 잰다. 넓은 움직임이 필요하면 좌우 시점 사진을 더 만들어 합치거나, 드러난 곳을 채우거나, 여러 시점을 내는 월드 생성기를 쓰는 길이 있다(제안).

## 한계

- 장소마다 시드 0 하나다.
- 서점의 A가 4.6초 무렵 시트에 없는 안경을 잠깐 쓴다. 7.5초에는 없다.
- 서점의 B가 든 책은 프록시에 없다. 모션 문장("holding an open book")에서 온 것으로 본다(추론).
- 거리 차양의 "CAPE BARE"는 원본 사진에서부터 깨진 글자다.
- 프록시 몸은 예전 A, B 리그다. 새 두 사람의 체형에 맞춘 프록시는 없다.

## 파일

- [artifacts/realworld/sheet.jpg](../../artifacts/realworld/sheet.jpg): 위 비교 시트.
- [artifacts/realworld/people/](../../artifacts/realworld/people/): 두 사람의 3면 시트.
- [artifacts/realworld/worlds/](../../artifacts/realworld/worlds/): 월드 사진 다섯 장.
- [artifacts/realworld/prompts.json](../../artifacts/realworld/prompts.json): 위 일곱 장의 Z-Image 프롬프트, 크기, 시드.
- [artifacts/realworld/world_mesh.py](../../artifacts/realworld/world_mesh.py): 사진에서 월드 GLB.
- [artifacts/realworld/export-worlds.mjs](../../artifacts/realworld/export-worlds.mjs): GLB를 넣고 번들을 내보내는 에디터 여정.
- [artifacts/realworld/h3/](../../artifacts/realworld/h3/): 장소별 H3 캐스트와 큐.
- 생성 클립 다섯 개, 이어 붙인 영상(`realworld-5-clips.mp4`), GLB, 번들(장소당 1.6–2.1 GB)은 올리지 않았다. 로컬 `.local/realworld/`에 있다.
