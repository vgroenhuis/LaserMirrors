'use strict';
// Laser Mirrors AR: finds AprilTag cubes (tag16h5, 40 mm, one id on all faces, side tags turned
// a quarter turn per face) in a live camera image, keeps them while their tags are hidden,
// traces the laser from the laser cube over the mirror cubes and draws it as a glowing beam.
//
// Everything is computed in the camera frame (metres; x right, y down, z forward). "Up" is the
// table's normal, U, learnt from the side tags (their upright axis is accurate). Each cube is
// its centre c and its +X axis (horizontal); its +Z is U.
//
// Geometry (CAD generators, closer.ram.eemcs.utwente.nl): cube 40 mm with a 30 mm black tag
// square on each face. The laser holder's beam leaves the front face of its housing (19.5 mm from
// the tile's centre) along the tile's +X, 20 mm above the tile top; a mirror holder keeps a 40 mm
// disc upright along the tile's diagonal with its centre 20 mm above the tile top. Defaults: the
// laser points along the cube's +X, a mirror (and the reticle) reflects on its side facing (+X +Y)/sqrt(2), the wafer faces +X.

const $ = id => document.getElementById(id);
const HALF = 0.020, TAG = 0.030, R_MIRROR = 0.020, LASER_FRONT = 0.0195;

const VERSION = 'EUV v22 (2026-12-10)';   // bump on every release (and app.js?v= in index.html): shown in the HUD and on the start screen
document.getElementById('ver').textContent = VERSION;

// ---------- settings ----------
const DEFAULTS = {fov: 65, beamD: 9, rayD: 1.5, div: 3, rays: 15, refl: 70, sheet: 0.35, gain: 1, darken: 20, mask: true, beamH: 24.6, hold: 30, snap: 8, snapA: 3, maxLen: 1.5,
  margin: 30, confirm: 2, turned: true, edgeYaw: true, flat: true, autoFov: false, camdev: '', tags: false, rejected: false, camres: '1280x720', procw: '960'};
const load = (k, d) => { try { return Object.assign({}, d, JSON.parse(localStorage.getItem(k) || '{}')); } catch (e) { return Object.assign({}, d); } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
const S = load('euvMirrors.settings', DEFAULTS);
if (!S.autoFovOff) { S.autoFov = false; S.autoFovOff = true; save('euvMirrors.settings', S); }   // auto FOV is off by default now, also where it was saved on
// The standard set of cubes: #0 the source, #1 the wafer (where the light should end), #2 the
// reticle (the mask: a flat mirror, reflecting on its front only), #3-#6 curved mirrors (focal
// lengths in F_DEFAULT below); any other id is a mirror too.
const ROLE_DEFAULT = {0: 'laser', 1: 'wafer', 2: 'reticle'};
const defRole = id => ROLE_DEFAULT[id] || 'mirror';
// A 40 mm disc standing upright in a slotted cradle (CAD generators, game tiles): the mirror holder
// and the mask holder (reticle: the mirror with a mask in front) have it on the diagonal, facing
// (+X +Y); the wafer holder has it along Y, facing +X. discAngle: the disc's tangent from +X.
const DISC_ROLES = new Set(['mirror', 'reticle', 'wafer']);
const discAngle = role => role === 'wafer' ? -Math.PI / 2 : -Math.PI / 4;
// The disc's tangent from the tile's +X as the light sees it: the tile's turn and, on a mirror or the reticle, the panel's tilt trim
// (the real disc, as drawn into the depth buffer, keeps its holder's angle).
const discRot = cfg => discAngle(cfg.role) + cfg.turn * Math.PI / 2 + (cfg.role === 'wafer' ? 0 : (cfg.tilt || 0) * Math.PI / 180);
const reflOf = cfg => (cfg.refl !== undefined ? cfg.refl : S.refl) / 100;   // the share of light a mirror reflects
const CFG = load('euvMirrors.cubes', load('laserMirrors.cubes', {}));   // starts from the laser app's cube setup (roles, turns)   // id -> {role: 'laser'|'mirror'|'reticle'|'wafer'|'none', turn: 0..3, oneSide, f}
if (CFG._v !== 2) {   // the standard set changed (cubes #0-#6): their roles and focal lengths start afresh, turns are kept
  for (const k of Object.keys(CFG)) if (+k <= 6 && CFG[k]) { CFG[k] = Object.assign({}, CFG[k], {role: defRole(+k)}); delete CFG[k].f; if (+k === 2) CFG[k].oneSide = true; }
  CFG._v = 2; save('euvMirrors.cubes', CFG);
}
const cubeCfg = id => CFG[id] || {role: defRole(id), turn: 0, oneSide: id !== 0};

for (const k of Object.keys(DEFAULTS)) {
  const el = $(k); if (!el) continue;
  if (el.type === 'checkbox') el.checked = !!S[k]; else el.value = S[k];
  const show = () => { const sp = document.querySelector(`[data-for="${k}"]`); if (sp) sp.textContent = el.value; };
  show();
  el.addEventListener('input', () => {
    S[k] = el.type === 'checkbox' ? el.checked : (el.tagName === 'SELECT' ? el.value : parseFloat(el.value));
    if (!Number.isFinite(S[k]) && el.type !== 'checkbox' && el.tagName !== 'SELECT') S[k] = DEFAULTS[k];
    show(); save('euvMirrors.settings', S);
    if (k === 'camres' && stream) startCamera();
  });
}

// ---------- small vector helpers ----------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp3 = (a, b, t) => add(a, mul(sub(b, a), t));
const horiz = (v, U) => norm(sub(v, mul(U, dot(v, U))));           // v projected on the table plane
const rotAbout = (v, U, a) => add(mul(v, Math.cos(a)), mul(cross(U, v), Math.sin(a)));  // v horizontal

// ---------- detector ----------
let api = null;
AprilTagWasm().then(M => {
  api = {M,
    init: M.cwrap('atagjs_init', 'number', []),
    opts: M.cwrap('atagjs_set_detector_options', 'number', Array(7).fill('number')),
    pose: M.cwrap('atagjs_set_pose_info', 'number', Array(4).fill('number')),
    buf: M.cwrap('atagjs_set_img_buffer', 'number', ['number', 'number', 'number']),
    size: M.cwrap('atagjs_set_tag_size', null, ['number', 'number']),
    detect: M.cwrap('atagjs_detect', 'number', [])};
  api.init();
  api.opts(1.5, 0.0, 1, 1, 0, 1, 0);   // decimate, sigma, threads, refine edges, max detections, pose, solutions (decimate 1.5: a small tag's thin white border survives; at 2 it lost tags or pulled a corner off)
  for (let i = 0; i < 30; i++) api.size(i, TAG);
  $('hud').textContent = 'Detector ready | ' + VERSION;
  if (pendingSource) { useSource(pendingSource); pendingSource = null; }
});
function readDetections() {
  const p = api.detect();
  const n = api.M.getValue(p, 'i32');
  if (!n) return [];
  const sp = api.M.getValue(p + 4, 'i32');
  return JSON.parse(new TextDecoder().decode(new Uint8Array(api.M.HEAPU8.buffer, sp, n)));
}

// ---------- sources: camera, video file, photo ----------
const video = $('cam');
let source = null, stream = null, facing = 'environment', pendingSource = null;
const srcSize = () => source ? (source.videoWidth !== undefined ? [source.videoWidth, source.videoHeight] : [source.naturalWidth, source.naturalHeight]) : [0, 0];
function useSource(el) {
  if (!api) { pendingSource = el; return; }
  source = el; $('start').style.display = 'none'; resetTracking();
}
// The field of view is kept per camera and resolution: a phone's lenses differ a lot (main about
// 65 degrees, ultra-wide over 100), and the browser may pick either one.
const FOVS = load('laserMirrors.fovs', {});
let camKey = null;
// A message across the top of the picture for a few seconds (the field of view in use, when the camera starts).
let toastTimer = null;
function toast(msg, ms) {
  const t = $('toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.style.display = 'none', ms);
}
function setFov(v, persist) {
  S.fov = Math.round(v * 10) / 10; $('fov').value = S.fov;
  document.querySelector('[data-for="fov"]').textContent = S.fov; save('euvMirrors.settings', S);
  if (persist && camKey) {
    FOVS[camKey] = S.fov; save('laserMirrors.fovs', FOVS);
    if (stream) listCameras(stream.getVideoTracks()[0].getSettings().deviceId);   // lens names follow the fitted FOV
  }
}
$('fov').addEventListener('input', () => { if (camKey) { FOVS[camKey] = S.fov; save('laserMirrors.fovs', FOVS); } });
// Cameras are offered as a side (back/front) and a lens on that side. Lenses are named from the
// browser's label where it says what they are (Safari: "Back Ultra Wide Camera"), otherwise from
// the field of view fitted for them earlier (Android only says "camera2 2, facing back").
function camFacing(d) {
  let f = '';
  try { f = (d.getCapabilities && d.getCapabilities().facingMode || [])[0] || ''; } catch (e) {}
  if (f === 'user' || f === 'environment') return f;
  if (/front|user|selfie|facetime/i.test(d.label)) return 'user';
  if (/back|rear|environment/i.test(d.label)) return 'environment';
  return '';
}
function lensName(d, n) {
  const l = d.label || '';
  if (/ultra ?wide/i.test(l)) return 'wide';
  if (/tele/i.test(l)) return 'tele';
  if (/triple|dual/i.test(l)) return 'auto-switching';
  let fov = 0;
  for (const k in FOVS) if (l && k.startsWith(l + '@')) {   // across the long side (FOV is across the width, maybe portrait)
    const [w, h] = k.slice(l.length + 1).split('x').map(Number), t = Math.tan(FOVS[k] * Math.PI / 360);
    fov = Math.max(fov, 360 / Math.PI * Math.atan(h > w ? t * h / w : t));
  }
  if (fov) return `${fov > 85 ? 'wide' : fov < 45 ? 'tele' : 'standard'} (${Math.round(fov)}°)`;
  if (/^(back|front) camera$/i.test(l.trim())) return 'standard';
  return n === 0 ? 'main' : `lens ${n + 1}`;
}
let cams = [];
async function listCameras(current) {
  try {
    cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput')
      .map(d => ({id: d.deviceId, label: d.label, facing: camFacing(d)}));
    const cur = cams.find(c => c.id === current);
    if (cur && cur.facing) facing = cur.facing;
    const side = $('camside'), sides = new Set(cams.map(c => c.facing));
    side.innerHTML = '';
    for (const [v, t] of [['environment', 'back'], ['user', 'front']])
      if (sides.has(v) || v === facing) { const o = document.createElement('option'); o.value = v; o.textContent = t; side.appendChild(o); }
    side.value = facing;
    side.style.display = side.options.length > 1 ? '' : 'none';
    const sel = $('camdev'); sel.innerHTML = '';
    const add = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); };
    add('', 'auto');
    const mine = cams.filter(c => c.facing === facing || !c.facing), used = {};
    mine.forEach((c, n) => {
      let t = lensName(c, n);
      used[t] = (used[t] || 0) + 1;
      if (used[t] > 1) t += ' ' + used[t];
      add(c.id, t);
    });
    sel.value = S.camdev && cur ? current : '';
    sel.title = cur ? `${cur.label}` : '';
    $('camdevL').style.display = mine.length > 1 ? '' : 'none';
  } catch (e) {}
}
async function startCamera() {
  try {
    if (stream) stream.getTracks().forEach(t => t.stop());
    const [w, h] = S.camres.split('x').map(Number);
    const which = S.camdev ? {deviceId: {exact: S.camdev}} : {facingMode: facing};
    try { stream = await navigator.mediaDevices.getUserMedia({video: {...which, width: {ideal: w}, height: {ideal: h}}, audio: false}); }
    catch (e) {
      if (!S.camdev) throw e;
      S.camdev = ''; save('euvMirrors.settings', S);   // that camera is gone: the default one
      stream = await navigator.mediaDevices.getUserMedia({video: {facingMode: facing, width: {ideal: w}, height: {ideal: h}}, audio: false});
    }
    const track = stream.getVideoTracks()[0], st = track.getSettings();
    camKey = `${track.label || st.deviceId || 'camera'}@${st.width}x${st.height}`;
    if (FOVS[camKey]) setFov(FOVS[camKey]);
    const lens = st.width && st.height ? ` at ${st.width}x${st.height}` : '';
    toast(FOVS[camKey] ? `Camera FOV ${S.fov}° (calibrated earlier for this camera${lens})`
      : `Camera FOV ${S.fov}° (not yet calibrated for this camera${lens}: ${S.autoFov ? 'auto FOV fits it once a cube shows two side faces' : 'tap Calibrate FOV'})`, 7000);
    autoFov.pairs = []; autoFov.newPairs = 0;
    listCameras(st.deviceId);
    video.srcObject = stream; video.src = '';
    await video.play();
    useSource(video);
  } catch (e) {
    $('err').textContent = 'Camera error: ' + e.message + (location.protocol === 'http:' && location.hostname !== 'localhost' ? ' (the camera needs HTTPS)' : '');
  }
}
function openFile(f) {
  if (!f) return;
  const url = URL.createObjectURL(f);
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  if (f.type.startsWith('image/')) { const img = new Image(); img.onload = () => useSource(img); img.src = url; }
  else { video.srcObject = null; video.src = url; video.play().then(() => useSource(video)).catch(e => $('err').textContent = e.message); }
}
$('go').onclick = startCamera;
$('camside').onchange = () => { facing = $('camside').value; S.camdev = ''; save('euvMirrors.settings', S); startCamera(); };
$('camdev').onchange = () => { S.camdev = $('camdev').value; save('euvMirrors.settings', S); startCamera(); };
$('goFile').onclick = $('openFile').onclick = () => $('file').click();
$('file').onchange = e => openFile(e.target.files[0]);
// ?src=<url of a photo or video> (testing)
const qs = new URLSearchParams(location.search).get('src');
if (qs) {
  if (/\.(mp4|webm|mov)$/i.test(qs)) { video.src = qs; video.play().then(() => useSource(video)); }
  else { const img = new Image(); img.onload = () => useSource(img); img.src = qs; }
}

