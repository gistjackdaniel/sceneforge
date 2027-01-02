// The classroom shot of the clips above, live. Every cut's edit area comes from drawing the scene before and after the edit.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";

const korean = document.documentElement.lang === "ko";
const say = (en, ko) => korean ? ko : en;
const $ = (id) => document.getElementById(id);
const stage = $("stage"), canvas = $("gl"), loading = $("load");
const FPS = 16, FRAMES = 128, MASK_W = 224, MASK_H = 128, ASPECT = 1344 / 768;
const FOV = THREE.MathUtils.radToDeg(2 * Math.atan(18 / 28 / ASPECT)); // 28 mm on a 36 mm wide frame
const HOME = { a: [0.6, -0.6], b: [1.9, -0.2], box: [1.0, 0.6] };
// Cut 1 is the camera of the generated clip (eval-e-move).
const CUTS = [
  { name: say("Cut 1", "컷 1"), from: [[2.8, 1.5, 4.0], [1.2, 1.0, -0.4]], to: [[1.5, 1.35, 2.4], [1.4, 1.0, -0.4]] },
  { name: say("Cut 2", "컷 2"), from: [[-0.9, 1.5, 2.3], [1.3, 1.0, -0.4]], to: [[-0.5, 1.5, 2.1], [1.3, 1.0, -0.4]] },
];

