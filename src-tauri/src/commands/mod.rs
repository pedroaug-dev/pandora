use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use base64::Engine as _;
use tauri::State;

use crate::domain::error::{PandoraError, PandoraResult};
use crate::domain::models::{
    AppConfig, FileEntryInfo, JobTelemetry, Recipe, SystemOverview,
};
use crate::domain::storage::PortableStorage;
use crate::engines::{
    archive_engine::{self, ArchiveCreateOptions, ArchiveInspectResult},
    data_engine::{
        self, BatchRenameOptions, BatchRenamePreview, DataConvertOptions, DuplicateScanResult,
        QrGenerateResult,
    },
    image_engine::{self, ImageInfo, ImageProcessOptions},
    media_engine::{self, LosslessMediaOptions, MediaConvertOptions, MediaInspectResult},
    pdf_engine::{
        self, CertificateInfo, ImagesToPdfOptions, PageOrderSpec, PdfCompressOptions,
        PdfCropOptions, PdfDiffResult, PdfFormField, PdfFormFillItem, PdfInspectResult,
        PdfOcrOutput, PdfStampOptions, PdfVerifySignaturesResult, PdfVisualOverlay,
        RenderedPageInput,
    },
    pipeline_engine,
};
use crate::platform::windows::{
    installer::{self, InstallOptions, InstallReport},
    ocr::{self, OcrResult},
    office,
    runtime::{self, RuntimePaths},
};

pub struct AppState {
    pub runtime: Arc<RuntimePaths>,
    pub storage: Arc<PortableStorage>,
    pub launch_args: Vec<String>,
}

fn record_job(storage: &PortableStorage, job: JobTelemetry) -> JobTelemetry {
    let _ = storage.append_history(job.clone());
    job
}

// ==========================================
// SYSTEM, PORTABLE USB & INSTALLER COMMANDS
// ==========================================

#[tauri::command]
pub async fn get_system_overview(state: State<'_, AppState>) -> PandoraResult<SystemOverview> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    let args = state.launch_args.clone();
    tokio::task::spawn_blocking(move || runtime::build_system_overview(&rt, &st, &args))
        .await
        .map_err(|e| PandoraError::Windows(e.to_string()))
}

#[tauri::command]
pub async fn get_config(state: State<'_, AppState>) -> PandoraResult<AppConfig> {
    Ok(state.storage.load_config())
}

#[tauri::command]
pub async fn save_config(state: State<'_, AppState>, config: AppConfig) -> PandoraResult<()> {
    state.storage.save_config(&config)
}

#[tauri::command]
pub async fn get_history(state: State<'_, AppState>) -> PandoraResult<Vec<JobTelemetry>> {
    Ok(state.storage.load_history())
}

#[tauri::command]
pub async fn clear_history(state: State<'_, AppState>) -> PandoraResult<()> {
    state.storage.clear_history()
}

#[tauri::command]
pub async fn get_recipes(state: State<'_, AppState>) -> PandoraResult<Vec<Recipe>> {
    Ok(state.storage.load_recipes())
}

#[tauri::command]
pub async fn save_recipes(state: State<'_, AppState>, recipes: Vec<Recipe>) -> PandoraResult<()> {
    state.storage.save_recipes(&recipes)
}

#[tauri::command]
pub async fn inspect_files(paths: Vec<String>) -> PandoraResult<Vec<FileEntryInfo>> {
    tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        for raw in paths {
            let p = Path::new(&raw);
            if let Ok(meta) = fs::metadata(p) {
                out.push(FileEntryInfo {
                    path: raw.clone(),
                    name: p.file_name().unwrap_or_default().to_string_lossy().to_string(),
                    extension: p
                        .extension()
                        .and_then(|e| e.to_str())
                        .unwrap_or("")
                        .to_ascii_lowercase(),
                    size_bytes: meta.len(),
                    is_dir: meta.is_dir(),
                });
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| PandoraError::Windows(e.to_string()))?
}

#[tauri::command]
pub async fn read_file_base64(path: String) -> PandoraResult<String> {
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);
        if !p.exists() {
            return Err(PandoraError::NotFound(path));
        }
        let meta = fs::metadata(p)?;
        if meta.len() > 80 * 1024 * 1024 {
            return Err(PandoraError::InvalidInput(
                "Arquivo muito grande (> 80 MB) para pré-visualização inline.".into(),
            ));
        }
        let bytes = fs::read(p)?;
        Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
    })
    .await
    .map_err(|e| PandoraError::Windows(e.to_string()))?
}

