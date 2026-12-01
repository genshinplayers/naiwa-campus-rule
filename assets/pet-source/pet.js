
/* =========================================================
   奶蛙桌面宠物
   素材：多视角角色图 → 抠图 → 摆进场景 → JS 状态机驱动
   ========================================================= */

const ASSET = {
  stand : "assets/pet/naiwa_stand.png",
  front : "assets/pet/naiwa_front.png",
  side  : "assets/pet/naiwa_side.png",
  back  : "assets/pet/naiwa_back.png",
  thumbs: "assets/pet/naiwa_thumbs.png",
  fist  : "assets/pet/naiwa_fist.png",
  cross : "assets/pet/naiwa_cross.png",
  think : "assets/pet/naiwa_think.png"
};

const $ = s => document.querySelector(s);
const pet    = $("#pet"),   hit   = $("#hit"),   shadowEl = $("#shadow i"), shadowBox = $("#shadow");
const pivot  = pet.querySelector(".pivot");
const leanEl = pet.querySelector(".lean");
const facingEl = pet.querySelector(".facing");
const bobEl  = pet.querySelector(".bob");
const frontBody = pet.querySelector('img[data-v="front"]');
const sideRigEl = pet.querySelector(".rig-side");
const WF = [...sideRigEl.querySelectorAll(".wf")];
/* 六帧全部预解码：首次走动时如果某一帧还没解码完，那 100ms 就会显示成空白，
   看上去正是「一帧有下半身、一帧没有」。这里提前把六张图拉进解码缓存。 */
try { ["w1","w2","w3","w4","w5","w6"].forEach(function (n) { const im = new Image(); im.src = "assets/pet/" + n + ".png"; if (im.decode) im.decode().catch(function () {}); }); } catch (e) { /* 预加载失败不影响主流程 */ }
const laughEl = pet.querySelector(".laugh");
const LF = [...laughEl.querySelectorAll("img")];
const nodEl = pet.querySelector(".nodbase"), nodHead = pet.querySelector(".nodbase .nh");
const thinkBubbleEl = $("#thinkBubble");
const POSE_ACT = { point: 2200, think: 2900, laugh: 2600, nod: 1500 };
let poseUntil = 0, nodT0 = 0;
let wfIdx = 1;
function showFrame(n){
  if (!WF.length) return;   /* 已改用雪碧图 steps 播放，旧帧元素可不存在 */
  n = ((n % 6) + 6) % 6;
  if (n === wfIdx && WF[n].classList.contains("on")) return;
  WF.forEach((el,k)=> el.classList.toggle("on", k===n));
  wfIdx = n;
}
const bubble = $("#bubble"), card = $("#card"), cardImg = $("#cardImg");
const floatLayer = $("#floatLayer"), floatInner = $("#floatInner");
const fx = $("#fx");

/* ---------------- 状态 ---------------- */
const W = () => window.innerWidth, H = () => window.innerHeight;
const S = {
  x: 0, y: 0, tx: 0, ty: 0,
  baseH: 260, scale: 1,
  mode: "idle",          // idle | walk | drag | react | sleep
  pose: "stand", face: 1,
  sleeping: false, follow: false, sound: true,
  full: 74, mood: 82, energy: 88,
  name: "奶蛙",
  lastTouch: Date.now(), clickBurst: 0, clickTimer: 0
};

/* ---------------- 音效（WebAudio 合成，无外部文件） ---------------- */
let ac = null;
function audio(){
  if (!ac) { try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch(e){ return null; } }
  if (ac.state === "suspended") ac.resume();
  return ac;
}
function tone({f=440, f2=null, t=0.12, type="sine", vol=0.07, delay=0}){
  if (!S.sound) return;
  /* 宠物被关掉（侧栏开关）时彻底静音：容器只是 hidden，循环和音频并不会自己停 */
  if (document.body.classList.contains("nw-pet-off")) return;
  const c = audio(); if (!c) return;
  const o = c.createOscillator(), g = c.createGain();
  const now = c.currentTime + delay;
  o.type = type; o.frequency.setValueAtTime(f, now);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, now + t);
  g.gain.setValueAtTime(0, now);
  g.gain.linearRampToValueAtTime(vol, now + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, now + t);
  o.connect(g).connect(c.destination); o.start(now); o.stop(now + t + 0.02);
}
function sfx(kind){
  if (!S.sound) return;
  if (kind === "pop")  tone({f:520, f2:880, t:0.1, type:"sine", vol:0.06});
  if (kind === "boing"){tone({f:170, f2:330, t:0.18, type:"triangle", vol:0.09});}
  if (kind === "hop")  tone({f:300, f2:620, t:0.14, type:"sine", vol:0.06});
  if (kind === "happy"){tone({f:660,t:0.1,vol:0.05});tone({f:880,t:0.12,vol:0.05,delay:0.09});tone({f:1180,t:0.16,vol:0.04,delay:0.19});}
  if (kind === "crunch"){ for(let i=0;i<3;i++) tone({f:190+Math.random()*90, t:0.07, type:"square", vol:0.045, delay:i*0.1}); }
  if (kind === "zzz")  tone({f:150, f2:90, t:0.7, type:"sine", vol:0.05});
  if (kind === "sleepy"){tone({f:420,f2:300,t:0.3,type:"sine",vol:0.05});}
}