// ---------- settings panel, fullscreen ----------
function setPanel(open) {
  $('bar').classList.toggle('collapsed', !open);
  $('panelBtn').innerHTML = open ? 'Settings &#9662;' : 'Settings &#9652;';
  save('laserMirrors.panel', {open});
}
setPanel(load('laserMirrors.panel', {open: innerWidth >= 900}).open);
$('panelBtn').onclick = () => setPanel($('bar').classList.contains('collapsed'));
const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
if (!(document.fullscreenEnabled || document.webkitFullscreenEnabled)) { $('fs').disabled = true; $('fsLabel').classList.add('off'); }
const syncFs = () => { $('fs').checked = !!fsElement(); };
$('fs').onchange = () => {
  const r = document.documentElement;
  try {
    if ($('fs').checked) (r.requestFullscreen ? r.requestFullscreen() : r.webkitRequestFullscreen())?.catch?.(syncFs);
    else if (fsElement()) (document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen())?.catch?.(syncFs);
  } catch (e) {}
  setTimeout(syncFs, 1000);
};
['fullscreenchange', 'webkitfullscreenchange'].forEach(ev => document.addEventListener(ev, syncFs));
$('reset').onclick = resetTracking;

// ---------- screenshot: the video with beams and overlay, as shown, downloaded as a JPEG ----------
// Taken right after drawing in the same frame (the WebGL picture is gone once it is on screen).
let wantShot = false;
const SHOT_LABEL = '&#128247; Save picture';
function shotState(text, ms) {
  const b = $('shot'); b.disabled = !!text && !ms; b.innerHTML = text || SHOT_LABEL;
  if (ms) setTimeout(() => { b.disabled = false; b.innerHTML = SHOT_LABEL; }, ms);
}
$('shot').onclick = () => {
  if (!source || wantShot) return;
  wantShot = true; shotState('&#8987; Preparing...');           // right away: encoding takes a moment
  const f = $('flash'); f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');   // shutter flash
};
function saveShot(DW, DH) {
  const c = document.createElement('canvas'); c.width = DW; c.height = DH;
  const x = c.getContext('2d'); x.drawImage(glc, 0, 0); x.drawImage(ov, 0, 0);
  const p = n => String(n).padStart(2, '0'), d = new Date();
  const name = `laser-mirrors-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.jpg`;
  c.toBlob(b => {
    if (!b) { shotState('Failed', 1500); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    shotState('&#10003; Saved', 1200);
  }, 'image/jpeg', 0.92);
}

// ---------- video clip: the composed picture (video, beams, overlay) recorded for a few seconds ----------
// Every frame the WebGL picture and the overlay are drawn onto one canvas (right after drawing, as
// for a picture), whose stream is recorded. Stops by itself after CLIP_S seconds, then downloads.
const CLIP_S = 5;
let rec = null;   // {canvas, ctx, mr, chunks, t0, timer}
const REC_LABEL = '&#9210; Record clip';
function clipType() {
  for (const t of ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'])
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(t)) return t;
  return '';
}
function startClip() {
  if (!source || rec) return;
  const type = clipType();
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) { $('rec').innerHTML = 'Not supported'; setTimeout(() => $('rec').innerHTML = REC_LABEL, 2000); return; }
  const canvas = document.createElement('canvas');
  canvas.width = glc.width & ~1; canvas.height = glc.height & ~1;   // even sizes for the video encoder
  const ctx = canvas.getContext('2d');   // filled from the frame loop only: outside it the WebGL canvas reads back empty
  const pixels = canvas.width * canvas.height;
  const mr = new MediaRecorder(canvas.captureStream(30), {mimeType: type || undefined, videoBitsPerSecond: Math.min(6e6, Math.max(2e6, pixels * 4))});
  rec = {canvas, ctx, mr, chunks: [], t0: performance.now()};
  mr.ondataavailable = e => { if (e.data && e.data.size) rec.chunks.push(e.data); };
  mr.onstop = () => {
    const blob = new Blob(rec.chunks, {type: mr.mimeType || type || 'video/webm'});
    const ext = /mp4/.test(blob.type) ? 'mp4' : 'webm';
    const p = n => String(n).padStart(2, '0'), d = new Date();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `laser-mirrors-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
    clearInterval(rec.timer); rec = null;
    $('rec').classList.remove('on'); $('rec').innerHTML = '&#10003; Saved';
    setTimeout(() => { if (!rec) $('rec').innerHTML = REC_LABEL; }, 1500);
  };
  $('rec').classList.add('on');
  const tick = () => {
    if (!rec) return;
    const left = Math.max(0, CLIP_S - (performance.now() - rec.t0) / 1000);
    $('rec').innerHTML = `&#9209; Stop (${left.toFixed(0)} s)`;
    if (left <= 0) stopClip();
  };
  rec.timer = setInterval(tick, 200); tick();
}
function stopClip() {
  if (!rec) return;
  clearInterval(rec.timer);
  if (rec.mr.state === 'inactive') { rec = null; $('rec').classList.remove('on'); $('rec').innerHTML = REC_LABEL; return; }
  $('rec').innerHTML = '&#8987; Saving...';
  rec.mr.stop();
}
$('rec').onclick = () => rec ? stopClip() : startClip();
function recordFrame() {   // right after drawing, every frame
  if (!rec || rec.mr.state === 'stopping' || (rec.mr.state === 'inactive' && rec.started)) return;
  rec.ctx.drawImage(glc, 0, 0, rec.canvas.width, rec.canvas.height);
  rec.ctx.drawImage(ov, 0, 0, rec.canvas.width, rec.canvas.height);
  if (!rec.started) { rec.started = true; rec.mr.start(500); rec.t0 = performance.now(); }   // first frame is a full one
}

// ---------- tracking ----------
const UP0 = norm([0, -0.77, -0.64]);   // camera looking down at the table about 40 degrees
let U = UP0.slice(), uSeen = false, upTime = -1e9;   // upTime: when U was last found from tags
// The table plane: dot(U, p) = tableH for points on it (camera at the origin). Found in every frame (see refineTable).
let tableH = null;
let layoutFrame = null;   // the last camera -> world fit of the layout (see detectAndTrack)
const tracks = new Map();   // id -> {c, X, n (frames seen in a row), confirmed, lastSeen, seenNow}
let lastTags = [];          // for drawing: [{id, corners (display px), face, ok}]
function resetTracking() { tracks.clear(); imprints.clear(); bestScore.clear(); U = UP0.slice(); uSeen = false; tableH = null; layoutFrame = null; selected = null; hideCfg(); }

// One tag sighting -> the cube's centre and +X axis, or null. The tag frame (AprilTag): x right,
// y down, z into the tag; R[j] is axis j in camera coordinates.
// The face's horizontal direction from the tag's horizontal edges in the image, given the table's
// normal U (cam: focal length and centre of the processed picture). An image line and the camera
// centre span a plane (normal nl); a horizontal 3D line in it runs along U x nl. Unlike the tag's
// own pose, this does not depend on its depth tilt, which is poorly known for a tag seen face-on
// (a few degrees there are centimetres at the next mirror). r0: the pose's estimate (sign, which
// edges are horizontal). Returns null when the view is too flat to tell.
function edgeHeading(d, r0, cam) {
  const c = d.corners.map(p => [p.x - cam.cx, p.y - cam.cy]);
  const pr = P => [cam.f * P[0] / P[2], cam.f * P[1] / P[2]];
  const t = d.pose.t, p0 = pr(t), ph = pr(add(t, mul(r0, 0.01))), pv = pr(add(t, mul(U, 0.01)));
  const h2 = [ph[0] - p0[0], ph[1] - p0[1]], v2 = [pv[0] - p0[0], pv[1] - p0[1]];
  const cos2 = (a, b) => Math.abs(a[0] * b[0] + a[1] * b[1]) / (Math.hypot(...a) * Math.hypot(...b) || 1);
  let acc = [0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4], e = [b[0] - a[0], b[1] - a[1]];
    if (cos2(e, h2) <= cos2(e, v2)) continue;          // a vertical edge
    const nl = norm(cross([a[0] / cam.f, a[1] / cam.f, 1], [b[0] / cam.f, b[1] / cam.f, 1]));
    let dv = cross(U, nl); const s = len(dv);
    if (s < 0.15) return null;                         // camera nearly level with the table
    dv = mul(dv, 1 / s); if (dot(dv, r0) < 0) dv = mul(dv, -1);
    acc = add(acc, mul(dv, Math.hypot(...e) * s));
  }
  if (len(acc) < 1e-9) return null;
  const r = horiz(acc, U);
  return dot(r, r0) > Math.cos(45 * Math.PI / 180) ? r : null;   // far off even the pose: distrust
}

function cubeFromTag(d, prevX, cam) {
  const xt = d.pose.R[0], yt = d.pose.R[1], zt = d.pose.R[2], t = d.pose.t;
  // Only side faces: every cube carries a laser or mirror tile on top, which covers its top tag.
  // Side face k (+X, +Y, -X, -Y counterclockwise from above), tag turned k quarter turns
  // counterclockwise as seen from outside (when turned): the cube's +Z in tag axes is
  // sin(th) x_t - cos(th) y_t, the face's horizontal "right" is cos(th) x_t + sin(th) y_t.
  let k = 0;
  if (S.turned) {
    let best = -2;
    for (let i = 0; i < 4; i++) {
      const th = i * Math.PI / 2;
      const z = add(mul(xt, Math.sin(th)), mul(yt, -Math.cos(th)));
      if (dot(z, U) > best) { best = dot(z, U); k = i; }
    }
  }
  const th = S.turned ? k * Math.PI / 2 : 0;
  const Z = norm(add(mul(xt, Math.sin(th)), mul(yt, -Math.cos(th))));
  if (dot(Z, U) < 0.5) return null;                    // tilted far off the table's normal: not an upright cube
  let r = horiz(add(mul(xt, Math.cos(th)), mul(yt, Math.sin(th))), U);
  if (cam && S.edgeYaw) r = edgeHeading(d, r, cam) || r;
  const n = norm(cross(r, U));                         // outward normal, horizontal
  let X;
  if (S.turned) X = rotAbout(n, U, -k * Math.PI / 2);
  else {                                               // the four sides look alike: keep the heading closest to the last one
    k = 0; X = n;
    if (prevX) for (let i = 1; i < 4; i++) { const Xi = rotAbout(n, U, -i * Math.PI / 2); if (dot(Xi, prevX) > dot(X, prevX)) { X = Xi; k = i; } }
  }
  // Weight: a tag seen at a steep angle is squeezed to a few pixels across, so its corners, and with
  // them its heading and the cube centre it gives, are much less certain. It counts with the square of
  // the cosine of its viewing angle; otherwise a face just turning into view pulls the cube aside.
  const cv = Math.max(0.05, -dot(n, norm(t)));
  return {face: k, c: sub(t, mul(n, HALF)), X, Z, w: cv * cv};
}

// How far a tag's corners are from a true 30 mm square at the tag's fitted pose, relative to its
// size in the picture. Any four corners are some square in perspective, but with the focal length
// known they must fit one square: a corner pulled off the tag (its white border lost in a shadow,
// merged with a dark object next to it) cannot, and such a tag would tilt the whole cube.
function squareMisfit(d, f, cx, cy) {
  const R = d.pose.R, t = d.pose.t, h = TAG / 2;
  const proj = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([x, y]) => {
    const P = add(t, add(mul(R[0], x), mul(R[1], y)));
    return [f * P[0] / P[2] + cx, f * P[1] / P[2] + cy];
  });
  const c = d.corners;
  let worst = 0, side = 0;
  for (let i = 0; i < 4; i++) {
    worst = Math.max(worst, Math.min(...proj.map(q => Math.hypot(q[0] - c[i].x, q[1] - c[i].y))));
    side += Math.hypot(c[i].x - c[(i + 1) % 4].x, c[i].y - c[(i + 1) % 4].y) / 4;
  }
  return worst / side;
}

