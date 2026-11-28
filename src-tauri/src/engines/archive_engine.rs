use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{AesMode, CompressionMethod, ZipArchive, ZipWriter};

use crate::domain::error::{PandoraError, PandoraResult};
use crate::domain::models::JobTelemetry;
use crate::engines::image_engine::optimize_image_in_place_if_smaller;
use crate::engines::pdf_engine::optimize_pdf_in_place_if_smaller;
use crate::platform::windows::runtime::RuntimePaths;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchiveEntryInfo {
    pub name: String,
    pub size_bytes: u64,
    pub compressed_bytes: u64,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchiveInspectResult {
    pub path: String,
    pub format: String,
    pub file_count: usize,
    pub total_uncompressed: u64,
    pub archive_size: u64,
    pub entries: Vec<ArchiveEntryInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchiveCreateOptions {
    pub format: String,            // "zip" | "7z" | "tar.gz"
    pub compression_level: i32,    // 1..=9
    pub password: Option<String>,  // ZIP password
    #[serde(default)]
    pub encryption_mode: Option<String>, // "zipcrypto" (Windows Explorer compatible, default) | "aes256"
    pub semantic_optimize: bool,   // UNIQUE PANDORA FEATURE: optimize PNG/JPG/PDF BEFORE packing!
    pub semantic_jpeg_quality: u8, // default 80
    pub split_volume_mb: Option<f64>,
    #[serde(default)]
    pub output_path: String,
}

// =========================================================================
// Pure-Rust Standard PKWARE ZipCrypto Writer (100% Windows Explorer Compatible!)
// Eliminates Windows Explorer's "Erro 0x80004005" on password-protected ZIPs.
// =========================================================================

fn crc32_ieee_table() -> [u32; 256] {
    let mut tbl = [0u32; 256];
    for i in 0..256u32 {
        let mut c = i;
        for _ in 0..8 {
            c = if (c & 1) != 0 {
                0xEDB88320 ^ (c >> 1)
            } else {
                c >> 1
            };
        }
        tbl[i as usize] = c;
    }
    tbl
}

fn crc32_ieee(data: &[u8], tbl: &[u32; 256]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for &b in data {
        c = tbl[((c ^ b as u32) & 0xFF) as usize] ^ (c >> 8);
    }
    !c
}

struct ZipCryptoState<'a> {
    k0: u32,
    k1: u32,
    k2: u32,
    tbl: &'a [u32; 256],
}

impl<'a> ZipCryptoState<'a> {
    fn new(password: &[u8], tbl: &'a [u32; 256]) -> Self {
        let mut s = Self {
            k0: 0x1234_5678,
            k1: 0x2345_6789,
            k2: 0x3456_7890,
            tbl,
        };
        for &b in password {
            s.update(b);
        }
        s
    }

    #[inline]
    fn crc_step(&self, cur: u32, byte: u8) -> u32 {
        self.tbl[((cur ^ byte as u32) & 0xFF) as usize] ^ (cur >> 8)
    }

    #[inline]
    fn update(&mut self, plain: u8) {
        self.k0 = self.crc_step(self.k0, plain);
        self.k1 = self
            .k1
            .wrapping_add(self.k0 & 0xFF)
            .wrapping_mul(134_775_813)
            .wrapping_add(1);
        self.k2 = self.crc_step(self.k2, (self.k1 >> 24) as u8);
    }

    #[inline]
    fn encrypt_byte(&mut self, plain: u8) -> u8 {
        let temp = (self.k2 | 2) as u16;
        let keystream = ((temp.wrapping_mul(temp ^ 1)) >> 8) as u8;
        self.update(plain);
        plain ^ keystream
    }
}

fn write_zipcrypto_archive(
    out_path: &Path,
    entries: &[(PathBuf, String)],
    compression_level: u32,
    password: &str,
) -> PandoraResult<()> {
    use flate2::write::DeflateEncoder;

    let tbl = crc32_ieee_table();
    let mut out = File::create(out_path)?;
    let mut offset: u32 = 0;

    struct CdRecord {
        name_bytes: Vec<u8>,
        crc: u32,
        comp_size: u32,
        uncomp_size: u32,
        local_offset: u32,
    }
    let mut cd_records: Vec<CdRecord> = Vec::with_capacity(entries.len());

    // DOS timestamp (fixed valid recent date/time)
    let dos_time: u16 = 0x6000; // 12:00:00
    let dos_date: u16 = 0x5C81; // 2026-04-01
    let flags: u16 = 0x0001 | 0x0800; // Bit 0 = Encrypted (ZipCrypto), Bit 11 = UTF-8 filename

    for (src, rel) in entries {
        let raw = fs::read(src)?;
        let crc = crc32_ieee(&raw, &tbl);

        let mut enc = DeflateEncoder::new(Vec::new(), Compression::new(compression_level.clamp(1, 9)));
        enc.write_all(&raw)?;
        let deflated = enc.finish()?;

        // 12-byte ZipCrypto encryption header: 11 random bytes + MSB of CRC-32 as check byte
        let rand_seed = *uuid::Uuid::new_v4().as_bytes();
        let mut header12 = [0u8; 12];
        header12[..11].copy_from_slice(&rand_seed[..11]);
        header12[11] = (crc >> 24) as u8;

        let mut crypto = ZipCryptoState::new(password.as_bytes(), &tbl);
        let mut encrypted = Vec::with_capacity(12 + deflated.len());
        for &b in &header12 {
            encrypted.push(crypto.encrypt_byte(b));
        }
        for &b in &deflated {
            encrypted.push(crypto.encrypt_byte(b));
        }

        let name_bytes = rel.replace('\\', "/").into_bytes();
        let comp_size = encrypted.len() as u32;
        let uncomp_size = raw.len() as u32;
        let local_offset = offset;

        // Local File Header (PK\x03\x04)
        let mut lfh = Vec::with_capacity(30 + name_bytes.len());
        lfh.extend_from_slice(&0x0403_4B50u32.to_le_bytes());
        lfh.extend_from_slice(&20u16.to_le_bytes()); // Version needed: 2.0
        lfh.extend_from_slice(&flags.to_le_bytes());
        lfh.extend_from_slice(&8u16.to_le_bytes()); // Deflate
        lfh.extend_from_slice(&dos_time.to_le_bytes());
        lfh.extend_from_slice(&dos_date.to_le_bytes());
        lfh.extend_from_slice(&crc.to_le_bytes());
        lfh.extend_from_slice(&comp_size.to_le_bytes());
        lfh.extend_from_slice(&uncomp_size.to_le_bytes());
        lfh.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        lfh.extend_from_slice(&0u16.to_le_bytes()); // Extra field len
        lfh.extend_from_slice(&name_bytes);

        out.write_all(&lfh)?;
        out.write_all(&encrypted)?;
        offset = offset.wrapping_add(lfh.len() as u32).wrapping_add(comp_size);

        cd_records.push(CdRecord {
            name_bytes,
            crc,
            comp_size,
            uncomp_size,
            local_offset,
        });
    }

    // Central Directory
    let cd_start = offset;
    let mut cd_size: u32 = 0;
    for rec in &cd_records {
        let mut cdh = Vec::with_capacity(46 + rec.name_bytes.len());
        cdh.extend_from_slice(&0x0201_4B50u32.to_le_bytes());
        cdh.extend_from_slice(&20u16.to_le_bytes()); // Version made by
        cdh.extend_from_slice(&20u16.to_le_bytes()); // Version needed
        cdh.extend_from_slice(&flags.to_le_bytes());
        cdh.extend_from_slice(&8u16.to_le_bytes()); // Deflate
        cdh.extend_from_slice(&dos_time.to_le_bytes());
        cdh.extend_from_slice(&dos_date.to_le_bytes());
        cdh.extend_from_slice(&rec.crc.to_le_bytes());
        cdh.extend_from_slice(&rec.comp_size.to_le_bytes());
        cdh.extend_from_slice(&rec.uncomp_size.to_le_bytes());
        cdh.extend_from_slice(&(rec.name_bytes.len() as u16).to_le_bytes());
        cdh.extend_from_slice(&0u16.to_le_bytes()); // Extra len
        cdh.extend_from_slice(&0u16.to_le_bytes()); // Comment len
        cdh.extend_from_slice(&0u16.to_le_bytes()); // Disk start
        cdh.extend_from_slice(&0u16.to_le_bytes()); // Internal attrs
        cdh.extend_from_slice(&0u32.to_le_bytes()); // External attrs
        cdh.extend_from_slice(&rec.local_offset.to_le_bytes());
        cdh.extend_from_slice(&rec.name_bytes);

        out.write_all(&cdh)?;
        cd_size = cd_size.wrapping_add(cdh.len() as u32);
    }

    // End of Central Directory (PK\x05\x06)
    let count = cd_records.len() as u16;
    let mut eocd = Vec::with_capacity(22);
    eocd.extend_from_slice(&0x0605_4B50u32.to_le_bytes());
    eocd.extend_from_slice(&0u16.to_le_bytes()); // Disk num
    eocd.extend_from_slice(&0u16.to_le_bytes()); // CD start disk
    eocd.extend_from_slice(&count.to_le_bytes());
    eocd.extend_from_slice(&count.to_le_bytes());
    eocd.extend_from_slice(&cd_size.to_le_bytes());
    eocd.extend_from_slice(&cd_start.to_le_bytes());
    eocd.extend_from_slice(&0u16.to_le_bytes()); // Comment len
    out.write_all(&eocd)?;
    out.flush()?;
    Ok(())
}

fn collect_input_entries(inputs: &[String]) -> PandoraResult<Vec<(PathBuf, String)>> {
    let mut pairs = Vec::new();
    for raw in inputs {
        let p = Path::new(raw);
        if !p.exists() {
            return Err(PandoraError::NotFound(raw.clone()));
        }
        let base_name = p
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        if p.is_file() {
            pairs.push((p.to_path_buf(), base_name));
        } else if p.is_dir() {
            for entry in WalkDir::new(p).into_iter().filter_map(Result::ok) {
                if entry.file_type().is_file() {
                    let rel = entry
                        .path()
                        .strip_prefix(p)
                        .unwrap_or(entry.path())
                        .to_string_lossy()
                        .replace('\\', "/");
                    pairs.push((entry.path().to_path_buf(), format!("{}/{}", base_name, rel)));
                }
            }
        }
    }
    if pairs.is_empty() {
        return Err(PandoraError::InvalidInput(
            "Nenhum arquivo encontrado para compactar.".into(),
        ));
    }
    Ok(pairs)
}

pub fn inspect_archive(path: &Path) -> PandoraResult<ArchiveInspectResult> {
    if !path.exists() {
        return Err(PandoraError::NotFound(path.to_string_lossy().to_string()));
    }
    let archive_size = fs::metadata(path)?.len();
    let lower = path.to_string_lossy().to_ascii_lowercase();
    let mut entries = Vec::new();
    let mut total_uncompressed = 0u64;
    let format;

    if lower.ends_with(".zip") {
        format = "ZIP".to_string();
        let file = File::open(path)?;
        let mut zip = ZipArchive::new(file).map_err(|e| PandoraError::Archive(e.to_string()))?;
        for i in 0..zip.len() {
            if let Ok(entry) = zip.by_index_raw(i) {
                let sz = entry.size();
                total_uncompressed += sz;
                entries.push(ArchiveEntryInfo {
                    name: entry.name().to_string(),
                    size_bytes: sz,
                    compressed_bytes: entry.compressed_size(),
                    is_dir: entry.is_dir(),
                });
            }
        }
    } else if lower.ends_with(".7z") {
        format = "7Z (LZMA2)".to_string();
        let reader = sevenz_rust::SevenZReader::open(path, sevenz_rust::Password::empty())
            .map_err(|e| PandoraError::Archive(e.to_string()))?;
        for entry in &reader.archive().files {
            total_uncompressed += entry.size;
            entries.push(ArchiveEntryInfo {
                name: entry.name.clone(),
                size_bytes: entry.size,
                compressed_bytes: 0,
                is_dir: entry.is_directory,
            });
        }
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        format = "TAR.GZ".to_string();
        let file = File::open(path)?;
        let gz = GzDecoder::new(file);
        let mut tar = tar::Archive::new(gz);
        for item in tar.entries().map_err(|e| PandoraError::Archive(e.to_string()))? {
            if let Ok(entry) = item {
                let sz = entry.size();
                total_uncompressed += sz;
                entries.push(ArchiveEntryInfo {
                    name: entry.path().map(|p| p.to_string_lossy().to_string()).unwrap_or_default(),
                    size_bytes: sz,
                    compressed_bytes: 0,
                    is_dir: entry.header().entry_type().is_dir(),
                });
            }
        }
    } else {
        return Err(PandoraError::InvalidInput(
            "Formato de arquivo compactado não suportado para inspeção (suportados: .zip, .7z, .tar.gz).".into(),
        ));
    }

    Ok(ArchiveInspectResult {
        path: path.to_string_lossy().to_string(),
        format,
        file_count: entries.iter().filter(|e| !e.is_dir).count(),
        total_uncompressed,
        archive_size,
        entries: entries.into_iter().take(500).collect(),
    })
}

fn split_file_into_volumes(src_file: &Path, volume_mb: f64) -> PandoraResult<Vec<String>> {
    let chunk_size = ((volume_mb.max(0.5)) * 1024.0 * 1024.0) as usize;
    let total_size = fs::metadata(src_file)?.len() as usize;
    if total_size <= chunk_size {
        return Ok(vec![src_file.to_string_lossy().to_string()]);
    }

    let mut reader = File::open(src_file)?;
    let mut part = 1usize;
    let mut parts = Vec::new();
    let mut buffer = vec![0u8; 256 * 1024];

    loop {
        let part_path = PathBuf::from(format!("{}.{:03}", src_file.to_string_lossy(), part));
        let mut writer = File::create(&part_path)?;
        let mut written = 0usize;

        while written < chunk_size {
            let to_read = (chunk_size - written).min(buffer.len());
            let n = reader.read(&mut buffer[..to_read])?;
            if n == 0 {
                break;
            }
            writer.write_all(&buffer[..n])?;
            written += n;
        }
        writer.flush()?;

        if written == 0 {
            let _ = fs::remove_file(&part_path);
            break;
        }
        parts.push(part_path.to_string_lossy().to_string());
        if written < chunk_size {
            break;
        }
        part += 1;
    }

    let _ = fs::remove_file(src_file);
    Ok(parts)
}

/// Creates ZIP / 7Z / TAR.GZ with optional **Semantic Smart Compression** (pre-optimizes internal
/// PNGs, JPEGs, and PDFs in parallel before packing!) and optional Volume Splitting.
pub fn create_archive(
    inputs: &[String],
    opts: &ArchiveCreateOptions,
    runtime: &RuntimePaths,
) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let original_pairs = collect_input_entries(inputs)?;
    let input_bytes: u64 = original_pairs
        .iter()
        .filter_map(|(p, _)| fs::metadata(p).ok().map(|m| m.len()))
        .sum();

    let mut notes = Vec::new();
    let staging_temp = runtime.create_scoped_temp_dir("archive_stage")?;

    // Build effective file list (either direct or semantically pre-optimized!)
    let effective_pairs: Vec<(PathBuf, String)> = if opts.semantic_optimize {
        let jpeg_q = opts.semantic_jpeg_quality.clamp(45, 95);
        let staged: Vec<PandoraResult<(PathBuf, String, bool)>> = original_pairs
            .par_iter()
            .map(|(src, rel)| {
                let dst = staging_temp.join(rel.replace('/', "\\"));
                if let Some(parent) = dst.parent() {
                    fs::create_dir_all(parent)?;
                }
                let ext = src
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let optimized = match ext.as_str() {
                    "png" | "jpg" | "jpeg" => optimize_image_in_place_if_smaller(src, &dst, jpeg_q)?,
                    "pdf" => optimize_pdf_in_place_if_smaller(src, &dst, runtime)?,
                    _ => {
                        fs::copy(src, &dst)?;
                        false
                    }
                };
                Ok((dst, rel.clone(), optimized))
            })
            .collect();

        let mut pairs = Vec::with_capacity(staged.len());
        let mut opt_count = 0usize;
        let mut staged_bytes = 0u64;
        for item in staged {
            let (dst, rel, was_opt) = item?;
            if was_opt {
                opt_count += 1;
            }
            staged_bytes += fs::metadata(&dst).map(|m| m.len()).unwrap_or(0);
            pairs.push((dst, rel));
        }
        let media_saved = input_bytes.saturating_sub(staged_bytes);
        notes.push(format!(
            "Compactação Semântica Pandora: {} arquivo(s) de mídia/PDF otimizado(s) internamente antes de empacotar (-{:.2} MB extras).",
            opt_count,
            media_saved as f64 / (1024.0 * 1024.0)
        ));
        pairs
    } else {
        original_pairs.clone()
    };

    let out_path = PathBuf::from(&opts.output_path);
    if let Some(p) = out_path.parent() {
        fs::create_dir_all(p)?;
    }

    match opts.format.as_str() {
        "zip" => {
            let active_pwd = opts.password.as_deref().filter(|p| !p.is_empty());
            let use_aes = opts
                .encryption_mode
                .as_deref()
                .map(|m| m.eq_ignore_ascii_case("aes256"))
                .unwrap_or(false);

            if let Some(pwd) = active_pwd {
                if !use_aes {
                    // Default: PKWARE ZipCrypto — 100% natively extractable in Windows Explorer (no 0x80004005 error!)
                    write_zipcrypto_archive(
                        &out_path,
                        &effective_pairs,
                        opts.compression_level.clamp(1, 9) as u32,
                        pwd,
                    )?;
                    notes.push(
                        "Protegido com senha compatível com Windows Explorer (ZipCrypto).".into(),
                    );
                } else {
                    let file = File::create(&out_path)?;
                    let mut zip = ZipWriter::new(file);
                    let zip_opts = SimpleFileOptions::default()
                        .compression_method(CompressionMethod::Deflated)
                        .compression_level(Some(opts.compression_level.clamp(1, 9) as i64))
                        .with_aes_encryption(AesMode::Aes256, pwd);
                    let mut buf = Vec::new();
                    for (src, rel) in &effective_pairs {
                        zip.start_file(rel, zip_opts)
                            .map_err(|e| PandoraError::Archive(e.to_string()))?;
                        buf.clear();
                        File::open(src)?.read_to_end(&mut buf)?;
                        zip.write_all(&buf)?;
                    }
                    zip.finish()
                        .map_err(|e| PandoraError::Archive(e.to_string()))?;
                    notes.push(
                        "Protegido com criptografia forte AES-256 (extraia via Pandora, 7-Zip ou WinRAR)."
                            .into(),
                    );
                }
            } else {
                let file = File::create(&out_path)?;
                let mut zip = ZipWriter::new(file);
                let zip_opts = SimpleFileOptions::default()
                    .compression_method(CompressionMethod::Deflated)
                    .compression_level(Some(opts.compression_level.clamp(1, 9) as i64));
                let mut buf = Vec::new();
                for (src, rel) in &effective_pairs {
                    zip.start_file(rel, zip_opts)
                        .map_err(|e| PandoraError::Archive(e.to_string()))?;
                    buf.clear();
                    File::open(src)?.read_to_end(&mut buf)?;
                    zip.write_all(&buf)?;
                }
                zip.finish()
                    .map_err(|e| PandoraError::Archive(e.to_string()))?;
            }
        }
        "7z" => {
            // Prepare clean staging tree if not already staged
            let root_for_7z = if opts.semantic_optimize {
                staging_temp.clone()
            } else {
                let stage_plain = staging_temp.join("plain");
                for (src, rel) in &effective_pairs {
                    let dst = stage_plain.join(rel.replace('/', "\\"));
                    if let Some(p) = dst.parent() {
                        fs::create_dir_all(p)?;
                    }
                    fs::copy(src, &dst)?;
                }
                stage_plain
            };
            sevenz_rust::compress_to_path(&root_for_7z, &out_path)
                .map_err(|e| PandoraError::Archive(format!("7z LZMA2: {}", e)))?;
            notes.push("Compactado com algoritmo LZMA2 (.7z) de alta densidade.".into());
        }
        "tar.gz" => {
            let file = File::create(&out_path)?;
            let gz = GzEncoder::new(file, Compression::new(opts.compression_level.clamp(1, 9) as u32));
            let mut tar_builder = tar::Builder::new(gz);
            for (src, rel) in &effective_pairs {
                tar_builder
                    .append_path_with_name(src, rel)
                    .map_err(|e| PandoraError::Archive(e.to_string()))?;
            }
            let gz_inner = tar_builder
                .into_inner()
                .map_err(|e| PandoraError::Archive(e.to_string()))?;
            gz_inner.finish()?;
        }
        other => {
            let _ = fs::remove_dir_all(&staging_temp);
            return Err(PandoraError::InvalidInput(format!(
                "Formato de compactação não suportado: {}",
                other
            )));
        }
    }

    let _ = fs::remove_dir_all(&staging_temp);

    let output_files = if let Some(vol_mb) = opts.split_volume_mb.filter(|&v| v > 0.0) {
        let parts = split_file_into_volumes(&out_path, vol_mb)?;
        if parts.len() > 1 {
            notes.push(format!(
                "Dividido em {} volumes de até {:.1} MB.",
                parts.len(),
                vol_mb
            ));
        }
        parts
    } else {
        vec![out_path.to_string_lossy().to_string()]
    };

    let output_bytes: u64 = output_files
        .iter()
        .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
        .sum();

    Ok(JobTelemetry::build(
        "archive",
        if opts.semantic_optimize {
            "archive_semantic"
        } else {
            "archive_create"
        },
        format!(
            "{} ({} arquivos → .{})",
            if opts.semantic_optimize {
                "Compactação Semântica"
            } else {
                "Compactação"
            },
            effective_pairs.len(),
            opts.format
        ),
        inputs.to_vec(),
        output_files,
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        notes,
    ))
}