/* ---------------- 尺寸 / 布局 ---------------- */
function layout(){
  S.baseH = Math.max(117, Math.min(H() * 0.169, 182));
  S.x = Math.min(Math.max(S.x, W()*0.04), W()*0.96);
  S.y = Math.min(Math.max(S.y, H()*0.10), H()*0.92);
  S.tx = S.x; S.ty = S.y;
  render(true);
}
function depth(y){ // 越靠下越大
  const t = (y - H()*0.70) / (H()*0.28);
  return 0.68 + Math.max(0, Math.min(1, t)) * 0.42;
}
function render(){
  // 被拎起来时，影子留在"地面"上并变淡
  const gy = Math.min(Math.max(S.y, H()*0.10), H()*0.92);
  const lifted = S.mode === "drag" ? Math.min(1, Math.max(0, (gy - S.y) / (H()*0.22))) : 0;
  S.scale = depth(gy);
  const h = S.baseH * S.scale;
  pet.style.setProperty("--h", h + "px");
  shadowBox.style.setProperty("--h", h + "px");
  card.style.width = Math.min(W()*0.5, h * 0.92) + "px";
  pet.style.transform = `translate3d(${S.x}px, ${S.y}px, 0)`;
  shadowBox.style.transform = `translate3d(${S.x}px, ${gy}px, 0)`;
  shadowEl.style.transform = `translate(-50%,50%) scale(${S.scale * (1 - lifted*0.35)})`;
  shadowEl.style.opacity = (0.85 - lifted * 0.6).toFixed(2);
  floatInner.style.bottom = (h * 1.02 + 14) + "px";
  updateFloatPos();
}
function updateFloatPos(){
  floatLayer.style.transform = `translate3d(${S.x}px, ${S.y}px, 0)`;
}

/* ---------------- 姿态 ---------------- */
function setPose(p, face){
  if (S.pose !== p) { pet.dataset.pose = p; S.pose = p; }
  if (face !== undefined && S.face !== face) {
    S.face = face;
    /* 点头：只有头部层转，身体保持不动 */
  if (S.pose === "nod"){
    const u = Math.min(1, (performance.now() - nodT0) / 1250);
    const a = Math.sin(u * Math.PI * 2.2) * (1 - u * 0.22);
    nodHead.style.transform = `rotate(${(a * 10).toFixed(2)}deg) translateY(${(a * 0.9).toFixed(2)}px)`;
  } else if (nodHead.style.transform) nodHead.style.transform = "rotate(0deg)";

  applyFacing();
  }
}
function setModeAnim(mode){
  bobEl.classList.toggle("walk", mode === "walk");
  bobEl.classList.toggle("idle", mode !== "walk");
}

/* ---------------- 说话 & 表情卡 ---------------- */
let bubbleTimer = 0, cardTimer = 0;
function say(text, ms = 2400){
  bubble.textContent = text;
  bubble.classList.add("show");
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(()=> bubble.classList.remove("show"), ms);
}
function showCard(key, ms = 2100){
  if (!key) { card.classList.remove("show"); return; }
  cardImg.src = ASSET[key];
  requestAnimationFrame(()=> card.classList.add("show"));
  clearTimeout(cardTimer);
  cardTimer = setTimeout(()=> card.classList.remove("show"), ms);
}
function react(key, text, ms){
  showCard(key, ms === undefined ? 2100 : ms);
  if (text) say(text, ms === undefined ? 2400 : ms - 300);
}

/* ---------------- 粒子 ---------------- */
const HEART_SVG = c => `<svg viewBox="0 0 24 24"><path d="M12 21.2l-1.45-1.32C5.4 15.3 2 12.2 2 8.5 2 5.4 4.4 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.7-3.4 6.8-8.55 11.38L12 21.2z" fill="${c}"/></svg>`;
const STAR_SVG = c => `<svg viewBox="0 0 24 24"><path d="M12 2.4l2.3 6.4 6.8.3-5.3 4.2 1.9 6.5-5.7-3.7-5.7 3.7 1.9-6.5L2.9 9.1l6.8-.3z" fill="${c}"/></svg>`;
function spawnHeart(n = 5){
  for (let i = 0; i < n; i++){
    const b = document.createElement("div");
    b.className = "bit";
    const isStar = Math.random() < 0.3;
    const col = isStar ? "#ffd873" : ["#ff7d8a","#ff9db3","#ffc46b"][Math.floor(Math.random()*3)];
    b.innerHTML = isStar ? STAR_SVG(col) : HEART_SVG(col);
    b.style.width = b.style.height = (isStar ? 18 : 26 + Math.random()*10) + "px";
    b.style.filter = "drop-shadow(0 2px 4px rgba(160,90,90,.25))";
    b.style.left = (S.x + (Math.random()-.5) * S.baseH*S.scale*0.6) + "px";
    b.style.top  = (S.y - S.baseH*S.scale*(0.55 + Math.random()*0.35)) + "px";
    b.style.opacity = "0";
    fx.appendChild(b);
    const dx = (Math.random()-.5) * 90, dy = -90 - Math.random()*90, rot = (Math.random()-.5)*60;
    b.animate([
      {transform:"translate(0,0) scale(.4) rotate(0deg)", opacity:0},
      {transform:"translate(0,-14px) scale(1.1) rotate(0deg)", opacity:1, offset:.18},
      {transform:`translate(${dx}px,${dy}px) scale(.9) rotate(${rot}deg)`, opacity:0}
    ], {duration: 1100 + Math.random()*700, easing:"cubic-bezier(.2,.7,.4,1)"})
      .onfinish = () => b.remove();
  }
}
/* 点地面时的水波/沙圈反馈 */
function ripple(x, y){
  const d = document.createElement("div");
  d.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:12px;height:12px;margin:-6px 0 0 -6px;
    border-radius:50%;border:2px solid rgba(255,255,255,.9);pointer-events:none;z-index:4;`;
  fx.appendChild(d);
  d.animate([{transform:"scale(.5)",opacity:.9},{transform:"scale(4.6)",opacity:0}],
            {duration:640,easing:"cubic-bezier(.2,.7,.3,1)"}).onfinish = () => d.remove();
}

function spawnDust(n = 8){
  for (let i = 0; i < n; i++){
    const d = document.createElement("div");
    d.className = "dust";
    d.style.left = (S.x + (Math.random()-.5) * S.baseH*S.scale*0.55) + "px";
    d.style.top  = (S.y - 4) + "px";
    fx.appendChild(d);
    const dx = (Math.random()-.5) * 90, dy = -18 - Math.random()*36;
    d.animate([
      {transform:"translate(0,0) scale(.5)", opacity:.9},
      {transform:`translate(${dx}px,${dy}px) scale(1.5)`, opacity:0}
    ], {duration: 520 + Math.random()*280, easing:"ease-out"}).onfinish = () => d.remove();
  }
}
function spawnZzz(){
  const z = document.createElement("div");
  z.className = "zzz";
  z.textContent = "z";
  z.style.left = (S.x + S.baseH*S.scale*0.16) + "px";
  z.style.top  = (S.y - S.baseH*S.scale*0.52) + "px";
  z.style.fontSize = (18 + Math.random()*8) + "px";
  fx.appendChild(z);
  z.animate([
    {transform:"translate(0,0) scale(.6)", opacity:0},
    {transform:"translate(8px,-22px) scale(1.1)", opacity:.95, offset:.25},
    {transform:`translate(${30+Math.random()*16}px,-86px) scale(1.5)`, opacity:0}
  ], {duration: 2000, easing:"ease-out"}).onfinish = () => z.remove();
}
function popStar(x, y, size = 20){
  const e = document.createElement("div");
  e.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${size}px;height:${size}px;margin:-${size/2}px 0 0 -${size/2}px;`;
  e.innerHTML = STAR_SVG("#ffd873");
  fx.appendChild(e);
  e.animate([{transform:"scale(.2) rotate(0deg)",opacity:0},{transform:"scale(1.2) rotate(40deg)",opacity:1,offset:.3},
             {transform:"scale(1) rotate(70deg)",opacity:1,offset:.6},{transform:"scale(.6) rotate(120deg)",opacity:0}],
             {duration:1000,easing:"ease-out"}).onfinish = () => e.remove();
}

