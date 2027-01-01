// Draws an atlas video (see scripts/build_media.py). One video element feeds every picture, so they stay in step.
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const korean = document.documentElement.lang === "ko";
const say = (en, ko) => korean ? ko : en;
const EDITS = {
  motion: {
    src: "media/motion.mp4", rows: 4,
    split: say("In the approved clip the man bows. In the edited clip he waves. Drag the line to compare.", "승인본에서는 남자가 허리를 숙여 인사합니다. 수정본에서는 손을 흔듭니다. 가운데 선을 끌어 비교해 보세요."),
    mask: say("Orange is the area we regenerated, 8.0% of the frame on average. It covers where the man is before and after the edit, calculated from the 3D scene for every frame.", "주황색이 다시 만든 영역입니다. 화면의 평균 8.0%이고, 3D 씬에서 수정 전후 남자의 위치를 합쳐 프레임마다 계산했습니다."),
    diff: say("Orange marks pixels that differ from the approved clip. Outside the edit area, 0.03% changed.", "주황색이 승인본과 달라진 픽셀입니다. 수정 영역 밖에서는 0.03%입니다."),
    h1: say("We changed one motion.", "남자의 동작만 바꿨습니다."),
  },
  remove: {
    src: "media/remove.mp4", rows: 2.5,
    split: say("We removed the clear box from the floor in front of the woman. Drag the line to compare.", "여자 앞 바닥에 있던 투명한 상자를 지웠습니다. 가운데 선을 끌어 비교해 보세요."),
    mask: say("Orange is the area we regenerated, 1.5% of the frame on average. It comes from the position of the box in the 3D scene.", "주황색이 다시 만든 영역입니다. 화면의 평균 1.5%이고, 3D 씬에 있는 상자의 위치에서 계산했습니다."),
    diff: say("Orange marks pixels that differ from the approved clip. Outside the edit area, 0.02% changed.", "주황색이 승인본과 달라진 픽셀입니다. 수정 영역 밖에서는 0.02%입니다."),
    h1: say("We removed one box.", "바닥의 상자만 지웠습니다."),
  },
};
const VERT = "attribute vec2 p;varying vec2 v;void main(){v=vec2(p.x,1.-p.y);gl_Position=vec4(p*2.-1.,0.,1.);}";
// Row offsets are in units of one full-size picture. Samples keep half a pixel clear of a tile's edge.
const FRAG = `precision highp float;varying vec2 v;uniform sampler2D t;uniform float rows,wipe;uniform int mode;
vec3 row(float r){return texture2D(t,vec2(v.x,(r+clamp(v.y,.002,.998))/rows)).rgb;}
float tile(float x,float y){return texture2D(t,vec2((x+clamp(v.x,.002,.998))*.5,(y+clamp(v.y,.004,.996)*.5)/rows)).g;}
void main(){vec3 hot=vec3(1.,.54,.235),c;float full=rows>3.?1.:0.;
if(mode==0){c=v.x<wipe?row(0.):row(1.);if(abs(v.x-wipe)<.0015)c=vec3(1.);}
else if(mode==1){float m=smoothstep(.35,.65,tile(0.,2.+full));c=mix(row(1.)*.62,mix(row(1.),hot,.5),m);}
else{float d=mode==2?tile(1.,2.+full):tile(0.,3.5);vec3 b=row(mode==2?1.:2.);c=mix(vec3(dot(b,vec3(.3,.59,.11)))*.5,hot,smoothstep(.12,.7,d));}
gl_FragColor=vec4(c,1.);}`;

const video = Object.assign(document.createElement("video"), { muted: true, loop: true, playsInline: true, preload: "auto" });
const proof = Object.assign(document.createElement("video"), { muted: true, loop: true, playsInline: true, preload: "none" });
const $ = (id) => document.getElementById(id);

