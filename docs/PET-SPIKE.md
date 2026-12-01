# 桌面宠物三方 Spike 报告

> **2026-11-26 决策：暂停。** 三方引擎与自建 SVG 木偶均未达到预期效果（轮廓与参考差异明显），按用户要求停止该方向探索。本文档与 `spike/demos/` 仅作存档，不再作为实现依据。

> 日期：2026-11-26｜环境：Windows 10/11、Node v22.23.2、npm 10.9.8、Edge Headless
> 方法：三个候选各做一个「换成奶蛙 + 3 个动作 + 点击回调」的最小 demo，统一用本地 HTTP 服务与 Edge Headless 跑自检，再截图做视觉核对。
> Demo 与产物：`spike/demos/`、`spike/demos/spike-out/`

---

## 1. 结论

**推荐：lively-mascot（MIT）**

理由按权重排序：

1. **唯一一个“形象可深度定制 + 双击可开”同时成立的方案**：纯 SVG/DOM 引擎，零运行时依赖，`file://` 直接可用；
2. 自带 `skills/lively-mascot-image-model/`（图片转模型 Skill），可直接拿奶蛙 PNG 生成 `model.js/css/json`，再人工微调，正好对应你提到的“GitHub 上的 skill”；
3. 引擎原生具备眨眼、视线跟随、2D/3D、40 种情绪、reduced-motion，8 个业务动作只需做映射与少量自定义；
4. 实测通过：3 个动作切换有真实 CSS 动画，点击回调生效，透明背景正常。

**次选：agent-pet（Apache-2.0）**——如果愿意投入精灵图集制作。它的 `setState` 语义与我们的 Agent 状态几乎一一对应，接入最省事，`file://` 也可用；代价是奶蛙必须做成图集（8×9 或自定义 rowsDef），否则动作退化为静态图。

**备选：mimimo（MIT）**——素材最灵活（图片/GIF/帧序列/精灵表），API 也干净；但**双击 `file://` 会失败**（动态 import 被 CORS 拦），必须走服务端或预打包 IIFE；且源码构建要求 Node ≥ 24.11（当前 22.23）。若接受 Full 模式常驻，仍可用。

---

## 2. 实测结果

### 2.1 总表

| 项目 | 版本 / 许可 | Demo 结果 | `file://` 双击 | 运行时依赖 | 体积（raw / gzip） | 换形象方式 |
|---|---|---|---|---|---|---|
| lively-mascot | 0.3.1 / MIT | ✅ 通过 | ✅ 通过 | 0 | JS 49.7 KB / 13.5 KB；CSS 77.7 KB / 10.5 KB | `defineModel()` + 自定义 `render`，可接图片或分层 SVG |
| agent-pet | 0.12.0 / Apache-2.0 | ✅ 通过 | ✅ 通过 | 0（IIFE） | 26.2 KB / 8.1 KB | `imageUrl` + `atlas.rowsDef`（自定义网格） |
| mimimo | 0.1.1 / MIT | ✅ 通过（HTTP） | ❌ 失败 | 0（ESM） | 45.0 KB / 11.9 KB | `states` 支持 image/frames/sprite/gif/video |

### 2.2 各项目自检输出

**lively-mascot**

```json
{
  "ok": true,
  "bodyFound": true,
  "imgFound": true,
  "clickCount": 1,
  "actions": [
    { "id": "10", "cssAnimation": "0.6s ... lively-happy-bounce", "actionAttr": "bounce" },
    { "id": "20", "cssAnimation": "2.5s ... infinite ... lively-thinking", "actionAttr": "work" }
  ]
}
```

- 自定义模型只注册 `body`，未注册的眼睛/嘴部件被引擎自动跳过，不报错；
- `setEmotion('10')` / `('20')` 确实给 `.lively-body` 设置了不同的 CSS 动画；
- 点击图片，回调计数 +1。

**agent-pet**

```json
{
  "ok": true,
  "hostFound": true,
  "spriteFound": true,
  "clickCount": 1,
  "actions": [{ "state": "thinking" }, { "state": "success" }],
  "spriteHtml": "<span class=\"ap-image ap-atlas\" style=\"background-image:url(./assets/naiwa-atlas.svg); background-size:400% 300%\">"
}
```

