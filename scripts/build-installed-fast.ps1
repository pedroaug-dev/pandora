<#
.SYNOPSIS
    Build rápido incremental (release sem LTO, ~15-25s após aquecimento) direto para o Pandora instalado em %LOCALAPPDATA%\Pandora\Pandora.exe.
    Embute o frontend dist/ nativamente, sem janela de console e com performance total em runtime.
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"

$sw = [System.Diagnostics.Stopwatch]::StartNew()

Write-Host "=== [1/3] Compilando Frontend (React + Vite) ===" -ForegroundColor Yellow
Push-Location $root
npm run build
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "npm run build falhou (exit $LASTEXITCODE)" }
Pop-Location

Write-Host "=== [2/3] Compilando binário release rápido (sem LTO, incremental) ===" -ForegroundColor Yellow
Push-Location (Join-Path $root 'src-tauri')
cargo build --release --features custom-protocol
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "cargo build falhou (exit $LASTEXITCODE)" }
Pop-Location

$exeSrc = Join-Path $root 'src-tauri\target\release\pandora.exe'
if (-not (Test-Path $exeSrc)) {
    throw "Binário release não encontrado em $exeSrc"
}

Write-Host "=== [3/3] Atualizando app instalado (%LOCALAPPDATA%\Pandora\Pandora.exe) ===" -ForegroundColor Yellow
$installDir = Join-Path $env:LOCALAPPDATA 'Pandora'
New-Item -ItemType Directory -Force -Path $installDir | Out-Null
$installExe = Join-Path $installDir 'Pandora.exe'

Stop-Process -Name 'Pandora' -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 500
Copy-Item $exeSrc $installExe -Force

$desktopExe = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Pandora.exe'
if (Test-Path $desktopExe) {
    Copy-Item $exeSrc $desktopExe -Force
}

$sw.Stop()
$sizeMb = [math]::Round((Get-Item $installExe).Length / 1MB, 2)
Write-Host ""
Write-Host "APP INSTALADO ATUALIZADO em $([math]::Round($sw.Elapsed.TotalSeconds, 1))s -> $installExe ($sizeMb MB)" -ForegroundColor Green
