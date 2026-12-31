'use strict';

/* Dhaka Traffic Chaos
   A dependency-free canvas driving game. The game logic below is kept
   separate from the DOM/canvas code so it can be unit-tested in Node. */

var ROAD = {
  width: 420,
  height: 640,
  left: 54,
  right: 366,
  lanes: [106, 210, 314]
};

var VEHICLE_TYPES = {
  rickshaw: { w: 40, h: 62, minSpeed: 10, maxSpeed: 16, weight: 0.34 },
  cng:      { w: 42, h: 68, minSpeed: 20, maxSpeed: 30, weight: 0.26 },
  car:      { w: 46, h: 78, minSpeed: 34, maxSpeed: 54, weight: 0.26 },
  bus:      { w: 62, h: 132, minSpeed: 26, maxSpeed: 36, weight: 0.14 }
};

var HONK_COOLDOWN = 0.9;      // seconds
var COMBO_WINDOW = 4;         // seconds to keep a combo alive
var NEAR_MISS_GAP = 30;       // max edge-to-edge gap (px) that still counts

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function comboMultiplier(combo) {
  return Math.min(5, 1 + combo * 0.5);
}

function rectsOverlap(a, b, shrink) {
  var s = shrink || 0;
  return Math.abs(a.x - b.x) < (a.w + b.w) / 2 - s &&
         Math.abs(a.y - b.y) < (a.h + b.h) / 2 - s;
}

/* Edge-to-edge horizontal gap between player and a vehicle.
   Negative means their x-ranges overlap. */
function lateralGap(player, vehicle) {
  return Math.abs(player.x - vehicle.x) - (player.w + vehicle.w) / 2;
}

function isNearMiss(player, vehicle) {
  var gap = lateralGap(player, vehicle);
  return gap >= -4 && gap <= NEAR_MISS_GAP;
}

function pickVehicleType(rng) {
  var roll = rng();
  var acc = 0;
  var names = Object.keys(VEHICLE_TYPES);
  for (var i = 0; i < names.length; i++) {
    acc += VEHICLE_TYPES[names[i]].weight;
    if (roll < acc) return names[i];
  }
  return 'car';
}

function createVehicle(type, lane, rng) {
  var spec = VEHICLE_TYPES[type];
  var speed = spec.minSpeed + rng() * (spec.maxSpeed - spec.minSpeed);
  return {
    type: type,
    x: ROAD.lanes[lane],
    y: -spec.h / 2 - 10,
    w: spec.w,
    h: spec.h,
    speed: speed,
    baseSpeed: speed,
    targetX: ROAD.lanes[lane],
    driftTimer: 0.6 + rng() * 1.6,
    stopTimer: 1.5 + rng() * 3,
    stoppedFor: 0,
    counted: false,
    honked: 0,
    variant: Math.floor(rng() * 4),
    wobble: rng() * Math.PI * 2
  };
}

function createState() {
  return {
    status: 'ready', // ready | playing | paused | over
    time: 0,
    distance: 0,     // metres
    score: 0,
    speed: 0,        // km/h
    player: { x: ROAD.lanes[1], y: 522, w: 46, h: 78 },
    vehicles: [],
    floats: [],
    combo: 0,
    comboTimer: 0,
    bestCombo: 0,
    nearMisses: 0,
    honkCooldown: 0,
    honkPulse: 0,
    spawnTimer: 0.7,
    roadOffset: 0,
    crashType: null
  };
}

function difficulty(state) {
  return 1 + Math.floor(state.time / 25);
}

function spawnInterval(state, rng) {
  var base = Math.max(0.52, 1.3 - state.time * 0.009);
  return base * (0.75 + rng() * 0.6);
}

/* Try to add one vehicle. Returns the vehicle, or null if every lane is
   blocked near the top (so traffic never forms an impossible wall). */
function spawnVehicle(state, rng) {
  rng = rng || Math.random;
  var nearTop = state.vehicles.filter(function (v) { return v.y < 130; });
  if (nearTop.length >= 2) return null;

  var freeLanes = [0, 1, 2].filter(function (lane) {
    return !nearTop.some(function (v) {
      return Math.abs(v.x - ROAD.lanes[lane]) < 70;
    });
  });
  if (!freeLanes.length) return null;

  var lane = freeLanes[Math.floor(rng() * freeLanes.length)];
  var vehicle = createVehicle(pickVehicleType(rng), lane, rng);
  state.vehicles.push(vehicle);
  return vehicle;
}