// The table plane in camera coordinates: dot(U, p) = tableH for points on it. It is found anew
// in every frame from that frame's tags only, since a hand-held camera moves and tilts all the time.
// U: first the detected tags' up axes; with two or more cubes in view, corrected from the cubes
// themselves: their centres all lie at one height, so U is square to the line between any two.
// (A tag's up axis tilts with its pose error, several degrees for a tag seen face-on from a low
// camera; the line between two cubes is known far better.) Least squares with the tags' axes as
// a weak prior; each cube's height counts by how well its distance is known (a tag's depth
// error grows with the square of its distance).
// seen: [[id, centre, X sum, weight, Z sum]] of the cubes detected in this frame.
const heightSigma = c => 0.002 * Math.max(1, (len(c) / 0.3) ** 2);   // m
function solve3(A, b) {
  const d = (a, b, c) => a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  const col = j => [A[0][j], A[1][j], A[2][j]], D = d(col(0), col(1), col(2));
  return [d(b, col(1), col(2)) / D, d(col(0), b, col(2)) / D, d(col(0), col(1), b) / D];
}
function refineTable(seen) {
  if (!seen.length) { tableH = null; return; }
  let Uf = [0, 0, 0];
  for (const o of seen) Uf = add(Uf, o[4]);
  Uf = norm(Uf);
  if (seen.length >= 2) {
    const lam = 400;                                     // prior: about 3 degrees
    const A = [[lam, 0, 0], [0, lam, 0], [0, 0, lam]];
    for (let i = 0; i < seen.length; i++) for (let j = i + 1; j < seen.length; j++) {
      const e = sub(seen[j][1], seen[i][1]), w = 1 / (heightSigma(seen[i][1]) ** 2 + heightSigma(seen[j][1]) ** 2);
      for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) A[r][q] += w * e[r] * e[q];
    }
    let Un = norm(solve3(A, mul(Uf, lam)));
    if (dot(Un, Uf) < 0) Un = mul(Un, -1);
    if (dot(Un, Uf) > Math.cos(25 * Math.PI / 180)) Uf = Un;   // far off the tags: a bad detection
  }
  U = Uf; uSeen = true;
  let sw = 0, sh = 0;
  for (const [, c] of seen) { const w = heightSigma(c) ** -2; sw += w; sh += w * (dot(c, U) - HALF); }
  tableH = sh / sw;
}

// All cubes stand on one flat table: put each cube centre at the same height above the table
// plane, so beams leave and meet cubes at one height and the cubes neither float nor sink. Only
// the height is set; moving a cube along its viewing ray to the plane instead would also fix its
// distance, but needs the table's tilt to well under a degree (at a 25 degree view, 1 degree is
// 15+ mm along the ray), worse than a tag's own depth. A correction over 15 mm means something
// does not fit (a cube held up, a misread tag): then the cube's own tags are trusted.
function onTable(c) {
  if (!S.flat || tableH === null) return c;
  const dh = dot(c, U) - (tableH + HALF);
  return Math.abs(dh) > 0.015 ? c : sub(c, mul(U, dh));
}

function detectAndTrack(now, pw, ph, sx) {
  const pctx = procCanvas.getContext('2d', {willReadFrequently: true});
  pctx.drawImage(source, 0, 0, pw, ph);
  const px = pctx.getImageData(0, 0, pw, ph).data;
  if (!gray || gray.length !== pw * ph) gray = new Uint8Array(pw * ph);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (px[i] * 77 + px[i + 1] * 150 + px[i + 2] * 29) >> 8;
  const f = (pw / 2) / Math.tan(S.fov * Math.PI / 360);
  api.pose(f, f, pw / 2, ph / 2);
  api.M.HEAPU8.set(gray, api.buf(pw, ph, pw));
  let dets = [];
  try { dets = readDetections(); } catch (e) { console.error(e); }

  const obs = new Map();   // id -> [cube sightings]
  lastTags = [];
  const okTag = d => {
    const c = d.corners, sides = c.map((p, i) => Math.hypot(p.x - c[(i + 1) % 4].x, p.y - c[(i + 1) % 4].y));
    return d.id <= 29 && d.margin >= S.margin && Math.min(...sides) >= 8 &&
      Math.min(...sides) / Math.max(...sides) > 0.3 && d.pose && d.pose.t[2] > 0 &&
      squareMisfit(d, f, pw / 2, ph / 2) < 0.04;   // good tags: under 0.02 (a pixel or two)
  };
  // Up, straight from this frame: a cube showing two side faces has its vertical edge along the
  // cross product of their normals. This needs no earlier estimate, so a wrong one (e.g. after a
  // frame with one face-on tag, which reads the same turned 90 degrees) cannot lock in.
  const cam = {f, cx: pw / 2, cy: ph / 2};
  const cand = dets.filter(okTag);
  const upFrom = list => {
    const normals = new Map();
    for (const d of list) {
      if (!normals.has(d.id)) normals.set(d.id, []);
      normals.get(d.id).push(mul(d.pose.R[2], -1));
    }
    let up = [0, 0, 0];
    for (const ns of normals.values()) for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
      if (Math.abs(dot(ns[i], ns[j])) > 0.3) continue;                // not two faces of one cube (90 +- 17 degrees)
      let v = cross(ns[i], ns[j]); const s = len(v);
      v = mul(v, 1 / s);
      const ref = uSeen && Math.abs(dot(v, U)) > 0.3 ? U : [0, -1, 0];   // camera held roughly upright
      if (dot(v, ref) < 0) v = mul(v, -1);
      up = add(up, mul(v, s));
    }
    return len(up) > 0.5 ? norm(up) : null;
  };
  const up2 = upFrom(cand);
  if (up2) U = up2;
  const sight = d => { const tr = tracks.get(d.id); return cubeFromTag(d, tr && tr.X, cam); };
  // A tag with a corner off (its white border lost in a shadow, merged with something dark next
  // to it) still decodes, but its pose tilts: the cube it gives leans 30-50 degrees, and can be read
  // as the wrong face. Every cube stands upright on the table, so a tag whose up axis is far from
  // the others' (or from the last frame's, with nothing else in view) is dropped, and up is found
  // again without it. Good tags stay within about 12 degrees, even on a distorted ultra-wide picture.
  const COS20 = Math.cos(20 * Math.PI / 180);
  let sights = cand.map(d => ({d, c: sight(d)})).filter(x => x.c);
  let ref = null;
  if (sights.length >= 2) {   // the sighting that agrees with most others, and the mean of those
    let bestN = 0, group = null;
    for (const a of sights) { const g = sights.filter(b => dot(a.c.Z, b.c.Z) > COS20); if (g.length > bestN) { bestN = g.length; group = g; } }
    if (bestN >= 2) ref = norm(group.reduce((z, x) => add(z, x.c.Z), [0, 0, 0]));
  }
  if (!ref) ref = up2 || (uSeen && now - upTime < 500 ? U : null);   // the camera turns little in half a second
  if (ref) {
    const bad = new Set(sights.filter(x => dot(x.c.Z, ref) <= COS20).map(x => x.d));
    if (bad.size) {
      U = upFrom(cand.filter(d => !bad.has(d))) || ref;
      sights = cand.filter(d => !bad.has(d)).map(d => ({d, c: sight(d)})).filter(x => x.c && dot(x.c.Z, U) > COS20);
    }
  }
  const good = new Map(sights.map(x => [x.d, x.c]));
  for (const d of dets) {
    const cube = good.get(d) || null;
    if (cube) {
      if (!obs.has(d.id)) obs.set(d.id, []);
      obs.get(d.id).push(cube);
    }
    lastTags.push({id: d.id, corners: d.corners.map(p => [p.x * sx, p.y * sx]), face: cube ? cube.face : -1, ok: !!cube});
  }
  const goodDets = dets.filter(d => d.id <= 29 && d.margin >= S.margin);
  if (calib) calibCollect(goodDets, pw, ph, now); else autoFovCollect(goodDets, pw, ph, now);

  const seen = [];   // [id, raw centre, X sum, weight, up-axis sum]
  for (const [id, list] of obs) {
    let W = 0, c = [0, 0, 0], X = [0, 0, 0], Z = [0, 0, 0];
    for (const o of list) { W += o.w; c = add(c, mul(o.c, o.w)); X = add(X, mul(o.X, o.w)); Z = add(Z, mul(o.Z, o.w)); }
    seen.push([id, mul(c, 1 / W), X, W, Z]);
  }
  refineTable(seen);
  if (seen.length) upTime = now;

  // The layout. A hand-held camera moves all the time, so a cube's place in camera coordinates says
  // little from one frame to the next; but the cubes stand still on the table, so their places
  // relative to each other do. Each cube's place (x, y) and heading are kept in a table-fixed frame
  // ("world", 2D in the table plane). Every frame the camera's place in it is fitted from the
  // cubes in view (their centres and headings, each counted by how well it is known), each cube's
  // measurement is turned into world coordinates and averaged into its kept pose, and the cubes
  // are drawn from the kept poses. Single tag poses jitter by millimetres and degrees, which turns
  // a beam visibly; averaged over frames it holds still. A cube that has really been moved shows a
  // large difference several frames in a row and is then placed afresh. Hidden cubes keep their
  // world pose and so stay put relative to the cubes in view.
  for (const tr of tracks.values()) { tr.seenNow = false; }
  const E1 = horiz(Math.abs(U[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1], U), E2 = cross(U, E1);
  const to2 = v => [dot(v, E1), dot(v, E2)];
  const meas = [];   // [id, tr, 2D place, heading, height (along U), weight of place]
  for (const [id, c0, X0] of seen) {
    const c = onTable(c0), X = horiz(X0, U);
    let tr = tracks.get(id);
    if (!tr) { tr = {c, X, n: 0, confirmed: false, mv: 0}; tracks.set(id, tr); }
    const X2 = to2(X);
    meas.push([id, tr, to2(c), Math.atan2(X2[1], X2[0]), dot(c, U), heightSigma(c) ** -2]);
    tr.n++; tr.lastSeen = now; tr.seenNow = true;
    if (tr.n >= S.confirm) tr.confirmed = true;
  }
  // Camera -> world for this frame: world = R(phi) p + T.
  const fitFrame = list => {
    if (!list.length) return null;
    let W = 0, pm = [0, 0], Pm = [0, 0];
    for (const m of list) { W += m[5]; pm = [pm[0] + m[5] * m[2][0], pm[1] + m[5] * m[2][1]]; Pm = [Pm[0] + m[5] * m[1].P[0], Pm[1] + m[5] * m[1].P[1]]; }
    pm = [pm[0] / W, pm[1] / W]; Pm = [Pm[0] / W, Pm[1] / W];
    let sc = 0, ss = 0;
    const wh = 1 / 0.035 ** 2;   // a heading is known to about 2 degrees
    for (const m of list) {
      const q = [m[2][0] - pm[0], m[2][1] - pm[1]], Q = [m[1].P[0] - Pm[0], m[1].P[1] - Pm[1]];
      sc += m[5] * (q[0] * Q[0] + q[1] * Q[1]); ss += m[5] * (q[0] * Q[1] - q[1] * Q[0]);   // centres (Procrustes)
      const da = m[1].th - m[3]; sc += wh * Math.cos(da); ss += wh * Math.sin(da);         // headings
    }
    const phi = Math.atan2(ss, sc), co = Math.cos(phi), si = Math.sin(phi);
    return {phi, co, si, T: [Pm[0] - (co * pm[0] - si * pm[1]), Pm[1] - (si * pm[0] + co * pm[1])]};
  };
  const toW = (F, p) => [F.co * p[0] - F.si * p[1] + F.T[0], F.si * p[0] + F.co * p[1] + F.T[1]];
  const fromW = (F, P) => { const d = [P[0] - F.T[0], P[1] - F.T[1]]; return [F.co * d[0] + F.si * d[1], -F.si * d[0] + F.co * d[1]]; };
  const angDiff = a => Math.atan2(Math.sin(a), Math.cos(a));
  const POS_TOL = 0.012, ANG_TOL = 6 * Math.PI / 180;
  const off = (F, m) => {   // how far a measurement is from the cube's kept pose: [m, rad]
    const P = toW(F, m[2]);
    return [Math.hypot(P[0] - m[1].P[0], P[1] - m[1].P[1]), Math.abs(angDiff(m[3] + F.phi - m[1].th))];
  };
  let anchors = meas.filter(m => m[1].P && m[1].confirmed);
  let F = fitFrame(anchors);
  if (F && anchors.length > 1) {   // a cube that was moved must not drag the frame: fit again without the misfits
    const fits = anchors.filter(m => { const [dp, da] = off(F, m); return dp < POS_TOL && da < ANG_TOL; });
    if (fits.length && fits.length < anchors.length) { anchors = fits; F = fitFrame(fits); }
  }
  if (!F) F = layoutFrame || {phi: 0, co: 1, si: 0, T: [0, 0]};   // nothing to go by: as in the last frame
  layoutFrame = F;
  const ALPHA = 0.15;   // averaging of a still cube's pose (about 7 frames)
  for (const m of meas) {
    const tr = m[1], Pm = toW(F, m[2]), thm = m[3] + F.phi;
    if (!tr.P) { tr.P = Pm; tr.th = thm; tr.mv = 0; }
    else {
      const [dp, da] = off(F, m);
      if (dp > POS_TOL || da > ANG_TOL) {
        if (++tr.mv >= 3) { tr.P = Pm; tr.th = thm; tr.mv = 0; }   // moved: start again from here
      } else {
        tr.mv = 0;
        tr.P = [tr.P[0] + ALPHA * (Pm[0] - tr.P[0]), tr.P[1] + ALPHA * (Pm[1] - tr.P[1])];
        tr.th += ALPHA * angDiff(thm - tr.th);
      }
    }
    tr.h = m[4];
  }
  // Every cube, seen or hidden, is drawn from its kept world pose.
  const hTable = tableH !== null && S.flat ? tableH + HALF : null;
  cam.w = pw; cam.h = ph;
  const anyTags = meas.length > 0;
  // a cube whose id is read but whose tags were all rejected (a misread corner) is still there
  const sawId = new Set(dets.filter(d => d.margin >= S.margin).map(d => d.id));
  for (const [id, tr] of tracks) {
    if (!tr.seenNow) {
      tr.n = 0;
      if (!tr.confirmed || (now - tr.lastSeen > S.hold * 1000 && !cubeCfg(id).lock)) { tracks.delete(id); continue; }   // a locked cube is kept however long it is hidden
    }
    if (tr.P) {
      const p = fromW(F, tr.P), a = tr.th - F.phi;
      const h = tr.seenNow ? tr.h : hTable !== null ? hTable : dot(tr.c, U);
      tr.c = add(add(mul(E1, p[0]), mul(E2, p[1])), mul(U, h));
      tr.X = add(mul(E1, Math.cos(a)), mul(E2, Math.sin(a)));
    } else { tr.X = horiz(tr.X, U); }
    if (tr.seenNow) { tr.expectSince = null; continue; }
    // a hidden cube where another cube is now seen cannot still be there
    let gone = false;
    for (const [id2, t2] of tracks) if (id2 !== id && t2.seenNow && len(sub(t2.c, tr.c)) < 0.035) { gone = true; break; }
    // A hidden cube with a tag that should be in plain view (well inside the picture, facing the
    // camera, large enough, not behind a cube in view) while other tags are read fine has been
    // taken away. A short grace time covers a hand passing in front of it.
    if (!gone && anyTags && !sawId.has(id) && !cubeCfg(id).lock && tagShouldShow(tr, id, cam)) {
      if (tr.expectSince == null) tr.expectSince = now;
      else if (now - tr.expectSince > 700) gone = true;
    } else tr.expectSince = null;
    if (gone) tracks.delete(id);
  }
}
// Would cube tr show a readable side tag in this frame? (Processed-picture pixels.)
function tagShouldShow(tr, id, cam) {
  const pr = P => [cam.f * P[0] / P[2] + cam.cx, cam.f * P[1] / P[2] + cam.cy];
  for (let k = 0; k < 4; k++) {
    const n = rotAbout(tr.X, U, k * Math.PI / 2), fc = add(tr.c, mul(n, HALF));
    if (fc[2] < 0.05) continue;
    const cv = -dot(n, norm(fc));                                 // cosine of the viewing angle
    if (cv < 0.35) continue;                                      // seen at over about 70 degrees, or from behind
    const px = cam.f * TAG / fc[2];                               // tag size in pixels
    if (px < 22 || px * cv < 16) continue;                        // too small, or too foreshortened, to read
    const q = pr(fc), mg = px;                                    // the whole tag well inside the picture
    if (q[0] < mg || q[0] > cam.w - mg || q[1] < mg || q[1] > cam.h - mg) continue;
    let covered = false;   // a nearer cube in front of it: its body, or what stands on it (mirror disc, laser housing)
    for (const [id2, t2] of tracks) {
      if (id2 === id || !t2.confirmed || t2.c[2] > fc[2]) continue;
      const role = cubeCfg(id2).role, up = HALF + S.beamH / 1000;
      const parts = [[t2.c, 0.035]];
      if (role === 'reticle') parts.push([add(t2.c, mul(U, up + 0.005)), 0.03], [add(t2.c, mul(U, (HALF + up) / 2)), 0.024]);   // the mask: a 40 mm square from 5 to 45 mm above the tile, wider and higher than the disc
      else if (DISC_ROLES.has(role)) parts.push([add(t2.c, mul(U, up)), 0.024], [add(t2.c, mul(U, (HALF + up) / 2)), 0.02]);
      else if (role === 'laser') parts.push([add(t2.c, mul(U, HALF + 0.018)), 0.03]);
      for (const [P, r] of parts) {
        if (P[2] < 0.03) continue;
        const q2 = pr(P);
        if (Math.hypot(q2[0] - q[0], q2[1] - q[1]) < cam.f * r / P[2] + px / 2) { covered = true; break; }
      }
      if (covered) break;
    }
    if (!covered) return true;
  }
  return false;
}

