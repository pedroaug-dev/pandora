use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use sysinfo::{Disks, System};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use crate::domain::models::{EngineStatus, RemovableDrive, RuntimeMode, SystemOverview};
use crate::domain::storage::PortableStorage;
use crate::platform::windows::{installer, office};

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone)]
pub struct RuntimePaths {
    pub exe_path: PathBuf,
    pub base_dir: PathBuf,
    pub data_dir: PathBuf,
    pub temp_dir: PathBuf,
    pub engines_dir: PathBuf,
    pub modules_dir: PathBuf,
    pub mode: RuntimeMode,
    pub drive_letter: Option<String>,
    pub is_removable_drive: bool,
}

#[cfg(windows)]
pub fn is_drive_removable(path: &Path) -> bool {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;

    let Some(root) = extract_drive_root(path) else {
        return false;
    };
    let wide: Vec<u16> = OsStr::new(&root)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    // DRIVE_REMOVABLE = 2
    unsafe { GetDriveTypeW(wide.as_ptr()) == 2 }
}

#[cfg(not(windows))]
pub fn is_drive_removable(_path: &Path) -> bool {
    false
}

pub fn extract_drive_root(path: &Path) -> Option<String> {
    let s = path.to_string_lossy();
    let cleaned = s.strip_prefix(r"\\?\").unwrap_or(&s);
    let bytes = cleaned.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' {
        let letter = (bytes[0] as char).to_ascii_uppercase();
        return Some(format!("{}:\\", letter));
    }
    None
}

pub fn local_install_dir() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        PathBuf::from(local).join("Pandora")
    } else {
        PathBuf::from("C:\\Users\\Public\\Pandora")
    }
}

impl RuntimePaths {
    pub fn discover() -> Self {
        let exe_path = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("Pandora.exe"));
        let exe_dir = exe_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));

        let drive_letter = extract_drive_root(&exe_path).map(|r| r.chars().take(2).collect());
        let is_removable = is_drive_removable(&exe_path);

        let exe_str = exe_path.to_string_lossy().to_lowercase();
        let is_dev = exe_str.contains("\\target\\debug\\") || exe_str.contains("\\target\\release\\");
        let install_dir = local_install_dir();
        let is_installed_here = exe_dir
            .to_string_lossy()
            .eq_ignore_ascii_case(&install_dir.to_string_lossy());
        let has_portable_flag = exe_dir.join("portable.flag").exists();

        let (mode, base_dir) = if is_dev {
            // In dev mode, use project root's `.pandora-dev` so nothing leaks to system
            let project_base = exe_dir
                .parent()
                .and_then(|p| p.parent())
                .and_then(|p| p.parent())
                .map(|p| p.join(".pandora-runtime"))
                .unwrap_or_else(|| exe_dir.clone());
            (RuntimeMode::DevWorkspace, project_base)
        } else if is_removable {
            (RuntimeMode::PortableUsb, exe_dir.clone())
        } else if is_installed_here && !has_portable_flag {
            (RuntimeMode::InstalledLocal, exe_dir.clone())
        } else {
            (RuntimeMode::PortableFolder, exe_dir.clone())
        };

        let data_dir = base_dir.join("data");
        let temp_dir = base_dir.join("temp");
        let engines_dir = base_dir.join("engines");
        let modules_dir = base_dir.join("modules");

        let _ = fs::create_dir_all(&data_dir);
        let _ = fs::create_dir_all(&temp_dir);

        Self {
            exe_path,
            base_dir,
            data_dir,
            temp_dir,
            engines_dir,
            modules_dir,
            mode,
            drive_letter,
            is_removable_drive: is_removable,
        }
    }

    pub fn resolve_engine(&self, binary_name: &str) -> (Option<PathBuf>, String) {
        // 1. Check local engines/ folder next to Pandora.exe
        let bundled = self.engines_dir.join(binary_name);
        if bundled.exists() {
            return (Some(bundled), "bundled".to_string());
        }
        // Check nested gs/bin or subfolder
        if binary_name.starts_with("gswin") {
            for candidate in [
                self.engines_dir.join("gs").join(binary_name),
                self.engines_dir.join("gs").join("bin").join(binary_name),
            ] {
                if candidate.exists() {
                    return (Some(candidate), "bundled".to_string());
                }
            }
        }
        // 2. Check next to exe directly
        let adjacent = self.base_dir.join(binary_name);
        if adjacent.exists() {
            return (Some(adjacent), "bundled".to_string());
        }
        // 3. Fallback to system PATH
        if let Some(found) = find_in_path(binary_name) {
            return (Some(found), "system_path".to_string());
        }
        (None, "missing".to_string())
    }

    pub fn cleanup_temp(&self) {
        if self.temp_dir.exists() {
            if let Ok(entries) = fs::read_dir(&self.temp_dir) {
                for entry in entries.flatten() {
                    if entry.file_name().to_string_lossy().eq_ignore_ascii_case("webview2") {
                        continue;
                    }
                    let p = entry.path();
                    if p.is_dir() {
                        let _ = fs::remove_dir_all(p);
                    } else {
                        let _ = fs::remove_file(p);
                    }
                }
            }
        }
    }

    pub fn create_scoped_temp_dir(&self, prefix: &str) -> std::io::Result<PathBuf> {
        let dir = self
            .temp_dir
            .join(format!("{}_{}", prefix, uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir)?;
        Ok(dir)
    }
}