function honk(state) {
  if (state.honkCooldown > 0 || state.status !== 'playing') return false;
  state.honkCooldown = HONK_COOLDOWN;
  state.honkPulse = 0.45;
  state.vehicles.forEach(function (v) {
    if (v.type !== 'rickshaw') return;
    var ahead = state.player.y - v.y;
    if (ahead > 0 && ahead < 210 && Math.abs(v.x - state.player.x) < 130) {
      // Aim for a spot with real clearance from the player, on the side
      // the rickshaw is already on if that side has room.
      var minX = ROAD.left + v.w / 2;
      var maxX = ROAD.right - v.w / 2;
      var leftTarget = clamp(state.player.x - 88, minX, maxX);
      var rightTarget = clamp(state.player.x + 88, minX, maxX);
      var target = v.x >= state.player.x ? rightTarget : leftTarget;
      if (Math.abs(target - state.player.x) < 58) {
        target = target === rightTarget ? leftTarget : rightTarget;
      }
      v.targetX = target;
      v.honked = 0.8;
    }
  });
  return true;
}

function addFloat(state, x, y, text, colour) {
  state.floats.push({ x: x, y: y, text: text, colour: colour || '#f4f1e8', life: 1.1 });
}

/* Advance the game by dt seconds. input: {left,right,up,down,honk}.
   Returns an array of event names ('honk', 'nearMiss', 'crash') so the
   UI layer can play sounds without the logic knowing about audio. */
function updateState(state, dt, input, rng) {
  var events = [];
  if (state.status !== 'playing' || dt <= 0) return events;
  rng = rng || Math.random;
  input = input || {};

  state.time += dt;

  // --- Player speed: accelerate, brake, or settle back to a cruise. ---
  if (input.up) state.speed += 52 * dt;
  else if (input.down) state.speed -= 85 * dt;
  else state.speed += clamp(68 - state.speed, -26 * dt, 26 * dt);
  state.speed = clamp(state.speed, 34, 118);

  var steer = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  state.player.x = clamp(
    state.player.x + steer * 285 * dt,
    ROAD.left + state.player.w / 2,
    ROAD.right - state.player.w / 2
  );

  state.distance += (state.speed / 3.6) * dt;
  state.score += state.speed * dt * 0.14 * comboMultiplier(state.combo);
  state.roadOffset = (state.roadOffset + state.speed * 3.4 * dt) % 72;

  if (input.honk && honk(state)) events.push('honk');
  state.honkCooldown = Math.max(0, state.honkCooldown - dt);
  state.honkPulse = Math.max(0, state.honkPulse - dt);

  if (state.combo > 0) {
    state.comboTimer -= dt;
    if (state.comboTimer <= 0) state.combo = 0;
  }

  // --- Spawning ---
  state.spawnTimer -= dt;
  if (state.spawnTimer <= 0) {
    if (spawnVehicle(state, rng)) {
      state.spawnTimer = spawnInterval(state, rng);
    } else {
      state.spawnTimer = 0.25;
    }
  }

  // --- Traffic behaviour ---
  var level = difficulty(state);
  for (var i = state.vehicles.length - 1; i >= 0; i--) {
    var v = state.vehicles[i];
    v.wobble += dt * 6;
    v.honked = Math.max(0, v.honked - dt);

    if (v.type === 'rickshaw') {
      // Drifts between lanes; a honk overrides the drift target.
      v.driftTimer -= dt;
      if (v.driftTimer <= 0 && v.honked <= 0) {
        v.driftTimer = Math.max(0.7, 2.2 - level * 0.18) * (0.6 + rng() * 0.9);
        if (rng() < 0.55) {
          var lane = ROAD.lanes[Math.floor(rng() * ROAD.lanes.length)];
          v.targetX = clamp(lane + (rng() * 36 - 18),
            ROAD.left + v.w / 2, ROAD.right - v.w / 2);
        }
      }
      var dx = v.targetX - v.x;
      v.x += clamp(dx, -1, 1) * Math.min(Math.abs(dx), (v.honked > 0 ? 150 : 46) * dt);
    } else if (v.type === 'cng') {
      // Randomly stops dead, then pulls away again.
      if (v.stoppedFor > 0) {
        v.stoppedFor -= dt;
        v.speed = Math.max(0, v.speed - 60 * dt);
        if (v.stoppedFor <= 0) v.stopTimer = 2 + rng() * 3.5;
      } else {
        v.speed = Math.min(v.baseSpeed, v.speed + 26 * dt);
        v.stopTimer -= dt;
        if (v.stopTimer <= 0 && v.y > 40 && v.y < ROAD.height - 160) {
          v.stoppedFor = 0.9 + rng() * 1.4;
        }
      }
    }

    // Relative motion: traffic slower than you comes towards you.
    var relative = (state.speed - v.speed) * 3.4;
    v.y += relative * dt;

    if (v.y - v.h / 2 > ROAD.height + 30 || v.y + v.h / 2 < -160) {
      state.vehicles.splice(i, 1);
      continue;
    }

    // --- Collision (hitboxes shrunk a little, to be fair) ---
    if (rectsOverlap(state.player, v, 9)) {
      state.status = 'over';
      state.crashType = v.type;
      events.push('crash');
      return events;
    }

    // --- Near miss: it has just slipped past your nose, close. ---
    if (!v.counted && v.y - v.h / 2 > state.player.y - state.player.h / 2) {
      v.counted = true;
      if (isNearMiss(state.player, v)) {
        state.combo += 1;
        state.comboTimer = COMBO_WINDOW;
        state.bestCombo = Math.max(state.bestCombo, state.combo);
        state.nearMisses += 1;
        var bonus = Math.round(60 * comboMultiplier(state.combo));
        state.score += bonus;
        addFloat(state, state.player.x, state.player.y - 58,
          'Near miss +' + bonus, '#e0a11c');
        if (state.combo >= 2) {
          addFloat(state, state.player.x, state.player.y - 82,
            'Combo x' + comboMultiplier(state.combo).toFixed(1), '#f4f1e8');
        }
        events.push('nearMiss');
      }
    }
  }

  // --- Floating text ---
  for (var j = state.floats.length - 1; j >= 0; j--) {
    var f = state.floats[j];
    f.y -= 42 * dt;
    f.life -= dt;
    if (f.life <= 0) state.floats.splice(j, 1);
  }

  return events;
}