/* ---------------- 数值 ---------------- */
function clampStats(){
  S.full = Math.max(0, Math.min(100, S.full));
  S.mood = Math.max(0, Math.min(100, S.mood));
  S.energy = Math.max(0, Math.min(100, S.energy));
}
function paintStats(){
  clampStats();
  $("#barFull").style.width = S.full + "%";
  $("#barMood").style.width = S.mood + "%";
  $("#barEnergy").style.width = S.energy + "%";
  const w = S.sleeping ? "呼……睡着了" :
            S.full < 25 ? "饿得发昏" :
            S.mood < 30 ? "有点小情绪" :
            S.energy < 25 ? "困得睁不开眼" :
            S.mood > 80 ? "心情不错" : "还行吧";
  $("#moodWord").textContent = w;
}
function save(){
  try{
    localStorage.setItem("naiwa-pet", JSON.stringify({
      n: S.name, f: S.full, m: S.mood, e: S.energy
    }));
  }catch(e){}
}
function load(){
  try{
    const d = JSON.parse(localStorage.getItem("naiwa-pet") || "null");
    if (d){ S.name = d.n || "奶蛙"; S.full = d.f ?? 74; S.mood = d.m ?? 82; S.energy = d.e ?? 88; }
  }catch(e){}
  $("#petName").textContent = S.name;
}

/* ---------------- 行走 / 循环 ---------------- */
let last = performance.now(), idlePoseT = 0, nextWander = 6000 + Math.random()*6000;
let cursor = {x: W()/2, y: H()/2, active: false};

function chooseWalkPose(dx, dy){
  // 走路用侧视形象（原画朝左），靠朝向翻转表现左右
  if (Math.abs(dx) > 5) setPose("stand", dx > 0 ? -1 : 1);
  else if (S.pose !== "stand") setPose("stand", S.face);
}

/* ---------------- 骨骼动作：髋 / 膝 / 踝 / 颈 ---------------- */
const GAIT = { amp: 8.0, cyc: 1.15, foot: 0.62, lift: 10 };  // 髋摆角 / 步频 / 脚掌补偿 / 抬脚(素材px)
const JNT = {
  L: { hip:[186.86,607], knee:[172.5,748], ank:[161.89,854] },
  R: { hip:[370.67,607], knee:[394.5,748], ank:[412.08,853] }
};
const SQUAT_MAX = 14;                                  // 下蹲时髋部下沉(素材像素)
let phase = 0, walkAmt = 0, squat = 0, nodS = 0, act = null, lastFootSide = 0;
let bowNow = 0, skewNow = 0;

/* 双骨 IK：给定髋部下沉量，解出大腿/小腿角度（脚掌落地不动） */
function legIK(side, drop){
  if (drop < 0.6) return [0, 0];
  const {hip, knee, ank} = JNT[side];
  const L1 = Math.hypot(knee[0]-hip[0], knee[1]-hip[1]);
  const L2 = Math.hypot(ank[0]-knee[0], ank[1]-knee[1]);
  const out = side === "L" ? -1 : 1;
  const A = [ank[0] + out * 0.35 * drop, ank[1]];        // 蹲下时两脚略微分开
  const H = [hip[0], hip[1] + drop];
  let d = Math.hypot(A[0]-H[0], A[1]-H[1]);
  d = Math.min(Math.max(d, Math.abs(L1-L2)+0.6), L1+L2-0.6);
  const cosA = Math.max(-1, Math.min(1, (L1*L1 + d*d - L2*L2) / (2*L1*d)));
  const al = Math.acos(cosA), phi = Math.atan2(A[1]-H[1], A[0]-H[0]);
  let best = null, bd = 1e9;
  for (const sgn of [1, -1]){
    const th = phi + sgn*al;
    const kx = H[0] + L1*Math.cos(th), ky = H[1] + L1*Math.sin(th);
    const dd = Math.hypot(kx-knee[0], ky-knee[1]);
    if (dd < bd){ bd = dd; best = [kx, ky, th]; }
  }
  const [kx, ky, th] = best;
  const aTh = th - Math.atan2(knee[1]-hip[1], knee[0]-hip[0]);
  const aSh = Math.atan2(A[1]-ky, A[0]-kx) - Math.atan2(ank[1]-knee[1], ank[0]-knee[0]);
  const D = 180 / Math.PI;
  return [aTh * D, (aSh - aTh) * D];
}