// ---------- field-of-view calibration ----------
// With the wrong focal length the outlines still fit the picture, but depth is stretched relative
// to width, which turns directions on the table (a mirror's diagonal, the laser's heading). Two side
// tags of one cube must be 90 degrees apart and point back to the same cube centre; that holds only
// for the true focal length. Pairs of such tags are collected (their corners), then the FOV that
// fits them best is searched, solving each tag's pose from its corners for every candidate.
let calib = null;   // {pairs: [{a, b (corner lists), cx, cy, w}], last, until}
const CALIB_PAIRS = 40;
// Automatic: the same pairs are gathered all the time (a cube showing two side faces is common), and
// every 10 new ones the best FOV is fitted again; it is taken when it fits clearly better than
// the current one, and kept for this camera.
const autoFov = {pairs: [], last: 0, newPairs: 0};
function autoFovCollect(dets, pw, ph, now) {
  if (calib || !S.autoFov) return;
  const n = autoFov.pairs.length;
  collectPairs(autoFov, dets, pw, ph, now, 300);
  autoFov.newPairs += autoFov.pairs.length - n;
  if (autoFov.pairs.length > 60) autoFov.pairs.splice(0, autoFov.pairs.length - 60);
  if (autoFov.newPairs < 10 || autoFov.pairs.length < 12) return;
  autoFov.newPairs = 0;
  const r = calibFit(autoFov.pairs), cur = calibError(autoFov.pairs, S.fov);
  if (r.err < 0.75 * cur && Math.abs(r.fov - S.fov) >= 1) {
    setFov(r.fov, true);
    calibStatus(`Field of view adjusted to ${S.fov}° for this camera`); toast(`Camera FOV fitted: ${S.fov}° (saved for this camera)`, 5000);
    setTimeout(() => { if (!calib) calibStatus(''); }, 6000);
  }
}
function calibCollect(dets, pw, ph, now) {
  collectPairs(calib, dets, pw, ph, now, 150);
  calibStatus();
  if (calib.pairs.length >= CALIB_PAIRS) calibFinish();
}
function collectPairs(into, dets, pw, ph, now, gap) {
  if (now - into.last < gap) return;
  const byId = {};
  for (const d of dets) (byId[d.id] = byId[d.id] || []).push(d);
  for (const id in byId) {
    const l = byId[id]; if (l.length < 2) continue;
    // the two largest tags of this cube, each at least 20 px across
    const size = d => Math.hypot(d.corners[0].x - d.corners[2].x, d.corners[0].y - d.corners[2].y);
    l.sort((a, b) => size(b) - size(a));
    if (size(l[1]) < 20) continue;
    into.pairs.push({a: l[0].corners.map(p => [p.x, p.y]), b: l[1].corners.map(p => [p.x, p.y]), cx: pw / 2, cy: ph / 2, w: pw});
    into.last = now;
  }
}
// Pose of a square tag (side TAG) from its 4 corners (cyclic order) for focal length f:
// homography from the tag's corners (+-1, +-1) to the centred image, then K^-1 H = [r1 r2 t].
function tagPose(cs, f, cx, cy) {
  const src = [[-1, 1], [1, 1], [1, -1], [-1, -1]], A = [], bb = [];
  cs.forEach(([x, y], i) => {
    const [u, v] = src[i], X = x - cx, Y = y - cy;
    A.push([u, v, 1, 0, 0, 0, -u * X, -v * X]); bb.push(X);
    A.push([0, 0, 0, u, v, 1, -u * Y, -v * Y]); bb.push(Y);
  });
  const h = solve(A, bb); if (!h) return null;
  const H = [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
  const col = j => [H[0][j] / f, H[1][j] / f, H[2][j]];
  const h1 = col(0), h2 = col(1), h3 = col(2), lam = Math.sqrt(len(h1) * len(h2));
  let t = mul(h3, TAG / 2 / lam);
  if (t[2] < 0) t = mul(t, -1);
  let n = norm(cross(h1, h2));
  if (dot(n, t) > 0) n = mul(n, -1);   // outward: towards the camera
  return {t, n};
}
function solve(A, b) {   // Gaussian elimination with partial pivoting
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const k = M[r][c] / M[c][c]; for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
// Mean misfit of the pairs at a FOV: |angle between the faces - 90| in degrees + centre gap in mm.
function calibError(pairs, fov) {
  let e = 0;
  for (const p of pairs) {
    const f = (p.w / 2) / Math.tan(fov * Math.PI / 360);
    const A = tagPose(p.a, f, p.cx, p.cy), B = tagPose(p.b, f, p.cx, p.cy);
    if (!A || !B) { e += 90; continue; }
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(A.n, B.n)))) * 180 / Math.PI;
    const gap = len(sub(sub(A.t, mul(A.n, HALF)), sub(B.t, mul(B.n, HALF)))) * 1000;
    e += Math.min(Math.abs(ang - 90) + gap, 60);   // capped, so a bad pair cannot dominate
  }
  return e / pairs.length;
}
function calibFit(pairs) {
  let best = 65, be = Infinity;
  for (let fov = 30; fov <= 150; fov += 0.5) { const e = calibError(pairs, fov); if (e < be) { be = e; best = fov; } }
  for (let fov = best - 0.5; fov <= best + 0.5; fov += 0.05) { const e = calibError(pairs, fov); if (e < be) { be = e; best = fov; } }
  return {fov: best, err: be, at65: calibError(pairs, 65)};
}
function calibStatus(msg) {
  $('calibMsg').textContent = msg || (calib ? `Show a cube with two side faces visible (a corner towards the camera), in different places: ${calib.pairs.length}/${CALIB_PAIRS}` : '');
}
function calibFinish() {
  const pairs = calib.pairs; calib = null;
  api.opts(1.5, 0.0, 1, 1, 0, 1, 0);
  $('calib').textContent = 'Calibrate FOV';
  if (pairs.length < 5) { calibStatus('Too few views of two faces of a cube; nothing changed.'); return; }
  const r = calibFit(pairs);
  setFov(r.fov, true); resetTracking();
  calibStatus(`FOV set to ${S.fov}° (fit error ${r.err.toFixed(1)}, was ${r.at65.toFixed(1)} at 65°)`);
  setTimeout(() => { if (!calib) calibStatus(''); }, 8000);
}
$('calib').onclick = () => {
  if (calib) { calibFinish(); return; }
  calib = {pairs: [], last: 0}; $('calib').textContent = 'Finish calibration'; calibStatus();
  api.opts(1.0, 0.0, 1, 1, 0, 1, 0);   // full-resolution quads: finds the slanted second face more often (slower)
};

