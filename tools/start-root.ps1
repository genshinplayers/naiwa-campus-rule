$env:PORT = '8790'
$p = Start-Process -FilePath 'node' -ArgumentList '"C:\milk folk\server\index.js"' -WorkingDirectory 'C:\milk folk' -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 2
Write-Output ("PID=" + $p.Id)
try {
  $r = Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8790/api/health' -TimeoutSec 5
  Write-Output ("HEALTH=" + $r.StatusCode + " " + $r.Content)
} catch {
  Write-Output ("ERR=" + $_.Exception.Message)
}