/* 动作片段：nod 点头 / shake 摇头 / squat 蹲下起立 */
function doAct(name, dur){ act = { name, t0: performance.now(), dur }; }

/* 按钮触发的动作：先停下、换到侧姿，再动关节 */
function doAction(name){
  if (S.sleeping) wake();
  S.tx = S.x; S.ty = S.y; S.mode = "idle"; setModeAnim("idle"); idlePoseT = 0;
  showCard(null);
  if (POSE_ACT[name]){                       // 指向 / 思考 / 大笑 / 点头：切整套帧，摆够时间再回站姿
    let face = S.face;
    if (name === "point" && cursor.active) face = cursor.x >= S.x ? 1 : -1;   // 手指朝鼠标那一侧
    if (name === "nod") nodT0 = performance.now();
    setPose(name, face);
    poseUntil = performance.now() + POSE_ACT[name];
    if (name === "laugh") sfx("boing"); else sfx("pop");
    spawnHeart(1);
    return;
  }
  setPose("stand", S.face);
  doAct(name, name === "squat" ? 1300 : 780);
  if (name === "squat"){ sfx("boing"); setTimeout(()=> spawnDust(6), 420); }
  else sfx("pop");
  spawnHeart(1);
}

function applyFacing(){
  const sx = 1 + 0.085 * squat, sy = 1 - 0.14 * squat;
  facingEl.style.transform = `scaleX(${S.face}) scale(${sx.toFixed(3)},${sy.toFixed(3)})`;
}

function stepRig(dt){
  /* 点头 = 整体以脚底为轴向前俯一下；摇头 = 左右歪摆；蹲下 = 整体压扁（脚不离地）
     全部作用在整张图上，没有任何部件的切边，所以不会出现裂缝 */
  let bow = 0, skew = 0, sqT = 0, nodAmt = 0;
  if (act){
    const u = (performance.now() - act.t0) / act.dur;
    if (u >= 1) act = null;
    else if (act.name === "nod"){
      nodAmt = Math.abs(Math.sin(u * Math.PI * 2));
    } else if (act.name === "shake"){
      skew = 5.2 * Math.sin(u * Math.PI * 6) * (1 - u * 0.45);
      bow  = 1.6 * Math.sin(u * Math.PI * 6) * (1 - u * 0.45);
    } else if (act.name === "squat"){
      sqT = u < 0.38 ? u / 0.38 : (u < 0.66 ? 1 : 1 - (u - 0.66) / 0.34);
    }
  }
  sqT = Math.max(0, Math.min(1, sqT));
  squat += (sqT - squat) * Math.min(1, dt / 95);
  nodS  += (nodAmt - nodS) * Math.min(1, dt / 70);

  applyFacing();

  /* 正面：以脚底为轴俯身 + 竖向轻压 */
  frontBody.style.transform =
    `translateX(-50%) rotate(${bow.toFixed(2)}deg) skewX(${skew.toFixed(2)}deg) ` +
    `scaleY(${(1 - 0.05 * nodS).toFixed(3)})`;
  /* 侧姿：同一个俯身曲线（走路时叠加在帧动画上） */
  bowNow = bow - 4.6 * nodS; skewNow = skew;

  /* 落脚扬尘 + 脚步声 */
  const sideNow = Math.sin(sphase) > 0 ? 1 : -1;
  if (sAmt > 0.9 && sideNow !== lastFootSide){
    lastFootSide = sideNow;
    if (Math.random() < 0.55) spawnDust(3);
    tone({f:120 + Math.random()*26, f2:72, t:0.055, type:"triangle", vol:0.03});
  }
}

/* ---------------- 侧姿走路：6 帧整套切换 ---------------- */
const GAITS = { cyc: 2.2 };   /* 6 帧 × 2.2 = 13fps，原来 1.5 只有 9fps，走动会一顿一顿 */
let sphase = 0, sAmt = 0;
function stepSide(dt){
  const moving = S.mode === "walk";
  sAmt += ((moving ? 1 : 0) - sAmt) * Math.min(1, dt / 150);
  if (sAmt < 0.004) sAmt = 0;
  if (moving) sphase += (dt / 1000) * Math.PI * 2 * GAITS.cyc;
  if (sphase > Math.PI * 2) sphase -= Math.PI * 2;

  showFrame(sAmt < 0.06 ? 1 : Math.floor(sphase / (Math.PI * 2) * 6));

  const k = (sideRigEl.offsetHeight || 245) / 900;
  const bob  = -Math.abs(Math.cos(sphase)) * 3.0 * sAmt;
  const sway = Math.sin(sphase) * 0.8 * sAmt;
  sideRigEl.style.transform =
    `translateX(-50%) translateY(${(bob * k).toFixed(2)}px) ` +
    `rotate(${(sway + bowNow).toFixed(2)}deg) skewX(${skewNow.toFixed(2)}deg)`;
}