#[tauri::command]
pub async fn install_to_pc(
    state: State<'_, AppState>,
    options: InstallOptions,
) -> PandoraResult<InstallReport> {
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || installer::install_to_local_pc(&rt, &options))
        .await
        .map_err(|e| PandoraError::Windows(e.to_string()))?
}

#[tauri::command]
pub async fn export_to_usb(
    state: State<'_, AppState>,
    drive_letter: String,
) -> PandoraResult<InstallReport> {
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || installer::export_to_usb_drive(&rt, &drive_letter))
        .await
        .map_err(|e| PandoraError::Windows(e.to_string()))?
}

#[tauri::command]
pub async fn uninstall_from_pc(state: State<'_, AppState>) -> PandoraResult<String> {
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || installer::uninstall_from_local_pc(&rt))
        .await
        .map_err(|e| PandoraError::Windows(e.to_string()))?
}

#[tauri::command]
pub async fn toggle_context_menu(
    state: State<'_, AppState>,
    enable: bool,
) -> PandoraResult<bool> {
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        if enable {
            let target = runtime::local_install_dir().join("Pandora.exe");
            let exe = if target.exists() { target } else { rt.exe_path.clone() };
            installer::register_context_menu(&exe)?;
            Ok(true)
        } else {
            installer::unregister_context_menu()?;
            Ok(false)
        }
    })
    .await
    .map_err(|e| PandoraError::Windows(e.to_string()))?
}

#[tauri::command]
pub async fn reveal_in_explorer(path: String) -> PandoraResult<()> {
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);
        if p.is_dir() {
            let _ = runtime::hidden_command("explorer").arg(&path).spawn();
        } else {
            let _ = runtime::hidden_command("explorer")
                .args(["/select,", &path])
                .spawn();
        }
        Ok(())
    })
    .await
    .map_err(|e| PandoraError::Windows(e.to_string()))?
}

#[tauri::command]
pub async fn copy_file_to(src_path: String, dst_path: String) -> PandoraResult<()> {
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&src_path);
        if !src.exists() {
            return Err(PandoraError::NotFound(src_path));
        }
        let dst = Path::new(&dst_path);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(src, dst)?;
        Ok(())
    })
    .await
    .map_err(|e| PandoraError::Windows(e.to_string()))?
}

