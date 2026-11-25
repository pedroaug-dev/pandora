use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::Instant;

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageFormat, Rgba, RgbaImage};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use crate::domain::error::{PandoraError, PandoraResult};
use crate::domain::models::JobTelemetry;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageInfo {
    pub path: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub format: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageProcessOptions {
    pub target_format: String, // "keep" | "jpg" | "png" | "webp" | "bmp" | "tiff" | "gif" | "ico"
    pub quality: u8,           // 1..=100 (for JPG)
    pub png_level: u8,         // 1..=6 (for OxiPNG)
    pub max_width: Option<u32>,
    pub max_height: Option<u32>,
    pub aspect_crop: Option<String>, // "1:1" | "3:4" | "16:9" | "4:3"
    pub rotate_deg: i32,             // 0 | 90 | 180 | 270
    pub flip_horizontal: bool,
    pub flip_vertical: bool,
    pub grayscale: bool,
    pub scan_enhance: bool,          // CamScanner-style document enhancement
    pub strip_metadata: bool,
    pub output_dir: Option<String>,
    pub suffix: Option<String>,
}

impl Default for ImageProcessOptions {
    fn default() -> Self {
        Self {
            target_format: "keep".into(),
            quality: 82,
            png_level: 4,
            max_width: None,
            max_height: None,
            aspect_crop: None,
            rotate_deg: 0,
            flip_horizontal: false,
            flip_vertical: false,
            grayscale: false,
            scan_enhance: false,
            strip_metadata: true,
            output_dir: None,
            suffix: Some("_otimizado".into()),
        }
    }
}

pub fn inspect_image(path: &Path) -> PandoraResult<ImageInfo> {
    if !path.exists() {
        return Err(PandoraError::NotFound(path.to_string_lossy().to_string()));
    }
    let meta = fs::metadata(path)?;
    let reader = image::ImageReader::open(path)
        .map_err(|e| PandoraError::Image(e.to_string()))?
        .with_guessed_format()
        .map_err(|e| PandoraError::Image(e.to_string()))?;
    let format = reader
        .format()
        .map(|f| format!("{:?}", f).to_uppercase())
        .unwrap_or_else(|| "UNKNOWN".into());
    let (width, height) = reader
        .into_dimensions()
        .map_err(|e| PandoraError::Image(e.to_string()))?;

    Ok(ImageInfo {
        path: path.to_string_lossy().to_string(),
        name: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string(),
        width,
        height,
        format,
        size_bytes: meta.len(),
    })
}

/// CamScanner-style offline document enhancement:
/// Normalizes illumination/shadows, stretches local contrast, whitens paper background,
/// and keeps ink dark & crisp.
pub fn enhance_scanned_document(img: &DynamicImage) -> DynamicImage {
    let rgb = img.to_rgb8();
    let (w, h) = rgb.dimensions();

    // Estimate illumination baseline from downsampled luminance (fast box illumination field)
    let small_w = (w / 24).clamp(8, 128);
    let small_h = (h / 24).clamp(8, 128);
    let bg_est = image::imageops::resize(&rgb, small_w, small_h, FilterType::Triangle);
    let bg_full = image::imageops::resize(&bg_est, w, h, FilterType::Triangle);

    let mut out = image::RgbImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let p = rgb.get_pixel(x, y);
            let b = bg_full.get_pixel(x, y);

            // Illumination division: removes uneven lighting & shadows cleanly
            let mut ch = [0u8; 3];
            for i in 0..3 {
                let bg_val = (b[i] as f32).max(45.0);
                let normalized = (p[i] as f32 / bg_val) * 248.0;
                // Gentle S-curve contrast boost + paper whitening
                let centered = (normalized - 140.0) * 1.38 + 150.0;
                let whitened = if centered > 218.0 {
                    255.0
                } else if centered < 32.0 {
                    centered * 0.7
                } else {
                    centered
                };
                ch[i] = whitened.clamp(0.0, 255.0) as u8;
            }
            out.put_pixel(x, y, image::Rgb(ch));
        }
    }
    DynamicImage::ImageRgb8(out)
}

fn crop_to_aspect(img: DynamicImage, ratio_str: &str) -> DynamicImage {
    let (rw, rh): (f64, f64) = match ratio_str {
        "1:1" => (1.0, 1.0),
        "3:4" | "3x4" => (3.0, 4.0),
        "4:3" => (4.0, 3.0),
        "16:9" => (16.0, 9.0),
        "9:16" => (9.0, 16.0),
        _ => return img,
    };
    let (w, h) = img.dimensions();
    let target_aspect = rw / rh;
    let current_aspect = w as f64 / h as f64;
    if (current_aspect - target_aspect).abs() < 0.01 {
        return img;
    }
    if current_aspect > target_aspect {
        let new_w = ((h as f64) * target_aspect).round() as u32;
        let x = (w.saturating_sub(new_w)) / 2;
        img.crop_imm(x, 0, new_w.max(1), h)
    } else {
        let new_h = ((w as f64) / target_aspect).round() as u32;
        let y = (h.saturating_sub(new_h)) / 2;
        img.crop_imm(0, y, w, new_h.max(1))
    }
}