function tick(t){
  const dt = Math.min(48, t - last); last = t;

  /* 关掉宠物后不再走位、不再触发音效，并挂起音频上下文省电；开关重开即恢复 */
  if (document.body.classList.contains("nw-pet-off")){
    if (ac && ac.state === "running"){ try { ac.suspend(); } catch(e){} }
    requestAnimationFrame(tick);
    return;
  }

  if (S.mode !== "drag" && S.mode !== "sleep" && S.mode !== "react"){
    let tx = S.tx, ty = S.ty;

    if (S.follow && cursor.active && S.mode !== "walk-manual"){
      // 跟随鼠标，停在鼠标下方一点
      tx = cursor.x;
      ty = Math.min(H()*0.93, Math.max(H()*0.70, cursor.y + 12));
    }

    const dx = tx - S.x, dy = ty - S.y;
    const dist = Math.hypot(dx, dy);

    if (dist > 3){
      const speed = (S.follow ? 210 : 165) * (0.75 + 0.35 * S.scale);
      const step = Math.min(dist, speed * dt / 1000);
      S.x += dx / dist * step;
      S.y += dy / dist * step;
      if (S.mode !== "walk"){ S.mode = "walk"; setModeAnim("walk"); }
      chooseWalkPose(dx, dy);
    } else if (S.mode === "walk"){
      S.mode = "idle"; setModeAnim("idle");
      if (Math.random() < 0.5) setPose("stand");
    }
  }

  // 指定姿势到期回站姿
  if (poseUntil && performance.now() > poseUntil){
    poseUntil = 0;
    if (S.pose !== "stand") setPose("stand", S.face);
  }
  // 大笑：三帧循环
  if (S.pose === "laugh"){
    const k = Math.floor((performance.now() % 900) / 150);
    const n = k % LF.length;
    LF.forEach((el,i)=> el.classList.toggle("on", i === n));
  }

  // 思考气泡开关；指向跟随鼠标左右
  if (S.pose === "think" && !thinkBubbleEl.classList.contains("show")){
    const bw = thinkBubbleEl.offsetWidth || 140;
    const off = Math.min(W() - 10 - bw * 0.78, Math.max(10 + bw * 0.22, S.x)) - S.x;
    thinkBubbleEl.style.left = off.toFixed(1) + "px";
  }
  thinkBubbleEl.classList.toggle("show", S.pose === "think");
  if (S.pose === "point" && cursor.active){
    const f = cursor.x >= S.x ? 1 : -1;
    if (f !== S.face){ S.face = f; applyFacing(); }
  }

  // 站立久了回到正面站姿
  if (S.mode === "idle" && !S.sleeping && S.pose !== "stand" && !act && !poseUntil && S.pose !== "point" && S.pose !== "think" && S.pose !== "laugh"){
    idlePoseT += dt;
    if (idlePoseT > 1300){ setPose("stand"); idlePoseT = 0; }
  } else idlePoseT = 0;

  // 随机发呆小动作
  if (S.mode === "idle" && !S.sleeping){
    nextWander -= dt;
    if (nextWander <= 0){
      nextWander = 7000 + Math.random()*9000;
      ambient();
    }
  }

  render();
  stepRig(dt);
  stepSide(dt);
  requestAnimationFrame(tick);
}

function ambient(){
  const r = Math.random();
  if (r < 0.42){                       // 随便逛逛
    S.tx = W()*0.10 + Math.random()*W()*0.80;
    S.ty = H()*0.14 + Math.random()*H()*0.76;
  } else if (r < 0.62){                // 原地蹦一下
    pivot.classList.add("hop"); sfx("hop");
    setTimeout(()=> pivot.classList.remove("hop"), 480);
    if (Math.random() < .5) popStar(S.x, S.y - S.baseH*S.scale*0.9, 20);
  } else if (r < 0.78){                // 冒个想法
    if (S.full < 30) react("think", "……饭。", 2000);
    else if (S.energy < 30) react("think", "好困……", 2000);
    else if (Math.random() < .5) react("think", "蛙生为何如此沉重。", 2200);
    else say(["嗯……","？","今天风不错。","（发呆）"][Math.floor(Math.random()*4)], 1800);
  } else if (r < 0.9){                 // 转身看你 / 点头 / 摇头
    setPose("front", S.face);
    const q = Math.random();
    if (q < 0.34) doAct("nod", 820);
    else if (q < 0.68) doAct("shake", 900);
    else if (Math.random() < .4) say("看我干嘛。", 1600);
  } else {                              // 蹲下再起来
    doAct("squat", 1400);
  }
}

/* ---------------- 交互：拖动 ---------------- */
let drag = null, lastTap = 0, tapTimer = 0;
hit.addEventListener("pointerdown", e => {
  e.preventDefault();
  audio();
  S.lastTouch = Date.now();
  drag = {sx: e.clientX, sy: e.clientY, px: S.x, py: S.y, moved: false, t0: performance.now()};
  S.mode = "drag";
  setModeAnim("idle");
  pet.classList.add("dragging");
  hit.setPointerCapture(e.pointerId);
  setPose("front");
  S.energy -= 0.5;
});

hit.addEventListener("pointermove", e => {
  if (!drag) return;
  const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
  if (Math.hypot(dx, dy) > 6 && !drag.moved){
    drag.moved = true;
    say("哇——", 900);
    sfx("boing");
  }
  if (drag.moved){
    S.x = Math.max(-40, Math.min(W()+40, drag.px + dx));
    S.y = Math.max(H()*0.08, Math.min(H()*0.94, drag.py + dy));
    S.tx = S.x; S.ty = S.y;
    const tilt = Math.max(-14, Math.min(14, dx * 0.08));
    leanEl.style.transform = `rotate(${tilt}deg)`;
    render();
  }
});

function endDrag(e){
  if (!drag) return;
  const wasMoved = drag.moved;
  const quick = performance.now() - drag.t0 < 380;
  pet.classList.remove("dragging");
  leanEl.style.transform = "";
  drag = null;

  if (!wasMoved && quick){
    // 点一下 = 逗它，连点两下 = 撸它
    S.mode = "idle";
    const now = performance.now();
    if (now - lastTap < 340){
      clearTimeout(tapTimer); lastTap = 0;
      petIt();
    } else {
      lastTap = now;
      tapTimer = setTimeout(()=> poke(), 290);
    }
    return;
  }
  // 落地
  S.mode = "idle";
  const gy = Math.min(H()*0.93, Math.max(H()*0.70, S.y));
  S.ty = gy; S.tx = Math.min(W()*0.94, Math.max(W()*0.06, S.x));
  pivot.classList.add("squash");
  spawnDust(10);
  sfx("boing");
  setTimeout(()=> pivot.classList.remove("squash"), 600);
  S.mood += 1; S.lastTouch = Date.now(); paintStats();
}
hit.addEventListener("pointerup", endDrag);
hit.addEventListener("pointercancel", endDrag);

