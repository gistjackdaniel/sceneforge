# 휴대폰 촬영 테이크

사용자는 에디터에서 휴대폰을 한 번 페어링하고(USB 또는 QR), 다시 페어링하지 않고 테이크를 연달아 찍는다. 테이크마다 슬레이트 번호대로 `Take N`이 되어 샷에 들어가고, 휴대폰은 에디터가 샷에 넣은 뒤에만 "received"를 보인다. 패널을 닫아도 세션은 이어지고, 장면 헤더의 칩이 휴대폰 상태를 보인다. 리로드 뒤에도 같은 테이크로 같은 렌더 패스를 바이트 단위로 똑같이 내보낸다.

## Sub-features

- `pair-usb`: `Connect phone via USB`가 `Phone link`를 보여 준다. 휴대폰은 USB 포트 포워딩으로 localhost에 붙는다.
- `pair-qr`: `Connect phone with QR`이 연결 단계(`Linking stages` 목록)를 보인 뒤 Cloudflare HTTPS 링크와 QR 이미지를 보여 준다.
- `end-session`: `End session` 뒤 이전 링크는 404다.
- `session-chip`: 헤더의 `Phone session: …` 버튼이 `Ready · Take N`, `Rolling`, `Receiving`, `Lost` 같은 상태를 보이고, 누르면 Camera trajectory 패널을 연다. 패널을 닫아도 남는다.
- `take-webxr`: Android Chrome에서 `Start AR` 뒤 `Roll`, 3-2-1 카운트다운(삑 소리, 진동), 액션에서 1 kHz 팝과 녹화 시작, `REC` 막대(`Recording` 타이머: 경과·남은 시간), `Cut` 또는 샷 길이에서 자동 컷과 끝 신호음, `Take N received by the editor.`까지 간다. AR 세션은 테이크 사이에도 이어진다.
- `scratch-audio`: 휴대폰 마이크(에코 제거·자동 게인·잡음 억제 끔)가 카운트다운 시작부터 컷까지 녹음한다. 테이크 JSON의 `audio`(mime, `preRollMs` = 액션까지의 녹음 시간, `durationMs`)와 별도 PUT의 바이트가 함께 도착해야 서버가 테이크를 editor에 내놓는다. editor는 바이트를 IndexedDB `sceneforge-take-audio`에 SHA-256 키로 저장한 뒤 커밋하고, 샷 상태에는 해시만 남긴다. `재생`은 `preRollMs + frame / fps` 지점의 소리를 함께 튼다.
- `live-monitor`: 세션 중 뷰 컨트롤의 `Live view`를 켜면 에디터 카메라가 휴대폰의 실시간 자세를 따라간다. 세션 마크(첫 추적 자세, 또는 패널의 `Set mark here`)가 그 자세를 샷 카메라의 프레임 0에 놓고, 그 세션의 테이크도 같은 마크로 놓인다. 휴대폰이 카메라를 다시 켜면(standby) 마크는 다음 첫 추적 자세로 다시 잡힌다. 재생과 Motion 녹화 중에는 라이브 뷰가 비켜선다.
- `editor-cues`: 패널의 `Roll`/`Cut`이 휴대폰에 큐를 보낸다. 휴대폰은 준비 상태에서만 롤하고, 카운트다운 중의 컷은 취소다.
- `take-marker`: iPhone Safari에서 `Show tracking marker`의 마커를 찍어 같은 흐름으로 녹화한다.
- `take-ios-app`: iPhone에서 `Use installed iPhone app`이 `sceneforge-camera://pair` 링크와 `Copy pairing link`를 준다. 앱은 옛 경로(`POST /take`, 204)로 올린다.
- `take-saved`: 패널에 `Take N saved to <샷>. The shot camera is selected.`가 뜨고 샷 카메라가 그 테이크가 된다.
- `render-passes`: `Scene output` → `Export render passes`가 rgb, depth, normal, world_position, instance_id, surface_tracking 패스를 tar로 내려받는다.

## How to get to it (user POV)

- 작업 영역에서 `Scene`을 누르고 샷을 고른 뒤 `Camera trajectory`를 연다.
- `Connect phone via USB` 또는 `Connect phone with QR`을 누른다. 휴대폰에서 링크나 QR을 연다.
- 휴대폰 페이지에서 `Start AR`(Android) 또는 마커 폭 입력 후 `Start camera`(iPhone Safari)를 누르고, `Roll`로 테이크마다 찍는다.
- 에디터에서 `Close panel` → `재생`으로 테이크를 보고, `Scene output` → `Export render passes`로 내보낸다.

## Driving it with drive.mjs

Preconditions:

- `doctor`가 `worthDriving: true`.
- QR 계열 플래그(`--qr`, `--ios`, `--marker`)는 `.local/cloudflared/cloudflared.exe`(또는 검증 서버를 띄울 때의 `SCENEFORGE_CLOUDFLARED_PATH`)와 인터넷이 필요하다.

