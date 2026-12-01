/* 顶部 Agent 头像与聊天「奶」头像：左键选择互动，右键切换头像 */
(() => {
  "use strict";

  const KEY = "nw_agent_avatar";
  const AVATAR_FILES = { default: null, frog: "ava.png", egg: "egg.png" };
  const SLEEP_FILE = "egg_sleep.png";
  const AVATAR_LABELS = { default: "默认头像", frog: "奶蛙头像", egg: "奶蛋头像" };
  const SAY_HIT = ["惊鸿一瞥", "干嘛戳我", "嗯？", "别戳了啦", "我在呢", "看我干嘛", "今天也要加油鸭", "再戳就生气了"];
  const SAY_NOD = ["嗯嗯", "说得对！", "收到", "嗯…让我想想", "好嘞"];
  const ACTIONS = [
    ["nod", "点头"],
    ["blush", "脸红"],
    ["say", "说话"],
    ["shake", "摇头"],
    ["hop", "弹一下"],
    ["sleep", "睡觉"]
  ];
  let mode = "default";
  try { mode = window.localStorage.getItem(KEY) || "default"; } catch (error) { /* ignore */ }
  if (!["default", "frog", "egg"].includes(mode)) mode = "default";
  let menu = null;
  let actionsMenu = null;
  let bubble = null;
  let bubbleTimer = 0;

  function avatarElements() {
    return [...document.querySelectorAll(".agent-avatar, .msg-avatar")].filter((element) => {
      return element.classList.contains("agent-avatar") || element.classList.contains("msg-avatar-agent") || element.textContent.trim() === "奶";
    });
  }

  function ensureBubble() {
    if (bubble) return bubble;
    bubble = document.createElement("div");
    bubble.id = "nwAvaBubble";
    bubble.hidden = true;
    (document.getElementById("appShell") || document.body).appendChild(bubble);
    return bubble;
  }

  function showBubble(anchor, text, ms) {
    const el = ensureBubble();
    el.textContent = text;
    el.hidden = false;
    const rect = anchor.getBoundingClientRect();
    el.style.left = Math.max(8, Math.min(window.innerWidth - 220, rect.left - 30)) + "px";
    el.style.top = Math.max(8, rect.top - 42) + "px";
    requestAnimationFrame(() => el.classList.add("show"));
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => {
      el.classList.remove("show");
      setTimeout(() => { if (!el.classList.contains("show")) el.hidden = true; }, 180);
    }, ms || 1800);
  }

  function playClass(avatar, className, ms) {
    avatar.classList.remove(className);
    void avatar.offsetWidth;
    avatar.classList.add(className);
    setTimeout(() => avatar.classList.remove(className), ms);
  }

  function blush(avatar, ms) {
    avatar.classList.add("nw-ava-hot");
    setTimeout(() => avatar.classList.remove("nw-ava-hot"), ms || 1100);
  }

  function interact(avatar, kind) {
    if (kind === "nod") {
      playClass(avatar, "nw-ava-nod", 820);
      blush(avatar, 900);
      showBubble(avatar, SAY_NOD[Math.floor(Math.random() * SAY_NOD.length)], 1600);
    } else if (kind === "blush") {
      blush(avatar, 1600);
      showBubble(avatar, "脸好烫…", 1700);
    } else if (kind === "say") {
      showBubble(avatar, SAY_HIT[Math.floor(Math.random() * SAY_HIT.length)], 1800);
    } else if (kind === "shake") {
      playClass(avatar, "nw-ava-shake", 640);
      showBubble(avatar, "不不不", 1600);
    } else if (kind === "sleep") {
      if (mode !== "egg") {
        showBubble(avatar, "换成奶蛋头像再睡吧", 1600);
        return;
      }
      if (avatar.dataset.nwAsleep === "1") {
        wakeAvatar(avatar);
      } else {
        avatar.dataset.nwAsleep = "1";
        avatar.classList.add("nw-avatar-asleep");
        apply(mode);
        showBubble(avatar, "晚安…Zzz", 2200);
      }
    } else {
      playClass(avatar, "nw-ava-hop", 540);
      blush(avatar, 1100);
      showBubble(avatar, "嗖~", 1600);
    }
  }

  function updateSleepVisual(avatar, asleep) {
    let zzz = avatar.querySelector(".nw-ava-zzz");
    if (asleep) {
      if (!zzz) {
        zzz = document.createElement("span");
        zzz.className = "nw-ava-zzz";
        zzz.textContent = "Zzz";
        avatar.appendChild(zzz);
      }
    } else if (zzz) {
      zzz.remove();
    }
  }

  function apply(next) {
    mode = ["default", "frog", "egg"].includes(next) ? next : "default";
    try { window.localStorage.setItem(KEY, mode); } catch (error) { /* ignore */ }
    avatarElements().forEach((avatar) => {
      const old = avatar.querySelector("img.nw-avatar-img");
      if (old) old.remove();
      const oldMore = avatar.querySelector(".nw-avatar-more");
      if (oldMore) oldMore.remove();
      if (!avatar.dataset.nwDefaultText) {
        avatar.dataset.nwDefaultText = avatar.classList.contains("agent-avatar") ? "" : (avatar.textContent.trim() || "奶");
      }
      if (avatar.classList.contains("msg-avatar")) avatar.classList.add("msg-avatar-agent");
      avatar.setAttribute("aria-hidden", "false");
      avatar.setAttribute("role", "button");
      avatar.setAttribute("tabindex", "0");
      avatar.setAttribute("title", "左键选择互动，右键切换头像");
      avatar.classList.toggle("nw-avatar-active", mode !== "default");
      const asleep = mode === "egg" && avatar.dataset.nwAsleep === "1";
      avatar.classList.toggle("nw-avatar-asleep", asleep);
      const file = asleep ? SLEEP_FILE : AVATAR_FILES[mode];
      if (file) {
        if (avatar.classList.contains("msg-avatar")) avatar.textContent = "";
        const img = document.createElement("img");
        img.className = "nw-avatar-img";
        img.src = "./assets/pet/" + file;
        img.alt = "";
        avatar.appendChild(img);
      } else if (avatar.classList.contains("msg-avatar")) {
        avatar.textContent = avatar.dataset.nwDefaultText || "奶";
      }
      updateSleepVisual(avatar, asleep);
      bind(avatar);
    });
    if (menu) {
      menu.querySelectorAll("button[data-avatar-mode]").forEach((button) => {
        button.classList.toggle("is-current", button.dataset.avatarMode === mode);
        button.setAttribute("aria-checked", String(button.dataset.avatarMode === mode));
      });
    }
  }

  function wakeAvatar(avatar) {
    avatar.dataset.nwAsleep = "0";
    avatar.classList.remove("nw-avatar-asleep");
    apply(mode);
    showBubble(avatar, "唔…醒了", 1700);
  }

  function bind(avatar) {
    if (avatar.dataset.nwAvaBound === "1") return;
    avatar.dataset.nwAvaBound = "1";
    avatar.addEventListener("click", (event) => {
      event.stopPropagation();
      if (avatar.dataset.nwAsleep === "1") {
        wakeAvatar(avatar);
        return;
      }
      openActions(avatar);
    });
    avatar.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeActions();
      open(avatar);
    });
  }

  function buildActions() {
    if (actionsMenu) return actionsMenu;
    actionsMenu = document.createElement("div");
    actionsMenu.id = "nwAvaActions";
    actionsMenu.setAttribute("role", "menu");
    actionsMenu.hidden = true;
    const title = document.createElement("div");
    title.className = "nw-avatar-title";
    title.textContent = "和智能体互动";
    actionsMenu.appendChild(title);
    ACTIONS.forEach(([value, label]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.avatarAction = value;
      button.setAttribute("role", "menuitem");
      button.textContent = label;
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        closeActions();
        interact(avatarOwner, value);
      });
      actionsMenu.appendChild(button);
    });
    (document.getElementById("appShell") || document.body).appendChild(actionsMenu);
    actionsMenu.addEventListener("pointerdown", (event) => event.stopPropagation());
    return actionsMenu;
  }

  let avatarOwner = null;

  function positionMenu(panel, anchor) {
    panel.style.left = "0px";
    panel.style.top = "0px";
    const rect = anchor.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
    let top = rect.bottom + 8;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 8);
    panel.style.left = left + "px";
    panel.style.top = top + "px";
  }

  function openActions(anchor) {
    const panel = buildActions();
    avatarOwner = anchor;
    close();
    panel.hidden = false;
    positionMenu(panel, anchor);
  }

  function closeActions() {
    if (actionsMenu) actionsMenu.hidden = true;
  }

  function buildMenu() {
    if (menu) return menu;
    menu = document.createElement("div");
    menu.id = "nwAvatarMenu";
    menu.setAttribute("role", "menu");
    menu.hidden = true;
    const title = document.createElement("div");
    title.className = "nw-avatar-title";
    title.textContent = "切换智能体头像";
    menu.appendChild(title);
    ["default", "frog", "egg"].forEach((value) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.avatarMode = value;
      button.setAttribute("role", "menuitemradio");
      const text = document.createElement("span");
      text.textContent = value === "default" ? "恢复默认头像" : "切换" + AVATAR_LABELS[value];
      const hint = document.createElement("small");
      hint.textContent = value === "default" ? "原头像" : value === "frog" ? "奶蛙" : "奶蛋";
      button.appendChild(text);
      button.appendChild(hint);
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        apply(value);
        close();
      });
      menu.appendChild(button);
    });
    (document.getElementById("appShell") || document.body).appendChild(menu);
    menu.addEventListener("pointerdown", (event) => event.stopPropagation());
    return menu;
  }

  function close() { if (menu) menu.hidden = true; }

  function open(anchor) {
    const panel = buildMenu();
    apply(mode);
    closeActions();
    panel.hidden = false;
    positionMenu(panel, anchor);
    const current = panel.querySelector('button[data-avatar-mode="' + mode + '"]');
    if (current) current.focus({ preventScroll: true });
  }

  document.querySelectorAll(".agent-avatar").forEach((avatar) => {
    avatar.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        openActions(avatar);
      }
    });
  });

  document.addEventListener("pointerdown", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("#nwAvatarMenu, #nwAvaActions, .agent-avatar, .msg-avatar-agent")) return;
    close();
    closeActions();
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      close();
      closeActions();
    }
  });

  if (typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(() => apply(mode));
    [document.getElementById("homeThread"), document.getElementById("serviceThread")].forEach((thread) => {
      if (thread) observer.observe(thread, { childList: true });
    });
  }

  apply(mode);
})();