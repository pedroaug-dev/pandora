use std::fs;
use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::domain::error::{PandoraError, PandoraResult};
use crate::platform::windows::runtime::{hidden_command, local_install_dir, RuntimePaths, APP_VERSION};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstallOptions {
    pub create_desktop_shortcut: bool,
    pub create_start_menu_shortcut: bool,
    pub register_context_menu: bool,
    pub copy_engines: bool,
    pub copy_modules: bool,
    pub copy_user_data: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstallReport {
    pub target_dir: String,
    pub copied_files: usize,
    pub copied_bytes: u64,
    pub shortcuts_created: Vec<String>,
    pub context_menu_registered: bool,
    pub message: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct InstalledMeta {
    version: String,
    installed_at: String,
    source_exe: String,
}

pub fn get_installed_pc_version() -> Option<String> {
    let meta_path = local_install_dir().join("version.json");
    let raw = fs::read_to_string(meta_path).ok()?;
    let meta: InstalledMeta = serde_json::from_str(&raw).ok()?;
    Some(meta.version)
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> PandoraResult<(usize, u64)> {
    if !src.exists() {
        return Ok((0, 0));
    }
    fs::create_dir_all(dst)?;
    let mut files = 0usize;
    let mut bytes = 0u64;
    for entry in WalkDir::new(src).into_iter().filter_map(Result::ok) {
        let rel = entry
            .path()
            .strip_prefix(src)
            .map_err(|e| PandoraError::Windows(e.to_string()))?;
        let target = dst.join(rel);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&target)?;
        } else {
            if let Some(p) = target.parent() {
                fs::create_dir_all(p)?;
            }
            bytes += fs::copy(entry.path(), &target)?;
            files += 1;
        }
    }
    Ok((files, bytes))
}

fn create_windows_shortcut(lnk_path: &Path, target_exe: &Path, description: &str) -> PandoraResult<()> {
    let ps_script = format!(
        "$ws = New-Object -ComObject WScript.Shell; \
         $s = $ws.CreateShortcut('{}'); \
         $s.TargetPath = '{}'; \
         $s.WorkingDirectory = '{}'; \
         $s.IconLocation = '{},0'; \
         $s.Description = '{}'; \
         $s.Save()",
        lnk_path.to_string_lossy().replace('\'', "''"),
        target_exe.to_string_lossy().replace('\'', "''"),
        target_exe
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .to_string_lossy()
            .replace('\'', "''"),
        target_exe.to_string_lossy().replace('\'', "''"),
        description.replace('\'', "''"),
    );

    let out = hidden_command("powershell")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &ps_script])
        .output()?;

    if !out.status.success() {
        return Err(PandoraError::Windows(format!(
            "Falha ao criar atalho: {}",
            String::from_utf8_lossy(&out.stderr)
        )));
    }
    Ok(())
}

#[cfg(windows)]
pub fn is_context_menu_installed() -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    hkcu.open_subkey(r"Software\Classes\*\shell\PandoraSuite")
        .is_ok()
}

#[cfg(not(windows))]
pub fn is_context_menu_installed() -> bool {
    false
}

#[cfg(windows)]
pub fn register_context_menu(exe_path: &Path) -> PandoraResult<()> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let exe_str = exe_path.to_string_lossy().to_string();

    // Clean any legacy pre-v2.1 registry keys if present
    let _ = hkcu.delete_subkey_all("Software\\Classes\\*\\shell\\PandoraSun\x46ox");
    let _ = hkcu.delete_subkey_all("Software\\Classes\\Directory\\shell\\PandoraSun\x46ox");
    let _ = hkcu.delete_subkey_all("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PandoraSun\x46ox");

    // 1. Cascading file context menu (HKCU — requires ZERO admin privileges!)
    let (file_root, _) = hkcu.create_subkey(r"Software\Classes\*\shell\PandoraSuite")?;
    file_root.set_value("MUIVerb", &"Pandora")?;
    file_root.set_value("Icon", &format!("{},0", exe_str))?;
    file_root.set_value("SubCommands", &"")?;

    let sub_actions = [
        ("01_open", "Abrir no Pandora", "--open"),
        ("02_compress", "Comprimir / Otimizar Arquivo", "--action=compress"),
        ("03_pdf", "Enviar para Suíte PDF", "--action=pdf"),
        ("04_scrub", "Limpar Metadados (Privacidade)", "--action=scrub"),
    ];

    for (key_name, label, flag) in sub_actions {
        let sub_path = format!(
            r"Software\Classes\*\shell\PandoraSuite\shell\{}",
            key_name
        );
        let (sub, _) = hkcu.create_subkey(&sub_path)?;
        sub.set_value("MUIVerb", &label)?;
        sub.set_value("Icon", &format!("{},0", exe_str))?;

        let (cmd_key, _) = hkcu.create_subkey(format!(r"{}\command", sub_path))?;
        cmd_key.set_value("", &format!("\"{}\" {} \"%1\"", exe_str, flag))?;
    }

    // 2. Folder context menu for Semantic Compression & Duplicate Scanner
    let (dir_root, _) = hkcu.create_subkey(r"Software\Classes\Directory\shell\PandoraSuite")?;
    dir_root.set_value("MUIVerb", &"Pandora: Compactação Semântica & Utilitários")?;
    dir_root.set_value("Icon", &format!("{},0", exe_str))?;
    let (dir_cmd, _) =
        hkcu.create_subkey(r"Software\Classes\Directory\shell\PandoraSuite\command")?;
    dir_cmd.set_value("", &format!("\"{}\" --action=archive \"%1\"", exe_str))?;

    // 3. Register clean HKCU Uninstall entry (shows up in Windows 10/11 Apps & Features)
    let (uninst, _) = hkcu.create_subkey(
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall\PandoraSuite",
    )?;
    uninst.set_value("DisplayName", &"Pandora — Corporate Document & Media Suite")?;
    uninst.set_value("DisplayVersion", &APP_VERSION)?;
    uninst.set_value("Publisher", &"Pedro Augusto Guimarães Santos")?;
    uninst.set_value("DisplayIcon", &format!("{},0", exe_str))?;
    uninst.set_value(
        "InstallLocation",
        &exe_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .to_string_lossy()
            .to_string(),
    )?;
    uninst.set_value("UninstallString", &format!("\"{}\" --uninstall", exe_str))?;
    uninst.set_value("NoModify", &1u32)?;
    uninst.set_value("NoRepair", &1u32)?;

    Ok(())
}

