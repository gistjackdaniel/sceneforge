# 프록시 검토 루프를 실제 H3로 돌린 결과 (2026-12-21)

PR 55의 검토 루프([clip_review.py](../../apps/editor/scripts/clip_review.py), [설계](2026-12-20-edit-preservation-direction.md))를 실제 H3 생성으로 처음 돌렸다. 판정과 보정 문장은 API 키 대신 돌고 있던 Claude Code 세션(Opus 5.5)이 맡았다. 두 샷을 돌렸고, 등을 보여야 할 배우가 앞을 본 교차 샷은 보정 문장 한 번으로 고쳐졌다. 샷 하나, 시드 하나의 결과다.

## 판정

1. **루프는 실제 H3에서 끝까지 돈다.** 판정, 보정, 재생성, `keep_best`, `review.json`이 모두 원래 코드 그대로 움직였다. 바꾼 것은 검토자 객체 하나다.
2. **보정 문장이 앞뒤 뒤집힘을 고쳤다.** 교차 샷의 B는 방향 일치가 0.0에서 1.0으로, 자리 일치가 0.54에서 1.0으로 올랐다(측정, `pose_metrics.py`). 씬 상태의 방향 문장을 붙인 R2g5pf와 같은 수준이다.
3. **같은 수정이라면 씬 상태 쪽이 싸다.** R2g5pf는 첫 생성에 방향 문장이 들어가서 추가 생성이 없다. 검토 루프는 같은 수정에 H3 생성 한 번(1,093초)을 더 쓴다. 검토 루프는 씬 상태가 미리 막지 못한 결함을 잡는 안전망으로 둔다(추론).

## 어떻게 돌렸나

[session_loop.py](../../artifacts/review-loop/session_loop.py)는 `cr.loop(...)`를 그대로 부르고 `Claude` 대신 파일로 주고받는 검토자를 넘긴다.

- 판정: 코드가 고른 프레임 쌍(왼쪽 생성, 오른쪽 프록시), 배우 사진, 지시문, 스키마를 `handoff/review-N/`에 쓰고 `verdict.json`을 기다린다. 받은 판정은 원래 `validate()`가 검사한다.
- 보정: 결함 프레임과 제안자 지시문을 `handoff/propose-N/`에 쓰고 `correction.txt`를 기다린다. 원래 `trim()`이 자른다.
- 생성기: `h3_queue.py generate`. 첫 시도는 기록 파일이 이미 있는 클립이라 H3가 다시 돌지 않고 기존 클립을 쓴다. 보정이 붙은 두 번째 시도부터 실제로 생성한다.

```text
python artifacts/review-loop/session_loop.py <work>/handoff \
  --bundle <bundle.tar> --clip <work>/<name>.mp4 --cast artifacts/h3-a5/cast.json \
  --out <work>/review.json --attempts 2 --keep <work>/<name>.json \
  -- <comfy venv python> -u apps/editor/scripts/h3_queue.py generate <work>/queue.json \
     --bundles <bundle folder> --runs <work> --comfy-dir .local/comfyui/ComfyUI
```

## K1 (`eval-k1-high`, R2g5pf, 시드 0): 첫 판정 통과

12-19에 에디터에서 만든 클립이다. 첫 판정이 PASS여서 다시 만들지 않았다([판정](../../artifacts/review-loop/k1-r2g5pf-s0/review-1-verdict.json), [본 프레임 11장](../../artifacts/review-loop/k1-r2g5pf-s0/review-1-pairs.jpg)).

- 카메라 밀어 들어가기, A의 손 흔들기(1.1초), B의 절(2.3–3.4초)이 프록시와 맞다.
- B가 3.71초에 프록시보다 조금 일찍 일어난다. 허용 범위로 보았다.
- 벽 글자가 깨져 있다. 글자를 보는 체크가 없어서 적기만 하고 실패로 치지 않았다.

## 교차 샷 (`eval-k1-h-cross-high`, R2g5p, 시드 0): 보정 한 번으로 통과

