/* 背景配色自选。
 *
 * 原来只有「按时段自动换色」四套，学生想换成自己喜欢的颜色没有办法。
 * 这里做一套「基色 → 整套变量」的派生：选一个颜色，自动算出底色、卡片色、
 * 文字色、分隔线、光斑；亮度低的自动走深色（配浅字 + 亮品牌色）。
 * 用户选了固定色就写内联变量（优先级高于时段主题），选「跟随时间」则全部清掉。
 *
 * 只动颜色，不动角色形象：奶蛙贴纸、问候语仍按时段变化。
 */
(function () {
  var KEY = 'nw.bg';

  /* 深色下要一起换的变量：不换就会出现「深底浅字 + 深蓝按钮 + 浅色块」的拼接感 */
  var DARK_EXTRA = [
    '--brand', '--brand-2', '--brand-bright', '--brand-soft', '--brand-line',
    '--naiwa-action', '--naiwa-action-up',
    '--green', '--green-soft', '--gold', '--gold-deep', '--gold-soft',
    '--amber', '--amber-soft', '--red', '--red-soft', '--blue', '--blue-soft',
    '--purple', '--purple-soft',
    '--shadow-sm', '--shadow-md', '--shadow-lg'
  ];
  var BASE = [
    '--bg', '--bg-2', '--surface', '--surface-solid', '--surface-soft',
    '--ink', '--ink-2', '--muted', '--muted-2', '--line', '--line-strong',
    '--naiwa-glow', '--naiwa-sticker-bg'
  ];
  var ALL = BASE.concat(DARK_EXTRA);

  var root = document.documentElement;

  function hexToRgb(hex) {
    var h = String(hex || '').trim().replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (!/^[0-9a-f]{6}$/i.test(h)) return null;
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2, h = 0, s = 0;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
      else if (max === g) h = ((b - r) / d + 2) / 6;
      else h = ((r - g) / d + 4) / 6;
    }
    return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
  }

  function hsl(h, s, l) {
    h = ((h % 360) + 360) % 360;
    s = Math.max(0, Math.min(100, s)) / 100;
    l = Math.max(0, Math.min(100, l)) / 100;
    var c = (1 - Math.abs(2 * l - 1)) * s;
    var x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    var m = l - c / 2;
    var rgb = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
      : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return '#' + rgb.map(function (v) {
      var n = Math.round((v + m) * 255);
      return (n < 16 ? '0' : '') + n.toString(16);
    }).join('');
  }

  function isDark(hex, force) {
    if (force === 'dark') return true;
    if (force === 'light') return false;
    var c = hexToRgb(hex);
    if (!c) return false;
    /* 相对亮度：绿色权重最高，够判断「这个底色配浅字还是深字」 */
    return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255 < 0.52;
  }

  /* 派生：一个基色 → 整套变量 */
  function build(hex, force) {
    var c = hexToRgb(hex) || hexToRgb('#fffaf0');
    var base = rgbToHsl(c.r, c.g, c.b);
    var h = base.h;
    /* 底色饱和度压住一点，避免大红大绿铺满页面 */
    var s = Math.min(base.s, 46);
    var dark = isDark(hex, force);
    var v = {};

    if (!dark) {
      var l = Math.max(88, Math.min(97, base.l > 88 ? base.l : 96));
      v['--bg'] = hsl(h, s * 0.8, l);
      v['--bg-2'] = hsl(h, s * 0.95, l - 7);
      v['--surface'] = hsl(h, s * 0.34, 99);
      v['--surface-solid'] = hsl(h, s * 0.22, 99.5);
      v['--surface-soft'] = hsl(h, s * 0.5, l - 2.5);
      v['--ink'] = hsl(h, 16, 13);
      v['--ink-2'] = hsl(h, 14, 25);
      v['--muted'] = hsl(h, 10, 39);
      v['--muted-2'] = hsl(h, 9, 39);
      v['--line'] = hsl(h, 26, 46) + '30';
      v['--line-strong'] = hsl(h, 26, 44) + '4d';
      v['--naiwa-glow'] = hsl(h + 18, Math.min(72, s + 30), 74);
      v['--naiwa-sticker-bg'] = hsl(h, Math.min(58, s + 24), 79);
      root.dataset.naiwaDark = '0';
    } else {
      v['--bg'] = hsl(h, Math.min(30, s * 0.62), Math.max(11, Math.min(22, base.l)));
      v['--bg-2'] = hsl(h, Math.min(32, s * 0.66), Math.max(7, Math.min(15, base.l - 5)));
      v['--surface'] = hsl(h, Math.min(28, s * 0.6), 21);
      v['--surface-solid'] = hsl(h, Math.min(28, s * 0.6), 24);
      v['--surface-soft'] = hsl(h, Math.min(26, s * 0.58), 18);
      v['--ink'] = hsl(h, 12, 94);
      v['--ink-2'] = hsl(h, 12, 87);
      v['--muted'] = hsl(h, 12, 78);
      v['--muted-2'] = hsl(h, 11, 72);
      v['--line'] = hsl(h, 22, 74) + '33';
      v['--line-strong'] = hsl(h, 22, 74) + '5c';
      v['--naiwa-glow'] = hsl(h + 16, Math.min(46, s + 18), 42);
      v['--naiwa-sticker-bg'] = hsl(h, Math.min(26, s * 0.5), 30);
      v['--brand'] = hsl(h + 200, 62, 82);
      v['--brand-2'] = hsl(h + 200, 54, 72);
      v['--brand-bright'] = hsl(h + 200, 58, 68);
      v['--brand-soft'] = hsl(h, 22, 26);
      v['--brand-line'] = hsl(h + 200, 28, 46);
      v['--naiwa-action'] = hsl(h + 4, 24, 38);
      v['--naiwa-action-up'] = hsl(h + 4, 24, 47);
      v['--green'] = hsl(140, 44, 76); v['--green-soft'] = hsl(150, 22, 23);
      v['--gold'] = hsl(38, 62, 72); v['--gold-deep'] = hsl(38, 58, 80); v['--gold-soft'] = hsl(34, 22, 24);
      v['--amber'] = hsl(34, 62, 76); v['--amber-soft'] = hsl(30, 22, 24);
      v['--red'] = hsl(4, 76, 82); v['--red-soft'] = hsl(340, 22, 24);
      v['--blue'] = hsl(210, 78, 83); v['--blue-soft'] = hsl(214, 26, 25);
      v['--purple'] = hsl(266, 66, 84); v['--purple-soft'] = hsl(262, 24, 27);
      v['--shadow-sm'] = '0 6px 18px -12px #0008';
      v['--shadow-md'] = '0 18px 40px -28px #000b';
      v['--shadow-lg'] = '0 24px 64px -34px #000c';
      root.dataset.naiwaDark = '1';
    }
    return v;
  }

  function clearAll() {
    ALL.forEach(function (name) { root.style.removeProperty(name); });
    root.style.removeProperty('color-scheme');
    root.dataset.naiwaPalette = root.dataset.naiwaTime || 'day';
    root.dataset.naiwaDark = root.dataset.naiwaPalette === 'night' ? '1' : '0';
  }

  function read() {
    try {
      var raw = localStorage.getItem(KEY) || '';
      if (!raw || raw === 'auto') return { mode: 'auto' };
      var parts = raw.split('|');
      if (!/^#[0-9a-f]{6}$/i.test(parts[0])) return { mode: 'auto' };
      return { mode: 'fixed', color: parts[0], force: parts[1] === 'dark' ? 'dark' : parts[1] === 'light' ? 'light' : '' };
    } catch (e) {
      return { mode: 'auto' };
    }
  }

  function write(state) {
    try {
      if (!state || state.mode === 'auto') localStorage.setItem(KEY, 'auto');
      else localStorage.setItem(KEY, state.color + '|' + (state.force || 'auto'));
    } catch (e) { /* 隐私模式存不了，只影响下次打开 */ }
  }

  function paint() {
    var st = read();
    if (st.mode !== 'fixed') {
      clearAll();
      syncMeta();
      syncUi(st);
      return;
    }
    DARK_EXTRA.forEach(function (name) { root.style.removeProperty(name); });
    var vars = build(st.color, st.force);
    var dark = root.dataset.naiwaDark === '1';
    root.dataset.naiwaPalette = dark ? 'night' : 'day';
    root.style.setProperty('color-scheme', dark ? 'dark' : 'light');
    Object.keys(vars).forEach(function (name) { root.style.setProperty(name, vars[name]); });
    syncMeta();
    syncUi(st);
  }

  function syncMeta() {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    setTimeout(function () {
      var bg = getComputedStyle(root).getPropertyValue('--bg').trim();
      if (bg) meta.content = bg;
    }, 0);
  }

  /* ---------- 面板 ---------- */
  var PRESETS = [
    { id: 'cream', name: '奶油白', color: '#fffaf0' },
    { id: 'sand', name: '米砂', color: '#f3ead8' },
    { id: 'mint', name: '薄荷', color: '#e9f4ec' },
    { id: 'sky', name: '天空', color: '#e8f1fa' },
    { id: 'mist', name: '雾蓝', color: '#e6eaf3' },
    { id: 'peach', name: '蜜桃', color: '#fdeee6' },
    { id: 'rose', name: '玫瑰', color: '#fae9ee' },
    { id: 'lilac', name: '薰衣草', color: '#f0eaf8' },
    { id: 'paper', name: '纸灰', color: '#f2f2ee' },
    { id: 'navy', name: '深蓝夜', color: '#191f2c' },
    { id: 'forest', name: '墨绿', color: '#152420' },
    { id: 'graphite', name: '石墨', color: '#1c1c1e' }
  ];

  function syncUi(st) {
    var box = document.getElementById('bgSwatches');
    if (box) {
      Array.prototype.forEach.call(box.querySelectorAll('[data-bg-color]'), function (el) {
        el.classList.toggle('active', st.mode === 'fixed' && String(el.dataset.bgColor).toLowerCase() === String(st.color || '').toLowerCase());
      });
    }
    var custom = document.getElementById('bgCustom');
    if (custom && st.mode === 'fixed') custom.value = st.color;
    var auto = document.getElementById('bgAuto');
    if (auto) auto.checked = st.mode === 'auto';
    var note = document.getElementById('bgNote');
    if (note) {
      note.textContent = st.mode === 'auto'
        ? '当前跟随时间自动换色（早 / 日 / 晚 / 夜四套）。选一个颜色即固定下来。'
        : '已固定为 ' + st.color + (isDark(st.color, st.force) ? '（深色，自动配浅字）' : '（浅色，自动配深字）') + '。角色形象和问候语仍随时间变化。';
    }
  }

  function apply(color, force) {
    write({ mode: 'fixed', color: color, force: force || '' });
    paint();
  }

  function boot() {
    paint();
    var box = document.getElementById('bgSwatches');
    if (box && !box.dataset.bound) {
      box.dataset.bound = '1';
      PRESETS.forEach(function (p) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'bg-swatch';
        b.dataset.bgColor = p.color;
        b.title = p.name;
        b.style.setProperty('--swatch', p.color);
        b.innerHTML = '<i aria-hidden="true"></i><span>' + p.name + '</span>';
        b.addEventListener('click', function () { apply(p.color, ''); });
        box.appendChild(b);
      });
    }
    var custom = document.getElementById('bgCustom');
    if (custom && !custom.dataset.bound) {
      custom.dataset.bound = '1';
      custom.addEventListener('input', function () { apply(custom.value, ''); });
    }
    var auto = document.getElementById('bgAuto');
    if (auto && !auto.dataset.bound) {
      auto.dataset.bound = '1';
      auto.addEventListener('change', function () {
        /* 勾上＝跟随时间；取消＝回到刚才选的颜色（没选过就用取色器当前值） */
        if (auto.checked) write({ mode: 'auto' });
        else {
          var c = document.getElementById('bgCustom');
          write({ mode: 'fixed', color: (c && c.value) || '#fffaf0', force: '' });
        }
        paint();
      });
    }
    var openBtn = document.getElementById('bgBtn');
    if (openBtn && !openBtn.dataset.bound) {
      openBtn.dataset.bound = '1';
      openBtn.addEventListener('click', function () {
        var d = document.getElementById('bgDialog');
        if (d) { syncUi(read()); d.showModal(); }
      });
    }
    var closeBtn = document.getElementById('bgClose');
    if (closeBtn && !closeBtn.dataset.bound) {
      closeBtn.dataset.bound = '1';
      closeBtn.addEventListener('click', function () {
        var d = document.getElementById('bgDialog');
        if (d) d.close();
      });
    }
    var flip = document.getElementById('bgFlip');
    if (flip && !flip.dataset.bound) {
      flip.dataset.bound = '1';
      flip.addEventListener('click', function () {
        var st = read();
        if (st.mode !== 'fixed') return;
        var nowDark = isDark(st.color, st.force);
        apply(st.color, nowDark ? 'light' : 'dark');
      });
    }
    syncUi(read());
  }

  window.NaiwaBg = { apply: apply, reset: function () { write({ mode: 'auto' }); paint(); }, presets: PRESETS };

  boot();
  document.addEventListener('DOMContentLoaded', boot, { once: true });
})();
