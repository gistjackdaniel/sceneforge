---
name: verify-phone-pairing
description: 휴대폰 촬영 테이크 전달 프로토콜(editor ⇄ Vite 서버 ⇄ 휴대폰 페이지·iOS 앱)을 TLA+ 모델로 모든 이벤트 순서에 걸쳐 검사한다. apps/editor/server/mobileCamera.ts, mobileCameraRelay.ts, PhoneCameraControls.tsx, src/mobile-camera/main.ts, apps/ios의 업로드 코드를 바꿀 때, 그리고 "Take sent인데 테이크가 없다" 같은 증상을 조사할 때 쓴다.
---

# 휴대폰 테이크 전달 검증

## 지키려는 약속

| 규칙 | 한 문장 | 깨지면 생기는 일 |
|---|---|---|
| `TakeSentReachesEditor` | 휴대폰이 "Take sent"를 보이면 그 테이크는 샷에 들어간다. 단 editor 사용자가 먼저 페어링을 끝냈거나 샷 길이·fps를 바꾼 경우는 예외다. | 배우의 카메라 연기를 다시 찍어야 하는데, 휴대폰은 성공이라고 말한다. |
| `NoTakeAfterYouCancel` | 취소하거나 패널을 닫은 뒤에는 어떤 테이크도 샷에 들어오지 않는다. | 사용자가 버린 테이크가 샷 카메라를 바꾼다. |
| `TakeSentOnlyForLivePairing` | 휴대폰은 서버가 살아 있는 페어링에 테이크를 붙잡았을 때만 "Take sent"를 보인다. | 닫힌 페어링에 보낸 테이크가 성공으로 표시되고 어디에도 없다. |

## 도구와 이유

TLA+와 TLC 1.7.4다. 질문이 "세 프로세스(editor 탭, 서버, 휴대폰)의 이벤트가 나쁜 순서로 일어날 수 있는가"이므로, 설계의 작은 모델을 모든 순서에 걸쳐 검사하는 모델 체커가 가장 싸다. 테스트는 750 ms 폴링, 30분 만료, 업로드 본문 읽기 중의 취소 같은 끼어들기 순서를 고를 수 없다. TLC와 Java 21(Temurin)은 `check.mjs`가 SHA-256을 확인해 `.local/tla/`에 받는다. Windows가 아니면 `java`가 PATH에 있어야 한다.

## 실행

```
node .claude/skills/verify-phone-pairing/check.mjs
```

몇 초 걸린다. 검사마다 켠 결함(`Faults`)과 규칙이 다르고, 결과를 기대값과 비교한다.

| 검사 | 결함 | 기대 | 뜻 |
|---|---|---|---|
| `guards` | 전부 | 통과 | 어떤 결함 아래서도 위 표의 두 번째·세 번째 규칙은 지켜진다 |
| `delivery-without-faults` | 없음 | 통과 | 결함이 없으면 전달 약속이 지켜진다 |
| `delivery-phone-network` | 휴대폰 요청·응답 유실 | 통과 | "Retry send"가 다시 보내도 같은 테이크로 끝난다 |
| `delivery-expiry` | 30분 만료 | `TakeSentReachesEditor` 위반 | 발견 F1 |
| `delivery-tunnel` | QR 터널 종료 | 위반 | 발견 F2 |
| `delivery-restart` | Vite 재시작 | 위반 | 발견 F3 |
| `delivery-poll-error` | editor 폴링 한 번 실패 | 위반 | 발견 F4 |

종료 코드: 0은 모든 결과가 기대와 같음, 1은 어떤 결과가 바뀜(`verdict: CHANGED`), 2는 도구 실패, 3은 결과는 같지만 동기화 커밋 이후 다루는 코드가 바뀜(모델이 아직 새 코드를 설명하는지 모른다). 검사 하나만 돌리려면 `--only <검사>`. TLC 출력은 `.local/verify-phone-pairing/<시각>/<검사>/tlc.out`에 남는다.