/* ---------------- 交互：点击反应 ---------------- */
const POKE = [
  ["thumbs", "不错，有品位。"],
  ["think",  "嗯……我在思考蛙生。"],
  ["fist",   "今天也要加油蛙！"],
  ["cross",  "别戳了，我在充电。"],
  [null,     "痒。"],
  [null,     "干嘛？"],
  ["thumbs", "你也是，辛苦了。"],
  ["think",  "饿了，但我不说。"]
];

function poke(){
  S.clickBurst++;
  clearTimeout(S.clickTimer);
  S.clickTimer = setTimeout(()=> S.clickBurst = 0, 2600);

  if (S.clickBurst >= 4){
    S.clickBurst = 0;
    react("cross", "住手！再戳我就生气了。", 2400);
    S.mood -= 4; sfx("pop");
  } else {
    const [k, txt] = POKE[Math.floor(Math.random()*POKE.length)];
    react(k, txt);
    sfx("pop"); S.mood += 2;
  }
  pivot.classList.add("hop");
  setTimeout(()=> pivot.classList.remove("hop"), 460);
  S.lastTouch = Date.now(); paintStats();
}

/* ---------------- 摸摸 ---------------- */
function petIt(){
  S.mood = Math.min(100, S.mood + 9);
  S.energy = Math.min(100, S.energy + 2);
  S.lastTouch = Date.now();
  showCard(null);
  say(["呼噜噜……", "再摸摸。", "嗯……舒服。", "这就是幸福吧。"][Math.floor(Math.random()*4)], 2200);
  spawnHeart(6);
  sfx("happy");
  setPose("front");
  doAct(Math.random() < 0.5 ? "nod" : "shake", 900);   // 被摸得直点头 / 舒服到摇头
  paintStats();
}

/* ---------------- 喂食 ---------------- */
let eating = false;
function feed(){
  if (eating) return;
  if (S.sleeping) wake();
  eating = true;
  S.lastTouch = Date.now();
  setPose("front");
  say("有吃的？！", 1200);
  sfx("hop");

  const cookie = document.createElement("div");
  cookie.className = "cookie";
  cookie.textContent = "🍪";
  const fromX = S.x + 120, fromY = Math.max(40, S.y - S.baseH*S.scale*2.2);
  cookie.style.left = fromX + "px"; cookie.style.top = fromY + "px";
  fx.appendChild(cookie);
  const targetY = S.y - S.baseH*S.scale*0.55;
  cookie.animate([
    {transform:"translate(0,0) rotate(-40deg) scale(.8)", opacity:0},
    {transform:`translate(${(S.x-fromX)*0.6}px,${(targetY-fromY)*0.55}px) rotate(120deg) scale(1)`, opacity:1, offset:.55},
    {transform:`translate(${S.x-fromX}px,${targetY-fromY}px) rotate(220deg) scale(.55)`, opacity:0}
  ], {duration: 900, easing:"cubic-bezier(.4,.1,.6,1)"}).onfinish = () => {
    cookie.remove();
    // 吃掉
    S.full = Math.min(100, S.full + 24);
    S.mood = Math.min(100, S.mood + 7);
    paintStats();
    sfx("crunch");
    for (let i = 0; i < 3; i++){
      setTimeout(()=>{
        pivot.classList.add("squash");
        setTimeout(()=> pivot.classList.remove("squash"), 560);
        sfx("crunch");
      }, i * 260);
    }
    setTimeout(()=>{
      const happy = S.full > 92;
      react(happy ? "thumbs" : "fist", happy ? "饱了，很满足。" : "还有吗？", 2100);
      if (happy) spawnHeart(4);
      eating = false;
      save();
    }, 820);
  };
}

/* ---------------- 玩耍 ---------------- */
function play(){
  if (S.sleeping) wake();
  if (S.energy < 8){ react("think", "没力气了，先让我躺会儿。", 2000); return; }
  S.energy -= 9; S.mood = Math.min(100, S.mood + 14); S.full -= 2;
  S.lastTouch = Date.now();
  paintStats();
  setPose("front");
  doAct("squat", 560);                      // 先屈膝蓄力（关节动作）
  setTimeout(()=>{
    pivot.classList.add("jump");
    sfx("hop");
    spawnDust(6);
  }, 430);
  setTimeout(()=> sfx("happy"), 760);
  setTimeout(()=>{
    pivot.classList.remove("jump");
    spawnDust(10);
    react("fist", S.energy < 25 ? "呼……有点喘。" : "看见没，后空翻！", 2000);
    if (S.energy >= 25) spawnHeart(3);
  }, 1120);
  save();
}

/* ---------------- 睡觉 ---------------- */
let zzzTimer = 0;
function sleep(){
  S.sleeping = true;
  S.mode = "sleep";
  pet.classList.add("sleeping");
  pet.classList.remove("dragging");
  bobEl.classList.remove("walk");
  setPose("sleep");
  leanEl.style.transform = "rotate(-3deg)";
  say("晚安……", 1800);
  sfx("zzz");
  clearInterval(zzzTimer);   // 改用帧内自带的 Zzz 动画，避免两套粒子叠加
  $("#btnSleep").classList.add("on");
  document.body.classList.add("sleepy");
  paintStats();
}
function wake(){
  S.sleeping = false;
  S.mode = "idle";
  pet.classList.remove("sleeping");
  clearInterval(zzzTimer);
  $("#btnSleep").classList.remove("on");
  leanEl.style.transform = "";
  setModeAnim("idle");
  say("唔……醒了。", 1500);
  sfx("sleepy");
  document.body.classList.remove("sleepy");
  setPose("stand");
  paintStats();
}

/* ---------------- 场景点击移动 ---------------- */
$("#stage").addEventListener("pointerdown", e => {
  if (e.target.closest("#pet")) return;
  if (e.target.closest(".hud")) return;
  audio();
  const x = e.clientX, y = e.clientY;
    if (S.sleeping) wake();
  S.tx = Math.max(W()*0.07, Math.min(W()*0.93, x));
  S.ty = Math.max(H()*0.10, Math.min(H()*0.92, y));
  ripple(x, y);
  sfx("pop");
});

