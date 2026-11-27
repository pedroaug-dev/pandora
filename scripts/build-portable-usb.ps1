<#
.SYNOPSIS
    Empacota o Pandora (Sun Fox Suite) em uma pasta 100% portátil pronta para pendrive USB (Windows 10 & 11 x64).
.EXAMPLE
    .\scripts\build-portable-usb.ps1
    .\scripts\build-portable-usb.ps1 -CopyToDrive "E:"
#>
param(
    [string]$CopyToDrive = ""
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"

Write-Host "=== [1/3] Compilando Frontend (React + Vite + PDF.js Offline) ===" -ForegroundColor Yellow
Push-Location $root
npm run build
Pop-Location

Write-Host "=== [2/3] Compilando Binário Nativo Windows x64 (Pandora.exe offline + ícone Raposa do Sol) ===" -ForegroundColor Yellow
Push-Location (Join-Path $root 'src-tauri')
cargo build --release --features custom-protocol
Pop-Location

$exeSrc = Join-Path $root 'src-tauri\target\release\pandora.exe'
if (-not (Test-Path $exeSrc)) {
    throw "Binário release não encontrado em $exeSrc"
}

Write-Host "=== [3/3] Montando Distribuição Portátil para Pendrive ===" -ForegroundColor Yellow
$outDir = Join-Path $root 'dist-portable\Pandora'
New-Item -ItemType Directory -Force -Path $outDir, (Join-Path $outDir 'engines'), (Join-Path $outDir 'modules'), (Join-Path $outDir 'data') | Out-Null

Copy-Item $exeSrc (Join-Path $outDir 'Pandora.exe') -Force
Set-Content -Path (Join-Path $outDir 'portable.flag') -Value "PANDORA_PORTABLE_USB=1" -Encoding UTF8

# Copy any pre-staged portable engines if present
$localEngines = Join-Path $root 'engines'
if (Test-Path $localEngines) {
    Copy-Item (Join-Path $localEngines '*') (Join-Path $outDir 'engines') -Recurse -Force -ErrorAction SilentlyContinue
}

$readme = @"
============================================================
  PANDORA v1.0.0 — SUN FOX PORTABLE SUITE (Windows 10 & 11)
============================================================

COMO USAR NO PENDRIVE (ZERO RASTROS):
  1. Execute Pandora.exe diretamente deste pendrive.
  2. Todas as configurações, receitas e histórico ficam em .\data\

COMO INSTALAR EM OUTRO COMPUTADOR (OFFLINE, SEM ADMIN):
  1. Abra Pandora.exe do pendrive.
  2. Vá na aba "Pendrive & PC" e clique em "Instalar neste PC Agora".
  3. Isso instala em %LOCALAPPDATA%\Pandora, cria atalhos com a Raposa do Sol
     e ativa o menu do Botão Direito no Windows Explorer!

MOTORES PORTÁTEIS OPCIONAIS (pasta .\engines\):
  - ffmpeg.exe + ffprobe.exe : Conversão de Vídeo/Áudio, 2-Pass MB, Lossless Cut, GIF
  - qpdf.exe                 : Criptografia AES-256 / Desbloqueio de PDF
  - gs\gswin64c.exe          : Conversão oficial PDF/A-2b e recompressão Ghostscript

MÓDULOS PLUG-AND-PLAY OPCIONAIS (pasta .\modules\):
  - modules\office\          : LibreOffice portátil (fallback caso o PC não tenha MS Office)
"@
Set-Content -Path (Join-Path $outDir 'LEIA-ME.txt') -Value $readme -Encoding UTF8

$sizeMb = [math]::Round((Get-Item (Join-Path $outDir 'Pandora.exe')).Length / 1MB, 2)
Write-Host ""
Write-Host "SUCESSO! Pacote portátil pronto em: $outDir" -ForegroundColor Green
Write-Host "Tamanho do executável nativo Pandora.exe: $sizeMb MB" -ForegroundColor Cyan

if ($CopyToDrive -ne "") {
    $cleanDrive = $CopyToDrive.TrimEnd('\')
    $usbDest = Join-Path "$cleanDrive\" "Pandora"
    Write-Host "Copiando Pandora portátil para $usbDest ..." -ForegroundColor Yellow
    New-Item -ItemType Directory -Force -Path $usbDest | Out-Null
    Copy-Item (Join-Path $outDir '*') $usbDest -Recurse -Force
    Write-Host "Pendrive pronto em $usbDest!" -ForegroundColor Green
}