pub fn find_in_path(binary: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(binary);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub fn hidden_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

pub fn detect_gpu_encoders(ffmpeg_path: Option<&Path>) -> Vec<String> {
    let Some(ffmpeg) = ffmpeg_path else {
        return Vec::new();
    };
    let output = hidden_command(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .output();
    let Ok(out) = output else {
        return Vec::new();
    };
    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut found = Vec::new();
    for (enc, label) in [
        ("h264_nvenc", "NVIDIA NVENC (H.264)"),
        ("hevc_nvenc", "NVIDIA NVENC (HEVC)"),
        ("h264_qsv", "Intel QuickSync (H.264)"),
        ("h264_amf", "AMD AMF (H.264)"),
    ] {
        if stdout.contains(enc) {
            found.push(label.to_string());
        }
    }
    found
}

fn quick_version(path: &Path, arg: &str) -> Option<String> {
    let out = hidden_command(path).arg(arg).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let first = text
        .lines()
        .find(|l| !l.trim().is_empty())
        .or_else(|| {
            let err = std::str::from_utf8(&out.stderr).ok()?;
            err.lines().find(|l| !l.trim().is_empty())
        })?;
    Some(first.chars().take(72).collect())
}

pub fn list_removable_drives() -> Vec<RemovableDrive> {
    let disks = Disks::new_with_refreshed_list();
    let mut result = Vec::new();
    for disk in disks.list() {
        let mount = disk.mount_point();
        if is_drive_removable(mount) {
            let letter = extract_drive_root(mount)
                .map(|r| r.chars().take(2).collect::<String>())
                .unwrap_or_else(|| mount.to_string_lossy().to_string());
            let label = disk.name().to_string_lossy().to_string();
            let total_gb = (disk.total_space() as f64 / 1_073_741_824.0 * 10.0).round() / 10.0;
            let free_gb = (disk.available_space() as f64 / 1_073_741_824.0 * 10.0).round() / 10.0;
            let has_pandora = mount.join("Pandora").join("Pandora.exe").exists()
                || mount.join("Pandora.exe").exists();
            result.push(RemovableDrive {
                letter,
                label: if label.is_empty() {
                    "Pendrive USB".to_string()
                } else {
                    label
                },
                total_gb,
                free_gb,
                has_pandora,
            });
        }
    }
    result
}

pub fn build_system_overview(
    runtime: &RuntimePaths,
    storage: &PortableStorage,
    launch_args: &[String],
) -> SystemOverview {
    let mut sys = System::new();
    sys.refresh_cpu_all();
    sys.refresh_memory();

    let cpu_brand = sys
        .cpus()
        .first()
        .map(|c| c.brand().trim().to_string())
        .unwrap_or_else(|| "x86_64 CPU".to_string());
    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let total_memory_mb = sys.total_memory() / (1024 * 1024);
    let os_name = System::name().unwrap_or_else(|| "Windows".to_string());
    let os_version = System::long_os_version().unwrap_or_else(|| "Windows 10/11".to_string());

    let (ffmpeg_path, ffmpeg_src) = runtime.resolve_engine("ffmpeg.exe");
    let (ffprobe_path, ffprobe_src) = runtime.resolve_engine("ffprobe.exe");
    let (qpdf_path, qpdf_src) = runtime.resolve_engine("qpdf.exe");
    let (gs_path, gs_src) = runtime.resolve_engine("gswin64c.exe");

    let gpu_encoders = detect_gpu_encoders(ffmpeg_path.as_deref());
    let ms_office_apps = office::detect_ms_office_apps();

    let engines = vec![
        EngineStatus {
            id: "pandora_native".into(),
            name: "Pandora Core (Rust Nativo)".into(),
            available: true,
            source: "bundled".into(),
            path: Some(runtime.exe_path.to_string_lossy().to_string()),
            version: Some(format!("v{}", APP_VERSION)),
            description: "PDF, OxiPNG/JPEG/WebP/ICO, ZIP/7z/TAR, Compactação Semântica, CSV/XLSX/JSON/YAML/XML, BLAKE3, QR Code, OCR Windows".into(),
        },
        EngineStatus {
            id: "ffmpeg".into(),
            name: "FFmpeg (Vídeo & Áudio)".into(),
            available: ffmpeg_path.is_some(),
            source: ffmpeg_src,
            path: ffmpeg_path.as_ref().map(|p| p.to_string_lossy().to_string()),
            version: ffmpeg_path.as_deref().and_then(|p| quick_version(p, "-version")),
            description: "Conversão estilo Format Factory, Compressão 2-Pass por MB, Corte Lossless, GIF/WebP e aceleração GPU.".into(),
        },
        EngineStatus {
            id: "ffprobe".into(),
            name: "FFprobe (Analisador de Mídia)".into(),
            available: ffprobe_path.is_some(),
            source: ffprobe_src,
            path: ffprobe_path.as_ref().map(|p| p.to_string_lossy().to_string()),
            version: None,
            description: "Inspeção instantânea de duração, resolução, bitrate e codecs.".into(),
        },
        EngineStatus {
            id: "qpdf".into(),
            name: "QPDF (Otimização & Criptografia PDF)".into(),
            available: qpdf_path.is_some(),
            source: qpdf_src,
            path: qpdf_path.as_ref().map(|p| p.to_string_lossy().to_string()),
            version: qpdf_path.as_deref().and_then(|p| quick_version(p, "--version")),
            description: "Opcional: linearização rápida web, criptografia AES-256 e desbloqueio avançado de PDFs.".into(),
        },
        EngineStatus {
            id: "ghostscript".into(),
            name: "Ghostscript (PDF/A & Compressão Extrema)".into(),
            available: gs_path.is_some(),
            source: gs_src,
            path: gs_path.as_ref().map(|p| p.to_string_lossy().to_string()),
            version: gs_path.as_deref().and_then(|p| quick_version(p, "--version")),
            description: "Opcional: conversão padrão arquivístico PDF/A-2b e recompressão máxima.".into(),
        },
    ];

    let office_mod_path = office::find_portable_libreoffice(&runtime.modules_dir);
    let ai_vision_dir = runtime.modules_dir.join("ai-vision");
    let ai_audio_dir = runtime.modules_dir.join("ai-audio");

    let optional_modules = vec![
        EngineStatus {
            id: "module_office".into(),
            name: "Módulo Office Portátil".into(),
            available: office_mod_path.is_some() || !ms_office_apps.is_empty(),
            source: if !ms_office_apps.is_empty() {
                "ms_office_com".into()
            } else if office_mod_path.is_some() {
                "module".into()
            } else {
                "missing".into()
            },
            path: office_mod_path.map(|p| p.to_string_lossy().to_string()),
            version: if !ms_office_apps.is_empty() {
                Some(format!("MS Office ({})", ms_office_apps.join(", ")))
            } else {
                None
            },
            description: "Conversão fiel DOCX/XLSX/PPTX → PDF usando MS Office do PC (0 MB) ou modules/office/.".into(),
        },
        EngineStatus {
            id: "module_ai_vision".into(),
            name: "Módulo IA Visão (Offline)".into(),
            available: ai_vision_dir.exists(),
            source: if ai_vision_dir.exists() { "module".into() } else { "missing".into() },
            path: if ai_vision_dir.exists() { Some(ai_vision_dir.to_string_lossy().to_string()) } else { None },
            version: None,
            description: "Plug-in opcional em modules/ai-vision/ para remoção de fundo e upscale offline.".into(),
        },
        EngineStatus {
            id: "module_ai_audio".into(),
            name: "Módulo IA Voz / Whisper (Offline)".into(),
            available: ai_audio_dir.exists(),
            source: if ai_audio_dir.exists() { "module".into() } else { "missing".into() },
            path: if ai_audio_dir.exists() { Some(ai_audio_dir.to_string_lossy().to_string()) } else { None },
            version: None,
            description: "Plug-in opcional em modules/ai-audio/ para transcrição e legendas .srt offline.".into(),
        },
    ];

    let pc_install_dir = local_install_dir();
    let installed_pc_version = installer::get_installed_pc_version();
    let installed_on_pc = pc_install_dir.join("Pandora.exe").exists();
    let update_available_for_pc = installed_on_pc
        && installed_pc_version
            .as_deref()
            .map(|v| v != APP_VERSION)
            .unwrap_or(true)
        && runtime.mode != RuntimeMode::InstalledLocal;

    let history = storage.load_history();
    let total_jobs_run = history.len();
    let total_bytes_saved: i64 = history
        .iter()
        .filter(|h| h.saved_bytes > 0)
        .map(|h| h.saved_bytes)
        .sum();

    SystemOverview {
        app_version: APP_VERSION.to_string(),
        runtime_mode: runtime.mode.clone(),
        exe_path: runtime.exe_path.to_string_lossy().to_string(),
        base_dir: runtime.base_dir.to_string_lossy().to_string(),
        data_dir: runtime.data_dir.to_string_lossy().to_string(),
        drive_letter: runtime.drive_letter.clone(),
        is_removable_drive: runtime.is_removable_drive,
        installed_on_pc,
        installed_pc_path: pc_install_dir.to_string_lossy().to_string(),
        installed_pc_version,
        update_available_for_pc,
        context_menu_installed: installer::is_context_menu_installed(),
        os_name,
        os_version,
        cpu_brand,
        cpu_cores,
        total_memory_mb,
        gpu_encoders,
        ms_office_apps,
        engines,
        optional_modules,
        removable_drives: list_removable_drives(),
        total_jobs_run,
        total_bytes_saved,
        launch_args: launch_args.to_vec(),
    }
}