// ---------- laser path ----------
// Traced in the table plane (basis E1, E2 with U up), each element at its own height.
// Curved mirrors: each mirror cube carries a spherical mirror of focal length f (mm; > 0 concave,
// < 0 convex, 0 flat), radius of curvature 2f, its centre of curvature on the reflecting side.
// The source sends a fan of rays (Divergence, half angle) in the table plane; each ray is traced
// on its own, reflecting off the spherical surface at its own hit point (see traceBeams).
// The reticle is flat; the wafer absorbs what reaches it (its spot is measured, see waferStats).
const F_DEFAULT = {3: -100, 4: -50, 5: 50, 6: 100};
let waferStats = new Map();   // wafer id -> {n: rays on it, total: rays sent, w: spot width (mm), p: light on it, open: rays not blocked by the mask, inT: light inside the target, score (%)}
// The wafer's target: a band TARGET0 mm wide (the panel can change it) in the middle of its face. Score: the share of
// the light the mask lets through that lands inside it (lossy mirrors cost score); the best so far is kept.
const TARGET0 = 5, bestScore = new Map();
const HUE0 = 275;   // the beam's own purple (a source's Colour slider turns its hue)
// The reticle's pattern (Reticle pattern on): every MASK_PERIOD ms a new random part of the rays is
// blocked at the reticle (the mask changes); the source stays on.
// Each exposure the reticle also tilts the light up or down a little, so that it lands on the wafer
// in the next of MASK_ROWS rows (ROW_PITCH apart, top to bottom, then again): over the exposures the
// pattern is printed row by row, as a scanner steps the wafer. The tilt is set per ray so its row
// lands at the same height whatever the path's length after the reticle.
// What lands on a wafer is imprinted on it: its dose over the face, in WAFER_BIN (along) by
// WAFER_VBIN (up) cells; it fades away in IMPRINT_FADE seconds (or at once with Reset, or Clear imprint on the wafer's panel).
const MASK_PERIOD = 2000, MASK_ROWS = 10, ROW_PITCH = 0.0025;   // defaults: each reticle's panel can change the exposure time, the rows and the open share
const WAFER_BIN = 0.00025, WAFER_VBIN = 0.0005, WAFER_VBINS = Math.round(2 * R_MIRROR / WAFER_VBIN);
const mask = {period: -1, blocked: new Map(), lastT: null, open: 0.5, rows: MASK_ROWS};
const imprints = new Map();   // wafer id -> {hw, nb, fade, dose: Float32Array(WAFER_VBINS * nb)}: dose in seconds of one ray, at most 1; nb bins along the (virtual) face, hw its half width
const IMPRINT_FADE = 10;     // s: a fully exposed spot fades away in this time (the wafer's panel can change it)
function maskPattern(n, open) {     // each ray passes with odds open; at least one passes and (with 2+ rays) one is blocked
  let b;
  do b = Array.from({length: n}, () => Math.random() >= open); while (n > 1 && (b.every(x => x) || !b.some(x => x)));
  if (n === 1) b = [false];
  return b;
}
const focal = (id, cfg) => cfg.f !== undefined ? cfg.f : (F_DEFAULT[id] !== undefined ? F_DEFAULT[id] : 100);
const fLabel = f => f === 0 ? 'flat' : f > 0 ? `f ${Math.round(f)}` : `f −${Math.round(-f)}`;
// A disc's mirror: its radius of curvature R (m, 0 flat) and the half width hw over which it takes light. hw is
// the real disc's (20 mm) unless the panel gives it a larger virtual size, to make alignment easier; on a
// strongly curved mirror it stays below the radius, or the surface would bend round.
const discGeom = (id, cfg) => {
  const f = cfg.role === 'mirror' ? focal(id, cfg) / 1000 : 0, R = Math.abs(f) > 1e-4 ? 2 * f : 0;
  let hw = (cfg.size || 40) / 2000;
  if (R) hw = Math.min(hw, 0.95 * Math.abs(R));
  return {R, hw};
};
function traceBeams(now) {
  const E1 = horiz(Math.abs(U[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1], U), E2 = cross(U, E1);
  const to2 = v => [dot(v, E1), dot(v, E2)];
  const to3 = (p, z) => add(add(mul(E1, p[0]), mul(E2, p[1])), mul(U, z));
  const beamUp = HALF + S.beamH / 1000;
  const mirrors = [], lasers = [];
  for (const [id, tr] of tracks) {
    if (!tr.confirmed) continue;
    const cfg = cubeCfg(id);
    const X2 = to2(tr.X), a0 = Math.atan2(X2[1], X2[0]);
    const el = {id, p: to2(tr.c), z: dot(tr.c, U) + beamUp, cfg};
    if (DISC_ROLES.has(cfg.role)) {
      const a = a0 + discRot(cfg);
      el.T = [Math.cos(a), Math.sin(a)]; el.N = [-Math.sin(a), Math.cos(a)];
      el.kind = cfg.role;
      Object.assign(el, discGeom(id, cfg));
      if (el.R) el.C = [el.p[0] + el.N[0] * el.R, el.p[1] + el.N[1] * el.R];
      mirrors.push(el);
    } else if (cfg.role === 'laser') {
      const a = a0 + cfg.turn * Math.PI / 2 + (cfg.aim || 0) * Math.PI / 180;   // aim: the panel's trim of the direction
      el.d = [Math.cos(a), Math.sin(a)];
      el.div = (cfg.div !== undefined ? cfg.div : S.div) * Math.PI / 180;   // half angle of its fan
      el.n = Math.max(1, Math.round(cfg.rays !== undefined ? cfg.rays : S.rays));   // its rays
      el.hue = (cfg.hue !== undefined ? cfg.hue : HUE0) - HUE0;   // its colour: a turn of the purple's hue (degrees)
      el.on = cfg.on !== false;
      lasers.push(el);
    }
  }
  const d2 = (a, b) => a[0] * b[0] + a[1] * b[1];
  const unit = a => { const l = Math.hypot(a[0], a[1]) || 1; return [a[0] / l, a[1] / l]; };
  const rot = (v, c, s) => [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
  // The point of a mirror's surface at tangential offset s, and the surface normal there (towards the reflecting side).
  const surf = (m, s) => {
    if (!m.R) return {q: [m.p[0] + m.T[0] * s, m.p[1] + m.T[1] * s], n: m.N};
    const sg = Math.sign(m.R), h = Math.sqrt(Math.max(0, m.R * m.R - s * s));
    const q = [m.C[0] + m.T[0] * s - m.N[0] * sg * h, m.C[1] + m.T[1] * s - m.N[1] * sg * h];
    return {q, n: unit([sg * (m.C[0] - q[0]), sg * (m.C[1] - q[1])])};
  };
  // A ray against a mirror's surface (the whole sphere, or the plane): hit point, normal, offset s; null if it misses
  const hitMirror = (p, d, m) => {
    let t;
    if (!m.R) {
      const den = d2(d, m.N); if (Math.abs(den) < 1e-9) return null;
      t = d2([m.p[0] - p[0], m.p[1] - p[1]], m.N) / den;
    } else {
      const w = [p[0] - m.C[0], p[1] - m.C[1]], b = d2(d, w), c = d2(w, w) - m.R * m.R, disc = b * b - c;
      if (disc < 0) return null;
      let best = null;   // the intersection on the cap near the vertex, not the far side of the sphere
      for (const tt of [-b - Math.sqrt(disc), -b + Math.sqrt(disc)]) {
        if (tt <= 1e-4) continue;
        const q = [p[0] + d[0] * tt, p[1] + d[1] * tt], e = Math.hypot(q[0] - m.p[0], q[1] - m.p[1]);
        if (!best || e < best.e) best = {tt, e};
      }
      if (!best) return null;
      t = best.tt;
    }
    if (!(t > 1e-4)) return null;
    const q = [p[0] + d[0] * t, p[1] + d[1] * t], s = d2([q[0] - m.p[0], q[1] - m.p[1]], m.T);
    return {t, q, s, n: surf(m, s).n};
  };
  const segs = [], flares = [], sheets = [];
  // A glow where light meets a mirror only shows if that side of the disc faces the camera (camera at the origin);
  // seen from behind, the disc hides it.
  const seen = (P, m, side) => dot(add(mul(E1, m.N[0] * side), mul(E2, m.N[1] * side)), P) < 0;
  const on = lasers.filter(L => L.on), sent = on.reduce((t, L) => t + L.n, 0);
  const wHits = new Map();   // wafer -> [offset along its face, height above its centre] of the rays landing on it
  waferStats = new Map();
  for (const m of mirrors) if (m.kind === 'wafer') waferStats.set(m.id, {n: 0, total: sent, w: 0, p: 0, inT: 0, open: sent, target: m.cfg.target !== undefined ? m.cfg.target : TARGET0, score: null});
  for (const st of waferStats.values()) if (st.target > 0 && sent) st.score = 0;   // no light on it yet
  const dt = mask.lastT === null ? 0 : Math.min(0.1, (now - mask.lastT) / 1000); mask.lastT = now;
  const ret = mirrors.find(m => m.kind === 'reticle'), rc = ret ? ret.cfg : {};   // the (first) reticle's panel settings
  const useMask = S.mask && !!ret, open = (rc.open !== undefined ? rc.open : 50) / 100;
  mask.rows = rc.rows || MASK_ROWS;
  const period = Math.floor(now / ((rc.period || MASK_PERIOD / 1000) * 1000));
  if (period !== mask.period || mask.open !== open) { mask.period = period; mask.open = open; mask.blocked = new Map(); }
  for (const L of on) { const b = mask.blocked.get(L.id); if (!b || b.length !== L.n) mask.blocked.set(L.id, maskPattern(L.n, open)); }   // a pattern per source
  let masked = 0;   // rays the mask blocked: not counted against the wafer's score
  const row = ((period % mask.rows) + mask.rows) % mask.rows, rowOff = useMask ? ((mask.rows - 1) / 2 - row) * ROW_PITCH : 0;
  for (const L of on) {
    const nRays = L.n, blocked = mask.blocked.get(L.id), rayA = Math.min(1, 2.2 / Math.sqrt(nRays));   // thin rays: together about as bright as one beam
    // Every ray is traced on its own (no mirror snap here): it reflects off the first disc it really
    // meets, so a fan that only partly falls on a mirror splits - part is reflected, the rest runs on
    // past the mirror and may meet other mirrors.
    const src = [L.p[0] + L.d[0] * LASER_FRONT, L.p[1] + L.d[1] * LASER_FRONT];
    flares.push({P: to3(src, L.z), s: 0.9, a: 1.2, top: true, h: L.hue});
    const paths = [], hits = new Map();   // mirror -> [sum x, sum y, z, count] for a flare per lit mirror
    for (let i = 0; i < nRays; i++) {
      const a = nRays === 1 ? 0 : L.div * (2 * i / (nRays - 1) - 1);
      let p = src, z = L.z, d = rot(L.d, Math.cos(a), Math.sin(a)), last = null, key = '', pA = 0.004;
      // pA/pB: how far a ray's ends are drawn towards the camera, so a disc does not hide light on its lit side;
      // on a disc seen from behind they are pushed back instead, or the rays would show through it
      const path = [];
      let viaRet = false;   // reflected by the reticle: tilted towards this exposure's row
      let I = 1;            // the ray's intensity: each mirror reflects only its share
      for (let bounce = 0; bounce < 30; bounce++) {
        let best = null;
        for (const m of mirrors) {
          if (m === last) continue;
          const h = hitMirror(p, d, m);
          if (h && Math.abs(h.s) <= m.hw && (!best || h.t < best.t)) best = Object.assign(h, {m});
        }
        let hous = null;
        for (const o of lasers) {
          if (o === L && bounce === 0) continue;
          const t = rayBox(p, d, o.p, o.d, 0.0195, 0.012);
          if (t > 1e-3 && (!best || t < best.t)) { best = {t}; hous = o; }
        }
        if (!best || hous) {
          const l = best ? best.t : S.maxLen;
          key += hous ? '|h' + hous.id : '|end';
          path.push({A: p, B: [p[0] + d[0] * l, p[1] + d[1] * l], za: z, zb: z, fade: !best, key, pa: pA, pb: 0.004, I});
          break;
        }
        const m = best.m;
        key += '|m' + m.id;
        const pB = seen(to3(best.q, m.z), m, d2(d, m.N) < 0 ? 1 : -1) ? 0.004 : -0.003;
        path.push({A: p, B: best.q, za: z, zb: m.z, key, pa: pA, pb: pB, I});
        pA = pB;
        const hm = hits.get(m) || [0, 0, m.z, 0, d2(d, m.N) < 0 ? 1 : -1, 0];
        if (m.kind === 'wafer') {   // the end of the light path: absorbed, its spot measured
          const dz = viaRet ? rowOff : 0;
          if (viaRet) { hm[2] = m.z + dz; path.waf = true; }
          hm[0] += best.q[0]; hm[1] += best.q[1]; hm[3]++; hm[5] += I; hits.set(m, hm);
          if (!wHits.has(m)) wHits.set(m, []);
          if (best.s * best.s + dz * dz <= Math.max(m.hw, R_MIRROR) ** 2 && Math.abs(dz) < R_MIRROR) wHits.get(m).push([best.s, dz, I]);
          break;
        }
        if (m.cfg.oneSide && d2(d, m.N) > 0) break;   // its back: stops there
        hm[0] += best.q[0]; hm[1] += best.q[1]; hm[3]++; hm[5] += I; hits.set(m, hm);
        if (m.kind === 'reticle' && useMask && blocked[i]) { masked++; break; }   // the mask is dark here: blocked
        I *= reflOf(m.cfg);
        if (m.kind === 'reticle' && useMask && !viaRet) { viaRet = true; path.ret = path.length; }
        const k = 2 * d2(d, best.n);
        d = [d[0] - k * best.n[0], d[1] - k * best.n[1]];
        p = best.q; z = m.z; last = m;
      }
      paths.push(path);
    }
    // The reticle's tilt: after it, a ray climbs (or sinks) evenly along its path, reaching its row's
    // height at the wafer; a ray that misses the wafer climbs as steeply as those that hit it.
    const segLen = g => Math.hypot(g.B[0] - g.A[0], g.B[1] - g.A[1]);
    const after = path => path.slice(path.ret).reduce((l, g) => l + segLen(g), 0);
    const wl = paths.filter(pp => pp.waf && pp.ret !== undefined).map(after);
    const lRef = wl.length ? wl.reduce((x, y) => x + y) / wl.length : 0.2;
    for (const path of paths) {
      if (path.ret === undefined || !rowOff) continue;
      const k = rowOff / (path.waf ? after(path) || lRef : lRef);
      let c = 0;
      for (let j = path.ret; j < path.length; j++) {
        const g = path[j], l = segLen(g);
        g.za += k * c; c += l; g.zb += k * c;
      }
    }
    for (const [m, [x, y, z, n, side, sI]] of hits) {
      const P = to3([x / n, y / n], z);
      if (seen(P, m, side) && sI > 0.01) flares.push({P, s: m.kind === 'wafer' ? 0.8 : 1.1, a: (m.kind === 'wafer' ? 0.35 : 0.7) * Math.min(1, 2 * sI / nRays + 0.2 * sI / n), h: L.hue});   // faint on the wafer: its imprint shows through
    }
    for (const path of paths) {
      let u = 0;
      for (const g of path) {
        const l = Math.hypot(g.B[0] - g.A[0], g.B[1] - g.A[1]);
        segs.push({A: to3(g.A, g.za), B: to3(g.B, g.zb), u0: u, u1: u + l, fade: !!g.fade, w: S.rayD / S.beamD, a: (g.stray ? rayA * 0.6 : rayA) * g.I, pa: g.pa, pb: g.pb, h: L.hue});
        u += l;
      }
    }
    // --- the light between neighbouring rays: a sheet, brighter where the fan is narrow (a focus) ---
    const wRef = 0.1 * 2 * Math.max(L.div, 0.002) / Math.max(1, nRays - 1);   // the gap between neighbouring rays 10 cm from the source: brightness 1
    const dens = w => Math.min(3, wRef / Math.max(w, 1e-6));
    for (let i = 0; i + 1 < paths.length; i++) {
      const P = paths[i], Q = paths[i + 1];
      for (let k = 0; k < Math.min(P.length, Q.length); k++) {
        const g = P[k], h = Q[k];
        if (g.key !== h.key) break;   // the two rays parted ways (one passed a mirror's edge): no light between them
        const fade = g.fade || h.fade, Ik = (g.I + h.I) / 2;   // dimmer after lossy mirrors
        if (Ik < 0.01) break;
        const quad = (A1, A2, B1, B2, za, zb, fa, fb, qa1 = 0.003, qa2 = 0.003, qb1 = 0.003, qb2 = 0.003) => {
          // split where the two rays cross (a focus between the mirrors)
          const r = [B1[0] - A1[0], B1[1] - A1[1]], q = [B2[0] - A2[0], B2[1] - A2[1]], den = r[0] * q[1] - r[1] * q[0];
          const w0 = [A2[0] - A1[0], A2[1] - A1[1]];
          const t = Math.abs(den) > 1e-12 ? (w0[0] * q[1] - w0[1] * q[0]) / den : -1, uu = Math.abs(den) > 1e-12 ? (w0[0] * r[1] - w0[1] * r[0]) / den : -1;
          const va = Math.hypot(w0[0], w0[1]), vb = Math.hypot(B2[0] - B1[0], B2[1] - B1[1]);
          if (t > 0.001 && t < 0.999 && uu > 0.001 && uu < 0.999) {
            const X = [A1[0] + r[0] * t, A1[1] + r[1] * t], zx = za + (zb - za) * t, fx = fa + (fb - fa) * t;
            sheets.push([to3(A1, za), to3(A2, za), to3(X, zx), dens(va) * fa, dens(va) * fa, 3 * fx, qa1, qa2, 0.003, L.hue]);
            sheets.push([to3(X, zx), to3(B1, zb), to3(B2, zb), 3 * fx, dens(vb) * fb, dens(vb) * fb, 0.003, qb1, qb2, L.hue]);
          } else {
            sheets.push([to3(A1, za), to3(A2, za), to3(B2, zb), dens(va) * fa, dens(va) * fa, dens(vb) * fb, qa1, qa2, qb2, L.hue]);
            sheets.push([to3(A1, za), to3(B2, zb), to3(B1, zb), dens(va) * fa, dens(vb) * fb, dens(vb) * fb, qa1, qb2, qb1, L.hue]);
          }
        };
        if (fade) {   // the open end: split into steps so the crossing test and the fade both hold
          const n = 12;
          for (let j = 0; j < n; j++) {
            const f0 = j / n, f1 = (j + 1) / n, at = (g, f) => [g.A[0] + (g.B[0] - g.A[0]) * f, g.A[1] + (g.B[1] - g.A[1]) * f];
            quad(at(g, f0), at(h, f0), at(g, f1), at(h, f1), g.za, g.za, (1 - f0) * Ik, (1 - f1) * Ik, j ? 0.003 : g.pa, j ? 0.003 : h.pa);
          }
        } else quad(g.A, h.A, g.B, h.B, g.za, g.zb, Ik, Ik, g.pa, h.pa, g.pb, h.pb);
      }
    }
  }
  for (const m of mirrors) if (m.kind === 'wafer' && imprints.has(m.id)) imprints.get(m.id).fade = m.cfg.fade || IMPRINT_FADE;
  for (const im of imprints.values()) {   // the imprint fades
    const dose = im.dose, k = dt / im.fade;
    for (let j = 0; j < dose.length; j++) if (dose[j] > 0) dose[j] = Math.max(0, dose[j] - k);
  }
  for (const [m, ss] of wHits) {   // the spot on the wafer: how many rays, and how wide (the game: a sharp focus)
    const st = waferStats.get(m.id);
    st.n = ss.length; st.open = sent - masked;
    st.p = ss.reduce((t, x) => t + x[2], 0);                                      // the light that arrives (lossy mirrors)
    st.inT = ss.reduce((t, x) => t + (Math.abs(x[0]) <= st.target / 2000 ? x[2] : 0), 0);   // ... inside the target
    st.score = st.target > 0 && st.open > 0 ? Math.round(100 * st.inT / st.open) : null;
    if (st.score !== null) bestScore.set(m.id, Math.max(bestScore.get(m.id) || 0, st.score));
    st.w = ss.length ? (Math.max(...ss.map(x => x[0])) - Math.min(...ss.map(x => x[0]))) * 1000 : 0;
    const hw = Math.max(m.hw, R_MIRROR), nb = Math.round(2 * hw / WAFER_BIN);
    let im = imprints.get(m.id);
    if (!im || im.nb !== nb) { im = {hw, nb, fade: m.cfg.fade || IMPRINT_FADE, dose: new Float32Array(WAFER_VBINS * nb)}; imprints.set(m.id, im); }   // a new virtual size starts a new imprint
    const dose = im.dose;
    for (const [sv, zv, Iv] of ss) {
      const k = Math.floor((sv + hw) / WAFER_BIN), kz = Math.floor((zv + R_MIRROR) / WAFER_VBIN);
      if (k >= 0 && k < nb && kz >= 0 && kz < WAFER_VBINS) dose[kz * nb + k] = Math.min(1, dose[kz * nb + k] + dt * Iv);
    }
  }
  return {segs, flares, sheets};
}
// 2D ray against an oriented rectangle (centre c, axis a, half sizes hx, hy); entry distance or -1
function rayBox(p, d, c, a, hx, hy) {
  const b = [-a[1], a[0]], r = [p[0] - c[0], p[1] - c[1]];
  const po = [r[0] * a[0] + r[1] * a[1], r[0] * b[0] + r[1] * b[1]], dd = [d[0] * a[0] + d[1] * a[1], d[0] * b[0] + d[1] * b[1]];
  let t0 = -Infinity, t1 = Infinity;
  for (const [o, v, h] of [[po[0], dd[0], hx], [po[1], dd[1], hy]]) {
    if (Math.abs(v) < 1e-9) { if (Math.abs(o) > h) return -1; continue; }
    let ta = (-h - o) / v, tb = (h - o) / v; if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
  }
  return t1 >= t0 && t0 > 0 ? t0 : -1;
}

// ---------- WebGL rendering ----------
const glc = $('gl'), ov = $('ov'), octx = ov.getContext('2d');
const procCanvas = document.createElement('canvas');
let gray = null;
const gl = glc.getContext('webgl2', {antialias: true, alpha: false, premultipliedAlpha: false});
if (!gl) $('err').textContent = 'WebGL2 is not available in this browser.';
const PROJ = `uniform vec4 uK; uniform vec2 uWH;
vec4 project(vec3 p) { // camera frame (x right, y down, z forward) -> clip space; near 2 cm, far 20 m
  float n = 0.02, f = 20.0;
  return vec4(2.0*uK.x*p.x/uWH.x + (2.0*uK.z/uWH.x - 1.0)*p.z, -2.0*uK.y*p.y/uWH.y + (1.0 - 2.0*uK.w/uWH.y)*p.z,
              (p.z*(f + n) - 2.0*f*n)/(f - n), p.z); }`;
function program(vs, fs) {
  const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, '#version 300 es\nprecision highp float;\n' + src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const p = gl.createProgram(); gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
  return {p, u};
}
let progVideo, progDepth, progBeam, tex, vbo;
if (gl) {
  progVideo = program(`in vec2 aP; out vec2 vT; void main(){ vT = vec2(aP.x*0.5 + 0.5, 0.5 - aP.y*0.5); gl_Position = vec4(aP, 0.0, 1.0); }`,
    `in vec2 vT; uniform sampler2D uTex; uniform float uDark; out vec4 o; void main(){ o = vec4(texture(uTex, vT).rgb*(1.0 - uDark), 1.0); }`);
  progDepth = program(`in vec3 aP; ${PROJ} void main(){ gl_Position = project(aP); }`, `out vec4 o; void main(){ o = vec4(0.0); }`);
  progBeam = program(`in vec3 aP; in vec4 aA; in float aH; out vec4 vA; out float vH; ${PROJ} void main(){ vA = aA; vH = aH; gl_Position = project(aP); }`,
    `in vec4 vA; in float vH; uniform float uTime, uGain; out vec4 o;
     vec3 hue(vec3 c) {            // the source's colour: c turned about the grey axis by vH degrees
       if (vH == 0.0) return c;
       float a = radians(vH); const vec3 k = vec3(0.57735);
       return max(c*cos(a) + cross(k, c)*sin(a) + k*dot(k, c)*(1.0 - cos(a)), 0.0);
     }
     void main() {
       vec3 c;
       if (vA.z > 1.5) {            // light sheet: flat purple, brighter where the fan is narrow
         c = vec3(0.75, 0.35, 1.0)*0.35 + vec3(0.25, 0.2, 0.25)*min(vA.w, 1.0);
         o = vec4(hue(c)*vA.w*uGain, 1.0); return;
       } else if (vA.z < 0.5) {            // beam: x across (-1..1), y along (m), w intensity
         float r = abs(vA.x);
         float core = exp(-pow(r/0.2, 2.0));
         float strands = 0.8 + 0.2*sin(vA.x*48.0 + 2.0*sin(vA.y*25.0 - uTime*2.0));
         float flow = 0.88 + 0.12*sin(vA.y*70.0 - uTime*10.0);
         float halo = 0.5*exp(-pow(r/0.45, 2.0)) + 0.16*(1.0 - r)*(1.0 - r);
         c = vec3(0.9, 0.75, 1.0)*core*0.8*strands + vec3(0.6, 0.2, 1.0)*halo*flow;   // the white core kept soft: the rays' landing spots stay visible
       } else {                      // flare: x, y in -1..1
         float r = length(vA.xy);
         float rays = pow(max(0.0, 1.0 - abs(vA.x*vA.y)*40.0), 2.0)*(1.0 - r);
         c = vec3(0.9, 0.72, 1.0)*exp(-r*r*14.0)*0.8 + vec3(0.62, 0.25, 1.0)*(exp(-r*4.0)*0.45 + rays*0.35);
         c *= smoothstep(1.0, 0.7, r);
       }
       o = vec4(hue(c)*vA.w*uGain, 1.0);
     }`);
  tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  vbo = gl.createBuffer();
}
function drawArrays(prog, data, stride, attrs, mode = gl.TRIANGLES) {
  gl.useProgram(prog.p);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
  const locs = [];
  for (const [name, size, off] of attrs) {
    const loc = gl.getAttribLocation(prog.p, name); if (loc < 0) continue;
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, off * 4); locs.push(loc);
  }
  gl.drawArrays(mode, 0, data.length / stride);
  locs.forEach(l => gl.disableVertexAttribArray(l));
}

// The real things in front of the beam, drawn into the depth buffer only, so beams pass behind them.
function occluders() {
  const tri = [];
  const box = (c, ax, ay, az, hx, hy, hz) => {
    const P = (i, j, k) => add(add(add(c, mul(ax, i * hx)), mul(ay, j * hy)), mul(az, k * hz));
    const v = [P(-1, -1, -1), P(1, -1, -1), P(1, 1, -1), P(-1, 1, -1), P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1)];
    for (const [a, b, cc, d] of [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]])
      tri.push(...v[a], ...v[b], ...v[cc], ...v[a], ...v[cc], ...v[d]);
  };
  const beamUp = HALF + S.beamH / 1000;
  for (const [id, tr] of tracks) {
    if (!tr.confirmed) continue;
    const Z = U, X = tr.X, Y = cross(Z, X), cfg = cubeCfg(id);
    box(tr.c, X, Y, Z, HALF - 0.0008, HALF - 0.0008, HALF - 0.0008);
    if (cfg.role === 'none') continue;
    const top = add(tr.c, mul(Z, HALF));
    box(add(top, mul(Z, 0.0023)), X, Y, Z, 0.0195, 0.0195, 0.0023);        // the tile
    if (cfg.role === 'laser') {
      const D = rotAbout(X, Z, cfg.turn * Math.PI / 2);
      box(add(top, mul(Z, 0.019)), D, cross(Z, D), Z, 0.019, 0.0115, 0.0145);   // the housing
    } else {
      const T = rotAbout(X, Z, discAngle(cfg.role) + cfg.turn * Math.PI / 2), N = cross(Z, T);
      box(add(top, mul(Z, 0.008)), T, N, Z, 0.018, 0.004, 0.0035);               // the cradle
      const m = add(tr.c, mul(Z, beamUp)), n = 24, r = R_MIRROR - 0.0005, h = 0.0012;   // the disc
      for (let i = 0; i < n; i++) {
        const a0 = 2 * Math.PI * i / n, a1 = 2 * Math.PI * (i + 1) / n;
        const q = (a, s) => add(add(add(m, mul(T, r * Math.cos(a))), mul(Z, r * Math.sin(a))), mul(N, s * h));
        tri.push(...m.map((x, j) => x + N[j] * h), ...q(a0, 1), ...q(a1, 1));
        tri.push(...m.map((x, j) => x - N[j] * h), ...q(a1, -1), ...q(a0, -1));
        tri.push(...q(a0, 1), ...q(a0, -1), ...q(a1, -1), ...q(a0, 1), ...q(a1, -1), ...q(a1, 1));
      }
    }
  }
  return new Float32Array(tri);
}

