# RealGen.der 수정 데모

GitHub Pages에 올리는 정적 페이지다. 빌드 단계가 없고 `public/`을 그대로 낸다.

`index.html`은 영어, `ko.html`은 한국어다. 문구를 고치면 두 파일을 같이 고친다. 스크립트 안의 문구는 `say(영어, 한국어)`에 있다.

- 실행: `python3 -m http.server -d apps/demo/public 8123`
- 배포: `main`에 `apps/demo/public`이 바뀌면 `.github/workflows/demo-pages.yml`이 올린다. 저장소 Settings → Pages의 Source가 "GitHub Actions"여야 한다.
- 확인: `node apps/demo/scripts/check.mjs http://localhost:8123/ /tmp` (Playwright 필요)

## 소재의 출처

- `media/*.mp4`: E1 실험의 1344×768 원본 클립을 `scripts/build_media.py`로 한 영상에 묶었다. 다시 잰 마스크 밖 변화는 동작 변경 0.0278%, 전체 재생성 51.09%, 물체 삭제 0.0223%이고, 실험 기록(`feat/shot-record`의 `docs/research/2026-12-08-moat-units.md`)과 같다. 모두 샷 하나, 시드 하나의 결과다.
- `scene/room.glb`, `scene/actor-*.glb`: 에디터의 교실과 사진 배우를 `gltf-transform optimize`로 줄였다.
- `scene/motion.json`: 에디터의 Kimodo 클립을 `scripts/bake_motion.ts`로 배우의 뼈 회전으로 구웠다. `feat/shot-record`의 `apps/editor/src`를 `@ed`로 연결해 esbuild로 묶어 돌린다.
- `vendor/`: three.js 0.185.1 (MIT).

3D 씬의 컷 1은 생성 클립과 같은 카메라다. 페이지가 계산한 수정 영역의 평균은 7.6%이고, 실제 생성에 쓴 마스크는 8.0%다.
