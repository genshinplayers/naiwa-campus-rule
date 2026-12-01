# 规则文件目录

服务器上的规则文件统一放在：

```
/opt/naiwa-campus-rule/rule-files/
```

目录说明：

| 目录 | 用途 |
|---|---|
| `pending/` | 学生上传、等待管理员审核的原始文件 |
| `inbox/` | 已通过审核并完成 AI 吸收的原始文件 |
| `imports/` | 从厦大官网抓取的公开依据原文（HTML/PDF）与提取的 `source.txt` |
| `library/<rule_id>/<version>/` | 解析后的规则包：`rule_pack.json`、`source.md`、`meta.json` |

注意：

- 不要直接修改 `library/` 里的 `rule_pack.json` 而不更新 `rules/index.json`。
- 删除前先备份；数据库中的提交记录在 `data/submissions.json`。
- 该目录已通过 Nginx/Node 静态路径屏蔽，外网不能直接下载。