function beamGeometry(segs, flares, sheets) {
  const out = [], W = S.beamD / 1000 / 0.36;   // half width of the glow; the bright core is about beamD across
  const pull = (P, s) => mul(P, 1 - s / len(P));   // a few mm towards the camera: not hidden by the surface it hits
  let hue = 0;   // the current source's colour (degrees from the purple)
  const vtx = (P, a) => out.push(P[0], P[1], P[2], a[0], a[1], a[2], a[3], hue);
  for (const g of segs) {
    let A = g.A, B = g.B; hue = g.h || 0;
    if (A[2] < 0.03 && B[2] < 0.03) continue;
    const D = sub(B, A);
    const w = W * (g.w || 1), ia = g.a === undefined ? 1 : g.a;
    const sA = mul(norm(cross(D, A)), w), sB = mul(norm(cross(D, B)), w);
    const pa = pull(A, g.pa === undefined ? 0.004 : g.pa), pb = pull(B, g.pb === undefined ? 0.004 : g.pb);
    const a0 = [-1, g.u0, 0, ia], a1 = [1, g.u0, 0, ia], b0 = [-1, g.u1, 0, g.fade ? 0 : ia], b1 = [1, g.u1, 0, g.fade ? 0 : ia];
    const v = [[sub(pa, sA), a0], [add(pa, sA), a1], [add(pb, sB), b1], [sub(pb, sB), b0]];
    for (const i of [0, 1, 2, 0, 2, 3]) vtx(v[i][0], v[i][1]);
  }
  for (const [A, B, C, ia, ib, ic, qa = 0.003, qb = 0.003, qc = 0.003, h = 0] of sheets || []) {   // the light sheet between neighbouring rays
    if (A[2] < 0.03 || B[2] < 0.03 || C[2] < 0.03) continue;
    hue = h;
    const k = S.sheet;
    vtx(pull(A, qa), [0, 0, 2, ia * k]); vtx(pull(B, qb), [0, 0, 2, ib * k]); vtx(pull(C, qc), [0, 0, 2, ic * k]);
  }
  for (const fl of flares) {
    const P = pull(fl.P, 0.012), s = W * fl.s * 1.6; hue = fl.h || 0;
    if (P[2] < 0.03) continue;
    const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (const i of [0, 1, 2, 0, 2, 3]) vtx(add(P, [c[i][0] * s, c[i][1] * s, 0]), [c[i][0], c[i][1], 1, fl.a]);
  }
  return new Float32Array(out);
}

