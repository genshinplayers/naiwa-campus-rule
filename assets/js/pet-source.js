/* 嵌入原始奶蛙宠物包：使用 Shadow DOM 隔离原包样式与脚本，保留全部动作、拖动和头像互动 */
(() => {
  "use strict";

  const host = document.getElementById("petSourceHost");
  const toggle = document.getElementById("petToggle");
  if (!host || !toggle) return;

  const KEY = "nw_pet_enabled";
  let enabled = false;
  try { enabled = window.localStorage.getItem(KEY) === "1"; } catch (error) { /* ignore */ }
  let selected = enabled;
  let booting = null;
  let shadow = null;

  host.hidden = !enabled;
  host.classList.toggle("nw-pet-off", !enabled);
  host.classList.toggle("nw-pet-selected", selected);
  toggle.classList.toggle("on", enabled);
  toggle.setAttribute("aria-pressed", String(enabled));
  const label = toggle.querySelector(".pet-toggle-label");
  if (label) label.textContent = enabled ? "关闭奶蛙宠物" : "启动奶蛙宠物";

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
        fetch("./assets/pet-source/pet.css?v=20261130-pet22").then((r) => r.text()),
        fetch("./assets/pet-source/pet.html?v=20261130-pet22").then((r) => r.text()),
        fetch("./assets/pet-source/pet.js?v=20261130-pet22").then((r) => r.text())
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
          sleepButton.textContent = "睡觉";
          sleepButton.addEventListener("click", (event) => {
            event.stopPropagation();
            const api = window.__nwPetSource;
            if (!api) return;
            api.toggleSleep();
            sleepButton.textContent = api.isSleeping() ? "起床" : "睡觉";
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

  function setEnabled(next) {
    enabled = !!next;
    try { window.localStorage.setItem(KEY, enabled ? "1" : "0"); } catch (error) { /* ignore */ }
    host.hidden = !enabled;
    host.classList.toggle("nw-pet-off", !enabled);
    setSelected(enabled);
    toggle.classList.toggle("on", enabled);
    toggle.setAttribute("aria-pressed", String(enabled));
    if (label) label.textContent = enabled ? "关闭奶蛙宠物" : "启动奶蛙宠物";
    if (enabled) boot().then(() => {
      const api = window.__nwPetSource;
      if (api) {
        // 每次启动都回到默认的站立位置，避免上次拖到屏幕外找不到
        api.moveTo(window.innerWidth * 0.78, window.innerHeight * 0.72);
      }
    });
  }

  toggle.addEventListener("click", (event) => {
    event.stopPropagation();
    setEnabled(!enabled);
  });

  // 互动面板打开时，点击主页面空白处 = 收起面板并让奶蛙走过去
  document.addEventListener("pointerdown", (event) => {
    if (!enabled || !selected) return;
    const path = event.composedPath ? event.composedPath() : [];
    if (path.includes(host)) return;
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

  if (enabled) boot();
})();