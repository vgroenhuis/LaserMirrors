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
const MIRROR_FACE = 0.0017;   // a mirror's reflecting face lies this far in front of its holder's middle (measured with a real laser, reports 0005-0012)

const VERSION = 'EUV v38 (2026-12-21)';   // bump on every release (and app.js?v= in index.html): shown in the HUD and on the start screen
document.getElementById('ver').textContent = VERSION;

// ---------- settings ----------
const DEFAULTS = {fov: 65, lensK: 0, beamD: 9, rayD: 1.5, refl: 70, sheet: 0.35, gain: 1, darken: 20, mask: true, beamH: 24.6, hold: 30, snap: 8, snapA: 3, maxLen: 1.5,
  margin: 30, confirm: 2, turned: true, edgeYaw: true, flat: true, autoFov: false, camdev: '', tags: false, rejected: false, camres: '1280x720', procw: '960'};
const load = (k, d) => { try { return Object.assign({}, d, JSON.parse(localStorage.getItem(k) || '{}')); } catch (e) { return Object.assign({}, d); } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
const S = load('euvMirrors.settings', DEFAULTS);
if (!S.autoFovOff) { S.autoFov = false; S.autoFovOff = true; save('euvMirrors.settings', S); }   // auto FOV is off by default now, also where it was saved on
if (S.lensV !== 2) { S.fov = DEFAULTS.fov; S.lensK = 0; S.lensV = 2; save('euvMirrors.settings', S); }   // calibrations before v32 could be far off, and were across the picture's width: start afresh
const SRC0 = {div: 3, rays: 15};   // a source's default: a fan of 15 rays, +-3 degrees
// The standard set of cubes: #0 the source, #1 the wafer (where the light should end), #2 the
// reticle (the mask: a flat mirror, reflecting on its front only), any other id a
// mirror, flat until its panel gives it a focal length.
const ROLE_DEFAULT = {0: 'laser', 1: 'wafer', 2: 'reticle'};
const defRole = id => ROLE_DEFAULT[id] || 'mirror';
// A 40 mm disc standing upright in a slotted cradle (CAD generators, game tiles): the mirror holder
// and the mask holder (reticle: the mirror with a mask in front) have it on the diagonal, facing
// (+X +Y); the wafer holder has it along Y, facing +X. discAngle: the disc's tangent from +X.
// In the game levels a disc can also be a lens, the camera (on the wafer holder) or a TV screen (on the mask holder).
const DISC_ROLES = new Set(['mirror', 'reticle', 'wafer', 'lens', 'camera', 'screen']);
const FACING_X = new Set(['wafer', 'camera']);
const discAngle = role => FACING_X.has(role) ? -Math.PI / 2 : -Math.PI / 4;
// The disc's tangent from the tile's +X as the light sees it: the tile's turn and, on a mirror, lens or the reticle, the panel's
// tilt trim and fine tilt (the real disc, as drawn into the depth buffer, keeps its holder's angle).
const discRot = cfg => discAngle(cfg.role) + cfg.turn * Math.PI / 2 + (FACING_X.has(cfg.role) ? 0 : ((cfg.tilt || 0) + (cfg.fineH || 0)) * Math.PI / 180);
const reflOf = cfg => (cfg.refl !== undefined ? cfg.refl : S.refl) / 100;   // the share of light a mirror reflects
const CFG = load('euvMirrors.cubes', load('laserMirrors.cubes', {}));   // starts from the laser app's cube setup (roles, turns)   // id -> {role: 'laser'|'mirror'|'reticle'|'wafer'|'none', turn: 0..3, oneSide, f}
if (CFG._v !== 2) {   // the standard set changed (cubes #0-#6): their roles and focal lengths start afresh, turns are kept
  for (const k of Object.keys(CFG)) if (+k <= 6 && CFG[k]) { CFG[k] = Object.assign({}, CFG[k], {role: defRole(+k)}); delete CFG[k].f; if (+k === 2) CFG[k].oneSide = true; }
  CFG._v = 2; save('euvMirrors.cubes', CFG);
}
if (!S.srcMoved) {   // the source's settings moved from Settings to its own panel (v32)
  const o = {beam: S.beam, div: S.div, rays: S.rays};
  for (const k of new Set(['0', ...Object.keys(CFG)])) {
    const c = CFG[k] || (k === '0' ? {role: 'laser', turn: 0, oneSide: false} : null);
    if (!c || c.role !== 'laser') continue;
    const n = Object.assign({}, c), v = (a, b) => a !== undefined ? a : b;
    if ((c.beam || o.beam) === 'straight') { n.rays = 1; n.div = 0; }
    else for (const q of ['div', 'rays']) if (v(c[q], v(o[q], SRC0[q])) !== SRC0[q]) n[q] = v(c[q], o[q]);
    delete n.beam; CFG[k] = n;
  }
  delete S.beam; delete S.div; delete S.rays; S.srcMoved = true;
  save('euvMirrors.cubes', CFG); save('euvMirrors.settings', S);
}
const physCfg = id => CFG[id] || {role: defRole(id), turn: 0, oneSide: id !== 0};
// In free play a cube is what its panel says (CFG). In a game level the level says what it is (its role, focal
// length, size...; see LEVELS); only how its tile is turned and whether it is locked stay the player's, plus the
// adjustments made in its panel in this level (GSTATE.adj).
// A source always points along its cube's +X, as its holder does (no turn or aim).
function cubeCfg(id) {
  const c = cubeCfg0(id);
  return c.role === 'laser' && (c.turn || c.aim) ? Object.assign({}, c, {turn: 0, aim: 0}) : c;
}
function cubeCfg0(id) {
  const c = physCfg(id);
  if (!GAME.on || !GAME.lv) return c;
  const lv = GAME.lv;
  const spec = id === 0 ? {role: 'laser'} : (lv.cubes && lv.cubes[id]) || (id === 1 ? {role: 'wafer'} : id === 2 ? {role: 'reticle', oneSide: true} : lv.def || FLAT);
  const adj = (GSTATE.adj[lv.id] || {})[id] || {};
  return Object.assign({turn: c.turn || 0, lock: c.lock, oneSide: c.oneSide !== undefined ? c.oneSide : id !== 0, size: 40, refl: 100, target: 0}, lv.all || {}, spec, adj);
}

for (const k of Object.keys(DEFAULTS)) {
  const el = $(k); if (!el) continue;
  if (el.type === 'checkbox') el.checked = !!S[k]; else el.value = S[k];
  const show = () => { const sp = document.querySelector(`[data-for="${k}"]`); if (sp) sp.textContent = el.type === 'range' ? S[k] : el.value; };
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
// The lens (field of view across the picture's long side, so it holds however the phone is turned, and
// distortion lensK) is kept per camera and resolution: a phone's lenses differ a lot (main about 65
// degrees, ultra-wide over 100), and the browser may pick either one.
const LENS_CAL = load('laserMirrors.lens', {});   // camera key -> {fov, k, id, m: 2 (calibrated on a whole scene)}
for (const k of Object.keys(LENS_CAL)) if (LENS_CAL[k].m !== 2) delete LENS_CAL[k];   // up to v35 from one cube: up to 10 degrees off
const focalPx = (w, h) => (Math.max(w, h) / 2) / Math.tan(S.fov * Math.PI / 360);
const lensKNow = () => calib ? 0 : S.lensK;   // distortion taken out of the picture (while calibrating it is shown as it is)
let camKey = null, camId = null;   // the camera in use: its label and resolution, and the browser's id for it
// A message across the top of the picture for a few seconds (the field of view in use, when the camera starts).
let toastTimer = null;
function toast(msg, ms) {
  const t = $('toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.style.display = 'none', ms);
}
function keepLens() { if (camKey) { LENS_CAL[camKey] = {fov: S.fov, k: S.lensK, id: camId, m: 2}; save('laserMirrors.lens', LENS_CAL); } }
function setLens(fov, k, persist) {
  S.fov = Math.round(fov * 100) / 100; S.lensK = Math.round(k * 1000) / 1000;
  for (const q of ['fov', 'lensK']) { $(q).value = S[q]; document.querySelector(`[data-for="${q}"]`).textContent = S[q]; }
  save('euvMirrors.settings', S);
  if (persist && camKey) {
    keepLens();
    if (stream) listCameras(stream.getVideoTracks()[0].getSettings().deviceId);   // lens names follow the fitted FOV
  }
}
$('fov').addEventListener('input', keepLens); $('lensK').addEventListener('input', keepLens);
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
  for (const k in LENS_CAL) if ((l && k.startsWith(l + '@')) || (d.id && LENS_CAL[k].id === d.id)) fov = Math.max(fov, LENS_CAL[k].fov);
  if (fov) return `${fov > 85 ? 'wide' : fov < 45 ? 'tele' : 'standard'} (${Math.round(fov)}°)`;
  if (/^(back|front) camera$/i.test(l.trim())) return 'standard';
  return `${n === 0 ? 'main' : `lens ${n + 1}`} (not calibrated)`;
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
  if (calib) calibCancel('Calibration stopped: another camera was chosen. Tap Calibrate camera to calibrate this one.');   // views of two lenses must not be mixed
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
    camKey = `${track.label || st.deviceId || 'camera'}@${Math.max(st.width, st.height)}x${Math.min(st.width, st.height)}`;
    camId = st.deviceId || null;
    if (LENS_CAL[camKey] && camId && LENS_CAL[camKey].id !== camId) { LENS_CAL[camKey].id = camId; save('laserMirrors.lens', LENS_CAL); }
    if (LENS_CAL[camKey]) setLens(LENS_CAL[camKey].fov, LENS_CAL[camKey].k || 0); else setLens(DEFAULTS.fov, 0);   // another camera's lens says nothing about this one
    const lens = st.width && st.height ? ` at ${st.width}x${st.height}` : '';
    toast(LENS_CAL[camKey] ? `Camera FOV ${S.fov}° (calibrated earlier for this camera${lens})`
      : `Camera FOV ${S.fov}° (not yet calibrated for this camera${lens}: ${S.autoFov ? 'auto FOV fits it once a cube shows two side faces' : 'tap Calibrate camera in Settings'})`, 7000);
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
  $('panelBtn').innerHTML = '&#9881;<span class="t"> Settings</span> ' + (open ? '&#9662;' : '&#9652;');
  save('laserMirrors.panel', {open});
}
setPanel(load('laserMirrors.panel', {open: innerWidth >= 900}).open);
$('panelBtn').onclick = () => setPanel($('bar').classList.contains('collapsed'));
const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
// The fullscreen button: corners pointing out (enter) or in (leave). Hidden where the browser has no
// fullscreen for a page (Safari on iPhone).
const FS_ICON = d => `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="${d}"/></svg>`;
// four arrows out from the middle (enter), or in to it (leave)
const FS_IN = FS_ICON('M6.5 6.5L1.5 1.5M1.5 5.5V1.5H5.5M9.5 6.5L14.5 1.5M10.5 1.5H14.5V5.5M6.5 9.5L1.5 14.5M1.5 10.5V14.5H5.5M9.5 9.5L14.5 14.5M10.5 14.5H14.5V10.5'),
  FS_OUT = FS_ICON('M1.5 1.5L6.5 6.5M2.5 6.5H6.5V2.5M14.5 1.5L9.5 6.5M9.5 2.5V6.5H13.5M1.5 14.5L6.5 9.5M2.5 9.5H6.5V13.5M14.5 14.5L9.5 9.5M9.5 13.5V9.5H13.5');
if (!(document.fullscreenEnabled || document.webkitFullscreenEnabled)) $('fsBtn').style.display = 'none';
const syncFs = () => {
  const on = !!fsElement();
  $('fsBtn').innerHTML = (on ? FS_OUT : FS_IN) + `<span class="t"> ${on ? 'Exit fullscreen' : 'Fullscreen'}</span>`;
  $('fsBtn').title = on ? 'Leave fullscreen' : 'Fullscreen';
};
syncFs();
$('fsBtn').onclick = () => {
  const r = document.documentElement;
  try {
    if (!fsElement()) (r.requestFullscreen ? r.requestFullscreen() : r.webkitRequestFullscreen())?.catch?.(syncFs);
    else (document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen())?.catch?.(syncFs);
  } catch (e) {}
  setTimeout(syncFs, 1000);
};
['fullscreenchange', 'webkitfullscreenchange'].forEach(ev => document.addEventListener(ev, syncFs));
$('reset').onclick = resetTracking;
// Everything back as it came: all settings and all cubes (roles, turns, focal lengths...). What belongs to the camera
// (which one, its resolution, the calibration) and the game's progress stay.
$('defaults').onclick = () => {
  if (!confirm('Put all settings and all cubes (focal lengths, roles, turns) back to their defaults? The camera calibration and your game progress are kept.')) return;
  const keep = new Set(['fov', 'lensK', 'camdev', 'camres', 'procw']);
  for (const k of Object.keys(DEFAULTS)) if (!keep.has(k)) S[k] = DEFAULTS[k];
  for (const k of Object.keys(CFG)) if (k !== '_v') delete CFG[k];
  save('euvMirrors.settings', S); save('euvMirrors.cubes', CFG);
  for (const k of Object.keys(DEFAULTS)) {
    const el = $(k), sp = document.querySelector(`[data-for="${k}"]`); if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!S[k]; else el.value = S[k];
    if (sp) sp.textContent = S[k];
  }
  hideCfg(); toast('All settings and cubes are back to their defaults', 4000);
};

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

// ---------- report: the current frame and everything known about it, sent to Vincent's server ----------
// The camera frame, the picture as shown, the settings, the cubes found and the traced light, to look into
// what went wrong later (receiver: ~/apps/laser-reports on the CloSer server). Only on a tap of Report.
const REPORT_URL = 'https://closer.ram.eemcs.utwente.nl/laser-reports/api/report', REPORT_LABEL = '&#9873;<span class="t"> Report</span>';
let wantReport = 0, reportRaw = null, lastCalib = null;   // wantReport: 1 take the camera frame, 2 take the picture and send
const history60 = [];   // the last 60 searched frames: what was detected and which way was up, to see how things went wrong
function noteFrame(now, dets, pw, ph) {
  history60.push({t: Math.round(now), pw, ph, U: U.slice(), dets: dets.filter(d => d.margin > 10).map(d => ({id: d.id, m: Math.round(d.margin), c: d.corners.map(p => [+p.x.toFixed(2), +p.y.toFixed(2)])}))});
  if (history60.length > 60) history60.shift();
}
function reportState(text, ms) {
  const b = $('report'); b.disabled = !!text && !ms; b.innerHTML = text || REPORT_LABEL;
  if (ms) setTimeout(() => reportState(''), ms);
}
$('report').onclick = () => {
  if (wantReport) return;
  if (!source) { toast('Start the camera first: a report holds the picture you see.', 4000); return; }
  const ok = load('laserMirrors.reportOk', {ok: false});
  if (!ok.ok) {
    if (!confirm('Report a problem: this sends the current camera picture, the app\'s settings and what it detected to Vincent Groenhuis\' server at the University of Twente. Send it?')) return;
    save('laserMirrors.reportOk', {ok: true});   // asked once
  }
  wantReport = 1; reportState('&#8987;');
};
const jpegOf = (list, w, h, q) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); for (const l of list) x.drawImage(l, 0, 0);
  return c.toDataURL('image/jpeg', q);
};
function reportFrame(DW, DH) { drawVideo(DW, DH, 0, 0); reportRaw = jpegOf([glc], DW, DH, 0.95); wantReport = 2; }
function cameraInfo() {
  const t = stream && stream.getVideoTracks()[0];
  if (!t) return null;
  const get = f => { try { return t[f] ? t[f]() : null; } catch (e) { return null; } }, drop = o => { if (o) { o = Object.assign({}, o); delete o.deviceId; delete o.groupId; } return o; };
  return {label: t.label, key: camKey, settings: drop(get('getSettings')), capabilities: drop(get('getCapabilities')), all: cams.map(c => ({label: c.label, facing: c.facing}))};
}
async function sendReport(DW, DH, beams) {
  wantReport = 3;
  try {
    const el = e => ({id: e.id, kind: e.kind || 'laser', p: e.p, d: e.d, N: e.N, hw: e.hw, f: e.f, R: e.R}), R = beams.R, settings = Object.assign({}, S);
    delete settings.camdev;
    const body = {app: 'LaserMirrors', version: VERSION, time: new Date().toISOString(), frame: reportRaw, view: jpegOf([glc, ov], DW, DH, 0.9),
      settings, cubes: CFG, effective: Object.fromEntries([...tracks.keys()].map(id => [id, cubeCfg(id)])), lens: {fov: S.fov, k: S.lensK, saved: LENS_CAL}, calibration: lastCalib,
      camera: cameraInfo(), picture: {source: srcSize(), shown: [DW, DH], searched: [procCanvas.width, procCanvas.height], video: source === video, hdr: !!hdr},
      mode: GAME.on ? {level: GAME.li + 1, id: GAME.lv.id, phase: GAME.phase, status: $('gStatus').textContent, adjusted: GSTATE.adj[GAME.lv.id]} : 'free play',
      selected, status: $('hud').textContent, up: U, upSeen: uSeen, tableH, layoutFrame, tracks: [...tracks].map(([id, t]) => Object.assign({id}, t)), tags: lastTags, frames: history60.map(o => Object.assign({}, o)), calibrationMessage: $('calibMsg').textContent,
      light: {main: R.main && {via: R.main.seq.map(e => e.id), end: R.main.end}, lasers: R.all.map(el), elements: R.els.map(el), wafers: [...waferStats],
        landed: R.recs.slice(0, 200).map(r => ({on: r.m.id, s: r.s, h: r.h, I: r.I, key: r.key})), segments: beams.segs.slice(0, 1500).map(g => ({A: g.A, B: g.B, a: g.a, w: g.w}))},
      device: {ua: navigator.userAgent, window: [innerWidth, innerHeight], dpr: devicePixelRatio, orientation: screen.orientation && screen.orientation.type}};
    reportRaw = null;
    const rs = await fetch(REPORT_URL, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout ? AbortSignal.timeout(60000) : undefined});
    const a = await rs.json().catch(() => ({}));
    if (!rs.ok) throw new Error(a.detail || `error ${rs.status}`);
    reportState('&#10003;', 2000); toast(`Report #${a.number} sent. Thank you!`, 8000);
  } catch (e) { reportState('&#10007;', 2000); toast('The report could not be sent: ' + e.message, 8000); }
  wantReport = 0;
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
let poor = 0;   // frames in a row whose layout did not fit
let layoutFrame = null, camNow = null;   // the camera's place on the table: {R, t, at (time)} (see fitCamera)
const tracks = new Map();   // id -> {c, X, n (frames seen in a row), confirmed, lastSeen, seenNow}
let lastTags = [];          // for drawing: [{id, corners (display px), face, ok}]
function resetTracking() { tracks.clear(); imprints.clear(); bestScore.clear(); if (GAME.on) { GAME.okSince = null; GAME.best = null; } U = UP0.slice(); uSeen = false; tableH = null; layoutFrame = null; camNow = null; selected = null; hideCfg(); }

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

// Which way is up, from two side tags of one cube (their axes Ra, Rb) and its vertical edge v: 1 if v points up, -1 if
// down, 0 if they do not say. Going round the cube counterclockwise seen from above, each side's tag is turned a quarter
// turn more; read upside down, the turns run the other way. (Up to v31 the sign came from the last frame, so once
// upside down it stayed so: beams ran under the table.)
function upSign(Ra, Rb, v) {
  const turn = (R, u) => {
    let k = 0, b = -2;
    for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2, d = dot(add(mul(R[0], Math.sin(a)), mul(R[1], -Math.cos(a))), u); if (d > b) { b = d; k = i; } }
    return k;
  };
  const fits = u => dot(rotAbout(Ra[2], u, (turn(Rb, u) - turn(Ra, u)) * Math.PI / 2), Rb[2]) > 0.7;
  const p = fits(v), n = fits(mul(v, -1));
  return p === n ? 0 : p ? 1 : -1;
}

// ---------- the camera's place, from all tag corners at once ----------
// World frame: z up, the cubes' centres at z = 0 on the table. cam = {R: the world's axes in camera coordinates, t: its origin}.
// Every cube kept has a place P = [x, y], heading th and height z in it (z = 0 on the table; a cube held up has its own).
const FACE_TAGS = [false, true].map(turned => [0, 1, 2, 3].map(k => faceTag(k, turned)));
const toCam = (q, w) => add(q.t, add(mul(q.R[0], w[0]), add(mul(q.R[1], w[1]), mul(q.R[2], w[2]))));
const toWorld = (q, p) => { const d = sub(p, q.t); return q.R.map(a => dot(a, d)); };
const cubeCorners = (tr, k) => { const c = Math.cos(tr.th), s = Math.sin(tr.th);
  return FACE_TAGS[S.turned ? 1 : 0][k].pts.map(p => [tr.P[0] + c * p[0] - s * p[1], tr.P[1] + s * p[0] + c * p[1], (tr.z || 0) + p[2]]); };
// Residuals of world points w seen at o (pixels from the picture's middle), and the rows of their derivatives for motions dP (camera coordinates).
function pixelRow(P, o, f) { const z = Math.max(P[2], 0.02); return [f * P[0] / z - o[0], f * P[1] / z - o[1]]; }
const pixelJac = (P, dP, f) => { const z = Math.max(P[2], 0.02); return [f * (dP[0] - P[0] / z * dP[2]) / z, f * (dP[1] - P[1] / z * dP[2]) / z]; };
const HUBER = 1.5;   // px: corners further off than this pull less (a corner dragged off its tag)
function normalEq(list, n, f) {   // list: [P, o, [dP per unknown]]
  const H = Array.from({length: n}, () => new Array(n).fill(0)), g = new Array(n).fill(0);
  let cost = 0;
  for (const [P, o, D] of list) {
    const e = pixelRow(P, o, f), a = Math.hypot(e[0], e[1]), w = a > HUBER ? HUBER / a : 1, J = D.map(d => pixelJac(P, d, f));
    cost += a > HUBER ? HUBER * (2 * a - HUBER) : a * a;
    for (let i = 0; i < n; i++) { g[i] += w * (J[i][0] * e[0] + J[i][1] * e[1]); for (let j = 0; j <= i; j++) H[i][j] += w * (J[i][0] * J[j][0] + J[i][1] * J[j][1]); }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) H[j][i] = H[i][j];
  return {H, g, cost};
}
const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
function fitCamera(pts, q, f, iters = 12) {   // pts: [[world point, pixel]]
  const eq = q => normalEq(pts.map(([w, o]) => { const P = toCam(q, w), a = sub(P, q.t); return [P, o, [...AXES.map(e => cross(e, a)), ...AXES]]; }), 6, f);
  let E = eq(q), lam = 1e-4;
  for (let i = 0; i < iters; i++) {
    const d = solve(E.H.map((row, a) => row.map((x, b) => a === b ? x * (1 + lam) + 1e-9 : x)), E.g.map(x => -x));
    if (!d) break;
    const q1 = poseStep(q, d), E1 = eq(q1);
    if (E1.cost < E.cost) { const small = E.cost - E1.cost < 1e-4 * E.cost; q = q1; E = E1; lam = Math.max(1e-7, lam / 10); if (small) break; }
    else { lam *= 10; if (lam > 1e3) break; }
  }
  return {R: q.R, t: q.t, cost: E.cost};
}
// One cube's place, heading (and height, if free) from its corners in this frame, the camera known. tr.info says how
// well its place is known from the frames before (fading over about 25 frames), so a far or slanted view of it
// moves it little. fresh: from this frame alone.
const KEEP = 0.96;
function fitCube(tr, tags, cam, f, free, fresh) {
  const n = free ? 4 : 3;
  for (let i = 0; i < (fresh ? 10 : 1); i++) {
    const c = toCam(cam, [...tr.P, tr.z || 0]);
    const {H, g} = normalEq(tags.flatMap(({k, px}) => cubeCorners(tr, k).map((w, j) => { const P = toCam(cam, w); return [P, px[j], [cam.R[0], cam.R[1], cross(cam.R[2], sub(P, c)), cam.R[2]].slice(0, n)]; })), n, f);
    const L = !fresh && tr.info && tr.info.length === n ? tr.info.map((row, a) => row.map((x, b) => KEEP * x + H[a][b])) : H;
    const d = solve(L.map((row, a) => row.map((x, b) => a === b ? x * 1.0001 + 1e-6 : x)), g.map(x => -x));
    tr.info = L;
    if (!d) return;
    const lim = Math.min(1, 0.05 / Math.max(1e-9, Math.hypot(d[0], d[1], d[3] || 0)), 0.3 / Math.max(1e-9, Math.abs(d[2])));
    tr.P = [tr.P[0] + lim * d[0], tr.P[1] + lim * d[1]]; tr.th += lim * d[2]; tr.z = free ? (tr.z || 0) + lim * d[3] : 0;
  }
}
const misfit = (tr, tags, cam, f) => {   // rms distance (pixels) of its corners from where they are seen
  let e = 0, n = 0;
  for (const {k, px} of tags) cubeCorners(tr, k).forEach((w, j) => { const [a, b] = pixelRow(toCam(cam, w), px[j], f); e += a * a + b * b; n++; });
  return Math.sqrt(e / n);
};