결과는 모두 pstack `/statechart` 스킬로 읽는다. 위반은 가장 짧은 경로를 평이한 단계로 보여 주고, 통과는 상태 사이의 이동을 차트로 그린다. `/statechart`는 `check.mjs`가 `.local/tla/`에 받아 둔 TLC와 Java를 다시 쓸 수 있다. 다만 2026-11-27 기준(pstack 0.15.44) `/statechart`는 `/bin/sh`를 직접 띄우므로 Windows 네이티브 Node에서는 `spawn /bin/sh ENOENT`로 멈춘다. 이 머신에서는 WSL에서 돌려야 하는데, 그 경로는 아직 검증하지 않았다. 돌릴 수 없으면 `tlc.out`의 `State n: <동작>` 줄을 위 "현재 발견" 표처럼 사용자의 말로 된 단계로 옮긴다. 어느 쪽이든 사용자에게는 TLC 변수 덤프 대신 그 경로를 보여 준다.

## 현재 발견 (커밋 9068b20 기준)

모두 같은 모양이다. 서버가 테이크를 받아 휴대폰에 204를 보낸 뒤, editor의 다음 폴링(최대 750 ms 뒤)이 그 테이크를 가져가기 전에 페어링이 닫힌다. 서버에서 페어링이 닫히는 길은 `closePair(code)` 하나라서, 닫히면 붙잡고 있던 `pair.take`도 함께 버려진다.

| ID | 경로 | 얼마나 자주 | 실제 코드 재현 |
|---|---|---|---|
| F1 | 휴대폰 전송 → 204 → 페어링 생성 후 30분 만료 → editor 폴링 404 "Pairing ended" | 만료 직전 750 ms 안에 도착한 테이크만 | `replay/server.mjs expiry-after-ack` |
| F2 | 휴대폰 전송 → 204 → cloudflared 종료 → `onDisconnect` → 404 | QR 터널이 끊길 때 | 재현 안 함(cloudflared와 인터넷 필요). 코드상 F1과 같은 `closePair(code)` 경로다 |
| F3 | 휴대폰 전송 → 204 → `apps/editor/server/*.ts`나 `vite.config.ts` 저장으로 Vite 재시작 → 새 플러그인에 페어링 없음 → 404 | 개발 중 서버 파일을 저장할 때마다 | `replay/server.mjs restart-after-ack` |
| F4 | 휴대폰 전송 → 204 → editor 폴링 한 번이 네트워크 오류 → editor가 "Failed to fetch"를 띄우고 정리하며 DELETE → 서버가 테이크와 함께 페어링을 닫음 | 로컬 연결이 한 번 끊길 때. 재시도가 없다 | `replay/poll-error-after-ack.journey.mjs`(verify-editor로 실행) |

F4에서 editor가 보이는 문구는 친절한 메시지가 아니라 브라우저 원문 `Failed to fetch`다. 이 발견들은 제품 코드에서 고치지 않았다. 고칠지는 사용자가 정한다. 고친 뒤에는 해당 검사의 기대값을 `"pass"`로 바꾸고 위 표에서 그 행을 지운다.

## 범위와 가정

- 페어링 코드 하나, 휴대폰 하나, 테이크 하나. 새 링크를 만드는 재페어링은 새 코드이므로 모델 밖이다.
- 시간은 모델링하지 않는다. 만료와 폴링은 아무 두 단계 사이에 일어날 수 있다. 실제로는 정해진 시각에만 일어나므로, 위반은 "가능한 순서"이고 빈도는 표의 설명대로다.
- 휴대폰 네트워크 유실은 "요청이 서버에 닿기 전" 또는 "응답이 휴대폰에 닿기 전"으로만 모델링한다. 서버가 아직 처리 중인 고아 요청과 재시도가 겹치는 경우는 빠져 있다.
- QR 중계 서버의 1초 flush(`closePair(code, true)`의 지연 abort)와 페어링 생성 중 취소(503)는 모델 밖이다. 휴대폰이 링크를 받기 전이라 전달 규칙에 닿지 않는다.
- iOS 앱 `PhoneTake.swift`는 웹 휴대폰 페이지와 같은 HTTP 규칙(204 성공, 404 페어링 종료, 그 밖은 재시도)을 따른다고 보고 같은 동작으로 모델링했다.
- 휴대폰 화면, 카메라·AR 녹화 품질, 테이크 내용 변환(`mobileCameraTakeCommand`)은 검증하지 않는다. 그 부분은 verify-editor의 `phone-camera-take` 여정이 다룬다.