- 自定义 4 列 × 3 行 atlas 生效（idle / thinking / excited）；
- `setState('thinking'|'success')` 切换行，点击回调 +1；
- Shadow DOM 隔离正常，宿主为 `data-agent-pet-host`，内部用 `.ap-sprite` + `background-position` 驱动帧动画。

**mimimo**

```json
{
  "ok": true,
  "elementFound": true,
  "hasShadow": true,
  "charFound": true,
  "states": ["idle", "thinking", "happy", "success"],
  "actions": [{ "state": "happy" }, { "state": "thinking" }, { "state": "success" }],
  "clickCount": 1
}
```

- `createPet` + 自定义 `states` 正常；`addReaction('click','happy')` 触发 `statechange` 与点击回调；
- **但 `file://` 下报**：`TypeError: Failed to fetch dynamically imported module`。原因是 ESM 动态导入在 `file://` 被 CORS 拦截。

### 2.3 视觉核对（Edge Headless 截图）

| Demo | 结果 |
|---|---|
| lively | 奶蛙透明背景、无白底、比例正常；默认皮肤的外框/阴影会包住图片，需要模型 CSS 覆盖（已在 demo 中修复） |
| agent-pet | 奶蛙完整显示在右下角，气泡正常，无裁切 |
| mimimo | 奶蛙完整显示在右下角，透明背景，无白底；右缘略贴边 |

---

## 3. 接入成本与风险

### lively-mascot

| 项 | 估计 |
|---|---|
| 最小接入（静态图 + 3 动作 + 点击） | 0.5 天（本次 spike 已跑通） |
| 生产级奶蛙模型（分层 SVG：身体/肚/眼/嘴/手/脚） | 1–2 天；用自带 image-model Skill 可压到 0.5–1 天，但需按 Skill 的 QA 清单逐项核对 |
| 8 动作 + 对话联动 | 0.5 天（映射表 + `setEmotion`） |
| 风险 | 静态图方案只有整体动效，必须做分层模型才有“挥手/眨眼/歪头”的真实肢体动作；Skill 生成的是“近似奶蛙”，需人工比对轮廓与五官 |

### agent-pet

| 项 | 估计 |
|---|---|
| 接入 | 0.5 天 |
| 奶蛙图集 | **1–3 天**（8×9 或自定义 4×3；需要逐帧美术或 AI 生成后修帧） |
| 风险 | 没有图集时只能做整体变换（本次 demo 即如此），动作表现力弱；图集体积需控制在 100–200 KB（WebP） |

### mimimo

| 项 | 估计 |
|---|---|
| 接入 | 0.5 天 |
| 预打包 IIFE / 适配 `file://` | 0.5 天 |
| 帧素材 | 1–2 天（可用帧序列或 GIF） |
| 风险 | 源码构建要求 Node ≥ 24.11，当前环境需升级或只用 npm 产物；`file://` 不可用，Lite 模式必须额外打包 |

---

## 4. 推荐落法

### 4.1 首选方案：lively-mascot + 分层奶蛙模型

**状态映射**（先用内置情绪，后续可自定义）：

| 业务状态 | lively 情绪 | 说明 |
|---|---|---|
| 待机 | `02` Idle | 引擎自带呼吸/眨眼 |
| 睡眠 | `00` Sleep | 闲置 3 分钟 |
| 开心/通过 | `10` Happy | 弹跳 |
| 思考/检索中 | `20` Thinking | 持续摇摆 |
| 等待用户补充 | `39` Waiting | 配合追问卡 |
| 完成 | `30` Success | 一次性 |
| 出错/解析失败 | `31` Error | 抖动 + 降饱和 |
| 点击/问候 | `10` 或自定义 `wave` | 自定义情绪可编排 `body/eyes/mouth` 动作 |

**形象生产路线**：

1. 用 `skills/lively-mascot-image-model` 以 `dot-naiwa-0204.png` 为参考生成 `model.js/css/json`；
2. 按 Skill 要求核对：轮廓比例、眼睛位置、肚皮占比、手脚三爪、透明边缘；
3. 补分层：`body`（含肚皮）、`eyes`（虹膜/瞳孔/高光）、`mouth`、`arm-l/arm-r`、`leg-l/leg-r`；
4. 自定义 `wave`（挥手）、`think`（歪头托腮）、`happy`（跳起）三个情绪配方；
5. 接入 `PetAdapter`，业务代码只调 `play(action)`，不碰引擎内部。

