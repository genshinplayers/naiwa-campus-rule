/* 测试账号自给自足：不依赖演示学生密码（生产可能已被改），自己注册一个临时账号，结束按 {users:[...]} 契约删除并留 .bak */
import fs from 'node:fs';
import path from 'node:path';

export function makeTestUser(auth, root, tag) {
  const file = path.join(root, 'data', 'users.json');
  const username = 'uitest_' + tag + '_' + Date.now();
  const password = 'Test1234!';
  const user = auth.register({ username, password, name: '自动化测试账号', college: '航空航天学院' });
  const cleanup = () => {
    try {
      const db = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!db || !Array.isArray(db.users)) return;
      fs.writeFileSync(file + '.bak-' + Date.now(), JSON.stringify(db, null, 2), { encoding: 'utf8', mode: 0o600 });
      db.users = db.users.filter((u) => u.username !== username);
      fs.writeFileSync(file, JSON.stringify(db, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch (e) { /* 清理失败不影响测试结论 */ }
  };
  return { user, username, password, cleanup };
}
