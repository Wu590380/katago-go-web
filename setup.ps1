# KataGo Go Web — 一键下载引擎与模型（Windows）
# 用法：powershell -ExecutionPolicy Bypass -File setup.ps1
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$katago = Join-Path $root 'katago'

Write-Host '=== KataGo Go Web 环境准备 ==='

# 1) KataGo 引擎（缺失时才下载）
if (-not (Test-Path (Join-Path $katago 'bin\katago.exe'))) {
    Write-Host '[*] 下载 KataGo eigen(CPU) 引擎...'
    Invoke-WebRequest 'https://github.com/lightvector/KataGo/releases/download/v1.17.1/katago-v1.17.1-eigen-windows-x64.zip' -OutFile (Join-Path $katago 'katago-win.zip') -UseBasicParsing
    Expand-Archive (Join-Path $katago 'katago-win.zip') (Join-Path $katago 'bin') -Force
    Remove-Item (Join-Path $katago 'katago-win.zip') -Force
} else {
    Write-Host '[✓] eigen 引擎已存在'
}

if (-not (Test-Path (Join-Path $katago 'bin-avx2\katago.exe'))) {
    Write-Host '[*] 下载 KataGo AVX2 引擎（现代 CPU 更快）...'
    Invoke-WebRequest 'https://github.com/lightvector/KataGo/releases/download/v1.17.1/katago-v1.17.1-eigenavx2-windows-x64.zip' -OutFile (Join-Path $katago 'katago-avx2.zip') -UseBasicParsing
    Expand-Archive (Join-Path $katago 'katago-avx2.zip') (Join-Path $katago 'bin-avx2') -Force
    Remove-Item (Join-Path $katago 'katago-avx2.zip') -Force
} else {
    Write-Host '[✓] AVX2 引擎已存在'
}

# 2) 神经网络模型
if (-not (Test-Path (Join-Path $katago 'model-b28.bin.gz'))) {
    Write-Host '[*] 下载 b28 模型（259MB，最强，默认使用）...'
    Invoke-WebRequest 'https://media.katagotraining.org/uploaded/networks/models/kata1/kata1-b28c512nbt-s13255194368-d5935380940.bin.gz' -OutFile (Join-Path $katago 'model-b28.bin.gz') -UseBasicParsing
} else {
    Write-Host '[✓] b28 模型已存在'
}

if (-not (Test-Path (Join-Path $katago 'model.bin.gz'))) {
    Write-Host '[*] 下载 b18 模型（93MB，计分引擎用）...'
    Invoke-WebRequest 'https://media.katagotraining.org/uploaded/networks/models/kata1/kata1-b18c384nbt-s9996604416-d4316597426.bin.gz' -OutFile (Join-Path $katago 'model.bin.gz') -UseBasicParsing
} else {
    Write-Host '[✓] b18 模型已存在'
}

Write-Host ''
Write-Host '=== 完成！启动服务：==='
Write-Host "  cd $(Join-Path $root 'go-web')"
Write-Host '  node server.js'
Write-Host '  浏览器打开 http://127.0.0.1:8787'
