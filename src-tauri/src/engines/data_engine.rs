use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;

use calamine::{open_workbook_auto, Data, Reader};
use qrcode::render::svg;
use qrcode::QrCode;
use rayon::prelude::*;
use regex::Regex;
use rust_xlsxwriter::{Format, Workbook};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

use crate::domain::error::{PandoraError, PandoraResult};
use crate::domain::models::JobTelemetry;
use crate::engines::image_engine::{process_single_image, ImageProcessOptions};
use crate::engines::pdf_engine::scrub_doc_metadata;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DataConvertOptions {
    pub target_format: String, // "csv" | "xlsx" | "json" | "yaml" | "xml" | "md" | "html"
    pub csv_delimiter: Option<String>, // "auto" | "," | ";" | "\t"
    pub excel_utf8_bom: bool,
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateGroup {
    pub hash: String,
    pub size_bytes: u64,
    pub wasted_bytes: u64,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateScanResult {
    pub scanned_files: usize,
    pub duplicate_groups: Vec<DuplicateGroup>,
    pub total_duplicate_files: usize,
    pub total_wasted_bytes: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchRenameOptions {
    pub prefix: String,
    pub suffix: String,
    pub find_text: String,
    pub replace_text: String,
    pub use_regex: bool,
    pub case_mode: String, // "keep" | "lower" | "upper" | "slug"
    pub add_numbering: bool,
    pub start_number: usize,
    pub pad_digits: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchRenamePreview {
    pub original_path: String,
    pub original_name: String,
    pub new_name: String,
    pub new_path: String,
    pub changed: bool,
    pub conflict: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QrGenerateResult {
    pub svg: String,
    pub png_path: Option<String>,
}

/// Automatically repairs UTF-8 / Windows-1252 (Latin-1) Portuguese mojibake (`Ã§Ã£o` → `ção`).
fn decode_text_smart(bytes: &[u8]) -> (String, bool) {
    // Strip UTF-8 BOM if present
    let clean = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    match std::str::from_utf8(clean) {
        Ok(utf8_str) => {
            // Detect classic double-encoded UTF-8 mojibake (e.g. "Ã§", "Ã£", "Ã©")
            if utf8_str.contains("Ã§")
                || utf8_str.contains("Ã£")
                || utf8_str.contains("Ã©")
                || utf8_str.contains("Ã³")
                || utf8_str.contains("Ã¡")
            {
                let (re_bytes, _, had_err) = encoding_rs::WINDOWS_1252.encode(utf8_str);
                if !had_err {
                    if let Ok(fixed) = std::str::from_utf8(&re_bytes) {
                        return (fixed.to_string(), true);
                    }
                }
            }
            (utf8_str.to_string(), false)
        }
        Err(_) => {
            let (cow, _, _) = encoding_rs::WINDOWS_1252.decode(clean);
            (cow.into_owned(), true)
        }
    }
}

fn detect_csv_delimiter(sample: &str) -> u8 {
    let first_line = sample.lines().next().unwrap_or("");
    let semis = first_line.matches(';').count();
    let commas = first_line.matches(',').count();
    let tabs = first_line.matches('\t').count();
    if tabs > semis && tabs > commas {
        b'\t'
    } else if semis > commas {
        b';'
    } else {
        b','
    }
}

fn read_tabular_records(path: &Path) -> PandoraResult<(Vec<String>, Vec<Vec<String>>, bool)> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    match ext.as_str() {
        "csv" | "tsv" | "txt" => {
            let raw = fs::read(path)?;
            let (text, repaired) = decode_text_smart(&raw);
            let delim = if ext == "tsv" {
                b'\t'
            } else {
                detect_csv_delimiter(&text)
            };
            let mut rdr = csv::ReaderBuilder::new()
                .delimiter(delim)
                .flexible(true)
                .from_reader(text.as_bytes());
            let headers: Vec<String> = rdr
                .headers()
                .map_err(|e| PandoraError::Data(e.to_string()))?
                .iter()
                .map(|s| s.trim().to_string())
                .collect();
            let mut rows = Vec::new();
            for rec in rdr.records() {
                if let Ok(r) = rec {
                    rows.push(r.iter().map(|s| s.to_string()).collect());
                }
            }
            Ok((headers, rows, repaired))
        }
        "xlsx" | "xls" | "ods" => {
            let mut wb =
                open_workbook_auto(path).map_err(|e| PandoraError::Data(e.to_string()))?;
            let sheet_name = wb
                .sheet_names()
                .first()
                .cloned()
                .ok_or_else(|| PandoraError::Data("Planilha vazia.".into()))?;
            let range = wb
                .worksheet_range(&sheet_name)
                .map_err(|e| PandoraError::Data(e.to_string()))?;
            let mut iter = range.rows();
            let headers: Vec<String> = iter
                .next()
                .map(|row| row.iter().map(cell_to_string).collect())
                .unwrap_or_default();
            let rows: Vec<Vec<String>> = iter
                .map(|row| row.iter().map(cell_to_string).collect())
                .collect();
            Ok((headers, rows, false))
        }
        "json" => {
            let raw = fs::read(path)?;
            let (text, repaired) = decode_text_smart(&raw);
            let val: Value =
                serde_json::from_str(&text).map_err(|e| PandoraError::Data(e.to_string()))?;
            let arr = match val {
                Value::Array(a) => a,
                Value::Object(map) => {
                    // Find first array property or wrap single object
                    map.values()
                        .find_map(|v| v.as_array().cloned())
                        .unwrap_or_else(|| vec![Value::Object(map)])
                }
                _ => {
                    return Err(PandoraError::Data(
                        "JSON deve ser um objeto ou lista de objetos.".into(),
                    ))
                }
            };
            let mut headers = Vec::new();
            for item in &arr {
                if let Some(obj) = item.as_object() {
                    for k in obj.keys() {
                        if !headers.contains(k) {
                            headers.push(k.clone());
                        }
                    }
                }
            }
            let mut rows = Vec::new();
            for item in &arr {
                if let Some(obj) = item.as_object() {
                    let row = headers
                        .iter()
                        .map(|h| match obj.get(h) {
                            Some(Value::String(s)) => s.clone(),
                            Some(Value::Null) | None => String::new(),
                            Some(v) => v.to_string(),
                        })
                        .collect();
                    rows.push(row);
                }
            }
            Ok((headers, rows, repaired))
        }
        "yaml" | "yml" => {
            let raw = fs::read(path)?;
            let (text, repaired) = decode_text_smart(&raw);
            let val: Value =
                serde_yaml::from_str(&text).map_err(|e| PandoraError::Data(e.to_string()))?;
            let arr = match val {
                Value::Array(a) => a,
                other => vec![other],
            };
            let mut headers = Vec::new();
            for item in &arr {
                if let Some(obj) = item.as_object() {
                    for k in obj.keys() {
                        if !headers.contains(k) {
                            headers.push(k.clone());
                        }
                    }
                }
            }
            let mut rows = Vec::new();
            for item in &arr {
                if let Some(obj) = item.as_object() {
                    rows.push(
                        headers
                            .iter()
                            .map(|h| match obj.get(h) {
                                Some(Value::String(s)) => s.clone(),
                                Some(Value::Null) | None => String::new(),
                                Some(v) => v.to_string(),
                            })
                            .collect(),
                    );
                }
            }
            Ok((headers, rows, repaired))
        }
        other => Err(PandoraError::InvalidInput(format!(
            "Formato de dados de entrada não suportado: .{}",
            other
        ))),
    }
}

fn cell_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Float(f) => {
            if (f.fract()).abs() < f64::EPSILON {
                format!("{}", *f as i64)
            } else {
                f.to_string()
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => b.to_string(),
        other => other.to_string(),
    }
}

fn records_to_json_array(headers: &[String], rows: &[Vec<String>]) -> Vec<Value> {
    rows.iter()
        .map(|row| {
            let mut map = Map::new();
            for (idx, h) in headers.iter().enumerate() {
                let val = row.get(idx).cloned().unwrap_or_default();
                map.insert(h.clone(), Value::String(val));
            }
            Value::Object(map)
        })
        .collect()
}

fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Converts CSV / Excel (.xlsx) / JSON / YAML / XML / Markdown Table / HTML Table with UTF-8 repair.
pub fn convert_data(input_path: &Path, opts: &DataConvertOptions) -> PandoraResult<JobTelemetry> {
    if !input_path.exists() {
        return Err(PandoraError::NotFound(input_path.to_string_lossy().to_string()));
    }
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let (headers, rows, repaired_encoding) = read_tabular_records(input_path)?;

    let fmt = opts.target_format.to_ascii_lowercase();
    let out_path = opts
        .output_path
        .as_ref()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let dir = input_path.parent().unwrap_or_else(|| Path::new("."));
            let stem = input_path.file_stem().unwrap_or_default().to_string_lossy();
            dir.join(format!("{}_pandora.{}", stem, fmt))
        });
    if let Some(p) = out_path.parent() {
        fs::create_dir_all(p)?;
    }

    let mut notes = vec![format!(
        "{} coluna(s) e {} linha(s) convertidas para .{}.",
        headers.len(),
        rows.len(),
        fmt
    )];
    if repaired_encoding {
        notes.push("Codificação de acentos (UTF-8 / Windows-1252) corrigida automaticamente!".into());
    }

    match fmt.as_str() {
        "csv" => {
            let delim = match opts.csv_delimiter.as_deref() {
                Some(";") => b';',
                Some("\t") => b'\t',
                Some(",") => b',',
                _ => b';', // Brazilian Excel-friendly default
            };
            let mut out_bytes = Vec::new();
            if opts.excel_utf8_bom {
                out_bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
                notes.push("UTF-8 BOM incluído para abrir com acentos perfeitos no Excel.".into());
            }
            {
                let mut wtr = csv::WriterBuilder::new()
                    .delimiter(delim)
                    .from_writer(&mut out_bytes);
                wtr.write_record(&headers)
                    .map_err(|e| PandoraError::Data(e.to_string()))?;
                for r in &rows {
                    wtr.write_record(r)
                        .map_err(|e| PandoraError::Data(e.to_string()))?;
                }
                wtr.flush().map_err(|e| PandoraError::Data(e.to_string()))?;
            }
            fs::write(&out_path, out_bytes)?;
        }
        "xlsx" => {
            let mut wb = Workbook::new();
            let sheet = wb.add_worksheet();
            let header_fmt = Format::new().set_bold();
            for (c, h) in headers.iter().enumerate() {
                sheet
                    .write_string_with_format(0, c as u16, h, &header_fmt)
                    .map_err(|e| PandoraError::Data(e.to_string()))?;
            }
            for (r_idx, row) in rows.iter().enumerate() {
                for (c_idx, val) in row.iter().enumerate() {
                    if let Ok(num) = val.replace(',', ".").parse::<f64>() {
                        if !val.starts_with('0') || val == "0" || val.contains('.') || val.contains(',') {
                            let _ = sheet.write_number((r_idx + 1) as u32, c_idx as u16, num);
                            continue;
                        }
                    }
                    let _ = sheet.write_string((r_idx + 1) as u32, c_idx as u16, val);
                }
            }
            sheet.autofit();
            wb.save(&out_path)
                .map_err(|e| PandoraError::Data(e.to_string()))?;
        }
        "json" => {
            let arr = records_to_json_array(&headers, &rows);
            fs::write(&out_path, serde_json::to_string_pretty(&arr)?)?;
        }
        "yaml" => {
            let arr = records_to_json_array(&headers, &rows);
            let yml = serde_yaml::to_string(&arr)
                .map_err(|e| PandoraError::Data(e.to_string()))?;
            fs::write(&out_path, yml)?;
        }
        "xml" => {
            let mut xml = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<dataset>\n");
            for row in &rows {
                xml.push_str("  <record>\n");
                for (i, h) in headers.iter().enumerate() {
                    let tag: String = h
                        .chars()
                        .map(|c| if c.is_alphanumeric() || c == '_' { c } else { '_' })
                        .collect();
                    let safe_tag = if tag.is_empty() || tag.chars().next().unwrap().is_numeric() {
                        format!("col_{}", i + 1)
                    } else {
                        tag
                    };
                    let val = row.get(i).map(String::as_str).unwrap_or("");
                    xml.push_str(&format!(
                        "    <{t}>{v}</{t}>\n",
                        t = safe_tag,
                        v = escape_xml(val)
                    ));
                }
                xml.push_str("  </record>\n");
            }
            xml.push_str("</dataset>\n");
            fs::write(&out_path, xml)?;
        }
        "md" => {
            let mut md = String::new();
            md.push_str("| ");
            md.push_str(&headers.join(" | "));
            md.push_str(" |\n| ");
            md.push_str(&headers.iter().map(|_| "---").collect::<Vec<_>>().join(" | "));
            md.push_str(" |\n");
            for r in &rows {
                let padded: Vec<String> = (0..headers.len())
                    .map(|i| r.get(i).cloned().unwrap_or_default().replace('|', "\\|"))
                    .collect();
                md.push_str("| ");
                md.push_str(&padded.join(" | "));
                md.push_str(" |\n");
            }
            fs::write(&out_path, md)?;
        }
        "html" => {
            let mut html = String::from(
                "<!DOCTYPE html><html lang=\"pt-BR\"><head><meta charset=\"UTF-8\"><title>Tabela Pandora</title>\
                 <style>body{font-family:Segoe UI,sans-serif;background:#111018;color:#f3efe6;padding:24px;}\
                 table{border-collapse:collapse;width:100%;font-size:14px;}\
                 th,td{border:1px solid #2b2638;padding:8px 12px;text-align:left;}\
                 th{background:#211c2e;color:#ffb830;}tr:nth-child(even){background:#171421;}</style></head><body><table><thead><tr>",
            );
            for h in &headers {
                html.push_str(&format!("<th>{}</th>", escape_xml(h)));
            }
            html.push_str("</tr></thead><tbody>");
            for r in &rows {
                html.push_str("<tr>");
                for i in 0..headers.len() {
                    let v = r.get(i).map(String::as_str).unwrap_or("");
                    html.push_str(&format!("<td>{}</td>", escape_xml(v)));
                }
                html.push_str("</tr>");
            }
            html.push_str("</tbody></table></body></html>");
            fs::write(&out_path, html)?;
        }
        other => {
            return Err(PandoraError::InvalidInput(format!(
                "Formato de saída de dados inválido: {}",
                other
            )))
        }
    }

    let output_bytes = fs::metadata(&out_path)?.len();
    Ok(JobTelemetry::build(
        "data",
        "data_convert",
        format!("Dados convertidos → .{}", fmt),
        vec![input_path.to_string_lossy().to_string()],
        vec![out_path.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        notes,
    ))
}

/// Strips identifying metadata from OOXML Office files (.docx/.xlsx/.pptx) safely by scrubbing
/// `docProps/core.xml` and `docProps/app.xml` while preserving document integrity.
fn scrub_ooxml_metadata(src: &Path, dst: &Path) -> PandoraResult<()> {
    let in_file = File::open(src)?;
    let mut zip_in = ZipArchive::new(in_file).map_err(|e| PandoraError::Archive(e.to_string()))?;
    let out_file = File::create(dst)?;
    let mut zip_out = ZipWriter::new(out_file);

    let clean_core_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"></cp:coreProperties>"#;

    let clean_app_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"></Properties>"#;

    let mut buf = Vec::new();
    for i in 0..zip_in.len() {
        let mut entry = zip_in
            .by_index(i)
            .map_err(|e| PandoraError::Archive(e.to_string()))?;
        let name = entry.name().to_string();
        let opts = SimpleFileOptions::default().compression_method(entry.compression());
        zip_out
            .start_file(&name, opts)
            .map_err(|e| PandoraError::Archive(e.to_string()))?;

        if name.eq_ignore_ascii_case("docProps/core.xml") {
            zip_out.write_all(clean_core_xml.as_bytes())?;
        } else if name.eq_ignore_ascii_case("docProps/app.xml") {
            zip_out.write_all(clean_app_xml.as_bytes())?;
        } else {
            buf.clear();
            entry.read_to_end(&mut buf)?;
            zip_out.write_all(&buf)?;
        }
    }
    zip_out
        .finish()
        .map_err(|e| PandoraError::Archive(e.to_string()))?;
    Ok(())
}

/// Universal Privacy Metadata Scrubber: cleans EXIF/GPS (images), Info/XMP (PDF), and Author/Company (DOCX/XLSX/PPTX).
pub fn scrub_metadata_batch(
    input_paths: &[String],
    output_dir: Option<&Path>,
) -> PandoraResult<JobTelemetry> {
    if input_paths.is_empty() {
        return Err(PandoraError::InvalidInput(
            "Selecione ao menos um arquivo para limpar metadados.".into(),
        ));
    }
    let started = Instant::now();
    let input_bytes: u64 = input_paths
        .iter()
        .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
        .sum();

    let mut output_files = Vec::new();
    let mut output_bytes = 0u64;

    for raw in input_paths {
        let src = Path::new(raw);
        if !src.exists() {
            return Err(PandoraError::NotFound(raw.clone()));
        }
        let ext = src
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let dir = output_dir
            .map(Path::to_path_buf)
            .unwrap_or_else(|| src.parent().unwrap_or_else(|| Path::new(".")).to_path_buf());
        fs::create_dir_all(&dir)?;
        let stem = src.file_stem().unwrap_or_default().to_string_lossy();
        let dst = dir.join(format!("{}_limpo.{}", stem, ext));

        match ext.as_str() {
            "pdf" => {
                let mut doc =
                    lopdf::Document::load(src).map_err(|e| PandoraError::Pdf(e.to_string()))?;
                if doc.is_encrypted() {
                    let _ = doc.decrypt("");
                    doc.trailer.remove(b"Encrypt");
                }
                crate::engines::pdf_engine::sanitize_pdf_for_save(&mut doc);
                scrub_doc_metadata(&mut doc);
                doc.prune_objects();
                doc.compress();
                doc.save(&dst)
                    .map_err(|e| PandoraError::Pdf(e.to_string()))?;
            }
            "docx" | "xlsx" | "pptx" => {
                scrub_ooxml_metadata(src, &dst)?;
            }
            "jpg" | "jpeg" | "png" | "webp" | "bmp" | "tiff" => {
                let opts = ImageProcessOptions {
                    target_format: "keep".into(),
                    quality: 92,
                    png_level: 3,
                    strip_metadata: true,
                    ..Default::default()
                };
                process_single_image(src, &opts, Some(&dst))?;
            }
            _ => {
                return Err(PandoraError::InvalidInput(format!(
                    "Limpeza de metadados não suportada para .{}",
                    ext
                )));
            }
        }
        output_bytes += fs::metadata(&dst)?.len();
        output_files.push(dst.to_string_lossy().to_string());
    }

    Ok(JobTelemetry::build(
        "privacy",
        "scrub_metadata",
        format!("Metadados removidos de {} arquivo(s)", output_files.len()),
        input_paths.to_vec(),
        output_files,
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec!["GPS, autor, dispositivo, empresa e propriedades XMP/EXIF removidos localmente.".into()],
    ))
}

fn partial_blake3(path: &Path) -> std::io::Result<[u8; 32]> {
    let mut f = File::open(path)?;
    let mut buf = [0u8; 8192];
    let n = f.read(&mut buf)?;
    Ok(*blake3::hash(&buf[..n]).as_bytes())
}

fn full_blake3(path: &Path) -> std::io::Result<String> {
    let mut f = File::open(path)?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

/// Blazing-fast 3-stage duplicate file finder (Size → 8KB partial BLAKE3 → Parallel full BLAKE3).
pub fn find_duplicates(root_dir: &Path, min_size_bytes: u64) -> PandoraResult<DuplicateScanResult> {
    if !root_dir.exists() {
        return Err(PandoraError::NotFound(root_dir.to_string_lossy().to_string()));
    }
    let started = Instant::now();
    let mut by_size: HashMap<u64, Vec<PathBuf>> = HashMap::new();
    let mut scanned_files = 0usize;

    for entry in WalkDir::new(root_dir).into_iter().filter_map(Result::ok) {
        if entry.file_type().is_file() {
            scanned_files += 1;
            if let Ok(meta) = entry.metadata() {
                let sz = meta.len();
                if sz >= min_size_bytes {
                    by_size.entry(sz).or_default().push(entry.into_path());
                }
            }
        }
    }

    // Stage 2: partial 8KB hash only for colliding file sizes
    let candidates: Vec<(u64, PathBuf)> = by_size
        .into_iter()
        .filter(|(_, list)| list.len() > 1)
        .flat_map(|(sz, list)| list.into_iter().map(move |p| (sz, p)))
        .collect();

    let partial_hashed: Vec<(u64, [u8; 32], PathBuf)> = candidates
        .into_par_iter()
        .filter_map(|(sz, p)| partial_blake3(&p).ok().map(|h| (sz, h, p)))
        .collect();

    let mut by_partial: HashMap<(u64, [u8; 32]), Vec<PathBuf>> = HashMap::new();
    for (sz, h, p) in partial_hashed {
        by_partial.entry((sz, h)).or_default().push(p);
    }

    // Stage 3: full cryptographic BLAKE3 hash in parallel
    let stage3: Vec<(u64, PathBuf)> = by_partial
        .into_iter()
        .filter(|(_, list)| list.len() > 1)
        .flat_map(|((sz, _), list)| list.into_iter().map(move |p| (sz, p)))
        .collect();

    let full_hashed: Vec<(u64, String, PathBuf)> = stage3
        .into_par_iter()
        .filter_map(|(sz, p)| full_blake3(&p).ok().map(|h| (sz, h, p)))
        .collect();

    let mut by_full: HashMap<(u64, String), Vec<String>> = HashMap::new();
    for (sz, h, p) in full_hashed {
        by_full
            .entry((sz, h))
            .or_default()
            .push(p.to_string_lossy().to_string());
    }

    let mut groups: Vec<DuplicateGroup> = by_full
        .into_iter()
        .filter(|(_, list)| list.len() > 1)
        .map(|((sz, hash), mut files)| {
            files.sort();
            let wasted = sz * (files.len() as u64 - 1);
            DuplicateGroup {
                hash,
                size_bytes: sz,
                wasted_bytes: wasted,
                files,
            }
        })
        .collect();

    groups.sort_by(|a, b| b.wasted_bytes.cmp(&a.wasted_bytes));
    let total_duplicate_files: usize = groups.iter().map(|g| g.files.len() - 1).sum();
    let total_wasted_bytes: u64 = groups.iter().map(|g| g.wasted_bytes).sum();

    Ok(DuplicateScanResult {
        scanned_files,
        duplicate_groups: groups,
        total_duplicate_files,
        total_wasted_bytes,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

fn slugify(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_dash = false;
    for ch in s.chars() {
        let mapped = match ch.to_ascii_lowercase() {
            'á' | 'à' | 'ã' | 'â' | 'ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'õ' | 'ô' | 'ö' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            c if c.is_ascii_alphanumeric() => c,
            _ => '-',
        };
        if mapped == '-' {
            if !prev_dash && !out.is_empty() {
                out.push('-');
                prev_dash = true;
            }
        } else {
            out.push(mapped);
            prev_dash = false;
        }
    }
    out.trim_end_matches('-').to_string()
}

pub fn preview_batch_rename(
    paths: &[String],
    opts: &BatchRenameOptions,
) -> PandoraResult<Vec<BatchRenamePreview>> {
    let regex_compiled = if opts.use_regex && !opts.find_text.is_empty() {
        Some(
            Regex::new(&opts.find_text)
                .map_err(|e| PandoraError::InvalidInput(format!("Regex inválida: {}", e)))?,
        )
    } else {
        None
    };

    let mut seen_targets: HashMap<String, usize> = HashMap::new();
    let mut previews = Vec::with_capacity(paths.len());

    for (idx, raw) in paths.iter().enumerate() {
        let p = Path::new(raw);
        let parent = p.parent().unwrap_or_else(|| Path::new("."));
        let orig_name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
        let orig_stem = p.file_stem().unwrap_or_default().to_string_lossy().to_string();
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");

        let mut stem = orig_stem.clone();
        if !opts.find_text.is_empty() {
            if let Some(ref re) = regex_compiled {
                stem = re.replace_all(&stem, opts.replace_text.as_str()).to_string();
            } else {
                stem = stem.replace(&opts.find_text, &opts.replace_text);
            }
        }

        stem = match opts.case_mode.as_str() {
            "lower" => stem.to_lowercase(),
            "upper" => stem.to_uppercase(),
            "slug" => slugify(&stem),
            _ => stem,
        };

        let num_part = if opts.add_numbering {
            let n = opts.start_number + idx;
            let width = opts.pad_digits.clamp(1, 6);
            format!("_{:0width$}", n, width = width)
        } else {
            String::new()
        };

        let new_stem = format!("{}{}{}{}", opts.prefix, stem, opts.suffix, num_part);
        let new_name = if ext.is_empty() {
            new_stem
        } else {
            format!("{}.{}", new_stem, ext)
        };
        let new_path = parent.join(&new_name);
        let new_path_str = new_path.to_string_lossy().to_string();
        let changed = !new_name.eq(&orig_name);

        let key = new_path_str.to_lowercase();
        let count = seen_targets.entry(key).or_insert(0);
        *count += 1;
        let conflict = *count > 1 || (changed && new_path.exists());

        previews.push(BatchRenamePreview {
            original_path: raw.clone(),
            original_name: orig_name,
            new_name,
            new_path: new_path_str,
            changed,
            conflict,
        });
    }

    Ok(previews)
}

pub fn apply_batch_rename(items: &[BatchRenamePreview]) -> PandoraResult<usize> {
    let mut renamed = 0usize;
    for item in items {
        if item.changed && !item.conflict {
            fs::rename(&item.original_path, &item.new_path)?;
            renamed += 1;
        }
    }
    Ok(renamed)
}

/// Generates a crisp QR Code (SVG + optional high-res PNG) completely offline.
pub fn generate_qr_code(payload: &str, png_output: Option<&Path>) -> PandoraResult<QrGenerateResult> {
    if payload.trim().is_empty() {
        return Err(PandoraError::InvalidInput(
            "Digite o texto, link, Wi-Fi ou chave PIX para gerar o QR Code.".into(),
        ));
    }
    let code = QrCode::new(payload.as_bytes())
        .map_err(|e| PandoraError::Data(format!("QR Code: {}", e)))?;

    let svg_str = code
        .render::<svg::Color>()
        .min_dimensions(280, 280)
        .dark_color(svg::Color("#141118"))
        .light_color(svg::Color("#ffffff"))
        .build();

    let saved_png = if let Some(out) = png_output {
        if let Some(p) = out.parent() {
            fs::create_dir_all(p)?;
        }
        let img = code.render::<image::Luma<u8>>().min_dimensions(512, 512).build();
        img.save(out)
            .map_err(|e| PandoraError::Image(e.to_string()))?;
        Some(out.to_string_lossy().to_string())
    } else {
        None
    };

    Ok(QrGenerateResult {
        svg: svg_str,
        png_path: saved_png,
    })
}
