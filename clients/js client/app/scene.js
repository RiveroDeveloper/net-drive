/*
 * The vehicle on a map seen from above, like an architect's model: flat drawing,
 * but every volume has height, so it leans away from the camera and casts shade.
 * North is up. Blocks on the vehicle's path sink into the ground to let it pass.
 */
const CELL = 15; // metres
const CAMERA = 34; // height of the camera in metres: the lower, the stronger the depth
const SUN = { x: 0.5, y: 0.66 }; // shade thrown per metre of height
const SWAY = { x: 1.8, y: 1.2 }; // metres the view follows the pointer
const TAU = Math.PI * 2;
const CAR = { length: 4.7, top: 46, bottom: 1045, middle: 431 }; // where the car is inside auto.png

const C = {
  ground: '#33423f', street: 'rgba(222, 240, 233, 0.13)', shade: 'rgba(9, 15, 14, 0.34)',
  print: '#3a4a47', roof: ['#5b6e6a', '#647874', '#53655f'], rim: 'rgba(230, 245, 239, 0.2)',
  tree: ['#3f5f52', '#4c7061', '#5b8372'], track: '159, 227, 198',
};
const wallTone = (nx, ny) => (nx < 0 ? '#4a5b57' : nx > 0 ? '#33413e' : ny < 0 ? '#55675f' : '#2c3936');

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (v) => { const t = clamp(v, 0, 1); return t * t * (3 - 2 * t); };
const damp = (a, b, rate, dt) => (Math.abs(b - a) < 1e-4 ? b : b + (a - b) * Math.exp(-rate * dt));

/** Repeatable random numbers for a cell, so the city is the same when you come back. */
function dice(x, y) {
  let s = (Math.imul(x, 374761393) ^ Math.imul(y, 668265263)) >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function buildCell(cx, cy) {
  const r = dice(cx, cy), kind = r(), items = [];
  const ox = cx * CELL, oy = cy * CELL; // cell centre; streets run along the borders
  const box = (x, y, w, d, h) => items.push({ box: true, x: ox + x, y: oy + y, w, d, h, tone: C.roof[Math.floor(r() * 3)] });
  const tree = (x, y, size) => items.push({ x: ox + x, y: oy + y, size, h: size * 1.7 });
  if (!cx && !cy) return { x: ox, y: oy, items, lift: 1 }; // the car starts on an empty plot
  if (kind < 0.3) box(0, 0, 9 + r(), 9 + r(), 2.5 + r() * 5);
  else if (kind < 0.5) { const h = 2 + r() * 3; box(-2.6, 0, 4.4, 9.6, h + 2 + r() * 3); box(2.4, 2.4, 5, 4.8, h); tree(3, -3, 1.2 + r() * 0.5); }
  else if (kind < 0.68) { const h = 2 + r() * 2.5; box(0, -2.7, 9.6, 4.2, h); box(0, 2.7, 9.6, 4.2, h + r() * 3); }
  else if (kind < 0.92) for (let i = 0, n = 4 + Math.floor(r() * 4); i < n; i++) { const a = (i / n) * TAU + r(), d = 1.8 + r() * 2.8; tree(Math.cos(a) * d, Math.sin(a) * d, 0.9 + r() * 0.8); }
  return { x: ox, y: oy, items, lift: 1 };
}

const loadImage = (src) => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error(`Could not load ${src}`));
  image.src = src;
});