const start = async () => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.autoClear = false;
  const files = ["scene/room.glb", "scene/actor-a.glb", "scene/actor-b.glb", "scene/motion.json"];
  let bytes = 0;
  const fetchFile = async (url) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} ${response.status}`);
    const parts = [], reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); bytes += value.length;
      loading.textContent = `${say("Loading the 3D scene", "3D 씬을 불러옵니다")} (${(bytes / 1e6).toFixed(1)} MB)`;
    }
    return new Blob(parts).arrayBuffer();
  };
  const buffers = await Promise.all(files.map(fetchFile));
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const [room, actorA, actorB] = await Promise.all(buffers.slice(0, 3).map((buffer) => loader.parseAsync(buffer, "").then((file) => file.scene)));
  const motion = JSON.parse(new TextDecoder().decode(buffers[3]));

  const scene = new THREE.Scene();
  scene.add(room, new THREE.HemisphereLight("#fff4e4", "#6b5a4a", 2.2));
  const roomMeshes = [];
  room.traverse((node) => { if (node.isMesh) roomMeshes.push(node); });

  const actor = (model, data) => {
    const group = new THREE.Group();
    group.add(model); scene.add(group);
    const meshes = [], bones = data.bones.map((name) => model.getObjectByName(name));
    model.traverse((node) => { if (node.isMesh) { node.frustumCulled = false; meshes.push(node); } });
    model.scale.setScalar(data.scale);
    return { group, model, meshes, bones, place: [0, 0], clip: "wave" };
  };
  const data = Object.fromEntries(Object.entries(motion.actors).map(([id, entry]) => [id, { ...entry, clips: Object.fromEntries(Object.entries(entry.clips).map(([name, clip]) =>
    [name, { root: clip.root, q: new Int16Array(Uint8Array.from(atob(clip.q), (c) => c.charCodeAt(0)).buffer) }])) }]));
  const ghostModel = clone(actorB);
  const a = { ...actor(actorA, data.a), data: data.a }, b = { ...actor(actorB, data.b), data: data.b }, approved = { ...actor(ghostModel, data.b), data: data.b, clip: "bow" };
  a.place = HOME.a; approved.place = HOME.b;
  const box = { meshes: [new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshStandardMaterial({ color: "#b98a5a", roughness: 0.8 }))] };
  box.meshes[0].rotation.y = 0.4; scene.add(box.meshes[0]);

  const pose = (who, frame) => {
    const { q, root } = who.data.clips[who.clip], from = frame * who.bones.length * 4;
    who.bones.forEach((bone, index) => bone.quaternion.fromArray(q, from + index * 4).normalize());
    who.model.position.fromArray(root, frame * 7); who.model.quaternion.fromArray(root, frame * 7 + 3);
    who.group.position.set(who.place[0], 0, who.place[1]);
  };

  const edit = { clip: "wave", place: [...HOME.b], box: false, boxPlace: [...HOME.box] };
  const moved = () => edit.clip !== "bow" || edit.place[0] !== HOME.b[0] || edit.place[1] !== HOME.b[1];

  const cameras = CUTS.map(() => new THREE.PerspectiveCamera(FOV, ASPECT, 0.05, 60));
  const aim = (frame) => CUTS.forEach((cut, index) => {
    const at = frame / (FRAMES - 1), mix = (key) => new THREE.Vector3(...cut.from[key]).lerp(new THREE.Vector3(...cut.to[key]), at);
    cameras[index].position.copy(mix(0)); cameras[index].lookAt(mix(1)); cameras[index].updateMatrixWorld();
  });
  const rigs = cameras.map(() => {
    const d = 0.45, h = d * Math.tan(THREE.MathUtils.degToRad(FOV / 2)), w = h * ASPECT, c = [[-w, h, -d], [w, h, -d], [w, -h, -d], [-w, -h, -d]];
    const rig = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(c.flatMap((corner, i) => [[0, 0, 0], corner, corner, c[(i + 1) % 4]]).map((p) => new THREE.Vector3(...p))), new THREE.LineBasicMaterial({ color: "#ff8a3c" }));
    scene.add(rig);
    return rig;
  });

  const director = new THREE.PerspectiveCamera(48, 1, 0.05, 60), dirView = stage.querySelector(".dir");
  director.position.set(2.1, 2.05, 4.3);
  const orbit = new OrbitControls(director, dirView);
  orbit.target.set(0.9, 0.8, 0.2); orbit.enableZoom = false; orbit.enablePan = false; orbit.minPolarAngle = 1.1; orbit.maxPolarAngle = 1.5; orbit.minAzimuthAngle = -0.6; orbit.maxAzimuthAngle = 0.35; orbit.update(); // The limits keep the view inside the room.
  dirView.style.touchAction = "pan-y";

  // Masks: changed things are white, everything else black and still hides what is behind it.
  const black = new THREE.MeshBasicMaterial({ color: 0, side: THREE.DoubleSide, toneMapped: false }), white = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, toneMapped: false });
  const ghost = new THREE.MeshBasicMaterial({ color: "#ff8a3c", transparent: true, opacity: 0.35, depthWrite: false });
  const everything = [...roomMeshes, ...a.meshes, ...b.meshes, ...approved.meshes, ...box.meshes];
  const looks = new Map(everything.map((mesh) => [mesh, mesh.material]));
  const target = () => new THREE.WebGLRenderTarget(MASK_W, MASK_H, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const before = target(), after = target(), probe = target(), unions = cameras.map(target);
  const quad = (fragment, uniforms, extra) => {
    const flat = new THREE.Scene(), material = new THREE.ShaderMaterial({ uniforms, depthTest: false, depthWrite: false, toneMapped: false, ...extra,
      vertexShader: "varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}", fragmentShader: fragment });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    plane.frustumCulled = false; flat.add(plane);
    return { flat, uniforms };
  };
  const eye = new THREE.Camera();
  // The generated clips grew their masks by 8 of 1344 pixels, which is 1.33 of 224.
  const union = quad(`varying vec2 v;uniform sampler2D x,y;void main(){float m=0.;for(int i=-1;i<2;i++)for(int j=-1;j<2;j++){vec2 o=vec2(float(i)/${MASK_W}.,float(j)/${MASK_H}.)*1.33;m=max(m,max(texture2D(x,v+o).r,texture2D(y,v+o).r));}gl_FragColor=vec4(vec3(step(.5,m)),1.);}`, { x: { value: before.texture }, y: { value: after.texture } });
  const tint = quad("varying vec2 v;uniform sampler2D x;void main(){float m=smoothstep(.3,.7,texture2D(x,v).r);gl_FragColor=vec4(mix(vec3(.02,.06,.07),vec3(1.,.54,.235),m),mix(.3,.42,m));}", { x: { value: null } }, { transparent: true });

  const pixels = new Uint8Array(MASK_W * MASK_H * 4);
  const count = (where) => { renderer.readRenderTargetPixels(where, 0, 0, MASK_W, MASK_H, pixels); let sum = 0; for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 127) sum++; return sum; };
  const drawMask = (where, camera, shown, lit, alone = false) => {
    for (const mesh of everything) { mesh.material = lit.includes(mesh) ? white : black; mesh.visible = shown.includes(mesh) || (!alone && looks.has(mesh) && roomSet.has(mesh)); }
    rigs.forEach((rig) => { rig.visible = false; });
    renderer.setRenderTarget(where); renderer.setClearColor(0, 1); renderer.clear(); renderer.render(scene, camera);
  };
  const roomSet = new Set(roomMeshes);
  const stats = CUTS.map(() => ({ area: 0, hidden: 0 }));
  const measure = () => {
    const boxes = edit.box ? box.meshes : [], lit = [...(moved() ? b.meshes : []), ...boxes];
    cameras.forEach((camera, index) => {
      drawMask(before, camera, [...a.meshes, ...approved.meshes], moved() ? approved.meshes : []);
      drawMask(after, camera, [...a.meshes, ...b.meshes, ...boxes], lit);
      renderer.setRenderTarget(unions[index]); renderer.render(union.flat, eye);
      stats[index].area = count(unions[index]) / (MASK_W * MASK_H);
      drawMask(probe, camera, [...a.meshes, ...b.meshes, ...boxes], b.meshes);
      const visible = count(probe);
      drawMask(probe, camera, b.meshes, b.meshes, true);
      const whole = count(probe);
      stats[index].hidden = whole ? Math.max(0, 1 - visible / whole) : 0;
    });
    renderer.setRenderTarget(null);
  };
  const beauty = () => {
    for (const mesh of everything) { mesh.material = looks.get(mesh); mesh.visible = true; }
    box.meshes[0].visible = edit.box;
  };

  const rect = (element) => {
    const outer = canvas.getBoundingClientRect(), inner = element.getBoundingClientRect();
    return [inner.left - outer.left, outer.bottom - inner.bottom, inner.width, inner.height];
  };
  const views = [stage.querySelector(".c1"), stage.querySelector(".c2")];
  const render = () => {
    const { clientWidth, clientHeight } = canvas;
    renderer.setSize(clientWidth, clientHeight, false);
    renderer.setClearColor(0, 0); renderer.setScissorTest(false); renderer.setViewport(0, 0, clientWidth, clientHeight); renderer.clear(); renderer.setScissorTest(true);
    const into = (element, camera) => { const r = rect(element); renderer.setViewport(...r); renderer.setScissor(...r); renderer.render(scene, camera); };
    beauty();
    approved.meshes.forEach((mesh) => { mesh.visible = false; });
    rigs.forEach((rig) => { rig.visible = false; });
    views.forEach((view, index) => { renderer.clearDepth(); into(view, cameras[index]); tint.uniforms.x.value = unions[index].texture; renderer.render(tint.flat, eye); });
    approved.meshes.forEach((mesh) => { mesh.visible = moved(); mesh.material = ghost; });
    rigs.forEach((rig, index) => { rig.visible = cameras[index].position.distanceTo(director.position) > 1.5; rig.position.copy(cameras[index].position); rig.quaternion.copy(cameras[index].quaternion); });
    const [, , width, height] = rect(dirView);
    director.aspect = width / height; director.updateProjectionMatrix(); into(dirView, director);
    renderer.setScissorTest(false);
  };

  $("cuts").innerHTML = CUTS.map((cut) => `<div><h3>${cut.name}</h3><div class="bar"><i></i></div><dl><div><dd></dd><dt>${say("Area to regenerate", "다시 만들 영역")}</dt></div><div><dd></dd><dt>${say("Of the man is hidden", "남자가 가려진 비율")}</dt></div></dl></div>`).join("");
  const report = () => [...$("cuts").children].forEach((cell, index) => {
    const [area, hidden] = cell.querySelectorAll("dd");
    area.textContent = `${(stats[index].area * 100).toFixed(1)}%`; hidden.textContent = `${Math.round(stats[index].hidden * 100)}%`;
    cell.querySelector("i").style.width = area.textContent;
  });

  let frame = 0, clock = 0, last = 0, lastMask = -1e9, dirty = true, seen = false;
  let playing = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const scrub = $("scrub"), playButton = $("scenePlay");
  const sync = () => {
    document.querySelectorAll("[data-act]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.act === edit.clip)));
    $("box").setAttribute("aria-pressed", String(edit.box)); $("box").textContent = edit.box ? say("Remove the box", "상자 치우기") : say("Add a box", "상자 놓기");
    playButton.textContent = playing ? say("Pause", "일시정지") : say("Play", "재생");
    dirty = true;
  };
  const apply = (at) => {
    frame = at; b.clip = edit.clip; b.place = edit.place;
    pose(a, at); pose(b, at); pose(approved, at); aim(at);
    box.meshes[0].position.set(edit.boxPlace[0], 0.25, edit.boxPlace[1]);
    scene.updateMatrixWorld();
  };
  document.querySelectorAll("[data-act]").forEach((button) => button.onclick = () => { edit.clip = button.dataset.act; sync(); });
  $("box").onclick = () => { edit.box = !edit.box; sync(); };
  $("behind").onclick = () => { edit.place = [0.95, -1.35]; sync(); };
  $("reset").onclick = () => { Object.assign(edit, { clip: "bow", place: [...HOME.b], box: false, boxPlace: [...HOME.box] }); sync(); };
  playButton.onclick = () => { playing = !playing; sync(); };
  scrub.oninput = () => { playing = false; clock = scrub.value / FPS; sync(); };

  // Dragging: the man and the box slide on the floor. Anywhere else turns the view.
  const ray = new THREE.Raycaster(), floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit = new THREE.Vector3();
  const reach = new THREE.Box3();
  const point = (event) => { const r = dirView.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, 1 - ((event.clientY - r.top) / r.height) * 2), director); };
  const grabbed = () => {
    const over = (x, z, half, height) => ray.ray.intersectBox(reach.set(new THREE.Vector3(x - half, 0, z - half), new THREE.Vector3(x + half, height, z + half)), hit)?.distanceTo(director.position) ?? Infinity;
    const man = over(...edit.place, 0.3, 1.75), crate = edit.box ? over(...edit.boxPlace, 0.33, 0.5) : Infinity;
    return man === Infinity && crate === Infinity ? null : man < crate ? "place" : "boxPlace";
  };
  let held = null, offset = [0, 0];
  dirView.addEventListener("pointerdown", (event) => {
    point(event); held = grabbed();
    if (!held || !ray.ray.intersectPlane(floor, hit)) { held = null; return; }
    offset = [edit[held][0] - hit.x, edit[held][1] - hit.z];
    event.stopImmediatePropagation(); dirView.setPointerCapture(event.pointerId);
  }, true);
  // A finger that starts on the man or the box drags it instead of scrolling the page.
  dirView.addEventListener("touchstart", (event) => { point(event.touches[0]); if (grabbed()) event.preventDefault(); }, { passive: false });
  dirView.addEventListener("pointermove", (event) => {
    if (!held) { point(event); dirView.style.cursor = grabbed() ? "move" : ""; return; }
    point(event);
    if (ray.ray.intersectPlane(floor, hit)) edit[held] = [THREE.MathUtils.clamp(hit.x + offset[0], -0.6, 2.6), THREE.MathUtils.clamp(hit.z + offset[1], -1.6, 1.4)];
    dirty = true;
  });
  const drop = () => { held = null; };
  dirView.addEventListener("pointerup", drop); dirView.addEventListener("pointercancel", drop);

  new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; }).observe(stage);
  new ResizeObserver(() => { dirty = true; }).observe(stage);
  orbit.addEventListener("change", () => { dirty = true; });
  apply(0); sync(); loading.hidden = true;
  renderer.setAnimationLoop((now) => {
    const passed = Math.min(0.1, (now - last) / 1000); last = now;
    if (!seen) return;
    if (playing) clock = (clock + passed) % (FRAMES / FPS);
    const at = Math.min(FRAMES - 1, Math.floor(clock * FPS));
    if (at === frame && !dirty) return;
    apply(at); scrub.value = String(at);
    if (now - lastMask > 120 || (!playing && dirty)) { measure(); report(); lastMask = now; }
    dirty = false; render();
  });
  // Read by scripts/check.mjs to compare cut 1 with the mask of the generated clip.
  window.demoAreas = () => Array.from({ length: FRAMES / 8 }, (_, i) => { apply(i * 8); measure(); return stats.map((s) => s.area); });
};

const wait = new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting) return;
  wait.disconnect();
  start().catch((error) => { console.error(error); loading.hidden = false; loading.textContent = say("The 3D scene could not open in this browser. You can still watch the videos above.", "이 브라우저에서 3D 씬을 열지 못했습니다. 위의 영상은 그대로 볼 수 있습니다."); });
}, { rootMargin: "600px" });
wait.observe(stage);