#[cfg(not(windows))]
pub fn register_context_menu(_exe_path: &Path) -> PandoraResult<()> {
    Ok(())
}

#[cfg(windows)]
pub fn unregister_context_menu() -> PandoraResult<()> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let _ = hkcu.delete_subkey_all(r"Software\Classes\*\shell\PandoraSuite");
    let _ = hkcu.delete_subkey_all(r"Software\Classes\Directory\shell\PandoraSuite");
    let _ = hkcu.delete_subkey_all(
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall\PandoraSuite",
    );
    let _ = hkcu.delete_subkey_all("Software\\Classes\\*\\shell\\PandoraSun\x46ox");
    let _ = hkcu.delete_subkey_all("Software\\Classes\\Directory\\shell\\PandoraSun\x46ox");
    let _ = hkcu.delete_subkey_all("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PandoraSun\x46ox");
    Ok(())
}

#[cfg(not(windows))]
pub fn unregister_context_menu() -> PandoraResult<()> {
    Ok(())
}

pub fn install_to_local_pc(
    runtime: &RuntimePaths,
    options: &InstallOptions,
) -> PandoraResult<InstallReport> {
    let target_dir = local_install_dir();
    fs::create_dir_all(&target_dir)?;

    let target_exe = target_dir.join("Pandora.exe");
    let mut copied_files = 0usize;
    let mut copied_bytes = 0u64;

    // Avoid copying onto itself if already running from installed dir
    let same_exe = runtime
        .exe_path
        .to_string_lossy()
        .eq_ignore_ascii_case(&target_exe.to_string_lossy());

    if !same_exe {
        copied_bytes += fs::copy(&runtime.exe_path, &target_exe)?;
        copied_files += 1;
    }

    // Remove portable.flag in PC installation so it runs in InstalledLocal mode
    let installed_flag = target_dir.join("portable.flag");
    if installed_flag.exists() {
        let _ = fs::remove_file(installed_flag);
    }

    if options.copy_engines && runtime.engines_dir.exists() && !same_exe {
        let (f, b) = copy_dir_recursive(&runtime.engines_dir, &target_dir.join("engines"))?;
        copied_files += f;
        copied_bytes += b;
    }

    if options.copy_modules && runtime.modules_dir.exists() && !same_exe {
        let (f, b) = copy_dir_recursive(&runtime.modules_dir, &target_dir.join("modules"))?;
        copied_files += f;
        copied_bytes += b;
    }

    if options.copy_user_data && runtime.data_dir.exists() && !same_exe {
        let (f, b) = copy_dir_recursive(&runtime.data_dir, &target_dir.join("data"))?;
        copied_files += f;
        copied_bytes += b;
    }

    let meta = InstalledMeta {
        version: APP_VERSION.to_string(),
        installed_at: chrono::Local::now().to_rfc3339(),
        source_exe: runtime.exe_path.to_string_lossy().to_string(),
    };
    fs::write(
        target_dir.join("version.json"),
        serde_json::to_string_pretty(&meta)?,
    )?;

    let mut shortcuts = Vec::new();
    if options.create_desktop_shortcut {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let desktop_lnk = PathBuf::from(&profile).join("Desktop").join("Pandora.lnk");
            if create_windows_shortcut(
                &desktop_lnk,
                &target_exe,
                "Pandora — Suíte Portátil de PDF, Compressão e Mídia",
            )
            .is_ok()
            {
                shortcuts.push(desktop_lnk.to_string_lossy().to_string());
            }
        }
    }

    if options.create_start_menu_shortcut {
        if let Ok(appdata) = std::env::var("APPDATA") {
            let start_dir = PathBuf::from(appdata)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs");
            let _ = fs::create_dir_all(&start_dir);
            let start_lnk = start_dir.join("Pandora.lnk");
            if create_windows_shortcut(
                &start_lnk,
                &target_exe,
                "Pandora — Suíte Portátil de PDF, Compressão e Mídia",
            )
            .is_ok()
            {
                shortcuts.push(start_lnk.to_string_lossy().to_string());
            }
        }
    }

    let mut context_menu_registered = false;
    if options.register_context_menu {
        register_context_menu(&target_exe)?;
        context_menu_registered = true;
    }

    Ok(InstallReport {
        target_dir: target_dir.to_string_lossy().to_string(),
        copied_files,
        copied_bytes,
        shortcuts_created: shortcuts,
        context_menu_registered,
        message: format!(
            "Pandora v{} instalado offline em {} (sem exigir permissão de administrador).",
            APP_VERSION,
            target_dir.display()
        ),
    })
}