/* ---------------- 按钮 ---------------- */
$("#btnFeed").onclick  = () => { audio(); feed(); };
$("#btnPet").onclick   = () => { audio(); petIt(); };
$("#btnPlay").onclick  = () => { audio(); play(); };
$("#btnSleep").onclick = () => { audio(); S.sleeping ? wake() : sleep(); };
/* 动作面板 */
const actsEl = $("#acts");
$("#btnAct").onclick = (e) => {
  e.stopPropagation();
  actsEl.classList.toggle("show");
  $("#btnAct").classList.toggle("on", actsEl.classList.contains("show"));
};
actsEl.querySelectorAll("[data-act]").forEach(b => {
  b.onclick = (e) => {
    e.stopPropagation();
    doAction(b.dataset.act);
    actsEl.classList.remove("show");
    $("#btnAct").classList.remove("on");
  };
});
$("#stage").addEventListener("pointerdown", () => {
  actsEl.classList.remove("show");
  $("#btnAct").classList.remove("on");
}, true);

$("#btnFollow").onclick = () => {
  S.follow = !S.follow;
  $("#btnFollow").classList.toggle("on", S.follow);
  say(S.follow ? "跟上你了，别乱跑。" : "我在这儿等你。", 1800);
  sfx("pop");
};
$("#btnSound").onclick = () => {
  S.sound = !S.sound;
  $("#btnSound").classList.toggle("on", S.sound);

  if (S.sound) sfx("pop");
};

/* ---------------- 鼠标视线 ---------------- */
window.addEventListener("pointermove", e => {
  cursor.x = e.clientX; cursor.y = e.clientY; cursor.active = true;
  if (S.mode === "drag" || S.sleeping) return;
  const cx = S.x + W()*0.0, dx = (e.clientX - S.x) / Math.max(240, W()*0.5);
  const dy = (e.clientY - S.y) / Math.max(240, H()*0.5);
  const rot = Math.max(-1, Math.min(1, dx)) * 3.2;
  const shift = Math.max(-1, Math.min(1, dx)) * (S.baseH * S.scale * 0.03);
  leanEl.style.transform = `rotate(${rot}deg) translateX(${shift}px)`;
  if (S.follow){ S.tx = e.clientX; S.ty = Math.min(H()*0.93, Math.max(H()*0.70, e.clientY + 12)); }
});

/* ---------------- 名字 ---------------- */
const nameEl = $("#petName");
nameEl.addEventListener("blur", ()=>{
  const v = nameEl.textContent.trim().slice(0, 8) || "奶蛙";
  nameEl.textContent = v; S.name = v; save();
  S.mood = Math.min(100, S.mood + 2); paintStats();
});
nameEl.addEventListener("keydown", e => { if (e.key === "Enter"){ e.preventDefault(); nameEl.blur(); } });

/* ---------------- 时间流逝 ---------------- */
setInterval(()=>{
  if (S.sleeping){
    S.energy = Math.min(100, S.energy + 3.4);
    S.full -= 0.35;
    S.mood += 0.2;
  } else {
    const idleMin = (Date.now() - S.lastTouch) / 60000;   // 多久没理它
    S.full   -= idleMin > 1 ? 1.15 : 0.85;
    S.mood   -= idleMin > 1.2 ? 1.0 : 0.55;
    S.energy -= 0.45;
    if (S.full < 12 || S.energy < 6) S.mood -= 0.6;
  }
  paintStats();

  // 状态触发小情绪
  if (!S.sleeping){
    if (S.energy < 8 && Math.random() < 0.5){ sleep(); }
    else if (S.full < 18 && Math.random() < 0.35) react("think", "饿……能给我块饼干吗。", 2600);
    else if (S.mood < 22 && Math.random() < 0.3) react("cross", "哼，不理你了。", 2400);
  }
}, 6000);

setInterval(save, 12000);

/* ---------------- 初始化 ---------------- */
function initMotes(){
  const wrap = $("#motes");
  for (let i = 0; i < 16; i++){
    const d = document.createElement("div");
    d.className = "mote";
    const s = 2 + Math.random()*3;
    d.style.width = s + "px"; d.style.height = s + "px";
    d.style.left = (Math.random()*100) + "%";
    d.style.top  = (30 + Math.random()*70) + "%";
    d.style.animationDuration = (9 + Math.random()*10) + "s";
    d.style.animationDelay = (Math.random()*12) + "s";
    wrap.appendChild(d);
  }
}

window.addEventListener("resize", layout);

load();
initMotes();
S.x = W() * 0.78; S.y = H() * 0.72;
S.tx = S.x; S.ty = S.y;
layout();
paintStats();
setPose("stand");
requestAnimationFrame(t => { last = t; tick(t); });

// 开场白
setTimeout(()=>{
  react("thumbs", "我是" + S.name + "，戳我试试。", 3200);
  S.mood = Math.min(100, S.mood + 1); paintStats();
}, 700);

// 预加载表情卡
Object.values(ASSET).forEach(u => { const i = new Image(); i.src = u; });