const sizeOf = tags => Math.max(...tags.map(({px}) => Math.hypot(px[0][0] - px[2][0], px[0][1] - px[2][1]) / 1.41));
const limit = (tr, tags) => Math.max(2.5, 0.05 * sizeOf(tags), 1.7 * Math.min(4, tr.fit0 || 0));   // pixels a standing cube may be off
// The camera's place from these cubes ([{tr, tags}]): starting at the last frame's (from), or else at the tags' own poses (rough).
// Cubes that were moved must not drag it along: what does not fit is left out, the worst first. Returns {cam, used, bad: the worst misfit (1: just allowed)}.
function placeCamera(known, from, rough, f) {
  const place = list => {
    const pts = list.flatMap(({tr, tags}) => tags.flatMap(({k, px}) => cubeCorners(tr, k).map((w, j) => [w, px[j]])));
    const rms = c => Math.sqrt(c.cost / pts.length), a = from && fitCamera(pts, from, f);
    if (a && (rms(a) < 1.5 || !rough)) return a;
    const b = fitCamera(pts, rough, f);
    return a && a.cost < b.cost ? a : b;
  };
  const off = (list, c) => list.map(o => misfit(o.tr, o.tags, c, f) / limit(o.tr, o.tags));
  let list = known, cam = place(list), bad = Math.max(...off(list, cam));
  while (list.length > 1 && bad > 1) {
    let best = null;
    for (let i = 0; i < list.length; i++) {
      const rest = list.filter((_, j) => j !== i), c = place(rest), b = Math.max(...off(rest, c));
      // of two choices that fit, the one where the camera moved least since the last frame
      const e = b + (from ? 5 * len(sub(toWorld(c, [0, 0, 0]), toWorld(from, [0, 0, 0]))) + 2 * len(sub(c.R[0], from.R[0])) : 0);
      if (!best || e < best.e) best = {e, c, rest, b};
    }
    cam = best.c; list = best.rest; bad = best.b;
  }
  return {cam, used: list, bad};
}
// Finds the known cubes again in this frame: {cam, fits: Map tag -> face}, or null when they do not fit. A tag's face shows in its
// shape: seen from the last place, the corners of the four faces' tags come in a different order.
function lockOn(dets, last, f, pxOf) {
  const known = new Map(), face = new Map();
  for (const d of dets) {
    const tr = tracks.get(d.id);
    if (!tr || !tr.P || !tr.confirmed) continue;
    const px = pxOf(d), mid = q => [0, 1].map(i => (q[0][i] + q[1][i] + q[2][i] + q[3][i]) / 4), m = mid(px);
    let best = null;
    for (let k = 0; k < 4; k++) {
      const q = cubeCorners(tr, k).map(w => { const P = toCam(last, w); return [f * P[0] / Math.max(P[2], 0.02), f * P[1] / Math.max(P[2], 0.02)]; }), n = mid(q);
      const turnsRight = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (turnsRight(q[0], q[1], q[2]) * turnsRight(px[0], px[1], px[2]) <= 0) continue;   // seen from behind
      const e = q.reduce((t, a, i) => t + (a[0] - n[0] - px[i][0] + m[0]) ** 2 + (a[1] - n[1] - px[i][1] + m[1]) ** 2, 0);
      if (!best || e < best.e) best = {k, e};
    }
    if (!best || Math.sqrt(best.e / 4) > 0.35 * sizeOf([{px}])) continue;
    face.set(d, best.k);
    if (!known.has(d.id)) known.set(d.id, {tr, tags: []});
    known.get(d.id).tags.push({k: best.k, px});
  }
  if (!known.size) return null;
  const r = placeCamera([...known.values()], last, null, f);
  // too little is left: a camera that jumped, or a wrong layout. One cube moved out of two is fine.
  if (r.bad > 1 || r.used.length < known.size / 2) return null;
  const fits = new Map();
  for (const [d, k] of face) { const o = known.get(d.id), tags = [{k, px: pxOf(d)}]; if (misfit(o.tr, tags, r.cam, f) <= limit(o.tr, tags)) fits.set(d, k); }
  return fits.size ? {cam: r.cam, fits} : null;
}

