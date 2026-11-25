use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use crate::domain::error::{PandoraError, PandoraResult};
use crate::domain::models::{JobTelemetry, Recipe};
use crate::engines::archive_engine::{create_archive, ArchiveCreateOptions};
use crate::engines::data_engine::scrub_metadata_batch;
use crate::engines::image_engine::{process_images_batch, ImageProcessOptions};
use crate::engines::pdf_engine::{
    compress_pdf, images_to_pdf, merge_pdfs, split_pdf, ImagesToPdfOptions, PdfCompressOptions,
};
use crate::platform::windows::runtime::RuntimePaths;

/// Executes a chained multi-step Recipe ("Receita") passing intermediate outputs through a scoped
/// temp workspace and writing final deliverables cleanly to `output_dir`.
pub fn execute_recipe(
    recipe: &Recipe,
    inputs: &[String],
    output_dir: &Path,
    runtime: &RuntimePaths,
) -> PandoraResult<JobTelemetry> {
    if inputs.is_empty() {
        return Err(PandoraError::InvalidInput(
            "Selecione os arquivos de entrada para executar a receita.".into(),
        ));
    }
    if recipe.steps.is_empty() {
        return Err(PandoraError::InvalidInput(
            "A receita selecionada não possui etapas.".into(),
        ));
    }

    let started = Instant::now();
    let initial_bytes: u64 = inputs
        .iter()
        .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
        .sum();

    fs::create_dir_all(output_dir)?;
    let work_dir = runtime.create_scoped_temp_dir("recipe")?;
    let mut current_files = inputs.to_vec();
    let mut notes = Vec::new();
    let total_steps = recipe.steps.len();

    for (idx, step) in recipe.steps.iter().enumerate() {
        let is_last = idx + 1 == total_steps;
        let step_dir = if is_last {
            output_dir.to_path_buf()
        } else {
            let d = work_dir.join(format!("step_{}", idx + 1));
            fs::create_dir_all(&d)?;
            d
        };

        let result_files: Vec<String> = match step.action.as_str() {
            "pdf_merge" => {
                if current_files.len() == 1 {
                    let dst = step_dir.join("documento_unido.pdf");
                    fs::copy(&current_files[0], &dst)?;
                    vec![dst.to_string_lossy().to_string()]
                } else {
                    let dst = step_dir.join("documento_unido.pdf");
                    let t = merge_pdfs(&current_files, &dst)?;
                    t.output_files
                }
            }
            "pdf_compress" => {
                let preset = step.params["preset"]
                    .as_str()
                    .unwrap_or("ebook")
                    .to_string();
                let strip = step.params["strip_metadata"].as_bool().unwrap_or(true);
                let mut outs = Vec::new();
                for f in &current_files {
                    let p = Path::new(f);
                    let stem = p.file_stem().unwrap_or_default().to_string_lossy();
                    let dst = step_dir.join(format!("{}_comprimido.pdf", stem));
                    let t = compress_pdf(
                        p,
                        &PdfCompressOptions {
                            preset: preset.clone(),
                            strip_metadata: strip,
                            prefer_ghostscript: false,
                            output_path: Some(dst.to_string_lossy().to_string()),
                        },
                        runtime,
                    )?;
                    outs.extend(t.output_files);
                }
                outs
            }
            "pdf_split_size" => {
                let max_mb = step.params["max_mb"].as_f64().unwrap_or(3.0);
                let mut outs = Vec::new();
                for f in &current_files {
                    let t = split_pdf(
                        Path::new(f),
                        "max_mb",
                        None,
                        None,
                        Some(max_mb),
                        Some(&step_dir),
                    )?;
                    outs.extend(t.output_files);
                }
                outs
            }
            "image_scan_enhance" => {
                let opts = ImageProcessOptions {
                    target_format: "jpg".into(),
                    quality: 88,
                    scan_enhance: true,
                    strip_metadata: true,
                    output_dir: Some(step_dir.to_string_lossy().to_string()),
                    suffix: Some("_scan".into()),
                    ..Default::default()
                };
                process_images_batch(&current_files, &opts)?.output_files
            }
            "image_optimize" => {
                let opts = ImageProcessOptions {
                    target_format: step.params["format"].as_str().unwrap_or("jpg").into(),
                    quality: step.params["quality"].as_u64().unwrap_or(82) as u8,
                    max_width: step.params["max_width"].as_u64().map(|v| v as u32),
                    strip_metadata: step.params["strip_metadata"].as_bool().unwrap_or(true),
                    output_dir: Some(step_dir.to_string_lossy().to_string()),
                    suffix: Some("_opt".into()),
                    ..Default::default()
                };
                process_images_batch(&current_files, &opts)?.output_files
            }
            "images_to_pdf" => {
                let page_size = step.params["page_size"].as_str().unwrap_or("a4").into();
                let quality = step.params["jpeg_quality"].as_u64().unwrap_or(82) as u8;
                let dst = step_dir.join("documento_pandora.pdf");
                let t = images_to_pdf(
                    &current_files,
                    &ImagesToPdfOptions {
                        page_size,
                        margin_mm: 8.0,
                        jpeg_quality: quality,
                        scan_enhance: false,
                        output_path: dst.to_string_lossy().to_string(),
                    },
                )?;
                t.output_files
            }
            "archive_zip" | "archive_7z" => {
                let fmt = if step.action == "archive_7z" {
                    "7z"
                } else {
                    "zip"
                };
                let dst = step_dir.join(format!("pacote_pandora.{}", fmt));
                let t = create_archive(
                    &current_files,
                    &ArchiveCreateOptions {
                        format: fmt.into(),
                        compression_level: step.params["level"].as_i64().unwrap_or(9) as i32,
                        password: None,
                        encryption_mode: None,
                        semantic_optimize: true,
                        semantic_jpeg_quality: 82,
                        split_volume_mb: None,
                        output_path: dst.to_string_lossy().to_string(),
                    },
                    runtime,
                )?;
                t.output_files
            }
            "scrub_metadata" => {
                scrub_metadata_batch(&current_files, Some(&step_dir))?.output_files
            }
            other => {
                let _ = fs::remove_dir_all(&work_dir);
                return Err(PandoraError::InvalidInput(format!(
                    "Etapa de receita desconhecida: {}",
                    other
                )));
            }
        };

        notes.push(format!(
            "Etapa {}/{}: {} ({} arquivo(s))",
            idx + 1,
            total_steps,
            step.label,
            result_files.len()
        ));
        current_files = result_files;
    }

    let _ = fs::remove_dir_all(&work_dir);

    let output_bytes: u64 = current_files
        .iter()
        .filter_map(|p| fs::metadata(PathBuf::from(p)).ok().map(|m| m.len()))
        .sum();

    Ok(JobTelemetry::build(
        "pipeline",
        format!("recipe_{}", recipe.id),
        format!("Receita: {}", recipe.name),
        inputs.to_vec(),
        current_files,
        initial_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        notes,
    ))
}