**已验证可行的最小实现**（本次 demo）：

```js
LivelyMascot.defineModel({
  id: 'naiwa',
  parts: { body: { actions: LivelyMascot.partActions.body } },
  render(model, container) {
    const body = document.createElement('div');
    body.className = 'lively-body lively-body--naiwa';
    const img = document.createElement('img');
    img.src = '../naiwa.png';
    body.appendChild(img);
    model.registerPart('body', body);
    container.appendChild(body);
  }
});
const mascot = LivelyMascot.createMascot(slot, { type: 'naiwa', size: 220 });
mascot.setEmotion('20');
```

### 4.2 次选：agent-pet + 图集

只在“能拿到/能制作奶蛙图集”时选。接入代码已验证：

```js
AgentPet.configure({
  imageUrl: './assets/naiwa-atlas.svg',
  atlas: {
    cols: 4, rows: 3,
    rowsDef: [
      { index: 0, id: 'idle', frames: 4, fps: 4 },
      { index: 1, id: 'thinking', frames: 4, fps: 6 },
      { index: 2, id: 'excited', frames: 4, fps: 8 }
    ]
  }
});
AgentPet.setState('thinking');
AgentPet.say('正在检索条款…');
```

注意：`AgentPet` 在 `DOMContentLoaded` 后才挂到 `window`，业务脚本需等该事件，或改用 `AgentPet.create()`。

### 4.3 备选：mimimo

只有在“接受 Full 模式 + 预打包”时选。它的 `states` 对 GIF/视频/帧序列支持最好，适合后续做高质量动画；但 `file://` 失败是硬伤。

---

## 5. 复现方式

```powershell
# 1. 启动本地静态服务（零依赖）
node "C:\milk folk\spike\demos\server.mjs" 8787

# 2. 浏览器访问
# http://127.0.0.1:8787/lively/
# http://127.0.0.1:8787/agent-pet/
# http://127.0.0.1:8787/mimimo/

# 3. 一键自检 + 截图（Edge Headless）
node "C:\milk folk\spike\demos\run-spike.mjs"
# 结果：spike/demos/spike-out/summary.json 与三张 png
```

产物：

```text
spike/demos/
├─ lively/            # 自定义模型 + 3 动作 + 点击
├─ agent-pet/         # 自定义 atlas + setState + say
├─ mimimo/            # 自定义 states + click reaction
├─ assets 生成脚本     # tools/make-assets.mjs
├─ run-spike.mjs      # 自检 + 截图
└─ spike-out/         # summary.json / *.png / 完整 DOM
```

---

## 6. 待确认

**是否确定用 lively-mascot 作为底座？**

- 若确定：我把它写进方案 §11.0，并先用 image-model Skill 产出奶蛙 `model.js/css/json` 初稿，等你的规则文件到位后一起进入实现；
- 若选 agent-pet：需要你确认是否能提供/接受制作奶蛙图集；
- 若选 mimimo：需要接受“Lite 模式需预打包、源码构建需 Node 24”。

---

## 7. 附：本次 spike 发现的坑

1. **lively 默认皮肤会给图片套外框/阴影**：自定义模型必须覆盖 `.lively-body` 的 `box-shadow/filter` 与 3D 伪元素，否则透明 PNG 会被金边包住；
2. **agent-pet 的 `window.AgentPet` 在 `DOMContentLoaded` 后才存在**：内联脚本直接调用会 `ReferenceError`；
3. **agent-pet 的角色不是 `<img>`**：是 `.ap-sprite` + `background-image`，自检/自动化要按这个结构找；
4. **mimimo 的 `file://` 不可用**：ESM 动态导入被 CORS 拦，必须 HTTP 服务或预打包；
5. **奶蛙原图是 1024×1024 透明 PNG（440 KB）**：透明通道正常，无需抠图；但直接做图集会膨胀（本次 4×3 SVG 图集 588 KB），生产环境应压成 WebP 或分层 SVG。