const picture = (canvas, source, state) => {
  const gl = canvas.getContext("webgl", { antialias: false });
  if (!gl) return;
  const program = gl.createProgram();
  for (const [type, text] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text); gl.compileShader(shader); gl.attachShader(program, shader);
  }
  gl.linkProgram(program); gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.bindAttribLocation(program, 0, "p"); gl.vertexAttribPointer(gl.getAttribLocation(program, "p"), 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [key, value] of [["WRAP_S", "CLAMP_TO_EDGE"], ["WRAP_T", "CLAMP_TO_EDGE"], ["MIN_FILTER", "LINEAR"], ["MAG_FILTER", "LINEAR"]])
    gl.texParameteri(gl.TEXTURE_2D, gl[`TEXTURE_${key}`], gl[value]);
  const at = Object.fromEntries(["rows", "wipe", "mode"].map((name) => [name, gl.getUniformLocation(program, name)]));
  let seen = false, drawn = -1, last = "";
  new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; if (seen && source.preload === "none") { source.preload = "auto"; if (!still) source.play().catch(() => {}); } }, { rootMargin: "200px" }).observe(canvas);
  const draw = () => {
    requestAnimationFrame(draw);
    const now = state(), key = `${now.mode}/${now.wipe}/${source.src}`;
    if (!seen || source.readyState < 2 || (drawn === source.currentTime && key === last)) return;
    if (drawn !== source.currentTime || !last.endsWith(source.src)) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
    drawn = source.currentTime; last = key;
    gl.uniform1f(at.rows, now.rows); gl.uniform1f(at.wipe, now.wipe); gl.uniform1i(at.mode, now.mode);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  draw();
};

const hero = $("hero"), wipe = $("wipe"), play = $("play");
let edit = "motion", mode = "split";
const press = (selector, match) => document.querySelectorAll(selector).forEach((button) => button.setAttribute("aria-pressed", String(match(button))));
const show = () => {
  hero.dataset.mode = mode;
  $("heroCap").textContent = EDITS[edit][mode];
  document.querySelector("h1").firstChild.data = EDITS[edit].h1;
  press("[data-edit]", (button) => button.dataset.edit === edit);
  press("[data-mode]:is(button)", (button) => button.dataset.mode === mode);
};
const load = () => { video.src = EDITS[edit].src; if (!still) video.play().catch(() => {}); };
document.querySelectorAll("button[data-edit]").forEach((button) => button.onclick = () => { if (edit !== button.dataset.edit) { edit = button.dataset.edit; load(); } show(); });
document.querySelectorAll("button[data-mode]").forEach((button) => button.onclick = () => { mode = button.dataset.mode; show(); });
const label = () => { play.textContent = video.paused ? say("Play", "재생") : say("Pause", "일시정지"); play.setAttribute("aria-label", play.textContent); };
video.onplay = video.onpause = label;
play.onclick = () => video.paused ? video.play() : video.pause();
// Until someone takes the line, it sweeps over the edited spot so both versions show.
let swept = !still;
const sweep = (now) => { if (!swept) return; wipe.value = String((edit === "motion" ? 58 : 42) + 17 * Math.sin(now / 1400)); requestAnimationFrame(sweep); };
wipe.step = "0.1"; wipe.value = "58"; requestAnimationFrame(sweep);
wipe.oninput = () => { swept = false; };
const drag = (event) => { swept = false; const box = hero.getBoundingClientRect(); wipe.value = String(((event.clientX - box.left) / box.width) * 100); };
hero.onpointerdown = (event) => { if (mode !== "split" || event.target.closest("button,input")) return; hero.setPointerCapture(event.pointerId); drag(event); };
hero.onpointermove = (event) => { if (hero.hasPointerCapture(event.pointerId)) drag(event); };

proof.src = EDITS.motion.src;
picture(hero.querySelector("canvas"), video, () => ({ rows: EDITS[edit].rows, wipe: wipe.value / 100, mode: { split: 0, mask: 1, diff: 2 }[mode] }));
picture($("dOurs"), proof, () => ({ rows: 4, wipe: 0, mode: 2 }));
picture($("dFull"), proof, () => ({ rows: 4, wipe: 0, mode: 3 }));
load(); show(); label();
