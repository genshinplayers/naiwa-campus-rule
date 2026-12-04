(function () {
  const taipeiHour = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Taipei', hour: '2-digit', hourCycle: 'h23'
  });
  const notes = {
    dawn: ['奶鼠来值早班', '早安。今天想办什么？先从手边的一件事开始。'],
    day: ['奶娃办事中', '选一项要办的事，我们一起核对条件。'],
    dusk: ['奶粉接晚班啦', '忙了一天，可以先问最急的一件事。'],
    night: ['奶蛋留了一盏灯', '先问眼下最要紧的，剩下的可以明天再看。']
  };
  const palettes = {
    dawn: ['早晨', '#fff8ed'],
    day: ['白天', '#fffaf0'],
    dusk: ['傍晚', '#fbf1ef'],
    night: ['夜间', '#191f2c']
  };
  const root = document.documentElement;
  const storageKey = 'nw_background_preference';
  const validColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  const isDark = color => {
    const channels = color.slice(1).match(/../g).map(part => parseInt(part, 16) / 255);
    const luminance = channels.map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
    return luminance[0] * .2126 + luminance[1] * .7152 + luminance[2] * .0722 < .18;
  };
  let choice = 'auto';
  let flipped = false;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && (Object.hasOwn(palettes, saved.choice) || validColor(saved.choice))) {
      choice = saved.choice;
      flipped = Boolean(saved.flipped);
    } else {
      const legacy = localStorage.getItem('nw.bg');
      if (legacy) {
        const [color, mode] = legacy.split('|');
        if (validColor(color)) {
          choice = color;
          flipped = (mode === 'dark' || mode === 'light') && isDark(color) !== (mode === 'dark');
        }
      }
    }
  } catch (error) { /* Storage is optional. */ }

  function applyTheme() {
    const hour = Number(taipeiHour.format(Date.now()));
    const phase = hour < 5 || hour >= 20 ? 'night' : hour < 9 ? 'dawn' : hour < 17 ? 'day' : 'dusk';
    root.dataset.naiwaTime = phase;
    const [heading, note] = notes[phase];
    document.querySelectorAll('[data-naiwa-heading]').forEach(element => { element.textContent = heading; });
    document.querySelectorAll('[data-naiwa-note]').forEach(element => { element.textContent = note; });
    if (window.NaiwaBg) {
      // 自选主题由 NaiwaBg 管理；自动模式才更新时段配色。
      try { if (/^#[0-9a-f]{6}\|/i.test(localStorage.getItem('nw.bg') || '')) return; } catch (error) { /* Storage is optional. */ }
      choice = 'auto';
    }
    const custom = validColor(choice);
    let palette = choice === 'auto' ? phase : choice;
    if (custom) {
      palette = isDark(choice) !== flipped ? 'night' : 'day';
      const shade = palette === 'night' ? '#090c16' : '#fffaf0';
      root.style.setProperty('--bg', choice);
      root.style.setProperty('--bg-2', 'color-mix(in srgb, ' + choice + ' 76%, ' + shade + ')');
      root.style.setProperty('--naiwa-glow', choice);
    } else {
      ['--bg', '--bg-2', '--naiwa-glow'].forEach(property => root.style.removeProperty(property));
    }
    root.dataset.naiwaPalette = palette;
    root.dataset.naiwaDark = palette === 'night' ? '1' : '0';
    if (document.readyState !== 'loading') {
      const background = getComputedStyle(root).getPropertyValue('--bg').trim();
      document.querySelector('meta[name="theme-color"]').content = background;
    }
    const dialog = document.getElementById('bgDialog');
    if (dialog && !window.NaiwaBg) {
      document.getElementById('bgAuto').checked = choice === 'auto';
      document.getElementById('bgCustom').value = custom ? choice : palettes[palette][1];
      const flip = document.getElementById('bgFlip');
      flip.disabled = !custom;
      flip.setAttribute('aria-pressed', String(custom && flipped));
      document.getElementById('bgNote').textContent = choice === 'auto' ? '当前跟随时间 · ' + palettes[phase][0]
        : '已固定为' + (custom ? '自定义配色' : palettes[palette][0] + '配色');
      dialog.querySelectorAll('[data-palette]').forEach(button => {
        const checked = choice === button.dataset.palette;
        button.classList.toggle('active', checked);
        button.setAttribute('aria-pressed', String(checked));
      });
    }
  }

  function selectTheme(next, inverted = false) {
    choice = next;
    flipped = inverted;
    try { localStorage.setItem(storageKey, JSON.stringify({ choice, flipped })); } catch (error) { /* Storage is optional. */ }
    applyTheme();
  }

  applyTheme();
  document.addEventListener('DOMContentLoaded', () => {
    const dialog = document.getElementById('bgDialog');
    if (dialog && !window.NaiwaBg) {
      const group = document.getElementById('bgSwatches');
      for (const [key, [label, color]] of Object.entries(palettes)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'bg-swatch';
        button.dataset.palette = key;
        const sample = document.createElement('i');
        sample.setAttribute('aria-hidden', 'true');
        sample.style.setProperty('--swatch', color);
        const text = document.createElement('span');
        text.textContent = label;
        button.append(sample, text);
        button.addEventListener('click', () => selectTheme(key));
        group.appendChild(button);
      }
      document.querySelectorAll('[aria-controls="bgDialog"]').forEach(button => {
        button.addEventListener('click', () => dialog.showModal());
      });
      document.getElementById('bgClose').addEventListener('click', () => dialog.close());
      document.getElementById('bgAuto').addEventListener('change', event => selectTheme(event.target.checked ? 'auto' : root.dataset.naiwaTime));
      document.getElementById('bgCustom').addEventListener('input', event => selectTheme(event.target.value));
      document.getElementById('bgFlip').addEventListener('click', () => {
        if (validColor(choice)) selectTheme(choice, !flipped);
      });
    }
    applyTheme();
  }, { once: true });
  document.addEventListener('visibilitychange', applyTheme);
  setInterval(applyTheme, 60_000);
})();