/* ---------------- 右上角头像：点击反应 + 气泡 + 动作菜单 ---------------- */
(function(){
  const SAY_HIT = ["惊鸿一瞥","干嘛戳我","嗯？","别戳了啦","我在呢","看我干嘛","今天也要加油鸭","再戳就生气了"];
  const SAY_NOD = ["嗯嗯","说得对！","收到","嗯…让我想想","好嘞"];
  const SAY_AUTO = ["海风好舒服~","有点想睡觉…","今天心情不错","要不要摸摸我","太阳晒得暖暖的"];

  document.querySelectorAll(".avaItem").forEach((item)=>{
    const ring = item.querySelector(".avaRing");
    const bub  = item.querySelector(".avaBub");
    const more = item.querySelector(".avaMore");
    const menu = item.querySelector(".avaMenu");
    const isEgg = item.dataset.ava === "egg";
    let bubT = 0, hotT = 0, lastClick = 0, twoT = 0, holdT = 0, held = false;

    function talk(text, ms){
      bub.textContent = text;
      bub.classList.add("show");
      clearTimeout(bubT);
      bubT = setTimeout(()=> bub.classList.remove("show"), ms || 2200);
    }
    function blush(ms){
      ring.classList.add("hot");
      clearTimeout(hotT);
      hotT = setTimeout(()=> ring.classList.remove("hot"), ms || 1200);
    }
    function play(cls, ms){
      ring.classList.remove(cls);
      void ring.offsetWidth;
      ring.classList.add(cls);
      setTimeout(()=> ring.classList.remove(cls), ms);
    }
    function pop(){ if (window.sfx) try{ sfx("pop"); }catch(_){} }

    function act(a){
      if (a === "nod"){ play("nodding", 840); blush(900); talk("嗯嗯"); }
      else if (a === "blush"){ blush(1600); talk("脸好烫…"); }
      else if (a === "say"){ talk(SAY_HIT[(Math.random()*SAY_HIT.length)|0]); }
      else if (a === "shake"){ play("shakey", 640); talk("不不不"); }
      else if (a === "hop"){ play("hop", 540); talk("嗖~"); }
      else if (a === "sleep"){
        const on = ring.classList.toggle("asleep");
        talk(on ? "晚安…Zzz" : "唔…醒了", on ? 2600 : 1600);
      }
      pop();
    }

    ring.addEventListener("click", ()=>{
      if (ring.classList.contains("asleep")){          // 睡着时点一下 = 叫醒
        ring.classList.remove("asleep");
        talk("唔…醒了", 1700);
        pop();
        return;
      }
      const now = Date.now();
      if (now - lastClick < 300){
        clearTimeout(twoT);
        play("nodding", 840); blush(1300);
        talk(SAY_NOD[(Math.random()*SAY_NOD.length)|0]);
        pop();
      } else {
        lastClick = now;
        twoT = setTimeout(()=>{
          play("hop", 540); blush(1100);
          talk(SAY_HIT[(Math.random()*SAY_HIT.length)|0]);
          pop();
        }, 300);
      }
    });
    ring.addEventListener("pointerdown", ()=>{
      ring.classList.add("press");
      held = false;
      clearTimeout(holdT);
      holdT = setTimeout(()=>{
        held = true;
        play("shakey", 620); blush(900);
        talk("哼！别一直按着");
        pop();
      }, 650);
    });
    ["pointerup","pointercancel","pointerleave"].forEach(ev=>
      ring.addEventListener(ev, ()=>{ clearTimeout(holdT); ring.classList.remove("press"); }));
    ring.addEventListener("click", (e)=>{ if (held){ e.stopImmediatePropagation(); held = false; } }, true);

    more.addEventListener("click", (e)=>{ e.stopPropagation(); item.classList.toggle("open"); });
    menu.addEventListener("click", (e)=>{
      const btn = e.target.closest("button[data-a]");
      if (!btn) return;
      item.classList.remove("open");
      act(btn.dataset.a);
    });
    document.addEventListener("pointerdown", (e)=>{
      if (!item.contains(e.target)) item.classList.remove("open");
    }, true);

    setInterval(()=>{
      if (document.hidden) return;
      if (ring.classList.contains("asleep")) return;
      if (Math.random() < 0.45) talk(SAY_AUTO[(Math.random()*SAY_AUTO.length)|0], 2400);
    }, isEgg ? 31000 : 26000);
  });
})();


  window.__nwPetSource = {
    /* 外部联动（Agent 结论）：key ∈ laugh | think | nod，播放对应姿态并冒一句话；拖动中不打断 */
    react: function (key, text, ms) {
      if (S.sleeping) wake();
      if (S.mode === "drag") return;
      const pose = (key === "laugh" || key === "think" || key === "nod") ? key : null;
      if (pose) doAction(pose);
      if (text) say(text, ms || 2400);
    },
    pose: function (name) {
      if (S.sleeping) wake();
      if (S.mode === "drag") return;
      if (typeof doAction === "function") doAction(name);
    },
    moveTo: function(x, y) {
      if (S.sleeping) wake();
      S.tx = Math.max(W() * 0.05, Math.min(W() * 0.95, x));
      S.ty = Math.max(H() * 0.10, Math.min(H() * 0.92, y));
    },
    showActs: function() {
      const panel = $("#acts");
      if (!panel) return;
      panel.classList.add("show");
      const button = $("#btnAct");
      if (button) button.classList.add("on");
    },
    hideActs: function() {
      const panel = $("#acts");
      if (!panel) return;
      panel.classList.remove("show");
      const button = $("#btnAct");
      if (button) button.classList.remove("on");
    },
    toggleSleep: function() {
      if (S.sleeping) wake(); else sleep();
    },
    isSleeping: function() {
      return !!S.sleeping;
    },
    isActsOpen: function() {
      const panel = $("#acts");
      return !!(panel && panel.classList.contains("show"));
    },
    cancel: function() {
      const panel = $("#acts");
      if (panel) panel.classList.remove("show");
      const button = $("#btnAct");
      if (button) button.classList.remove("on");
      if (drag) {
        drag = null;
        pet.classList.remove("dragging");
        S.mode = "idle";
        setModeAnim("idle");
        leanEl.style.transform = "";
      }
      S.tx = S.x;
      S.ty = S.y;
      if (S.mode === "walk" || S.mode === "walk-manual") {
        S.mode = "idle";
        setModeAnim("idle");
      }
      if (window.getSelection) window.getSelection().removeAllRanges();
    }
  };

  const __hit = $("#hit");
  if (__hit) {
    __hit.addEventListener("click", function() {
      window.__nwPetSource.showActs();
    });
  }
