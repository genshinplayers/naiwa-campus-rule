# 奶蛙 · 校园事务规则助手 部署脚本（Windows PowerShell）
#
# 前置：
#   1. 私钥已保存在本机文件（不要把私钥内容发到聊天/仓库）
#   2. 服务器已安装 Node.js 18+（node -v 可查）
#   3. 本机有 ssh / scp / tar（Windows 10+ 自带）
#
# 示例：
#   powershell -ExecutionPolicy Bypass -File deploy/deploy.ps1 `
#     -ServerHost 1.2.3.4 -User root -Port 22 `
#     -KeyPath "C:\Users\you\.ssh\my_server_key" `
#     -RemoteDir "/opt/naiwa-campus-rule"
#
param(
  [Parameter(Mandatory = $true)][string]$ServerHost,
  [string]$User = "root",
  [int]$Port = 22,
  [Parameter(Mandatory = $true)][string]$KeyPath,
  [string]$RemoteDir = "/opt/naiwa-campus-rule",
  [string]$ServiceName = "naiwa-campus-rule",
  [int]$AppPort = 8787,
  [switch]$WithEnv
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$key = (Resolve-Path -LiteralPath $KeyPath).Path
if (-not (Test-Path -LiteralPath $key)) { throw "找不到私钥文件：$KeyPath" }

$sshArgs = @("-i", $key, "-p", "$Port", "-o", "StrictHostKeyChecking=accept-new")
$scpArgs = @("-i", $key, "-P", "$Port", "-o", "StrictHostKeyChecking=accept-new")
$target = "$User@$ServerHost"

$tmp = Join-Path $env:TEMP ("naiwa-deploy-" + [guid]::NewGuid().ToString("N") + ".tar.gz")
New-Item -ItemType Directory -Path (Join-Path $env:TEMP "naiwa-empty") -Force | Out-Null
Write-Output "打包项目（排除 .git / refs / spike / data / uploads / .env）..."
& tar -czf $tmp `
  --exclude=.git --exclude=refs --exclude=spike --exclude=spike-out `
  --exclude=tools --exclude=data --exclude=uploads --exclude=.env `
  --exclude=node_modules --exclude=_auth-test.html `
  -C $root .
if ($LASTEXITCODE -ne 0) { throw "打包失败" }

Write-Output "上传代码包..."
& scp @scpArgs $tmp "${target}:/tmp/naiwa-campus-rule.tar.gz"
if ($LASTEXITCODE -ne 0) { throw "scp 上传失败" }

$serviceFile = Join-Path $env:TEMP "naiwa-campus-rule.service"
$unit = Get-Content -LiteralPath (Join-Path $root "deploy/naiwa.service") -Raw
$unit = $unit.Replace("__APP_DIR__", $RemoteDir).Replace("__PORT__", "$AppPort").Replace("__SERVICE__", $ServiceName)
Set-Content -LiteralPath $serviceFile -Value $unit -Encoding UTF8

Write-Output "安装服务文件..."
& scp @scpArgs $serviceFile "${target}:/tmp/$ServiceName.service"
if ($LASTEXITCODE -ne 0) { throw "scp 服务文件失败" }

$sudo = if ($User -eq "root") { "" } else { "sudo " }
$remote = @"
set -e
$sudo mkdir -p '$RemoteDir'
$sudo tar -xzf /tmp/naiwa-campus-rule.tar.gz -C '$RemoteDir'
$sudo mkdir -p '$RemoteDir/data' '$RemoteDir/uploads'
if ! command -v node >/dev/null 2>&1; then
  echo 'ERROR: 服务器未安装 Node.js 18+，请先安装：https://nodejs.org/'
  exit 2
fi
$sudo cp /tmp/$ServiceName.service /etc/systemd/system/$ServiceName.service
$sudo systemctl daemon-reload
$sudo systemctl enable $ServiceName
$sudo systemctl restart $ServiceName
sleep 1
$sudo systemctl --no-pager --full status $ServiceName | head -n 12 || true
echo '--- health ---'
curl -fsS http://127.0.0.1:$AppPort/api/health || true
"@

if ($WithEnv) {
  if (-not (Test-Path -LiteralPath (Join-Path $root ".env"))) { throw "指定了 -WithEnv，但本地没有 .env" }
  Write-Output "上传 .env（含 AtomGit/LLM token，注意服务器权限）..."
  & scp @scpArgs (Join-Path $root ".env") "${target}:$RemoteDir/.env"
}

Write-Output "远程安装并启动..."
$remote | & ssh @sshArgs $target "bash -s"
if ($LASTEXITCODE -ne 0) { throw "远程安装失败" }

Remove-Item -LiteralPath $tmp, $serviceFile -Force -ErrorAction SilentlyContinue
Write-Output ""
Write-Output "完成。访问：http://$ServerHost`:$AppPort/"
Write-Output "如需 80 端口/域名，可参考 deploy/nginx.conf.example 配置 Nginx 反代。"
Write-Output "上线后请立即修改默认账号 admin/admin123、student/student123。"