pub fn encode_jpeg_bytes(img: &DynamicImage, quality: u8) -> PandoraResult<Vec<u8>> {
    // Composite alpha over clean white background before encoding JPEG
    let rgb = match img {
        DynamicImage::ImageRgba8(rgba) => {
            let (w, h) = rgba.dimensions();
            let mut flat = image::RgbImage::new(w, h);
            for (x, y, p) in rgba.enumerate_pixels() {
                let a = p[3] as f32 / 255.0;
                let r = (p[0] as f32 * a + 255.0 * (1.0 - a)).round() as u8;
                let g = (p[1] as f32 * a + 255.0 * (1.0 - a)).round() as u8;
                let b = (p[2] as f32 * a + 255.0 * (1.0 - a)).round() as u8;
                flat.put_pixel(x, y, image::Rgb([r, g, b]));
            }
            flat
        }
        _ => img.to_rgb8(),
    };
    let mut buf = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut buf, quality.clamp(10, 100));
    enc.encode_image(&rgb)
        .map_err(|e| PandoraError::Image(e.to_string()))?;
    Ok(buf)
}

pub fn encode_optimized_png_bytes(
    img: &DynamicImage,
    png_level: u8,
    strip_metadata: bool,
) -> PandoraResult<Vec<u8>> {
    let mut raw_png = Cursor::new(Vec::new());
    img.write_to(&mut raw_png, ImageFormat::Png)
        .map_err(|e| PandoraError::Image(e.to_string()))?;
    let mut opts = oxipng::Options::from_preset(png_level.clamp(1, 6));
    opts.strip = if strip_metadata {
        oxipng::StripChunks::Safe
    } else {
        oxipng::StripChunks::None
    };
    oxipng::optimize_from_memory(raw_png.get_ref(), &opts)
        .map_err(|e| PandoraError::Image(format!("OxiPNG: {}", e)))
}

pub fn encode_multi_size_ico(img: &DynamicImage, output_path: &Path) -> PandoraResult<()> {
    let mut icon_dir = ico::IconDir::new(ico::ResourceType::Icon);
    for sz in [16u32, 24, 32, 48, 64, 128, 256] {
        // Fit cleanly into square canvas preserving aspect ratio
        let resized = img.resize(sz, sz, FilterType::Lanczos3);
        let (rw, rh) = resized.dimensions();
        let mut canvas = RgbaImage::from_pixel(sz, sz, Rgba([0, 0, 0, 0]));
        let ox = (sz - rw) / 2;
        let oy = (sz - rh) / 2;
        image::imageops::overlay(&mut canvas, &resized.to_rgba8(), ox as i64, oy as i64);
        let icon_img = ico::IconImage::from_rgba_data(sz, sz, canvas.into_raw());
        let entry = ico::IconDirEntry::encode(&icon_img)
            .map_err(|e| PandoraError::Image(e.to_string()))?;
        icon_dir.add_entry(entry);
    }
    let file = fs::File::create(output_path)?;
    icon_dir
        .write(file)
        .map_err(|e| PandoraError::Image(e.to_string()))?;
    Ok(())
}

