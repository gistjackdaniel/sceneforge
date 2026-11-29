# 휴대폰 촬영 테이크

사용자는 에디터에서 휴대폰 링크를 만들고(USB 또는 QR), 휴대폰으로 카메라 움직임을 녹화해 보낸다. 에디터는 그 테이크를 샷 카메라로 선택하고, 리로드 뒤에도 같은 테이크로 같은 렌더 패스를 바이트 단위로 똑같이 내보낸다. 페어링을 취소한 링크는 더 이상 테이크를 받지 않는다.

## Sub-features

- `pair-usb`: `Connect phone via USB`가 `Phone link`를 보여 준다. 휴대폰은 USB 포트 포워딩으로 localhost에 붙는다.
- `pair-qr`: `Connect phone with QR`이 Cloudflare HTTPS 링크와 QR 이미지를 보여 준다.
- `pair-cancel`: `Cancel pairing` 뒤 이전 링크는 404다.
- `take-webxr`: Android Chrome에서 `Start AR`로 녹화하고 `Take sent`까지 간다. 추적 손실과 드리프트 보정이 기록된다.
- `take-marker`: iPhone Safari에서 `Show tracking marker`의 마커를 찍어 녹화한다.
- `take-ios-app`: iPhone에서 `Use installed iPhone app`이 `sceneforge-camera://pair` 링크와 `Copy pairing link`를 준다.
- `take-saved`: 에디터에 `Phone take saved. The shot camera is selected.`가 뜨고 샷 카메라가 Phone camera 테이크가 된다.
- `render-passes`: `Scene output` → `Export render passes`가 rgb, depth, normal, world_position, instance_id, surface_tracking 패스를 tar로 내려받는다.

## How to get to it (user POV)

- 작업 영역에서 `Scene`을 누르고 샷을 고른 뒤 `Camera trajectory`를 연다.
- `Connect phone via USB` 또는 `Connect phone with QR`을 누른다. 휴대폰에서 링크나 QR을 연다.
- 휴대폰 페이지에서 `Start AR`(Android) 또는 마커 폭 입력 후 `Start camera`(iPhone Safari)를 누른다.
- 에디터에서 `Close panel` → `재생`으로 테이크를 보고, `Scene output` → `Export render passes`로 내보낸다.

## Driving it with drive.mjs

Preconditions:

- `doctor`가 `worthDriving: true`.
- QR 계열 플래그(`--qr`, `--ios`, `--marker`)는 `.local/cloudflared/cloudflared.exe`(또는 `SCENEFORGE_CLOUDFLARED_PATH`)와 인터넷이 필요하다.

- **USB와 Android WebXR(기본).** `node .claude/skills/verify-editor/scripts/drive.mjs feature phone-camera-take`. 약 45초 걸린다. `verification.json`에 `pairing: "USB localhost"`, `frames: 120`, `trackingLosses: 2`, `driftCorrections: 2`, 패스 6개가 있다. `archiveSha256BeforeAndAfterReload`는 리로드 전후 tar가 같다는 뜻이다.
- **취소된 링크.** 같은 여정이 첫 링크를 취소한 뒤 그 코드로 `GET /api/mobile-camera/take`를 보내 404를 확인한다. 실패하면 여정이 멈춘다.
- **화면 증거.** `desktop-pairing.png`(Phone link 마스킹), `phone-paired.png`, `desktop-phone-take.png`(상단에 `Phone camera · 120 keys`)를 연다.
- **QR.** `drive.mjs feature phone-camera-take --qr`. 링크가 `https://*.trycloudflare.com`이고 QR 이미지가 그려진다. 그 출처의 다른 경로는 404다.
- **iPhone 앱 인계.** `--ios`. `sceneforge-camera://pair?link=…`와 클립보드 복사를 확인한 뒤 합성 ARKit 테이크를 API로 올린다.
- **iPhone 마커.** `--marker`. 에디터 탭을 frozen 상태로 두고 휴대폰 탭에서 카메라 권한 거부 → 재시도 → 녹화 → `Take sent`까지 간다. 마커가 가려진 두 구간이 추적 손실로 기록된다.

## Gotchas

- 실제 휴대폰, 실제 WebXR, 실제 ARKit는 이 하네스로 몰 수 없다. 여정은 브라우저 경계에서 `navigator.xr`과 `getUserMedia`를 시뮬레이션한다. 실기기 증거(영상, 스크린샷)는 사용자에게 요청하고, 시뮬레이션 통과를 실기기 통과로 보고하지 않는다.
- iOS 앱 `apps/ios`의 녹화와 업로드는 Xcode에서만 검증된다. `--ios`는 앱으로 넘기는 링크와 업로드 API만 증명한다.
- QR 페어링은 터널과 DNS 전파 때문에 최대 75초 걸린다. `Phone camera` 영역의 문구가 오류를 알려 준다(여정이 실패 메시지에 붙인다).
- 페어링 상태는 서버 메모리에 있다. 여정 도중 `apps/editor/server/*.ts`를 저장하면 서버가 재시작되고 페어링이 사라진다.
- 렌더 패스 tar는 약 56 MB다. 실행마다 두 개가 쌓이니 오래된 `runs/`는 필요할 때 지운다.