function detectAndTrack(now, pw, ph, DW, DH) {
  const sx = DW / pw;
  const pctx = procCanvas.getContext('2d', {willReadFrequently: true});
  // The picture shown and the one searched must be the same frame: a video moves on while the tags are
  // being found, and the beam would trail behind the picture. So it goes to the GPU right here.
  uploadVideo();
  if (gl && lensKNow()) { drawVideo(DW, DH, 0); pctx.drawImage(glc, 0, 0, pw, ph); }   // with the lens distortion taken out
  else pctx.drawImage(source, 0, 0, pw, ph);
  const px = pctx.getImageData(0, 0, pw, ph).data;
  if (!gray || gray.length !== pw * ph) gray = new Uint8Array(pw * ph);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (px[i] * 77 + px[i + 1] * 150 + px[i + 2] * 29) >> 8;
  const f = focalPx(pw, ph);
  api.pose(f, f, pw / 2, ph / 2);
  const buf = api.buf(pw, ph, pw);   // first: it may grow the memory, which replaces HEAPU8
  api.M.HEAPU8.set(gray, buf);
  let dets = [];
  try { dets = readDetections(); } catch (e) { console.error(e); }
  noteFrame(now, dets, pw, ph);

  const obs = new Map();   // id -> [cube sightings]
  lastTags = [];
  const okTag = d => {
    const c = d.corners, sides = c.map((p, i) => Math.hypot(p.x - c[(i + 1) % 4].x, p.y - c[(i + 1) % 4].y));
    return d.id <= 29 && d.margin >= S.margin && Math.min(...sides) >= 8 &&
      Math.min(...sides) / Math.max(...sides) > 0.3 && d.pose && d.pose.t[2] > 0 &&
      squareMisfit(d, f, pw / 2, ph / 2) < 0.04;   // good tags: under 0.02 (a pixel or two)
  };
  // The cubes known from the frames before come first: their corners, from the camera's last place, say which face each tag
  // is on and give the camera's place now. Only without that (the start, a lost view) is all found from single tags' poses.
  const cam = {f, cx: pw / 2, cy: ph / 2}, cand = dets.filter(okTag), last = camNow && now - camNow.at < 500 ? camNow : null;
  const pxOf = d => d.corners.map(p => [p.x - pw / 2, p.y - ph / 2]);
  const lock = last && lockOn(dets.filter(d => d.id <= 29 && d.margin >= S.margin), last, f, pxOf);
  // Up, straight from this frame: a cube showing two side faces has its vertical edge along the
  // cross product of their normals. This needs no earlier estimate, so a wrong one (e.g. after a
  // frame with one face-on tag, which reads the same turned 90 degrees) cannot lock in.
  const upFrom = list => {
    const normals = new Map();
    for (const d of list) {
      if (!normals.has(d.id)) normals.set(d.id, []);
      normals.get(d.id).push(d.pose.R);
    }
    let up = [0, 0, 0];
    for (const ns of normals.values()) for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
      if (Math.abs(dot(ns[i][2], ns[j][2])) > 0.3) continue;                // not two faces of one cube (90 +- 17 degrees)
      let v = cross(ns[i][2], ns[j][2]); const s = len(v);
      v = mul(v, 1 / s);
      const sg = S.turned ? upSign(ns[i], ns[j], v) : 0;
      if (sg) v = mul(v, sg);
      else {
        const ref = uSeen && Math.abs(dot(v, U)) > 0.3 ? U : [0, -1, 0];   // camera held roughly upright
        if (dot(v, ref) < 0) v = mul(v, -1);
      }
      up = add(up, mul(v, s));
    }
    return len(up) > 0.5 ? norm(up) : null;
  };
  const up2 = lock ? null : upFrom(cand);
  if (lock) U = lock.cam.R[2]; else if (up2) U = up2;
  const sight = d => { const tr = tracks.get(d.id); return cubeFromTag(d, tr && tr.X, cam); };
  // A tag with a corner off (its white border lost in a shadow, merged with something dark next
  // to it) still decodes, but its pose tilts: the cube it gives leans 30-50 degrees, and can be read
  // as the wrong face. Every cube stands upright on the table, so a tag whose up axis is far from
  // the others' (or from the last frame's, with nothing else in view) is dropped, and up is found
  // again without it. Good tags stay within about 12 degrees, even on a distorted ultra-wide picture.
  const COS20 = Math.cos(20 * Math.PI / 180);
  let sights = cand.map(d => ({d, c: sight(d)})).filter(x => x.c);
  let ref = lock ? U : null;
  if (!lock && sights.length >= 2) {   // the sighting that agrees with most others, and the mean of those
    let bestN = 0, group = null;
    for (const a of sights) { const g = sights.filter(b => dot(a.c.Z, b.c.Z) > COS20); if (g.length > bestN) { bestN = g.length; group = g; } }
    if (bestN >= 2) ref = norm(group.reduce((z, x) => add(z, x.c.Z), [0, 0, 0]));
  }
  if (!ref) ref = up2 || (uSeen && now - upTime < 500 ? U : null);   // the camera turns little in half a second
  if (ref) {
    const bad = new Set(sights.filter(x => dot(x.c.Z, ref) <= COS20).map(x => x.d));
    if (bad.size) {
      U = lock ? ref : upFrom(cand.filter(d => !bad.has(d))) || ref;
      sights = cand.filter(d => !bad.has(d)).map(d => ({d, c: sight(d)})).filter(x => x.c && dot(x.c.Z, U) > COS20);
    }
  }
  const good = new Map(sights.map(x => [x.d, x.c]));
  if (lock) for (const [d, k] of lock.fits) {   // a tag that lies where its cube was expected counts, whatever its own pose says
    const tr = tracks.get(d.id);
    good.set(d, {face: k, c: toCam(lock.cam, [...tr.P, tr.z || 0]), X: add(mul(lock.cam.R[0], Math.cos(tr.th)), mul(lock.cam.R[1], Math.sin(tr.th))), Z: U, w: 1});
  }
  for (const d of dets) {
    const cube = good.get(d) || null;
    if (cube) {
      if (!obs.has(d.id)) obs.set(d.id, []);
      cube.px = pxOf(d);
      obs.get(d.id).push(cube);
    }
    lastTags.push({id: d.id, corners: d.corners.map(p => [p.x * sx, p.y * sx]), face: cube ? cube.face : -1, ok: !!cube});
  }
  const goodDets = dets.filter(d => d.id <= 29 && d.margin >= S.margin);
  if (!calib) autoFovCollect(goodDets, pw, ph, now);

  const seen = [];   // [id, raw centre, X sum, weight, up-axis sum]
  for (const [id, list] of obs) {
    let W = 0, c = [0, 0, 0], X = [0, 0, 0], Z = [0, 0, 0];
    for (const o of list) { W += o.w; c = add(c, mul(o.c, o.w)); X = add(X, mul(o.X, o.w)); Z = add(Z, mul(o.Z, o.w)); }
    seen.push([id, mul(c, 1 / W), X, W, Z]);
  }
  if (lock) tableH = dot(U, lock.cam.t) - HALF; else refineTable(seen);
  if (seen.length) upTime = now;

  // The layout. A hand-held camera moves all the time, so a cube's place in camera coordinates says
  // little from one frame to the next; but the cubes stand still on the table. Their places and headings are kept
  // in a table-fixed frame. In every frame the camera is placed by one fit to all the tag corners in view (see
  // fitCamera): table tilt, position and turn together, so nothing depends on a single tag's shaky pose. Then each
  // cube's kept place is refined a little by its own corners. The steps from here to F give that fit its start, from the
  // tags' own poses. A cube that was moved does not fit for several frames in a row and is placed afresh. Hidden
  // cubes stay put relative to the cubes in view.
  for (const tr of tracks.values()) { tr.seenNow = false; }
  const E1 = horiz(Math.abs(U[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1], U), E2 = cross(U, E1);
  const to2 = v => [dot(v, E1), dot(v, E2)];
  const meas = [];   // [id, tr, 2D place, heading, height (along U), weight of place]
  for (const [id, c0, X0] of seen) {
    const c = onTable(c0), X = horiz(X0, U);
    let tr = tracks.get(id);
    if (!tr) { tr = {c, X, n: 0, confirmed: false, mv: 0}; tracks.set(id, tr); }
    const X2 = to2(X);
    meas.push([id, tr, to2(c), Math.atan2(X2[1], X2[0]), dot(c, U), heightSigma(c) ** -2, c, X]);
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
  const f0 = F || {phi: 0, co: 1, si: 0, T: [0, 0]}, o0 = fromW(f0, [0, 0]), hT = tableH !== null ? tableH + HALF : 0;
  const rough = {R: [sub(mul(E1, f0.co), mul(E2, f0.si)), add(mul(E1, f0.si), mul(E2, f0.co)), U], t: add(add(mul(E1, o0[0]), mul(E2, o0[1])), mul(U, hT))};
  const tagsOf = id => obs.get(id).map(o => ({k: o.face, px: o.px}));
  const from = lock ? lock.cam : last;
  if (meas.length) {
    const known = meas.filter(m => m[1].P && (m[1].confirmed || !anchors.length)).map(m => ({tr: m[1], tags: tagsOf(m[0])}));
    const cam3 = known.length ? placeCamera(known, from, rough, f).cam : from || rough;
    camNow = {R: cam3.R, t: cam3.t, at: now};
    for (const m of meas) {
      const tr = m[1], tags = tr.tagsNow = tagsOf(m[0]);
      const afresh = () => {
        const w = toWorld(camNow, m[6]), x = camNow.R.map(a => dot(a, m[7]));
        tr.P = [w[0], w[1]]; tr.th = Math.atan2(x[1], x[0]); tr.z = 0; tr.info = null; tr.mv = 0;
        if (S.flat) { fitCube(tr, tags, camNow, f, false, true); tr.fit0 = misfit(tr, tags, camNow, f); }
        {   // held up, not on the table? then its height is its own
          const flat = {P: tr.P, th: tr.th, info: tr.info, fit0: tr.fit0};
          tr.P = [w[0], w[1]]; tr.th = Math.atan2(x[1], x[0]); tr.z = w[2]; fitCube(tr, tags, camNow, f, true, true); tr.fit0 = misfit(tr, tags, camNow, f);
          if (S.flat && (tr.fit0 > 0.6 * flat.fit0 || flat.fit0 < 1 || Math.abs(tr.z) < 0.015)) { Object.assign(tr, flat); tr.z = 0; }
        }
      };
      if (!tr.P) afresh();
      else if (misfit(tr, tags, camNow, f) > limit(tr, tags)) { tr.mv = (tr.mv || 0) + 1; if (tr.mv >= 3) afresh(); }   // moved: start again from here
      else { tr.mv = 0; fitCube(tr, tags, camNow, f, !!tr.z || !S.flat, false); }
    }
    // Cubes that agree on another height than the table's are on the table: then its height was wrong (set by one badly
    // seen cube). At least two, and either below it, where no cube can be, or all that are in view.
    const off0 = meas.map(m => m[1]).filter(t => t.P && t.z), mz = off0.reduce((a, t) => a + t.z, 0) / (off0.length || 1);
    if (S.flat && off0.length > 1 && off0.every(t => Math.abs(t.z - mz) < 0.006) && (mz < -0.006 || off0.length === meas.length)) {
      camNow.t = add(camNow.t, mul(camNow.R[2], mz));
      for (const m of meas) { const t = m[1]; if (!t.P) continue; t.z = 0; t.info = null; t.mv = 0; fitCube(t, t.tagsNow, camNow, f, false, true); }
    }
    // A layout that does not fit (a start on a tag whose pose was wrong) is not kept but tried again in the next frame;
    // if it never fits (a wrong field of view), it is taken as it is after a while.
    const worst = Math.max(...meas.map(m => m[1].P ? misfit(m[1], m[1].tagsNow, camNow, f) : 0));
    poor = !lock && worst > 3 ? poor + 1 : 0;
    U = camNow.R[2]; tableH = dot(U, camNow.t) - HALF; uSeen = true;
    if (poor && poor % 15) { for (const tr of tracks.values()) if (tr.seenNow) { tr.P = null; tr.info = null; } camNow = null; uSeen = false; }
  }
  layoutFrame = camNow;
  if (calib && calib.want) calibView(goodDets, pw, ph);
  // Every cube, seen or hidden, is drawn from its kept world pose.
  cam.w = pw; cam.h = ph;
  const anyTags = meas.length > 0;
  // a cube whose id is read but whose tags were all rejected (a misread corner) is still there
  const sawId = new Set(dets.filter(d => d.margin >= S.margin).map(d => d.id));
  for (const [id, tr] of tracks) {
    if (!tr.seenNow) {
      tr.n = 0;
      if (!tr.confirmed || (now - tr.lastSeen > S.hold * 1000 && !cubeCfg(id).lock)) { tracks.delete(id); continue; }   // a locked cube is kept however long it is hidden
    }
    if (tr.P && camNow) {
      tr.c = toCam(camNow, [...tr.P, tr.z || 0]);
      tr.X = add(mul(camNow.R[0], Math.cos(tr.th)), mul(camNow.R[1], Math.sin(tr.th)));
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
      else if (DISC_ROLES.has(role) || role === 'wall') parts.push([add(t2.c, mul(U, up)), 0.024], [add(t2.c, mul(U, (HALF + up) / 2)), 0.02]);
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

// ---------- lens calibration ----------
// Views of a cube showing two side faces: 8 corners whose places on the cube are known. The focal length
// and distortion that let a rigid 40 mm cube land on all of them, with a free pose per view, are fitted
// by least squares on the corners' distances in the picture (bundle adjustment). (Up to v31 each tag's pose
// was solved by itself and their angle compared with 90 degrees: with a pixel of noise that is pulled far to
// the wide side, up to 120 degrees for a 65 degree lens.) The fit also tells how sure it is; if that is
// too poor, nothing is changed.
let calib = null;   // {shots: [{tags: [{id, px}]}], fit, want, fov0}
const CALIB_SURE = 1;   // wanted uncertainty (degrees)
// Automatic: the same pairs are gathered all the time (a cube showing two side faces is common), and
// every 10 new ones the best FOV is fitted again; it is taken when it fits clearly better than
// the current one, and kept for this camera.
const autoFov = {pairs: [], last: 0, newPairs: 0};
function autoFovCollect(dets, pw, ph, now) {
  if (calib || !S.autoFov || LENS_CAL[camKey]) return;   // a calibration knows better
  const n = autoFov.pairs.length;
  collectPairs(autoFov, dets, pw, ph, now, 300);
  autoFov.newPairs += autoFov.pairs.length - n;
  if (autoFov.pairs.length > 60) autoFov.pairs.splice(0, autoFov.pairs.length - 60);
  if (autoFov.newPairs < 10 || autoFov.pairs.length < 12) return;
  autoFov.newPairs = 0;
  const r = lensFit(autoFov.pairs, false);
  if (r && r.sd < 0.7 && r.rms < 1.5 && Math.abs(r.fov - S.fov) >= Math.max(1, 3 * r.sd)) {
    setLens(r.fov, S.lensK, true);
    calibStatus(`Field of view adjusted to ${S.fov}° for this camera`); toast(`Camera FOV fitted: ${S.fov}° (saved for this camera)`, 5000);
    setTimeout(() => { if (!calib) calibStatus(''); }, 6000);
  }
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
    // a view like the last one of this cube adds nothing: something must have moved by 2% of the picture
    const a = l[0].corners.map(p => [p.x, p.y]), b = l[1].corners.map(p => [p.x, p.y]);
    const seen = into.seen = into.seen || {}, was = seen[id], tol = 0.02 * Math.max(pw, ph);
    const near = (p, q) => p.every(c => q.some(e => Math.hypot(c[0] - e[0], c[1] - e[1]) < tol));
    if (was && near([...a, ...b], was)) continue;
    seen[id] = [...a, ...b];
    into.pairs.push({a, b, cx: pw / 2, cy: ph / 2, w: pw, h: ph});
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
  const sg = h3[2] < 0 ? -1 : 1, x = norm(mul(h1, sg)), y0 = mul(h2, sg), y = norm(sub(y0, mul(x, dot(x, y0))));
  return {t: mul(h3, sg * TAG / 2 / lam), x, y, z: cross(x, y)};   // the tag's axes: x right, y down, z into it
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
// The corners of side face k's tag in the cube's own axes (as in cubeFromTag), and the tag's axes there.
function faceTag(k, turned) {
  const a = k * Math.PI / 2, th = turned ? a : 0, n = [Math.cos(a), Math.sin(a), 0], rt = [-Math.sin(a), Math.cos(a), 0], Z = [0, 0, 1];
  const x = add(mul(Z, Math.sin(th)), mul(rt, Math.cos(th))), y = add(mul(Z, -Math.cos(th)), mul(rt, Math.sin(th)));
  return {x, y, z: mul(n, -1), pts: [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([u, v]) => add(mul(n, HALF), add(mul(x, u * TAG / 2), mul(y, v * TAG / 2))))};
}
// q: a cube's pose {R: its axes in camera coordinates, t}. Distances (pixels) of its 8 corners from where they are seen.
function lensRes(p, pts, q, f, k) {
  const out = new Array(16);
  for (let i = 0; i < 8; i++) {
    const c = pts[i], P = add(q.t, add(mul(q.R[0], c[0]), add(mul(q.R[1], c[1]), mul(q.R[2], c[2])))), o = i < 4 ? p.a[i] : p.b[i - 4];
    const z = Math.max(P[2], 1e-3), x = P[0] / z, y = P[1] / z, g = f * (1 + k * (x * x + y * y));
    out[2 * i] = g * x + p.cx - o[0]; out[2 * i + 1] = g * y + p.cy - o[1];
  }
  return out;
}
const sq = r => r.reduce((t, x) => t + x * x, 0);
function poseStep(q, d) {   // d: turn (rad, about the camera's axes), shift (m)
  const w = [d[0], d[1], d[2]], a = len(w), k = a > 1e-12 ? mul(w, 1 / a) : [1, 0, 0];
  const rot = v => add(add(mul(v, Math.cos(a)), mul(cross(k, v), Math.sin(a))), mul(k, dot(k, v) * (1 - Math.cos(a))));
  return {R: q.R.map(rot), t: add(q.t, [d[3], d[4], d[5]])};
}
// Levenberg-Marquardt over every view's pose and ng shared unknowns (0: none, 1: log f, 2: and k), the poses
// eliminated view by view. V: [{p, pts, q}]. Returns {f, k, V, cost, S (the shared unknowns' normal matrix)}.
function lensLM(V, f, k, ng, iters, lam0 = 1e-3) {
  const KP = 0.5 / 0.15;   // k is weakly held near 0 (+-0.15), for views that say nothing about it
  const costOf = (V, f, k) => V.reduce((t, v) => t + sq(lensRes(v.p, v.pts, v.q, f, k)), 0) + (ng > 1 ? (KP * k) ** 2 : 0);
  let cost = costOf(V, f, k), lam = lam0, S = null;
  const E = 1e-6;
  for (let it = 0; it < iters; it++) {
    const N = V.map(v => {
      const r0 = lensRes(v.p, v.pts, v.q, f, k), J = [];
      for (let j = 0; j < 6; j++) { const d = [0, 0, 0, 0, 0, 0]; d[j] = E; J.push(lensRes(v.p, v.pts, poseStep(v.q, d), f, k).map((x, i) => (x - r0[i]) / E)); }
      if (ng > 0) J.push(lensRes(v.p, v.pts, v.q, f * (1 + E), k).map((x, i) => (x - r0[i]) / E));
      if (ng > 1) J.push(lensRes(v.p, v.pts, v.q, f, k + E).map((x, i) => (x - r0[i]) / E));
      const H = J.map(a => J.map(b => a.reduce((t, x, i) => t + x * b[i], 0))), g = J.map(a => a.reduce((t, x, i) => t + x * r0[i], 0));
      return {H, g};
    });
    let done = false;
    for (let tries = 0; tries < 8; tries++) {
      const Sg = Array.from({length: ng}, () => new Array(ng).fill(0)), bg = new Array(ng).fill(0), parts = [];
      let bad = false;
      if (ng > 1) { Sg[1][1] += KP * KP; bg[1] -= KP * KP * k; }
      for (const {H, g} of N) {
        const A = H.slice(0, 6).map((row, i) => row.slice(0, 6).map((x, j) => i === j ? x * (1 + lam) + 1e-9 : x));
        const y0 = solve(A, g.slice(0, 6).map(x => -x)), Y = [];
        for (let m = 0; m < ng; m++) Y.push(solve(A, H.slice(0, 6).map(row => row[6 + m])));
        if (!y0 || Y.some(y => !y)) { bad = true; break; }
        parts.push([y0, Y]);
        for (let m = 0; m < ng; m++) {
          bg[m] -= g[6 + m]; for (let j = 0; j < 6; j++) bg[m] -= H[6 + m][j] * y0[j];
          for (let n = 0; n < ng; n++) { Sg[m][n] += H[6 + m][6 + n]; for (let j = 0; j < 6; j++) Sg[m][n] -= H[6 + m][j] * Y[n][j]; }
        }
      }
      const dg = bad ? null : ng ? solve(Sg.map((row, i) => row.map((x, j) => i === j ? x * (1 + lam) + 1e-9 : x)), bg) : [];
      if (dg) {
        const f1 = ng > 0 ? f * Math.exp(Math.max(-0.3, Math.min(0.3, dg[0]))) : f, k1 = ng > 1 ? Math.max(-0.6, Math.min(0.6, k + dg[1])) : k;
        const V1 = V.map((v, i) => ({p: v.p, pts: v.pts, q: poseStep(v.q, parts[i][0].map((x, j) => x - dg.reduce((t, d, m) => t + d * parts[i][1][m][j], 0)))}));
        const c1 = costOf(V1, f1, k1);
        if (c1 < cost) { done = cost - c1 < 1e-7 * cost; V = V1; f = f1; k = k1; cost = c1; lam = Math.max(1e-9, lam / 10); S = S && !lam0 ? S : Sg; break; }
      }
      lam = Math.max(lam * 10, 1e-9);
      if (tries === 7) done = true;
      S = S || Sg;
    }
    if (done) break;
  }
  return {f, k, V, cost, S};
}
// The start for one view at focal length f: which two faces they are (by the tags' turns) and the cube's pose, as fits best.
function viewStart(p, f, turned) {
  let best = null;
  const A = tagPose(p.a, f, p.cx, p.cy), B = tagPose(p.b, f, p.cx, p.cy);
  for (let ka = 0; ka < (turned ? 4 : 1); ka++) for (const kb of [(ka + 1) % 4, (ka + 3) % 4]) {
    const Fa = faceTag(ka, turned), Fb = faceTag(kb, turned), pts = [...Fa.pts, ...Fb.pts];
    for (const [T, F] of [[A, Fa], [B, Fb]]) {
      if (!T) continue;
      const R = [0, 1, 2].map(i => add(mul(T.x, F.x[i]), add(mul(T.y, F.y[i]), mul(T.z, F.z[i]))));
      const l = lensLM([{p, pts, q: {R, t: add(T.t, mul(T.z, HALF))}}], f, 0, 0, 6);
      if (l.V[0].q.t[2] > 0.03 && (!best || l.cost < best.cost)) best = {cost: l.cost, v: l.V[0], ka, kb};
    }
  }
  return best;
}
// Returns {fov (across the long side), k, sd (uncertainty of fov, degrees), rms (pixels per corner), n (views used)} or null.
function lensFit(pairs, withK) {
  if (pairs.length < 5) return null;
  const half = Math.max(pairs[0].w, pairs[0].h) / 2, fovOf = f => 2 * Math.atan(half / f) / RAD;
  let best = null;
  for (const fov of [45, 65, 100]) {
    const f = half / Math.tan(fov * RAD / 2);
    let V = pairs.map(p => viewStart(p, f, S.turned)).filter(Boolean).map(b => b.v);
    if (V.length < 5) continue;
    let r = lensLM(V, f, 0, 1, 25);
    for (let round = 0; round < 2; round++) {   // views that do not fit (a misread corner, a moving cube) are left out
      const e = r.V.map(v => Math.sqrt(sq(lensRes(v.p, v.pts, v.q, r.f, r.k)) / 8)), med = [...e].sort((a, b) => a - b)[e.length >> 1];
      const keep = r.V.filter((v, i) => e[i] <= Math.max(3 * med, 0.3));
      if (keep.length < 5) break;
      r = lensLM(keep, r.f, r.k, withK ? 2 : 1, 25);
    }
    r.rms = Math.sqrt(r.cost / (8 * r.V.length));
    // most views used, then the smallest misfit
    if (!best || r.rms / r.V.length < best.rms / best.V.length) best = r;
  }
  if (!best) return null;
  best.S = lensLM(best.V, best.f, best.k, withK ? 2 : 1, 1, 0).S;   // undamped, at the solution: how sure it is
  const n = best.V.length, ng = withK ? 2 : 1, s2 = Math.max(0.04, best.cost / Math.max(1, 10 * n - ng));
  const sd = j => { const x = best.S && solve(best.S, Array.from({length: ng}, (_, i) => i === j ? 1 : 0)); return x && x[j] > 0 ? Math.sqrt(s2 * x[j]) : Infinity; };
  if (withK && Math.abs(best.k) < 2.5 * sd(1)) return lensFit(pairs, false);   // no distortion to speak of
  const a = half / best.f;
  return {fov: fovOf(best.f), k: best.k, sd: sd(0) * 2 * a / (1 + a * a) / RAD, rms: best.rms, n};
}
// The whole scene at once: views (a camera place each) of cubes standing on one table, which share their places, the
// focal length and the distortion. Several cubes, metres of baseline instead of one cube's 40 mm, tell the field of view from
// the distortion, which one cube cannot (it gave 73 degrees and strong distortion for a 65 degree lens without any).
// views: [{cam: {R, t}, tags: [{key (cube), k (face), px}]}], cubes: Map key -> {P, th}, long: the picture's long side.
const K_PRIOR = 0.04;
function sceneFit(views, cubes, f, k, long, kPrior = K_PRIOR) {
  const keys = [...cubes.keys()], at = new Map(keys.map((q, i) => [q, 2 + 3 * i])), G = 2 + 3 * keys.length, KP = 0.5 / kPrior;
  let st = {f, k, cams: views.map(v => v.cam), cu: new Map(keys.map(q => [q, {P: [...cubes.get(q).P], th: cubes.get(q).th, z: 0}]))};
  const project = (P, f, k) => { const z = Math.max(P[2], 0.02), x = P[0] / z, y = P[1] / z, r2 = x * x + y * y; return {z, x, y, r2, u: f * x * (1 + k * r2), v: f * y * (1 + k * r2)}; };
  const costOf = st => { let c = (KP * st.k) ** 2;
    views.forEach((v, i) => { for (const t of v.tags) cubeCorners(st.cu.get(t.key), t.k).forEach((w, j) => { const q = project(toCam(st.cams[i], w), st.f, st.k), a = Math.hypot(q.u - t.px[j][0], q.v - t.px[j][1]); c += a > HUBER ? HUBER * (2 * a - HUBER) : a * a; }); });
    return c; };
  const zeros = (n, m) => Array.from({length: n}, () => new Array(m).fill(0));
  const normals = st => views.map((v, i) => {
    const A = zeros(6, 6), B = zeros(6, G), C = zeros(G, G), a = new Array(6).fill(0), c = new Array(G).fill(0), cam = st.cams[i];
    for (const t of v.tags) {
      const cu = st.cu.get(t.key), g0 = at.get(t.key), mid = toCam(cam, [...cu.P, 0]);
      cubeCorners(cu, t.k).forEach((w, j) => {
        const P = toCam(cam, w), q = project(P, st.f, st.k), e = [q.u - t.px[j][0], q.v - t.px[j][1]], n = Math.hypot(...e), wt = n > HUBER ? HUBER / n : 1, arm = sub(P, cam.t);
        const D = dP => { const dx = (dP[0] - q.x * dP[2]) / q.z, dy = (dP[1] - q.y * dP[2]) / q.z, d2 = 2 * st.k * (q.x * dx + q.y * dy), s = 1 + st.k * q.r2; return [st.f * (s * dx + q.x * d2), st.f * (s * dy + q.y * d2)]; };
        const Ja = [...AXES.map(x => D(cross(x, arm))), ...AXES.map(D)];
        const Jg = [[0, [q.u, q.v]], [1, [st.f * q.x * q.r2, st.f * q.y * q.r2]], [g0, D(cam.R[0])], [g0 + 1, D(cam.R[1])], [g0 + 2, D(cross(cam.R[2], sub(P, mid)))]];
        const dt = (x, y) => wt * (x[0] * y[0] + x[1] * y[1]);
        for (let m = 0; m < 6; m++) { a[m] += dt(Ja[m], e); for (let n = 0; n < 6; n++) A[m][n] += dt(Ja[m], Ja[n]); for (const [g, J] of Jg) B[m][g] += dt(Ja[m], J); }
        for (const [g, J] of Jg) { c[g] += dt(J, e); for (const [h, K] of Jg) C[g][h] += dt(J, K); }
      });
    }
    return {A, B, C, a, c};
  });
  const reduce = (N, st, lam) => {   // the cameras eliminated: the shared unknowns' equations
    const S = zeros(G, G), b = new Array(G).fill(0), back = [];
    S[1][1] += KP * KP; b[1] -= KP * KP * st.k;
    for (const {A, B, C, a, c} of N) {
      const Ad = A.map((row, i) => row.map((x, j) => i === j ? x * (1 + lam) + 1e-9 : x)), used = B[0].map((_, g) => g).filter(g => B.some(row => row[g] !== 0));
      const y0 = solve(Ad, a.map(x => -x)), Y = new Map(used.map(g => [g, solve(Ad, B.map(row => row[g]))]));
      if (!y0) return null;
      back.push([y0, Y]);
      for (const g of used) {
        b[g] -= c[g]; for (let m = 0; m < 6; m++) b[g] -= B[m][g] * y0[m];
        for (const h of used) { let x = C[g][h]; const y = Y.get(h); for (let m = 0; m < 6; m++) x -= B[m][g] * y[m]; S[g][h] += x; }
      }
    }
    return {S: S.map((row, i) => row.map((x, j) => i === j ? x + C0(N, i) * (lam + 1e-7) + 1e-9 : x)), b, back};
  };
  const C0 = (N, i) => N.reduce((t, n) => t + n.C[i][i], 0);
  let cost = costOf(st), lam = 1e-3, N = normals(st);
  for (let it = 0; it < 40; it++) {
    const E = reduce(N, st, lam), d = E && solve(E.S, E.b);
    if (!d) { lam *= 10; if (lam > 1e6) break; continue; }
    const s1 = {f: st.f * Math.exp(Math.max(-0.2, Math.min(0.2, d[0]))), k: Math.max(-0.5, Math.min(0.5, st.k + d[1])),
      cams: st.cams.map((c, i) => poseStep(c, E.back[i][0].map((x, m) => { for (const [g, y] of E.back[i][1]) x -= y[m] * d[g]; return x; }))),
      cu: new Map([...st.cu].map(([q, c]) => { const g = at.get(q); return [q, {P: [c.P[0] + d[g], c.P[1] + d[g + 1]], th: c.th + d[g + 2], z: 0}]; }))};
    const c1 = costOf(s1);
    if (c1 < cost) { const small = cost - c1 < 1e-5 * cost; st = s1; cost = c1; lam = Math.max(1e-9, lam / 10); N = normals(st); if (small) break; }
    else { lam *= 10; if (lam > 1e6) break; }
  }
  const E = reduce(N, st, 0), one = new Array(G).fill(0); one[0] = 1;
  const y = E && solve(E.S, one.map((_, i) => i === 1 ? 1 : 0)), x = E && solve(E.S, one), nc = views.reduce((t, v) => t + 4 * v.tags.length, 0), s2 = Math.max(0.04, cost / Math.max(1, 2 * nc - 6 * views.length - G)), a = long / 2 / st.f;
  // the corners' errors are alike from view to view, so the views count for less than they are: a factor 2
  return {fov: 2 * Math.atan(a) / RAD, k: st.k, sd: x && x[0] > 0 ? 2 * Math.sqrt(s2 * x[0]) * 2 * a / (1 + a * a) / RAD : Infinity, sdK: y && y[1] > 0 ? 2 * Math.sqrt(s2 * y[1]) : Infinity, rms: Math.sqrt(cost / nc), n: views.length, cubes: keys.length};
}
// A start for sceneFit at focal length f, from the snapshots alone ([{id, px}] each): which face each tag is on, where the
// cubes and the camera are. Cubes may be moved between snapshots: the ones still standing as before (relative to each other)
// are shared with the snapshots before, the others count as new cubes.
function sceneStart(shots, f) {
  const views = [], cubes = new Map(), latest = new Map(), size = px => Math.hypot(px[0][0] - px[2][0], px[0][1] - px[2][1]);
  let serial = 0;
  for (const {tags} of shots) {
    const by = new Map(), poses = [];
    for (const t of tags) { if (!by.has(t.id)) by.set(t.id, []); by.get(t.id).push(t.px); }
    for (const [id, l] of by) {
      l.sort((a, b) => size(b) - size(a));
      const v = l.length > 1 && viewStart({a: l[0], b: l[1], cx: 0, cy: 0}, f, S.turned);
      if (v && Math.sqrt(v.cost / 8) < 8) poses.push({id, two: true, w: 1 / (1 + v.cost), q: v.v.q, tags: [{k: v.ka, px: l[0]}, {k: v.kb, px: l[1]}]});
    }
    // up: what most of the two-sided cubes say; it tells the face of the cubes showing one side
    let up = null, n = 0;
    for (const o of poses) { const g = poses.filter(p => dot(p.q.R[2], o.q.R[2]) > 0.93); if (g.length > n) { n = g.length; up = norm(g.reduce((t, p) => add(t, mul(p.q.R[2], p.w)), [0, 0, 0])); } }
    if (!up) continue;
    for (let i = poses.length - 1; i >= 0; i--) if (dot(poses[i].q.R[2], up) < 0.93) poses.splice(i, 1);
    for (const [id, l] of by) {
      if (l.length > 1 || !S.turned) continue;
      const T = tagPose(l[0], f, 0, 0); if (!T) continue;
      let k = 0, b = -2;
      for (let i = 0; i < 4; i++) { const d = dot(add(mul(T.x, Math.sin(i * Math.PI / 2)), mul(T.y, -Math.cos(i * Math.PI / 2))), up); if (d > b) { b = d; k = i; } }
      const F = FACE_TAGS[1][k], R = [0, 1, 2].map(i => add(mul(T.x, F.x[i]), add(mul(T.y, F.y[i]), mul(T.z, F.z[i]))));
      if (b > 0.8) poses.push({id, q: {R, t: add(T.t, mul(T.z, HALF))}, tags: [{k, px: l[0]}]});
    }
    const camOf = (q, c) => {   // the camera when cube c (its place) is seen at pose q
      const co = Math.cos(c.th), si = Math.sin(c.th), R = [sub(mul(q.R[0], co), mul(q.R[1], si)), add(mul(q.R[0], si), mul(q.R[1], co)), q.R[2]];
      return {R, t: sub(q.t, add(mul(R[0], c.P[0]), mul(R[1], c.P[1])))};
    };
    let best = null;
    for (const o of poses) {
      const c = latest.get(o.id); if (!c || !o.two) continue;
      let cam = camOf(o.q, cubes.get(c)), same = [o];
      for (let i = 0; i < 3; i++) {
        cam = fitCamera(same.flatMap(p => p.tags.flatMap(t => cubeCorners(cubes.get(latest.get(p.id)), t.k).map((w, j) => [w, t.px[j]]))), cam, f, 20);
        same = poses.filter(p => latest.has(p.id) && misfit(cubes.get(latest.get(p.id)), p.tags, cam, f) < (i ? 3 : 8));
        if (!same.length) break;
      }
      if (same.length && (!best || same.length > best.same.length)) best = {cam, same};
    }
    const cam = best ? best.cam : camOf(poses.find(o => o.two).q, {P: [0, 0], th: 0}), same = new Set(best ? best.same : []), out = [];
    for (const o of poses) {
      if (!same.has(o)) {
        const w = toWorld(cam, o.q.t), x = cam.R.map(a => dot(a, o.q.R[0])), tr = {P: [w[0], w[1]], th: Math.atan2(x[1], x[0]), z: 0};
        fitCube(tr, o.tags, cam, f, false, true);
        const key = `${o.id}:${++serial}`; cubes.set(key, tr); latest.set(o.id, key);
      }
      for (const t of o.tags) out.push({key: latest.get(o.id), k: t.k, px: t.px});
    }
    views.push({cam: {R: cam.R, t: cam.t}, tags: out});
  }
  return {views, cubes};
}
function shotsFit(shots, long) {
  const half = long / 2, starts = new Set([Math.round(S.fov), 65, 105]);
  let best = null;
  for (const fov of starts) {
    const f = half / Math.tan(fov * RAD / 2), {views, cubes} = sceneStart(shots, f);
    if (!views.length) continue;
    const r = sceneFit(views, cubes, f, 0, long);
    if (r && Number.isFinite(r.rms) && r.fov > 25 && r.fov < 150 && (!best || r.rms < best.rms)) { best = r; best.start = [views, cubes, f]; }
  }
  if (best) {   // no clear distortion: then none (the tags' own errors look like a little of it), which makes the field of view surer
    const [v, c, f] = best.start; delete best.start;
    if (Math.abs(best.k) < 3 * best.sdK) { const r = sceneFit(v, c, f, 0, long, 1e-4); if (r && r.rms < 1.15 * best.rms + 0.05) best = Object.assign(r, {k: 0}); }
  }
  return best;
}
// A snapshot: the tags of this frame.
function calibView(dets, pw, ph) {
  calib.want = false;
  const tags = dets.filter(d => d.margin >= 30).map(d => ({id: d.id, px: d.corners.map(p => [p.x - pw / 2, p.y - ph / 2])})).filter(t => Math.min(...t.px.map((p, i) => Math.hypot(p[0] - t.px[(i + 1) % 4][0], p[1] - t.px[(i + 1) % 4][1]))) >= 8);
  const ids = tags.map(t => t.id), on = new Set(ids).size, two = new Set(ids.filter((x, i) => ids.indexOf(x) !== i)).size;
  if (!two) { calibSay('✗ No cube with two sides in view: turn a corner towards the camera and try again.', 'bad'); return; }
  calib.shots.push({tags, cubes: on, two}); calib.long = Math.max(pw, ph);
  const f = $('flash'); f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');
  calibShow();
}
function calibSay(msg, cls) { $('calText').textContent = msg; $('calText').className = cls || ''; }
const calibGood = r => r && r.sd <= 2.5 && r.rms < 2;
function calibShow() {   // after a snapshot (or one taken back): what they say together
  const n = calib.shots.length, last = calib.shots[n - 1];
  $('calCount').textContent = n ? `${n} snapshot${n > 1 ? 's' : ''}` : 'Calibrate this camera';
  $('calUndo').disabled = !n;
  const r = calib.fit = n >= 3 ? shotsFit(calib.shots, calib.long) : null;
  $('calDone').disabled = !calibGood(r);
  if (!n) calibSay('Stand 3 or more cubes on the table, spread over the picture, each with a corner towards the camera. Hold still and tap Snapshot. Then take more from other sides, near and far; you may move the cubes in between.');
  else if (n < 3) calibSay(`Got ${last.cubes} cube${last.cubes > 1 ? 's' : ''}, ${last.two} with two sides. ${3 - n} more to go.`);
  else if (!r || r.rms >= 2) calibSay(`✗ The snapshots do not fit together${r ? ` (${r.rms.toFixed(1)} px off)` : ''}. Undo the last one, and hold the phone still.`, 'bad');
  else calibSay(`FOV ${r.fov.toFixed(2)}° ± ${r.sd.toFixed(2)}°: ` + (r.sd <= CALIB_SURE ? '✓ accurate. Tap Done, or add more.' : r.sd <= 2.5 ? 'usable; a few more snapshots make it better.' : 'not certain yet, take more: other sides, near and far.'), r.sd <= CALIB_SURE ? 'good' : '');
  if (calibGood(r) && Math.abs(r.fov - S.fov) > 1) S.fov = r.fov;   // the picture's overlay follows (put back on Cancel)
}
function calibStatus(msg) {
  $('calibMsg').textContent = msg || '';
}
function calibCancel(msg) {
  if (calib) { S.fov = calib.fov0; resetTracking(); }
  calib = null; $('calBox').style.display = 'none';
  $('calibMsg').className = 'hint'; calibStatus(msg);
}
function calibDone() {
  const {shots, long, fit: r} = calib;
  if (!calibGood(r)) return;
  lastCalib = {shots, long, fit: r, at: new Date().toISOString()};
  calibCancel('');
  setLens(r.fov, Math.abs(r.k) < 0.01 ? 0 : r.k, true); resetTracking();
  const msg = `✓ Camera calibrated: FOV ${S.fov.toFixed(2)}° ± ${r.sd.toFixed(2)}°, ${S.lensK ? `lens distortion ${S.lensK} (taken out of the picture)` : 'no lens distortion to speak of'}; ${shots.length} snapshots, corners fit within ${r.rms.toFixed(1)} px`;
  calibStatus(msg); $('calibMsg').className = 'hint good';   // said once: gone after a while
  setTimeout(() => { if ($('calibMsg').textContent === msg) calibStatus(''); }, 10000);
}
$('calib').onclick = () => {
  if (!source || calib) return;
  if (GAME.on) hideModal();
  calib = {shots: [], fit: null, want: false, fov0: S.fov, long: 0}; resetTracking(); calibStatus('');
  setPanel(false); $('calBox').style.display = 'block'; calibShow();
};
$('calShot').onclick = () => { if (calib) { calib.want = true; } };
$('calUndo').onclick = () => { if (calib) { calib.shots.pop(); calibShow(); } };
$('calDone').onclick = () => { if (calib) calibDone(); };
$('calCancel').onclick = () => { if (calib) calibCancel('Calibration cancelled; nothing changed.'); };

// ---------- light path ----------
// Traced in table coordinates: [x, y] along E1, E2 in the table plane and z, the height along U (W3 turns a
// point or direction back into camera coordinates). In free play every ray stays level (it takes the height
// of each element it meets) and a curved mirror is a true sphere: radius of curvature 2f, its centre on the
// reflecting side. Game levels whose light also spreads up and down (lv.v3) are traced in 3D, and levels use
// ideal elements: a mirror reflects as a flat one would and then bends each ray as a thin lens of focal
// length f does, about the ray's own direction (sharp images, no aberrations); a lens does the same
// without reflecting. A half-transparent mirror (cfg.split) sends part of each ray on and reflects the rest;
// a grating (cfg.lpmm) sends a ray's first diffraction order (the one bent towards the normal) on, its zeroth order as a weaker branch.
// The reticle is flat; the wafer absorbs what reaches it (its spot is measured, see waferStats); a camera
// records the direction of what reaches it (its picture, see camImage).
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
const focal = (id, cfg) => cfg.f !== undefined ? cfg.f : 0;   // flat, unless its panel (kept in CFG) or the level gives it a focal length
const fLabel = f => f === 0 ? 'flat' : f > 0 ? `f ${Math.round(f)}` : `f −${Math.round(-f)}`;
// A disc's mirror: its radius of curvature R (m, 0 flat), focal length f (m; a lens or ideal mirror) and the half
// width hw over which it takes light. hw is the real disc's (20 mm) unless the panel or the level gives it a larger
// virtual size, to make alignment easier; on a strongly curved true sphere (free play) it stays below the radius.
const discGeom = (id, cfg) => {
  const f = cfg.role === 'mirror' || cfg.role === 'lens' ? focal(id, cfg) / 1000 : 0, R = cfg.role === 'mirror' && Math.abs(f) > 1e-4 ? 2 * f : 0;
  let hw = (cfg.size || 40) / 2000;
  if (R && !GAME.on) hw = Math.min(hw, 0.95 * Math.abs(R));
  return {R, f, hw};
};
const RAD = Math.PI / 180;
// Light of a given wavelength (nm) as a hue (degrees), for a grating's rainbow.
const lamHue = l => {
  const T = [[400, 280], [440, 250], [480, 205], [520, 130], [560, 75], [590, 45], [630, 15], [690, 0]];
  if (l <= T[0][0]) return T[0][1];
  for (let i = 1; i < T.length; i++) if (l <= T[i][0]) return T[i - 1][1] + (T[i][1] - T[i - 1][1]) * (l - T[i - 1][0]) / (T[i][0] - T[i - 1][0]);
  return 0;
};
// Small bundles: a centre and a ring of six (BUNDLE), or two rings (CONE13), in units of their outer radius.
const BUNDLE = [[0, 0], ...[0, 1, 2, 3, 4, 5].map(k => [Math.cos(k * Math.PI / 3), Math.sin(k * Math.PI / 3)])];
const CONE13 = [[0, 0], ...[0, 1, 2, 3, 4, 5].map(k => [0.5 * Math.cos(k * Math.PI / 3), 0.5 * Math.sin(k * Math.PI / 3)]),
  ...[0, 1, 2, 3, 4, 5].map(k => [Math.cos((k + 0.5) * Math.PI / 3), Math.sin((k + 0.5) * Math.PI / 3)])];
// The F of level 5 (mm, as seen from the front: x right, y up): its outline, and points along its strokes
// (each a little light source when lit, see traceBeams).
const F_POLY = [[-8, -12], [-4, -12], [-4, -1], [4, -1], [4, 3], [-4, 3], [-4, 8], [8, 8], [8, 12], [-8, 12]];
const F_PTS = [...[-11, -8.25, -5.5, -2.75, 0, 2.75, 5.5, 8.25, 11].map(y => [-6, y]), [-2, 10], [1, 10], [4, 10], [7, 10], [-2, 1], [0.5, 1], [3, 1]];
const DIFFUSE = 3;   // degrees: the F's points scatter light within this cone around the reticle's normal

// The rays a source sends: {o: where they leave, rays: [{P, d, meta}], wide: drawn as one broad beam, sheet: light
// drawn between neighbouring rays (wRef: their gap that counts as brightness 1)}. meta: i (index in a fan, for the
// mask), col/row (neighbours), main (the ray the status line follows), obj (the object point it comes from), hue.
const SOFT_N = 21, BEAM_A = 2, BEAM_W = 0.4;   // one beam: its brightness, and its width relative to Flare size
function makeRays(L, lv) {
  const cfg = L.cfg, sp = lv ? lv.src : {type: 'fan', div: cfg.div !== undefined ? cfg.div : SRC0.div, n: Math.max(1, Math.round(cfg.rays !== undefined ? cfg.rays : SRC0.rays))};
  if (!lv && sp.n === 1) sp.type = sp.div > 0 ? 'soft' : 'straight';   // one beam: straight, or widening
  const D = [L.d[0], L.d[1], 0], Lp = [-L.d[1], L.d[0], 0], Up = [0, 0, 1];
  const o = [L.p[0] + L.d[0] * LASER_FRONT, L.p[1] + L.d[1] * LASER_FRONT, L.p[2]];
  const dir = (ah, av) => norm(add(add(D, mul(Lp, Math.tan(ah))), mul(Up, Math.tan(av))));
  const at = (x, y, P = o) => add(add(P, mul(Lp, x)), mul(Up, y));
  const rays = [], out = {o, rays, wide: false, sheet: false, wRef: 0, alpha: 1, n: 1};
  const v3 = !!(lv && lv.v3);
  if (sp.type === 'straight') { rays.push({P: o, d: D, meta: {i: 0, col: 0, row: 0, main: true}}); out.wide = true; }
  else if (sp.type === 'soft') {   // one widening beam: traced as SOFT_N rays, drawn as wide as the gaps between them, so they melt together
    for (let i = 0; i < SOFT_N; i++) rays.push({P: o, d: dir(sp.div * RAD * (2 * i / (SOFT_N - 1) - 1), 0), meta: {col: i, row: 0, main: i === (SOFT_N - 1) >> 1}});
    out.soft = true;
  } else if (sp.type === 'fan') {
    const n = sp.n || 15, dv = sp.div * RAD;
    for (let i = 0; i < n; i++) rays.push({P: o, d: dir(n === 1 ? 0 : dv * (2 * i / (n - 1) - 1), 0), meta: {i, col: i, row: 0, main: i === (n - 1) >> 1, sheet: true}});
    out.sheet = true; out.wRef = 0.1 * 2 * Math.max(dv, 0.002) / Math.max(1, n - 1);
  } else if (sp.type === 'cone' || sp.type === 'beam') {   // a cone of light (diverging) or a parallel beam; with v3 round, else a flat fan
    const k = sp.k || 4;
    for (let iv = v3 ? -k : 0; iv <= (v3 ? k : 0); iv++) for (let iu = -k; iu <= k; iu++) {
      if (iu * iu + iv * iv > k * k + 0.5) continue;
      const u = iu / k, v = iv / k, meta = {col: iu, row: iv, main: !iu && !iv, sheet: !iv};
      rays.push(sp.type === 'cone' ? {P: o, d: dir(sp.div * RAD * u, sp.div * RAD * v), meta} : {P: at(sp.width / 2000 * u, sp.width / 2000 * v), d: D, meta});
    }
    out.sheet = true; out.wRef = sp.type === 'cone' ? 0.1 * Math.tan(sp.div * RAD / k) : sp.width / 2000 / k;
  } else if (sp.type === 'scene') {   // a far-away scene: each of its points sends a parallel bundle, tilted by where it is seen
    sp.obj.forEach(([ax, ay, hue], j) => { for (const [x, y] of BUNDLE) rays.push({P: at(x * sp.r / 1000, y * sp.r / 1000), d: dir(-ax * RAD, -ay * RAD), meta: {obj: j, hue, main: !j && !x && !y}}); });
  } else if (sp.type === 'specimen') {   // a tiny object just in front of the holder: each of its points sends a cone of light
    const P0 = add(o, mul(D, 0.002));
    sp.obj.forEach(([ox, oy, hue], j) => { for (const [a, b] of CONE13) rays.push({P: at(ox / 1000, oy / 1000, P0), d: dir(a * sp.cone * RAD, b * sp.cone * RAD), meta: {obj: j, hue, main: !j && !a && !b}}); });
  } else if (sp.type === 'white') {   // white light: one straight beam of seven colours
    for (const lam of [410, 450, 490, 530, 570, 610, 650]) rays.push({P: o, d: D, meta: {lam, hue: lamHue(lam), col: 0, main: lam === 530}});
    out.w = 2.5 / S.beamD; out.alpha = 0.7;   // thin enough that the colours show once they part
  }
  for (const r of rays) r.from = o;
  out.n = rays.length;
  if (out.wide || out.soft) out.alpha = BEAM_A;
  else if (!out.w) out.alpha = sp.obj ? Math.min(1, 5 / rays.length) : Math.min(1, 1.7 / Math.sqrt(rays.length));   // thin rays: together about as bright as one beam (bundles from many points overlap: dimmer)
  return out;
}

let lastR = null;   // the last frame's trace results (for the game and the overlay)
function traceBeams(now) {
  const E1 = horiz(Math.abs(U[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1], U), E2 = cross(U, E1);
  const to2 = v => [dot(v, E1), dot(v, E2)];
  const W3 = P => add(add(mul(E1, P[0]), mul(E2, P[1])), mul(U, P[2]));   // table coordinates -> camera (points and directions)
  const beamUp = HALF + S.beamH / 1000;
  const lv = GAME.on ? GAME.lv : null, v3 = !!(lv && lv.v3), ideal = !!lv;
  const els = [], lasers = [];
  for (const [id, tr] of tracks) {
    if (!tr.confirmed) continue;
    const cfg = cubeCfg(id);
    const X2 = to2(tr.X), a0 = Math.atan2(X2[1], X2[0]);
    const el = {id, cfg, kind: cfg.role, p: [...to2(tr.c), dot(tr.c, U) + beamUp]};
    if (cfg.role === 'laser') {
      const a = a0 + cfg.turn * Math.PI / 2 + (cfg.aim || 0) * RAD;   // aim: the panel's trim of the direction
      el.d = [Math.cos(a), Math.sin(a)];
      el.hue = (cfg.hue !== undefined ? cfg.hue : HUE0) - HUE0;   // its colour: a turn of the purple's hue (degrees)
      el.on = cfg.on !== false;
      lasers.push(el);
    } else if (cfg.role === 'wall') {   // a virtual wall standing across the cube (along its Y)
      const a = a0 + cfg.turn * Math.PI / 2 + Math.PI / 2;
      el.T = [Math.cos(a), Math.sin(a), 0]; el.N = [-Math.sin(a), Math.cos(a), 0]; el.Zs = [0, 0, 1];
      el.hw = (cfg.len || 150) / 2000; el.R = 0; el.f = 0;
      els.push(el);
    } else if (DISC_ROLES.has(cfg.role) && cfg.role !== 'screen') {
      const a = a0 + discRot(cfg), v = v3 ? (cfg.fineV || 0) * RAD : 0;   // fineV: tilts the disc's normal up or down
      const N0 = [-Math.sin(a), Math.cos(a), 0];
      el.T = [Math.cos(a), Math.sin(a), 0];
      el.N = [N0[0] * Math.cos(v), N0[1] * Math.cos(v), Math.sin(v)];
      el.Zs = [-N0[0] * Math.sin(v), -N0[1] * Math.sin(v), Math.cos(v)];
      const g = discGeom(id, cfg);
      el.hw = g.hw; el.f = g.f; el.R = ideal ? 0 : g.R;
      if (cfg.role === 'mirror' && cfg.oneSide) el.p = add(el.p, mul(el.N, MIRROR_FACE));
      if (el.R) el.C = add(el.p, mul(el.N, el.R));
      els.push(el);
    }
  }
  // A ray against an element's surface (the whole sphere, or the plane) and its aperture: hit point q, offset r from
  // the centre, s along the face, h up it; null if it misses. Level rays (in the plane) are tested at the element's height.
  const hitEl = (P, d, m) => {
    const Pp = v3 ? P : [P[0], P[1], m.p[2]];
    let t;
    if (m.R) {
      const w = sub(Pp, m.C), b = dot(d, w), c = dot(w, w) - m.R * m.R, disc = b * b - c;
      if (disc < 0) return null;
      let bt = null, be = 0;   // the intersection on the cap near the vertex, not the far side of the sphere
      for (const tt of [-b - Math.sqrt(disc), -b + Math.sqrt(disc)]) {
        if (tt <= 1e-4) continue;
        const e = len(sub(add(Pp, mul(d, tt)), m.p));
        if (bt === null || e < be) { bt = tt; be = e; }
      }
      if (bt === null) return null;
      t = bt;
    } else {
      const den = dot(d, m.N); if (Math.abs(den) < 1e-9) return null;
      t = dot(sub(m.p, Pp), m.N) / den;
    }
    if (!(t > 1e-4)) return null;
    const q = add(Pp, mul(d, t)), r = sub(q, m.p), s = dot(r, m.T), h = dot(r, m.Zs);
    if ((m.kind === 'wall' || !v3) ? Math.abs(s) > m.hw : s * s + h * h > m.hw * m.hw) return null;
    if (m.cfg.passBack && dot(d, m.N) > 0 && Math.abs(s) > R_MIRROR) return null;   // from behind, only the real disc is in the way, not its virtual rim
    return {t, q, r, s, h};
  };
  // An ideal thin lens of focal length m.f (m). Its axis runs along the beam: from the centre of the element (or
  // source) the light came from through this one's centre (for a mirror: that line reflected). The lens stands square
  // to that axis through the centre, whatever way the disc itself stands (a mirror at 45 degrees focuses as sharply as
  // one square to the beam): a ray (q: where it meets the element, d: its direction, after the reflection) is bent
  // where its line crosses that plane, h from the axis: its slope to the axis changes by -h/f. Returns the new
  // direction and where it leaves the element's plane.
  const focus = (q, d, m, from) => {
    let A = norm(sub(m.p, from));
    if (m.kind !== 'lens') A = sub(A, mul(m.N, 2 * dot(A, m.N)));
    if (!v3) A = norm([A[0], A[1], 0]);
    const da = dot(d, A);
    if (da < 0.05) return {d, P: q};   // against the axis: left alone
    const qa = add(q, mul(d, dot(sub(m.p, q), A) / da)), h = sub(qa, m.p);
    let nd = norm(add(A, sub(sub(mul(d, 1 / da), A), mul(h, 1 / m.f))));
    if (!v3) nd = norm([nd[0], nd[1], 0]);
    const den = dot(nd, m.N), t = Math.abs(den) > 1e-6 ? dot(sub(m.p, qa), m.N) / den : 0;
    return {d: nd, P: Math.abs(t) < 0.05 ? add(qa, mul(nd, t)) : q};
  };

  const segs = [], flares = [], sheets = [], recs = [], lit = new Map(), paths = [];
  for (const m of els) if (m.kind === 'reticle' && m.cfg.fmask) lit.set(m, []);
  // A glow where light meets a mirror only shows if that side of the disc faces the camera (camera at the origin);
  // seen from behind, the disc hides it.
  const seenSide = (P, m, side) => dot(W3(mul(m.N, side)), W3(P)) < 0;
  const on = lasers.filter(L => L.on);
  const dt = mask.lastT === null ? 0 : Math.min(0.1, (now - mask.lastT) / 1000); mask.lastT = now;
  const ret = els.find(m => m.kind === 'reticle'), rc = ret ? ret.cfg : {};   // the (first) reticle's panel settings
  const useMask = (lv ? !!lv.mask : S.mask) && !!ret, open = (rc.open !== undefined ? rc.open : 50) / 100;
  mask.rows = rc.rows || MASK_ROWS;
  const period = Math.floor(now / ((rc.period || MASK_PERIOD / 1000) * 1000));
  if (period !== mask.period || mask.open !== open) { mask.period = period; mask.open = open; mask.blocked = new Map(); }
  const row = ((period % mask.rows) + mask.rows) % mask.rows, rowOff = useMask && !v3 ? ((mask.rows - 1) / 2 - row) * ROW_PITCH : 0;
  let budget = 20000, main = null, masked = 0, sent = 0, tilt = 0;   // tilt: rowOff for a source whose fan the mask cuts up, 0 for a single beam (it stays level)

  // Every ray is traced on its own (no mirror snap here): it meets the first element in its way, so a fan that only
  // partly falls on a mirror splits - part is reflected, the rest runs on past it. Branches (a half-transparent
  // mirror, a grating's orders) go on a stack. Each piece of a ray's way is kept (path.segs) for drawing.
  const trace = (L, list) => {
    const hits = new Map();   // element -> [sum x, y, z, count, side, light] for a flare per lit element
    const blocked = mask.blocked.get(L.id);
    for (const ray of list) {
      const stack = [{P: ray.P, d: ray.d, I: 1, Lp: 0, last: ray.last || null, from: ray.from || ray.P, key: '', seq: [], k: 0, viaRet: false, pa: 0.004}];
      while (stack.length) {
        const st = stack.pop();
        let {P, d, I, Lp, last, from, key, seq, viaRet} = st, pA = st.pa, end = 'none';
        // pA/pB: how far a ray's ends are drawn towards the camera, so a disc does not hide light on its lit side;
        // on a disc seen from behind they are pushed back instead, or the rays would show through it
        const path = {L, meta: ray.meta, gk: `${ray.meta.row || 0}|${st.k}|${key}`, segs: []};
        paths.push(path);
        for (let bounce = 0; ; bounce++) {
          if (bounce >= 40 || --budget < 0) break;
          let best = null, hous = null;
          for (const m of els) {
            if (m === last) continue;
            const h = hitEl(P, d, m);
            if (h && (!best || h.t < best.t)) { best = h; best.m = m; }
          }
          for (const o of lasers) {   // housings block light
            if (o === L && bounce === 0 && !st.k) continue;
            const t = rayBox([P[0], P[1]], [d[0], d[1]], o.p, o.d, 0.0195, 0.012);
            if (t > 1e-3 && (!best || t < best.t)) { best = {t}; hous = o; }
          }
          if (!best || hous) {
            const l = best ? best.t : S.maxLen;
            key += hous ? '|h' + hous.id : '|end';
            path.segs.push({A: P, B: add(P, mul(d, l)), fade: !best, key, pa: pA, pb: 0.004, I});
            end = hous ? 'housing' : 'none';
            break;
          }
          const m = best.m, side = dot(d, m.N) < 0 ? 1 : -1;
          key += '|' + m.id;
          const pB = seenSide(best.q, m, side) ? 0.004 : -0.003;
          path.segs.push({A: P, B: best.q, key, pa: pA, pb: pB, I});
          Lp += best.t; pA = pB;
          const hm = hits.get(m) || [0, 0, 0, 0, side, 0];
          const glow = (dz = 0) => { hm[0] += best.q[0]; hm[1] += best.q[1]; hm[2] += best.q[2] + dz; hm[3]++; hm[5] += I; hits.set(m, hm); };
          if (m.kind === 'wafer' || m.kind === 'camera') {   // the end of the light path: absorbed, its spot measured
            let h = v3 ? best.h : 0;
            if (viaRet && tilt) { h = tilt; path.waf = true; }
            glow(h - (v3 ? best.h : 0));
            if (side > 0 || !lv) recs.push({m, s: best.s, h, I, L: Lp, seq, d, meta: ray.meta, key});
            end = m.kind;
            break;
          }
          if (m.kind === 'wall') { end = 'wall'; break; }
          if (lit.has(m) && side > 0) { lit.get(m).push([best.s, best.h]); glow(); end = 'reticle'; break; }   // lights up the F
          if (m.cfg.oneSide && side < 0 && m.kind !== 'lens') { end = 'back'; break; }   // its back: stops there
          glow();
          if (m.kind === 'reticle' && useMask && blocked && ray.meta.i !== undefined && blocked[ray.meta.i]) { masked++; end = 'mask'; break; }   // the mask is dark here
          seq = seq.concat([m]);
          let nd, Pn = best.q;
          if (m.kind === 'lens') { nd = d; if (m.f) ({d: nd, P: Pn} = focus(best.q, d, m, from)); }
          else {
            const n = m.R ? norm(mul(sub(m.C, best.q), Math.sign(m.R))) : m.N;
            nd = sub(d, mul(n, 2 * dot(d, n)));
            if (ideal && m.f) ({d: nd, P: Pn} = focus(best.q, nd, m, from));
            const branch = (dd, II, kk) => stack.push({P: best.q, d: dd, I: II, Lp, last: m, from: m.p, key: key + kk, seq, k: path.segs.length + st.k, viaRet, pa: pA});
            if (m.cfg.lpmm) {   // grating: first order on, zeroth (the plain reflection) as a weaker branch
              const t0 = dot(nd, m.T), g = t0 + (t0 >= 0 ? -1 : 1) * (ray.meta.lam || 550) * 1e-6 * m.cfg.lpmm, z = dot(nd, m.Zs), rr = 1 - g * g - z * z;   // the first order on the side towards the normal
              if (rr > 0) {
                branch(nd, I * 0.3, 'g0');
                nd = add(add(mul(m.T, g), mul(m.Zs, z)), mul(m.N, Math.sqrt(rr) * Math.sign(dot(nd, m.N))));
                I *= 0.7; key += 'g1';
              }
            }
            if (m.cfg.split) { branch(d, I * m.cfg.split, 't'); I *= 1 - m.cfg.split; key += 'r'; }   // half-transparent: the transmitted part branches off
            else I *= reflOf(m.cfg);
          }
          if (m.kind === 'reticle' && useMask && !viaRet) { viaRet = true; path.ret = path.segs.length; }
          d = nd; P = Pn; last = m; from = m.p;
        }
        if (ray.meta.main && !main && L.real) main = {seq, end};
      }
    }
    return hits;
  };
  // One widening beam: each of its rays is drawn as wide as the gap to its neighbours, in steps along its way, and
  // dimmed by how many overlap there, so together they show as one smooth beam that narrows to a line at a focus.
  const emitSoft = (ps, src, L) => {
    const groups = new Map(), W = S.beamD / 1000 / 0.36, s0 = 0.2 * W * BEAM_W;   // s0: the core's half width of a straight beam (m)
    for (const p of ps) { if (!groups.has(p.gk)) groups.set(p.gk, []); groups.get(p.gk).push(p); }
    for (const p of ps) {
      let u = 0;
      const mates = groups.get(p.gk).filter(q => Math.abs(q.meta.col - p.meta.col) === 1);
      p.segs.forEach((g, k) => {
        const near = mates.map(q => q.segs[k]).filter(q => q && q.key === g.key), n = 8, l = len(sub(g.B, g.A));
        const at = t => {
          const P = lerp3(g.A, g.B, t), gap = near.length ? near.reduce((x, q) => x + len(sub(lerp3(q.A, q.B, t), P)), 0) / near.length : 0;
          const sg = Math.max(s0, 1.1 * gap), over = Math.min(SOFT_N, Math.max(1, sg * 1.77 / Math.max(gap, 1e-9)));
          return {P, w: sg / (0.2 * W), a: src.alpha * g.I * (g.fade ? 1 - t : 1) / over * Math.pow(s0 / (s0 + (SOFT_N - 1) / 2 * gap), 0.35)};
        };
        let a = at(0);
        for (let j = 1; j <= n; j++) {
          const b = at(j / n);
          segs.push({A: W3(a.P), B: W3(b.P), u0: u + l * (j - 1) / n, u1: u + l * j / n, w: a.w, w2: b.w, a: a.a, a2: b.a, pa: j === 1 ? g.pa : 0.004, pb: j === n ? g.pb : 0.004, h: L.hue});
          a = b;
        }
        u += l;
      });
    }
  };
  // The drawing: every piece of every ray, and (fans, cones' middle rows) the light between neighbouring rays.
  const emit = (ps, src, L) => {
    if (src.soft) { emitSoft(ps, src, L); return; }
    for (const path of ps) {
      let u = 0;
      const hue = path.meta.hue !== undefined ? path.meta.hue - HUE0 : L.hue;
      for (const g of path.segs) {
        const l = len(sub(g.B, g.A));
        segs.push({A: W3(g.A), B: W3(g.B), u0: u, u1: u + l, fade: !!g.fade, w: src.w || (src.wide ? BEAM_W : S.rayD / S.beamD), a: src.alpha * g.I, pa: g.pa, pb: g.pb, h: hue});
        u += l;
      }
    }
    if (!src.sheet || !S.sheet) return;
    // --- the light between neighbouring rays: a sheet, brighter where the fan is narrow (a focus) ---
    const dens = w => Math.min(3, src.wRef / Math.max(w, 1e-6));
    const hue = L.hue;
    const quad = (A1, A2, B1, B2, fa, fb, qa1 = 0.003, qa2 = 0.003, qb1 = 0.003, qb2 = 0.003) => {
      // split where the two rays cross (a focus between the mirrors)
      const r = [B1[0] - A1[0], B1[1] - A1[1]], q = [B2[0] - A2[0], B2[1] - A2[1]], den = r[0] * q[1] - r[1] * q[0];
      const w0 = [A2[0] - A1[0], A2[1] - A1[1]];
      const t = Math.abs(den) > 1e-12 ? (w0[0] * q[1] - w0[1] * q[0]) / den : -1, uu = Math.abs(den) > 1e-12 ? (w0[0] * r[1] - w0[1] * r[0]) / den : -1;
      const va = len(sub(A2, A1)), vb = len(sub(B2, B1));
      if (t > 0.001 && t < 0.999 && uu > 0.001 && uu < 0.999) {
        const X = lerp3(A1, B1, t), fx = fa + (fb - fa) * t;
        sheets.push([W3(A1), W3(A2), W3(X), dens(va) * fa, dens(va) * fa, 3 * fx, qa1, qa2, 0.003, hue]);
        sheets.push([W3(X), W3(B1), W3(B2), 3 * fx, dens(vb) * fb, dens(vb) * fb, 0.003, qb1, qb2, hue]);
      } else {
        sheets.push([W3(A1), W3(A2), W3(B2), dens(va) * fa, dens(va) * fa, dens(vb) * fb, qa1, qa2, qb2, hue]);
        sheets.push([W3(A1), W3(B2), W3(B1), dens(va) * fa, dens(vb) * fb, dens(vb) * fb, qa1, qb2, qb1, hue]);
      }
    };
    const groups = new Map();
    for (const p of ps) if (p.meta.sheet && p.segs.length) { if (!groups.has(p.gk)) groups.set(p.gk, []); groups.get(p.gk).push(p); }
    for (const list of groups.values()) {
      list.sort((a, b) => a.meta.col - b.meta.col);
      for (let i = 0; i + 1 < list.length; i++) {
        const P = list[i], Q = list[i + 1];
        if (Q.meta.col - P.meta.col !== 1) continue;
        for (let k = 0; k < Math.min(P.segs.length, Q.segs.length); k++) {
          const g = P.segs[k], h = Q.segs[k];
          if (g.key !== h.key) break;   // the two rays parted ways (one passed a mirror's edge): no light between them
          const fade = g.fade || h.fade, Ik = (g.I + h.I) / 2;   // dimmer after lossy mirrors
          if (Ik < 0.01) break;
          if (fade) {   // the open end: split into steps so the crossing test and the fade both hold
            const n = 12;
            for (let j = 0; j < n; j++) {
              const f0 = j / n, f1 = (j + 1) / n;
              quad(lerp3(g.A, g.B, f0), lerp3(h.A, h.B, f0), lerp3(g.A, g.B, f1), lerp3(h.A, h.B, f1), (1 - f0) * Ik, (1 - f1) * Ik, j ? 0.003 : g.pa, j ? 0.003 : h.pa);
            }
          } else quad(g.A, h.A, g.B, h.B, Ik, Ik, g.pa, h.pa, g.pb, h.pb);
        }
      }
    }
  };

  for (const L of on) {
    L.real = true;
    const src = makeRays(L, lv);
    if (src.rays.some(r => r.meta.i !== undefined)) {   // a mask pattern per source
      const b = mask.blocked.get(L.id), n = src.rays.length;
      if (!b || b.length !== n) mask.blocked.set(L.id, maskPattern(n, open));
      sent += n;
    } else sent += src.rays.length;
    flares.push({P: W3(src.o), s: 0.7, a: 0.8, top: true, h: L.hue});
    tilt = src.n > 1 && src.rays[0].meta.i !== undefined ? rowOff : 0;
    const p0 = paths.length, hits = trace(L, src.rays), mine = paths.slice(p0);
    // The reticle's tilt: after it, a ray climbs (or sinks) evenly along its path, reaching its row's
    // height at the wafer. A ray that misses the wafer stays level, at the height of the mirrors.
    if (tilt) {
      const segLen = g => Math.hypot(g.B[0] - g.A[0], g.B[1] - g.A[1]);
      for (const p of mine) {
        if (!p.waf || p.ret === undefined) continue;
        const k = tilt / (p.segs.slice(p.ret).reduce((l, g) => l + segLen(g), 0) || 0.2);
        let c = 0;
        for (let j = p.ret; j < p.segs.length; j++) {
          const g = p.segs[j], l = segLen(g);
          g.A = [g.A[0], g.A[1], g.A[2] + k * c]; c += l; g.B = [g.B[0], g.B[1], g.B[2] + k * c];
        }
      }
    }
    for (const [m, [x, y, z, n, side, sI]] of hits) {
      const P = [x / n, y / n, z / n];
      if (seenSide(P, m, side) && sI > 0.01) flares.push({P: W3(P), s: m.kind === 'wafer' ? 0.6 : 0.7, a: (m.kind === 'wafer' ? 0.3 : 0.4) * Math.min(1, 2 * sI / src.n + 0.2 * sI / n), h: L.hue});   // faint on the wafer: its imprint shows through
    }
    emit(mine, src, L);
  }
  // A reticle with the F (level 5): every point of the F that the source lights scatters light out of the
  // reticle's face, a small cone around its normal; the mirrors may image those points onto the wafer.
  tilt = 0;
  for (const [m, pts] of lit) {
    m.litN = 0;
    if (!pts.length) continue;
    let s0 = Infinity, s1 = -Infinity, h0 = Infinity, h1 = -Infinity;
    for (const [s, h] of pts) { s0 = Math.min(s0, s); s1 = Math.max(s1, s); h0 = Math.min(h0, h); h1 = Math.max(h1, h); }
    const pad = 0.002, list = [];
    F_PTS.forEach(([x, y], j) => {
      const s = -x / 1000, h = y / 1000;   // seen from the front, right is -T
      if (s < s0 - pad || s > s1 + pad || h < h0 - pad || h > h1 + pad) return;
      m.litN++;
      const P = add(add(m.p, mul(m.T, s)), mul(m.Zs, h)), tn = Math.tan(DIFFUSE * RAD);
      for (const [a, b] of BUNDLE) list.push({P, d: norm(add(add(m.N, mul(m.T, a * tn)), mul(m.Zs, b * tn))), last: m, from: m.p, meta: {obj: j, hue: 45}});
    });
    const L = {id: 'F' + m.id, hue: 45 - HUE0, d: [m.N[0], m.N[1]]};
    const p0 = paths.length;
    trace(L, list);
    emit(paths.slice(p0), {wide: false, sheet: false, alpha: Math.min(1, 6 / Math.max(1, list.length))}, L);
  }

  // --- the wafers: their spots, scores and imprints ---
  waferStats = new Map();
  for (const m of els) if (m.kind === 'wafer') waferStats.set(m.id, {n: 0, total: sent, w: 0, p: 0, inT: 0, open: sent, target: m.cfg.target !== undefined ? m.cfg.target : TARGET0, score: null});
  for (const st of waferStats.values()) if (st.target > 0 && sent) st.score = 0;   // no light on it yet
  const wHits = new Map();   // wafer -> [offset along its face, height above its centre, light] of the rays landing on it
  for (const r of recs) {
    if (r.m.kind !== 'wafer') continue;
    if (!wHits.has(r.m)) wHits.set(r.m, []);
    if (r.s * r.s + r.h * r.h <= Math.max(r.m.hw, R_MIRROR) ** 2 && Math.abs(r.h) < R_MIRROR) wHits.get(r.m).push([r.s, r.h, r.I]);
  }
  for (const m of els) if (m.kind === 'wafer' && imprints.has(m.id)) imprints.get(m.id).fade = m.cfg.fade || IMPRINT_FADE;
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
    if (lv && lv.inter) continue;   // an interferometer shows its fringes instead
    const hw = Math.max(m.hw, R_MIRROR), nb = Math.round(2 * hw / WAFER_BIN);
    let im = imprints.get(m.id);
    if (!im || im.nb !== nb) { im = {hw, nb, fade: m.cfg.fade || IMPRINT_FADE, dose: new Float32Array(WAFER_VBINS * nb)}; imprints.set(m.id, im); }   // a new virtual size starts a new imprint
    const dose = im.dose;
    for (const [sv, zv, Iv] of ss) {
      const k = Math.floor((sv + hw) / WAFER_BIN), kz = Math.floor((zv + R_MIRROR) / WAFER_VBIN);
      if (k >= 0 && k < nb && kz >= 0 && kz < WAFER_VBINS) dose[kz * nb + k] = Math.min(1, dose[kz * nb + k] + dt * Iv);
    }
  }
  const soft = on.length > 0 && on.every(L => !lv && (L.cfg.rays === 1));
  for (const st of waferStats.values()) st.soft = soft;
  const R = {recs, main, sent, masked, els, lasers: on, all: lasers, lit};
  if (lv && lv.inter) R.inter = interference(recs, els, lv);
  if (lit.size) R.fimg = fImage(recs, lit, lv);
  if (lv && lv.cam) R.cam = camImage(recs, els, lv);
  lastR = R;
  return {segs, flares, sheets, R};
}

// Interference on a wafer (levels 6, 7): the rays that reach it are grouped into beams (one per way through the
// mirrors); for each beam its optical path length over the wafer's face is fitted (a quadratic: a tilted, curved
// wavefront), and where beams overlap their waves add up. The wavelength is simulated (tens of micrometres, the
// wafer's panel can change it): with a real one, the millimetres of the tags' noise would scramble the fringes.
// The overall phase is fixed at the wafer's centre for the same reason (a real interferometer's fringes drift
// with every bit of vibration); the shape of the pattern - rings, straight fringes - is that of the real thing.
const INTER_G = 64;
function interference(recs, els, lv) {
  const out = new Map();
  for (const m of els) {
    if (m.kind !== 'wafer') continue;
    const groups = new Map();
    let any = 0;
    for (const r of recs) {
      if (r.m !== m) continue;
      any++;
      if (lv.beamOk && !lv.beamOk(r.seq)) continue;
      if (!groups.has(r.key)) groups.set(r.key, []);
      groups.get(r.key).push(r);
    }
    const beams = [];
    for (const rs of groups.values()) {
      if (rs.length < 6) continue;
      let ms = 0, mh = 0, sI = 0;
      for (const r of rs) { ms += r.s * 1000; mh += r.h * 1000; sI += r.I; }
      ms /= rs.length; mh /= rs.length;
      const A = Array.from({length: 6}, () => new Array(6).fill(0)), b = new Array(6).fill(0);
      let css = 0, chh = 0, csh = 0;
      for (const r of rs) {
        const s = r.s * 1000 - ms, h = r.h * 1000 - mh, v = [1, s, h, s * s, s * h, h * h], Lmm = r.L * 1000;
        css += s * s; chh += h * h; csh += s * h;
        for (let i = 0; i < 6; i++) { b[i] += v[i] * Lmm; for (let j = 0; j < 6; j++) A[i][j] += v[i] * v[j]; }
      }
      for (let i = 0; i < 6; i++) A[i][i] += 1e-6;
      const c = solve(A, b);
      if (!c) continue;
      css = css / rs.length + 0.01; chh = chh / rs.length + 0.01; csh /= rs.length;
      const det = css * chh - csh * csh;
      if (!(det > 0)) continue;
      const Lat = (s, h) => { const x = s - ms, y = h - mh; return c[0] + c[1] * x + c[2] * y + c[3] * x * x + c[4] * x * y + c[5] * y * y; };
      beams.push({Lat, L0: Lat(0, 0), ms, mh, iss: chh / det, ihh: css / det, ish: -csh / det, amp: Math.sqrt(sI / (4 * Math.PI * Math.sqrt(det)))});
    }
    beams.sort((a, b) => b.amp - a.amp);
    const G = INTER_G, Rw = Math.max(m.hw, R_MIRROR) * 1000, lam = (m.cfg.lam || 10) / 1000;   // mm
    const val = new Float32Array(G * G), cov = new Uint8Array(G * G);
    let maxA = 1e-9, n1 = new Array(beams.length).fill(0), n2 = 0, dMin = Infinity, dMax = -Infinity;
    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
      const x = ((i + 0.5) / G * 2 - 1) * Rw, y = (1 - (j + 0.5) / G * 2) * Rw;
      if (x * x + y * y > Rw * Rw) continue;
      const s = -x, h = y;   // seen from the front, right is -T
      let re = 0, im = 0, sa = 0, nc = 0, dl = [];
      beams.forEach((B, k) => {
        const ds = s - B.ms, dh = h - B.mh;
        if (B.iss * ds * ds + 2 * B.ish * ds * dh + B.ihh * dh * dh > 4) return;
        const Lr = B.Lat(s, h) - B.L0, ph = 2 * Math.PI * Lr / lam;
        re += B.amp * Math.cos(ph); im += B.amp * Math.sin(ph); sa += B.amp; nc++; n1[k]++;
        if (k < 2) dl.push(Lr);
      });
      if (!nc) continue;
      if (dl.length === 2) { n2++; const v = dl[0] - dl[1]; dMin = Math.min(dMin, v); dMax = Math.max(dMax, v); }
      val[j * G + i] = re * re + im * im; cov[j * G + i] = nc; maxA = Math.max(maxA, sa * sa);
    }
    for (let k = 0; k < val.length; k++) val[k] /= maxA;
    const small = beams.length >= 2 ? Math.min(n1[0], n1[1]) : 0;
    out.set(m.id, {G, Rw, val, cov, nb: beams.length, any, overlap: small ? n2 / small : 0, fringes: n2 ? (dMax - dMin) / lam : 0, lam: lam * 1000});
  }
  return out;
}

// An object point's light can arrive by several ways (part of its rays passing a mirror or lens, part missing it):
// it is judged by the way most of its rays take. by: point -> way (key) -> [places].
const addTo = (by, j, key, p) => {
  if (!by.has(j)) by.set(j, new Map());
  const w = by.get(j);
  if (!w.has(key)) w.set(key, []);
  w.get(key).push(p);
};
const mainWay = by => [...by].map(([j, w]) => [j, [...w.values()].reduce((a, b) => b.length > a.length ? b : a)]);
// The F's image on the wafer (level 5): for each point of the F that reaches the wafer, where its light lands
// (the middle of its rays, as seen from the wafer's front: x right, y up, mm) and how blurred (rms); compared with
// the target, the F at lv.fscale of its size, upright as seen from the front.
function fImage(recs, lit, lv) {
  const m = [...lit.keys()][0], sc = lv ? lv.fscale || 0.5 : 0.5;
  const by = new Map(), hits = [];
  for (const r of recs) {
    if (r.m.kind !== 'wafer' || r.meta.obj === undefined) continue;
    const x = -r.s * 1000, y = r.h * 1000;
    hits.push([x, y, r.meta.obj]);
    addTo(by, r.meta.obj, r.key, [x, y]);
  }
  const pts = [];
  for (const [j, l] of mainWay(by)) {
    if (l.length < 3) continue;
    const cx = l.reduce((t, p) => t + p[0], 0) / l.length, cy = l.reduce((t, p) => t + p[1], 0) / l.length;
    const b = Math.sqrt(l.reduce((t, p) => t + (p[0] - cx) ** 2 + (p[1] - cy) ** 2, 0) / l.length);
    pts.push({j, x: F_PTS[j][0], y: F_PTS[j][1], cx, cy, b});
  }
  const res = {n: pts.length, total: F_PTS.length, lit: m.litN || 0, hits, pts, sc, err: Infinity, blur: Infinity, mx: 0, my: 0, off: [0, 0]};
  if (!pts.length) return res;
  const mean = f => pts.reduce((t, p) => t + f(p), 0) / pts.length;
  res.err = Math.sqrt(mean(p => (p.cx - sc * p.x) ** 2 + (p.cy - sc * p.y) ** 2));
  res.blur = mean(p => p.b);
  const mx = mean(p => p.x), my = mean(p => p.y), mcx = mean(p => p.cx), mcy = mean(p => p.cy);
  const vx = mean(p => (p.x - mx) ** 2), vy = mean(p => (p.y - my) ** 2);
  res.mx = vx > 1 ? mean(p => (p.cx - mcx) * (p.x - mx)) / vx : 0;
  res.my = vy > 1 ? mean(p => (p.cy - mcy) * (p.y - my)) / vy : 0;
  res.off = [mcx - sc * mx, mcy - sc * my];
  return res;
}

// What the camera sees (levels 9, 10): it is focused at infinity, so a ray's place in its picture is its direction
// (x right, y up, as tangents of the angles from the camera's axis). Per object point: where its rays land and how
// spread (blur); compared with the object itself: for a far-away scene its own angles, for a specimen the angles it
// shows to an eye 250 mm away. The magnification is fitted per axis (negative: turned over).
function camImage(recs, els, lv) {
  const cam = els.find(m => m.kind === 'camera');
  if (!cam) return null;
  const sp = lv.src, obj = sp.obj;
  const ref = j => sp.type === 'scene' ? [Math.tan(obj[j][0] * RAD), Math.tan(obj[j][1] * RAD)] : [obj[j][0] / 250, obj[j][1] / 250];
  const hits = [], by = new Map();
  for (const r of recs) {
    if (r.m !== cam || r.meta.obj === undefined) continue;
    const v = mul(r.d, -1), z = dot(v, cam.N);
    if (z < 0.1) continue;
    const p = [dot(v, cam.T) / z, dot(v, cam.Zs) / z];
    hits.push([p[0], p[1], r.meta.obj]);
    addTo(by, r.meta.obj, r.key, p);
  }
  const pts = [];
  for (const [j, l] of mainWay(by)) {
    if (l.length < 3) continue;
    const cx = l.reduce((t, p) => t + p[0], 0) / l.length, cy = l.reduce((t, p) => t + p[1], 0) / l.length;
    const b = Math.sqrt(l.reduce((t, p) => t + (p[0] - cx) ** 2 + (p[1] - cy) ** 2, 0) / l.length);
    const [ox, oy] = ref(j);
    pts.push({j, ox, oy, cx, cy, b});
  }
  const res = {hits, pts, n: pts.length, total: obj.length, M: 0, mx: 0, my: 0, blur: Infinity};
  if (pts.length < 3) return res;
  const mean = f => pts.reduce((t, p) => t + f(p), 0) / pts.length;
  const mx = mean(p => p.ox), my = mean(p => p.oy), mcx = mean(p => p.cx), mcy = mean(p => p.cy);
  const vx = mean(p => (p.ox - mx) ** 2), vy = mean(p => (p.oy - my) ** 2);
  res.mx = vx > 0 ? mean(p => (p.cx - mcx) * (p.ox - mx)) / vx : 0;
  res.my = vy > 0 ? mean(p => (p.cy - mcy) * (p.oy - my)) / vy : 0;
  res.M = (Math.abs(res.mx) + Math.abs(res.my)) / 2;
  const half = Math.max(...obj.map((o, j) => Math.hypot(...ref(j))));
  res.blur = res.M > 0 ? mean(p => p.b) / (res.M * half) : Infinity;   // blur relative to the image's size
  return res;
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

// ---------- game: levels ----------
// A level sets what every cube is (its role, focal length, size...) and what the source sends; the cubes'
// physical setup (how a tile is turned, lock) stays the player's. Its check looks at the traced light every
// frame and says how far the player is; once it holds for lv.hold seconds the level is complete and the next
// one starts (unless the player stays). Fine adjustments made in a level's cube panels are kept per level.
const FLAT = {role: 'mirror', f: 0};
const mir = (f, size = 40, more) => Object.assign({role: 'mirror', f, size}, more);
// Level 9: a far-away house (angles in degrees as seen from the source, hue); level 10: a tiny cell (mm, hue).
const HOUSE = [[-1, -1, 50], [-0.33, -1, 50], [0.33, -1, 50], [1, -1, 50], [1, -0.3, 50], [1, 0.4, 50], [-1, 0.4, 50], [-1, -0.3, 50],
  [-0.5, 0.8, 0], [0, 1.2, 0], [0.5, 0.8, 0], [0.62, 1.05, 30], [0.35, -0.55, 210], [-1.5, 1.3, 40]];
const CELL = [...[0, 1, 2, 3, 4, 5, 6, 7].map(k => [1.5 * Math.cos(k * Math.PI / 4), 1.5 * Math.sin(k * Math.PI / 4), 120]), [-0.4, 0.3, 300], [2.0, -0.45, 185], [2.5, -0.15, 185]];
const LENS = f => ({role: 'lens', f, size: 60});
const HOUSE_LINES = [[0, 1, 2, 3, 4, 5, 6, 7, 0], [6, 8, 9, 10, 5]], CELL_LINES = [[0, 1, 2, 3, 4, 5, 6, 7, 0], [0, 9, 10]];   // drawn between the points on the TV
const kinds = seq => seq.map(e => e.kind === 'reticle' ? 'R' : e.kind === 'lens' ? 'L' : 'M').join('');
const onWafer = R => R.recs.filter(r => r.m.kind === 'wafer');
const ENDS = {none: 'nothing', housing: 'the laser housing', back: 'the back of a mirror', wall: 'the wall', wafer: 'the wafer', camera: 'the camera', mask: 'the mask', reticle: 'the reticle'};
const beamText = R => !R.main ? 'Show the laser (#0) and switch it on' : 'Beam: laser → ' + R.main.seq.map(e => `#${e.id} → `).join('') + ENDS[R.main.end];
const viaText = seq => 'laser → ' + seq.map(e => `#${e.id} → `).join('') + 'wafer';
const splits = seq => seq.filter(e => e.cfg.split);
function interCheck(R, what) {
  const it = R.inter && [...R.inter.values()][0];
  if (!it) return {msg: 'Show the wafer (#1)'};
  if (it.nb < 2) return {msg: it.nb ? `One beam reaches the wafer${what}; bring the other arm's light there too` : it.any ? `Light reaches the wafer, but not ${what.trim()}` : beamText(R)};
  if (it.overlap < 0.3) return {msg: `Two beams on the wafer, but they hardly overlap (${Math.round(it.overlap * 100)}%): line them up`};
  const n = Math.round(it.fringes), pct = Math.round(it.overlap * 100);
  return {ok: true, msg: n < 1 ? `Interference! The two waves match: the overlap (${pct}%) is evenly lit - tilt a mirror a little for fringes`
    : `Interference! About ${n} fringe${n > 1 ? 's' : ''} across the overlap (${pct}%)`};
}
function camCheck(R, minM, naked) {
  const c = R.cam;
  if (!c) return {msg: 'Show the camera (#1)'};
  if (c.n < 0.8 * c.total) return {msg: c.n ? `The camera sees ${c.n} of the ${c.total} points of the ${naked ? 'specimen' : 'house'}: bring all of its light in` : 'Bring the light into the camera (#1)'};
  const sharp = c.blur <= 0.12, turn = c.M < 0.3 ? '' : (c.mx < 0 && c.my < 0) ? ', upside down' : c.mx < 0 ? ', mirrored left-right' : c.my < 0 ? ', mirrored top-bottom' : '';
  if (c.M < 0.3) return {score: 0, msg: 'The camera sees only a blur: its light is not parallel (a camera focused far away needs parallel light from every point)'};
  return {ok: c.M >= minM && sharp, score: Math.round(c.M * 10) / 10,
    msg: `Magnification ${c.M.toFixed(1)}×${naked ? ' (vs. the eye at 250 mm)' : ''}, ${minM}× needed · ${sharp ? 'sharp' : c.blur > 1 ? 'very blurred' : `blurred (${Math.round(c.blur * 100)}%)`}${turn}`};
}
const segCross = (a, b, c, d) => {   // do 2D segments ab and cd cross?
  const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
};

const LEVELS = [
  {id: 'one', name: 'One mirror', src: {type: 'straight'}, def: FLAT, cubes: {2: FLAT}, hold: 1,
    goal: 'Bounce the laser off one mirror onto the wafer.',
    intro: '<p>The laser (#0) sends a straight beam. Stand a mirror in its way so that the beam reflects <b>once</b> and lands on the wafer (#1).</p>',
    tip: 'tap a cube to see which way it faces; a mirror reflects on its front only.',
    check: R => {
      const w = onWafer(R), good = w.find(r => r.seq.length === 1);
      if (good) return {ok: true, msg: viaText(good.seq)};
      if (w.length) return {msg: w[0].seq.length ? `The beam reaches the wafer over ${w[0].seq.length} mirrors: use just one` : 'The beam goes straight to the wafer: bounce it off a mirror first'};
      return {msg: beamText(R)};
    }},
  {id: 'reticle', name: 'Via the reticle', src: {type: 'straight'}, def: FLAT, cubes: {2: {role: 'reticle', oneSide: true}}, hold: 1, need: [0, 1, 2],
    goal: 'Laser → mirror → reticle → mirror → wafer.',
    intro: '<p>As in a lithography machine, the light passes the reticle (#2, the mask, a flat mirror) on its way. Make the beam go from the laser to a mirror, then the reticle, then another mirror and finally the wafer.</p>',
    check: R => {
      const w = onWafer(R), good = w.find(r => kinds(r.seq) === 'MRM');
      if (good) return {ok: true, msg: viaText(good.seq)};
      return {msg: (w.length ? `The beam reaches the wafer over ${w[0].seq.map(e => '#' + e.id).join(', ') || 'nothing'}` : beamText(R)) + ' · needed: mirror → reticle → mirror → wafer'};
    }},
  {id: 'pingpong', name: 'Ping-pong', src: {type: 'straight'}, def: mir(0, 60), cubes: {2: mir(0, 60)}, hold: 1.5, best: 'bounces',
    goal: 'Bounce the beam at least 4 times between just two mirrors, then onto the wafer. How many can you do?',
    intro: '<p>Use <b>only two mirrors</b>. Make the beam bounce back and forth between them as often as you can - at least <b>4 times</b> - and then land on the wafer.</p><p>The mirrors act 60 mm wide here (the dashed line).</p>',
    tip: 'two mirrors facing each other at a small angle make a narrowing corridor.',
    check: R => {
      let best = null;
      for (const r of onWafer(R)) {
        const ids = new Set(r.seq.map(e => e.id));
        if (ids.size <= 2 && (!best || r.seq.length > best.seq.length)) best = r;
      }
      if (!best) {
        const w = onWafer(R)[0];
        return {msg: w ? `That uses ${new Set(w.seq.map(e => e.id)).size} mirrors: only two allowed` : beamText(R)};
      }
      const n = best.seq.length, who = [...new Set(best.seq.map(e => '#' + e.id))].join(' and ');
      return {ok: n >= 4, score: n, msg: `${n} bounce${n === 1 ? '' : 's'}${who ? ' between ' + who : ''}, then the wafer${n < 4 ? ' (4 needed)' : ''}`};
    }},
  {id: 'twice', name: 'Twice around', src: {type: 'straight'}, def: mir(0, 60, {passBack: true}), cubes: {2: mir(0, 60, {passBack: true})}, hold: 1, need: [0],
    goal: 'Around a square of four mirrors, twice: A → B → C → D → A → B → C → D.',
    intro: '<p>Set four mirrors in a square and send the beam around it <b>twice</b>: from mirror A to B, C and D, back to A, and round once more. The beam need not go anywhere after that: the wafer is not used.</p><p>The mirrors act 60 mm wide here (the dashed line). From behind, the beam passes through the outer 10 mm on either side: only the real 40 mm disc blocks it. A mirror\'s panel has a <i>tilt trim</i>.</p>',
    tip: 'let the beam enter from behind, just past the edge of the last mirror (D), along the line from D to A.',
    check: R => {
      const s = R.main.seq.map(e => e.id), four = new Set(s.slice(0, 4)).size === 4;
      let n = Math.min(s.length, 4);
      if (four) while (n < s.length && s[n] === s[n - 4]) n++;
      if (four && n >= 8) return {ok: true, msg: 'laser → ' + s.slice(0, 8).map(i => '#' + i).join(' → ')};
      return {msg: (four ? `${n} of the 8 bounces` : beamText(R)) + ' · needed: A → B → C → D, twice'};
    }},
  {id: 'printF', name: 'Print the F', v3: true, src: {type: 'cone', div: 8, k: 4}, def: FLAT, fscale: 0.5, inset: 'F', hold: 1.5, need: [0, 1, 2],
    cubes: {2: {role: 'reticle', fmask: true, oneSide: true}, 3: mir(50, 100), 4: mir(40, 100), 5: mir(0, 100), 6: mir(-100, 100), 7: mir(100, 100)},
    goal: 'Image the reticle\'s F onto the F outline on the wafer: half size, upright, sharp.',
    intro: '<p>The reticle (#2) carries an <b>F</b>, 24 mm tall. Where the source (#0) lights it, it scatters light straight out of its face. The wafer (#1) shows a green F outline of <b>half that size</b>, upright as seen from its front.</p><p>Use the curved mirrors to project the F onto that outline: the right <b>size</b>, the right <b>way up</b> and <b>sharp</b>. The mirrors act 100 mm wide here. The view at the bottom right shows the wafer up close.</p>',
    tip: 'one concave mirror makes an upside-down image (1/u + 1/v = 1/f, size v/u); a second imaging turns it upright again, and each extra flat mirror swaps left and right.',
    check: R => {
      const f = R.fimg;
      if (!f || !f.lit) return {msg: 'Light up the reticle\'s F (#2) with the source (#0)'};
      if (f.lit < 0.85 * F_PTS.length) return {msg: `Only part of the F is lit (${f.lit}/${F_PTS.length} points): aim the source at the reticle's middle`};
      if (f.n < 0.85 * f.total) return {msg: f.n ? `Only ${f.n} of the ${f.total} points of the F reach the wafer` : 'Bring the light from the reticle over the mirrors to the wafer (#1)'};
      const size = (Math.abs(f.mx) + Math.abs(f.my)) / 2 / f.sc, parts = [];
      if (f.my < 0) parts.push('upside down');
      if (f.mx < 0) parts.push('mirrored');
      parts.push(`${size.toFixed(2)}× the outline's size`, `blur ${f.blur.toFixed(1)} mm`);
      const off = Math.hypot(...f.off);
      if (off > 1) parts.push(`${off.toFixed(0)} mm off`);
      const ok = f.err <= 1.2 && f.blur <= 0.7;
      return {ok, msg: ok ? 'The F sits on its outline, upright and sharp' : 'The F on the wafer: ' + parts.join(', ')};
    }},
  {id: 'michelson', name: 'Michelson interferometer', v3: true, src: {type: 'cone', div: 2.5, k: 4}, def: FLAT, inter: true, fine: true, inset: 'inter', hold: 1.5,
    cubes: {2: FLAT, 3: {role: 'mirror', f: 0, split: 0.5, oneSide: false}},
    beamOk: seq => splits(seq).length === 2,
    goal: 'Split the light with the half mirror (#3), send it back from two mirrors and make the two beams interfere on the wafer.',
    intro: '<p>Mirror #3 is <b>half-transparent</b>: it reflects half of the light and lets the other half through. Build a Michelson interferometer: the two halves each go to a mirror that sends them straight back, they meet again at #3, and from there both go to the wafer (#1), where they <b>interfere</b>.</p><p>The view at the bottom right shows the fringes. Different arm lengths give rings, a slight tilt straight fringes: try the <i>fine tilt</i> sliders in a mirror\'s panel.</p>',
    tip: 'stand the two arm mirrors square to their beams (the yellow arrow in a mirror\'s panel along the beam).',
    check: R => interCheck(R, ' after passing the half mirror twice')},
  {id: 'machzehnder', name: 'Mach-Zehnder interferometer', v3: true, src: {type: 'cone', div: 2.5, k: 4}, def: FLAT, inter: true, fine: true, inset: 'inter', hold: 1.5,
    cubes: {2: FLAT, 3: {role: 'mirror', f: 0, split: 0.5, oneSide: false}, 4: {role: 'mirror', f: 0, split: 0.5, oneSide: false}},
    beamOk: seq => splits(seq).length === 2 && new Set(splits(seq).map(e => e.id)).size === 2,
    goal: 'Split the light at #3, guide both halves over a mirror each and join them again at #4, then onto the wafer.',
    intro: '<p>Mirrors #3 and #4 are <b>half-transparent</b>. Build a Mach-Zehnder interferometer: #3 splits the light into two arms, each arm has its own mirror, and #4 joins the arms again. Both beams leaving #4 towards the wafer (#1) must overlap there: they interfere.</p>',
    tip: 'a rectangle: the half mirrors on two opposite corners, the full mirrors on the other two.',
    check: R => interCheck(R, ' through both half mirrors')},
  {id: 'euv', name: 'Deep EUV', src: {type: 'fan', div: 2, n: 15}, mask: true, all: {refl: 70}, def: FLAT, hold: 1.5, need: [0, 1, 2], best: 'score',
    cubes: {1: {role: 'wafer', target: 5}, 2: {role: 'reticle', oneSide: true}, 3: mir(100), 4: mir(100), 5: mir(50), 6: mir(-100), 7: mir(0)},
    goal: 'Source → 2 mirrors → reticle → 2 mirrors → wafer, with half of the light inside the target band.',
    intro: '<p>The real thing: an EUV scanner. The light from the source goes over <b>two mirrors</b> to the reticle (#2), whose mask lets a changing part of it through, and over <b>two more mirrors</b> to the wafer.</p><p>Get at least <b>50%</b> of the light that passes the mask into the wafer\'s 5 mm target band (green marks). Each mirror reflects 70%, but here every ray that arrives counts.</p>',
    tip: 'a concave mirror its focal length away from the source makes the light parallel; another concave one focuses parallel light at its focal length.',
    check: R => {
      const w = onWafer(R), good = w.filter(r => kinds(r.seq) === 'MMRMM'), open = R.sent - R.masked;
      if (!good.length) return {msg: (w.length ? `Light reaches the wafer over ${w[0].seq.map(e => '#' + e.id).join(', ')}` : beamText(R)) + ' · needed: 2 mirrors → reticle → 2 mirrors → wafer'};
      const inT = good.filter(r => Math.abs(r.s) <= 0.0025).length, pct = open ? Math.round(100 * inT / open) : 0;
      return {ok: pct >= 50, score: pct, msg: `${pct}% of the light in the target band (50% needed)`};
    }},
  {id: 'telescope', name: 'Telescope', v3: true, src: {type: 'scene', obj: HOUSE, lines: HOUSE_LINES, r: 5}, cam: true, inset: 'tv', hold: 1.5, best: 'magnification',
    cubes: {1: {role: 'camera', size: 60}, 2: {role: 'screen'}, 3: LENS(150), 4: LENS(30), 5: LENS(-30), 6: FLAT, 7: FLAT},
    goal: 'Look at the far-away house through a telescope: at least 4× magnified and sharp, on the TV.',
    intro: '<p>Cube #0 is a window to a <b>far-away scene</b>: a house. Cube #1 is a <b>camera</b> focused at infinity; what it sees is shown on the TV (#2, and the view at the bottom right). #3, #4 and #5 are <b>lenses</b> (f +150, +30 and −30 mm, acting 60 mm wide).</p><p>Pointed straight at the window, the camera sees a tiny house. Build a telescope - an objective and an eyepiece (ocular) - and put the camera behind the ocular: magnify the house <b>at least 4×</b>, sharp.</p>',
    tip: 'Kepler: two convex lenses f1 + f2 apart (upside down, f1/f2 times). Galileo: a convex and a concave lens f1 − |f2| apart (upright).',
    check: R => camCheck(R, 4, false)},
  {id: 'microscope', name: 'Microscope', v3: true, src: {type: 'specimen', obj: CELL, lines: CELL_LINES, cone: 8}, cam: true, inset: 'tv', hold: 1.5, best: 'magnification',
    cubes: {1: {role: 'camera', size: 60}, 2: {role: 'screen'}, 3: LENS(25), 4: LENS(50), 5: LENS(100), 6: FLAT, 7: FLAT},
    goal: 'Look at the tiny cell through a microscope: at least 10× magnified (vs. the eye at 250 mm) and sharp.',
    intro: '<p>Cube #0 now holds a <b>specimen</b>: a cell about 4 mm across, just in front of the holder. The camera (#1) is focused at infinity, so on its own it sees only a blur. #3, #4 and #5 are lenses (f +25, +50 and +100 mm).</p><p>Build a microscope: a strong objective just past its focal length from the specimen makes a large real image, and an ocular (eyepiece) turns that into parallel light for the camera. Reach <b>10×</b>, compared with looking at the cell from 250 mm.</p>',
    tip: 'objective: specimen a little more than f away (1/u + 1/v = 1/f, image v/u times larger); ocular: its focal length behind that image.',
    check: R => camCheck(R, 10, true)},
  {id: 'wall', name: 'Around the wall', src: {type: 'straight'}, def: FLAT, cubes: {2: FLAT, 7: {role: 'wall', len: 150}}, hold: 1, need: [0, 1, 7],
    goal: 'Put the wall (#7) between laser and wafer, and still get the beam onto the wafer.',
    intro: '<p>Cube #7 carries a virtual <b>wall</b>, 150 mm long (drawn in red). Stand it right between the laser and the wafer, so the straight line from one to the other crosses it. Then get the beam <b>around</b> the wall to the wafer with the mirrors.</p>',
    check: R => {
      const wall = R.els.find(e => e.kind === 'wall'), waf = R.els.find(e => e.kind === 'wafer'), L = R.lasers[0];
      if (!wall || !waf || !L) return {msg: beamText(R)};
      const a = [wall.p[0] - wall.T[0] * wall.hw, wall.p[1] - wall.T[1] * wall.hw], b = [wall.p[0] + wall.T[0] * wall.hw, wall.p[1] + wall.T[1] * wall.hw];
      const between = segCross([L.p[0], L.p[1]], [waf.p[0], waf.p[1]], a, b), hit = onWafer(R)[0];
      if (!between) return {msg: 'First stand the wall (#7) between the laser and the wafer'};
      return hit ? {ok: true, msg: 'Around the wall: ' + viaText(hit.seq)} : {msg: 'The wall stands in between · ' + beamText(R)};
    }},
  {id: 'pinpoint', name: 'Pinpoint', src: {type: 'fan', div: 6, n: 21}, def: FLAT, hold: 1.5, best: 'spot',
    cubes: {2: FLAT, 3: mir(50), 4: mir(100), 5: mir(-50), 6: mir(75), 7: FLAT},
    goal: 'Focus the diverging fan into a spot of 1 mm or less on the wafer, with at least 90% of the rays.',
    intro: '<p>The source sends a wide fan (±6°). Use the curved mirrors to gather it into a <b>sharp spot</b> on the wafer: at most <b>1 mm</b> wide, with at least 90% of the rays on the wafer. The wafer\'s label shows the spot\'s width.</p>',
    tip: 'a concave mirror images the source: 1/u + 1/v = 1/f (u, v from the mirror to source and wafer).',
    check: R => {
      const w = onWafer(R), n = w.length, total = R.sent;
      if (!n) return {msg: beamText(R)};
      const ss = w.map(r => r.s * 1000), width = Math.max(...ss) - Math.min(...ss);
      return {ok: n >= 0.9 * total && width <= 1, score: -Math.round(width * 100) / 100,
        msg: `${n}/${total} rays on the wafer, spot ${width.toFixed(2)} mm wide (1 mm or less needed)`};
    }},
  {id: 'expander', name: 'Beam expander', src: {type: 'beam', width: 6, k: 3}, def: mir(0, 60), hold: 1.5,
    cubes: {2: mir(0, 60), 3: mir(50, 60), 4: mir(150, 60), 5: mir(-50, 60), 6: mir(0, 60), 7: mir(100, 60)},
    goal: 'Widen the 6 mm laser beam to at least 3× its width, still parallel, onto the wafer.',
    intro: '<p>The laser sends a <b>parallel</b> beam 6 mm wide. Make it <b>three times wider</b> (17 mm or more across the wafer) while keeping it <b>parallel</b> (rays within 0.5° of each other), with all rays on the wafer.</p>',
    tip: 'two curved mirrors whose focal points coincide (f1 + f2 apart) widen the beam f2/f1 times.',
    check: R => {
      const w = onWafer(R), total = R.sent;
      if (!w.length) return {msg: beamText(R)};
      const ss = w.map(r => r.s * 1000), width = Math.max(...ss) - Math.min(...ss);
      const an = w.map(r => Math.atan2(dot(r.d, r.m.T), -dot(r.d, r.m.N)) / RAD), spread = Math.max(...an) - Math.min(...an);
      const ok = w.length === total && width >= 17 && spread <= 0.5;
      return {ok, msg: `${w.length}/${total} rays, ${width.toFixed(1)} mm wide (${(width / 6).toFixed(1)}×), ${spread < 0.05 ? 'parallel' : `rays ${spread.toFixed(1)}° apart`}`};
    }},
  {id: 'tour', name: 'Grand tour', src: {type: 'straight'}, def: mir(0, 60), cubes: {2: {role: 'reticle', size: 60, oneSide: true}}, hold: 1, best: 'mirrors',
    goal: 'Visit the reticle and every mirror (#2-#7) once each, then the wafer.',
    intro: '<p>Take the beam on a tour of <b>all six</b>: the reticle (#2) and the mirrors #3-#7, each exactly once, in any order, and then to the wafer.</p>',
    check: R => {
      let best = null;
      for (const r of onWafer(R)) if (!best || r.seq.length > best.seq.length) best = r;
      const want = [2, 3, 4, 5, 6, 7];
      if (best && best.seq.length === 6 && want.every(id => best.seq.filter(e => e.id === id).length === 1)) return {ok: true, msg: viaText(best.seq)};
      const n = R.main ? new Set(R.main.seq.map(e => e.id).filter(id => want.includes(id))).size : 0;
      return {score: n, msg: beamText(R) + ` · ${n}/6 visited`};
    }},
  {id: 'rainbow', name: 'Rainbow', src: {type: 'white'}, def: FLAT, cubes: {2: FLAT, 3: {role: 'mirror', f: 0, lpmm: 600}}, hold: 1.5,
    goal: 'Split white light with the grating (#3) into a rainbow at least 12 mm wide on the wafer, all seven colours.',
    intro: '<p>The source sends <b>white light</b>, seven colours in one beam. Mirror #3 is a <b>diffraction grating</b> (600 lines/mm): it sends every colour off at its own angle (and a weaker white reflection straight on).</p><p>Catch the whole rainbow on the wafer: <b>all seven colours</b>, spread over at least <b>12 mm</b>.</p>',
    tip: 'the colours fan out from the grating: the further away the wafer, the wider the rainbow - but it must still fit.',
    check: R => {
      const w = onWafer(R).filter(r => /g1/.test(r.key));
      if (!w.length) return {msg: onWafer(R).length ? 'White light on the wafer: send it over the grating (#3) first' : beamText(R)};
      const lams = new Set(w.map(r => r.meta.lam)), ss = w.map(r => r.s * 1000), width = Math.max(...ss) - Math.min(...ss);
      return {ok: lams.size === 7 && width >= 12, msg: `${lams.size}/7 colours on the wafer, rainbow ${width.toFixed(1)} mm wide (12 needed)`};
    }},
];

const GSTATE = load('euvMirrors.game', {done: {}, adj: {}, best: {}});
const GAME = {on: false, li: 0, lv: null, phase: 'off', okSince: null, prog: 0, best: null, msg: '', finished: false};

function srcText(sp) {
  return {straight: 'laser: a straight beam', fan: `source: a fan of ${sp.n} rays, ±${sp.div}°`, cone: `source: a cone of light, ±${sp.div}° sideways and up/down`,
    beam: `laser: a parallel beam ${sp.width} mm wide`, scene: 'window to a far-away scene (a house)', specimen: 'specimen: a tiny cell (about 4 mm) at the front of the holder',
    white: 'white light: a straight beam of seven colours'}[sp.type];
}
function cubeText(id, cfg, lv) {
  const fs = f => `f ${f > 0 ? '+' : '−'}${Math.abs(f)} mm`;
  switch (cfg.role) {
    case 'laser': return lv ? srcText(lv.src) : 'source';
    case 'mirror': return (cfg.split ? 'half-transparent mirror (beam splitter)' : cfg.lpmm ? `diffraction grating, ${cfg.lpmm} lines/mm` : !cfg.f ? 'flat mirror'
      : `curved mirror ${fs(cfg.f)} (${cfg.f > 0 ? 'concave' : 'convex'})`) + (cfg.size && cfg.size !== 40 ? `, acts ${cfg.size} mm wide` : '');
    case 'lens': return `lens ${fs(cfg.f)} (${cfg.f > 0 ? 'convex' : 'concave'})`;
    case 'reticle': return cfg.fmask ? 'reticle with an F (scatters light out of its face)' : 'reticle (a flat mirror' + (lv && lv.mask ? ', with a changing mask)' : ')');
    case 'wafer': return 'wafer' + (cfg.target ? `, target band ${cfg.target} mm` : '');
    case 'camera': return 'camera, focused at infinity (its picture is on the TV)';
    case 'screen': return 'TV screen';
    case 'wall': return `wall (virtual, ${cfg.len || 150} mm long)`;
    default: return 'not used';
  }
}
// The short label under a cube in the picture.
function cubeLabel(id, cfg) {
  if (!GAME.on) return cfg.role === 'mirror' ? fLabel(focal(id, cfg)) : cfg.role;
  switch (cfg.role) {
    case 'mirror': return `#${id} ` + (cfg.split ? 'half mirror' : cfg.lpmm ? 'grating' : fLabel(cfg.f || 0));
    case 'lens': return `#${id} lens ${fLabel(cfg.f || 0)}`;
    case 'screen': return 'TV';
    default: return `#${id} ${cfg.role}`;
  }
}

function modal(html, buttons) {
  
  $('mBody').innerHTML = html;
  const bb = $('mBtns'); bb.innerHTML = '';
  for (const [text, fn, main] of buttons) {
    const b = document.createElement('button'); b.textContent = text; if (main) b.className = 'main';
    b.onclick = fn; bb.appendChild(b);
  }
  $('modal').style.display = 'flex';
}
function hideModal() {
  
  $('modal').style.display = 'none';
  if (GAME.phase === 'intro') { GAME.phase = GAME.finished ? 'free' : 'play'; GAME.okSince = null; }
}
function startLevel(i) {
  GAME.on = true; GAME.li = Math.max(0, Math.min(LEVELS.length - 1, i)); GAME.lv = LEVELS[GAME.li];
  GAME.okSince = null; GAME.prog = 0; GAME.msg = ''; GAME.best = null; GAME.finished = false;
  $('gDone').style.display = 'none'; $('gNext').style.display = ''; $('game').classList.remove('done');
  imprints.clear(); bestScore.clear(); mask.blocked = new Map(); hideCfg();
  GSTATE.cur = GAME.li; save('euvMirrors.game', GSTATE);
  $('game').style.display = 'block';
  $('gTitle').textContent = `Level ${GAME.li + 1}/${LEVELS.length} · ${GAME.lv.name}`;
  $('gGoal').textContent = GAME.lv.goal;
  setUrl();
  showIntro();
}
function showIntro() {
  const lv = GAME.lv;
  GAME.phase = 'intro';
  // cubes in a row that do the same are listed once: "#2-#7 flat mirror"
  const groups = [];
  for (let id = 0; id <= 7; id++) {
    const t = cubeText(id, cubeCfg(id), lv), g = groups[groups.length - 1];
    if (g && g.t === t) g.b = id; else groups.push({a: id, b: id, t});
  }
  const list = groups.map(g => `<li><b>#${g.a}${g.b > g.a ? '&ndash;#' + g.b : ''}</b> ${g.t}</li>`).join('');
  modal(`<div class="lvno">Level ${GAME.li + 1} of ${LEVELS.length}${GSTATE.done[lv.id] ? ' · done ✓' : ''}</div><h2>${lv.name}</h2>${lv.intro}<ul class="cubes">${list}</ul>` +
    (lv.tip ? `<p class="tip"><b>Tip:</b> ${lv.tip}</p>` : ''), [['Start ▶', hideModal, true], ['All levels', showLevels]]);
}
function freePlay(url = true) {
  GAME.on = false; GAME.lv = null; GAME.phase = 'off';
  if (url) setUrl();
  $('game').style.display = 'none'; $('inset').style.display = 'none';
  imprints.clear(); bestScore.clear(); mask.blocked = new Map(); hideCfg();
}
// The address follows what is shown (?start=game&level=N, ?start=free, or none on the start screen),
// so a reload stays put and the browser's back button returns to the start screen. Leaving the
// start screen adds a history entry; changes while playing replace it.
const onStart = () => $('start').style.display !== 'none';
function setUrl() {
  const u = location.pathname + (GAME.on ? `?start=game&level=${GAME.li + 1}` : '?start=free');
  if (u === location.pathname + location.search) return;
  if (onStart() && !new URLSearchParams(location.search).get('start')) history.pushState({pushed: true}, '', u);
  else history.replaceState(history.state, '', u);
}
function goHome() {
  if (history.state && history.state.pushed) { history.back(); return; }   // popstate shows the start screen
  history.replaceState(null, '', location.pathname);
  showHome();
}
// Back to the start screen: the camera stops, the game ends.
function showHome() {
  hideModal(); freePlay(false);
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  video.pause(); video.srcObject = null; video.removeAttribute('src');
  source = null; resetTracking();
  const sel = $('startLv');
  LEVELS.forEach((lv, i) => { sel.options[i].textContent = `${i + 1}. ${lv.name}${GSTATE.done[lv.id] ? ' ✓' : ''}`; });
  sel.value = GSTATE.cur || 0;
  $('err').textContent = ''; $('start').style.display = 'flex';
}
function showLevels() {
  modal(`<h2>Levels</h2><div class="lvgrid">${LEVELS.map((lv, i) => `<button data-lv="${i}"${GAME.on && i === GAME.li ? ' class="on"' : ''}>${i + 1}. ${lv.name}${GSTATE.done[lv.id] ? ' <span class="ok">✓</span>' : ''}</button>`).join('')}</div>`,
    [['Free play', () => { hideModal(); freePlay(); }], ['Main screen', goHome], ['Close', hideModal]]);
  for (const b of document.querySelectorAll('#mBody [data-lv]')) b.onclick = () => { startLevel(+b.dataset.lv); if (!source) startCamera(); };
}
// Done: the level's box says so and offers the next level; nothing covers the scene and nothing moves on by itself.
function complete() {
  const lv = GAME.lv, last = GAME.li === LEVELS.length - 1;
  GAME.phase = 'free'; GAME.finished = true;
  GSTATE.done[lv.id] = true; save('euvMirrors.game', GSTATE);
  $('gDoneText').textContent = last ? '✓ Done! That was the last level.' : '✓ Level done!';
  $('gDoneNext').textContent = last ? 'All levels' : 'Next level ▶';
  $('gDone').style.display = 'flex'; $('gNext').style.display = 'none'; $('game').classList.add('done');
}
$('gDoneNext').onclick = () => GAME.li === LEVELS.length - 1 ? showLevels() : startLevel(GAME.li + 1);
const ROLE_NAME = {laser: 'laser', mirror: 'mirror', reticle: 'reticle', wafer: 'wafer', lens: 'lens', camera: 'camera', screen: 'TV', wall: 'wall', none: 'not used'};
function gameTick(R, now) {
  if (!GAME.on || !GAME.lv) return;
  const lv = GAME.lv, need = lv.need || [0, 1];
  const missing = need.filter(id => !(tracks.get(id) && tracks.get(id).confirmed));
  let r;
  if (missing.length) r = {msg: 'Waiting for ' + missing.map(id => `#${id} (${ROLE_NAME[cubeCfg(id).role]})`).join(', ') + ' to show in the picture'};
  else { try { r = lv.check(R) || {}; } catch (e) { console.error(e); r = {msg: ''}; } }
  if (r.score !== undefined && (GAME.best === null || r.score > GAME.best)) {
    GAME.best = r.score;
    const b = GSTATE.best[lv.id];
    if (b === undefined || r.score > b) { GSTATE.best[lv.id] = r.score; save('euvMirrors.game', GSTATE); }
  }
  if (r.ok && GAME.phase === 'play') {
    if (GAME.okSince === null) GAME.okSince = now;
    GAME.prog = Math.min(1, (now - GAME.okSince) / (1000 * (lv.hold || 1)));
    GAME.msg = r.msg;
    if (GAME.prog >= 1) complete();
  } else if (!r.ok) { GAME.okSince = null; GAME.prog = 0; }
  const best = lv.best && GSTATE.best[lv.id] !== undefined ? ` · best ${lv.best === 'spot' ? (-GSTATE.best[lv.id]).toFixed(2) + ' mm' : GSTATE.best[lv.id] + (lv.best === 'score' ? '%' : lv.best === 'magnification' ? '×' : '')}` : '';
  const text = (r.ok ? '✓ ' : '') + (r.msg || '') + best;
  if ($('gStatus').textContent !== text) { $('gStatus').textContent = text; $('gStatus').className = r.ok ? 'ok' : ''; }
  $('gProg').firstChild.style.width = (GAME.phase === 'play' ? GAME.prog * 100 : r.ok ? 100 : 0) + '%';
}
$('gHelp').onclick = () => { if (GAME.on) showIntro(); };
$('gLv').onclick = $('levelsBtn').onclick = showLevels;
$('homeBtn').onclick = goHome;
$('gNext').onclick = () => { if (GAME.on && GAME.li < LEVELS.length - 1) startLevel(GAME.li + 1); };
$('modal').addEventListener('click', e => { if (e.target === $('modal')) hideModal(); });
{
  const sel = $('startLv');
  LEVELS.forEach((lv, i) => { const o = document.createElement('option'); o.value = i; o.textContent = `${i + 1}. ${lv.name}${GSTATE.done[lv.id] ? ' ✓' : ''}`; sel.appendChild(o); });
  sel.value = 0;
  $('goGame').onclick = () => { startLevel(+sel.value); startCamera(); };
}
$('go').onclick = () => { freePlay(); startCamera(); };
// Direct links: game/ and freeplay/ forward here with ?start=game (&level=N, from 1) or ?start=free;
// the same when the browser goes back or forward to such an address.
function fromUrl() {
  const q = new URLSearchParams(location.search), how = q.get('start');
  if (how !== 'game' && how !== 'free') { if (!onStart() || GAME.on) showHome(); return; }
  if (how === 'game') {
    const n = parseInt(q.get('level'), 10), i = n >= 1 && n <= LEVELS.length ? n - 1 : 0;
    $('startLv').value = i;
    if (!GAME.on || GAME.li !== i) startLevel(i);
  } else if (GAME.on) freePlay();
  if (!source && !q.get('src')) startCamera();
}
addEventListener('popstate', fromUrl);
setTimeout(fromUrl, 0);   // once the whole script has run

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
let progVideo, progDepth, progBeam, progTone, tex, vbo, hdr = null, hdrOk = false;
if (gl) {
  progVideo = program(`in vec2 aP; out vec2 vT; void main(){ vT = vec2(aP.x*0.5 + 0.5, 0.5 - aP.y*0.5); gl_Position = vec4(aP, 0.0, 1.0); }`,
    // the lens distortion (uLens) is taken out: a straight-lines picture point is looked up where the real lens put it
    `in vec2 vT; uniform sampler2D uTex; uniform float uDark, uLens; uniform vec2 uHalf; out vec4 o;
     void main(){ vec2 n = (vT*2.0 - 1.0)*uHalf; float r2 = dot(n, n); vec2 t = 0.5 + (vT - 0.5)*(1.0 + uLens*r2);
       bool ok = 1.0 + 3.0*uLens*r2 > 0.0 && all(greaterThanEqual(t, vec2(0.0))) && all(lessThanEqual(t, vec2(1.0)));
       o = vec4(ok ? texture(uTex, t).rgb*(1.0 - uDark) : vec3(0.0), 1.0); }`);
  // The light adds up in a buffer without an upper limit and is then toned down like a camera's exposure: where many
  // rays overlap (near the source, at a focus) it gets brighter but keeps its colour instead of burning out to white.
  progTone = program(`in vec2 aP; void main(){ gl_Position = vec4(aP, 0.0, 1.0); }`,
    `uniform sampler2D uTex; out vec4 o; void main(){ vec3 c = texelFetch(uTex, ivec2(gl_FragCoord.xy), 0).rgb; float m = max(c.r, max(c.g, c.b));
       if (m < 0.002) discard; float t = 0.95*(1.0 - exp(-1.3*m)); o = vec4(c/m*t, 0.6*t); }`);
  hdrOk = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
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
         c = (vec3(0.75, 0.35, 1.0)*0.35 + vec3(0.25, 0.2, 0.25)*min(vA.w, 1.0))*0.7;
         o = vec4(hue(c)*vA.w*uGain, 1.0); return;
       } else if (vA.z < 0.5) {            // beam: x across (-1..1), y along (m), w intensity
         float r = abs(vA.x);
         float core = exp(-pow(r/0.2, 2.0));
         float strands = 0.8 + 0.2*sin(vA.x*48.0 + 2.0*sin(vA.y*25.0 - uTime*2.0));
         float flow = 0.88 + 0.12*sin(vA.y*70.0 - uTime*10.0);
         float halo = 0.38*exp(-pow(r/0.4, 2.0)) + 0.07*(1.0 - r)*(1.0 - r);   // a soft haze, not so wide that crossing beams wash out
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
    const w = W * (g.w || 1), ia = g.a === undefined ? 1 : g.a, ib = g.a2 === undefined ? ia : g.a2;
    const sA = mul(norm(cross(D, A)), w), sB = mul(norm(cross(D, B)), g.w2 ? W * g.w2 : w);
    const pa = pull(A, g.pa === undefined ? 0.004 : g.pa), pb = pull(B, g.pb === undefined ? 0.004 : g.pb);
    const a0 = [-1, g.u0, 0, ia], a1 = [1, g.u0, 0, ia], b0 = [-1, g.u1, 0, g.fade ? 0 : ib], b1 = [1, g.u1, 0, g.fade ? 0 : ib];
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

// The buffer the light is added up in (half floats, smoothed edges, its own depth). Null where the browser has none: then straight onto the picture.
function hdrBuffer(w, h) {
  if (!hdrOk) return null;
  if (hdr && hdr.w === w && hdr.h === h) return hdr;
  if (hdr) { gl.deleteFramebuffer(hdr.fb); gl.deleteFramebuffer(hdr.out); gl.deleteRenderbuffer(hdr.col); gl.deleteRenderbuffer(hdr.dep); gl.deleteTexture(hdr.tex); }
  const n = Math.min(4, (gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) || [0])[0] || 0);
  hdr = {w, h, fb: gl.createFramebuffer(), out: gl.createFramebuffer(), col: gl.createRenderbuffer(), dep: gl.createRenderbuffer(), tex: gl.createTexture()};
  gl.bindFramebuffer(gl.FRAMEBUFFER, hdr.fb);
  for (const [rb, fmt, at] of [[hdr.col, gl.RGBA16F, gl.COLOR_ATTACHMENT0], [hdr.dep, gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]]) {
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, fmt, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, rb);
  }
  let ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindTexture(gl.TEXTURE_2D, hdr.tex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, hdr.out); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, hdr.tex, 0);
  ok = ok && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (!ok) { hdrOk = false; hdr = null; }
  return hdr;
}
const QUAD = new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
function uploadVideo() {
  if (!gl) return;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source); } catch (e) {}
}
function drawVideo(DW, DH, dark, lens = lensKNow()) {
  if (glc.width !== DW || glc.height !== DH) { glc.width = DW; glc.height = DH; }
  gl.viewport(0, 0, DW, DH); gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
  const f = focalPx(DW, DH);
  gl.useProgram(progVideo.p); gl.uniform1f(progVideo.u.uDark, dark); gl.uniform1f(progVideo.u.uLens, lens);
  gl.uniform2f(progVideo.u.uHalf, DW / 2 / f, DH / 2 / f);
  drawArrays(progVideo, QUAD, 2, [['aP', 2, 0]]);
}

function render(now, DW, DH, beams) {
  drawVideo(DW, DH, S.darken / 100);
  const f = focalPx(DW, DH), H = hdrBuffer(DW, DH);
  if (H) { gl.bindFramebuffer(gl.FRAMEBUFFER, H.fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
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
  if (H) {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, H.fb); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, H.out);
    gl.blitFramebuffer(0, 0, DW, DH, 0, 0, DW, DH, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, H.tex);
    gl.disable(gl.DEPTH_TEST); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    drawArrays(progTone, QUAD, 2, [['aP', 2, 0]]);
  }
  gl.depthMask(true); gl.disable(gl.BLEND);
}

// ---------- overlay: tags, cubes (hidden ones dashed), the selected cube ----------
let selected = null;
function projector(DW, DH) {
  const f = focalPx(DW, DH);
  return P => P[2] > 0.02 ? [f * P[0] / P[2] + DW / 2, f * P[1] / P[2] + DH / 2] : null;
}
// Outlines of real things, without the parts one cannot see. A solid is a box {c, ax (3 axes), h (half sizes)} or a
// round disc {c, T, Z, N, r}. solidsOf: a cube, its tile, and what stands on it (laser housing, or disc and cradle).
function solidsOf(id, tr) {
  const Z = U, X = tr.X, Y = cross(Z, X), cfg = cubeCfg(id), top = add(tr.c, mul(Z, HALF)), out = {cube: {c: tr.c, ax: [X, Y, Z], h: [HALF, HALF, HALF]}, on: []};
  if (cfg.role === 'none') return out;
  out.on.push({c: add(top, mul(Z, 0.0023)), ax: [X, Y, Z], h: [0.0195, 0.0195, 0.0023], plain: true});
  if (cfg.role === 'laser') { const D = rotAbout(X, Z, cfg.turn * Math.PI / 2); out.on.push({c: add(top, mul(Z, 0.019)), ax: [D, cross(Z, D), Z], h: [0.019, 0.0115, 0.0145]}); }
  else if (DISC_ROLES.has(cfg.role)) {
    const T = rotAbout(X, Z, discAngle(cfg.role) + cfg.turn * Math.PI / 2), N = cross(Z, T);
    out.on.push({c: add(top, mul(Z, 0.008)), ax: [T, N, Z], h: [0.018, 0.004, 0.0035], plain: true}, {c: add(tr.c, mul(Z, HALF + S.beamH / 1000)), T, Z, N, r: R_MIRROR});
  }
  return out;
}
function boxEdges({c, ax, h}) {
  const P = (i, j, k) => add(add(add(c, mul(ax[0], i * h[0])), mul(ax[1], j * h[1])), mul(ax[2], k * h[2]));
  const v = [P(-1, -1, -1), P(1, -1, -1), P(1, 1, -1), P(-1, 1, -1), P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1)];
  return [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]].map(([a, b]) => [v[a], v[b]]);
}
const discEdges = d => Array.from({length: 40}, (_, i) => [i, i + 1].map(k => add(d.c, add(mul(d.T, d.r * Math.cos(k * Math.PI / 20)), mul(d.Z, d.r * Math.sin(k * Math.PI / 20))))));
// Is point P (camera at the origin) behind one of the solids, by more than 1.5 mm?
function behind(P, solids) {
  const far = 1 - 0.0015 / len(P);
  return solids.some(s => {
    if (s.r) { const den = dot(P, s.N), t = Math.abs(den) > 1e-9 ? dot(s.c, s.N) / den : -1; return t > 0 && t < far && len(sub(mul(P, t), s.c)) < s.r * 0.98; }
    let t0 = 0, t1 = 1;
    for (let i = 0; i < 3; i++) {
      const o = -dot(s.c, s.ax[i]), d = dot(P, s.ax[i]);
      if (Math.abs(d) < 1e-9) { if (Math.abs(o) > s.h[i]) return false; continue; }
      const a = (-s.h[i] - o) / d, b = (s.h[i] - o) / d;
      t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
    }
    return t0 < far && t1 - t0 > 0.001 / len(P);   // through it, not just along its edge
  });
}
function outline(proj, edges, solids) {   // draws the visible parts of the edges
  octx.beginPath();
  for (const [A, B] of edges) {
    const n = Math.max(1, Math.ceil(len(sub(B, A)) / 0.0025));
    let pen = false;
    for (let i = 0; i < n; i++) {
      const vis = !behind(lerp3(A, B, (i + 0.5) / n), solids), a = vis && proj(lerp3(A, B, i / n)), b = vis && proj(lerp3(A, B, (i + 1) / n));
      if (!a || !b) { pen = false; continue; }
      if (!pen) octx.moveTo(...a);
      octx.lineTo(...b); pen = true;
    }
  }
  octx.stroke();
}
// An image laid onto a face in the picture: P0, P1, P2 are where its top-left, top-right and bottom-left corners
// land (an affine fit: close enough for a small face); clip: an outline to keep it inside.
function imageOnto(img, P0, P1, P2, clip) {
  if (!P0 || !P1 || !P2) return;
  octx.save();
  if (clip) { octx.beginPath(); clip.forEach((q, i) => q && (i ? octx.lineTo(q[0], q[1]) : octx.moveTo(q[0], q[1]))); octx.closePath(); octx.clip(); }
  octx.transform((P1[0] - P0[0]) / img.width, (P1[1] - P0[1]) / img.width, (P2[0] - P0[0]) / img.height, (P2[1] - P0[1]) / img.height, P0[0], P0[1]);
  octx.drawImage(img, 0, 0);
  octx.restore();
}
// The interference pattern of a wafer as a picture (as seen from its front).
const interCanvas = document.createElement('canvas');
function interImage(it) {
  const G = it.G, c = interCanvas;
  if (c.width !== G) { c.width = G; c.height = G; }
  const x = c.getContext('2d'), img = x.createImageData(G, G);
  for (let k = 0; k < G * G; k++) {
    if (!it.cov[k]) continue;
    const v = Math.min(1, Math.pow(it.val[k], 0.8));
    img.data[4 * k] = 60 + 190 * v; img.data[4 * k + 1] = 20 + 130 * v; img.data[4 * k + 2] = 90 + 165 * v; img.data[4 * k + 3] = 235;
  }
  x.putImageData(img, 0, 0);
  return c;
}
// The camera's picture (levels 9, 10) for the TV: its field of view +-TV_FOV degrees across.
const TV_FOV = 18, tvCanvas = document.createElement('canvas');
tvCanvas.width = 240; tvCanvas.height = 180;
function tvImage(cam, lv) {
  const c = tvCanvas, x = c.getContext('2d'), W = c.width, H = c.height, k = W / 2 / Math.tan(TV_FOV * RAD);
  x.fillStyle = '#0b1424'; x.fillRect(0, 0, W, H);
  x.strokeStyle = 'rgba(120,160,220,0.25)'; x.lineWidth = 1; x.beginPath(); x.moveTo(W / 2, 0); x.lineTo(W / 2, H); x.moveTo(0, H / 2); x.lineTo(W, H / 2); x.stroke();
  const obj = lv.src.obj;
  if (cam) {
    x.globalCompositeOperation = 'lighter';
    for (const [px, py, j] of cam.hits) {
      x.fillStyle = `hsla(${obj[j][2]},100%,60%,0.35)`;
      x.beginPath(); x.arc(W / 2 + px * k, H / 2 - py * k, 2.2, 0, 7); x.fill();
    }
    const at = new Map(cam.pts.map(p => [p.j, p]));
    x.lineWidth = 2; x.lineJoin = 'round';
    for (const line of lv.src.lines || []) {   // the object's outline, between the points that came through
      x.strokeStyle = `hsla(${obj[line[0]][2]},90%,60%,0.45)`; x.beginPath();
      let on = false;
      for (const j of line) { const p = at.get(j); if (!p) { on = false; continue; } const q = [W / 2 + p.cx * k, H / 2 - p.cy * k]; on ? x.lineTo(...q) : x.moveTo(...q); on = true; }
      x.stroke();
    }
    for (const p of cam.pts) {
      const r = Math.max(3.5, p.b * k);
      const g = x.createRadialGradient(W / 2 + p.cx * k, H / 2 - p.cy * k, 0, W / 2 + p.cx * k, H / 2 - p.cy * k, r * 1.6);
      g.addColorStop(0, `hsla(${obj[p.j][2]},100%,70%,0.95)`); g.addColorStop(1, `hsla(${obj[p.j][2]},100%,50%,0)`);
      x.fillStyle = g; x.beginPath(); x.arc(W / 2 + p.cx * k, H / 2 - p.cy * k, r * 1.6, 0, 7); x.fill();
    }
    x.globalCompositeOperation = 'source-over';
  }
  x.fillStyle = 'rgba(200,220,255,0.8)'; x.font = '12px system-ui';
  x.fillText(cam && cam.n ? `${cam.M.toFixed(1)}×` : 'no picture', 6, H - 7);
  return c;
}
// The view at the bottom right: the wafer up close (F, interference) or the TV.
function drawInset(R) {
  const el = $('inset'), lv = GAME.on && GAME.lv;
  if (!lv || !lv.inset) { el.style.display = 'none'; return; }
  el.style.display = 'block';
  const cs = el.clientWidth || 200, dpr = Math.min(2, devicePixelRatio || 1), W = Math.round(cs * dpr);
  if (el.width !== W) { el.width = W; el.height = lv.inset === 'tv' ? Math.round(W * 0.75) + Math.round(22 * dpr) : W + Math.round(22 * dpr); }
  const x = el.getContext('2d'), H = el.height, top = Math.round(22 * dpr);
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.clearRect(0, 0, W, H); x.fillStyle = 'rgba(10,6,18,0.6)'; x.fillRect(0, 0, W, H);   // see-through, like the level box
  x.fillStyle = '#e2c8ff'; x.font = `${Math.round(12 * dpr)}px system-ui`;
  x.fillText(lv.inset === 'tv' ? 'TV: what the camera (#1) sees' : 'The wafer (#1) up close', 6 * dpr, 15 * dpr);
  if (lv.inset === 'tv') { x.drawImage(tvImage(R && R.cam, lv), 0, top, W, H - top); return; }
  const Rw = 20, k = W / 2 / Rw / 1.05, cx = W / 2, cy = top + W / 2, P = (a, b) => [cx + a * k, cy - b * k];
  x.save(); x.beginPath(); x.arc(cx, cy, Rw * k, 0, 7); x.fillStyle = 'rgba(28,20,40,0.7)'; x.fill(); x.clip();
  if (lv.inset === 'inter') {
    const it = R && R.inter && [...R.inter.values()][0];
    if (it) { x.imageSmoothingEnabled = true; x.drawImage(interImage(it), cx - it.Rw * k, cy - it.Rw * k, 2 * it.Rw * k, 2 * it.Rw * k); }
  } else if (lv.inset === 'F') {
    const f = R && R.fimg, sc = lv.fscale || 0.5;
    x.strokeStyle = 'rgba(120,255,170,0.9)'; x.lineWidth = 2 * dpr; x.beginPath();
    F_POLY.forEach(([a, b], i) => { const q = P(a * sc, b * sc); i ? x.lineTo(...q) : x.moveTo(...q); }); x.closePath(); x.stroke();
    if (f) {
      x.globalCompositeOperation = 'lighter';
      x.fillStyle = 'rgba(255,190,80,0.35)';
      for (const [a, b] of f.hits) { x.beginPath(); x.arc(...P(a, b), 1.6 * dpr, 0, 7); x.fill(); }
      x.fillStyle = 'rgba(255,230,150,0.95)';
      for (const p of f.pts) { x.beginPath(); x.arc(...P(p.cx, p.cy), Math.max(2 * dpr, p.b * k), 0, 7); x.fill(); }
      x.globalCompositeOperation = 'source-over';
    }
  }
  x.restore();
  x.strokeStyle = 'rgba(200,170,255,0.6)'; x.lineWidth = dpr; x.beginPath(); x.arc(cx, cy, Rw * k, 0, 7); x.stroke();
  const it = lv.inset === 'inter' && R && R.inter && [...R.inter.values()][0];
  if (it) { x.fillStyle = '#cbb8e0'; x.fillText(`λ ${it.lam} µm (simulated)`, 6 * dpr, H - 6 * dpr); }
}
function drawOverlay(DW, DH, now) {
  drawInset(lastR);
  if (ov.width !== DW || ov.height !== DH) { ov.width = DW; ov.height = DH; }
  octx.clearRect(0, 0, DW, DH);
  const proj = projector(DW, DH), lw = Math.max(1.5, DW / 640);
  octx.lineWidth = lw; octx.font = `bold ${Math.round(DW / 55)}px system-ui`;
  if (S.tags || calib) for (const t of lastTags) {   // while calibrating always: is every cube seen with two sides?
    if (!t.ok && !S.rejected) continue;
    octx.strokeStyle = t.ok ? 'rgba(50,255,100,0.5)' : 'rgba(255,85,85,0.5)'; octx.beginPath();
    t.corners.forEach((p, i) => i ? octx.lineTo(p[0], p[1]) : octx.moveTo(p[0], p[1])); octx.closePath(); octx.stroke();
    const c = t.corners.reduce((a, p) => [a[0] + p[0] / 4, a[1] + p[1] / 4], [0, 0]);
    octx.fillStyle = t.ok ? 'rgba(50,255,100,0.6)' : 'rgba(255,85,85,0.6)';
    octx.fillText(t.id + (t.face >= 0 ? ' ' + ['+X', '+Y', '-X', '-Y'][t.face] : ''), c[0] - 10, c[1] + 5);
  }
  let solids = null;
  for (const [id, tr] of tracks) {
    if (!tr.confirmed) continue;
    const hidden = !tr.seenNow, sel = id === selected;
    const cf = cubeCfg(id);
    if (DISC_ROLES.has(cf.role) || cf.role === 'wall') {   // the mirror's focal length, always: the game is choosing the order
      const lb = proj(add(tr.c, mul(U, -HALF)));
      let text = cubeLabel(id, cf);
      const ws = cf.role === 'wafer' && !(GAME.on && GAME.lv.v3) && waferStats.get(id);   // (rays split up or come from many points: no count)
      if (ws && ws.n) text += (ws.soft ? ` ${Math.round(100 * ws.n / ws.total)}% of the beam` : ` ${ws.n}/${ws.total} rays`) + (ws.n > 1 ? `, ${ws.w.toFixed(1)} mm` : '');
      if (ws && ws.score !== null && ws.score !== undefined && !GAME.on) text += ` · ${ws.score}% in target (best ${bestScore.get(id) || 0}%)`;
      if (lb) { octx.fillStyle = cf.role === 'mirror' || cf.role === 'lens' ? 'rgba(235,210,255,0.85)' : 'rgba(255,225,140,0.9)'; octx.fillText(text, lb[0] - 18, lb[1] + Math.round(DW / 45)); }
    }
    {   // what a level puts on a cube: the F on the reticle and its outline on the wafer, the interference pattern, the TV, a wall
      const T = rotAbout(tr.X, U, discRot(cf)), N = cross(U, T), base = add(tr.c, mul(U, HALF + S.beamH / 1000));
      const face = (sv, hv, out = 0.0015) => proj(add(add(add(base, mul(T, sv)), mul(U, hv)), mul(N, out)));   // s along T, h up (m)
      const lv = GAME.on && GAME.lv;
      const poly = (pts, sc, fill, stroke) => {
        octx.beginPath(); let ok = true;
        pts.forEach(([a, b], i) => { const q = face(-a * sc / 1000, b * sc / 1000); if (!q) { ok = false; return; } i ? octx.lineTo(...q) : octx.moveTo(...q); });
        if (!ok) return; octx.closePath();
        if (fill) { octx.fillStyle = fill; octx.fill(); }
        if (stroke) { octx.strokeStyle = stroke; octx.lineWidth = lw * 1.5; octx.stroke(); octx.lineWidth = lw; }
      };
      if (lv && cf.role === 'reticle' && cf.fmask) poly(F_POLY, 1, 'rgba(255,215,120,0.35)', 'rgba(255,215,120,0.8)');
      if (lv && lv.fscale && cf.role === 'wafer' && dot(N, base) < 0) poly(F_POLY, lv.fscale, null, 'rgba(120,255,170,0.85)');
      const it = lv && lv.inter && cf.role === 'wafer' && lastR && lastR.inter && lastR.inter.get(id);
      if (it && it.nb && dot(N, base) < 0) {
        const r = it.Rw / 1000, ring = [];
        for (let j = 0; j < 32; j++) ring.push(face(r * Math.cos(j * Math.PI / 16), r * Math.sin(j * Math.PI / 16)));
        imageOnto(interImage(it), face(r, r), face(-r, r), face(r, -r), ring);
      }
      if (lv && cf.role === 'screen') {   // the TV: its picture on the side facing the camera, the right way round
        const sg = dot(N, base) < 0 ? 1 : -1, F2 = (sv, hv) => face(sg * sv, hv, 0.0015 * sg);
        const w = 0.019, h = w * 0.75;
        octx.fillStyle = '#000'; octx.beginPath(); [F2(w + 0.002, h + 0.002), F2(-w - 0.002, h + 0.002), F2(-w - 0.002, -h - 0.002), F2(w + 0.002, -h - 0.002)].forEach((q, i) => q && (i ? octx.lineTo(...q) : octx.moveTo(...q))); octx.fill();
        imageOnto(tvImage(lastR && lastR.cam, lv), F2(w, h), F2(-w, h), F2(w, -h));
      }
      if (cf.role === 'wall') {
        const Tw = rotAbout(tr.X, U, cf.turn * Math.PI / 2 + Math.PI / 2), hw = (cf.len || 150) / 2000, b0 = add(tr.c, mul(U, -HALF));
        const q = [[-1, 0], [1, 0], [1, 0.075], [-1, 0.075]].map(([a, z]) => proj(add(add(b0, mul(Tw, a * hw)), mul(U, z))));
        if (q.every(Boolean)) {
          octx.fillStyle = 'rgba(255,70,70,0.22)'; octx.strokeStyle = 'rgba(255,110,110,0.8)';
          octx.beginPath(); q.forEach((p, i) => i ? octx.lineTo(...p) : octx.moveTo(...p)); octx.closePath(); octx.fill(); octx.stroke();
        }
      }
    }
    if ((cf.role === 'mirror' || cf.role === 'reticle' || cf.role === 'wafer') && ((cf.size || 40) !== 40 || ((cf.tilt || cf.fineH) && cf.role !== 'wafer'))) {   // a virtual size or tilt: the surface the light meets, dashed, at beam height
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
        const fpx = focalPx(DW, DH);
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
    const own = solidsOf(id, tr);
    // a cube whose tags are covered is dashed, also where another cube stands in front: only its own solids count then
    const front = hidden ? [own.cube, ...own.on] : solids = solids || [...tracks].filter(([, t]) => t.confirmed).flatMap(([i, t]) => { const o = solidsOf(i, t); return [o.cube, ...o.on]; });
    outline(proj, boxEdges(own.cube), front);
    if (sel) for (const o of own.on) if (!o.plain) outline(proj, o.r ? discEdges(o) : boxEdges(o), front);   // and what stands on it
    octx.setLineDash([]);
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
// glob: a setting of the picture as a whole (S), shown on the source's panel.
const ctlVal = (c, id, cfg) => c.glob ? S[c.k] : c.get ? c.get(id, cfg) : cfg[c.k] !== undefined ? cfg[c.k] : typeof c.def === 'function' ? c.def() : c.def;
const CTL = [
  {k: 'f', roles: ['mirror'], mode: 'free', name: 'Focal length', min: -40, max: 40, step: 0.5,
    title: 'The slider sets 1/f (dioptres): the middle is a flat mirror (f infinite), right concave (focusing, f > 0), left convex (spreading, f < 0)',
    get: (id, cfg) => { const f = focal(id, cfg); return f ? Math.round(2000 / f) / 2 : 0; }, put: v => ({f: v ? 1000 / v : 0}),
    text: v => v ? `${fLabel(1000 / v)} mm · ${v > 0 ? 'concave' : 'convex'}` : 'flat (f ∞)'},
  {k: 'tilt', roles: ['mirror', 'reticle', 'lens'], name: 'Tilt trim', min: -15, max: 15, step: 0.5, def: 0,
    title: 'Turns the mirror for the light by a few degrees, without moving the cube; the turned surface is drawn dashed', text: v => `${v > 0 ? '+' : ''}${v}°`},
  {k: 'refl', roles: ['mirror', 'reticle'], mode: 'free', name: 'Reflectivity', min: 10, max: 100, step: 5, def: () => S.refl,
    title: 'The share of light reflected at each bounce (real EUV mirrors: about 70%); otherwise the Mirror reflectivity setting', text: v => `${v}%`},
  {k: 'size', roles: ['mirror', 'reticle', 'wafer'], mode: 'free', name: 'Virtual size', min: 20, max: 200, step: 5, def: 40,
    title: 'How wide the disc acts for the light. Larger than the real 40 mm makes aligning several mirrors easier; the virtual surface is drawn dashed',
    text: v => `${v} mm` + (v === 40 ? ' (real)' : ' (virtual)')},
  {k: 'on', type: 'check', roles: ['laser'], name: 'Laser on', def: true, title: 'Switch this source off (its housing still blocks light)'},
  {k: 'beam', type: 'select', roles: ['laser'], mode: 'free', name: 'Beam', opts: [['diverging', 'diverging fan'], ['straight', 'straight beam']],
    title: 'A diverging fan of rays (EUV source), or one laser beam: straight, or widening with Beam angle',
    get: (id, cfg) => cfg.rays === 1 ? 'straight' : 'diverging', put: v => v === 'straight' ? {rays: 1, div: 0} : {rays: undefined, div: undefined}},
  {k: 'hue', roles: ['laser'], mode: 'free', name: 'Colour', min: 0, max: 360, step: 5, def: HUE0,
    title: 'The colour of this source\'s beam (the wafer\'s imprint stays rainbow)', text: v => v === HUE0 ? 'purple (EUV)' : `hue ${v}°`, paint: v => `hsl(${v},100%,72%)`},
  {k: 'rays', roles: ['laser'], mode: 'free', name: 'Rays', min: 1, max: 41, step: 2, def: SRC0.rays,
    title: 'Rays in the fan: few to see the paths, many for a fine imprint; 1 is a single beam', text: v => v === 1 ? '1 (one beam)' : `${v}`,
    put: v => v > 1 && cubeCfg(selected).div === 0 ? {rays: v, div: undefined} : {rays: v}},   // several rays on top of each other make no sense: open the fan
  {k: 'div', roles: ['laser'], mode: 'free', name: 'Beam angle', min: 0, max: 30, step: 0.5, def: SRC0.div,
    title: 'Half angle of the fan, or of the one beam (0: straight)', text: v => v ? `± ${v}°` : '0° (straight)'},
  {k: 'rayD', glob: true, roles: ['laser'], only: cfg => cfg.rays !== 1, name: 'Ray width', min: 0.5, max: 10, step: 0.5, title: 'Width of the glow of each ray in a fan', text: v => `${v} mm`},
  {k: 'sheet', glob: true, roles: ['laser'], only: cfg => cfg.rays !== 1, name: 'Fill', min: 0, max: 1.5, step: 0.05, title: 'Brightness of the light between the rays of a fan', text: v => `${v}`},
  {k: 'beamD', glob: true, roles: ['laser'], name: 'Beam & flare size', min: 2, max: 30, step: 1, title: 'Width of a single beam, and of the glow at the source and the mirrors', text: v => `${v} mm`},
  {k: 'gain', glob: true, roles: ['laser'], name: 'Glow', min: 0.2, max: 2.5, step: 0.05, title: 'Brightness of all the light', text: v => `${v}`},
  {k: 'maxLen', glob: true, roles: ['laser'], name: 'Beam length', min: 0.2, max: 5, step: 0.1, title: 'How far light that meets nothing is drawn', text: v => `${v} m`},
  {k: 'period', roles: ['reticle'], mode: 'free', name: 'Exposure', min: 0.5, max: 10, step: 0.5, def: MASK_PERIOD / 1000,
    title: 'How long each mask pattern stays (Reticle pattern on); then the next pattern goes to the next row', text: v => `${v} s per row`},
  {k: 'rows', roles: ['reticle'], mode: 'free', name: 'Rows', min: 1, max: 12, step: 1, def: MASK_ROWS,
    title: 'Rows printed on the wafer, 2.5 mm apart, before starting at the top again', text: v => `${v}`},
  {k: 'open', roles: ['reticle'], mode: 'free', name: 'Mask open', min: 10, max: 90, step: 5, def: 50,
    title: 'The share of rays the mask lets through in each pattern', text: v => `${v}% of rays`},
  {k: 'target', roles: ['wafer'], mode: 'free', name: 'Target', min: 0, max: 30, step: 0.5, def: TARGET0,
    title: 'A band this wide in the middle of the wafer (green marks): the score is the share of the light let through by the mask that lands inside it. 0: no target',
    text: v => v ? `${v} mm` : 'off'},
  {k: 'fade', roles: ['wafer'], name: 'Imprint fade', min: 1, max: 60, step: 1, def: IMPRINT_FADE,
    title: 'How long a fully exposed spot takes to fade away', text: v => `${v} s`},
  {k: 'fineH', roles: ['mirror', 'reticle', 'lens'], mode: 'game', when: lv => lv.fine, name: 'Fine tilt ↔', min: -1, max: 1, step: 0.01, def: 0,
    title: 'Turns the mirror a little for the light, sideways (to align an interferometer)', text: v => `${v > 0 ? '+' : ''}${v.toFixed(2)}°`},
  {k: 'fineV', roles: ['mirror', 'reticle', 'lens'], mode: 'game', when: lv => lv.fine && lv.v3, name: 'Fine tilt ↕', min: -1, max: 1, step: 0.01, def: 0,
    title: 'Tilts the mirror a little up or down for the light', text: v => `${v > 0 ? '+' : ''}${v.toFixed(2)}°`},
  {k: 'lam', roles: ['wafer'], mode: 'game', when: lv => lv.inter, name: 'Wavelength (simulated)', min: 2, max: 60, step: 1, def: 10,
    title: 'The light\'s wavelength in the simulation: real light (0.5 µm) would make the fringes far too fine to follow with tags measured to a millimetre', text: v => `${v} µm`},
  {k: 'lock', type: 'check', roles: ['laser', 'mirror', 'reticle', 'wafer', 'lens', 'camera', 'screen', 'wall', 'none'], name: 'Lock in place', def: false,
    title: 'Keep this cube where it was last seen while it is hidden (by a hand, another cube...), however long; it still moves when seen'},
];
const showVal = (c, v) => { c.out.textContent = c.text(v); if (c.paint) c.out.style.color = c.paint(v); };
for (const c of CTL) {
  const l = document.createElement('label');
  l.className = 'cc'; l.title = c.title || '';
  if (c.type === 'check') {
    l.className = 'chk'; l.innerHTML = `<input type="checkbox"> ${c.name}`; c.in = l.querySelector('input');
    c.in.addEventListener('change', () => setCfg({[c.k]: c.in.checked}, true));
  } else if (c.type === 'select') {
    l.innerHTML = `<span>${c.name}</span><select>${c.opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>`;
    c.in = l.querySelector('select');
    c.in.addEventListener('change', () => setCfg(c.put(c.in.value)));
  } else {
    l.innerHTML = `<span>${c.name}</span><b></b><input type="range" min="${c.min}" max="${c.max}" step="${c.step}"${c.k === 'f' ? ' list="ccTicks"' : ''}>`;
    c.in = l.querySelector('input'); c.out = l.querySelector('b');
    c.in.addEventListener('input', () => { const v = +c.in.value; showVal(c, v);
      if (c.glob) { S[c.k] = v; save('euvMirrors.settings', S); } else setCfg(c.put ? c.put(v) : {[c.k]: v}, c.k !== 'rays'); });   // rays: the panel follows (one beam or a fan)
  }
  c.el = l;
  $('ccCtl').appendChild(l);
}
function showCfg() {
  const cfg = cubeCfg(selected), g = GAME.on && GAME.lv;
  for (const c of CTL) {
    const show = c.roles.includes(cfg.role) && (!c.only || c.only(cfg)) && (g ? c.mode !== 'free' && (!c.when || c.when(g)) : c.mode !== 'game');
    c.el.style.display = show ? '' : 'none';
    const v = ctlVal(c, selected, cfg);
    if (c.type === 'check') { c.in.checked = !!v; continue; }
    if (c.type === 'select') { c.in.value = String(v); continue; }
    c.in.value = String(v); showVal(c, +c.in.value);
  }
  $('ccDef').style.display = cfg.role === 'none' ? 'none' : '';
  $('ccTitle').textContent = `Cube #${selected}`;
  $('ccWhat').textContent = g ? cubeText(selected, cfg, g) : '';
  $('ccWhat').style.display = g ? '' : 'none';
  $('ccRole').style.display = g ? 'none' : '';
  for (const b of $('ccRole').children) b.classList.toggle('on', b.dataset.r === cfg.role);
  $('ccSide').checked = !!cfg.oneSide;
  $('ccSideL').style.display = !g && (cfg.role === 'mirror' || cfg.role === 'reticle') ? '' : 'none';
  $('ccTurn').style.display = cfg.role === 'none' || cfg.role === 'laser' ? 'none' : '';
  $('ccClear').style.display = cfg.role === 'wafer' && !(g && g.inter) ? '' : 'none';
  $('ccHint').textContent = cfg.role === 'laser' ? 'The yellow arrow shows where the source points: out of the cube\'s +X face (the one with the red dot). Mount the real holder that way.'
    : cfg.role === 'wafer' ? 'The wafer takes in the light that reaches it and keeps its imprint; the label shows how many rays land on it and how wide the spot is.'
    : cfg.role === 'camera' ? 'The yellow arrow shows where the camera looks out (its lens faces the light it takes in).'
    : cfg.role === 'screen' ? 'Shows the camera\'s picture.'
    : cfg.role === 'wall' ? 'The wall stands across the cube (red); turn the tile to turn it.'
    : cfg.role === 'lens' ? 'A lens lets light through and bends it; the yellow arrow is its axis.'
    : DISC_ROLES.has(cfg.role) ? (cfg.role === 'reticle' && !g ? 'The reticle is a flat mirror with a mask: with Reticle pattern on, the mask changes every 2 s and blocks a random part of the rays. ' : '') +
      (cfg.split ? 'Half of the light goes through, half is reflected, on both sides.' : cfg.oneSide ? 'The yellow arrow shows the reflecting side; turn twice to swap sides.' : 'The yellow arrow is the mirror\'s normal.') : '';
  $('cubeCfg').style.display = 'flex';
}
function hideCfg() { selected = null; $('cubeCfg').style.display = 'none'; }
function setCfg(ch, quiet) {
  if (GAME.on) {   // the tile's turn and lock are the cube's own; the rest is this level's adjustment
    const phys = {}, adj = {};
    for (const k in ch) (k === 'turn' || k === 'lock' ? phys : adj)[k] = ch[k];
    if (Object.keys(phys).length) { CFG[selected] = Object.assign({}, physCfg(selected), phys); save('euvMirrors.cubes', CFG); }
    if (Object.keys(adj).length) {
      const a = GSTATE.adj[GAME.lv.id] = GSTATE.adj[GAME.lv.id] || {};
      a[selected] = Object.assign({}, a[selected], adj); save('euvMirrors.game', GSTATE);
    }
  } else { CFG[selected] = Object.assign({}, cubeCfg(selected), ch); save('euvMirrors.cubes', CFG); }
  if (!quiet) showCfg();
}
for (const b of $('ccRole').children) b.onclick = () => setCfg({role: b.dataset.r});
$('ccTurn').onclick = () => setCfg({turn: (cubeCfg(selected).turn + 1) % 4});
$('ccSide').onchange = () => setCfg({oneSide: $('ccSide').checked});
$('ccDef').onclick = () => {   // this cube's sliders back to their defaults (role, turn and sides stay)
  if (cubeCfg(selected).role === 'laser') { for (const c of CTL) if (c.glob) S[c.k] = DEFAULTS[c.k]; save('euvMirrors.settings', S); }
  if (GAME.on) { const a = GSTATE.adj[GAME.lv.id]; if (a) { delete a[selected]; save('euvMirrors.game', GSTATE); } showCfg(); return; }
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
for (const el of [ov, $('start')]) {   // over the picture, and on the start screen
  el.addEventListener('touchstart', e => { pull = e.touches.length === 1 && el.scrollTop <= 0 && !e.target.closest('select') ? {x: e.touches[0].clientX, y: e.touches[0].clientY, dy: 0} : null; if (!pull) pullShow(0); }, {passive: true});
  el.addEventListener('touchmove', e => {
    if (!pull || e.touches.length !== 1) { pull = null; pullShow(0); return; }
    const dx = e.touches[0].clientX - pull.x; pull.dy = e.touches[0].clientY - pull.y;
    if (Math.abs(dx) > pull.dy) { pullShow(0); return; }   // sideways, not a pull
    pullShow(pull.dy);
  }, {passive: true});
  el.addEventListener('touchend', () => {
    const go = pull && pull.dy >= PULL_PX; pull = null;
    if (go) { pullEl.textContent = '\u21BB Refreshing...'; location.reload(); } else pullShow(0);
  });
  el.addEventListener('touchcancel', () => { pull = null; pullShow(0); });
}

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
  if (fresh) { detectAndTrack(now, pw, ph, DW, DH); lastStamp = stamp; }
  const beams = traceBeams(now);
  gameTick(beams.R, now);
  if (wantReport === 1) reportFrame(DW, DH);   // the camera's own picture, before anything is drawn on it
  render(now, DW, DH, beams);
  lastSource = source;
  drawOverlay(DW, DH, now);
  if (wantShot) { wantShot = false; saveShot(DW, DH); }
  if (wantReport === 2) sendReport(DW, DH, beams);
  recordFrame();
  fps =fps * 0.9 + 100 / Math.max(1, now - lastT); lastT = now;
  const list = [...tracks].filter(([, t]) => t.confirmed)
    .map(([id, t]) => `${({laser: 'L', mirror: 'M', reticle: 'R', wafer: 'W', lens: 'O', camera: 'C', screen: 'T', wall: 'X'})[cubeCfg(id).role] || '-'}${id}${t.seenNow ? '' : '(hidden)'}`);
  $('hud').textContent = `${fps.toFixed(0)} fps | cubes: ${list.join(' ') || 'none'} | beam segments ${beams.segs.length} | ${VERSION}` +
    (uSeen ? '' : ' | looking for upright cubes...');
}
requestAnimationFrame(frame);
