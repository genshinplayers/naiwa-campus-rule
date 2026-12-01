$bytes = [System.IO.File]::ReadAllBytes('C:\milk folk\refs\notice.docx')
try {
  $r = Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8790/api/ingest' -Method Post -Body $bytes -ContentType 'application/octet-stream' -Headers @{ 'X-Filename' = 'notice.docx' } -TimeoutSec 30
  Write-Output ("STATUS=" + $r.StatusCode)
  Write-Output $r.Content
} catch {
  Write-Output ("ERR=" + $_.Exception.Message)
  if ($_.Exception.Response) {
    $sr = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
    Write-Output $sr.ReadToEnd()
  }
}