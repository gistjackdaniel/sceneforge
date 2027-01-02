# RealGen.der 데모 사이트

GitHub Pages에 영상 하나와 데모 두 개를 함께 올린다.

- **한 샷의 처음부터 끝까지**: 빈 화면에서 시작해 시트, 월드, 연출, 컷, 수정을 거치는 영상. `artifacts/crew-room/first-shot*.mp4`를 `media/`에 복사한다.
- **수정 데모**: 첫 화면. `public/`을 그대로 낸다.
- **제작실 데모**: `crew-room/`. 에디터의 `?demo=crew-room`만 정적 사이트로 빌드한다(`apps/editor`의 `npm run build:demo`). 서버가 없으므로 프롬프트는 방문자의 브라우저에서 `h3_prompt.py`를 Pyodide(jsDelivr)로 돌려 쓴다.

`index.html`은 영어, `ko.html`은 한국어다. 문구를 고치면 두 파일을 같이 고친다. 스크립트 안의 문구는 `say(영어, 한국어)`에 있다.

- 만들기: `apps/editor`에서 `npm ci`를 한 번 한 뒤 `node apps/demo/scripts/build_site.mjs`. 결과는 `apps/demo/dist`에 나온다.
- 실행: `python3 -m http.server -d apps/demo/dist 8123`
- 배포: `main`에서 데모나 에디터가 바뀌면 `.github/workflows/demo-pages.yml`이 만들어 올린다. PR에서는 만들기만 한다. 저장소 Settings → Pages의 Source가 "GitHub Actions"여야 한다.
- 확인: `node apps/demo/scripts/check.mjs http://localhost:8123/ /tmp` (Playwright 필요)

## 소재의 출처

- `media/*.mp4`: E1 실험의 1344×768 원본 클립을 `scripts/build_media.py`로 한 영상에 묶었다. 다시 잰 마스크 밖 변화는 동작 변경 0.0278%, 전체 재생성 51.09%, 물체 삭제 0.0223%이고, 실험 기록(`docs/research/2026-12-08-moat-units.md`)과 같다. 모두 샷 하나, 시드 하나의 결과다.
- `scene/room.glb`, `scene/actor-*.glb`: 에디터의 교실과 사진 배우를 `gltf-transform optimize`로 줄였다.
- `scene/motion.json`: 에디터의 Kimodo 클립을 `scripts/bake_motion.ts`로 배우의 뼈 회전으로 구웠다. `apps/editor/src`를 `@ed`로 연결해 esbuild로 묶어 돌린다.
- `readme-first-shot.webp`, `readme-edit.webp`, `readme-crew-room.webp`: 저장소 첫 화면의 움직이는 미리보기. GitHub는 README에서 저장소의 mp4를 재생하지 않으므로 `scripts/readme_previews.py`로 세 영상에서 뽑는다. 영상을 바꾸면 다시 만든다.
- `vendor/`: three.js 0.185.1 (MIT).

3D 씬의 컷 1은 생성 클립과 같은 카메라다. 페이지가 계산한 수정 영역의 평균은 7.6%이고, 실제 생성에 쓴 마스크는 8.0%다.
