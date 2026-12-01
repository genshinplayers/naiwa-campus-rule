import fs from 'node:fs';
const file = 'assets/css/app.css';
let s = fs.readFileSync(file, 'utf8');

const reps = [
  ['--bg: #f3efe9;', '--bg: #F4F7FB;'],
  ['--bg-2: #ebe4da;', '--bg-2: #EAF1F9;'],
  ['--surface: rgba(255, 253, 250, .78);', '--surface: rgba(255, 255, 255, .84);'],
  ['--surface-solid: #fffdfa;', '--surface-solid: #FFFFFF;'],
  ['--surface-soft: rgba(255, 255, 255, .52);', '--surface-soft: rgba(255, 255, 255, .56);'],
  ['--ink: #211a17;', '--ink: #0F1B2D;'],
  ['--ink-2: #4f443e;', '--ink-2: #3C4A5E;'],
  ['--muted: #73655c;', '--muted: #64748B;'],
  ['--muted-2: #8f7f74;', '--muted-2: #8A98AC;'],
  ['--line: rgba(72, 50, 42, .11);', '--line: rgba(15, 27, 45, .10);'],
  ['--line-strong: rgba(72, 50, 42, .18);', '--line-strong: rgba(15, 27, 45, .17);'],
  ['--brand: #8f1d2c;', '--brand: #003F88;'],
  ['--brand-2: #b23a48;', '--brand-2: #0052B4;'],
  ['--brand-bright: #c0394b;', '--brand-bright: #00A3E0;'],
  ['--brand-soft: #f7e8ea;', '--brand-soft: #E8F0FB;'],
  ['--brand-line: #ecd2d6;', '--brand-line: #CFE0F5;'],
  ['--gold: #b8894b;', '--gold: #E8A317;'],
  ['--gold-deep: #966b34;', '--gold-deep: #B26A00;'],
  ['--gold-soft: #f7efe1;', '--gold-soft: #FFF4E5;'],
  ['--green: #2f7d5c;', '--green: #16A34A;'],
  ['--green-soft: #e8f4ee;', '--green-soft: #E6F4EA;'],
  ['--amber: #a86b12;', '--amber: #B26A00;'],
  ['--amber-soft: #fbf1dd;', '--amber-soft: #FFF4E5;'],
  ['--red: #b02a37;', '--red: #D64545;'],
  ['--red-soft: #fbe9eb;', '--red-soft: #FDECEC;'],
  ['--blue: #2e5f9e;', '--blue: #0052B4;'],
  ['--blue-soft: #eaf1f9;', '--blue-soft: #E8F0FB;'],
  ['--purple: #6d4f93;', '--purple: #4F6BED;'],
  ['--purple-soft: #f1ebf8;', '--purple-soft: #EEF2FF;'],
  ['rgba(48, 31, 24,', 'rgba(15, 27, 45,'],
  ['rgba(143, 29, 44,', 'rgba(0, 63, 136,'],
  ['rgba(184, 137, 75,', 'rgba(0, 163, 224,'],
  ['rgba(111, 20, 33,', 'rgba(0, 63, 136,'],
  ['#6d1220 0%, #8f1d2c 54%, #ad3544 100%', '#002B5C 0%, #003F88 54%, #0052B4 100%'],
  ['#6d1220, #8f1d2c 58%, #ad3544', '#002B5C, #003F88 58%, #0052B4'],
  ['#6f1421', '#002B5C'],
  ['#8f1d2c', '#003F88'],
  ['#ad3544', '#0052B4'],
  ['#2e5f9e', '#0052B4'],
  ['#eaf1f9', '#E8F0FB'],
  ['#f8f4ee 0%, #f1ece4 54%, #ede7df 100%', '#F7FAFE 0%, #EEF4FB 54%, #E7EFF9 100%'],
  ['#f5d9dd, #e4b6be', '#D9E8FA, #B8D3F5'],
  ['#f6ead4, #e6cda0', '#D9F3FB, #A8E4F5'],
  ['#d9eee5, #b8d8ca', '#E3F0FF, #C2DDF7'],
  ['rgba(249, 246, 241, .68)', 'rgba(247, 250, 253, .82)'],
  ['#faf7f2 0%, #f3ede4 58%, #eee7de 100%', '#F7FAFE 0%, #EEF4FB 58%, #E7EFF9 100%'],
  ['--accent: #8f1d2c; --accent-soft: #f8e9eb;', '--accent: #003F88; --accent-soft: #E8F0FB;'],
  ['--accent: #2e5f9e; --accent-soft: #eaf1f9;', '--accent: #0052B4; --accent-soft: #E8F0FB;'],
  ['--accent: #6d4f93; --accent-soft: #f1ebf8;', '--accent: #4F6BED; --accent-soft: #EEF2FF;']
];
for (const [a, b] of reps) s = s.split(a).join(b);

