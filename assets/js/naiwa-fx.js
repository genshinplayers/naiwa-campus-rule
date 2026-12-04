/* 氛围粒子：花瓣 / 枫叶 / 流星
 *
 * 来源：循学求索 frontend 的 PetalRain.vue（三种粒子同一套 canvas 引擎）。
 * 这里搬过来时做了三件事：
 *   1) 不引 Vue，纯 canvas 单图层，跟着页面一起加载；
 *   2) 默认「跟随时段」——早/日花瓣、傍晚枫叶、夜间流星；也可在「配色」面板里固定；
 *   3) 不接收鼠标事件、页面不可见时停帧、prefers-reduced-motion 时只画一帧。
 *
 * 运动参数基本沿用原实现（每帧位移），这里按 60fps 归一化，掉帧时不会突然变快。
 */
(function () {
  if (window.NaiwaFx) return; /* 防重复加载：nginx 注入 + 页面自带引用时只会跑一份 */
  var KEY = 'nw.fx';
  /* 面板只给三个选项，和用户对时段的直觉一致；旧值（petal/leaf/meteor/off）在 read() 里折算 */
  var MODES = [
    { id: 'day', name: '白天', fx: 'petal', hint: '樱花' },
    { id: 'dusk', name: '傍晚', fx: 'leaf', hint: '枫叶' },
    { id: 'night', name: '晚上', fx: 'meteor', hint: '流星' }
  ];
  var LEGACY = { petal: 'day', leaf: 'dusk', meteor: 'night', off: 'auto', auto: 'auto' };
  var PETAL_COLORS = ['#e76f9b', '#f3a4bd', '#f7c9d1'];
  var LEAF_COLORS = ['#bd7b2e', '#d69a44', '#9d6327', '#d8ad61', '#c4552e'];
  var STAR_COLORS = ['#f5cf72', '#b9d7ff'];
  var METEOR_COLORS = ['#f4c86a', '#9dd9e8'];
  /* 浅底上金色流星会淡到看不见：按底色调一组更实的颜色 */
  var STAR_COLORS_LIGHT = ['#d4a03a', '#46709a'];
  var METEOR_COLORS_LIGHT = ['#c9962f', '#4a90a4'];

  var root = document.documentElement;
  var canvas = null;
  var ctx = null;
  var W = 0;
  var H = 0;
  var DPR = 1;
  var particles = [];
  var mode = 'off';
  var raf = 0;
  var lastTs = 0;
  var twinkle = 0;
  var reduced = false;

  function rand() { return Math.random(); }
  function pick(list) { return list[Math.floor(rand() * list.length)]; }
  function read() {
    try {
      var v = localStorage.getItem(KEY);
      if (MODES.some(function (m) { return m.id === v; })) return v;
      return LEGACY[v] || 'auto';
    } catch (e) { return 'auto'; }
  }
  function write(v) {
    try { localStorage.setItem(KEY, v); } catch (e) { /* 隐私模式忽略 */ }
  }

  /* 深色底（自选深色或夜间）里粒子要提亮，否则看不见 */
  function isDark() { return root.dataset.naiwaDark === '1' || root.dataset.naiwaTime === 'night'; }

  function autoMode() {
    /* 深色底优先走星空：浅粉花瓣落在深蓝上会很脏 */
    if (isDark()) return 'meteor';
    var phase = root.dataset.naiwaTime || 'day';
    if (phase === 'night') return 'meteor';
    if (phase === 'dusk') return 'leaf';
    return 'petal';
  }
  function modeById(id) {
    return MODES.filter(function (m) { return m.id === id; })[0] || null;
  }
  function resolve(pref) {
    if (pref === 'auto') return autoMode();
    var m = modeById(pref);
    return m ? m.fx : autoMode();
  }

  /* ---------------- 粒子 ---------------- */

  function makePetal(seeded) {
    return {
      x: rand() * W,
      y: seeded ? -rand() * H * 0.2 : rand() * (H + 40) - 20,
      size: 6 + rand() * 9,
      rot: rand() * Math.PI * 2,
      rotSpeed: (rand() - 0.5) * 0.025,
      drift: 0.2 + rand() * 0.42,
      sway: 8 + rand() * 22,
      phase: rand() * Math.PI * 2,
      opacity: 0.42 + rand() * 0.42,
      color: rand() > 0.25 ? PETAL_COLORS[0] : PETAL_COLORS[1]
    };
  }

  function makeLeaf(seeded) {
    return {
      x: rand() * W,
      y: seeded ? -rand() * H * 0.2 : rand() * (H + 40) - 20,
      size: 10 + rand() * 12,
      rot: rand() * Math.PI * 2,
      rotSpeed: (rand() - 0.5) * 0.018,
      drift: 0.16 + rand() * 0.3,
      sway: 10 + rand() * 28,
      phase: rand() * Math.PI * 2,
      opacity: 0.36 + rand() * 0.36,
      color: pick(LEAF_COLORS)
    };
  }

  function makeSky(seeded, forceMeteor) {
    var meteor = forceMeteor || rand() < 0.09;
    var len = meteor ? 70 + rand() * 130 : 0;
    var speed = meteor ? 5.2 + rand() * 5.8 : 0.08 + rand() * 0.18;
    var angle = 0.42 + rand() * 0.34;
    return {
      kind: meteor ? 'meteor' : 'star',
      x: meteor ? W + len * 0.48 + 18 : rand() * W,
      y: meteor ? -len * 0.48 - 18 : rand() * H,
      size: meteor ? 1.6 + rand() * 2 : 0.7 + rand() * 1.7,
      speed: speed,
      vx: meteor ? -Math.cos(angle) * speed : 0,
      vy: meteor ? Math.sin(angle) * speed : 0,
      curve: meteor ? (rand() - 0.5) * 0.018 : 0,
      length: len,
      angle: angle,
      opacity: meteor ? 0.72 + rand() * 0.25 : 0.28 + rand() * 0.58,
      phase: rand() * Math.PI * 2,
      delay: meteor ? 900 + rand() * 2200 : 0,
      age: 0,
      color: (function () {
        var dark = isDark();
        if (meteor) return pick(dark ? METEOR_COLORS : METEOR_COLORS_LIGHT);
        var list = dark ? STAR_COLORS : STAR_COLORS_LIGHT;
        return rand() > 0.72 ? list[0] : list[1];
      })()
    };
  }

  function spawn(kind) {
    if (kind === 'petal') return makePetal(false);
    if (kind === 'leaf') return makeLeaf(false);
    return makeSky(false);
  }

  function density(kind) {
    if (kind === 'meteor') return Math.max(48, Math.round(W / 46));
    if (kind === 'leaf') return Math.max(26, Math.round(W / 68));
    return Math.max(26, Math.round(W / 52));
  }

  /* ---------------- 画 ---------------- */

  function drawPetal(p) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);
    ctx.globalAlpha = p.opacity;
    ctx.fillStyle = p.color;
    /* 花瓣：下方圆、上方两尖带缺口，比原来的水滴形更容易认出是花瓣 */
    ctx.beginPath();
    ctx.moveTo(-p.size * 0.16, -p.size);
    ctx.bezierCurveTo(-p.size * 1.02, -p.size * 0.5, -p.size * 0.86, p.size * 0.62, 0, p.size * 0.95);
    ctx.bezierCurveTo(p.size * 0.86, p.size * 0.62, p.size * 1.02, -p.size * 0.5, p.size * 0.16, -p.size);
    ctx.lineTo(0, -p.size * 0.72);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = p.opacity * 0.58;
    ctx.strokeStyle = '#fff4f7';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(0, -p.size * 0.58);
    ctx.lineTo(0, p.size * 0.82);
    ctx.stroke();
    ctx.restore();
  }

  function drawLeaf(p) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);
    ctx.globalAlpha = p.opacity;
    ctx.fillStyle = p.color;
    /* 枫叶轮廓：五个裂片 + 深缺口 + 下方叶柄，避免看成雪花 */
    var pts = [
      [0, -1], [0.15, -0.5], [0.52, -0.68], [0.31, -0.26], [0.98, -0.18],
      [0.5, 0.08], [0.76, 0.64], [0.26, 0.44], [0.12, 0.92], [0, 0.64],
      [-0.12, 0.92], [-0.26, 0.44], [-0.76, 0.64], [-0.5, 0.08], [-0.98, -0.18],
      [-0.31, -0.26], [-0.52, -0.68], [-0.15, -0.5]
    ];
    ctx.beginPath();
    for (var i = 0; i < pts.length; i++) {
      var px = pts[i][0] * p.size;
      var py = pts[i][1] * p.size;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = p.opacity * 0.45;
    ctx.strokeStyle = '#fff1d0';
    ctx.lineWidth = 0.65;
    ctx.beginPath();
    ctx.moveTo(0, -p.size * 0.62);
    ctx.lineTo(0, p.size * 0.72);
    ctx.moveTo(0, 0);
    ctx.lineTo(p.size * 0.6, p.size * 0.06);
    ctx.moveTo(0, 0);
    ctx.lineTo(-p.size * 0.6, p.size * 0.06);
    ctx.moveTo(0, p.size * 0.3);
    ctx.lineTo(p.size * 0.42, p.size * 0.42);
    ctx.moveTo(0, p.size * 0.3);
    ctx.lineTo(-p.size * 0.42, p.size * 0.42);
    ctx.stroke();
    ctx.restore();
  }

  function hexToRgba(hex, alpha) {
    var h = String(hex).replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var r = parseInt(h.slice(0, 2), 16);
    var g = parseInt(h.slice(2, 4), 16);
    var b = parseInt(h.slice(4, 6), 16);
    return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
  }

  function drawSky(p, t) {
    if (p.kind === 'meteor') {
      var glow = 0.72 + Math.sin(t / 260 + p.phase) * 0.28;
      var grown = Math.min(1, p.age / 420);
      var len = p.length * grown;
      var dx = p.vx ? -p.vx / p.speed * len : -len;
      var dy = p.vy ? -p.vy / p.speed * len : -len * 0.55;
      var grad = ctx.createLinearGradient(p.x, p.y, p.x + dx, p.y + dy);
      /* 拖尾用流星本色收深，浅底与深底都不用另配一套色 */
      grad.addColorStop(0, hexToRgba('#fff0c2', Math.min(1, p.opacity * glow * 1.15)));
      grad.addColorStop(0.3, hexToRgba(p.color, Math.min(1, p.opacity * glow * 0.9)));
      grad.addColorStop(1, hexToRgba(p.color, 0));
      ctx.save();
      /* 拖尾画成一头宽一头尖的水滴形，比等宽的线更像流星 */
      var segLen = Math.sqrt(dx * dx + dy * dy) || 1;
      var nx = -dy / segLen;
      var ny = dx / segLen;
      var halfW = p.size * 1.15;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(p.x + nx * halfW, p.y + ny * halfW);
      ctx.lineTo(p.x + dx, p.y + dy);
      ctx.lineTo(p.x - nx * halfW, p.y - ny * halfW);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = p.opacity * glow;
      ctx.fillStyle = p.color;
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * glow, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    var pulse = 0.62 + Math.sin(t / 520 + p.phase) * 0.38;
    ctx.save();
    ctx.globalAlpha = p.opacity * pulse;
    ctx.fillStyle = p.color;
    ctx.shadowColor = p.color;
    ctx.shadowBlur = 5;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * (0.8 + pulse * 0.35), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /* ---------------- 帧 ---------------- */

  function step(dt, t) {
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      if (p.kind === 'meteor' || p.kind === 'star') {
        if (p.kind === 'meteor') {
          p.age += 16 * dt;
          if (p.age >= p.delay) {
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.vy += p.curve * dt;
          }
          if (p.x < -p.length - 24 || p.y > H + p.length) particles[i] = makeSky(true);
        }
        continue;
      }
      p.y += p.drift * dt;
      p.x += Math.sin(t / 920 + p.phase) * 0.32 * dt;
      p.rot += p.rotSpeed * dt;
      /* 横向漂出屏幕或落到底部，就从顶上重新飘一片，密度保持不变 */
      if (p.x < -p.size * 2) p.x = W + p.size;
      if (p.x > W + p.size * 2) p.x = -p.size;
      if (p.y > H + p.size * 2) particles[i] = resolve(mode) === 'leaf' ? makeLeaf(true) : makePetal(true);
    }
  }

  function frame(ts) {
    if (!ctx) return;
    var dt = lastTs ? Math.min(2, (ts - lastTs) / 16.67) : 1;
    lastTs = ts;
    twinkle = ts;
    ctx.clearRect(0, 0, W, H);
    step(dt, ts);
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      if (p.kind) drawSky(p, ts);
      else if (mode === 'leaf') drawLeaf(p);
      else drawPetal(p);
    }
    raf = window.requestAnimationFrame(frame);
  }

  function resize(keep) {
    if (!canvas) return;
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    var oldW = W;
    var oldH = H;
    W = Math.max(window.innerWidth, 1);
    H = Math.max(window.innerHeight, 1);
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    if (keep && oldW > 0 && oldH > 0 && particles.length) {
      var sx = W / oldW;
      var sy = H / oldH;
      for (var i = 0; i < particles.length; i++) {
        particles[i].x *= sx;
        particles[i].y *= sy;
      }
      return;
    }
    particles = [];
  }

  function build() {
    particles = [];
    if (mode === 'off') return;
    resize(false);
    var n = density(mode);
    for (var i = 0; i < n; i++) particles.push(spawn(mode));
    if (mode === 'meteor') {
      /* 开场先给两颗已经在飞的，避免等十几秒才见到第一道流星 */
      var a = makeSky(true, true);
      a.age = 520;
      a.delay = 0;
      a.length = 150;
      a.x = W * 0.78;
      a.y = H * 0.1;
      var b = makeSky(true, true);
      b.age = 900;
      b.delay = 0;
      b.length = 110;
      b.x = W * 0.42;
      b.y = H * 0.34;
      particles.push(a, b);
    }
  }

  function start() {
    if (!canvas) return;
    if (reduced) {
      /* 动效敏感：只画一帧静态，不跑 rAF */
      build();
      ctx.clearRect(0, 0, W, H);
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        if (p.kind) drawSky(p, 0);
        else if (mode === 'leaf') drawLeaf(p);
        else drawPetal(p);
      }
      return;
    }
    if (running) return;
    running = true;
    lastTs = 0;
    raf = window.requestAnimationFrame(frame);
  }

  function stop() {
    running = false;
    window.cancelAnimationFrame(raf);
    raf = 0;
    if (ctx) ctx.clearRect(0, 0, W, H);
  }

  function apply(pref, opts) {
    var next = resolve(pref);
    var changed = next !== mode;
    mode = next;
    if (!canvas) return;
    if (!changed && !(opts && opts.force)) { syncUi(); return; }
    stop();
    build();
    if (mode !== 'off') start();
    syncUi();
  }

  /* ---------------- 面板 ---------------- */

  var uiRoot = null;

  function buildUi() {
    var dialog = document.getElementById('bgDialog');
    if (!dialog || dialog.dataset.fxBound) return;
    dialog.dataset.fxBound = '1';

    var wrap = document.createElement('div');
    wrap.className = 'fx-picker';
    wrap.innerHTML = '<span class="fx-picker-label">氛围粒子</span>';

    var row = document.createElement('div');
    row.className = 'fx-modes';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', '氛围粒子样式');
    MODES.forEach(function (m) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'fx-mode';
      b.dataset.fx = m.id;
      b.textContent = m.name;
      b.addEventListener('click', function () {
        write(m.id);
        apply(m.id, { force: true });
      });
      row.appendChild(b);
    });
    wrap.appendChild(row);

    var note = document.createElement('p');
    note.className = 'fx-note';
    note.id = 'fxNote';
    wrap.appendChild(note);

    var anchor = dialog.querySelector('.bg-auto');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(wrap, anchor);
    else {
      var actions = dialog.querySelector('.profile-actions');
      if (actions && actions.parentNode) actions.parentNode.insertBefore(wrap, actions);
      else dialog.appendChild(wrap);
    }
    uiRoot = wrap;
  }

  function syncUi() {
    var wrap = uiRoot || document.querySelector('.fx-picker');
    if (!wrap) return;
    var pref = read();
    /* 高亮的永远是「当前正在放的那一种」，未手选时也跟着时钟走 */
    var current = MODES.filter(function (m) { return m.fx === mode; })[0] || modeById(pref);
    var active = current ? current.id : '';
    Array.prototype.forEach.call(wrap.querySelectorAll('.fx-mode'), function (b) {
      var on = b.dataset.fx === active;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var note = wrap.querySelector('.fx-note');
    if (note) note.textContent = '白天飘樱花，傍晚落枫叶，晚上划过流星。不改也能跟着系统时间自动切换。';
  }

  /* ---------------- 启动 ---------------- */

  function boot() {
    if (canvas) return;
    reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    canvas = document.createElement('canvas');
    canvas.id = 'fxLayer';
    canvas.className = 'fx-layer';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
    ctx = canvas.getContext('2d');
    if (!ctx) { canvas.remove(); canvas = null; return; }

    buildUi();
    apply(read(), { force: true });

    window.addEventListener('resize', function () {
      resize(true);
      if (mode === 'meteor' || mode === 'leaf' || mode === 'petal') {
        var want = density(mode);
        while (particles.length < want) particles.push(spawn(mode));
        if (particles.length > want) particles.length = want;
      }
    }, { passive: true });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) stop();
      else if (mode !== 'off') { lastTs = 0; start(); }
    });

    /* 时段主题每分钟改一次 data-naiwa-time；自选深色改 data-naiwa-dark。
       只在「跟随」时重算，固定值不受影响。 */
    if (window.MutationObserver) {
      new MutationObserver(function () {
        if (read() !== 'auto') return;
        var next = resolve('auto');
        if (next !== mode) apply('auto', { force: true });
      }).observe(root, { attributes: true, attributeFilter: ['data-naiwa-time', 'data-naiwa-dark'] });
    }
  }

  window.NaiwaFx = {
    apply: function (id) { write(id); apply(id, { force: true }); },
    current: function () { return mode; },
    modes: MODES,
    inspect: function () {
      return {
        mode: mode, w: W, h: H, n: particles.length,
        meteors: particles.filter(function (p) { return p.kind === 'meteor'; })
          .map(function (p) { return { x: Math.round(p.x), y: Math.round(p.y), age: Math.round(p.age), delay: Math.round(p.delay), vx: +p.vx.toFixed(1), vy: +p.vy.toFixed(1) }; })
      };
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