/// Renders an Office document (.docx/.doc/.pptx/.ppt/.xlsx/.xls) to a cached temporary PDF
/// so Pandora can show a full visual page-by-page preview identical to PDFs before download!
#[tauri::command]
pub async fn render_office_preview_pdf(
    state: State<'_, AppState>,
    input_path: String,
) -> PandoraResult<String> {
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        if !src.exists() {
            return Err(PandoraError::NotFound(input_path));
        }
        let meta = fs::metadata(src)?;
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let cache_key = blake3::hash(
            format!("{}|{}|{}", input_path, meta.len(), mtime).as_bytes(),
        )
        .to_hex()
        .to_string();
        let preview_dir = rt.temp_dir.join("office_previews");
        fs::create_dir_all(&preview_dir)?;
        let out_pdf = preview_dir.join(format!("{}.pdf", &cache_key[..20]));
        if !out_pdf.exists() {
            office::convert_office_to_pdf(src, &out_pdf, &rt.modules_dir)?;
        }
        Ok(out_pdf.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

// ==========================================
// INTERNAL STAGING HELPERS (NO AUTO-DOWNLOAD)
// ==========================================

fn clean_stem(path: &Path, fallback: &str) -> String {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let trimmed = stem.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Resolves an explicit user-chosen output path, or stages the generated artifact inside Pandora's
/// scoped temporary workspace so files are never written automatically to Downloads/source folders
/// before the user clicks the manual Download button.
fn resolve_staged_file(
    rt: &RuntimePaths,
    output_path: Option<String>,
    prefix: &str,
    input_path: &Path,
    suffix: &str,
    ext: &str,
) -> PandoraResult<PathBuf> {
    if let Some(path) = output_path.filter(|s| !s.trim().is_empty()) {
        return Ok(PathBuf::from(path));
    }
    let staging = rt.create_scoped_temp_dir(prefix)?;
    let base = clean_stem(input_path, "arquivo");
    let clean_ext = ext.trim_start_matches('.');
    Ok(staging.join(format!("{}{}.{}", base, suffix, clean_ext)))
}

/// Resolves an explicit user-chosen output directory, or creates a scoped temporary staging folder.
fn resolve_staged_dir(
    rt: &RuntimePaths,
    output_dir: Option<String>,
    prefix: &str,
) -> PandoraResult<PathBuf> {
    if let Some(dir) = output_dir.filter(|s| !s.trim().is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    Ok(rt.create_scoped_temp_dir(prefix)?)
}

// ==========================================
// PDF SUITE COMMANDS (iLovePDF + Adobe Pro)
// ==========================================

#[tauri::command]
pub async fn pdf_inspect(path: String) -> PandoraResult<PdfInspectResult> {
    tokio::task::spawn_blocking(move || pdf_engine::inspect_pdf(Path::new(&path)))
        .await
        .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_merge(
    state: State<'_, AppState>,
    inputs: Vec<String>,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let first = inputs.first().map(Path::new).unwrap_or_else(|| Path::new("documento.pdf"));
        let target = resolve_staged_file(&rt, output_path, "merge", first, "_unido", "pdf")?;
        let job = pdf_engine::merge_pdfs(&inputs, &target)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_remove_pages(
    state: State<'_, AppState>,
    input_path: String,
    pages_expr: String,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let target = resolve_staged_file(&rt, output_path, "remove_pages", src, "_sem_paginas", "pdf")?;
        let job = pdf_engine::remove_pages_pdf(src, &pages_expr, Some(&target))?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_extract_pages(
    state: State<'_, AppState>,
    input_path: String,
    pages_expr: String,
    separate_files: bool,
    output_dir: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let dir = resolve_staged_dir(&rt, output_dir, "extract_pages")?;
        let job = pdf_engine::extract_pages_pdf(
            Path::new(&input_path),
            &pages_expr,
            separate_files,
            Some(&dir),
        )?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_rotate(
    state: State<'_, AppState>,
    inputs: Vec<String>,
    angle_deg: i32,
    page_ranges: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let dir = resolve_staged_dir(&rt, None, "rotate")?;
        let job = pdf_engine::rotate_pdfs(&inputs, angle_deg, page_ranges.as_deref(), Some(&dir))?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_crop(
    state: State<'_, AppState>,
    input_path: String,
    mut options: PdfCropOptions,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let target = resolve_staged_file(
            &rt,
            options.output_path.take(),
            "crop",
            src,
            "_recortado",
            "pdf",
        )?;
        options.output_path = Some(target.to_string_lossy().to_string());
        let job = pdf_engine::crop_pdf(src, &options)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_repair(
    state: State<'_, AppState>,
    input_path: String,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let target = resolve_staged_file(&rt, output_path, "repair", src, "_reparado", "pdf")?;
        let job = pdf_engine::repair_pdf(src, Some(&target), &rt)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_save_rendered_pages(
    state: State<'_, AppState>,
    source_pdf: String,
    pages: Vec<RenderedPageInput>,
    format: String,
    output_dir: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&source_pdf);
        let dir = resolve_staged_dir(&rt, output_dir, "pdf_imgs")?;
        let job = pdf_engine::save_rendered_pdf_pages(src, &pages, &format, &dir)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_to_word(
    state: State<'_, AppState>,
    input_path: String,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let target = resolve_staged_file(&rt, output_path, "pdf_word", src, "", "docx")?;
        let job = pdf_engine::pdf_to_word(src, Some(&target))?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_to_pptx(
    state: State<'_, AppState>,
    source_pdf: String,
    pages: Vec<RenderedPageInput>,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&source_pdf);
        let target = resolve_staged_file(&rt, output_path, "pdf_pptx", src, "", "pptx")?;
        let job = pdf_engine::pdf_pages_to_pptx(src, &pages, Some(&target))?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_to_excel(
    state: State<'_, AppState>,
    input_path: String,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let target = resolve_staged_file(&rt, output_path, "pdf_excel", src, "", "xlsx")?;
        let job = pdf_engine::pdf_to_excel(src, Some(&target))?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_to_markdown(
    state: State<'_, AppState>,
    input_path: String,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let target = resolve_staged_file(&rt, output_path, "pdf_md", src, "", "md")?;
        let job = pdf_engine::pdf_to_markdown(src, Some(&target))?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_ocr_searchable(
    state: State<'_, AppState>,
    source_pdf: String,
    pages: Vec<RenderedPageInput>,
    language: Option<String>,
) -> PandoraResult<PdfOcrOutput> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&source_pdf);
        let target = resolve_staged_file(&rt, None, "pdf_ocr_out", src, "_ocr", "pdf")?;
        let res = pdf_engine::ocr_pdf_make_searchable(
            src,
            &pages,
            language.as_deref(),
            Some(&target),
            &rt,
        )?;
        let _ = st.append_history(res.telemetry.clone());
        Ok(res)
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_forms_inspect(input_path: String) -> PandoraResult<Vec<PdfFormField>> {
    tokio::task::spawn_blocking(move || pdf_engine::inspect_pdf_forms(Path::new(&input_path)))
        .await
        .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_forms_fill(
    state: State<'_, AppState>,
    input_path: String,
    values: Vec<PdfFormFillItem>,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let target = resolve_staged_file(&rt, output_path, "pdf_forms", src, "_preenchido", "pdf")?;
        let job = pdf_engine::fill_pdf_forms(src, &values, Some(&target))?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn html_to_pdf(
    state: State<'_, AppState>,
    source: String,
    is_raw_html: bool,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let started = std::time::Instant::now();
        let out = match output_path.filter(|s| !s.trim().is_empty()) {
            Some(path) => PathBuf::from(path),
            None => {
                let staging = rt.create_scoped_temp_dir("html_pdf")?;
                let trimmed = source.trim();
                if !is_raw_html && Path::new(trimmed).is_file() {
                    let base = clean_stem(Path::new(trimmed), "pagina");
                    staging.join(format!("{}.pdf", base))
                } else if !is_raw_html && office::looks_like_web_url(trimmed) {
                    let host_raw = trimmed
                        .trim_start_matches("https://")
                        .trim_start_matches("http://")
                        .split('/')
                        .next()
                        .unwrap_or("pagina");
                    let host_clean: String = host_raw
                        .chars()
                        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                        .collect();
                    let host_trim = host_clean.trim_matches('_');
                    let prefix = if host_trim.is_empty() { "pagina_web" } else { host_trim };
                    staging.join(format!(
                        "{}_{}.pdf",
                        prefix,
                        chrono::Local::now().format("%Y%m%d_%H%M%S")
                    ))
                } else {
                    staging.join(format!(
                        "pagina_html_{}.pdf",
                        chrono::Local::now().format("%Y%m%d_%H%M%S")
                    ))
                }
            }
        };
        let engine_used = office::convert_html_to_pdf(&source, is_raw_html, &out, &rt.temp_dir)?;
        let output_bytes = fs::metadata(&out)?.len();
        let input_bytes = if is_raw_html {
            source.len() as u64
        } else {
            fs::metadata(&source).map(|m| m.len()).unwrap_or(0)
        };
        let job = JobTelemetry::build(
            "pdf",
            "html_to_pdf",
            "HTML convertido para PDF",
            vec![if is_raw_html { "Código HTML".into() } else { source }],
            vec![out.to_string_lossy().to_string()],
            input_bytes,
            output_bytes,
            started.elapsed().as_millis() as u64,
            vec![format!("Renderizado via {}.", engine_used)],
        );
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_split(
    state: State<'_, AppState>,
    input_path: String,
    mode: String,
    ranges: Option<String>,
    every_n: Option<u32>,
    max_mb: Option<f64>,
    output_dir: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let dir = resolve_staged_dir(&rt, output_dir, "split")?;
        let job = pdf_engine::split_pdf(
            Path::new(&input_path),
            &mode,
            ranges.as_deref(),
            every_n,
            max_mb,
            Some(&dir),
        )?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_organize(
    state: State<'_, AppState>,
    input_path: String,
    specs: Vec<PageOrderSpec>,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let target = resolve_staged_file(&rt, output_path, "organize", src, "_organizado", "pdf")?;
        let job = pdf_engine::organize_pdf(src, &specs, Some(&target))?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_compress(
    state: State<'_, AppState>,
    input_path: String,
    mut options: PdfCompressOptions,
) -> PandoraResult<JobTelemetry> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let suffix = if options.preset == "pdfa" {
            "_pdfa"
        } else {
            "_comprimido"
        };
        let target = resolve_staged_file(
            &rt,
            options.output_path.take(),
            "compress",
            src,
            suffix,
            "pdf",
        )?;
        options.output_path = Some(target.to_string_lossy().to_string());
        let job = pdf_engine::compress_pdf(src, &options, &rt)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_from_images(
    state: State<'_, AppState>,
    image_paths: Vec<String>,
    mut options: ImagesToPdfOptions,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        if options.output_path.trim().is_empty() {
            let first = image_paths
                .first()
                .map(Path::new)
                .unwrap_or_else(|| Path::new("imagens.jpg"));
            let suffix = if options.scan_enhance {
                "_digitalizado"
            } else {
                "_pdf"
            };
            let target = resolve_staged_file(&rt, None, "img_to_pdf", first, suffix, "pdf")?;
            options.output_path = target.to_string_lossy().to_string();
        }
        let job = pdf_engine::images_to_pdf(&image_paths, &options)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_extract_images(
    state: State<'_, AppState>,
    input_path: String,
    output_dir: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let dir = resolve_staged_dir(&rt, output_dir, "extract_imgs")?;
        let job = pdf_engine::extract_pdf_images(Path::new(&input_path), &dir)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_extract_text(input_path: String) -> PandoraResult<Vec<String>> {
    tokio::task::spawn_blocking(move || pdf_engine::extract_pdf_text(Path::new(&input_path)))
        .await
        .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_diff(file_a: String, file_b: String) -> PandoraResult<PdfDiffResult> {
    tokio::task::spawn_blocking(move || pdf_engine::diff_pdfs(Path::new(&file_a), Path::new(&file_b)))
        .await
        .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_stamp(
    state: State<'_, AppState>,
    input_path: String,
    mut options: PdfStampOptions,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let target = resolve_staged_file(
            &rt,
            options.output_path.take(),
            "stamp",
            src,
            "_carimbado",
            "pdf",
        )?;
        options.output_path = Some(target.to_string_lossy().to_string());
        let job = pdf_engine::stamp_pdf(src, &options)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_annotate(
    state: State<'_, AppState>,
    input_path: String,
    overlays: Vec<PdfVisualOverlay>,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let is_redaction_only = !overlays.is_empty()
            && overlays.iter().all(|o| o.kind == "redaction");
        let suffix = if is_redaction_only {
            "_ocultado"
        } else {
            "_editado"
        };
        let target = resolve_staged_file(&rt, output_path, "annotate", src, suffix, "pdf")?;
        let job = pdf_engine::annotate_pdf(src, &overlays, Some(&target))?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_inspect_certificate(
    cert_path: String,
    password: String,
) -> PandoraResult<CertificateInfo> {
    tokio::task::spawn_blocking(move || {
        pdf_engine::inspect_pfx_certificate(Path::new(&cert_path), &password)
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_list_machine_certificates() -> PandoraResult<Vec<CertificateInfo>> {
    tokio::task::spawn_blocking(pdf_engine::list_windows_personal_certificates)
        .await
        .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_verify_signatures(
    state: State<'_, AppState>,
    path: String,
) -> PandoraResult<PdfVerifySignaturesResult> {
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || pdf_engine::verify_pdf_signatures(Path::new(&path), &rt))
        .await
        .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_sign_document(
    state: State<'_, AppState>,
    input_path: String,
    overlays: Vec<PdfVisualOverlay>,
    cert_path: Option<String>,
    cert_password: Option<String>,
    cert_thumbprint: Option<String>,
    reason: Option<String>,
    location: Option<String>,
    lock_document: Option<bool>,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let cert_ref = cert_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(Path::new);
        let target = resolve_staged_file(&rt, output_path, "sign", src, "_assinado", "pdf")?;
        let job = pdf_engine::sign_pdf_document(
            src,
            &overlays,
            cert_ref,
            cert_password.as_deref(),
            cert_thumbprint.as_deref(),
            reason.as_deref(),
            location.as_deref(),
            lock_document.unwrap_or(false),
            Some(&target),
            &rt,
        )?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn pdf_protect_unlock(
    state: State<'_, AppState>,
    input_path: String,
    mode: String,
    password: String,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let suffix = if mode == "protect" {
            "_protegido"
        } else {
            "_desbloqueado"
        };
        let target = resolve_staged_file(&rt, output_path, "protect", src, suffix, "pdf")?;
        let job = pdf_engine::protect_or_unlock_pdf(
            src,
            &mode,
            &password,
            Some(&target),
            &rt,
        )?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Pdf(e.to_string()))?
}

#[tauri::command]
pub async fn office_to_pdf(
    state: State<'_, AppState>,
    input_path: String,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let started = std::time::Instant::now();
        let src = Path::new(&input_path);
        let input_bytes = fs::metadata(src)?.len();
        let out = resolve_staged_file(&rt, output_path, "office_pdf", src, "", "pdf")?;
        let engine_used = office::convert_office_to_pdf(src, &out, &rt.modules_dir)?;
        let output_bytes = fs::metadata(&out)?.len();
        let job = JobTelemetry::build(
            "pdf",
            "office_to_pdf",
            "Documento Office → PDF",
            vec![input_path],
            vec![out.to_string_lossy().to_string()],
            input_bytes,
            output_bytes,
            started.elapsed().as_millis() as u64,
            vec![format!("Convertido com fidelidade total via {}.", engine_used)],
        );
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Windows(e.to_string()))?
}

// ==========================================
// IMAGE ENGINE COMMANDS
// ==========================================

#[tauri::command]
pub async fn image_inspect(path: String) -> PandoraResult<ImageInfo> {
    tokio::task::spawn_blocking(move || image_engine::inspect_image(Path::new(&path)))
        .await
        .map_err(|e| PandoraError::Image(e.to_string()))?
}

#[tauri::command]
pub async fn image_process_batch(
    state: State<'_, AppState>,
    inputs: Vec<String>,
    mut options: ImageProcessOptions,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let dir = resolve_staged_dir(&rt, options.output_dir.take(), "images")?;
        options.output_dir = Some(dir.to_string_lossy().to_string());
        let job = image_engine::process_images_batch(&inputs, &options)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Image(e.to_string()))?
}

// ==========================================
// ARCHIVE & SEMANTIC COMPRESSION COMMANDS
// ==========================================

#[tauri::command]
pub async fn archive_inspect(path: String) -> PandoraResult<ArchiveInspectResult> {
    tokio::task::spawn_blocking(move || archive_engine::inspect_archive(Path::new(&path)))
        .await
        .map_err(|e| PandoraError::Archive(e.to_string()))?
}

#[tauri::command]
pub async fn archive_create(
    state: State<'_, AppState>,
    inputs: Vec<String>,
    mut options: ArchiveCreateOptions,
) -> PandoraResult<JobTelemetry> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        if options.output_path.trim().is_empty() {
            let first = inputs
                .first()
                .map(Path::new)
                .unwrap_or_else(|| Path::new("arquivo"));
            let ext = match options.format.as_str() {
                "7z" => "7z",
                "tar.gz" => "tar.gz",
                _ => "zip",
            };
            let suffix = if inputs.len() > 1 { "_pacote" } else { "" };
            let target = resolve_staged_file(&rt, None, "archive", first, suffix, ext)?;
            options.output_path = target.to_string_lossy().to_string();
        }
        let job = archive_engine::create_archive(&inputs, &options, &rt)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Archive(e.to_string()))?
}

#[tauri::command]
pub async fn archive_extract(
    state: State<'_, AppState>,
    archive_path: String,
    output_dir: String,
    password: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let job = archive_engine::extract_archive(
            Path::new(&archive_path),
            Path::new(&output_dir),
            password.as_deref(),
        )?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Archive(e.to_string()))?
}

// ==========================================
// MEDIA ENGINE COMMANDS (Format Factory Turbo)
// ==========================================

#[tauri::command]
pub async fn media_probe(
    state: State<'_, AppState>,
    path: String,
) -> PandoraResult<MediaInspectResult> {
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || media_engine::probe_media(Path::new(&path), &rt))
        .await
        .map_err(|e| PandoraError::Media(e.to_string()))?
}

#[tauri::command]
pub async fn media_convert(
    state: State<'_, AppState>,
    input_path: String,
    mut options: MediaConvertOptions,
) -> PandoraResult<JobTelemetry> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let ext = options.target_format.trim().trim_start_matches('.');
        let ext = if ext.is_empty() { "mp4" } else { ext };
        let target = resolve_staged_file(
            &rt,
            options.output_path.take(),
            "media_conv",
            src,
            "_convertido",
            ext,
        )?;
        options.output_path = Some(target.to_string_lossy().to_string());
        let job = media_engine::convert_media(src, &options, &rt)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Media(e.to_string()))?
}

#[tauri::command]
pub async fn media_lossless(
    state: State<'_, AppState>,
    input_path: String,
    mut options: LosslessMediaOptions,
) -> PandoraResult<JobTelemetry> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let orig_ext = src.extension().and_then(|e| e.to_str()).unwrap_or("mp4");
        let (suffix, ext) = match options.operation.as_str() {
            "trim" => ("_cortado", orig_ext),
            "extract_audio" => ("_audio", "m4a"),
            "remove_audio" => ("_mudo", orig_ext),
            "rotate_90" | "rotate_180" | "rotate_270" => ("_girado", orig_ext),
            _ => ("_editado", orig_ext),
        };
        let target = resolve_staged_file(
            &rt,
            options.output_path.take(),
            "media_lossless",
            src,
            suffix,
            ext,
        )?;
        options.output_path = Some(target.to_string_lossy().to_string());
        let job = media_engine::lossless_media_op(src, &options, &rt)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Media(e.to_string()))?
}

#[tauri::command]
pub async fn media_to_gif(
    state: State<'_, AppState>,
    input_path: String,
    start_sec: f64,
    duration_sec: f64,
    fps: u32,
    width: u32,
    output_path: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let target = resolve_staged_file(&rt, output_path, "media_gif", src, "", "gif")?;
        let job = media_engine::video_to_gif(
            src,
            start_sec,
            duration_sec,
            fps,
            width,
            Some(&target),
            &rt,
        )?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Media(e.to_string()))?
}

// ==========================================
// DATA, OCR, PRIVACY, DUPLICATES & QR
// ==========================================

#[tauri::command]
pub async fn data_convert(
    state: State<'_, AppState>,
    input_path: String,
    mut options: DataConvertOptions,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let src = Path::new(&input_path);
        let ext = options.target_format.trim().trim_start_matches('.');
        let ext = if ext.is_empty() { "csv" } else { ext };
        let target = resolve_staged_file(&rt, options.output_path.take(), "data_conv", src, "", ext)?;
        options.output_path = Some(target.to_string_lossy().to_string());
        let job = data_engine::convert_data(src, &options)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Data(e.to_string()))?
}

#[tauri::command]
pub async fn privacy_scrub_metadata(
    state: State<'_, AppState>,
    inputs: Vec<String>,
    output_dir: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let st = Arc::clone(&state.storage);
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || {
        let dir = resolve_staged_dir(&rt, output_dir, "privacy")?;
        let job = data_engine::scrub_metadata_batch(&inputs, Some(&dir))?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Data(e.to_string()))?
}

#[tauri::command]
pub async fn scan_duplicates(
    root_dir: String,
    min_size_kb: u64,
) -> PandoraResult<DuplicateScanResult> {
    tokio::task::spawn_blocking(move || {
        data_engine::find_duplicates(Path::new(&root_dir), min_size_kb * 1024)
    })
    .await
    .map_err(|e| PandoraError::Data(e.to_string()))?
}

#[tauri::command]
pub async fn delete_duplicate_files(paths: Vec<String>) -> PandoraResult<u64> {
    tokio::task::spawn_blocking(move || {
        let mut freed = 0u64;
        for p in paths {
            if let Ok(meta) = fs::metadata(&p) {
                if fs::remove_file(&p).is_ok() {
                    freed += meta.len();
                }
            }
        }
        Ok(freed)
    })
    .await
    .map_err(|e| PandoraError::Data(e.to_string()))?
}

#[tauri::command]
pub async fn rename_preview(
    paths: Vec<String>,
    options: BatchRenameOptions,
) -> PandoraResult<Vec<BatchRenamePreview>> {
    data_engine::preview_batch_rename(&paths, &options)
}

#[tauri::command]
pub async fn rename_apply(items: Vec<BatchRenamePreview>) -> PandoraResult<usize> {
    tokio::task::spawn_blocking(move || data_engine::apply_batch_rename(&items))
        .await
        .map_err(|e| PandoraError::Data(e.to_string()))?
}

#[tauri::command]
pub async fn qr_generate(
    payload: String,
    png_output: Option<String>,
) -> PandoraResult<QrGenerateResult> {
    tokio::task::spawn_blocking(move || {
        let out_ref = png_output.as_deref().filter(|s| !s.trim().is_empty()).map(Path::new);
        data_engine::generate_qr_code(&payload, out_ref)
    })
    .await
    .map_err(|e| PandoraError::Data(e.to_string()))?
}

#[tauri::command]
pub async fn ocr_list_languages() -> PandoraResult<Vec<String>> {
    tokio::task::spawn_blocking(ocr::list_available_ocr_languages)
        .await
        .map_err(|e| PandoraError::Windows(e.to_string()))?
}

#[tauri::command]
pub async fn ocr_image(path: String, language: Option<String>) -> PandoraResult<OcrResult> {
    tokio::task::spawn_blocking(move || ocr::ocr_image_file(Path::new(&path), language.as_deref()))
        .await
        .map_err(|e| PandoraError::Windows(e.to_string()))?
}

#[tauri::command]
pub async fn ocr_clipboard(
    state: State<'_, AppState>,
    language: Option<String>,
) -> PandoraResult<OcrResult> {
    let rt = Arc::clone(&state.runtime);
    tokio::task::spawn_blocking(move || ocr::ocr_clipboard_image(&rt, language.as_deref()))
        .await
        .map_err(|e| PandoraError::Windows(e.to_string()))?
}

// ==========================================
// RECIPES / AUTOMATION PIPELINES
// ==========================================

#[tauri::command]
pub async fn run_recipe(
    state: State<'_, AppState>,
    recipe: Recipe,
    inputs: Vec<String>,
    output_dir: Option<String>,
) -> PandoraResult<JobTelemetry> {
    let rt = Arc::clone(&state.runtime);
    let st = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || {
        let dir = resolve_staged_dir(&rt, output_dir, "recipe_out")?;
        let job = pipeline_engine::execute_recipe(&recipe, &inputs, &dir, &rt)?;
        Ok(record_job(&st, job))
    })
    .await
    .map_err(|e| PandoraError::Windows(e.to_string()))?
}
