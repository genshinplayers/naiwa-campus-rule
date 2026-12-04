/* 嵌入原始奶蛙宠物包：使用 Shadow DOM 隔离原包样式与脚本，保留全部动作、拖动和头像互动 */
(() => {
  "use strict";

  const host = document.getElementById("petSourceHost");
  const toggle = document.getElementById("petToggle");
  const picker = document.getElementById("petPicker");
  const select = document.getElementById("petCharacterSelect");
  if (!host || !toggle || !picker || !select) return;

  const ENABLED_KEY = "nw_pet_enabled";
  const CHARACTER_KEY = "nw_pet_character";
  const characters = {
    naiwa: { name: "奶娃", image: "", greeting: "奶娃来啦，想查什么都可以慢慢说。" },
    mouse: { name: "奶鼠", image: "assets/img/naiwa/naiwa-mouse-cutout.png", greeting: "我是奶鼠。今天想先办哪一件？" },
    egg: { name: "奶蛋", image: "assets/img/naiwa/naiwa-milk-egg-cutout.png", greeting: "奶蛋来了。来，先喝口水，慢慢看。" },
    pink: { name: "奶粉", image: "assets/img/naiwa/naiwa-pink-cutout.png", greeting: "我是奶粉。事情多的话，我们一件件来。" }
  };
  let enabled = false;
  try {
    enabled = window.localStorage.getItem(ENABLED_KEY) === "1";
    const saved = window.localStorage.getItem(CHARACTER_KEY);
    if (Object.hasOwn(characters, saved)) select.value = saved;
  } catch (error) { /* 存储不可用时沿用当前选择。 */ }
  let selected = enabled;
  let booting = null;
  let shadow = null;

  const label = toggle.querySelector(".pet-toggle-label");
  function renderToggle() {
    host.hidden = !enabled;
    host.classList.toggle("nw-pet-off", !enabled);
    picker.hidden = !enabled;
    setSelected(enabled);
    toggle.classList.toggle("on", enabled);
    toggle.setAttribute("aria-pressed", String(enabled));
    if (label) label.textContent = enabled ? "关闭桌面宠物" : "开启桌面宠物";
  }

  function makeDocumentProxy(root) {
    return {
      querySelector: (selector) => root.querySelector(selector),
      querySelectorAll: (selector) => root.querySelectorAll(selector),
      getElementById: (id) => {
        if (root.getElementById) return root.getElementById(id);
        return root.querySelector("#" + String(id).replace(/[^a-zA-Z0-9_-]/g, "\\$&"));
      },
      createElement: (tag) => document.createElement(tag),
      addEventListener: (...args) => root.addEventListener(...args),
      removeEventListener: (...args) => root.removeEventListener(...args),
      body: {
        classList: {
          add: (name) => host.classList.add(name),
          remove: (name) => host.classList.remove(name),
          toggle: (name) => host.classList.toggle(name),
          contains: (name) => host.classList.contains(name)
        }
      },
      get hidden() { return document.hidden; }
    };
  }

  async function boot() {
    if (shadow) return;
    if (booting) return booting;
    booting = (async () => {
      const [css, html, js] = await Promise.all([
        fetch("./assets/pet-source/pet.css?v=20261202-character2").then((r) => r.text()),
        fetch("./assets/pet-source/pet.html?v=20261202-character2").then((r) => r.text()),
        fetch("./assets/pet-source/pet.js?v=20261202-character2").then((r) => r.text())
      ]);
      shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML = "<style>" + css + "</style>" + html;
      const documentProxy = makeDocumentProxy(shadow);
      // 原包脚本里的 document 查询映射到 Shadow DOM，避免污染主页面
      const run = new Function("document", "window", js);
      run(documentProxy, window);

      // 点击奶蛙本身会恢复选中状态
      const hit = shadow.querySelector("#hit");
      if (hit) hit.addEventListener("pointerdown", () => setSelected(true), true);

      // Shadow 内部的右键同样视为取消选中，避免事件重定向后漏掉
      shadow.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        if (window.__nwPetSource) window.__nwPetSource.cancel();
      }, false);

      // 动作面板 7 秒无操作自动收起；点击面板本身会重新计时
      const acts = shadow.querySelector("#acts");
      if (acts) {
        // 原包底部工具条已隐藏，单独把「睡觉 / 起床」放回动作面板
        if (!acts.querySelector("[data-pet-sleep]")) {
          const sleepButton = document.createElement("button");
          sleepButton.type = "button";
          sleepButton.className = "btn";
          sleepButton.dataset.petSleep = "1";
          sleepButton.textContent = window.__nwPetSource?.isSleeping() ? "起床" : "睡觉";
          sleepButton.addEventListener("click", (event) => {
            event.stopPropagation();
            const api = window.__nwPetSource;
            if (!api) return;
            api.toggleSleep();
            acts.classList.remove("show");
            const actButton = shadow.querySelector("#btnAct");
            if (actButton) actButton.classList.remove("on");
          });
          acts.appendChild(sleepButton);
        }
        let actsTimer = 0;
        const resetActsTimer = () => {
          window.clearTimeout(actsTimer);
          if (!acts.classList.contains("show")) return;
          actsTimer = window.setTimeout(() => {
            if (window.__nwPetSource) window.__nwPetSource.hideActs();
          }, 7000);
        };
        new MutationObserver(resetActsTimer).observe(acts, { attributes: true, attributeFilter: ["class"] });
        shadow.addEventListener("pointerdown", (event) => {
          if (acts.contains(event.target)) resetActsTimer();
        }, true);
      }
    })();
    return booting;
  }

  function setSelected(next) {
    selected = !!next;
    host.classList.toggle("nw-pet-selected", selected);
  }

  function applyCharacter(announce) {
    const character = characters[select.value];
    const api = window.__nwPetSource;
    if (!enabled || !api || !character) return;
    api.setCharacter(character.name, character.image, select.value);
    if (announce) api.react(null, character.greeting, 2800);
  }

  function setEnabled(next) {
    enabled = !!next;
    try { window.localStorage.setItem(ENABLED_KEY, enabled ? "1" : "0"); } catch (error) { /* ignore */ }
    renderToggle();
    if (enabled) boot().then(() => {
      const api = window.__nwPetSource;
      if (enabled && api) {
        applyCharacter(false);
        // 每次启动都回到默认的站立位置，避免上次拖到屏幕外找不到
        api.moveTo(window.innerWidth * 0.78, window.innerHeight * 0.72);
      }
    });
  }

  toggle.addEventListener("click", (event) => {
    event.stopPropagation();
    setEnabled(!enabled);
  });
  select.addEventListener("change", () => {
    try { window.localStorage.setItem(CHARACTER_KEY, select.value); } catch (error) { /* ignore */ }
    applyCharacter(true);
  });

  // 互动面板打开时，点击主页面空白处 = 收起面板并让奶蛙走过去
  document.addEventListener("pointerdown", (event) => {
    if (!enabled || !selected) return;
    const path = event.composedPath ? event.composedPath() : [];
    if (path.includes(host) || path.includes(toggle) || path.includes(picker)) return;
    const api = window.__nwPetSource;
    if (!api) return;
    if (api.isActsOpen()) api.hideActs();
    api.moveTo(event.clientX, event.clientY);
  }, true);

  // 右键取消当前选中的奶蛙：收起动作面板、结束拖动/走路并清掉文本选中
  document.addEventListener("contextmenu", (event) => {
    if (!enabled) return;
    event.preventDefault();
    setSelected(false);
    const api = window.__nwPetSource;
    if (api) api.cancel();
  }, true);

  renderToggle();
  if (enabled) boot().then(() => applyCharacter(false));
})();