첫 시도는 12-16에 B가 정면으로 뒤집힌 그 클립이다([확인](2026-12-14-proxy-reference.md#r2g5p-확인-2026-12-16)).

1차 판정은 REWORK였다. 체크는 `layout`과 `performance`가 실패했다([판정](../../artifacts/review-loop/cross-r2g5p-s0/review-1-verdict.json)).

| 프레임 | 결함 | 내용 |
| --- | --- | --- |
| 82 (3.42초) | `facing_flip` | B가 얼굴과 가슴을 보이며 걷는다. 프록시는 등을 보이며 칠판 쪽으로 멀어진다. |
| 136 (5.67초) | `position_change` | B가 A 오른쪽에서 카메라 쪽으로 와 다 보인다. 프록시는 칠판 앞에서 A 뒤에 거의 가려진다. |
| 191 (7.96초) | `position_change` | B가 교탁 앞에 프록시의 두 배 크기로 선다. 프록시는 칠판 앞에 작게 선다. |

보정 문장([전문](../../artifacts/review-loop/cross-r2g5p-s0/propose-1-correction.txt))은 B가 내내 등을 보이고, 2–4초에 칠판 쪽으로 걸어 들어가고, 4.5–6초에 A 뒤에 가려지고, 끝에 칠판 앞에 작게 선다고 적었다. 두 번째 시도는 이 문장만 프롬프트 끝에 붙였고 `--facing`은 넣지 않았다. H3 생성은 1,093초 걸렸다. 2차 판정은 PASS였다([판정](../../artifacts/review-loop/cross-r2g5p-s0/review-2-verdict.json)).

판정과 따로 `pose_metrics.py`로 B를 쟀다. 맨 오른쪽 열은 12-16의 R2g5pf 클립이다.

| B | 1번 시도 | 2번 시도 (보정) | R2g5pf |
| --- | --- | --- | --- |
| `facing_agreement` | 0.0 | 1.0 | 1.0 |
| `center_within` | 0.538 | 1.0 | 1.0 |
| `action_followed` | 0.0 | 1.0 | 1.0 |
| `pck_body` (두 배우) | 0.832 | 0.983 | 0.984 |
| `facing_pairs` | 266 | 215 | 217 |

- 1번 시도의 값은 12-16에 잰 값과 같다. 같은 클립을 다시 잰 것이므로 측정이 재현된다.
- `facing_pairs`가 줄어든 것은 B가 프록시처럼 A 뒤에 가려지는 프레임이 생겨서다. R2g5pf도 217이다.
- A는 두 시도 모두 모든 값이 1.0이다.

볼 것: [loop-sheet.jpg](../../artifacts/review-loop/cross-r2g5p-s0/loop-sheet.jpg)(0, 3.42, 5.67, 7.96초에 1번 시도, 2번 시도, 프록시), [loop-side-by-side.mp4](../../artifacts/review-loop/cross-r2g5p-s0/loop-side-by-side.mp4)(같은 셋을 나란히 재생).

## 한계

- 샷 하나, 시드 0 하나다. 다른 시드에서도 보정이 듣는지는 모른다.
- 검토자가 독립적이지 않다. 같은 세션이 판정과 보정을 모두 썼고, 이 샷이 12-16에 왜 실패했는지 미리 알았다. 설계대로라면 검토자는 클립의 내력을 모른다. `pose_metrics.py`의 값이 판정과 따로 같은 결론을 낸다.
- 두 번째 시도는 12-16의 생성(933초)보다 17% 느렸다. 같은 GPU를 다른 프로그램이 함께 쓴 탓으로 보지만 확인하지 않았다(추측).
- 판정 한 번의 실제 API 비용은 이번에도 재지 않았다. API를 쓰지 않았기 때문이다.

## 파일

- [artifacts/review-loop/session_loop.py](../../artifacts/review-loop/session_loop.py): 세션 검토자 드라이버.
- `artifacts/review-loop/<샷>/review.json`: 루프 기록. 시도별 판정, 고른 프레임과 이유, 보정 문장, 남긴 시도.
- `artifacts/review-loop/cross-r2g5p-s0/attempts/<n>/*.json`: 시도별 생성 기록. 두 번째 기록의 프롬프트 끝에 `Correction:`이 있다.
- `artifacts/review-loop/cross-r2g5p-s0/review-brief.txt`: 검토자가 받은 지시문.
- 생성 클립과 프레임 쌍 PNG는 올리지 않았다. 로컬 `.local/review-loop/`에 있다.