/** The picture of the car cut in two levels: whole body, and the cabin that rises above it. */
function carLayers(image) {
  const cabin = document.createElement('canvas');
  cabin.width = image.width; cabin.height = image.height;
  const g = cabin.getContext('2d');
  g.filter = 'blur(3px)';
  g.beginPath();
  g.moveTo(262, 352); g.quadraticCurveTo(431, 268, 600, 352);
  g.lineTo(604, 640); g.lineTo(574, 960); g.quadraticCurveTo(431, 1000, 288, 960); g.lineTo(258, 640);
  g.closePath(); g.fill();
  g.filter = 'none';
  g.globalCompositeOperation = 'source-in';
  g.drawImage(image, 0, 0);

  const shade = document.createElement('canvas');
  shade.width = image.width / 4 + 40; shade.height = image.height / 4 + 40;
  const s = shade.getContext('2d');
  s.filter = 'brightness(0) blur(5px)';
  s.drawImage(image, 20, 20, image.width / 4, image.height / 4);
  // sides of the cabin: its outline in dark glass
  const side = document.createElement('canvas');
  side.width = image.width; side.height = image.height;
  const d = side.getContext('2d');
  d.drawImage(cabin, 0, 0);
  d.globalCompositeOperation = 'source-in';
  d.fillStyle = '#26302f';
  d.fillRect(0, 0, side.width, side.height);

  // headlamps, 20 px per metre; the car is at (160, 340)
  const beams = document.createElement('canvas');
  beams.width = 320; beams.height = 340;
  const b = beams.getContext('2d');
  b.filter = 'blur(9px)';
  b.globalCompositeOperation = 'lighter';
  for (const lamp of [145, 175]) {
    const light = b.createRadialGradient(lamp, 306, 0, lamp, 306, 280);
    light.addColorStop(0, 'rgba(214, 236, 232, 0.5)'); light.addColorStop(0.3, 'rgba(214, 236, 232, 0.2)'); light.addColorStop(1, 'rgba(214, 236, 232, 0)');
    b.fillStyle = light;
    b.beginPath(); b.moveTo(lamp, 312); b.arc(lamp, 306, 280, -Math.PI / 2 - 0.27, -Math.PI / 2 + 0.27); b.closePath(); b.fill();
  }
  return { body: image, cabin, side, shade, beams };
}