function render(now, DW, DH, beams, upload) {
  if (glc.width !== DW || glc.height !== DH) { glc.width = DW; glc.height = DH; upload = true; }
  gl.viewport(0, 0, DW, DH);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  if (upload) try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source); } catch (e) {}
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
  gl.useProgram(progVideo.p); gl.uniform1f(progVideo.u.uDark, S.darken / 100);
  drawArrays(progVideo, new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), 2, [['aP', 2, 0]]);

  const f = (DW / 2) / Math.tan(S.fov * Math.PI / 360);
  const setK = pr => { gl.useProgram(pr.p); gl.uniform4f(pr.u.uK, f, f, DW / 2, DH / 2); gl.uniform2f(pr.u.uWH, DW, DH); };
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  gl.colorMask(false, false, false, false); gl.depthMask(true);
  setK(progDepth);
  const occ = occluders();
  if (occ.length) drawArrays(progDepth, occ, 3, [['aP', 3, 0]]);
  gl.colorMask(true, true, true, true); gl.depthMask(false);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  setK(progBeam);
  gl.uniform1f(progBeam.u.uTime, now / 1000); gl.uniform1f(progBeam.u.uGain, S.gain);
  const bg = beamGeometry(beams.segs, beams.flares.filter(f => !f.top), beams.sheets);
  if (bg.length) drawArrays(progBeam, bg, 8, [['aP', 3, 0], ['aA', 4, 3], ['aH', 1, 7]]);

  // The source's glow sits at the housing's front; drawn without the depth test, else the housing's
  // box cuts it off with a hard edge wherever its side is nearer the camera than the glow.
  const tg = beamGeometry([], beams.flares.filter(f => f.top), []);
  if (tg.length) { gl.disable(gl.DEPTH_TEST); drawArrays(progBeam, tg, 8, [['aP', 3, 0], ['aA', 4, 3], ['aH', 1, 7]]); }
  gl.depthMask(true); gl.disable(gl.BLEND);
}

// ---------- overlay: tags, cubes (hidden ones dashed), the selected cube ----------
let selected = null;
function projector(DW, DH) {
  const f = (DW / 2) / Math.tan(S.fov * Math.PI / 360);
  return P => P[2] > 0.02 ? [f * P[0] / P[2] + DW / 2, f * P[1] / P[2] + DH / 2] : null;
}
function cubeEdges(tr) {
  const Z = U, X = tr.X, Y = cross(Z, X), P = (i, j, k) => add(add(add(tr.c, mul(X, i * HALF)), mul(Y, j * HALF)), mul(Z, k * HALF));
  const v = [P(-1, -1, -1), P(1, -1, -1), P(1, 1, -1), P(-1, 1, -1), P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1)];
  return [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]].map(([a, b]) => [v[a], v[b]]);
}
function drawOverlay(DW, DH, now) {
  if (ov.width !== DW || ov.height !== DH) { ov.width = DW; ov.height = DH; }
  octx.clearRect(0, 0, DW, DH);
  const proj = projector(DW, DH), lw = Math.max(1.5, DW / 640);
  octx.lineWidth = lw; octx.font = `bold ${Math.round(DW / 55)}px system-ui`;
  if (S.tags) for (const t of lastTags) {
    if (!t.ok && !S.rejected) continue;
    octx.strokeStyle = t.ok ? 'rgba(50,255,100,0.5)' : 'rgba(255,85,85,0.5)'; octx.beginPath();
    t.corners.forEach((p, i) => i ? octx.lineTo(p[0], p[1]) : octx.moveTo(p[0], p[1])); octx.closePath(); octx.stroke();
    const c = t.corners.reduce((a, p) => [a[0] + p[0] / 4, a[1] + p[1] / 4], [0, 0]);
    octx.fillStyle = t.ok ? 'rgba(50,255,100,0.6)' : 'rgba(255,85,85,0.6)';
    octx.fillText(t.id + (t.face >= 0 ? ' ' + ['+X', '+Y', '-X', '-Y'][t.face] : ''), c[0] - 10, c[1] + 5);
  }
  for (const [id, tr] of tracks) {
    if (!tr.confirmed) continue;
    const hidden = !tr.seenNow, sel = id === selected;
    const cf = cubeCfg(id);
    if (DISC_ROLES.has(cf.role)) {   // the mirror's focal length, always: the game is choosing the order
      const lb = proj(add(tr.c, mul(U, -HALF)));
      let text = cf.role === 'mirror' ? fLabel(focal(id, cf)) : cf.role === 'reticle' ? 'reticle' : 'wafer';
      const ws = cf.role === 'wafer' && waferStats.get(id);
      if (ws && ws.n) text += ` ${ws.n}/${ws.total} rays` + (ws.n > 1 ? `, ${ws.w.toFixed(1)} mm` : '');
      if (ws && ws.score !== null && ws.score !== undefined) text += ` · ${ws.score}% in target (best ${bestScore.get(id) || 0}%)`;
      if (lb) { octx.fillStyle = cf.role === 'mirror' ? 'rgba(235,210,255,0.85)' : 'rgba(255,225,140,0.9)'; octx.fillText(text, lb[0] - 18, lb[1] + Math.round(DW / 45)); }
    }
    if (DISC_ROLES.has(cf.role) && ((cf.size || 40) !== 40 || (cf.tilt && cf.role !== 'wafer'))) {   // a virtual size or tilt: the surface the light meets, dashed, at beam height
      const {R, hw} = discGeom(id, cf), T = rotAbout(tr.X, U, discRot(cf)), N = cross(U, T);
      const base = add(tr.c, mul(U, HALF + S.beamH / 1000)), sg = Math.sign(R);
      octx.strokeStyle = cf.role === 'mirror' ? 'rgba(225,190,255,0.75)' : 'rgba(255,225,140,0.75)';
      octx.setLineDash([5, 4]); octx.lineWidth = lw * 1.5; octx.beginPath();
      for (let j = 0, first = true; j <= 32; j++) {
        const sv = -hw + 2 * hw * j / 32, q = proj(add(add(base, mul(T, sv)), mul(N, R ? R - sg * Math.sqrt(Math.max(0, R * R - sv * sv)) : 0)));
        if (!q) { first = true; continue; }
        if (first) octx.moveTo(...q); else octx.lineTo(...q);
        first = false;
      }
      octx.stroke(); octx.setLineDash([]); octx.lineWidth = lw;
    }
    const tgt = cf.role === 'wafer' ? (cf.target !== undefined ? cf.target : TARGET0) : 0;
    if (tgt > 0) {   // the target band: two upright marks on the wafer's face
      const T = rotAbout(tr.X, U, discRot(cf)), N = cross(U, T), mid = add(add(tr.c, mul(U, HALF + S.beamH / 1000)), mul(N, 0.002));
      octx.strokeStyle = 'rgba(120,255,170,0.85)'; octx.lineWidth = lw * 1.5; octx.beginPath();
      for (const sg of [-1, 1]) {
        const x = mul(T, sg * tgt / 2000), h = Math.sqrt(Math.max(0, R_MIRROR ** 2 - (tgt / 2000) ** 2)) * 0.9;
        const a = proj(add(add(mid, x), mul(U, -h))), b = proj(add(add(mid, x), mul(U, h)));
        if (a && b) { octx.moveTo(...a); octx.lineTo(...b); }
      }
      octx.stroke(); octx.lineWidth = lw;
    }
    const im = cf.role === 'wafer' && imprints.get(id);
    if (im) {   // the imprint: where rays landed on the wafer's face, darker purple the longer they were exposed
      const T = rotAbout(tr.X, U, discAngle(cf.role) + cf.turn * Math.PI / 2), N = cross(U, T);
      const mid = add(add(tr.c, mul(U, HALF + S.beamH / 1000)), mul(N, 0.0015));
      if (dot(N, mid) < 0) {   // its front faces the camera
        const fpx = (DW / 2) / Math.tan(S.fov * Math.PI / 360);
        const span = Math.max(ROW_PITCH / 2, (mask.rows - 1) / 2 * ROW_PITCH), {dose, nb, hw} = im;   // rainbow over the rows: red at the top to violet at the bottom (the beams stay purple)
        for (let kz = 0; kz < WAFER_VBINS; kz++) for (let k = 0; k < nb; k++) {
          const v = dose[kz * nb + k];
          if (v < 0.02) continue;
          const P = add(add(mid, mul(T, -hw + (k + 0.5) * WAFER_BIN)), mul(U, -R_MIRROR + (kz + 0.5) * WAFER_VBIN)), q = proj(P);
          if (!q) continue;
          const zc = -R_MIRROR + (kz + 0.5) * WAFER_VBIN, hue = Math.round(280 * Math.min(1, Math.max(0, (span - zc) / (2 * span))));
          octx.fillStyle = `hsla(${hue},100%,60%,${Math.min(1, v).toFixed(2)})`;   // full after 1 s of light, then fading
          octx.beginPath(); octx.arc(q[0], q[1], Math.max(1, fpx * 0.0007 / P[2]), 0, 7); octx.fill();
        }
      }
    }
    if (!(S.tags || hidden || sel)) continue;
    octx.strokeStyle = sel ? '#e0b0ff' : hidden ? 'rgba(200,170,255,0.4)' : 'rgba(120,230,255,0.45)';
    octx.setLineDash(hidden ? [6, 5] : []); octx.lineWidth = sel ? lw * 2 : lw;
    octx.beginPath();
    for (const [a, b] of cubeEdges(tr)) { const pa = proj(a), pb = proj(b); if (pa && pb) { octx.moveTo(...pa); octx.lineTo(...pb); } }
    octx.stroke(); octx.setLineDash([]);
    const top = proj(add(tr.c, mul(U, HALF * 1.1)));
    if (top && (S.tags || sel)) { octx.fillStyle = octx.strokeStyle; octx.fillText(`#${id}`, top[0] - 12, top[1] - 6); }
    if (sel) {   // arrow: the laser's direction, or the mirror's reflecting side
      const cfg = cubeCfg(id), base = add(tr.c, mul(U, HALF + S.beamH / 1000));
      const D = cfg.role === 'laser' ? rotAbout(tr.X, U, cfg.turn * Math.PI / 2 + (cfg.aim || 0) * Math.PI / 180)
        : DISC_ROLES.has(cfg.role) ? cross(U, rotAbout(tr.X, U, discRot(cfg))) : null;
      if (D) {
        const a = proj(base), b = proj(add(base, mul(D, 0.05)));
        if (a && b) { octx.strokeStyle = '#ffd24a'; octx.lineWidth = lw * 2.5; octx.beginPath(); octx.moveTo(...a); octx.lineTo(...b); octx.stroke();
          octx.fillStyle = '#ffd24a'; octx.beginPath(); octx.arc(b[0], b[1], lw * 4, 0, 7); octx.fill(); }
      }
    }
  }
  octx.lineWidth = lw;
}