const agentCss = `

/* ---------------- Agent 对话工作台 ---------------- */
.agent-head {
  display: flex; align-items: center; justify-content: space-between; gap: 22px;
  padding: 24px 26px; border-radius: 24px; color: #fff;
  background: radial-gradient(360px 180px at 88% -10%, rgba(255,255,255,.20), transparent 62%), linear-gradient(135deg, #003F88 0%, #0052B4 56%, #0078D4 100%);
  box-shadow: inset 0 1px 0 rgba(255,255,255,.22), 0 24px 50px -30px rgba(0,63,136,.58);
  margin-bottom: 18px; position: relative; overflow: hidden;
}
.agent-head::after { content: ""; position: absolute; width: 220px; height: 220px; right: -70px; bottom: -140px; border-radius: 50%; border: 1px solid rgba(255,255,255,.16); pointer-events: none; }
.agent-identity { display: flex; align-items: center; gap: 14px; min-width: 0; }
.agent-avatar {
  width: 54px; height: 54px; border-radius: 17px; flex: none;
  display: grid; place-items: center; color: #fff;
  background: rgba(255,255,255,.16); border: 1px solid rgba(255,255,255,.28);
  backdrop-filter: blur(8px);
}
.agent-avatar svg { width: 30px; height: 30px; }
.agent-meta { min-width: 0; }
.agent-meta h2, .agent-meta h3 { margin: 0; font-size: 22px; line-height: 1.2; font-weight: 700; letter-spacing: -.02em; }
.agent-meta h2 em, .agent-meta h3 em { font-style: normal; color: #8FD8FF; font-size: .58em; font-weight: 600; letter-spacing: .08em; vertical-align: middle; }
.agent-meta p { margin: 4px 0 0; font-size: 12.5px; color: rgba(255,255,255,.72); }
.agent-online {
  display: inline-flex; align-items: center; gap: 5px; flex: none; margin-left: 2px;
  font-size: 11px; color: #7BE495; background: rgba(123,228,149,.10);
  border: 1px solid rgba(123,228,149,.28); border-radius: 999px; padding: 3px 9px;
}
.agent-online i { width: 6px; height: 6px; border-radius: 50%; background: #7BE495; box-shadow: 0 0 8px #7BE495; }
.agent-head .hero-stats { width: auto; margin: 0; padding: 0; border: 0; gap: 26px; }
.agent-head .hero-stat b { color: #fff; font-size: 22px; }
.agent-head .hero-stat span { color: rgba(255,255,255,.64); }

.agent-thread {
  display: flex; flex-direction: column; gap: 18px;
  min-height: 280px; max-height: 46vh; overflow-y: auto; overscroll-behavior: contain;
  padding: 22px 20px; border: 1px solid var(--line); border-radius: 20px;
  background: linear-gradient(180deg, rgba(255,255,255,.62), rgba(248,251,255,.45));
  margin-bottom: 14px; scrollbar-width: thin; scrollbar-color: rgba(0,63,136,.18) transparent;
}
.agent-thread::-webkit-scrollbar { width: 5px; }
.agent-thread::-webkit-scrollbar-thumb { background: rgba(0,63,136,.16); border-radius: 9px; }
.agent-msg { display: flex; gap: 10px; align-items: flex-start; max-width: 88%; animation: rise .28s var(--ease) both; }
.agent-msg.user { align-self: flex-end; flex-direction: row-reverse; }
.msg-avatar {
  width: 32px; height: 32px; border-radius: 10px; flex: none;
  display: grid; place-items: center; font-size: 12px; font-weight: 700; color: #fff;
  background: linear-gradient(135deg, var(--brand), var(--brand-bright));
  box-shadow: 0 6px 14px -8px rgba(0,63,136,.55);
}
.agent-msg.user .msg-avatar { background: linear-gradient(135deg, #5B8DEF, #8B5CF6); }
.msg-bubble {
  padding: 12px 15px; border-radius: 4px 16px 16px 16px;
  background: #fff; border: 1px solid var(--line); color: var(--ink-2);
  font-size: 13.5px; line-height: 1.8; white-space: pre-wrap; word-break: break-word;
  box-shadow: 0 8px 22px -20px rgba(15,27,45,.35);
}
.agent-msg.user .msg-bubble {
  background: linear-gradient(135deg, var(--brand), var(--brand-2)); color: #fff;
  border-color: transparent; border-radius: 16px 4px 16px 16px;
}
.msg-bubble.is-typing { color: var(--muted); font-style: italic; }
.msg-bubble.is-typing::after { content: " ···"; letter-spacing: 2px; animation: breathe 1.4s ease-in-out infinite; }

.agent-prompts { margin: 0 0 10px; padding: 0; border: 0; background: transparent; }
.agent-prompts .prompt-head { margin-bottom: 8px; }
.agent-prompts .prompt-chip { border-radius: 12px; background: rgba(255,255,255,.82); }
.agent-composer {
  margin: 0 0 14px; border-radius: 18px; padding: 8px;
  background: #fff; border: 1.5px solid var(--line-strong);
  box-shadow: 0 12px 30px -24px rgba(15,27,45,.38);
}
.agent-composer textarea { min-height: 52px; }
.agent-composer .primary { border-radius: 13px; padding: 12px 20px; }
.agent-composer .primary svg { width: 16px; height: 16px; }

.agent-service-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 12px 16px; margin-bottom: 14px;
  border: 1px solid var(--line); border-radius: 16px; background: rgba(255,255,255,.62);
}
.agent-identity.small .agent-avatar { width: 38px; height: 38px; border-radius: 12px; background: linear-gradient(135deg, var(--brand), var(--brand-bright)); border: 0; }
.agent-identity.small .agent-avatar svg { width: 22px; height: 22px; }
.agent-service-bar .agent-meta h3 { font-size: 15px; color: var(--ink); }
.agent-service-bar .agent-meta h3 em { color: var(--brand); font-size: .66em; }
.agent-service-bar .agent-meta p { color: var(--muted); font-size: 11.5px; }
.agent-service-bar .agent-online { color: var(--green); background: var(--green-soft); border-color: rgba(22,163,74,.24); margin: 0; }
.agent-service-bar .agent-online i { background: var(--green); box-shadow: 0 0 6px rgba(22,163,74,.5); }
.small-btn { padding: 7px 12px; font-size: 12px; }
.precheck-tools {
  margin: 4px 0 14px; padding: 11px 14px; border: 1px solid var(--line);
  border-radius: 14px; background: rgba(255,255,255,.46);
}
.precheck-tools summary { cursor: pointer; font-size: 12px; font-weight: 600; color: var(--muted); }
.precheck-tools .facts-form { margin-top: 12px; padding: 0; border: 0; background: transparent; }

@media (max-width: 900px) {
  .agent-head { flex-direction: column; align-items: flex-start; gap: 16px; padding: 20px; }
  .agent-head .hero-stats { gap: 18px; flex-wrap: wrap; }
  .agent-thread { max-height: 42vh; min-height: 220px; }
  .agent-msg { max-width: 94%; }
}
@media (max-width: 620px) {
  .agent-identity { flex-wrap: wrap; }
  .agent-meta h2 { font-size: 19px; }
  .agent-head .hero-stat b { font-size: 19px; }
  .agent-service-bar { flex-direction: column; align-items: flex-start; }
}
`;

s += agentCss;
fs.writeFileSync(file, s, 'utf8');
console.log('RECOLORED_AND_AGENT_CSS_OK');
