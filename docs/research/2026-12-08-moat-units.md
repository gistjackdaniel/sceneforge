# 해자 단위 E1, N1, X1, C1 (2026-12-08)

[해자 점검](2026-12-07-moat-coverage.md)의 남은 단위 중 E1, N1, X1, C1을 진행한 기록이다. 정의는 [계획의 해자에 맞춘 단위](2026-12-02-h3-adapter-plan.md#해자에-맞춘-단위-2026-12-07)에 있다. 장비는 RTX 5080 16GB다. 생성 설정은 12-03의 R3s1과 같다. ComfyUI `2d06125c9`, int8 트렁크, 어텐션 pytorch, PDD 8스텝, 제어 `depth` 1.0과 `pose_visible` 0.7, 참조 영상 없음, 시드 0이다.

랩에서 볼 결과물은 [artifacts/moat-units/](../../artifacts/moat-units/)에 있다. 단위마다 폴더가 있고, 생성 클립은 반 크기로 나란히 놓은 `compare-*.mp4`로 넣었다. 조건 번들(7.9 GB)은 넣지 않았다. 같은 코드에서 다시 수출하면 [bundles-n1.sha256](../../artifacts/moat-units/bundles-n1.sha256)과 견줄 수 있다.

## 판정

- E1 수정 보존. 동작 변경과 물체 삭제는 마스크 재생성과 합성으로 된다. 마스크 밖은 다시 인코딩한 손실 크기다. 전체 재생성은 열 배 넘게 바뀐다(측정). 물체 추가는 마스크 재생성으로 되지 않고 전체 재생성을 마스크로 붙여야 된다(측정, 관찰). 물체는 프롬프트에 이름이 있어야 그려진다(측정).
- N1 정지. 번들의 정지는 49–74%에서 0–1%로 내려갔다(측정). 생성 클립의 포즈 수치는 나아지지 않았다(측정, 시드 하나). `eval-h-cross` B의 걷는 구간 발 미끄러짐(0.571 m/s)이 남았다.
- X1 표정. 트랙, 녹화, 재생, 수출, 매니페스트, 프롬프트는 돈다(측정). 텍스트도 얼굴 점도 생성한 얼굴을 트랙의 시각에 움직이지 못했다(측정, 시드 하나). 머리가 116 px라 작고, 미소 구간이 손 흔들기와 겹친 설계 실수가 있다.
- C1 휴대폰 take. 하지 않았다. 사람이 찍어야 한다. 찍는 절차는 [C1](#c1-휴대폰-take)에 있다.

모두 R3s1 시드 0, 한 번씩이다.

## 한 일

| 단위 | 한 일 | 상태 |
| --- | --- | --- |
| N1 | 평가 샷의 Kimodo 클립을 8초로 다시 만들었다. 정지 비율, 접지 중 발 속도, 저크를 재는 도구를 만들었다. | 정지는 없앴다. 걷는 구간의 발 미끄러짐이 남았다. |
| E1 | 마스크를 만들고, 마스크 안만 다시 생성하고, 합성하고, 국소성을 재는 도구를 만들었다. 편집 셋 셋을 샷으로 만들었다. 프롬프트가 장면의 물체를 이름으로 부르게 했다. | 동작 변경과 삭제는 된다. 추가는 전체 재생성을 붙여야 된다. |
| X1 | 샷에 표정 트랙을 더했다. 재생, 조건 수출, 매니페스트, 프롬프트가 그것을 읽는다. 웹캠 표정을 트랙으로 녹화하는 버튼을 더했다. 표정 시각을 재는 도구를 만들었다. | 경로는 돈다. 생성기가 따르지 않는다. |
| C1 | 하지 않았다. 사람이 휴대폰을 들고 찍어야 한다. | [C1](#c1-휴대폰-take) |

## N1. 정지를 없앤다

12-04에 잰 정지의 원인은 클립 길이였다. 평가 샷은 8초인데 클립은 2–4초였고, 클립이 끝나면 마지막 포즈를 유지했다. 클립을 8초로 다시 만들었다. 각 클립은 원래 동작을 원래 시각에 두고 그 앞뒤를 대기 동작으로 채운다. Kimodo의 구간 프롬프트로 이어 붙였다.

| 클립 | 구간 (30 fps 프레임) | 쓰는 샷 |
| --- | --- | --- |
| `eval-wave` | 손 흔들기 120, 대기 120 | 다섯 샷의 A, `eval-p-occlude`의 B |
| `eval-bow` | 인사 120, 대기 120 | `eval-e-cross`의 B |
| `eval-bow-after-15f` | 대기 15, 인사 120, 대기 105 | `eval-p-occlude`의 A |
| `eval-bow-after-30f` | 대기 30, 인사 120, 대기 90 | `eval-both-orbit`, `eval-e-move`의 B |
| `eval-walk-after-60f` | 대기 60, 걷기 60, 대기 120 | `eval-h-cross`의 B |

- 대기 프롬프트는 "A person stands relaxed in place, breathing naturally, shifting their weight from one foot to the other and glancing around."이다.
- 걷기에는 예전 클립의 도착점을 웨이포인트로 줬다. 그래서 B는 여전히 A 뒤에 선다. 클립은 119프레임에 (-0.39, 2.45)에 닿는다. 목표는 (-0.40, 2.49)다(측정).
- 클립은 시작 프레임이 모두 0이다. 예전에는 B가 걷기 전 2초 동안 서 있었다.

[motion_naturalness.py](../../apps/editor/scripts/motion_naturalness.py)로 번들을 쟀다. 매니페스트의 몸 18점을 쓴다.

| 샷 | 배우 | 정지 전 → 후 | 접지 중 발 속도 m/s 전 → 후 | 저크 m/s³ 전 → 후 |
| --- | --- | --- | --- | --- |
| `eval-h-cross` | A | 50% → 0% | 0.007 → 0.012 | 9.9 → 14.5 |
| `eval-h-cross` | B | 74% → 0% | 0.000 → 0.149 | 49.8 → 27.1 |
| `eval-p-occlude` | A | 49% → 1% | 0.012 → 0.012 | 16.9 → 7.8 |
| `eval-p-occlude` | B | 50% → 0% | 0.008 → 0.013 | 9.8 → 14.4 |
| `eval-both-orbit` | A | 50% → 0% | 0.007 → 0.012 | 9.9 → 14.5 |
| `eval-both-orbit` | B | 49% → 1% | 0.013 → 0.010 | 19.1 → 7.3 |
| `eval-e-move` | A | 50% → 0% | 0.007 → 0.012 | 9.9 → 14.5 |
| `eval-e-move` | B | 49% → 1% | 0.013 → 0.010 | 19.1 → 7.3 |
| `eval-e-cross` | A | 50% → 0% | 0.007 → 0.012 | 9.9 → 14.5 |
| `eval-e-cross` | B | 50% → 0% | 0.007 → 0.011 | 4.4 → 7.5 |

- 정지는 49–74%에서 0–1%로 내려갔다(측정).
- `eval-h-cross`의 B는 걷는 동안 발이 미끄러진다. 구간별로 나누면 대기 0.013, 걷기 0.571, 대기 0.066 m/s다(측정). 2초에 2.45 m를 걸으라는 웨이포인트와, 꺼 둔 Kimodo 후처리(발 고정)가 원인으로 보인다(추론). 걷기 구간을 늘리거나 후처리를 켜서 다시 만들 일이 남았다.
- 예전 B의 0.000은 좋은 값이 아니다. 걷기가 끝난 뒤 B의 발목은 선 자세의 높이보다 2.5 cm 넘게 떠 있어서 접지로 세지지 않았다(측정).
- 저크는 움직임이 많을수록 커진다. 정지가 사라진 A는 9.9에서 14.5로 올랐다. 이 수치는 같은 동작끼리만 견준다. 자연스러움의 점수로 읽지 않는다.
- 사람 검토용 영상은 [preview-h-cross-before-after.mp4](../../artifacts/moat-units/n1/preview-h-cross-before-after.mp4)와 [preview-e-move-before-after.mp4](../../artifacts/moat-units/n1/preview-e-move-before-after.mp4)다. 예전 번들과 새 번들의 미리보기 렌더를 나란히 놓았다.

### 생성한 클립

`eval-h-cross`를 새 번들로 R3s1 시드 0에 생성했다. 12-03의 R3s1(예전 번들)과 포즈 수치를 견줬다. 측정기는 A5와 같은 rtmlib Wholebody다.

| | 몸 PCK | 손 PCK | 지연 중앙값 | B 몸 PCK | B 지연 (상관) |
| --- | --- | --- | --- | --- | --- |
| 예전 번들의 바닥 | 0.973 | 0.933 | 0 | | |
| 새 번들의 바닥 | 0.979 | 0.937 | 0 | | |
| 예전 번들 R3s1 | 0.862 | 0.754 | 6 | 0.564 | -12 (0.20) |
| 새 번들 R3s1 | 0.825 | 0.709 | 4 | 0.465 | -7 (0.40) |

- 새 번들이 포즈 수치를 올리지 않았다. B의 PCK는 내려갔고 지연의 상관은 올랐다(측정). 시드 하나라 이 차를 N1의 효과로 읽지 않는다. A는 두 클립 모두 0.99 이상이다.
- B의 앞뒤 일치는 0이다. 정답은 샷 내내 등을 보이는데 클립은 얼굴을 그린다(측정). A5에서 본 앞뒤 실패이고 N1과 무관하다.
- 두 클립의 프레임은 같은 자리에서 같은 동작을 한다(관찰, [n1-h-cross-clips.jpg](../../artifacts/moat-units/n1/n1-h-cross-clips.jpg)).
- 생성 클립의 정지는 수치로 가르지 못했다. 검출한 2D 관절의 속도를 2초 창마다 쟀다([clip_motion.py](../../artifacts/moat-units/n1/clip_motion.py), 버린 코드). 예전 번들에서 멈춘 A의 투영 관절도 초당 몸 높이의 0.068만큼 움직인다. 카메라가 움직여서다. 겹치는 구간의 B는 검출 속도(0.35–0.85)가 정답(0.01–0.11)보다 몇 배 크다. 가림과 짝짓기의 잡음이다(측정). 그래서 사람 검토용 영상을 남긴다. [clip-h-cross-old-vs-n1.mp4](../../artifacts/moat-units/n1/clip-h-cross-old-vs-n1.mp4)이고, 왼쪽이 예전 번들, 오른쪽이 새 번들이다.

생성 전 검사는 `motion_naturalness.py --max-still 0.2`다. 배우 하나라도 정지 비율이 20%를 넘으면 1로 끝난다. 20%는 제안이다. 예전 번들(49–74%)과 새 번들(0–1%) 사이에 있다.

## E1. 수정 보존

[edit_locality.py](../../apps/editor/scripts/edit_locality.py)가 세 단계를 맡는다.

- `mask`: 편집 전후 번들의 `instance`에서 편집한 개체의 픽셀을 합치고 8픽셀 넓힌다. 더하거나 지운 물체는 한쪽 번들에만 있다.
- `composite`: 마스크 밖은 앵커, 안은 다시 생성한 클립이다.
- `measure`: 프로토콜 §6의 `lpips_out`, 마스크 밖 평균 절대 차, 누출 비율, 마스크 안의 두 차다.

`run_h3_ref2va.py --edit ANCHOR MASK`는 첫 제어 노드(`depth`)의 `mask`와 `source_video`에 마스크와 앵커를 준다. 흰색이 다시 생성할 영역이다. 노드 설명과 같다.

### 빈 편집 프로브

입력을 바꾸지 않고 A의 영역만 마스크로 다시 생성했다. 앵커는 12-03의 `eval-h-cross` R3s1 시드 0이다. 마스크는 화면의 7.7%다.

| 클립 | `lpips_out` | 마스크 밖 누출 | 마스크 밖 평균 차 |
| --- | --- | --- | --- |
| 마스크 재생성 그대로 | 0.109 | 38.6% | 6.9 |
| 합성 뒤 | 0.016 | 0.03% | 1.39 |
| 앵커를 다시 인코딩만 한 것 | | 0.02% | 1.39 |

- Union 2.0의 마스크 입력은 ref2va 본체와 PDD 8스텝에서 돈다. 1018초, 최대 15.5 GB다(측정). 마스크가 없는 R3s1(958–973초)과 비슷하다.
- 마스크를 줘도 본체는 마스크 밖을 그대로 두지 않는다. 책상과 의자의 세부가 바뀐다(관찰). 11-29 VACE의 전체 재생성(0.122, 62.7%)과 같은 크기다. 마스크 입력만으로는 보존되지 않는다.
- 합성하면 마스크 밖은 앵커와 같다. 남은 1.39는 libx264 crf 12로 다시 인코딩한 손실이다. 앵커를 그대로 다시 인코딩해도 1.39다(측정). 메모리 안에서 합성하면 0이다.
- 마스크 경계의 이음매는 절반 크기 시트에서 보이지 않았다(관찰, [sheet-E1null-A.jpg](../../artifacts/moat-units/e1/sheets/sheet-E1null-A.jpg), [compare-null-probe.mp4](../../artifacts/moat-units/e1/compare-null-probe.mp4)). 머리카락과 그림자의 경계는 아직 보지 않았다.

### 편집 셋

`eval-e-move`의 N1 번들이 기준이다. 편집은 하나씩만 바꾼 샷 변형이다([evalShots.ts](../../apps/editor/src/domain/sceneAuthoring/evalShots.ts)의 `EVAL_VARIANTS`).

| 편집 | 편집 전 | 편집 후 | 마스크 |
| --- | --- | --- | --- |
| 동작 변경 | `eval-e-move` (B 인사) | `eval-e1-wave` (B 손 흔들기) | B 전후 |
| 물체 추가 | `eval-e-move` | `eval-e1-box` (앞쪽 상자 0.5 m) | 상자 |
| 물체 삭제 | 상자를 그린 `eval-e1-box` 클립 | `eval-e-move` | 상자 |

동작 변경의 앵커는 `eval-e-move`의 N1 번들로 만든 R3s1 시드 0 클립이다. 세 팔을 같은 마스크로 앵커와 견줬다. 대조는 마스크 없이 편집 후 번들로 전체를 다시 생성한 클립이다.

| 편집 | 팔 | `lpips_out` | 마스크 밖 누출 | 마스크 밖 평균 차 | 마스크 안 LPIPS |
| --- | --- | --- | --- | --- | --- |
| 동작 변경 (마스크 8.0%) | 마스크 재생성 그대로 | 0.114 | 39.8% | 6.8 | 0.323 |
| | 합성 | 0.020 | 0.03% | 1.33 | 0.322 |
| | 전체 재생성 (대조) | 0.204 | 51.1% | 12.8 | 0.326 |

- 동작 변경은 된다. 합성의 마스크 밖은 앵커와 같다. 남은 1.33은 다시 인코딩한 손실(1.39)과 같은 크기다. 전체 재생성은 마스크 밖이 열 배 더 바뀐다(측정).
- 마스크 안은 편집이 일어났다. 앵커의 B는 1–5초에 인사한다. 합성의 B는 1.2초에 오른손을 들고 2.5–3.8초에 곧게 서 있다. 얼굴과 옷은 앵커의 B와 같다. 마스크 밖의 창과 칠판은 앵커 그대로이고, 전체 재생성에서는 창틀과 칠판 모서리가 바뀌었다(관찰, [sheet-e1-wave.jpg](../../artifacts/moat-units/e1/sheets/sheet-e1-wave.jpg), [compare-action-change.mp4](../../artifacts/moat-units/e1/compare-action-change.mp4)).
- 경계에 이음매는 보이지 않았다(관찰). B 뒤의 칠판은 마스크 안팎이 같은 색이다.

물체 추가와 삭제는 상자가 그려져야 잴 수 있다. 처음 돌린 추가에서는 상자가 어디에도 없었다. 마스크 재생성에도, 마스크 없는 전체 재생성에도 없었다(관찰). 깊이 제어는 상자의 모양만 주고 그것이 무엇인지는 주지 않는다. 그래서 [h3_prompt.py](../../apps/editor/scripts/h3_prompt.py)가 장면의 물체마다 "A box stands in `<Subject 3>` and does not move." 같은 문장을 넣게 했다. 이름은 샷의 subject에서 온다. 그 뒤로 전체 재생성은 상자를 그린다. 투명한 플라스틱 통처럼 보인다(관찰).

물체 추가의 앵커는 위와 같은 `eval-e-move` 클립이다. 마스크 안 LPIPS가 편집이 일어났는지 가른다. 상자가 없으면 0.18–0.21, 있으면 0.33–0.37이다.

| 팔 | 마스크 | `lpips_out` | 마스크 밖 누출 | 마스크 밖 평균 차 | 마스크 안 LPIPS | 상자 (관찰) |
| --- | --- | --- | --- | --- | --- | --- |
| 마스크 재생성 그대로, 물체 문장 없음 | 1.5% | 0.105 | 37.4% | 6.6 | 0.206 | 없음 |
| 마스크 재생성 그대로 | 1.5% | 0.105 | 37.1% | 6.6 | 0.206 | 없음 |
| 합성 | 1.5% | 0.011 | 0.02% | 1.35 | 0.209 | 없음 |
| 마스크를 32 px 넓힌 합성 | 2.7% | 0.011 | 0.02% | 1.34 | 0.185 | 없음 |
| 전체 재생성, 물체 문장 없음 (대조) | 1.5% | 0.199 | 50.7% | 15.9 | 0.182 | 없음 |
| 전체 재생성 (대조) | 1.5% | 0.115 | 30.9% | 7.2 | 0.374 | 있음 |
| 전체 재생성의 마스크 안을 앵커에 붙인 것 | 2.7% | 0.011 | 0.02% | 1.34 | 0.338 | 있음 |

물체 삭제의 앵커는 상자를 그린 전체 재생성이다. 편집 후 번들은 `eval-e-move`이고, 마스크는 상자다.

| 팔 | `lpips_out` | 마스크 밖 누출 | 마스크 밖 평균 차 | 마스크 안 LPIPS | 상자 (관찰) |
| --- | --- | --- | --- | --- | --- |
| 마스크 재생성 그대로 | 0.107 | 37.1% | 6.7 | 0.345 | 없음 |
| 합성 | 0.011 | 0.02% | 1.35 | 0.329 | 없음 |

- 삭제는 된다. 합성에서 상자가 사라지고 그 자리를 바닥 결이 채운다. 마스크 밖은 다시 인코딩한 손실과 같다(측정). 이음매는 보이지 않았다(관찰, [sheet-e1-remove-c.jpg](../../artifacts/moat-units/e1/sheets/sheet-e1-remove-c.jpg), [compare-object-remove.mp4](../../artifacts/moat-units/e1/compare-object-remove.mp4)). 처음 돌린 삭제(`composite-e1-remove.mp4`)는 상자가 없는 클립을 앵커로 썼으므로 버린다.
- 마스크 재생성은 상자를 더하지 못한다. 마스크를 32 px 넓혀도 같다(측정, [sheet-e1-box-g32.jpg](../../artifacts/moat-units/e1/sheets/sheet-e1-box-g32.jpg), [compare-object-add.mp4](../../artifacts/moat-units/e1/compare-object-add.mp4)). 물체 문장이 있든 없든 마스크 재생성의 수치는 같다. 노드(`MiniMaxH3FunControlPatch`)는 마스크 안의 원본을 지우고 밖만 준다(코드를 읽음). 주변에서 바닥을 이어 그리는 쪽이 깊이와 문장을 이기는 것으로 보인다(추론). 삭제가 되는 것과 같은 성질이다.
- 전체 재생성의 마스크 안을 앵커에 붙이면 상자가 들어가고 마스크 밖은 앵커와 같다(측정). 이음매는 보이지 않았다. 마스크가 A의 신발을 가로지르지만 두 클립의 신발이 같은 자리라 겹쳐 보이지 않는다(관찰, [sheet-e1-box-paste-g32.jpg](../../artifacts/moat-units/e1/sheets/sheet-e1-box-paste-g32.jpg)). 깊이 제어가 두 생성을 같은 자리에 맞춘 덕으로 보인다(추론). 시드 하나, 평평한 바닥 위의 결과다.
- 같은 붙이기를 동작 변경에 쓰면 이음매가 보인다. B의 윤곽을 따라 어두운 테두리가 생기고, 팔을 든 프레임에서는 창 자리에 칠판이 비친다. 마스크 재생성의 합성에는 없다(관찰, [sheet-e1-wave-paste.jpg](../../artifacts/moat-units/e1/sheets/sheet-e1-wave-paste.jpg)). 수치는 둘 다 바닥이다(`lpips_out` 0.020). 지금의 국소성 수치는 이음매를 재지 못한다.

E1의 판정은 편집의 종류마다 길이 다르다는 것이다. 동작 변경과 물체 삭제는 마스크 재생성과 합성으로 된다. 물체 추가는 전체 재생성을 마스크로 붙여야 된다(측정, 시드 하나). 마스크와 물체 이름은 모두 샷 상태에서 나온다. 편집 전후 번들의 `instance`가 마스크를, subject의 이름이 문장을 준다. 생성된 영상만 가진 도구는 어느 픽셀이 상자인지 모른다.

남은 일은 이렇다(제안).

- 붙인 경계를 고르게 하는 두 번째 패스. 붙인 클립을 원본으로, 경계를 따라 띠 모양 마스크로 다시 생성한다. 마스크 안을 주변에서 잇는 성질이 여기서는 이음매를 지운다.
- 경계 띠의 차를 재는 수치. 지금은 시트를 눈으로 봐야 이음매를 안다.
- 배우가 마스크를 크게 지나가는 추가 편집. 그 배우가 안팎에서 갈라질 수 있다(추측).

## X1. 표정 경로

- 샷의 사람 subject에 `face` 트랙을 더했다([faceTrack.ts](../../apps/editor/src/domain/performance/faceTrack.ts)). 샷 시계 위의 ARKit 블렌드셰이프 값이다.
- 뷰포트 재생과 조건 수출이 트랙을 배우의 morph target에 적용한다. 웹캠을 켜면 그 배우는 웹캠이 이긴다.
- 매니페스트의 `cameras[].people[].face`가 프레임마다 그 값을 싣는다. `scene.json`에도 트랙이 들어 있다.
- 프롬프트는 트랙에서 미소, 찡그림, 놀람, 눈 감기 구간을 읽어 "From 1.5 s to 3.5 s, `<Subject 1>` smiles." 같은 문장을 넣는다. 포즈 제어가 있어도 넣는다. 포즈 영상에 얼굴이 없기 때문이다.
- 샷 편집의 "표정 녹화" 버튼은 웹캠 표정을 재생 한 바퀴 동안 프레임마다 트랙에 쓴다. 가짜 웹캠(웃는 인물 사진)으로 실제 에디터를 몰았다. 저장된 트랙은 16 fps, 127샘플, 51채널, `mouthSmileLeft` 평균 0.95이고, 새로고침 뒤에도 남는다. 8.7초 동안 7.9초가 녹화됐다. SwiftShader에서 멈춤 클릭이 늦게 닿은 만큼이다(측정, [verify-face-record/](../../artifacts/moat-units/x1/verify-face-record/)). 가짜 웹캠의 인물 사진은 공개 저장소라 스크린샷에서 가렸다.

평가용 트랙은 손으로 지은 대역이다. `eval-x1-face`는 `eval-e-move`에서 A만 1.5–3.5초에 웃고 5–6.5초에 놀란다.

[expression_timing.py](../../apps/editor/scripts/expression_timing.py)가 클립의 표정 시각을 잰다. 번들의 머리 관절로 머리를 잘라 256 px로 키우고, MediaPipe 얼굴 랜드마커가 블렌드셰이프를 읽는다. 정답 트랙과의 상관, 가장 잘 맞는 지연, 정답 구간 안팎의 차를 낸다. 랜드마커는 [expression_landmarker.mjs](../../apps/editor/scripts/expression_landmarker.mjs)가 Chrome에서 돌린다. 파이썬 MediaPipe는 Windows 응용 프로그램 제어가 DLL을 막아서 쓰지 못했다(WinError 4551, 두 번).

바닥은 번들의 미리보기 렌더다. 도구가 렌더된 표정을 어디까지 읽는지다.

| 표정 | 얼굴을 찾은 프레임 | 상관 | 지연 | 구간 안팎 차 |
| --- | --- | --- | --- | --- |
| 미소 | 192/192 | 0.79 | -0.04 s | +0.47 |
| 놀람 | 192/192 | 0.20 | 0.04 s | +0.01 |

- 미소는 읽힌다. 놀람은 미리보기에서도 거의 읽히지 않는다. 이 배우의 놀람 morph(입 벌림 0.6, 눈썹 올림)는 렌더에서 입을 내민 모양으로 보인다(관찰). 그래서 X1의 판정은 미소로만 한다.

### 생성한 클립

세 팔을 R3s1 시드 0으로 생성했다. 정답은 모두 `eval-x1-face`의 트랙이다.

- 대조: `eval-e-move`. 같은 동작, 같은 카메라이고 표정을 주지 않는다.
- 텍스트: `eval-x1-face`. 프롬프트가 "From 1.6 s to 3.4 s, `<Subject 1>` smiles."와 "From 5.2 s to 6.4 s, `<Subject 1>` looks surprised, brows raised and mouth open."을 싣는다.
- 얼굴 점: 미리보기 렌더에서 MediaPipe가 찾은 랜드마크 중 iBUG 68점을 `pose_visible`에 2 px 흰 점으로 그렸다. `scene.json`에서 트랙을 뺐으므로 프롬프트에 표정 문장이 없다. 프로토타입이고 번들 수출에는 넣지 않았다([face_points.py](../../artifacts/moat-units/x1/face_points.py), 버린 코드).

| 팔 | 얼굴을 찾은 프레임 | 미소 상관 | 미소 구간 안팎 차 | 놀람 상관 | 놀람 구간 안팎 차 |
| --- | --- | --- | --- | --- | --- |
| 바닥 (미리보기) | 192/192 | 0.79 | +0.47 | 0.20 | +0.01 |
| 대조 | 192/192 | -0.44 | -0.24 | 0.14 | +0.03 |
| 텍스트 | 192/192 | -0.38 | -0.20 | 0.49 | +0.07 |
| 얼굴 점 | 192/192 | -0.29 | -0.15 | 0.14 | +0.02 |

- 두 경로 모두 생성한 얼굴을 트랙의 시각에 움직이지 못했다(측정). 두 팔의 안팎 차가 대조와 0.1 안쪽이다. 시드 하나의 잡음보다 크다고 말할 근거가 없다.
- 세 팔 모두 미소의 안팎 차가 음수다. 미소 구간(1.5–3.5초)이 A의 손 흔들기(0–4초)와 겹치고, 그동안 A의 얼굴은 작고 뭉개져 검출기가 미소를 덜 읽는다(관찰, [x1-faces-all-arms.png](../../artifacts/moat-units/x1/x1-faces-all-arms.png), [compare-x1-face.mp4](../../artifacts/moat-units/x1/compare-x1-face.mp4)). 평가 변형의 설계 실수다. 표정 구간은 몸동작이 없는 구간에 둬야 한다.
- 놀람 구간(5–6.5초)은 대기 중이라 얼굴이 깨끗하다. 5.75초에 대조는 웃고(0.60), 텍스트도 웃는다(0.78). 얼굴 점은 무표정이다(0.18). 미리보기의 그 시각 얼굴(입을 내민 모양)을 따른 것으로 보인다(관찰 한 프레임, 추론). 놀람은 어느 팔에서도 나오지 않았다.
- 생성한 A는 거의 내내 웃는다. 참조 사진의 A가 옅게 웃고, 프롬프트가 "warmly waves"라고 한다(관찰). 참조 사진이 기본 표정을 정하는 것으로 보인다(추측).
- 이 카메라에서 A의 머리 상자는 116 px다(측정). 1344×768 화면에서 얼굴의 세부를 싣기에 작다.

판정은 이렇다. 표정의 경로(트랙, 녹화, 재생, 수출, 매니페스트, 프롬프트)는 돈다(측정). 생성기가 그 표정을 이 샷 크기에서 따르지 않는다(측정, 시드 하나). 다음 시험은 얼굴이 250 px 넘는 가까운 샷, 몸동작이 없는 표정 구간, 무표정 참조 사진이다(제안).

## C1. 휴대폰 take

하지 않았다. 저장소의 휴대폰 take 다섯 개(`.local/phase2`, `phone-handoff`, `phone-ios`, `phone-marker`, `phone-marker-android`)는 모두 시뮬레이션이다. 각 `verification.json`이 "Simulated WebXR poses"나 "synthetic ARKit poses"로 적는다(측정). 손으로 든 궤적이 필요하므로 사람이 찍어야 한다.

찍는 사람이 할 일은 이것이다. take는 그 사람의 브라우저에 저장되므로 수출도 같은 브라우저에서 한다.

1. 에디터에서 `Scene`을 누르고 평가 샷 `eval-e-move`를 고른다. N1 번들과 같은 동작이 들어 있다.
2. `Camera trajectory`에서 `Connect phone via USB`(Android Chrome) 또는 `Connect phone with QR`로 휴대폰을 잇는다.
3. 휴대폰에서 `Start AR`, `Roll`을 누르고 8초 동안 두 배우를 손으로 든 채 따라간다. 걷거나 돌아도 된다. 패널에 `Take N saved to`가 뜨면 샷 카메라가 그 take다.
4. Stage의 `Video model`에서 `MiniMax H3 Ref2VA`를 고르고 `Export video conditions`를 누른다. 내려받은 tar의 경로를 넘긴다.

그 뒤는 이 기록의 R3s1 명령과 `camera_metrics.py`, `pose_metrics.py`로 잰다. 선형 키 카메라의 `eval-e-move`와 같은 시드끼리 견준다.

## 다시 재기

저장소 루트에서 돈다. `PY`는 ComfyUI의 파이썬이다. 번들은 에디터에서 평가 샷을 수출해 만든다. 측정 수치는 단위 폴더의 `metrics/`와 `*.json`에, 실행 기록(프롬프트, 시드, 제어)은 `e1/runs/`와 `x1/metrics/`에 있다.

```sh
PY=.local/comfyui/venv/Scripts/python.exe
# N1
python apps/editor/scripts/motion_naturalness.py .local/camera-baseline/bundles-n1/*.tar --max-still 0.2
# E1: 마스크, 마스크 재생성, 합성, 측정
$PY apps/editor/scripts/edit_locality.py mask --before BEFORE.tar --after AFTER.tar --instances inst_fixture_actor_b --out mask.mp4
$PY apps/editor/scripts/run_h3_ref2va.py --bundle AFTER.tar --out runs --seeds 0 --video none --cast artifacts/h3-a5/cast.json \
  --control depth:1.0 --control pose_visible:0.7 --pdd MiniMax-H3-Ref2VA-Acc-8Step.safetensors --tag E1 --edit anchor.mp4 mask.mp4
$PY apps/editor/scripts/edit_locality.py composite --anchor anchor.mp4 --regenerated runs/<shot>-h3-E1-s0.mp4 --mask mask.mp4 --out edit.mp4
# 물체 추가는 --edit 없이 편집 후 번들을 전체 재생성하고, 그 클립을 --regenerated로 준다. 마스크는 --grow 32다.
$PY apps/editor/scripts/edit_locality.py measure --anchor anchor.mp4 --edited edit.mp4 --mask mask.mp4 --label E1 --out locality.json
# X1
$PY apps/editor/scripts/expression_timing.py crops --bundle X1.tar --video clip.mp4 --out crops
node apps/editor/scripts/expression_landmarker.mjs crops
python apps/editor/scripts/expression_timing.py score crops --label R3s1 --out expression.json
```