- **USB와 Android WebXR(기본).** `node .claude/skills/verify-editor/scripts/drive.mjs feature phone-camera-take`. 약 1분 걸린다. 한 페어링으로 테이크 둘을 찍는다. `verification.json`의 `pairings: 1`, `takes`가 `Take 1`, `Take 2`, 선택 테이크 기준 `frames: 120`, `trackingLosses: 2`, `driftCorrections: 2`, 패스 6개. `archiveSha256BeforeAndAfterReload`는 리로드 전후 tar가 같다는 뜻이다.
- **received는 커밋 뒤에만.** Take 1 동안 여정이 에디터의 `GET /pair` 폴링을 붙잡는다. 휴대폰은 `Sending Take 1…`에 머물고 에디터 하단은 아직 `Classroom wide`다. 폴링을 풀면 휴대폰이 received를 보이는 순간 에디터 하단은 이미 `Take 1 · N keys`다.
- **롤 순서.** Take 1은 휴대폰 `Roll`로 찍고 카운트다운 숫자(`#camera-countdown`)와 `Recording` 타이머를 확인한다. Take 2는 패널의 `Roll`로 롤하고 칩이 `Rolling · Take 2`가 된 뒤 패널의 `Cut`으로 끊는다.
- **라이브 뷰와 마크.** Take 2 전에 패널이 `Mark set:`을 보이는지 확인하고 `Set mark here`를 누른 뒤 `Live view`를 켠다. 롤 전과 롤 중의 캔버스 스크린샷이 달라야 한다(카메라가 휴대폰을 따라 움직임). 라이브 뷰와 테이크가 같은 지도를 쓰는지는 vitest `mobileCameraTake.test.ts`의 "places every take in a session where the live view showed the phone"이 숫자로 증명한다.
- **스크래치 오디오.** 여정은 Chrome의 가짜 마이크(`--use-fake-device-for-media-stream`)로 녹음한다. `verification.json`의 `audio`에 테이크마다 IndexedDB 바이트 수와 해시 일치(`matches: true`), 저장된 샷 상태가 해시를 가리키는지, `재생` 중 오디오 위치(`seconds`)와 샷 시계의 기대값(`expectedSeconds`)이 있다. `preRollMs`는 카운트다운(약 3000 ms)이다.
- **패널을 닫아도 세션 유지.** Take 1 전에 패널을 닫고 칩이 `Ready · Take 1`로 남는지, Take 1 뒤 다시 열어 같은 세션이 `Take 1 saved to`를 보이는지 확인한다.
- **끝낸 링크.** 첫 링크를 `End session`으로 끝낸 뒤 그 코드로 `GET /api/mobile-camera/session`을 보내 404를 확인한다.
- **화면 증거.** `desktop-pairing.png`(Phone link 마스킹), `phone-paired.png`, `phone-ready.png`, `phone-countdown.png`, `phone-rolling.png`(REC 막대), `phone-waiting-for-editor.png`, `phone-received.png`, `desktop-session-live.png`(헤더 칩과 패널), `desktop-panel-after-take-1.png`, `desktop-rolling.png`(빨간 칩과 패널의 Cut), `desktop-panel-after-take-2.png`, `desktop-phone-take.png`(하단에 `Take 2 · N keys`)를 연다.
- **QR.** `drive.mjs feature phone-camera-take --qr`. `desktop-linking.png`에 연결 단계가 보인다. 링크가 `https://*.trycloudflare.com`이고 QR 이미지가 그려진다. 그 출처의 다른 경로는 404다.
- **iPhone 앱 인계.** `--ios`. `sceneforge-camera://pair?link=…`와 클립보드 복사를 확인한 뒤 합성 ARKit 테이크 둘을 옛 경로로 올린다. 둘 다 204이고 `Take 1`, `Take 2`로 들어간다.
- **iPhone 마커.** `--marker`. 휴대폰 탭에서 카메라 권한 거부 → 재시도 → 테이크 둘. 마커가 가려진 두 구간이 테이크마다 추적 손실로 기록된다.

## Gotchas

- 실제 휴대폰, 실제 WebXR, 실제 ARKit는 이 하네스로 몰 수 없다. 여정은 브라우저 경계에서 `navigator.xr`과 `getUserMedia`를 시뮬레이션한다. 시뮬레이션은 휴대폰이 `rolling`에 들어간 시각을 기준으로 움직이므로 테이크마다 같은 움직임이 나온다. 실기기 증거(영상, 스크린샷)는 사용자에게 요청하고, 시뮬레이션 통과를 실기기 통과로 보고하지 않는다.
- iOS 앱 `apps/ios`의 녹화와 업로드는 Xcode에서만 검증된다. `--ios`는 앱으로 넘기는 링크와 옛 업로드 API만 증명한다.
- QR 페어링은 터널과 DNS 전파 때문에 최대 75초 걸린다. `Phone camera` 영역의 문구가 오류를 알려 준다(여정이 실패 메시지에 붙인다).
- 세션 상태는 서버 메모리에 있다. 여정 도중 `apps/editor/server/*.ts`를 저장하면 서버가 재시작되고 세션이 사라진다.
- `Page.setWebLifecycleState`로 에디터 탭을 frozen으로 두어도 headless Chrome에서는 폴링이 멈추지 않았다. 에디터를 멈춰 보이려면 `page.route`로 폴링을 붙잡는다.
- 포트 4190은 브라우저와 Node `fetch`가 막는 포트("bad port")다. 검증 서버에 쓰지 않는다.
- 가짜 마이크는 Chrome이 만든 신호음을 넣는다. 스피커의 삑 소리와 팝은 녹음에 들어가지 않으므로, 팝이 프레임 0에 있는지는 실기기 녹음으로만 확인된다.
- 렌더 패스 tar는 약 56 MB다. 실행마다 두 개가 쌓이니 오래된 `runs/`는 필요할 때 지운다.