/// Safe archive extractor with Zip-Slip path traversal protection.
pub fn extract_archive(
    archive_path: &Path,
    output_dir: &Path,
    password: Option<&str>,
) -> PandoraResult<JobTelemetry> {
    if !archive_path.exists() {
        return Err(PandoraError::NotFound(
            archive_path.to_string_lossy().to_string(),
        ));
    }
    let started = Instant::now();
    let input_bytes = fs::metadata(archive_path)?.len();
    fs::create_dir_all(output_dir)?;

    let lower = archive_path.to_string_lossy().to_ascii_lowercase();
    let mut extracted_files = Vec::new();
    let mut output_bytes = 0u64;

    if lower.ends_with(".zip") {
        let file = File::open(archive_path)?;
        let mut zip = ZipArchive::new(file).map_err(|e| PandoraError::Archive(e.to_string()))?;
        for i in 0..zip.len() {
            let mut entry = if let Some(pwd) = password.filter(|p| !p.is_empty()) {
                zip.by_index_decrypt(i, pwd.as_bytes())
                    .map_err(|e| PandoraError::Archive(format!("Senha incorreta ou erro ZIP: {}", e)))?
            } else {
                zip.by_index(i)
                    .map_err(|e| PandoraError::Archive(format!("Erro ao extrair ZIP (se tiver senha, informe-a): {}", e)))?
            };

            let Some(enclosed) = entry.enclosed_name() else {
                continue; // Zip-Slip protection
            };
            let out_path = output_dir.join(enclosed);
            if entry.is_dir() {
                fs::create_dir_all(&out_path)?;
            } else {
                if let Some(p) = out_path.parent() {
                    fs::create_dir_all(p)?;
                }
                let mut out_f = File::create(&out_path)?;
                std::io::copy(&mut entry, &mut out_f)?;
                output_bytes += fs::metadata(&out_path)?.len();
                extracted_files.push(out_path.to_string_lossy().to_string());
            }
        }
    } else if lower.ends_with(".7z") {
        if password.filter(|p| !p.is_empty()).is_some() {
            return Err(PandoraError::Archive(
                "Arquivos .7z criptografados exigem o motor externo 7z.exe; para proteção com senha nativa AES-256, utilize o formato .ZIP.".into(),
            ));
        }
        sevenz_rust::decompress_file(archive_path, output_dir)
            .map_err(|e| PandoraError::Archive(e.to_string()))?;
        for e in WalkDir::new(output_dir).into_iter().filter_map(Result::ok) {
            if e.file_type().is_file() {
                output_bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                extracted_files.push(e.path().to_string_lossy().to_string());
            }
        }
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let file = File::open(archive_path)?;
        let gz = GzDecoder::new(file);
        let mut tar = tar::Archive::new(gz);
        tar.unpack(output_dir)
            .map_err(|e| PandoraError::Archive(e.to_string()))?;
        for e in WalkDir::new(output_dir).into_iter().filter_map(Result::ok) {
            if e.file_type().is_file() {
                output_bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                extracted_files.push(e.path().to_string_lossy().to_string());
            }
        }
    } else {
        return Err(PandoraError::InvalidInput(
            "Formato não suportado para extração nativa (use .zip, .7z ou .tar.gz).".into(),
        ));
    }

    Ok(JobTelemetry::build(
        "archive",
        "archive_extract",
        format!("Extração de {} arquivo(s)", extracted_files.len()),
        vec![archive_path.to_string_lossy().to_string()],
        vec![output_dir.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![format!("{} arquivos extraídos com proteção contra path traversal.", extracted_files.len())],
    ))
}
