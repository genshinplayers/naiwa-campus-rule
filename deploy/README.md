# 部署说明

## 前置

- 云服务器：Linux（Ubuntu / Debian / CentOS 均可），已开放 SSH；
- 服务器已安装 **Node.js 18+**（`node -v` 可查）；
- 本机 Windows 自带 `ssh` / `scp` / `tar`；
- 私钥保存为本机文件，例如 `C:\Users\you\.ssh\server_key`。

> **私钥安全**：不要把私钥内容发到聊天、截图或仓库。若已经发过，建议立刻在云厂商控制台更换密钥对，并删除相关图片/消息。

## 一键部署

```powershell
powershell -ExecutionPolicy Bypass -File deploy/deploy.ps1 `
  -ServerHost 1.2.3.4 `
  -User root `
  -Port 22 `
  -KeyPath "C:\Users\you\.ssh\server_key" `
  -RemoteDir "/opt/naiwa-campus-rule"
```

脚本会：

1. 打包项目（排除 `.git / refs / spike / data / uploads / .env / tools`）；
2. 上传到服务器 `/tmp` 并解压到 `-RemoteDir`；
3. 写入并启动 systemd 服务 `naiwa-campus-rule`；
4. 访问 `http://服务器IP:8787/`。

**数据不会被覆盖**：`data/` 与 `uploads/` 不随包上传，升级时保留。

## 配置 token

默认不带 `.env`。需要在服务器上配置 AtomGit / LLM 时：

```bash
sudo nano /opt/naiwa-campus-rule/.env
# 或本地放 .env 后用 -WithEnv 上传
```

```ini
ATOMGIT_OWNER=xuhuaxiao
ATOMGIT_REPO=milk_folk
ATOMGIT_BRANCH=main
ATOMGIT_TOKEN=...
LLM_BASE_URL=...
LLM_MODEL=...
LLM_API_KEY=...
```

然后 `sudo systemctl restart naiwa-campus-rule`。

## 域名 / 80 端口

参考 `deploy/nginx.conf.example`，把 `server_name` 换成你的域名，反代到 `127.0.0.1:8787`；HTTPS 可用 certbot 申请证书。

## 上线检查

- [ ] 访问 `/api/health` 返回 `{"ok":true}`
- [ ] 登录 `admin/admin123` 后立即改密
- [ ] 登录 `student/student123` 后立即改密
- [ ] 学生上传 → 管理员审核 → 启动吸收 → 状态 published
- [ ] 服务器防火墙只开放必要端口（22/80/443；8787 建议只内网）
- [ ] `data/`、`uploads/` 权限仅服务用户可读写
- [ ] AtomGit token 不写进仓库、不打印日志

## 常见问题

- **Node 未安装**：脚本会报错并退出；先装 Node 18+ 再重跑。
- **端口占用**：改 `-AppPort` 或修改 systemd 的 `PORT`。
- **systemd 启动失败**：`sudo journalctl -u naiwa-campus-rule -n 100` 查看日志。
- **上传文件丢失**：确认 `uploads/` 与 `data/` 目录存在且可写。
- **回滚**：保留上一版目录（如 `/opt/naiwa-campus-rule.bak`），停服务后切换目录并重启。