// ---------- tapping a cube: its role and how its tile is turned ----------
let lastDims = [1, 1];
ov.style.pointerEvents = 'auto';
ov.addEventListener('click', e => {
  const [DW, DH] = lastDims, r = ov.getBoundingClientRect();
  const s = Math.min(r.width / DW, r.height / DH), ox = r.left + (r.width - DW * s) / 2, oy = r.top + (r.height - DH * s) / 2;
  const x = (e.clientX - ox) / s, y = (e.clientY - oy) / s, proj = projector(DW, DH);
  let best = null, bd = DW * 0.08;
  for (const [id, tr] of tracks) {
    if (!tr.confirmed) continue;
    for (const k of [0, 1]) { const p = proj(add(tr.c, mul(U, HALF * k))); if (p) { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; best = id; } } }
  }
  if (best === null) { hideCfg(); return; }
  selected = best; showCfg();
});
// The selected cube's own settings: sliders, each shown for the roles it belongs to. Stored with the cube's
// role and turn (euvMirrors.cubes); Defaults drops them again.
const ctlVal = (c, id, cfg) => c.get ? c.get(id, cfg) : cfg[c.k] !== undefined ? cfg[c.k] : typeof c.def === 'function' ? c.def() : c.def;
const CTL = [
  {k: 'f', roles: ['mirror'], name: 'Focal length', min: -40, max: 40, step: 0.5,
    title: 'The slider sets 1/f (dioptres): the middle is a flat mirror (f infinite), right concave (focusing, f > 0), left convex (spreading, f < 0)',
    get: (id, cfg) => { const f = focal(id, cfg); return f ? Math.round(2000 / f) / 2 : 0; }, put: v => ({f: v ? 1000 / v : 0}),
    text: v => v ? `${fLabel(1000 / v)} mm · ${v > 0 ? 'concave' : 'convex'}` : 'flat (f ∞)'},
  {k: 'tilt', roles: ['mirror', 'reticle'], name: 'Tilt trim', min: -15, max: 15, step: 0.5, def: 0,
    title: 'Turns the mirror for the light by a few degrees, without moving the cube; the turned surface is drawn dashed', text: v => `${v > 0 ? '+' : ''}${v}°`},
  {k: 'refl', roles: ['mirror', 'reticle'], name: 'Reflectivity', min: 10, max: 100, step: 5, def: () => S.refl,
    title: 'The share of light reflected at each bounce (real EUV mirrors: about 70%); otherwise the Mirror reflectivity setting', text: v => `${v}%`},
  {k: 'size', roles: ['mirror', 'reticle', 'wafer'], name: 'Virtual size', min: 20, max: 200, step: 5, def: 40,
    title: 'How wide the disc acts for the light. Larger than the real 40 mm makes aligning several mirrors easier; the virtual surface is drawn dashed',
    text: v => `${v} mm` + (v === 40 ? ' (real)' : ' (virtual)')},
  {k: 'on', type: 'check', roles: ['laser'], name: 'Laser on', def: true, title: 'Switch this source off (its housing still blocks light)'},
  {k: 'hue', roles: ['laser'], name: 'Colour', min: 0, max: 360, step: 5, def: HUE0,
    title: 'The colour of this source\'s beam (the wafer\'s imprint stays rainbow)', text: v => v === HUE0 ? 'purple (EUV)' : `hue ${v}°`, paint: v => `hsl(${v},100%,72%)`},
  {k: 'rays', roles: ['laser'], name: 'Rays', min: 1, max: 41, step: 2, def: () => S.rays,
    title: 'Rays in this source\'s fan: few to see the paths, many for a fine imprint (otherwise the Rays setting)', text: v => `${v}`},
  {k: 'div', roles: ['laser'], name: 'Beam angle', min: 0, max: 30, step: 0.5, def: () => S.div,
    title: 'Half angle of the fan of rays (the Divergence setting, for this source only)', text: v => `± ${v}°`},
  {k: 'aim', roles: ['laser'], name: 'Aim', min: -45, max: 45, step: 0.5, def: 0,
    title: 'Turns the beam away from the housing\'s straight-ahead direction', text: v => `${v > 0 ? '+' : ''}${v}°`},
  {k: 'period', roles: ['reticle'], name: 'Exposure', min: 0.5, max: 10, step: 0.5, def: MASK_PERIOD / 1000,
    title: 'How long each mask pattern stays (Reticle pattern on); then the next pattern goes to the next row', text: v => `${v} s per row`},
  {k: 'rows', roles: ['reticle'], name: 'Rows', min: 1, max: 12, step: 1, def: MASK_ROWS,
    title: 'Rows printed on the wafer, 2.5 mm apart, before starting at the top again', text: v => `${v}`},
  {k: 'open', roles: ['reticle'], name: 'Mask open', min: 10, max: 90, step: 5, def: 50,
    title: 'The share of rays the mask lets through in each pattern', text: v => `${v}% of rays`},
  {k: 'target', roles: ['wafer'], name: 'Target', min: 0, max: 30, step: 0.5, def: TARGET0,
    title: 'A band this wide in the middle of the wafer (green marks): the score is the share of the light let through by the mask that lands inside it. 0: no target',
    text: v => v ? `${v} mm` : 'off'},
  {k: 'fade', roles: ['wafer'], name: 'Imprint fade', min: 1, max: 60, step: 1, def: IMPRINT_FADE,
    title: 'How long a fully exposed spot takes to fade away', text: v => `${v} s`},
  {k: 'lock', type: 'check', roles: ['laser', 'mirror', 'reticle', 'wafer', 'none'], name: 'Lock in place', def: false,
    title: 'Keep this cube where it was last seen while it is hidden (by a hand, another cube...), however long; it still moves when seen'},
];
const showVal = (c, v) => { c.out.textContent = c.text(v); if (c.paint) c.out.style.color = c.paint(v); };
for (const c of CTL) {
  const l = document.createElement('label');
  l.className = 'cc'; l.title = c.title || '';
  if (c.type === 'check') {
    l.className = 'chk'; l.innerHTML = `<input type="checkbox"> ${c.name}`; c.in = l.querySelector('input');
    c.in.addEventListener('change', () => setCfg({[c.k]: c.in.checked}, true));
  } else {
    l.innerHTML = `<span>${c.name}</span><b></b><input type="range" min="${c.min}" max="${c.max}" step="${c.step}"${c.k === 'f' ? ' list="ccTicks"' : ''}>`;
    c.in = l.querySelector('input'); c.out = l.querySelector('b');
    c.in.addEventListener('input', () => { const v = +c.in.value; showVal(c, v); setCfg(c.put ? c.put(v) : {[c.k]: v}, true); });
  }
  c.el = l;
  $('ccCtl').appendChild(l);
}
function showCfg() {
  const cfg = cubeCfg(selected);
  for (const c of CTL) {
    c.el.style.display = c.roles.includes(cfg.role) ? '' : 'none';
    const v = ctlVal(c, selected, cfg);
    if (c.type === 'check') { c.in.checked = !!v; continue; }
    c.in.value = String(v); showVal(c, +c.in.value);
  }
  $('ccDef').style.display = cfg.role === 'none' ? 'none' : '';
  $('ccTitle').textContent = `Cube #${selected}`;
  for (const b of $('ccRole').children) b.classList.toggle('on', b.dataset.r === cfg.role);
  $('ccSide').checked = !!cfg.oneSide;
  $('ccSideL').style.display = cfg.role === 'mirror' || cfg.role === 'reticle' ? '' : 'none';
  $('ccTurn').style.display = cfg.role === 'none' ? 'none' : '';
  $('ccClear').style.display = cfg.role === 'wafer' ? '' : 'none';
  $('ccHint').textContent = cfg.role === 'laser' ? 'The yellow arrow shows where the source points (the middle of its fan, with the aim).'
    : cfg.role === 'wafer' ? 'The wafer takes in the light that reaches it and keeps its imprint; the label shows how many rays land on it and how wide the spot is.'
    : DISC_ROLES.has(cfg.role) ? (cfg.role === 'reticle' ? 'The reticle is a flat mirror with a mask: with Reticle pattern on, the mask changes every 2 s and blocks a random part of the rays. ' : '') +
      (cfg.oneSide ? 'The yellow arrow shows the reflecting side; turn twice to swap sides.' : 'The yellow arrow is the mirror\'s normal.') : '';
  $('cubeCfg').style.display = 'flex';
}
function hideCfg() { selected = null; $('cubeCfg').style.display = 'none'; }
function setCfg(ch, quiet) { CFG[selected] = Object.assign({}, cubeCfg(selected), ch); save('euvMirrors.cubes', CFG); if (!quiet) showCfg(); }
for (const b of $('ccRole').children) b.onclick = () => setCfg({role: b.dataset.r});
$('ccTurn').onclick = () => setCfg({turn: (cubeCfg(selected).turn + 1) % 4});
$('ccSide').onchange = () => setCfg({oneSide: $('ccSide').checked});
$('ccDef').onclick = () => {   // this cube's sliders back to their defaults (role, turn and sides stay)
  const cfg = cubeCfg(selected);
  CFG[selected] = {role: cfg.role, turn: cfg.turn, oneSide: cfg.oneSide, lock: cfg.lock}; save('euvMirrors.cubes', CFG); showCfg();
};
$('ccClose').onclick = hideCfg;
$('ccClear').onclick = () => { imprints.delete(selected); bestScore.delete(selected); };

// ---------- pull down to refresh ----------
// The page does not scroll (the picture fills it), so the browser's own pull-to-refresh never starts:
// one finger dragged down over the picture by PULL_PX reloads the page (the newest version).
const PULL_PX = 140;
let pull = null;   // {x, y} where the drag started
const pullEl = $('pull');
function pullShow(dy) {
  if (dy <= 10) { pullEl.style.display = 'none'; return; }
  pullEl.style.display = 'block';
  pullEl.style.transform = `translate(-50%, ${Math.min(dy, PULL_PX * 1.3) * 0.6}px)`;
  pullEl.textContent = dy >= PULL_PX ? '\u21BB Release to refresh' : '\u2193 Pull down to refresh';
  pullEl.style.opacity = Math.min(1, dy / PULL_PX).toFixed(2);
}
ov.addEventListener('touchstart', e => { pull = e.touches.length === 1 ? {x: e.touches[0].clientX, y: e.touches[0].clientY, dy: 0} : null; if (!pull) pullShow(0); }, {passive: true});
ov.addEventListener('touchmove', e => {
  if (!pull || e.touches.length !== 1) { pull = null; pullShow(0); return; }
  const dx = e.touches[0].clientX - pull.x; pull.dy = e.touches[0].clientY - pull.y;
  if (Math.abs(dx) > pull.dy) { pullShow(0); return; }   // sideways, not a pull
  pullShow(pull.dy);
}, {passive: true});
ov.addEventListener('touchend', () => {
  const go = pull && pull.dy >= PULL_PX; pull = null;
  if (go) { pullEl.textContent = '\u21BB Refreshing...'; location.reload(); } else pullShow(0);
});
ov.addEventListener('touchcancel', () => { pull = null; pullShow(0); });

// ---------- main loop ----------
let lastT = performance.now(), fps = 0, lastStamp = null, lastSource = null;
function frame(now) {
  requestAnimationFrame(frame);
  if (!api || !gl || !source) return;
  const [sw, sh] = srcSize(); if (!sw || !sh) return;
  const ds = Math.min(1, 1920 / sw), DW = Math.round(sw * ds), DH = Math.round(sh * ds);
  const pw = Math.min(+S.procw, sw), ph = Math.round(sh * pw / sw);
  if (procCanvas.width !== pw || procCanvas.height !== ph) { procCanvas.width = pw; procCanvas.height = ph; }
  lastDims = [DW, DH];
  // A new picture? Video: its time moved on. Photo: once, then 4x a second (settings may change).
  const stamp = source === video ? video.currentTime : Math.floor(now / 250);
  const fresh = stamp !== lastStamp || source !== lastSource || glc.width !== DW;
  if (fresh) { detectAndTrack(now, pw, ph, DW / pw); lastStamp = stamp; }
  const beams = traceBeams(now);
  render(now, DW, DH, beams, fresh || source !== lastSource);
  lastSource = source;
  drawOverlay(DW, DH, now);
  if (wantShot) { wantShot = false; saveShot(DW, DH); }
  recordFrame();
  fps =fps * 0.9 + 100 / Math.max(1, now - lastT); lastT = now;
  const list = [...tracks].filter(([, t]) => t.confirmed)
    .map(([id, t]) => `${({laser: 'L', mirror: 'M', reticle: 'R', wafer: 'W'})[cubeCfg(id).role] || '-'}${id}${t.seenNow ? '' : '(hidden)'}`);
  $('hud').textContent = `${fps.toFixed(0)} fps | cubes: ${list.join(' ') || 'none'} | beam segments ${beams.segs.length} | ${VERSION}` +
    (uSeen ? '' : ' | looking for upright cubes...');
}
requestAnimationFrame(frame);