## 변경이 이 검증에 닿는지

다루는 파일, 함수, 모델 동작과 동기화 커밋은 [model/coverage.json](model/coverage.json)에 있다. `check.mjs`는 동기화 커밋 이후 그 파일들이 커밋이나 작업 트리에서 바뀌었으면 결과 표 아래에 목록을 찍는다. 목록이 나오면 결과를 믿기 전에 아래 "의도된 변경 반영"을 한다.

모델의 각 동작 위 주석이 코드 위치를 가리킨다. 예를 들어 `ServerFinishesTake`는 `handlePhone()`의 `await readJson` 뒤 재확인과 `pair.take ??=`이다. 코드에서 `await` 하나 없이 이어 실행되는 구간이 모델의 한 단계다. 새 `await`가 생기면 그 자리에서 동작을 둘로 나눈다.

## 진짜 버그인가, 모델 오류인가

위반이 나오면 그 경로를 실제 코드로 한 단계씩 재현한다.

- 서버 쪽 경로: `node .claude/skills/verify-phone-pairing/replay/server.mjs <시나리오|all>`. 실제 `mobileCamera.ts` 플러그인을 Vite SSR로 읽어 실제 HTTP로 몬다. 30분 만료 타이머는 가로채서 즉시 실행한다. `happy`는 전달이 되는지 확인하는 기준선이다. 이게 실패하면 재현 결과를 믿지 않는다. `cancel-during-upload`는 업로드 본문을 읽는 도중 editor가 취소하는 경우이고, 휴대폰이 404를 받아야 한다.
- editor UI 쪽 경로: verify-editor 스킬로 검증 서버를 띄운 뒤 `node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-phone-pairing/replay/poll-error-after-ack.journey.mjs --feature phone-pairing-f4`. 증거는 `.local/verify-editor/runs/<run>/phone-pairing-f4/`에 남는다.
- 새 경로라면 같은 방식으로 시나리오를 추가한다. 재현되지 않으면 모델이 틀렸다고 보고, 코드와 모델 동작을 다시 대조한다. 재현되면 발견으로 보고한다. 규칙이나 모델을 약하게 만들어 통과시키지 않는다.

## 의도된 변경 반영

1. `git diff <syncCommit> -- <coverage.json의 파일들>`로 바뀐 코드를 읽는다.
2. 바뀐 동작에 해당하는 모델 동작을 고치거나 나누거나 추가한다. 새 이벤트(새 타이머, 새 재시도, 새 닫힘 경로)는 새 동작이다. 환경이 일으키는 결함이면 `Faults` 이름을 새로 붙이고 `check.mjs`에 그 결함만 켠 `delivery-<이름>` 검사를 더한다.
3. `check.mjs`를 돌린다. 바뀐 결과가 있으면 위 방법으로 실제 코드에서 재현해 버그인지 모델 오류인지 가린다.
4. 모델이 새 코드를 그대로 설명한다고 확인한 뒤에만 `model/coverage.json`의 `syncCommit`을 그 커밋의 전체 해시로 옮긴다. 작업 트리에 커밋되지 않은 변경이 있으면 옮기지 않는다.

## 파일

| 파일 | 역할 |
|---|---|
| `model/PhonePairing.tla` | 모델과 규칙 |
| `model/PhonePairing.cfg` | 모든 결함과 모든 규칙을 켠 설정(`/statechart`나 TLC를 직접 돌릴 때) |
| `model/coverage.json` | 다루는 코드와 동기화 커밋 |
| `check.mjs` | 도구 설치, 검사 실행, 기대값 비교, 코드 변경 감지 |
| `replay/server.mjs` | 서버 경로를 실제 플러그인으로 재현 |
| `replay/poll-error-after-ack.journey.mjs` | F4를 실제 에디터 UI로 재현 |
