#!/usr/bin/env bash
# 官网索引更新：本机渲染抓取 → 合并服务器已有条目 → 回传。
# 本机需要 Chromium；服务器不需要，也不占内存。
# 用法：bash tools/sync-authority.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/naiwa.pem}"
HOST="${HOST:-ubuntu@118.126.97.79}"
REMOTE_INDEX="/opt/naiwa-campus-rule/data/agent/authority-index.json"
TMP_LOCAL="/tmp/authority-render.json"
TMP_MERGED="/tmp/authority-merged.json"

echo "1/3 渲染抓取（约 3-5 分钟）…"
node "$ROOT/tools/crawl-render.mjs" "$TMP_LOCAL"

echo "2/3 拉取服务器现有索引并合并…"
scp -q -i "$SSH_KEY" "$HOST:$REMOTE_INDEX" /tmp/authority-server.json

python3 - "$TMP_LOCAL" <<'PY'
import json, sys
loc = json.load(open(sys.argv[1]))
srv = json.load(open('/tmp/authority-server.json'))
seen, items = set(), []
for src in (srv.get('items', []), loc.get('items', [])):
    for it in src:
        if not it.get('url') or it['url'] in seen:
            continue
        seen.add(it['url']); items.append(it)
by = {}
for i in items: by[i['site']] = by.get(i['site'], 0) + 1
json.dump({'generated_at': loc['generated_at'], 'count': len(items), 'items': items},
          open('/tmp/authority-merged.json', 'w'), ensure_ascii=False, indent=1)
print('合并后', len(items), by)
PY

echo "3/3 回传到服务器…"
scp -q -i "$SSH_KEY" "$TMP_MERGED" "$HOST:$REMOTE_INDEX"
echo "完成。服务会在 5 分钟内自动重载索引（无需重启）。"