pub fn process_single_image(
    input_path: &Path,
    opts: &ImageProcessOptions,
    explicit_output: Option<&Path>,
) -> PandoraResult<PathBuf> {
    if !input_path.exists() {
        return Err(PandoraError::NotFound(
            input_path.to_string_lossy().to_string(),
        ));
    }

    let mut img = image::ImageReader::open(input_path)
        .map_err(|e| PandoraError::Image(format!("{}: {}", input_path.display(), e)))?
        .with_guessed_format()
        .map_err(|e| PandoraError::Image(e.to_string()))?
        .decode()
        .map_err(|e| PandoraError::Image(format!("Falha ao decodificar {}: {}", input_path.display(), e)))?;

    // 1. Optional CamScanner document enhancement
    if opts.scan_enhance {
        img = enhance_scanned_document(&img);
    }

    // 2. Rotation & Flip
    img = match opts.rotate_deg.rem_euclid(360) {
        90 => img.rotate90(),
        180 => img.rotate180(),
        270 => img.rotate270(),
        _ => img,
    };
    if opts.flip_horizontal {
        img = img.fliph();
    }
    if opts.flip_vertical {
        img = img.flipv();
    }

    // 3. Aspect Crop
    if let Some(ref ratio) = opts.aspect_crop {
        if !ratio.is_empty() && ratio != "none" {
            img = crop_to_aspect(img, ratio);
        }
    }

    // 4. Smart Resize (never upscales unnecessarily unless needed)
    let (cur_w, cur_h) = img.dimensions();
    let max_w = opts.max_width.filter(|&v| v > 0);
    let max_h = opts.max_height.filter(|&v| v > 0);
    if max_w.is_some() || max_h.is_some() {
        let tw = max_w.unwrap_or(u32::MAX);
        let th = max_h.unwrap_or(u32::MAX);
        if cur_w > tw || cur_h > th {
            img = img.resize(tw, th, FilterType::Lanczos3);
        }
    }

    // 5. Grayscale
    if opts.grayscale {
        img = DynamicImage::ImageLuma8(img.to_luma8());
    }

    // Resolve output format & path
    let orig_ext = input_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let target_ext = if opts.target_format.is_empty() || opts.target_format == "keep" {
        match orig_ext.as_str() {
            "jpeg" => "jpg".to_string(),
            other => other.to_string(),
        }
    } else {
        opts.target_format.to_ascii_lowercase()
    };

    let out_path = if let Some(explicit) = explicit_output {
        explicit.to_path_buf()
    } else {
        let out_dir = opts
            .output_dir
            .as_ref()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                input_path
                    .parent()
                    .unwrap_or_else(|| Path::new("."))
                    .to_path_buf()
            });
        fs::create_dir_all(&out_dir)?;
        let stem = input_path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        let suffix = opts.suffix.as_deref().unwrap_or("_pandora");
        out_dir.join(format!("{}{}.{}", stem, suffix, target_ext))
    };

    if let Some(p) = out_path.parent() {
        fs::create_dir_all(p)?;
    }

    match target_ext.as_str() {
        "jpg" | "jpeg" => {
            let data = encode_jpeg_bytes(&img, opts.quality)?;
            fs::write(&out_path, data)?;
        }
        "png" => {
            let data = encode_optimized_png_bytes(&img, opts.png_level, opts.strip_metadata)?;
            fs::write(&out_path, data)?;
        }
        "webp" => {
            img.save_with_format(&out_path, ImageFormat::WebP)
                .map_err(|e| PandoraError::Image(e.to_string()))?;
        }
        "bmp" => {
            img.save_with_format(&out_path, ImageFormat::Bmp)
                .map_err(|e| PandoraError::Image(e.to_string()))?;
        }
        "tiff" | "tif" => {
            img.save_with_format(&out_path, ImageFormat::Tiff)
                .map_err(|e| PandoraError::Image(e.to_string()))?;
        }
        "gif" => {
            img.save_with_format(&out_path, ImageFormat::Gif)
                .map_err(|e| PandoraError::Image(e.to_string()))?;
        }
        "tga" => {
            img.save_with_format(&out_path, ImageFormat::Tga)
                .map_err(|e| PandoraError::Image(e.to_string()))?;
        }
        "ico" => {
            encode_multi_size_ico(&img, &out_path)?;
        }
        other => {
            return Err(PandoraError::InvalidInput(format!(
                "Formato de imagem não suportado: {}",
                other
            )))
        }
    }

    Ok(out_path)
}

/// Multi-threaded batch image converter & ultra-clean compressor via Rayon.
pub fn process_images_batch(
    input_paths: &[String],
    opts: &ImageProcessOptions,
) -> PandoraResult<JobTelemetry> {
    if input_paths.is_empty() {
        return Err(PandoraError::InvalidInput(
            "Selecione ao menos uma imagem.".into(),
        ));
    }

    let started = Instant::now();
    let input_bytes: u64 = input_paths
        .iter()
        .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
        .sum();

    let results: Vec<PandoraResult<PathBuf>> = input_paths
        .par_iter()
        .map(|p| process_single_image(Path::new(p), opts, None))
        .collect();

    let mut output_files = Vec::new();
    let mut output_bytes = 0u64;
    for res in results {
        let out = res?;
        output_bytes += fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
        output_files.push(out.to_string_lossy().to_string());
    }

    let mut notes = vec![format!(
        "Processadas {} imagens em paralelo ({} formato, qualidade {}%).",
        output_files.len(),
        opts.target_format.to_uppercase(),
        opts.quality
    )];
    if opts.strip_metadata {
        notes.push("Metadados EXIF/GPS removidos automaticamente.".into());
    }
    if opts.scan_enhance {
        notes.push("Filtro de documento escaneado (CamScanner) aplicado.".into());
    }

    Ok(JobTelemetry::build(
        "image",
        "image_batch",
        format!("Otimização/Conversão de {} imagem(ns)", output_files.len()),
        input_paths.to_vec(),
        output_files,
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        notes,
    ))
}

/// Fast lossless/smart optimization helper used internally by Semantic Archive Compression.
pub fn optimize_image_in_place_if_smaller(
    src: &Path,
    dst: &Path,
    jpeg_quality: u8,
) -> PandoraResult<bool> {
    let orig_size = fs::metadata(src)?.len();
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if ext == "png" {
        let raw = fs::read(src)?;
        let mut opts = oxipng::Options::from_preset(3);
        opts.strip = oxipng::StripChunks::Safe;
        if let Ok(opt) = oxipng::optimize_from_memory(&raw, &opts) {
            if (opt.len() as u64) < orig_size {
                fs::write(dst, opt)?;
                return Ok(true);
            }
        }
    } else if ext == "jpg" || ext == "jpeg" {
        if let Ok(img) = image::open(src) {
            if let Ok(opt) = encode_jpeg_bytes(&img, jpeg_quality) {
                if (opt.len() as u64) < orig_size {
                    fs::write(dst, opt)?;
                    return Ok(true);
                }
            }
        }
    }

    fs::copy(src, dst)?;
    Ok(false)
}
