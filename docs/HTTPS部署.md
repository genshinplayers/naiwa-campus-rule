# HTTPS 部署记录（IP 证书）

## 结论

- 访问地址：`https://118.126.97.79/`（需腾讯云安全组放行 TCP 443）
- 证书：Let's Encrypt **IP 证书**，SAN 为 `IP Address:118.126.97.79`
- 有效期：约 6 天（160 小时），由 systemd 定时器自动续期
- HTTP 仍保留：`http://118.126.97.79/`，并用于 ACME HTTP-01 验证

## 为什么不用域名

大陆机房对未备案域名做拦截。实测用 `118.126.97.79.sslip.io` 申请时，Let's Encrypt 的验证请求被导向腾讯 DNSPod 的“域名未备案”拦截页（`43.174.224.202`），签发失败。

Let's Encrypt 自 2026-01 起支持给公网 IP 签发证书，因此直接使用 IP，无需域名和备案。

## 组件

- certbot 5.10.0：安装在 `/opt/certbot` 的 Python venv 中  
  （系统 apt 自带的 2.9 不支持 `--ip-address`，已停用其 timer）
- ACME webroot：`/var/www/html`，Nginx 暴露  
  `/.well-known/acme-challenge/`
- 证书路径：`/etc/letsencrypt/live/ip-118-126-97-79/fullchain.pem`
- Nginx：`deploy/nginx-server.conf`（80 + 443 两个 server）
- 续期：`certbot-ip-renew.timer`，每天 03/15 点触发，随机延迟 30 分钟；续期成功后 `systemctl reload nginx`

## 首次签发

```bash
sudo /opt/certbot/bin/certbot certonly \
  --preferred-profile shortlived \
  --webroot -w /var/www/html \
  --ip-address 118.126.97.79 \
  --cert-name ip-118-126-97-79 \
  --non-interactive --agree-tos \
  -m admin@118.126.97.79.sslip.io
```

## 续期检查

```bash
sudo /opt/certbot/bin/certbot renew --dry-run
systemctl list-timers --all | grep certbot
sudo /opt/certbot/bin/certbot certificates
```

## 注意

1. 腾讯云安全组必须放行 TCP 443，否则公网只通 80。
2. IP 证书只有约 6 天有效期；若续期连续失败超过 6 天，HTTPS 会失效。建议加到期监控。
3. 若后续购买并备案了域名，建议改用域名证书（90 天），更稳定。
4. 当前未强制 HTTP → HTTPS 跳转，保留 HTTP 作为兜底；确认稳定后可再加 301。