pub fn export_to_usb_drive(runtime: &RuntimePaths, drive_letter: &str) -> PandoraResult<InstallReport> {
    let clean_drive = drive_letter.trim().trim_end_matches('\\').trim_end_matches('/');
    let root = PathBuf::from(format!("{}\\", clean_drive));
    if !root.exists() {
        return Err(PandoraError::NotFound(format!(
            "Unidade USB {} não encontrada.",
            clean_drive
        )));
    }

    let target_dir = root.join("Pandora");
    fs::create_dir_all(&target_dir)?;

    let target_exe = target_dir.join("Pandora.exe");
    let mut copied_files = 0usize;
    let mut copied_bytes = 0u64;

    if !runtime
        .exe_path
        .to_string_lossy()
        .eq_ignore_ascii_case(&target_exe.to_string_lossy())
    {
        copied_bytes += fs::copy(&runtime.exe_path, &target_exe)?;
        copied_files += 1;
    }

    // Write portable.flag so it always launches in 100% zero-footprint portable mode!
    fs::write(
        target_dir.join("portable.flag"),
        "PANDORA_PORTABLE_USB=1\n",
    )?;
    copied_files += 1;

    if runtime.engines_dir.exists() {
        let (f, b) = copy_dir_recursive(&runtime.engines_dir, &target_dir.join("engines"))?;
        copied_files += f;
        copied_bytes += b;
    }
    if runtime.modules_dir.exists() {
        let (f, b) = copy_dir_recursive(&runtime.modules_dir, &target_dir.join("modules"))?;
        copied_files += f;
        copied_bytes += b;
    }
    if runtime.data_dir.exists() {
        let (f, b) = copy_dir_recursive(&runtime.data_dir, &target_dir.join("data"))?;
        copied_files += f;
        copied_bytes += b;
    }

    // Helpful README on USB root
    let readme = format!(
        "Pandora v{} — Corporate Document & Media Suite\r\n\
         Copyright (c) 2026 Pedro Augusto Guimarães Santos. Todos os direitos reservados.\r\n\
         =============================================================================\r\n\
         1. Execute Pandora.exe diretamente deste pendrive (zero instalação, sem deixar rastros).\r\n\
         2. Para instalar neste computador offline (sem admin), abra o app e vá na aba 'Pendrive e PC'.\r\n\
         3. Pasta engines/: coloque ffmpeg.exe / ffprobe.exe / qpdf.exe para desbloquear vídeo/áudio e PDF/A.\r\n",
        APP_VERSION
    );
    let _ = fs::write(target_dir.join("LEIA-ME.txt"), readme);

    Ok(InstallReport {
        target_dir: target_dir.to_string_lossy().to_string(),
        copied_files,
        copied_bytes,
        shortcuts_created: Vec::new(),
        context_menu_registered: false,
        message: format!(
            "Pandora portátil exportado com sucesso para {}!",
            target_dir.display()
        ),
    })
}

pub fn uninstall_from_local_pc(runtime: &RuntimePaths) -> PandoraResult<String> {
    unregister_context_menu()?;

    if let Ok(profile) = std::env::var("USERPROFILE") {
        let _ = fs::remove_file(PathBuf::from(&profile).join("Desktop").join("Pandora.lnk"));
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        let _ = fs::remove_file(
            PathBuf::from(appdata)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs")
                .join("Pandora.lnk"),
        );
    }

    let install_dir = local_install_dir();
    let running_from_install = runtime
        .base_dir
        .to_string_lossy()
        .eq_ignore_ascii_case(&install_dir.to_string_lossy());

    if install_dir.exists() {
        if running_from_install {
            // Schedule cleanup right after process closes
            let _ = hidden_command("cmd")
                .args([
                    "/C",
                    &format!(
                        "ping 127.0.0.1 -n 3 > nul && rmdir /S /Q \"{}\"",
                        install_dir.to_string_lossy()
                    ),
                ])
                .spawn();
            return Ok("Atalhos e menu de contexto removidos. A pasta instalada será apagada automaticamente assim que o Pandora fechar.".to_string());
        } else {
            let _ = fs::remove_dir_all(&install_dir);
        }
    }

    Ok("Pandora desinstalado completamente deste computador (zero rastros no Registro e atalhos removidos).".to_string())
}