export async function createScene(canvas, { reducedMotion = false } = {}) {
  const layers = carLayers(await loadImage(new URL('../images/auto.png', import.meta.url).href));
  const g = canvas.getContext('2d', { alpha: false });
  const cells = new Map();
  const target = { speed: 0, heading: 0, view: 0 };
  const now = { speed: 0, heading: 0.62, x: 0, y: 0, view: 0, leadX: 0, leadY: 0, panX: 0, panY: 0, brake: 0, scale: 40 };
  const pointer = { x: 0, y: 0 }, inset = { left: 0, bottom: 0 };
  let track = [], width = 0, height = 0, ratio = 1, raf = 0, last = 0, dirty = true, parked = true;
  target.heading = now.heading;

  const fit = () => {
    width = canvas.clientWidth; height = canvas.clientHeight;
    ratio = Math.min(devicePixelRatio, 1.75);
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    dirty = true;
  };

  const cellAt = (cx, cy) => {
    const key = `${cx},${cy}`;
    if (!cells.has(key)) cells.set(key, buildCell(cx, cy));
    return cells.get(key);
  };

  /** How much of a cell stands: 0 on the path of the car or beside it, 1 elsewhere. */
  const clearance = (cell) => {
    const dx = cell.x - now.x, dy = cell.y - now.y;
    const ahead = dx * Math.sin(now.heading) - dy * Math.cos(now.heading);
    const aside = Math.abs(dx * Math.cos(now.heading) + dy * Math.sin(now.heading));
    const reach = 9 + now.speed * 0.2;
    const path = Math.max(smooth((aside - 8) / 4), smooth((ahead - reach) / 7), smooth((-ahead - 10) / 6));
    const corridor = 1 - (1 - path) * smooth(now.speed / 8); // a parked car needs only its own plot
    return Math.min(corridor, smooth((Math.hypot(dx, dy) - 8.5) / 4));
  };

  const draw = () => {
    const s = now.scale;
    const midX = (width + inset.left) / 2, midY = (height - inset.bottom) / 2;
    const viewX = now.x + now.leadX + now.panX, viewY = now.y + now.leadY + now.panY; // centre of the view
    const camX = viewX, camY = viewY + 2.5; // the lens sits a little lower, so the walls that face the viewer show
    const px = (x) => midX + (x - viewX) * s, py = (y) => midY + (y - viewY) * s;
    const lens = (h) => CAMERA / (CAMERA - h);
    const up = (x, y, h) => { const k = lens(h); return [px(camX + (x - camX) * k), py(camY + (y - camY) * k)]; };

    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.fillStyle = C.ground;
    g.fillRect(0, 0, width, height);

    const x0 = viewX - midX / s, y0 = viewY - midY / s;
    const x1 = x0 + width / s, y1 = y0 + height / s, margin = 8;
    const seen = [];
    for (let cy = Math.floor((y0 - margin) / CELL); cy <= Math.ceil((y1 + margin) / CELL); cy++) {
      for (let cx = Math.floor((x0 - margin) / CELL); cx <= Math.ceil((x1 + margin) / CELL); cx++) seen.push(cellAt(cx, cy));
    }

    // streets
    g.strokeStyle = C.street;
    g.lineWidth = Math.max(1, 0.09 * s);
    g.setLineDash([1.5 * s, 1.5 * s]);
    g.beginPath();
    for (let x = (Math.floor(x0 / CELL) + 0.5) * CELL; x < x1 + CELL; x += CELL) { const top = Math.floor(y0 / 3) * 3; g.moveTo(px(x), py(top)); g.lineTo(px(x), py(y1)); }
    for (let y = (Math.floor(y0 / CELL) + 0.5) * CELL; y < y1 + CELL; y += CELL) { const start = Math.floor(x0 / 3) * 3; g.moveTo(px(start), py(y)); g.lineTo(px(x1), py(y)); }
    g.stroke();
    g.setLineDash([]);

    const items = seen.flatMap((cell) => cell.items.map((item) => ({ item, h: item.h * cell.lift, lift: cell.lift })));

    // footprints, always there: they tell where a sunken block will rise again
    g.fillStyle = C.print;
    g.beginPath();
    for (const { item } of items) {
      if (item.box) g.rect(px(item.x - item.w / 2), py(item.y - item.d / 2), item.w * s, item.d * s);
      else { g.moveTo(px(item.x) + item.size * s, py(item.y)); g.arc(px(item.x), py(item.y), item.size * s, 0, TAU); }
    }
    g.fill();

    // the way already driven
    g.lineCap = 'butt';
    g.lineWidth = Math.max(2, 0.16 * s);
    const path = [[now.x, now.y], ...track];
    for (let i = 0; i < path.length - 1; i++) {
      g.strokeStyle = `rgba(${C.track}, ${0.75 * (1 - i / 90)})`;
      g.beginPath(); g.moveTo(px(path[i][0]), py(path[i][1])); g.lineTo(px(path[i + 1][0]), py(path[i + 1][1])); g.stroke();
    }

    // shade, all in one shape so overlaps do not get darker
    g.fillStyle = C.shade;
    g.beginPath();
    for (const { item, h } of items) {
      if (h < 0.05) continue;
      const dx = SUN.x * h, dy = SUN.y * h;
      if (item.box) {
        const l = item.x - item.w / 2, r = l + item.w, t = item.y - item.d / 2, b = t + item.d;
        [[l, t], [r, t], [r + dx, t + dy], [r + dx, b + dy], [l + dx, b + dy], [l, b]].forEach(([x, y], i) => (i ? g.lineTo(px(x), py(y)) : g.moveTo(px(x), py(y))));
        g.closePath();
      } else { const x = px(item.x + dx * 0.7), y = py(item.y + dy * 0.7); g.moveTo(x + item.size * s, y); g.arc(x, y, item.size * s, 0, TAU); }
    }
    g.fill();

    drawBeams(px(now.x), py(now.y), s);

    // volumes: the ones nearer the camera axis cover the ones behind them
    items.sort((a, b) => Math.hypot(b.item.x - camX, b.item.y - camY) - Math.hypot(a.item.x - camX, a.item.y - camY));
    for (const { item, h, lift } of items) {
      if (h < 0.05) continue;
      if (item.box) drawBox(item, h, lift, px, py, up, s, camX, camY);
      else drawTree(item, h, up, s);
    }
    drawCar(px(now.x), py(now.y), s, camX, camY);
  };

  const quad = (points, fill) => {
    g.fillStyle = fill;
    g.beginPath();
    points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.fill();
  };

  const drawBox = (b, h, lift, px, py, up, s, camX, camY) => {
    const l = b.x - b.w / 2, r = l + b.w, t = b.y - b.d / 2, d = t + b.d;
    const base = [[l, t], [r, t], [r, d], [l, d]], roof = base.map(([x, y]) => up(x, y, h));
    const normals = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    normals.forEach(([nx, ny], i) => {
      const j = (i + 1) % 4;
      if (nx * (camX - (nx > 0 ? r : l)) + ny * (camY - (ny > 0 ? d : t)) <= 0) return; // facing away
      quad([[px(base[i][0]), py(base[i][1])], [px(base[j][0]), py(base[j][1])], roof[j], roof[i]], wallTone(nx, ny));
    });
    quad(roof, C.print);
    g.globalAlpha = smooth(lift * 1.6);
    quad(roof, b.tone);
    // parapet
    const e = 0.45 * s;
    g.strokeStyle = C.rim;
    g.lineWidth = 1;
    g.strokeRect(roof[0][0] + e, roof[0][1] + e, roof[2][0] - roof[0][0] - e * 2, roof[2][1] - roof[0][1] - e * 2);
    g.globalAlpha = 1;
  };

  const drawTree = (tree, h, up, s) => {
    C.tree.forEach((tone, i) => {
      const [x, y] = up(tree.x, tree.y, h * (0.45 + i * 0.27));
      g.fillStyle = tone;
      g.beginPath(); g.arc(x, y, tree.size * s * (1 - i * 0.27), 0, TAU); g.fill();
    });
  };

  const drawBeams = (x, y, s) => {
    g.save();
    g.translate(x, y); g.rotate(now.heading); g.scale(s / 20, s / 20);
    g.globalCompositeOperation = 'lighter';
    g.drawImage(layers.beams, -160, -340);
    g.restore();
  };

  const drawCar = (x, y, s, camX, camY) => {
    const k = (CAR.length * s) / (CAR.bottom - CAR.top), cy = (CAR.top + CAR.bottom) / 2;
    const at = (layer, dx, dy, grow = 1) => {
      g.save();
      g.translate(x + dx, y + dy); g.rotate(now.heading); g.scale(k * grow, k * grow);
      g.drawImage(layer, -CAR.middle, -cy);
      g.restore();
    };
    g.save();
    g.globalAlpha = 0.62;
    g.translate(x + SUN.x * 0.75 * s, y + SUN.y * 0.75 * s); g.rotate(now.heading); g.scale(k * 4, k * 4);
    g.drawImage(layers.shade, -CAR.middle / 4 - 20, -cy / 4 - 20);
    g.restore();

    if (now.brake > 0.01) {
      g.save();
      g.translate(x, y); g.rotate(now.heading);
      g.globalCompositeOperation = 'lighter';
      for (const side of [-0.78, 0.78]) {
        const glow = g.createRadialGradient(side * s, 2.25 * s, 0, side * s, 2.25 * s, 1.5 * s);
        glow.addColorStop(0, `rgba(255, 70, 50, ${0.75 * now.brake})`); glow.addColorStop(1, 'rgba(255, 70, 50, 0)');
        g.fillStyle = glow;
        g.fillRect((side - 1.5) * s, 0.7 * s, 3 * s, 3.2 * s);
      }
      g.restore();
    }

    at(layers.body, 0, 0);
    // the cabin rises above the body and leans away from the camera like everything else
    const slices = 8, rise = 1.1, dx = clamp(now.x - camX, -4, 4), dy = clamp(now.y - camY, -4, 4);
    for (let i = 1; i <= slices; i++) {
      const lens = CAMERA / (CAMERA - (rise * i) / slices) - 1;
      at(i < slices ? layers.side : layers.cabin, dx * lens * s, dy * lens * s, 1 + lens * 0.4);
    }
  };

  const step = (dt) => {
    const zoom = clamp(Math.min(width, height * 1.5) / 1240, 0.62, 1.25);
    const scale = (target.view ? 34 - now.speed * 0.1 : 37) * zoom;
    const lead = target.view ? now.speed * 0.05 : 0;
    if (reducedMotion) {
      Object.assign(now, { heading: target.heading, scale, speed: 0 });
      for (const cell of cells.values()) cell.lift = clearance(cell) > 0.5 ? 1 : 0;
      return false;
    }
    now.brake = damp(now.brake, now.speed - target.speed > 0.6 ? 1 : 0, 7, dt);
    now.speed = damp(now.speed, target.speed, 1.2, dt);
    now.heading = damp(now.heading, target.heading, 2, dt);
    now.scale = damp(now.scale, scale, 1.8, dt);
    now.leadX = damp(now.leadX, Math.sin(now.heading) * lead, 1.4, dt);
    now.leadY = damp(now.leadY, -Math.cos(now.heading) * lead, 1.4, dt);
    // the whole view drifts with the pointer; higher things drift a little more
    now.panX = damp(now.panX, pointer.x * SWAY.x, 2.5, dt);
    now.panY = damp(now.panY, pointer.y * SWAY.y, 2.5, dt);

    const metres = (now.speed / 3.6) * dt;
    now.x += Math.sin(now.heading) * metres;
    now.y -= Math.cos(now.heading) * metres;
    const [tx, ty] = track[0] || [Infinity, 0];
    if (metres && Math.hypot(now.x - tx, now.y - ty) > 1) { track.unshift([now.x, now.y]); track.length = Math.min(track.length, 90); }

    let settling = false;
    for (const [key, cell] of cells) {
      if (Math.hypot(cell.x - now.x, cell.y - now.y) > 140) { cells.delete(key); continue; }
      const goalLift = clearance(cell), before = cell.lift;
      cell.lift = damp(cell.lift, goalLift, goalLift < cell.lift ? 7 : 2.2, dt);
      settling ||= Math.abs(cell.lift - before) > 1e-4;
    }
    return settling || now.speed > 0.01 || now.brake > 0.01 || Math.abs(now.heading - target.heading) > 1e-3
      || Math.abs(now.scale - scale) > 0.01 || Math.abs(now.leadX) + Math.abs(now.leadY) > 0.01 && !!target.view && target.speed === 0
      || Math.abs(now.panX - pointer.x * SWAY.x) + Math.abs(now.panY - pointer.y * SWAY.y) > 0.01;
  };

  const tick = (t) => {
    raf = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (t - last) / 1000);
    last = t;
    if (step(dt) || dirty) { dirty = false; draw(); }
  };

  const sway = (e) => { if (e.pointerType === 'mouse') { pointer.x = e.clientX / innerWidth * 2 - 1; pointer.y = e.clientY / innerHeight * 2 - 1; } };
  if (!reducedMotion) addEventListener('pointermove', sway, { passive: true });
  const observer = new ResizeObserver(fit);
  observer.observe(canvas);
  fit();
  now.scale = 37 * clamp(Math.min(width, height * 1.5) / 1240, 0.62, 1.25);
  draw(); // creates the cells in view
  for (const cell of cells.values()) cell.lift = clearance(cell);
  draw();
  raf = requestAnimationFrame(tick);

  const turnTo = (radians) => { target.heading += ((radians - target.heading) % TAU + TAU * 1.5) % TAU - Math.PI; }; // the short way round
  return {
    /** speed in km/h, heading in degrees clockwise from north */
    drive({ speed, heading }) {
      parked = false;
      target.speed = speed;
      turnTo(heading * Math.PI / 180);
      dirty = true;
    },
    /** false: close view of the parked car, for the sign in screen */
    follow(on) {
      target.view = on ? 1 : 0;
      if (!on) { target.speed = 0; if (!parked) turnTo(0.62); track = []; }
      dirty = true;
    },
    /** Pixels covered by the interface on the left and at the bottom */
    clear(left, bottom) { Object.assign(inset, { left, bottom }); dirty = true; },
    stop() { cancelAnimationFrame(raf); observer.disconnect(); removeEventListener('pointermove', sway); },
  };
}