/* ================= Browser layer ================= */

function initGame() {
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');

  var els = {
    score: document.getElementById('hud-score'),
    combo: document.getElementById('hud-combo'),
    comboWrap: document.getElementById('hud-combo-wrap'),
    distance: document.getElementById('hud-distance'),
    speed: document.getElementById('hud-speed'),
    start: document.getElementById('overlay-start'),
    pause: document.getElementById('overlay-pause'),
    over: document.getElementById('overlay-over'),
    startBest: document.getElementById('start-best'),
    overTitle: document.getElementById('over-title'),
    overScore: document.getElementById('over-score'),
    overBest: document.getElementById('over-best'),
    overDistance: document.getElementById('over-distance'),
    overNear: document.getElementById('over-near'),
    overRecord: document.getElementById('over-record'),
    honkCooldown: document.getElementById('honk-cooldown'),
    mute: document.getElementById('btn-mute')
  };

  var BEST_KEY = 'dhaka-traffic-chaos-best';
  var MUTE_KEY = 'dhaka-traffic-chaos-muted';

  function loadBest() {
    try { return parseInt(window.localStorage.getItem(BEST_KEY), 10) || 0; }
    catch (e) { return 0; }
  }
  function saveBest(value) {
    try { window.localStorage.setItem(BEST_KEY, String(value)); } catch (e) { /* private mode */ }
  }

  var best = loadBest();
  var muted = false;
  try { muted = window.localStorage.getItem(MUTE_KEY) === '1'; } catch (e) { /* ignore */ }

  var state = createState();
  var input = { left: false, right: false, up: false, down: false, honk: false };

  /* ---------- Sound (WebAudio, no files) ---------- */
  var audioCtx = null;
  function ensureAudio() {
    if (audioCtx || muted) return;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  function tone(freq, dur, type, gain, when) {
    if (!audioCtx || muted) return;
    var t = audioCtx.currentTime + (when || 0);
    var osc = audioCtx.createOscillator();
    var g = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + dur);
  }
  function playHonk() {
    ensureAudio();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    tone(370, 0.22, 'square', 0.05);
    tone(466, 0.22, 'square', 0.04);
  }
  function playNearMiss() { tone(880, 0.09, 'sine', 0.035); tone(1174, 0.12, 'sine', 0.03, 0.06); }
  function playCrash() {
    if (!audioCtx || muted) return;
    var t = audioCtx.currentTime;
    var osc = audioCtx.createOscillator();
    var g = audioCtx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(160, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.45);
    g.gain.setValueAtTime(0.09, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    osc.connect(g).connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + 0.45);
  }

  function updateMuteButton() {
    els.mute.setAttribute('aria-pressed', String(muted));
    els.mute.innerHTML = muted ? '&#9834;&#10005;' : '&#9834;';
    els.mute.style.opacity = muted ? '0.45' : '1';
  }
  updateMuteButton();

  /* ---------- Flow ---------- */
  function show(el, visible) { el.classList.toggle('hidden', !visible); }

  function refreshStartBest() {
    els.startBest.textContent = best > 0 ? 'Best score so far: ' + best.toLocaleString() : '';
  }
  refreshStartBest();

  function startGame() {
    ensureAudio();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    state = createState();
    state.status = 'playing';
    state.speed = 58;
    show(els.start, false);
    show(els.pause, false);
    show(els.over, false);
  }

  function togglePause() {
    if (state.status === 'playing') {
      state.status = 'paused';
      show(els.pause, true);
    } else if (state.status === 'paused') {
      state.status = 'playing';
      show(els.pause, false);
    }
  }

  var CRASH_TITLES = {
    rickshaw: 'A rickshaw. Of course.',
    cng: 'The CNG stopped. You didn\u2019t.',
    bus: 'That was a bus.',
    car: 'Metal met metal.'
  };

  function gameOver() {
    var finalScore = Math.floor(state.score);
    var isRecord = finalScore > best;
    if (isRecord) { best = finalScore; saveBest(best); }
    els.overTitle.textContent = CRASH_TITLES[state.crashType] || 'Crash.';
    els.overScore.textContent = finalScore.toLocaleString();
    els.overBest.textContent = best.toLocaleString();
    els.overDistance.textContent = formatDistance(state.distance);
    els.overNear.textContent = String(state.nearMisses);
    els.overRecord.textContent = isRecord && finalScore > 0
      ? 'New best score.'
      : 'Best combo: x' + comboMultiplier(state.bestCombo).toFixed(1);
    refreshStartBest();
    show(els.over, true);
  }

  function formatDistance(metres) {
    if (metres < 1000) return Math.floor(metres) + ' m';
    return (metres / 1000).toFixed(2) + ' km';
  }

  /* ---------- Input ---------- */
  var KEYMAP = {
    ArrowLeft: 'left', KeyA: 'left',
    ArrowRight: 'right', KeyD: 'right',
    ArrowUp: 'up', KeyW: 'up',
    ArrowDown: 'down', KeyS: 'down'
  };

  document.addEventListener('keydown', function (e) {
    if (KEYMAP[e.code]) {
      input[KEYMAP[e.code]] = true;
      e.preventDefault();
    } else if (e.code === 'Space') {
      if (!e.repeat) {
        if (state.status === 'ready' || state.status === 'over') startGame();
        else input.honk = true;
      }
      e.preventDefault();
    } else if (e.code === 'Enter') {
      if (state.status === 'ready' || state.status === 'over') startGame();
    } else if (e.code === 'KeyP' || e.code === 'Escape') {
      togglePause();
    } else if (e.code === 'KeyM') {
      toggleMute();
    }
  });
  document.addEventListener('keyup', function (e) {
    if (KEYMAP[e.code]) input[KEYMAP[e.code]] = false;
  });

  function bindHold(id, key) {
    var btn = document.getElementById(id);
    function on(e) { e.preventDefault(); input[key] = true; btn.classList.add('held'); }
    function off() { input[key] = false; btn.classList.remove('held'); }
    btn.addEventListener('pointerdown', on);
    btn.addEventListener('pointerup', off);
    btn.addEventListener('pointerleave', off);
    btn.addEventListener('pointercancel', off);
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }
  bindHold('btn-left', 'left');
  bindHold('btn-right', 'right');

  document.getElementById('btn-honk').addEventListener('pointerdown', function (e) {
    e.preventDefault();
    if (state.status === 'playing') input.honk = true;
  });
  document.getElementById('btn-start').addEventListener('click', startGame);
  document.getElementById('btn-restart').addEventListener('click', startGame);
  document.getElementById('btn-restart-pause').addEventListener('click', startGame);
  document.getElementById('btn-resume').addEventListener('click', togglePause);
  document.getElementById('btn-pause').addEventListener('click', function () {
    if (state.status === 'playing' || state.status === 'paused') togglePause();
  });

  function toggleMute() {
    muted = !muted;
    try { window.localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (e) { /* ignore */ }
    updateMuteButton();
  }
  els.mute.addEventListener('click', toggleMute);

  /* Swipe to steer, tap to honk. */
  var touch = null;
  canvas.addEventListener('pointerdown', function (e) {
    touch = { x: e.clientX, y: e.clientY, t: Date.now(), moved: 0 };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!touch || state.status !== 'playing') return;
    var scale = ROAD.width / canvas.getBoundingClientRect().width;
    var dx = (e.clientX - touch.x) * scale;
    var dy = (e.clientY - touch.y) * scale;
    touch.moved += Math.abs(dx);
    state.player.x = clamp(state.player.x + dx,
      ROAD.left + state.player.w / 2, ROAD.right - state.player.w / 2);
    if (dy < -14) input.up = true; else if (dy > 14) input.down = true;
    else { input.up = false; input.down = false; }
    touch.x = e.clientX;
  });
  function endTouch() {
    if (!touch) return;
    if (Date.now() - touch.t < 220 && touch.moved < 8 && state.status === 'playing') {
      input.honk = true;
    }
    input.up = false;
    input.down = false;
    touch = null;
  }
  canvas.addEventListener('pointerup', endTouch);
  canvas.addEventListener('pointercancel', endTouch);

  document.addEventListener('visibilitychange', function () {
    if (document.hidden && state.status === 'playing') togglePause();
  });

  /* ---------- Drawing ---------- */
  function roundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawRoad() {
    // Pavement
    ctx.fillStyle = '#43463f';
    ctx.fillRect(0, 0, ROAD.width, ROAD.height);
    ctx.fillStyle = 'rgba(255,255,255,0.045)';
    var slab = 46;
    var slabOffset = state.roadOffset % slab;
    for (var y = -slab + slabOffset; y < ROAD.height; y += slab) {
      ctx.fillRect(0, y, ROAD.left - 8, 2);
      ctx.fillRect(ROAD.right + 8, y, ROAD.width - ROAD.right - 8, 2);
    }
    // A few shuttered shopfronts sliding by
    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    for (var i = 0; i < 5; i++) {
      var sy = ((i * 173 + state.roadOffset * 2.2) % (ROAD.height + 120)) - 60;
      ctx.fillRect(4, sy, 30, 64);
      ctx.fillRect(ROAD.width - 34, sy + 84 > ROAD.height ? sy - 300 : sy + 84, 30, 64);
    }

    // Kerbs: alternating amber / charcoal blocks
    var block = 24;
    var kerbOffset = state.roadOffset % (block * 2);
    for (var ky = -block * 2 + kerbOffset, n = 0; ky < ROAD.height; ky += block, n++) {
      ctx.fillStyle = n % 2 ? '#2b2d2f' : '#c99a1e';
      ctx.fillRect(ROAD.left - 8, ky, 8, block);
      ctx.fillRect(ROAD.right, ky, 8, block);
    }

    // Asphalt
    ctx.fillStyle = '#2b2d2f';
    ctx.fillRect(ROAD.left, 0, ROAD.right - ROAD.left, ROAD.height);
    ctx.fillStyle = 'rgba(255,255,255,0.03)';
    ctx.fillRect(ROAD.left + 30, 0, 60, ROAD.height);
    ctx.fillRect(ROAD.right - 110, 0, 70, ROAD.height);

    // Edge lines
    ctx.fillStyle = 'rgba(244,241,232,0.55)';
    ctx.fillRect(ROAD.left + 4, 0, 3, ROAD.height);
    ctx.fillRect(ROAD.right - 7, 0, 3, ROAD.height);

    // Lane dashes
    ctx.fillStyle = 'rgba(244,241,232,0.5)';
    var dashH = 34, gap = 38;
    var dashOffset = state.roadOffset % (dashH + gap);
    [158, 262].forEach(function (x) {
      for (var dy = -dashH - gap + dashOffset; dy < ROAD.height; dy += dashH + gap) {
        ctx.fillRect(x - 2, dy, 4, dashH);
      }
    });
  }

  function shadow(v) {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    roundRect(v.x - v.w / 2 + 3, v.y - v.h / 2 + 5, v.w, v.h, 10);
    ctx.fill();
  }

  function wheels(v, inset, wy, ww, wh) {
    ctx.fillStyle = '#141515';
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (corner) {
      var x = v.x + corner[0] * (v.w / 2 - inset) - ww / 2;
      var y = v.y + corner[1] * wy - wh / 2;
      roundRect(x, y, ww, wh, 3);
      ctx.fill();
    });
  }

  var CAR_COLOURS = ['#7d8478', '#5d7183', '#9a8f7a', '#6e5a63'];

  function drawCar(v, isPlayer) {
    shadow(v);
    wheels(v, 3, v.h / 2 - 16, 9, 16);
    var body = isPlayer ? '#c8402a' : CAR_COLOURS[v.variant % CAR_COLOURS.length];
    ctx.fillStyle = body;
    roundRect(v.x - v.w / 2, v.y - v.h / 2, v.w, v.h, 11);
    ctx.fill();
    // Bonnet / boot shading
    ctx.fillStyle = 'rgba(0,0,0,0.14)';
    roundRect(v.x - v.w / 2 + 4, v.y - v.h / 2 + 3, v.w - 8, 13, 6);
    ctx.fill();
    roundRect(v.x - v.w / 2 + 4, v.y + v.h / 2 - 14, v.w - 8, 11, 6);
    ctx.fill();
    // Windscreens
    ctx.fillStyle = '#20262b';
    roundRect(v.x - v.w / 2 + 6, v.y - v.h / 2 + 17, v.w - 12, 12, 4);
    ctx.fill();
    roundRect(v.x - v.w / 2 + 6, v.y + v.h / 2 - 29, v.w - 12, 10, 4);
    ctx.fill();
    // Roof
    ctx.fillStyle = isPlayer ? '#f0e7d3' : 'rgba(255,255,255,0.16)';
    roundRect(v.x - v.w / 2 + 6, v.y - 16, v.w - 12, 34, 6);
    ctx.fill();
    // Headlights
    ctx.fillStyle = '#f6d98a';
    ctx.fillRect(v.x - v.w / 2 + 5, v.y - v.h / 2 + 2, 8, 4);
    ctx.fillRect(v.x + v.w / 2 - 13, v.y - v.h / 2 + 2, 8, 4);
    // Tail lights
    ctx.fillStyle = '#7e1d12';
    ctx.fillRect(v.x - v.w / 2 + 5, v.y + v.h / 2 - 5, 8, 3);
    ctx.fillRect(v.x + v.w / 2 - 13, v.y + v.h / 2 - 5, 8, 3);
  }

  function drawBus(v) {
    shadow(v);
    wheels(v, 3, v.h / 2 - 24, 10, 20);
    ctx.fillStyle = '#2e5f8a';
    roundRect(v.x - v.w / 2, v.y - v.h / 2, v.w, v.h, 9);
    ctx.fill();
    // Cream band + roof
    ctx.fillStyle = '#e8e0c8';
    ctx.fillRect(v.x - v.w / 2, v.y - 8, v.w, 16);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    roundRect(v.x - v.w / 2 + 7, v.y - v.h / 2 + 22, v.w - 14, v.h - 44, 6);
    ctx.fill();
    // Windows down both sides
    ctx.fillStyle = '#1d242b';
    for (var i = 0; i < 5; i++) {
      var wy = v.y - v.h / 2 + 20 + i * 21;
      ctx.fillRect(v.x - v.w / 2 + 3, wy, 7, 14);
      ctx.fillRect(v.x + v.w / 2 - 10, wy, 7, 14);
    }
    // Windscreen + destination board
    roundRect(v.x - v.w / 2 + 6, v.y - v.h / 2 + 5, v.w - 12, 12, 3);
    ctx.fill();
    ctx.fillStyle = '#e0a11c';
    ctx.fillRect(v.x - 13, v.y - v.h / 2 + 19, 26, 5);
    ctx.fillStyle = '#f6d98a';
    ctx.fillRect(v.x - v.w / 2 + 6, v.y - v.h / 2 + 2, 9, 4);
    ctx.fillRect(v.x + v.w / 2 - 15, v.y - v.h / 2 + 2, 9, 4);
  }

  function drawCng(v) {
    shadow(v);
    wheels(v, 2, v.h / 2 - 13, 8, 14);
    var stopped = v.stoppedFor > 0;
    // Green body
    ctx.fillStyle = '#177245';
    roundRect(v.x - v.w / 2, v.y - v.h / 2 + 10, v.w, v.h - 10, 10);
    ctx.fill();
    // Yellow stripe
    ctx.fillStyle = '#e0a11c';
    ctx.fillRect(v.x - v.w / 2, v.y + 8, v.w, 6);
    // Black canopy
    ctx.fillStyle = '#1e201e';
    roundRect(v.x - v.w / 2 + 4, v.y - 14, v.w - 8, 34, 9);
    ctx.fill();
    // Windscreen
    ctx.fillStyle = '#2c383f';
    roundRect(v.x - v.w / 2 + 7, v.y - v.h / 2 + 13, v.w - 14, 11, 4);
    ctx.fill();
    // Nose + headlight
    ctx.fillStyle = '#0f5231';
    roundRect(v.x - 11, v.y - v.h / 2, 22, 15, 6);
    ctx.fill();
    ctx.fillStyle = '#f6d98a';
    ctx.beginPath();
    ctx.arc(v.x, v.y - v.h / 2 + 5, 4, 0, Math.PI * 2);
    ctx.fill();
    // Brake light glow when it has stopped on you
    if (stopped) {
      ctx.fillStyle = 'rgba(220,60,40,0.35)';
      ctx.beginPath();
      ctx.arc(v.x, v.y + v.h / 2 + 4, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e5482e';
      ctx.fillRect(v.x - 10, v.y + v.h / 2 - 5, 20, 4);
    }
  }

  function drawRickshaw(v) {
    var sway = Math.sin(v.wobble) * 1.6;
    ctx.save();
    ctx.translate(sway, 0);
    shadow(v);
    // Wheels: one front, two back
    ctx.fillStyle = '#141515';
    [[0, -v.h / 2 + 6], [-v.w / 2 + 3, v.h / 2 - 12], [v.w / 2 - 3, v.h / 2 - 12]]
      .forEach(function (pos) {
        roundRect(v.x + pos[0] - 3, v.y + pos[1] - 8, 6, 16, 3);
        ctx.fill();
      });
    // Painted back panel
    ctx.fillStyle = '#177a7a';
    roundRect(v.x - v.w / 2 + 2, v.y + 8, v.w - 4, v.h / 2 - 8, 6);
    ctx.fill();
    ctx.fillStyle = '#e0a11c';
    for (var i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.arc(v.x - 11 + i * 11, v.y + v.h / 2 - 9, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    // Passenger seat
    ctx.fillStyle = '#8a3324';
    roundRect(v.x - v.w / 2 + 5, v.y + 2, v.w - 10, 13, 4);
    ctx.fill();
    // Hood (folded canopy) over the seat
    ctx.fillStyle = '#e0a11c';
    ctx.beginPath();
    ctx.arc(v.x, v.y + 4, v.w / 2 - 3, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.beginPath();
    ctx.arc(v.x, v.y + 4, v.w / 2 - 9, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    // Driver: shirt + head, pedalling away
    ctx.fillStyle = '#31556e';
    roundRect(v.x - 8, v.y - 20, 16, 17, 6);
    ctx.fill();
    ctx.fillStyle = '#a9713f';
    ctx.beginPath();
    ctx.arc(v.x, v.y - 25, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#22241f';
    ctx.beginPath();
    ctx.arc(v.x, v.y - 27, 6.5, Math.PI, 0);
    ctx.fill();
    // Handlebar
    ctx.strokeStyle = '#c9c9c2';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(v.x - 12, v.y - v.h / 2 + 13);
    ctx.lineTo(v.x + 12, v.y - v.h / 2 + 13);
    ctx.stroke();
    ctx.restore();

    if (v.honked > 0) {
      ctx.fillStyle = '#f4f1e8';
      ctx.font = '700 15px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('!', v.x, v.y - v.h / 2 - 8);
    }
  }

  function drawVehicle(v) {
    if (v.type === 'bus') drawBus(v);
    else if (v.type === 'cng') drawCng(v);
    else if (v.type === 'rickshaw') drawRickshaw(v);
    else drawCar(v, false);
  }

  function draw() {
    drawRoad();

    // Honk pulse rings from the player's nose
    if (state.honkPulse > 0) {
      var progress = 1 - state.honkPulse / 0.45;
      ctx.strokeStyle = 'rgba(224,161,28,' + (0.75 * (1 - progress)).toFixed(3) + ')';
      ctx.lineWidth = 3;
      [0, 0.35].forEach(function (delay) {
        var p = progress - delay;
        if (p <= 0) return;
        ctx.beginPath();
        ctx.arc(state.player.x, state.player.y - state.player.h / 2,
          14 + p * 95, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      });
    }

    // Draw far vehicles first so nearer ones overlap naturally.
    var sorted = state.vehicles.slice().sort(function (a, b) { return a.y - b.y; });
    sorted.forEach(drawVehicle);
    drawCar(state.player, true);

    // Floating score text
    ctx.textAlign = 'center';
    state.floats.forEach(function (f) {
      ctx.globalAlpha = clamp(f.life, 0, 1);
      ctx.font = '700 16px ui-monospace, Menlo, monospace';
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillText(f.text, f.x + 1, f.y + 1);
      ctx.fillStyle = f.colour;
      ctx.fillText(f.text, f.x, f.y);
    });
    ctx.globalAlpha = 1;

    // Combo timer bar under the HUD edge of the road
    if (state.combo > 0 && state.status === 'playing') {
      var frac = clamp(state.comboTimer / COMBO_WINDOW, 0, 1);
      ctx.fillStyle = 'rgba(244,241,232,0.25)';
      ctx.fillRect(ROAD.left, 0, ROAD.right - ROAD.left, 5);
      ctx.fillStyle = '#c8402a';
      ctx.fillRect(ROAD.left, 0, (ROAD.right - ROAD.left) * frac, 5);
    }
  }

  /* ---------- HUD + main loop ---------- */
  function updateHud() {
    els.score.textContent = Math.floor(state.score).toLocaleString();
    els.combo.textContent = 'x' + comboMultiplier(state.combo).toFixed(1);
    els.comboWrap.classList.toggle('hot', state.combo >= 2);
    els.distance.textContent = formatDistance(state.distance);
    els.speed.textContent = String(Math.round(state.status === 'ready' ? 0 : state.speed));
    var frac = state.honkCooldown > 0 ? (1 - state.honkCooldown / HONK_COOLDOWN) * 100 : 100;
    els.honkCooldown.style.width = frac.toFixed(1) + '%';
  }

  var lastTime = null;
  function frame(timestamp) {
    if (lastTime === null) lastTime = timestamp;
    var dt = Math.min(0.05, (timestamp - lastTime) / 1000);
    lastTime = timestamp;

    if (state.status === 'playing') {
      var events = updateState(state, dt, input);
      input.honk = false;
      events.forEach(function (event) {
        if (event === 'honk') playHonk();
        else if (event === 'nearMiss') playNearMiss();
        else if (event === 'crash') { playCrash(); gameOver(); }
      });
    } else if (state.status === 'ready') {
      // Idle road scroll behind the start screen.
      state.roadOffset = (state.roadOffset + 55 * dt) % 72;
    }

    draw();
    updateHud();
    window.requestAnimationFrame(frame);
  }
  window.requestAnimationFrame(frame);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initGame);
  } else {
    initGame();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ROAD: ROAD,
    VEHICLE_TYPES: VEHICLE_TYPES,
    HONK_COOLDOWN: HONK_COOLDOWN,
    clamp: clamp,
    comboMultiplier: comboMultiplier,
    rectsOverlap: rectsOverlap,
    lateralGap: lateralGap,
    isNearMiss: isNearMiss,
    createVehicle: createVehicle,
    createState: createState,
    spawnVehicle: spawnVehicle,
    honk: honk,
    difficulty: difficulty,
    updateState: updateState
  };
}
