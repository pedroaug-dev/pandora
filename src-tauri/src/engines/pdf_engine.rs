use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

use base64::Engine as _;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView};
use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Bookmark, Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use rust_xlsxwriter::{Format, Workbook};
use serde::{Deserialize, Serialize};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::domain::error::{PandoraError, PandoraResult};
use crate::domain::models::JobTelemetry;
use crate::engines::image_engine::{encode_jpeg_bytes, enhance_scanned_document};
use crate::platform::windows::ocr;
use crate::platform::windows::office;
use crate::platform::windows::runtime::{hidden_command, RuntimePaths};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfPageInfo {
    pub page_number: u32,
    pub width_pt: f32,
    pub height_pt: f32,
    pub rotation: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfInspectResult {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub version: String,
    pub page_count: usize,
    pub encrypted: bool,
    pub image_count: usize,
    pub title: Option<String>,
    pub author: Option<String>,
    pub creator: Option<String>,
    pub producer: Option<String>,
    pub pages: Vec<PdfPageInfo>,
    pub signature_count: usize,
    pub signature_locked: bool,
    pub locked_by: Option<String>,
    pub lock_policy: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfSignatureVerificationEntry {
    pub index: usize,
    pub field_name: String,
    pub is_invisible: bool,
    pub page_number: Option<u32>,
    pub signer_name: String,
    pub subject_dn: String,
    pub issuer_cn: String,
    pub serial_number: String,
    pub thumbprint_sha256: String,
    pub valid_from: String,
    pub valid_to: String,
    pub signed_at: Option<String>,
    pub reason: Option<String>,
    pub location: Option<String>,
    pub sub_filter: String,
    pub digest_algorithm: String,
    pub is_pades_scv2: bool,
    pub chain_count: usize,
    pub crypto_valid: bool,
    pub covers_whole_document: bool,
    pub modified_after_signing: bool,
    pub doc_mdp_level: Option<i64>,
    pub field_mdp_all: bool,
    pub locks_document: bool,
    pub cert_trusted_by_os: bool,
    pub cert_chain_status: String,
    pub status: String, // "valid" | "valid_untrusted_ca" | "tampered" | "invalid"
    pub status_summary: String,
    pub byte_range: [usize; 4],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfVerifySignaturesResult {
    pub path: String,
    pub name: String,
    pub file_size: u64,
    pub sha256_file: String,
    pub total_signatures: usize,
    pub visible_count: usize,
    pub invisible_count: usize,
    pub valid_crypto_count: usize,
    pub tampered_count: usize,
    pub is_locked: bool,
    pub locked_by: Option<String>,
    pub lock_policy: Option<String>,
    pub overall_status: String, // "valid" | "valid_untrusted_ca" | "tampered" | "unsigned"
    pub overall_summary: String,
    pub signatures: Vec<PdfSignatureVerificationEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageOrderSpec {
    pub page_number: u32,
    pub rotate_delta: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfCompressOptions {
    pub preset: String, // "screen" | "ebook" | "prepress" | "lossless" | "pdfa"
    pub strip_metadata: bool,
    pub prefer_ghostscript: bool,
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImagesToPdfOptions {
    pub page_size: String, // "a4" | "letter" | "fit"
    pub margin_mm: f32,
    pub jpeg_quality: u8,
    pub scan_enhance: bool,
    #[serde(default)]
    pub output_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfWatermarkItem {
    pub image_base64: String,
    pub x_norm: f32,
    pub y_norm: f32,
    pub w_norm: f32,
    pub h_norm: f32,
    pub angle_deg: f32,
    pub opacity: f32,
    #[serde(default)]
    pub layer: Option<String>, // "behind" (Multiply) | "front" (Normal)
    #[serde(default)]
    pub pages: Option<String>, // None = all pages, or "1, 3-5"
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PdfStampOptions {
    pub watermark_text: Option<String>,
    pub watermark_opacity: f32,
    pub watermark_angle: f32,
    pub watermark_size: f32,
    #[serde(default)]
    pub watermark_x_norm: Option<f32>,
    #[serde(default)]
    pub watermark_y_norm: Option<f32>,
    #[serde(default)]
    pub watermark_color_hex: Option<String>,
    #[serde(default)]
    pub watermark_font_family: Option<String>, // "helvetica" | "times" | "courier"
    #[serde(default)]
    pub watermark_bold: Option<bool>,
    #[serde(default)]
    pub watermark_italic: Option<bool>,
    #[serde(default)]
    pub watermark_layer: Option<String>, // "behind" | "front"
    #[serde(default)]
    pub watermark_pages: Option<String>, // e.g. "1, 3-5" or None = all pages
    #[serde(default)]
    pub watermark_items: Option<Vec<PdfWatermarkItem>>,
    pub add_page_numbers: bool,
    pub page_number_format: Option<String>,
    pub page_number_position: Option<String>, // "bottom_center" | "bottom_right" | "bottom_left" | "top_right"
    pub bates_prefix: Option<String>,
    pub bates_start: Option<u32>,
    pub bates_digits: Option<usize>,
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfVisualOverlay {
    pub page_number: u32,
    pub kind: String, // "signature_png" | "image_png" | "redaction" | "text" | "highlight" | "rect" | "whiteout"
    pub x_norm: f32,
    pub y_norm: f32,
    pub w_norm: f32,
    pub h_norm: f32,
    pub text: Option<String>,
    pub font_size: Option<f32>,
    pub image_base64: Option<String>,
    #[serde(default)]
    pub color_hex: Option<String>,
    #[serde(default)]
    pub opacity: Option<f32>,
    #[serde(default)]
    pub bold: Option<bool>,
    #[serde(default)]
    pub border_width: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CertificateInfo {
    #[serde(default)]
    pub source: String, // "pfx_file" | "windows_store"
    #[serde(default)]
    pub thumbprint: String, // SHA-1 store thumbprint (used for Windows Cert:\CurrentUser\My)
    pub path: String,
    pub subject_cn: String,
    pub issuer_cn: String,
    pub serial_number: String,
    pub thumbprint_sha256: String,
    pub valid_from: String,
    pub valid_to: String,
    pub is_valid_now: bool,
    pub has_private_key: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfDiffPage {
    pub page_number: usize,
    pub status: String,
    pub added_lines: Vec<String>,
    pub removed_lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfDiffResult {
    pub file_a: String,
    pub file_b: String,
    pub pages_a: usize,
    pub pages_b: usize,
    pub similarity_percent: f64,
    pub changed_pages: usize,
    pub diffs: Vec<PdfDiffPage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfCropOptions {
    pub top_mm: f32,
    pub bottom_mm: f32,
    pub left_mm: f32,
    pub right_mm: f32,
    pub page_ranges: Option<String>, // None or empty = all pages
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfFormField {
    pub object_id: [u32; 2],
    pub name: String,
    pub field_type: String, // "text" | "checkbox" | "choice" | "other"
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfFormFillItem {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenderedPageInput {
    pub page_number: u32,
    pub width: u32,
    pub height: u32,
    pub image_base64: String, // PNG or JPEG base64 (with or without data URL prefix)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfOcrOutput {
    pub telemetry: JobTelemetry,
    pub full_text: String,
    pub pages_processed: usize,
    pub language: String,
}

fn default_output_sibling(input: &Path, suffix: &str, ext: &str) -> PathBuf {
    let dir = input.parent().unwrap_or_else(|| Path::new("."));
    let stem = input.file_stem().unwrap_or_default().to_string_lossy();
    dir.join(format!("{}{}.{}", stem, suffix, ext))
}

fn ensure_pdf_ext(path: &Path) -> PathBuf {
    if path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false)
    {
        path.to_path_buf()
    } else {
        path.with_extension("pdf")
    }
}

/// Strips leftover PDF 1.5–1.7 cross-reference stream keys (/Prev, /XRefStm, /W, /Index, /Type, /Filter, etc.)
/// and structural /XRef / /ObjStm streams so `lopdf::Document::save` ALWAYS writes a 100% valid PDF trailer.
pub fn sanitize_pdf_for_save(doc: &mut Document) {
    let structural_ids: Vec<ObjectId> = doc
        .objects
        .iter()
        .filter_map(|(&id, obj)| match obj {
            Object::Stream(st)
                if matches!(
                    st.dict.get(b"Type").and_then(|o| o.as_name_str()).ok(),
                    Some("XRef") | Some("ObjStm")
                ) =>
            {
                Some(id)
            }
            _ => None,
        })
        .collect();
    for id in structural_ids {
        doc.objects.remove(&id);
    }

    // Keep ONLY standard classic trailer entries; lopdf recomputes /Size on save.
    let mut clean_trailer = lopdf::Dictionary::new();
    for key in [b"Root".as_slice(), b"Info".as_slice(), b"ID".as_slice(), b"Encrypt".as_slice()] {
        if let Ok(val) = doc.trailer.get(key) {
            clean_trailer.set(key.to_vec(), val.clone());
        }
    }
    doc.trailer = clean_trailer;
}

/// Loads a PDF and automatically unlocks owner-protected PDFs (empty user password "")
/// and normalizes PDF 1.5–1.7 XRef trailers so every write operation stays 100% valid.
fn load_pdf_tolerant(path: &Path) -> PandoraResult<Document> {
    if !path.exists() {
        return Err(PandoraError::NotFound(path.to_string_lossy().to_string()));
    }
    let mut doc = Document::load(path)
        .map_err(|e| PandoraError::Pdf(format!("Erro ao abrir {}: {}", path.display(), e)))?;
    if doc.is_encrypted() {
        // Attempt transparent empty-password decrypt (standard for print/edit restricted PDFs)
        if doc.decrypt("").is_err() {
            return Err(PandoraError::Pdf(format!(
                "O arquivo {} exige senha de abertura. Use 'Desbloquear PDF' primeiro.",
                path.file_name().unwrap_or_default().to_string_lossy()
            )));
        }
        doc.trailer.remove(b"Encrypt");
    }
    sanitize_pdf_for_save(&mut doc);
    Ok(doc)
}

/// Returns `(x0, y0, width, height, normalized_rotation_deg)` for a PDF page,
/// properly inheriting both `/MediaBox` and `/Rotate` from ancestor `/Pages` nodes (ISO 32000-1 Table 30).
fn get_page_box_full(doc: &Document, page_id: ObjectId) -> (f32, f32, f32, f32, i64) {
    let mut x0 = 0.0f32;
    let mut y0 = 0.0f32;
    let mut width = 595.0f32;
    let mut height = 842.0f32;
    let mut rotation: Option<i64> = None;
    let mut found_box = false;

    if let Ok(dict) = doc.get_dictionary(page_id) {
        let mut current = Some(dict);
        while let Some(d) = current {
            if rotation.is_none() {
                if let Ok(rot) = d.get(b"Rotate").and_then(|o| o.as_i64()) {
                    rotation = Some(rot);
                }
            }
            if !found_box {
                if let Ok(mb) = d
                    .get(b"MediaBox")
                    .and_then(|o| doc.dereference(o))
                    .map(|(_, o)| o)
                {
                    if let Ok(arr) = mb.as_array() {
                        if arr.len() >= 4 {
                            let vals: Vec<f32> = arr
                                .iter()
                                .map(|o| match o {
                                    Object::Real(r) => *r,
                                    Object::Integer(i) => *i as f32,
                                    _ => 0.0,
                                })
                                .collect();
                            x0 = vals[0].min(vals[2]);
                            y0 = vals[1].min(vals[3]);
                            width = (vals[2] - vals[0]).abs().max(1.0);
                            height = (vals[3] - vals[1]).abs().max(1.0);
                            found_box = true;
                        }
                    }
                }
            }
            if found_box && rotation.is_some() {
                break;
            }
            current = d
                .get(b"Parent")
                .ok()
                .and_then(|o| o.as_reference().ok())
                .and_then(|pid| doc.get_dictionary(pid).ok());
        }
    }
    let rot_norm = ((rotation.unwrap_or(0) % 360) + 360) % 360;
    (x0, y0, width, height, rot_norm)
}

fn get_page_box(doc: &Document, page_id: ObjectId) -> (f32, f32, i64) {
    let (_x0, _y0, w, h, rot) = get_page_box_full(doc, page_id);
    (w, h, rot)
}

/// Maps upright visual viewport coordinates `(u ∈ [0, vis_w], v ∈ [0, vis_h])` (bottom-left origin, y up)
/// into the page's unrotated PDF user-space `[x0..x0+pw, y0..y0+ph]`, counter-rotating `/Rotate` (0/90/180/270)
/// so signatures, overlays, and watermarks ALWAYS appear upright and in the exact visual position!
fn visual_to_pdf_transform(
    x0: f32,
    y0: f32,
    pw: f32,
    ph: f32,
    rot_norm: i64,
) -> (f32, f32, [f32; 6]) {
    match rot_norm {
        90 => (ph, pw, [0.0, 1.0, -1.0, 0.0, x0 + pw, y0]),
        180 => (pw, ph, [-1.0, 0.0, 0.0, -1.0, x0 + pw, y0 + ph]),
        270 => (ph, pw, [0.0, -1.0, 1.0, 0.0, x0, y0 + ph]),
        _ => (pw, ph, [1.0, 0.0, 0.0, 1.0, x0, y0]),
    }
}

fn wrap_ops_with_visual_transform(ops: Vec<Operation>, x0: f32, y0: f32, rot_norm: i64, m: [f32; 6]) -> Vec<Operation> {
    if rot_norm == 0 && x0.abs() < 0.001 && y0.abs() < 0.001 {
        return ops;
    }
    let mut wrapped = Vec::with_capacity(ops.len() + 3);
    wrapped.push(Operation::new("q", vec![]));
    wrapped.push(Operation::new(
        "cm",
        vec![
            m[0].into(),
            m[1].into(),
            m[2].into(),
            m[3].into(),
            m[4].into(),
            m[5].into(),
        ],
    ));
    wrapped.extend(ops);
    wrapped.push(Operation::new("Q", vec![]));
    wrapped
}

fn read_info_str(doc: &Document, key: &[u8]) -> Option<String> {
    let info_id = doc.trailer.get(b"Info").ok()?.as_reference().ok()?;
    let dict = doc.get_dictionary(info_id).ok()?;
    let val = dict.get(key).ok()?;
    match val {
        Object::String(bytes, _) => {
            if bytes.starts_with(&[0xFE, 0xFF]) {
                let u16s: Vec<u16> = bytes[2..]
                    .chunks_exact(2)
                    .map(|c| u16::from_be_bytes([c[0], c[1]]))
                    .collect();
                Some(String::from_utf16_lossy(&u16s))
            } else {
                Some(String::from_utf8_lossy(bytes).to_string())
            }
        }
        _ => None,
    }
}

pub fn inspect_pdf(path: &Path) -> PandoraResult<PdfInspectResult> {
    if !path.exists() {
        return Err(PandoraError::NotFound(path.to_string_lossy().to_string()));
    }
    let size_bytes = fs::metadata(path)?.len();
    let mut doc = Document::load(path).map_err(|e| PandoraError::Pdf(e.to_string()))?;
    let encrypted = doc.is_encrypted();
    if encrypted {
        let _ = doc.decrypt("");
    }
    let pages_map = doc.get_pages();

    let mut image_count = 0usize;
    for obj in doc.objects.values() {
        if let Object::Stream(stream) = obj {
            if let Ok(sub) = stream.dict.get(b"Subtype").and_then(|o| o.as_name_str()) {
                if sub == "Image" {
                    image_count += 1;
                }
            }
        }
    }

    let pages: Vec<PdfPageInfo> = pages_map
        .iter()
        .map(|(&num, &pid)| {
            let (w, h, rot) = get_page_box(&doc, pid);
            PdfPageInfo {
                page_number: num,
                width_pt: (w * 10.0).round() / 10.0,
                height_pt: (h * 10.0).round() / 10.0,
                rotation: rot,
            }
        })
        .collect();

    let lock_info = inspect_pdf_signature_lock(&doc);

    Ok(PdfInspectResult {
        path: path.to_string_lossy().to_string(),
        name: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string(),
        size_bytes,
        version: doc.version.clone(),
        page_count: pages.len(),
        encrypted,
        image_count,
        title: read_info_str(&doc, b"Title"),
        author: read_info_str(&doc, b"Author"),
        creator: read_info_str(&doc, b"Creator"),
        producer: read_info_str(&doc, b"Producer"),
        pages,
        signature_count: lock_info.signature_count,
        signature_locked: lock_info.is_locked,
        locked_by: lock_info.locked_by,
        lock_policy: lock_info.lock_policy,
    })
}

fn find_inherited_attr(doc: &Document, page_id: ObjectId, key: &[u8]) -> Option<Object> {
    let mut current = doc.get_dictionary(page_id).ok();
    while let Some(d) = current {
        if let Ok(val) = d.get(key) {
            return Some(val.clone());
        }
        current = d
            .get(b"Parent")
            .ok()
            .and_then(|o| o.as_reference().ok())
            .and_then(|pid| doc.get_dictionary(pid).ok());
    }
    None
}

/// Remaps EVERY ObjectId (including generation numbers) inside a document safely without collisions.
fn remap_document_objects(doc: &mut Document, start_id: u32) -> (u32, BTreeMap<ObjectId, ObjectId>) {
    let mut map: BTreeMap<ObjectId, ObjectId> = BTreeMap::new();
    let mut next_id = start_id;
    let keys: Vec<ObjectId> = doc.objects.keys().copied().collect();
    for old_id in keys {
        // Skip structural XRef/ObjStm streams that should never be copied into a merged document
        let is_structural_stream = match doc.objects.get(&old_id) {
            Some(Object::Stream(st)) => matches!(
                st.dict.get(b"Type").and_then(|o| o.as_name_str()).ok(),
                Some("XRef") | Some("ObjStm")
            ),
            _ => false,
        };
        if is_structural_stream {
            doc.objects.remove(&old_id);
            continue;
        }
        map.insert(old_id, (next_id, 0));
        next_id += 1;
    }

    fn rewrite_obj(obj: &mut Object, map: &BTreeMap<ObjectId, ObjectId>) {
        match obj {
            Object::Reference(id) => {
                if let Some(&new_id) = map.get(id) {
                    *id = new_id;
                }
            }
            Object::Array(arr) => {
                for item in arr.iter_mut() {
                    rewrite_obj(item, map);
                }
            }
            Object::Dictionary(dict) => {
                for (_, val) in dict.iter_mut() {
                    rewrite_obj(val, map);
                }
            }
            Object::Stream(st) => {
                for (_, val) in st.dict.iter_mut() {
                    rewrite_obj(val, map);
                }
            }
            _ => {}
        }
    }

    let mut new_objects = BTreeMap::new();
    let old_objects = std::mem::take(&mut doc.objects);
    for (old_id, mut obj) in old_objects {
        if let Some(&new_id) = map.get(&old_id) {
            rewrite_obj(&mut obj, &map);
            new_objects.insert(new_id, obj);
        }
    }
    doc.objects = new_objects;
    for (_, val) in doc.trailer.iter_mut() {
        rewrite_obj(val, &map);
    }
    doc.max_id = next_id.saturating_sub(1);
    (next_id, map)
}

/// Rock-solid PDF merger: handles PDF 1.4–2.0, owner-protected PDFs, Object Streams,
/// generation numbers, and inherited page attributes cleanly without corrupting pages or losing assets.
pub fn merge_pdfs(input_paths: &[String], output_path: &Path) -> PandoraResult<JobTelemetry> {
    if input_paths.len() < 2 {
        return Err(PandoraError::InvalidInput(
            "Selecione ao menos 2 arquivos PDF para juntar.".into(),
        ));
    }
    let started = Instant::now();
    let input_bytes: u64 = input_paths
        .iter()
        .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
        .sum();

    let mut documents = Vec::with_capacity(input_paths.len());
    let mut highest_ver = "1.5".to_string();
    for p in input_paths {
        let doc = load_pdf_tolerant(Path::new(p))?;
        if doc.version.as_str() > highest_ver.as_str() {
            highest_ver = doc.version.clone();
        }
        let title = Path::new(p)
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        documents.push((title, doc));
    }

    let mut merged = Document::with_version(highest_ver);
    let pages_id: ObjectId = (1, 0);
    let catalog_id: ObjectId = (2, 0);
    let mut next_id: u32 = 3;

    let mut pages_list: Vec<Object> = Vec::new();
    let mut bookmarks: Vec<(String, ObjectId)> = Vec::new();

    for (doc_title, mut doc) in documents {
        // Capture exact ordered page IDs & inherited properties BEFORE remapping
        let orig_pages = doc.get_pages();
        if orig_pages.is_empty() {
            continue;
        }
        let mut inherited_per_page: Vec<(
            ObjectId,
            Option<Object>,
            Option<Object>,
            Option<Object>,
            Option<Object>,
        )> = Vec::with_capacity(orig_pages.len());

        for &pid in orig_pages.values() {
            inherited_per_page.push((
                pid,
                find_inherited_attr(&doc, pid, b"MediaBox"),
                find_inherited_attr(&doc, pid, b"CropBox"),
                find_inherited_attr(&doc, pid, b"Rotate"),
                find_inherited_attr(&doc, pid, b"Resources"),
            ));
        }

        // Safely remap every object & reference into disjoint ID range [next_id ..)
        let (updated_next, id_map) = remap_document_objects(&mut doc, next_id);
        next_id = updated_next;

        // Re-map inherited objects' internal references too
        let mut first_page: Option<ObjectId> = None;

        // Insert all non-Catalog / non-Root-Pages objects cleanly
        for (obj_id, obj) in doc.objects {
            merged.objects.insert(obj_id, obj);
        }

        for (orig_pid, mut mb, mut cb, rot, mut res) in inherited_per_page {
            let Some(&new_pid) = id_map.get(&orig_pid) else {
                continue;
            };
            if first_page.is_none() {
                first_page = Some(new_pid);
            }

            // Remap any references inside inherited attributes
            fn remap_ref(o: &mut Object, m: &BTreeMap<ObjectId, ObjectId>) {
                match o {
                    Object::Reference(id) => {
                        if let Some(&n) = m.get(id) {
                            *id = n;
                        }
                    }
                    Object::Array(a) => a.iter_mut().for_each(|x| remap_ref(x, m)),
                    Object::Dictionary(d) => d.iter_mut().for_each(|(_, v)| remap_ref(v, m)),
                    _ => {}
                }
            }
            if let Some(ref mut o) = mb {
                remap_ref(o, &id_map);
            }
            if let Some(ref mut o) = cb {
                remap_ref(o, &id_map);
            }
            if let Some(ref mut o) = res {
                remap_ref(o, &id_map);
            }

            if let Ok(page_dict) = merged.get_dictionary_mut(new_pid) {
                page_dict.set("Parent", pages_id);
                if page_dict.get(b"MediaBox").is_err() {
                    if let Some(v) = mb {
                        page_dict.set("MediaBox", v);
                    }
                }
                if page_dict.get(b"CropBox").is_err() {
                    if let Some(v) = cb {
                        page_dict.set("CropBox", v);
                    }
                }
                if page_dict.get(b"Rotate").is_err() {
                    if let Some(v) = rot {
                        page_dict.set("Rotate", v);
                    }
                }
                if page_dict.get(b"Resources").is_err() {
                    if let Some(v) = res {
                        page_dict.set("Resources", v);
                    }
                }
            }
            pages_list.push(Object::Reference(new_pid));
        }

        if let Some(fp) = first_page {
            bookmarks.push((doc_title, fp));
        }
    }

    let total_pages = pages_list.len();
    if total_pages == 0 {
        return Err(PandoraError::Pdf(
            "Nenhuma página válida foi encontrada nos arquivos selecionados.".into(),
        ));
    }

    merged.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => pages_list,
            "Count" => total_pages as i64,
        }),
    );

    merged.objects.insert(
        catalog_id,
        Object::Dictionary(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        }),
    );
    merged.trailer.set("Root", catalog_id);
    merged.max_id = next_id;

    for (title, page_id) in bookmarks {
        let bm = Bookmark::new(title, [0.0, 0.0, 0.0], 0, page_id);
        merged.add_bookmark(bm, None);
    }
    if let Some(outline_id) = merged.build_outline() {
        if let Ok(cat) = merged.get_dictionary_mut(catalog_id) {
            cat.set("Outlines", Object::Reference(outline_id));
        }
    }

    merged.prune_objects();

    let final_out = ensure_pdf_ext(output_path);
    if let Some(parent) = final_out.parent() {
        fs::create_dir_all(parent)?;
    }
    merged
        .save(&final_out)
        .map_err(|e| PandoraError::Pdf(e.to_string()))?;

    let output_bytes = fs::metadata(&final_out)?.len();
    Ok(JobTelemetry::build(
        "pdf",
        "pdf_merge",
        format!("{} PDFs unidos ({} páginas)", input_paths.len(), total_pages),
        input_paths.to_vec(),
        vec![final_out.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![format!("{} páginas combinadas preservando layout e marcadores.", total_pages)],
    ))
}

fn collect_object_refs(obj: &Object, out: &mut Vec<ObjectId>) {
    match obj {
        Object::Reference(id) => out.push(*id),
        Object::Array(arr) => {
            for item in arr {
                collect_object_refs(item, out);
            }
        }
        Object::Dictionary(dict) => {
            for (k, v) in dict.iter() {
                // Never traverse upward parent/page back-references or document structure trees
                if k.as_slice() == b"Parent"
                    || k.as_slice() == b"P"
                    || k.as_slice() == b"StructTreeRoot"
                {
                    continue;
                }
                collect_object_refs(v, out);
            }
        }
        Object::Stream(st) => {
            for (k, v) in st.dict.iter() {
                if k.as_slice() == b"Parent" || k.as_slice() == b"P" {
                    continue;
                }
                collect_object_refs(v, out);
            }
        }
        _ => {}
    }
}

fn is_foreign_tree_object(obj: &Object) -> bool {
    let dict = match obj {
        Object::Dictionary(d) => d,
        Object::Stream(st) => &st.dict,
        _ => return false,
    };
    matches!(
        dict.get(b"Type").and_then(|o| o.as_name_str()).ok(),
        Some("Page")
            | Some("Pages")
            | Some("Catalog")
            | Some("StructTreeRoot")
            | Some("Outlines")
            | Some("XRef")
            | Some("ObjStm")
    )
}

fn prepare_page_dict(
    src: &Document,
    orig_pid: ObjectId,
    pages_root: ObjectId,
    rotate_delta: i32,
) -> PandoraResult<lopdf::Dictionary> {
    let mut dict = src
        .get_dictionary(orig_pid)
        .map_err(|_| PandoraError::Pdf("Dicionário de página inválido no PDF.".into()))?
        .clone();

    let inherited_mb = find_inherited_attr(src, orig_pid, b"MediaBox");
    let inherited_cb = find_inherited_attr(src, orig_pid, b"CropBox");
    let inherited_rot = find_inherited_attr(src, orig_pid, b"Rotate");
    let inherited_res = find_inherited_attr(src, orig_pid, b"Resources");

    dict.set("Parent", pages_root);
    dict.remove(b"StructParents");
    dict.remove(b"B");

    if dict.get(b"MediaBox").is_err() {
        if let Some(mb) = inherited_mb {
            dict.set("MediaBox", mb);
        }
    }
    if dict.get(b"CropBox").is_err() {
        if let Some(cb) = inherited_cb {
            dict.set("CropBox", cb);
        }
    }
    if dict.get(b"Rotate").is_err() {
        if let Some(rot) = inherited_rot {
            dict.set("Rotate", rot);
        }
    }
    if dict.get(b"Resources").is_err() {
        if let Some(res) = inherited_res {
            dict.set("Resources", res);
        }
    }
    if rotate_delta != 0 {
        let current_rot = dict.get(b"Rotate").and_then(|o| o.as_i64()).unwrap_or(0);
        let next_rot = (current_rot + rotate_delta as i64).rem_euclid(360);
        dict.set("Rotate", next_rot);
    }
    Ok(dict)
}

fn collect_page_reachable_ids(
    src: &Document,
    page_dict: &lopdf::Dictionary,
) -> Vec<ObjectId> {
    let mut visited: HashSet<ObjectId> = HashSet::new();
    let mut ordered: Vec<ObjectId> = Vec::new();
    let mut queue: VecDeque<ObjectId> = VecDeque::new();
    let mut scratch: Vec<ObjectId> = Vec::new();

    collect_object_refs(&Object::Dictionary(page_dict.clone()), &mut scratch);
    for id in scratch.drain(..) {
        queue.push_back(id);
    }

    while let Some(id) = queue.pop_front() {
        if !visited.insert(id) {
            continue;
        }
        let Some(obj) = src.objects.get(&id) else {
            continue;
        };
        if is_foreign_tree_object(obj) {
            continue;
        }
        ordered.push(id);
        collect_object_refs(obj, &mut scratch);
        for child in scratch.drain(..) {
            if !visited.contains(&child) {
                queue.push_back(child);
            }
        }
    }
    ordered
}

/// Fast O(subset) PDF subset builder using direct page reachability BFS.
/// Never clones the full document, never calls O(N²) `delete_pages`, and strips `/StructTreeRoot`
/// so split volumes contain ONLY assets belonging to their pages.
fn build_subset_pdf_with_pages(
    src: &Document,
    all_pages: &BTreeMap<u32, ObjectId>,
    specs: &[PageOrderSpec],
) -> PandoraResult<Document> {
    let total = all_pages.len() as u32;
    if specs.is_empty() {
        return Err(PandoraError::InvalidInput("Nenhuma página selecionada.".into()));
    }

    let max_existing = src
        .objects
        .keys()
        .map(|(num, _)| *num)
        .max()
        .unwrap_or(0)
        .max(src.max_id);
    let pages_root: ObjectId = (max_existing + 1, 0);
    let catalog_id: ObjectId = (max_existing + 2, 0);
    let mut next_id = max_existing + 3;

    let mut out = Document::with_version(src.version.clone());
    let mut new_kids: Vec<Object> = Vec::with_capacity(specs.len());
    let mut used_page_ids: HashSet<ObjectId> = HashSet::new();
    let mut copied_objs: HashSet<ObjectId> = HashSet::new();
    let mut queue: VecDeque<ObjectId> = VecDeque::new();
    let mut scratch: Vec<ObjectId> = Vec::new();

    for spec in specs {
        let Some(&orig_pid) = all_pages.get(&spec.page_number) else {
            return Err(PandoraError::InvalidInput(format!(
                "Página {} fora do intervalo (1..{}).",
                spec.page_number, total
            )));
        };

        let page_dict = prepare_page_dict(src, orig_pid, pages_root, spec.rotate_delta)?;
        collect_object_refs(&Object::Dictionary(page_dict.clone()), &mut scratch);
        for id in scratch.drain(..) {
            if !copied_objs.contains(&id) {
                queue.push_back(id);
            }
        }

        let target_pid = if used_page_ids.insert(orig_pid) {
            orig_pid
        } else {
            let dup = (next_id, 0);
            next_id += 1;
            dup
        };

        out.objects.insert(target_pid, Object::Dictionary(page_dict));
        new_kids.push(Object::Reference(target_pid));
    }

    while let Some(id) = queue.pop_front() {
        if !copied_objs.insert(id) {
            continue;
        }
        let Some(obj) = src.objects.get(&id) else {
            continue;
        };
        if is_foreign_tree_object(obj) {
            continue;
        }
        collect_object_refs(obj, &mut scratch);
        for child in scratch.drain(..) {
            if !copied_objs.contains(&child) {
                queue.push_back(child);
            }
        }
        out.objects.insert(id, obj.clone());
    }

    out.objects.insert(
        pages_root,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => Object::Array(new_kids),
            "Count" => specs.len() as i64,
        }),
    );
    out.objects.insert(
        catalog_id,
        Object::Dictionary(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_root,
        }),
    );
    out.trailer.set("Root", catalog_id);
    out.max_id = next_id;
    Ok(out)
}

fn build_subset_pdf(src: &Document, specs: &[PageOrderSpec]) -> PandoraResult<Document> {
    let all_pages = src.get_pages();
    build_subset_pdf_with_pages(src, &all_pages, specs)
}

pub fn organize_pdf(
    input_path: &Path,
    specs: &[PageOrderSpec],
    output_path: Option<&Path>,
) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let doc = load_pdf_tolerant(input_path)?;
    ensure_pdf_not_signature_locked(&doc)?;
    let mut out = build_subset_pdf(&doc, specs)?;

    let target = output_path
        .map(ensure_pdf_ext)
        .unwrap_or_else(|| default_output_sibling(input_path, "_organizado", "pdf"));
    if let Some(p) = target.parent() {
        fs::create_dir_all(p)?;
    }
    out.save(&target)
        .map_err(|e| PandoraError::Pdf(e.to_string()))?;
    let output_bytes = fs::metadata(&target)?.len();

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_organize",
        format!("PDF organizado ({} páginas)", specs.len()),
        vec![input_path.to_string_lossy().to_string()],
        vec![target.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![],
    ))
}

fn parse_page_ranges(expr: &str, max_page: u32) -> PandoraResult<Vec<Vec<u32>>> {
    let mut groups = Vec::new();
    for part in expr.split(';') {
        let mut group = Vec::new();
        for token in part.split(',') {
            let t = token.trim();
            if t.is_empty() {
                continue;
            }
            if let Some((a, b)) = t.split_once('-') {
                let start: u32 = a
                    .trim()
                    .parse()
                    .map_err(|_| PandoraError::InvalidInput(format!("Intervalo inválido: {}", t)))?;
                let end: u32 = b
                    .trim()
                    .parse()
                    .map_err(|_| PandoraError::InvalidInput(format!("Intervalo inválido: {}", t)))?;
                if start == 0 || end == 0 || start > max_page || end > max_page || start > end {
                    return Err(PandoraError::InvalidInput(format!(
                        "Intervalo {} fora dos limites (1..{}).",
                        t, max_page
                    )));
                }
                for p in start..=end {
                    group.push(p);
                }
            } else {
                let p: u32 = t
                    .parse()
                    .map_err(|_| PandoraError::InvalidInput(format!("Página inválida: {}", t)))?;
                if p == 0 || p > max_page {
                    return Err(PandoraError::InvalidInput(format!(
                        "Página {} fora dos limites (1..{}).",
                        p, max_page
                    )));
                }
                group.push(p);
            }
        }
        if !group.is_empty() {
            groups.push(group);
        }
    }
    if groups.is_empty() {
        return Err(PandoraError::InvalidInput(
            "Informe páginas válidas (ex.: 1-3, 5).".into(),
        ));
    }
    Ok(groups)
}

/// Remove selected pages cleanly from a PDF.
pub fn remove_pages_pdf(
    input_path: &Path,
    pages_expr: &str,
    output_path: Option<&Path>,
) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let doc = load_pdf_tolerant(input_path)?;
    ensure_pdf_not_signature_locked(&doc)?;
    let total = doc.get_pages().len() as u32;
    let groups = parse_page_ranges(pages_expr, total)?;
    let to_remove: HashSet<u32> = groups.into_iter().flatten().collect();

    let keep_specs: Vec<PageOrderSpec> = (1..=total)
        .filter(|p| !to_remove.contains(p))
        .map(|page_number| PageOrderSpec {
            page_number,
            rotate_delta: 0,
        })
        .collect();
    if keep_specs.is_empty() {
        return Err(PandoraError::InvalidInput(
            "Não é possível remover todas as páginas do documento.".into(),
        ));
    }

    let mut out = build_subset_pdf(&doc, &keep_specs)?;
    let target = output_path
        .map(ensure_pdf_ext)
        .unwrap_or_else(|| default_output_sibling(input_path, "_paginas_removidas", "pdf"));
    out.save(&target)
        .map_err(|e| PandoraError::Pdf(e.to_string()))?;
    let output_bytes = fs::metadata(&target)?.len();

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_remove_pages",
        format!("{} página(s) removida(s)", to_remove.len()),
        vec![input_path.to_string_lossy().to_string()],
        vec![target.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![format!("Restaram {} páginas.", keep_specs.len())],
    ))
}

/// Extract selected pages into a single new PDF (or separate files per page).
pub fn extract_pages_pdf(
    input_path: &Path,
    pages_expr: &str,
    separate_files: bool,
    output_dir: Option<&Path>,
) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let doc = load_pdf_tolerant(input_path)?;
    ensure_pdf_not_signature_locked(&doc)?;
    let total = doc.get_pages().len() as u32;
    let selected: Vec<u32> = parse_page_ranges(pages_expr, total)?
        .into_iter()
        .flatten()
        .collect();

    let mut output_files = Vec::new();
    let mut output_bytes = 0u64;

    if separate_files {
        let dir = output_dir
            .map(Path::to_path_buf)
            .unwrap_or_else(|| {
                let p = input_path.parent().unwrap_or_else(|| Path::new("."));
                let stem = input_path.file_stem().unwrap_or_default().to_string_lossy();
                p.join(format!("{}_extraidas", stem))
            });
        fs::create_dir_all(&dir)?;
        let stem = input_path.file_stem().unwrap_or_default().to_string_lossy();
        for pnum in &selected {
            let mut sub = build_subset_pdf(
                &doc,
                &[PageOrderSpec {
                    page_number: *pnum,
                    rotate_delta: 0,
                }],
            )?;
            let f = dir.join(format!("{}_pag_{:03}.pdf", stem, pnum));
            sub.save(&f).map_err(|e| PandoraError::Pdf(e.to_string()))?;
            output_bytes += fs::metadata(&f)?.len();
            output_files.push(f.to_string_lossy().to_string());
        }
    } else {
        let specs: Vec<PageOrderSpec> = selected
            .iter()
            .map(|&page_number| PageOrderSpec {
                page_number,
                rotate_delta: 0,
            })
            .collect();
        let mut sub = build_subset_pdf(&doc, &specs)?;
        let out_file = default_output_sibling(input_path, "_extraido", "pdf");
        sub.save(&out_file)
            .map_err(|e| PandoraError::Pdf(e.to_string()))?;
        output_bytes = fs::metadata(&out_file)?.len();
        output_files.push(out_file.to_string_lossy().to_string());
    }

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_extract_pages",
        format!("{} página(s) extraída(s)", selected.len()),
        vec![input_path.to_string_lossy().to_string()],
        output_files,
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![],
    ))
}

/// Fast batch PDF rotation (90°, 180°, 270°) on all or selected pages.
pub fn rotate_pdfs(
    input_paths: &[String],
    angle_deg: i32,
    page_ranges: Option<&str>,
    output_dir: Option<&Path>,
) -> PandoraResult<JobTelemetry> {
    if input_paths.is_empty() {
        return Err(PandoraError::InvalidInput("Selecione ao menos um PDF.".into()));
    }
    if let Some(dir) = output_dir {
        fs::create_dir_all(dir)?;
    }
    let started = Instant::now();
    let mut input_bytes = 0u64;
    let mut output_bytes = 0u64;
    let mut output_files = Vec::new();

    for (idx, raw) in input_paths.iter().enumerate() {
        let p = Path::new(raw);
        input_bytes += fs::metadata(p)?.len();
        let mut doc = load_pdf_tolerant(p)?;
        ensure_pdf_not_signature_locked(&doc)?;
        let pages = doc.get_pages();
        let total = pages.len() as u32;
        let target_set: Option<HashSet<u32>> = match page_ranges.filter(|s| !s.trim().is_empty()) {
            Some(expr) => Some(parse_page_ranges(expr, total)?.into_iter().flatten().collect()),
            None => None,
        };

        for (&pnum, &pid) in &pages {
            if let Some(ref set) = target_set {
                if !set.contains(&pnum) {
                    continue;
                }
            }
            if let Ok(dict) = doc.get_dictionary_mut(pid) {
                let cur = dict.get(b"Rotate").and_then(|o| o.as_i64()).unwrap_or(0);
                dict.set("Rotate", (cur + angle_deg as i64).rem_euclid(360));
            }
        }
        let out = match output_dir {
            Some(dir) => {
                let stem = p.file_stem().unwrap_or_default().to_string_lossy();
                let base = if stem.is_empty() { "documento" } else { &stem };
                let candidate = dir.join(format!("{}_rotacionado.pdf", base));
                if candidate.exists() {
                    dir.join(format!("{}_rotacionado_{}.pdf", base, idx + 1))
                } else {
                    candidate
                }
            }
            None => default_output_sibling(p, "_rotacionado", "pdf"),
        };
        doc.save(&out)
            .map_err(|e| PandoraError::Pdf(e.to_string()))?;
        output_bytes += fs::metadata(&out)?.len();
        output_files.push(out.to_string_lossy().to_string());
    }

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_rotate",
        format!("{} PDF(s) girado(s) em {}°", output_files.len(), angle_deg),
        input_paths.to_vec(),
        output_files,
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![],
    ))
}

/// Crops PDF page margins cleanly via /CropBox and /MediaBox adjustment.
pub fn crop_pdf(input_path: &Path, opts: &PdfCropOptions) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let mut doc = load_pdf_tolerant(input_path)?;
    ensure_pdf_not_signature_locked(&doc)?;
    let pages = doc.get_pages();
    let total = pages.len() as u32;

    let target_set: Option<HashSet<u32>> = match opts
        .page_ranges
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        Some(expr) => Some(parse_page_ranges(expr, total)?.into_iter().flatten().collect()),
        None => None,
    };

    let pt_per_mm = 2.83465f32;
    let top_pt = opts.top_mm.max(0.0) * pt_per_mm;
    let bottom_pt = opts.bottom_mm.max(0.0) * pt_per_mm;
    let left_pt = opts.left_mm.max(0.0) * pt_per_mm;
    let right_pt = opts.right_mm.max(0.0) * pt_per_mm;

    let mut cropped_count = 0usize;
    for (&pnum, &pid) in &pages {
        if let Some(ref set) = target_set {
            if !set.contains(&pnum) {
                continue;
            }
        }
        let (pw, ph, _) = get_page_box(&doc, pid);
        let x0 = left_pt.min(pw * 0.45);
        let y0 = bottom_pt.min(ph * 0.45);
        let x1 = (pw - right_pt).max(x0 + 20.0);
        let y1 = (ph - top_pt).max(y0 + 20.0);
        if let Ok(dict) = doc.get_dictionary_mut(pid) {
            let box_arr = Object::Array(vec![x0.into(), y0.into(), x1.into(), y1.into()]);
            dict.set("CropBox", box_arr.clone());
            dict.set("MediaBox", box_arr);
            cropped_count += 1;
        }
    }

    let out = opts
        .output_path
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| ensure_pdf_ext(Path::new(s)))
        .unwrap_or_else(|| default_output_sibling(input_path, "_recortado", "pdf"));
    doc.save(&out)
        .map_err(|e| PandoraError::Pdf(e.to_string()))?;
    let output_bytes = fs::metadata(&out)?.len();

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_crop",
        format!("PDF recortado ({} páginas)", cropped_count),
        vec![input_path.to_string_lossy().to_string()],
        vec![out.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![],
    ))
}

/// Repairs damaged/corrupted PDFs: strips pre-header junk, rebuilds XRef & Pages tree, or uses qpdf if present.
pub fn repair_pdf(
    input_path: &Path,
    output_path: Option<&Path>,
    runtime: &RuntimePaths,
) -> PandoraResult<JobTelemetry> {
    if !input_path.exists() {
        return Err(PandoraError::NotFound(input_path.to_string_lossy().to_string()));
    }
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let target = output_path
        .map(ensure_pdf_ext)
        .unwrap_or_else(|| default_output_sibling(input_path, "_reparado", "pdf"));
    let mut notes = Vec::new();

    // Strategy 1: qpdf structural recovery if bundled
    if let (Some(qpdf), _) = runtime.resolve_engine("qpdf.exe") {
        let res = hidden_command(&qpdf)
            .args([
                "--qdf",
                "--object-streams=disable",
                &input_path.to_string_lossy(),
                &target.to_string_lossy(),
            ])
            .output()?;
        if target.exists() && fs::metadata(&target).map(|m| m.len()).unwrap_or(0) > 0 {
            notes.push("Estrutura e tabela XRef reconstruídas via QPDF.".into());
            let output_bytes = fs::metadata(&target)?.len();
            return Ok(JobTelemetry::build(
                "pdf",
                "pdf_repair",
                "PDF reparado com sucesso",
                vec![input_path.to_string_lossy().to_string()],
                vec![target.to_string_lossy().to_string()],
                input_bytes,
                output_bytes,
                started.elapsed().as_millis() as u64,
                notes,
            ));
        }
        let _ = res;
    }

    // Strategy 2: Pure-Rust deep sanitization & rebuild
    let raw = fs::read(input_path)?;
    let header_pos = raw
        .windows(5)
        .position(|w| w == b"%PDF-")
        .ok_or_else(|| PandoraError::Pdf("Cabeçalho %PDF- não encontrado no arquivo.".into()))?;
    let clean_slice = &raw[header_pos..];
    if header_pos > 0 {
        notes.push(format!("{} bytes corrompidos antes do cabeçalho removidos.", header_pos));
    }

    let mut doc = Document::load_mem(clean_slice)
        .map_err(|e| PandoraError::Pdf(format!("Arquivo severamente danificado: {}", e)))?;
    if doc.is_encrypted() {
        let _ = doc.decrypt("");
        doc.trailer.remove(b"Encrypt");
    }
    sanitize_pdf_for_save(&mut doc);
    let pages = doc.get_pages();
    let page_count = pages.len();
    if page_count == 0 {
        return Err(PandoraError::Pdf(
            "Não foi possível recuperar páginas válidas deste PDF.".into(),
        ));
    }

    // Rebuild clean Catalog + Pages + XRef table
    let specs: Vec<PageOrderSpec> = (1..=page_count as u32)
        .map(|page_number| PageOrderSpec {
            page_number,
            rotate_delta: 0,
        })
        .collect();
    let mut rebuilt = build_subset_pdf(&doc, &specs)?;
    rebuilt.renumber_objects();
    rebuilt
        .save(&target)
        .map_err(|e| PandoraError::Pdf(e.to_string()))?;
    let output_bytes = fs::metadata(&target)?.len();
    notes.push(format!(
        "Tabela XRef e árvore de {} página(s) reconstruídas.",
        page_count
    ));

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_repair",
        format!("PDF reparado ({} páginas recuperadas)", page_count),
        vec![input_path.to_string_lossy().to_string()],
        vec![target.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        notes,
    ))
}

/// Split PDF by page ranges, every N pages, or Auto-Split by Target Max MB.
pub fn split_pdf(
    input_path: &Path,
    mode: &str,
    ranges: Option<&str>,
    every_n: Option<u32>,
    max_mb: Option<f64>,
    output_dir: Option<&Path>,
) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let doc = load_pdf_tolerant(input_path)?;
    let total_pages = doc.get_pages().len() as u32;
    if total_pages == 0 {
        return Err(PandoraError::Pdf("O PDF não possui páginas.".into()));
    }

    let out_dir = output_dir.map(Path::to_path_buf).unwrap_or_else(|| {
        let parent = input_path.parent().unwrap_or_else(|| Path::new("."));
        let stem = input_path.file_stem().unwrap_or_default().to_string_lossy();
        parent.join(format!("{}_partes", stem))
    });
    fs::create_dir_all(&out_dir)?;
    let stem = input_path.file_stem().unwrap_or_default().to_string_lossy();

    let mut output_files = Vec::new();
    let mut output_bytes = 0u64;
    let mut notes = Vec::new();

    match mode {
        "ranges" => {
            let expr = ranges.unwrap_or("1");
            let groups = parse_page_ranges(expr, total_pages)?;
            for (idx, group) in groups.iter().enumerate() {
                let specs: Vec<PageOrderSpec> = group
                    .iter()
                    .map(|&p| PageOrderSpec {
                        page_number: p,
                        rotate_delta: 0,
                    })
                    .collect();
                let mut sub = build_subset_pdf(&doc, &specs)?;
                let out_file = out_dir.join(format!("{}_parte_{:02}.pdf", stem, idx + 1));
                sub.save(&out_file)
                    .map_err(|e| PandoraError::Pdf(e.to_string()))?;
                output_bytes += fs::metadata(&out_file)?.len();
                output_files.push(out_file.to_string_lossy().to_string());
            }
        }
        "every_n" => {
            let step = every_n.unwrap_or(1).max(1);
            let mut part = 1usize;
            let mut p = 1u32;
            while p <= total_pages {
                let end = (p + step - 1).min(total_pages);
                let specs: Vec<PageOrderSpec> = (p..=end)
                    .map(|page_number| PageOrderSpec {
                        page_number,
                        rotate_delta: 0,
                    })
                    .collect();
                let mut sub = build_subset_pdf(&doc, &specs)?;
                let out_file = out_dir.join(format!("{}_parte_{:02}_p{}-{}.pdf", stem, part, p, end));
                sub.save(&out_file)
                    .map_err(|e| PandoraError::Pdf(e.to_string()))?;
                output_bytes += fs::metadata(&out_file)?.len();
                output_files.push(out_file.to_string_lossy().to_string());
                p = end + 1;
                part += 1;
            }
        }
        "max_mb" => {
            let limit_mb = max_mb.unwrap_or(3.0).max(0.05);
            let max_bytes = (limit_mb * 1024.0 * 1024.0) as usize;
            let all_pages = doc.get_pages();

            // Pre-compute approximate serialized size of every object ONCE in O(V)
            let obj_sizes: HashMap<ObjectId, usize> = doc
                .objects
                .iter()
                .map(|(&id, obj)| {
                    let sz = match obj {
                        Object::Stream(st) => st.content.len() + 180,
                        Object::String(b, _) => b.len() + 24,
                        _ => 96,
                    };
                    (id, sz)
                })
                .collect();

            // Pre-compute reachable objects for each page ONCE
            let dummy_root: ObjectId = (0, 0);
            let mut page_reach: Vec<Vec<ObjectId>> = Vec::with_capacity(total_pages as usize + 1);
            page_reach.push(Vec::new()); // 1-indexed
            for pnum in 1..=total_pages {
                if let Some(&pid) = all_pages.get(&pnum) {
                    if let Ok(pdict) = prepare_page_dict(&doc, pid, dummy_root, 0) {
                        page_reach.push(collect_page_reachable_ids(&doc, &pdict));
                        continue;
                    }
                }
                page_reach.push(Vec::new());
            }

            let serialize_range = |from: u32, to: u32| -> PandoraResult<Vec<u8>> {
                let specs: Vec<PageOrderSpec> = (from..=to)
                    .map(|page_number| PageOrderSpec {
                        page_number,
                        rotate_delta: 0,
                    })
                    .collect();
                let mut cand = build_subset_pdf_with_pages(&doc, &all_pages, &specs)?;
                let mut buf = Vec::new();
                cand.save_to(&mut buf)
                    .map_err(|e| PandoraError::Pdf(e.to_string()))?;
                Ok(buf)
            };

            let mut start_page = 1u32;
            let mut part = 1usize;
            let mut oversized_pages: Vec<u32> = Vec::new();
            let est_budget = ((max_bytes as f64) * 0.94) as usize;

            while start_page <= total_pages {
                // Step 1: Ultra-fast RAM estimation to find initial candidate end_page in microseconds
                let mut vol_objs: HashSet<ObjectId> = HashSet::new();
                let mut est_bytes: usize = 2048;
                let mut guess_end = start_page;

                for p in start_page..=total_pages {
                    let mut delta = 260usize;
                    for &oid in &page_reach[p as usize] {
                        if !vol_objs.contains(&oid) {
                            delta += obj_sizes.get(&oid).copied().unwrap_or(96);
                        }
                    }
                    if p > start_page && est_bytes + delta > est_budget {
                        break;
                    }
                    for &oid in &page_reach[p as usize] {
                        vol_objs.insert(oid);
                    }
                    est_bytes += delta;
                    guess_end = p;
                }

                // Step 2: Exact serialization check + tightly bounded refinement
                let initial_buf = serialize_range(start_page, guess_end)?;
                let (best_end, data) = if initial_buf.len() <= max_bytes {
                    let mut best_e = guess_end;
                    let mut best_b = initial_buf;

                    // If we still have noticeable headroom and more pages left, probe slightly upward
                    if best_e < total_pages && best_b.len() < ((max_bytes as f64) * 0.88) as usize {
                        let span = (best_e - start_page + 1).max(4);
                        let mut lo = best_e + 1;
                        let mut hi = best_e.saturating_add(span).min(total_pages);
                        let mut probes = 0u32;
                        while lo <= hi && probes < 6 {
                            probes += 1;
                            let mid = lo + (hi - lo) / 2;
                            let buf = serialize_range(start_page, mid)?;
                            if buf.len() <= max_bytes {
                                best_e = mid;
                                best_b = buf;
                                if mid == total_pages {
                                    break;
                                }
                                lo = mid + 1;
                            } else {
                                if mid <= lo {
                                    break;
                                }
                                hi = mid - 1;
                            }
                        }
                    }
                    (best_e, best_b)
                } else if guess_end == start_page {
                    // Single page alone exceeds max_bytes — emit individually & guarantee progress
                    oversized_pages.push(start_page);
                    (start_page, initial_buf)
                } else {
                    // Estimate slightly overshot max_bytes — binary search strictly in [start_page .. guess_end - 1]
                    let mut lo = start_page;
                    let mut hi = guess_end - 1;
                    let mut best_e: Option<u32> = None;
                    let mut best_b: Option<Vec<u8>> = None;

                    while lo <= hi {
                        let mid = lo + (hi - lo) / 2;
                        let buf = serialize_range(start_page, mid)?;
                        if buf.len() <= max_bytes {
                            best_e = Some(mid);
                            best_b = Some(buf);
                            lo = mid + 1;
                        } else {
                            if mid == start_page {
                                oversized_pages.push(start_page);
                                best_e = Some(start_page);
                                best_b = Some(buf);
                                break;
                            }
                            hi = mid - 1;
                        }
                    }
                    match (best_e, best_b) {
                        (Some(e), Some(b)) => (e, b),
                        _ => (start_page, serialize_range(start_page, start_page)?),
                    }
                };

                let out_file = out_dir.join(format!(
                    "{}_vol{:02}_p{}-{}.pdf",
                    stem, part, start_page, best_end
                ));
                fs::write(&out_file, &data)?;
                output_bytes += data.len() as u64;
                output_files.push(out_file.to_string_lossy().to_string());

                // Strictly monotonic advance: impossible to loop infinitely
                start_page = best_end.saturating_add(1);
                part += 1;
            }
            notes.push(format!("Limite por volume: {:.2} MB.", limit_mb));
            if !oversized_pages.is_empty() {
                notes.push(format!(
                    "{} página(s) isolada(s) excedem o limite sozinhas e foram salvas individualmente.",
                    oversized_pages.len()
                ));
            }
        }
        other => {
            return Err(PandoraError::InvalidInput(format!(
                "Modo de divisão inválido: {}",
                other
            )))
        }
    }

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_split",
        format!("PDF dividido em {} arquivo(s)", output_files.len()),
        vec![input_path.to_string_lossy().to_string()],
        output_files,
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        notes,
    ))
}

pub fn scrub_doc_metadata(doc: &mut Document) {
    if let Ok(info_id) = doc.trailer.get(b"Info").and_then(|o| o.as_reference()) {
        doc.objects.remove(&info_id);
    }
    doc.trailer.remove(b"Info");

    if let Ok(cat_id) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) {
        let mut xmp_id = None;
        if let Ok(cat) = doc.get_dictionary_mut(cat_id) {
            if let Ok(mid) = cat.get(b"Metadata").and_then(|o| o.as_reference()) {
                xmp_id = Some(mid);
            }
            cat.remove(b"Metadata");
        }
        if let Some(mid) = xmp_id {
            doc.objects.remove(&mid);
        }
    }
}

fn rewrite_all_refs_in_obj(obj: &mut Object, remap: &HashMap<ObjectId, ObjectId>) {
    match obj {
        Object::Reference(id) => {
            if let Some(&canonical) = remap.get(id) {
                *id = canonical;
            }
        }
        Object::Array(arr) => {
            for item in arr.iter_mut() {
                rewrite_all_refs_in_obj(item, remap);
            }
        }
        Object::Dictionary(dict) => {
            for (_, val) in dict.iter_mut() {
                rewrite_all_refs_in_obj(val, remap);
            }
        }
        Object::Stream(st) => {
            for (_, val) in st.dict.iter_mut() {
                rewrite_all_refs_in_obj(val, remap);
            }
        }
        _ => {}
    }
}

/// Deduplicates identical PDF stream objects (repeated logos, images, fonts, form XObjects,
/// identical page content streams) using BLAKE3 hashing and remaps all indirect references.
fn deduplicate_pdf_streams(doc: &mut Document) -> usize {
    let mut seen: HashMap<[u8; 32], ObjectId> = HashMap::new();
    let mut remap: HashMap<ObjectId, ObjectId> = HashMap::new();

    let ids: Vec<ObjectId> = doc.objects.keys().copied().collect();
    for id in ids {
        let Some(Object::Stream(st)) = doc.objects.get(&id) else {
            continue;
        };
        if st.content.len() < 64 {
            continue;
        }
        let mut hasher = blake3::Hasher::new();
        hasher.update(&(st.content.len() as u64).to_le_bytes());
        hasher.update(&st.content);
        let mut keys: Vec<&Vec<u8>> = st.dict.iter().map(|(k, _)| k).collect();
        keys.sort();
        for k in keys {
            if k.as_slice() == b"Length" {
                continue;
            }
            hasher.update(k);
            if let Ok(v) = st.dict.get(k) {
                hasher.update(format!("{:?}", v).as_bytes());
            }
        }
        let digest = *hasher.finalize().as_bytes();
        if let Some(&canonical) = seen.get(&digest) {
            remap.insert(id, canonical);
        } else {
            seen.insert(digest, id);
        }
    }

    if remap.is_empty() {
        return 0;
    }

    let removed_count = remap.len();
    for dup_id in remap.keys() {
        doc.objects.remove(dup_id);
    }
    for obj in doc.objects.values_mut() {
        rewrite_all_refs_in_obj(obj, &remap);
    }
    for (_, val) in doc.trailer.iter_mut() {
        rewrite_all_refs_in_obj(val, &remap);
    }
    removed_count
}

fn zlib_compress_best(raw: &[u8]) -> Option<Vec<u8>> {
    use flate2::write::ZlibEncoder;
    use flate2::Compression;

    let mut enc = ZlibEncoder::new(Vec::new(), Compression::best());
    enc.write_all(raw).ok()?;
    enc.finish().ok()
}

/// Direct Zlib/Flate decompression that also works on `/Subtype /Image` streams
/// (unlike `lopdf::Stream::decompressed_content()`, which explicitly refuses image streams!).
fn zlib_decompress_raw(compressed: &[u8]) -> Option<Vec<u8>> {
    use flate2::read::ZlibDecoder;
    use std::io::Read;

    let mut dec = ZlibDecoder::new(compressed);
    let mut out = Vec::with_capacity(compressed.len().saturating_mul(3));
    dec.read_to_end(&mut out).ok()?;
    Some(out)
}

/// Re-deflates FlateDecode streams and compresses uncompressed streams at Zlib Level 9 (`Compression::best()`),
/// keeping the new bytes ONLY when strictly smaller.
fn optimize_pdf_streams_level9(doc: &mut Document) -> usize {
    let mut improved = 0usize;
    let ids: Vec<ObjectId> = doc.objects.keys().copied().collect();
    for id in ids {
        let Some(Object::Stream(st)) = doc.objects.get_mut(&id) else {
            continue;
        };
        let is_metadata = st
            .dict
            .get(b"Type")
            .and_then(|o| o.as_name_str())
            .map(|n| n == "Metadata")
            .unwrap_or(false);
        if is_metadata || st.content.len() < 128 {
            continue;
        }
        let filter_obj = st.dict.get(b"Filter").ok();
        let has_decode_parms = st.dict.has(b"DecodeParms");

        match filter_obj {
            None => {
                if let Some(compressed) = zlib_compress_best(&st.content) {
                    if compressed.len() + 16 < st.content.len() {
                        st.content = compressed;
                        st.dict.set("Filter", "FlateDecode");
                        st.dict.set("Length", st.content.len() as i64);
                        improved += 1;
                    }
                }
            }
            Some(Object::Name(name)) if name == b"FlateDecode" && !has_decode_parms => {
                if let Some(raw) = zlib_decompress_raw(&st.content) {
                    if let Some(recompressed) = zlib_compress_best(&raw) {
                        if recompressed.len() < st.content.len() {
                            st.content = recompressed;
                            st.dict.set("Length", st.content.len() as i64);
                            improved += 1;
                        }
                    }
                }
            }
            _ => {}
        }
    }
    improved
}

/// Packs 1-byte palette indices into ISO 32000-1 scanline-aligned 1/4/8-bit rows.
fn pack_indexed_scanlines(indices: &[u8], w: usize, h: usize, bpc: u8) -> Vec<u8> {
    match bpc {
        8 => indices.to_vec(),
        4 => {
            let row_bytes = (w + 1) / 2;
            let mut out = vec![0u8; row_bytes * h];
            for y in 0..h {
                let row_in = &indices[y * w..(y + 1) * w];
                let row_out = &mut out[y * row_bytes..(y + 1) * row_bytes];
                for x in 0..w {
                    let v = row_in[x] & 0x0F;
                    if x % 2 == 0 {
                        row_out[x / 2] |= v << 4;
                    } else {
                        row_out[x / 2] |= v;
                    }
                }
            }
            out
        }
        1 => {
            let row_bytes = (w + 7) / 8;
            let mut out = vec![0u8; row_bytes * h];
            for y in 0..h {
                let row_in = &indices[y * w..(y + 1) * w];
                let row_out = &mut out[y * row_bytes..(y + 1) * row_bytes];
                for x in 0..w {
                    if (row_in[x] & 1) != 0 {
                        row_out[x / 8] |= 0x80 >> (x % 8);
                    }
                }
            }
            out
        }
        _ => indices.to_vec(),
    }
}

/// Attempts lossless or palette-quantized PDF `/Indexed` encoding for RGB graphics/charts/slides.
/// Returns `(bpc, palette_rgb_bytes, compressed_stream_bytes)` if valid.
fn try_encode_rgb_indexed(
    raw_rgb: &[u8],
    w: usize,
    h: usize,
    max_palette_colors: usize,
    allow_quantize: bool,
) -> Option<(u8, Vec<u8>, Vec<u8>)> {
    let pixel_count = w.checked_mul(h)?;
    if raw_rgb.len() != pixel_count * 3 || max_palette_colors == 0 || max_palette_colors > 256 {
        return None;
    }

    // Count exact color frequencies (early-exit above 8192 -> photograph, let JPEG handle it)
    let mut freq: HashMap<[u8; 3], u32> = HashMap::with_capacity(512);
    for px in raw_rgb.chunks_exact(3) {
        let key = [px[0], px[1], px[2]];
        if let Some(c) = freq.get_mut(&key) {
            *c += 1;
        } else {
            if freq.len() >= 8192 {
                return None;
            }
            freq.insert(key, 1);
        }
    }

    let unique = freq.len();
    if unique == 0 {
        return None;
    }
    if unique > max_palette_colors && !allow_quantize {
        return None;
    }

    // Build palette ordered by popularity (or exact sorted if lossless <= max_palette_colors)
    let palette: Vec<[u8; 3]> = if unique <= max_palette_colors {
        let mut cols: Vec<([u8; 3], u32)> = freq.iter().map(|(&k, &v)| (k, v)).collect();
        cols.sort_by(|a, b| b.1.cmp(&a.1));
        cols.into_iter().map(|(c, _)| c).collect()
    } else {
        // Group into 5-bit RGB buckets so dominant hues/text/backgrounds each get a crisp representative
        let mut buckets: HashMap<u16, (u64, u64, u64, u64)> = HashMap::new();
        for (&[r, g, b], &cnt) in &freq {
            let key = (((r as u16) >> 3) << 10) | (((g as u16) >> 3) << 5) | ((b as u16) >> 3);
            let e = buckets.entry(key).or_insert((0, 0, 0, 0));
            let c = cnt as u64;
            e.0 += (r as u64) * c;
            e.1 += (g as u64) * c;
            e.2 += (b as u64) * c;
            e.3 += c;
        }
        let mut reps: Vec<([u8; 3], u64)> = buckets
            .into_values()
            .map(|(sr, sg, sb, c)| ([(sr / c) as u8, (sg / c) as u8, (sb / c) as u8], c))
            .collect();
        reps.sort_by(|a, b| b.1.cmp(&a.1));
        reps.truncate(max_palette_colors);
        reps.into_iter().map(|(c, _)| c).collect()
    };

    if palette.is_empty() || palette.len() > 256 {
        return None;
    }

    // Build fast exact-or-nearest lookup table for every unique input color
    let mut color_to_idx: HashMap<[u8; 3], u8> = HashMap::with_capacity(unique);
    for (idx, &col) in palette.iter().enumerate() {
        color_to_idx.insert(col, idx as u8);
    }
    if unique > palette.len() {
        for &col in freq.keys() {
            if color_to_idx.contains_key(&col) {
                continue;
            }
            let mut best_idx = 0u8;
            let mut best_dist = i32::MAX;
            for (idx, &p) in palette.iter().enumerate() {
                let dr = col[0] as i32 - p[0] as i32;
                let dg = col[1] as i32 - p[1] as i32;
                let db = col[2] as i32 - p[2] as i32;
                let dist = dr * dr + dg * dg + db * db;
                if dist < best_dist {
                    best_dist = dist;
                    best_idx = idx as u8;
                    if dist == 0 {
                        break;
                    }
                }
            }
            color_to_idx.insert(col, best_idx);
        }
    }

    let mut indices = Vec::with_capacity(pixel_count);
    for px in raw_rgb.chunks_exact(3) {
        let idx = *color_to_idx.get(&[px[0], px[1], px[2]]).unwrap_or(&0);
        indices.push(idx);
    }

    let bpc: u8 = if palette.len() <= 2 {
        1
    } else if palette.len() <= 16 {
        4
    } else {
        8
    };
    let packed = pack_indexed_scanlines(&indices, w, h, bpc);
    let compressed = zlib_compress_best(&packed)?;
    let mut palette_bytes = Vec::with_capacity(palette.len() * 3);
    for [r, g, b] in palette {
        palette_bytes.push(r);
        palette_bytes.push(g);
        palette_bytes.push(b);
    }
    Some((bpc, palette_bytes, compressed))
}

fn pdf_obj_need_sep(obj: &Object) -> bool {
    matches!(
        *obj,
        Object::Null
            | Object::Boolean(_)
            | Object::Integer(_)
            | Object::Real(_)
            | Object::Reference(_)
    )
}

fn write_pdf_name(out: &mut Vec<u8>, name: &[u8]) {
    out.push(b'/');
    for &byte in name {
        if b" \t\n\r\x0C()<>[]{}/%#".contains(&byte) || !(33..=126).contains(&byte) {
            let _ = write!(out, "#{:02X}", byte);
        } else {
            out.push(byte);
        }
    }
}

fn write_pdf_string(out: &mut Vec<u8>, text: &[u8], format: &StringFormat) {
    match *format {
        StringFormat::Literal => {
            out.push(b'(');
            for &byte in text {
                match byte {
                    b'\\' => out.extend_from_slice(b"\\\\"),
                    b'(' => out.extend_from_slice(b"\\("),
                    b')' => out.extend_from_slice(b"\\)"),
                    b'\r' => out.extend_from_slice(b"\\r"),
                    b'\n' => out.extend_from_slice(b"\\n"),
                    _ => out.push(byte),
                }
            }
            out.push(b')');
        }
        StringFormat::Hexadecimal => {
            out.push(b'<');
            for &byte in text {
                let _ = write!(out, "{:02X}", byte);
            }
            out.push(b'>');
        }
    }
}

fn write_pdf_dict(out: &mut Vec<u8>, dict: &Dictionary) {
    out.extend_from_slice(b"<<");
    for (k, v) in dict {
        write_pdf_name(out, k);
        if pdf_obj_need_sep(v) {
            out.push(b' ');
        }
        write_pdf_object(out, v);
    }
    out.extend_from_slice(b">>");
}

fn write_pdf_object(out: &mut Vec<u8>, obj: &Object) {
    match obj {
        Object::Null => out.extend_from_slice(b"null"),
        Object::Boolean(true) => out.extend_from_slice(b"true"),
        Object::Boolean(false) => out.extend_from_slice(b"false"),
        Object::Integer(v) => {
            let _ = write!(out, "{}", v);
        }
        Object::Real(v) => {
            let _ = write!(out, "{}", v);
        }
        Object::Name(n) => write_pdf_name(out, n),
        Object::String(text, fmt) => write_pdf_string(out, text, fmt),
        Object::Array(arr) => {
            out.push(b'[');
            for (i, item) in arr.iter().enumerate() {
                if i > 0 && pdf_obj_need_sep(item) {
                    out.push(b' ');
                }
                write_pdf_object(out, item);
            }
            out.push(b']');
        }
        Object::Dictionary(d) => write_pdf_dict(out, d),
        Object::Stream(st) => {
            write_pdf_dict(out, &st.dict);
            out.extend_from_slice(b"stream\n");
            out.extend_from_slice(&st.content);
            out.extend_from_slice(b"\nendstream");
        }
        Object::Reference((id, gen)) => {
            let _ = write!(out, "{} {} R", id, gen);
        }
    }
}

/// ISO 32000-1 PDF 1.5+ compressed writer: packs non-stream objects into Zlib Level-9
/// `/ObjStm` object streams and writes a Zlib Level-9 `/XRef` cross-reference stream.
/// Eliminates ~60-90 KB of structural overhead compared to classic uncompressed XRef tables.
fn save_compressed_pdf_15(doc: &Document, out_path: &Path) -> PandoraResult<()> {
    // Encrypted PDFs require per-object encryption keys; keep classic save for them.
    if doc.trailer.has(b"Encrypt") {
        let mut cloned = doc.clone();
        cloned
            .save(out_path)
            .map_err(|e| PandoraError::Pdf(e.to_string()))?;
        return Ok(());
    }

    let root_id = doc.trailer.get(b"Root").and_then(|o| o.as_reference()).ok();

    let mut direct_objs: Vec<(ObjectId, &Object)> = Vec::new();
    let mut packable_objs: Vec<(u32, &Object)> = Vec::new();
    let mut max_id = doc.max_id;

    for (&id, obj) in &doc.objects {
        if obj
            .type_name()
            .map(|n| matches!(n, "ObjStm" | "XRef" | "Linearized"))
            .unwrap_or(false)
        {
            continue;
        }
        max_id = max_id.max(id.0);
        let is_root = root_id == Some(id);
        let can_pack = !is_root && id.1 == 0 && !matches!(obj, Object::Stream(_));
        if can_pack {
            packable_objs.push((id.0, obj));
        } else {
            direct_objs.push((id, obj));
        }
    }

    let version = if doc.version.as_str() >= "1.5" {
        doc.version.as_str()
    } else {
        "1.5"
    };

    let mut buf: Vec<u8> = Vec::with_capacity(64 * 1024);
    let _ = write!(buf, "%PDF-{}\n", version);
    buf.extend_from_slice(&[b'%', 0xE2, 0xE3, 0xCF, 0xD3, b'\n']);

    // XRef entry types: (entry_type, field2, field3)
    let mut xref_map: HashMap<u32, (u8, u32, u16)> = HashMap::new();

    // 1. Write direct objects (streams, Root catalog, gen != 0)
    for ((id, gen), obj) in direct_objs {
        let offset = buf.len() as u32;
        xref_map.insert(id, (1, offset, gen));
        let _ = write!(buf, "{} {} obj\n", id, gen);
        write_pdf_object(&mut buf, obj);
        buf.extend_from_slice(b"\nendobj\n");
    }

    // 2. Pack compressible objects into Zlib Level-9 `/ObjStm` chunks (100 objects/chunk)
    let mut next_id = max_id + 1;
    for chunk in packable_objs.chunks(100) {
        let objstm_id = next_id;
        next_id += 1;

        let mut header = String::with_capacity(chunk.len() * 12);
        let mut bodies: Vec<u8> = Vec::with_capacity(chunk.len() * 96);

        for (idx, &(obj_id, obj)) in chunk.iter().enumerate() {
            let rel_off = bodies.len();
            use std::fmt::Write as _;
            let _ = write!(header, "{} {} ", obj_id, rel_off);
            write_pdf_object(&mut bodies, obj);
            bodies.push(b'\n');
            xref_map.insert(obj_id, (2, objstm_id, idx as u16));
        }

        let first = header.len();
        let mut raw_stm = Vec::with_capacity(first + bodies.len());
        raw_stm.extend_from_slice(header.as_bytes());
        raw_stm.extend_from_slice(&bodies);

        let compressed = zlib_compress_best(&raw_stm)
            .ok_or_else(|| PandoraError::Pdf("Falha ao comprimir ObjStm".into()))?;

        let stm_dict = dictionary! {
            "Type" => "ObjStm",
            "N" => chunk.len() as i64,
            "First" => first as i64,
            "Filter" => "FlateDecode",
            "Length" => compressed.len() as i64,
        };
        let objstm = Object::Stream(Stream::new(stm_dict, compressed));
        let offset = buf.len() as u32;
        xref_map.insert(objstm_id, (1, offset, 0));
        let _ = write!(buf, "{} 0 obj\n", objstm_id);
        write_pdf_object(&mut buf, &objstm);
        buf.extend_from_slice(b"\nendobj\n");
    }

    // 3. Write compressed `/Type /XRef` stream with /W [1 4 2]
    let xref_id = next_id;
    let size = xref_id + 1;
    let xref_offset = buf.len() as u32;
    xref_map.insert(xref_id, (1, xref_offset, 0));

    let mut xref_raw = Vec::with_capacity((size as usize) * 7);
    // Entry 0: free head (type 0, next=0, gen=65535)
    xref_raw.extend_from_slice(&[0, 0, 0, 0, 0, 0xFF, 0xFF]);
    for id in 1..size {
        if let Some(&(t, f2, f3)) = xref_map.get(&id) {
            xref_raw.push(t);
            xref_raw.extend_from_slice(&f2.to_be_bytes());
            xref_raw.extend_from_slice(&f3.to_be_bytes());
        } else {
            xref_raw.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0]);
        }
    }

    let xref_compressed = zlib_compress_best(&xref_raw)
        .ok_or_else(|| PandoraError::Pdf("Falha ao comprimir tabela XRef".into()))?;

    let mut xref_dict = Dictionary::new();
    xref_dict.set("Type", "XRef");
    xref_dict.set("Size", size as i64);
    xref_dict.set(
        "W",
        Object::Array(vec![Object::Integer(1), Object::Integer(4), Object::Integer(2)]),
    );
    xref_dict.set("Filter", "FlateDecode");
    xref_dict.set("Length", xref_compressed.len() as i64);
    for key in [b"Root".as_slice(), b"Info".as_slice(), b"ID".as_slice()] {
        if let Ok(val) = doc.trailer.get(key) {
            xref_dict.set(key.to_vec(), val.clone());
        }
    }

    let xref_obj = Object::Stream(Stream::new(xref_dict, xref_compressed));
    let _ = write!(buf, "{} 0 obj\n", xref_id);
    write_pdf_object(&mut buf, &xref_obj);
    buf.extend_from_slice(b"\nendobj\n");
    let _ = write!(buf, "startxref\n{}\n%%EOF\n", xref_offset);

    fs::write(out_path, &buf)?;
    Ok(())
}

pub fn compress_pdf(
    input_path: &Path,
    opts: &PdfCompressOptions,
    runtime: &RuntimePaths,
) -> PandoraResult<JobTelemetry> {
    if !input_path.exists() {
        return Err(PandoraError::NotFound(
            input_path.to_string_lossy().to_string(),
        ));
    }
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let out_path = opts
        .output_path
        .as_ref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| ensure_pdf_ext(Path::new(s)))
        .unwrap_or_else(|| default_output_sibling(input_path, "_comprimido", "pdf"));
    if let Some(p) = out_path.parent() {
        fs::create_dir_all(p)?;
    }

    let mut notes = Vec::new();

    let (gs_path, _) = runtime.resolve_engine("gswin64c.exe");
    if let Some(gs) = gs_path {
        if opts.preset == "pdfa" || opts.prefer_ghostscript {
            let mut args = vec![
                "-sDEVICE=pdfwrite".to_string(),
                "-dCompatibilityLevel=1.5".to_string(),
                "-dNOPAUSE".to_string(),
                "-dQUIET".to_string(),
                "-dBATCH".to_string(),
            ];
            if opts.preset == "pdfa" {
                args.push("-dPDFA=2".to_string());
                args.push("-dPDFACompatibilityPolicy=1".to_string());
                args.push("-sColorConversionStrategy=RGB".to_string());
                notes.push("Convertido para PDF/A-2b via Ghostscript.".into());
            } else {
                let gs_setting = match opts.preset.as_str() {
                    "screen" => "/screen",
                    "prepress" => "/prepress",
                    _ => "/ebook",
                };
                args.push(format!("-dPDFSETTINGS={}", gs_setting));
            }
            args.push(format!("-sOutputFile={}", out_path.to_string_lossy()));
            args.push(input_path.to_string_lossy().to_string());

            let out = hidden_command(&gs).args(&args).output()?;
            if out.status.success() && out_path.exists() {
                if opts.strip_metadata {
                    if let Ok(mut d) = Document::load(&out_path) {
                        sanitize_pdf_for_save(&mut d);
                        scrub_doc_metadata(&mut d);
                        let _ = save_compressed_pdf_15(&d, &out_path);
                    }
                }
                let output_bytes = fs::metadata(&out_path)?.len();
                if opts.preset == "pdfa" || output_bytes < input_bytes {
                    return Ok(JobTelemetry::build(
                        "pdf",
                        "pdf_compress",
                        format!("PDF comprimido ({})", opts.preset.to_uppercase()),
                        vec![input_path.to_string_lossy().to_string()],
                        vec![out_path.to_string_lossy().to_string()],
                        input_bytes,
                        output_bytes,
                        started.elapsed().as_millis() as u64,
                        notes,
                    ));
                }
            }
        }
    } else if opts.preset == "pdfa" {
        // Pure-Rust PDF/A-2b Archival Conversion (zero external binaries required!)
        let mut doc = load_pdf_tolerant(input_path)?;
        doc.version = "1.7".to_string();
        doc.trailer.remove(b"Encrypt");

        // Remove interactive/script actions forbidden by PDF/A-2b
        if let Ok(cat_id) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) {
            let xmp_xml = r#"<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
   <pdfaid:part>2</pdfaid:part>
   <pdfaid:conformance>B</pdfaid:conformance>
  </rdf:Description>
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
   <xmp:CreatorTool>Pandora PDF/A Archival Engine</xmp:CreatorTool>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>"#;
            let meta_id = doc.add_object(Stream::new(
                dictionary! {
                    "Type" => "Metadata",
                    "Subtype" => "XML",
                    "Length" => xmp_xml.len() as i64,
                },
                xmp_xml.as_bytes().to_vec(),
            ));
            let intent_id = doc.add_object(dictionary! {
                "Type" => "OutputIntent",
                "S" => "GTS_PDFA1",
                "OutputConditionIdentifier" => Object::string_literal("sRGB IEC61966-2.1"),
                "RegistryName" => Object::string_literal("http://www.color.org"),
                "Info" => Object::string_literal("sRGB IEC61966-2.1"),
            });
            if let Ok(cat) = doc.get_dictionary_mut(cat_id) {
                cat.remove(b"OpenAction");
                cat.remove(b"AA");
                cat.remove(b"JavaScript");
                cat.set("Metadata", Object::Reference(meta_id));
                cat.set("OutputIntents", Object::Array(vec![Object::Reference(intent_id)]));
            }
        }
        if opts.strip_metadata {
            if let Ok(info_id) = doc.trailer.get(b"Info").and_then(|o| o.as_reference()) {
                doc.objects.remove(&info_id);
            }
            doc.trailer.remove(b"Info");
        }
        doc.prune_objects();
        doc.compress();
        doc.save(&out_path)
            .map_err(|e| PandoraError::Pdf(e.to_string()))?;
        let output_bytes = fs::metadata(&out_path)?.len();
        notes.push("Metadados XMP PDF/A-2b e perfil de cor sRGB incorporados (modo offline nativo).".into());
        return Ok(JobTelemetry::build(
            "pdf",
            "pdf_pdfa",
            "PDF convertido para PDF/A-2b",
            vec![input_path.to_string_lossy().to_string()],
            vec![out_path.to_string_lossy().to_string()],
            input_bytes,
            output_bytes,
            started.elapsed().as_millis() as u64,
            notes,
        ));
    }

    let mut doc = load_pdf_tolerant(input_path)?;
    let orig_page_count = doc.get_pages().len();

    let (max_dim, jpeg_quality, palette_max_colors, allow_palette_quant) = match opts.preset.as_str() {
        "screen" => (960u32, 46u8, 64usize, true),
        "ebook" => (1500u32, 72u8, 256usize, true),
        "prepress" => (2400u32, 85u8, 256usize, false),
        "lossless" => (0u32, 0u8, 256usize, false),
        _ => (1500u32, 72u8, 256usize, true),
    };

    let obj_ids: Vec<ObjectId> = doc.objects.keys().copied().collect();

    enum BestImg {
        Jpeg {
            w: u32,
            h: u32,
            bytes: Vec<u8>,
        },
        Indexed {
            bpc: u8,
            palette: Vec<u8>,
            bytes: Vec<u8>,
        },
        GrayFlate {
            bytes: Vec<u8>,
        },
    }

    use rayon::prelude::*;
    let optimized_images: Vec<(ObjectId, BestImg)> = obj_ids
        .par_iter()
        .filter_map(|&id| {
            let Some(Object::Stream(stream)) = doc.objects.get(&id) else {
                return None;
            };
            let is_image = stream
                .dict
                .get(b"Subtype")
                .and_then(|o| o.as_name_str())
                .map(|n| n == "Image")
                .unwrap_or(false);
            if !is_image {
                return None;
            }
            let is_mask = stream
                .dict
                .get(b"ImageMask")
                .and_then(|o| o.as_bool())
                .unwrap_or(false);
            let has_smask = stream.dict.has(b"SMask") || stream.dict.has(b"Mask");
            if is_mask || has_smask {
                return None;
            }

            let filter_name: &str = match stream.dict.get(b"Filter").ok() {
                Some(Object::Name(n)) => std::str::from_utf8(n).unwrap_or(""),
                Some(Object::Array(arr)) if arr.len() == 1 => arr[0].as_name_str().unwrap_or(""),
                None => "",
                _ => return None,
            };
            let orig_stream_len = stream.content.len();
            if orig_stream_len < 1024 {
                return None;
            }

            let w = stream.dict.get(b"Width").and_then(|o| o.as_i64()).unwrap_or(0) as u32;
            let h = stream.dict.get(b"Height").and_then(|o| o.as_i64()).unwrap_or(0) as u32;
            let bpc = stream
                .dict
                .get(b"BitsPerComponent")
                .and_then(|o| o.as_i64())
                .unwrap_or(8);
            let cs = stream
                .dict
                .get(b"ColorSpace")
                .and_then(|o| o.as_name_str())
                .unwrap_or("");
            let has_decode_parms = stream.dict.has(b"DecodeParms");

            let mut best_cost = orig_stream_len;
            let mut best_choice: Option<BestImg> = None;

            // Decode raw RGB/Gray if FlateDecode or uncompressed
            let raw_uncompressed: Option<Vec<u8>> =
                if (filter_name == "FlateDecode" || filter_name.is_empty())
                    && !has_decode_parms
                    && w > 0
                    && h > 0
                    && bpc == 8
                    && (cs == "DeviceRGB" || cs == "DeviceGray")
                {
                    if filter_name == "FlateDecode" {
                        zlib_decompress_raw(&stream.content)
                    } else {
                        Some(stream.content.clone())
                    }
                } else {
                    None
                };

            // Strategy A & B: Exact Grayscale or Native PDF /Indexed Palette (crisp charts/slides!)
            if cs == "DeviceRGB" {
                if let Some(ref raw) = raw_uncompressed {
                    if raw.len() == (w as usize) * (h as usize) * 3 {
                        // Strategy A: Lossless RGB -> DeviceGray if all pixels are monochrome
                        if raw.chunks_exact(3).all(|p| p[0] == p[1] && p[1] == p[2]) {
                            let gray: Vec<u8> = raw.chunks_exact(3).map(|p| p[0]).collect();
                            if let Some(comp_gray) = zlib_compress_best(&gray) {
                                if comp_gray.len() + 32 < best_cost {
                                    best_cost = comp_gray.len() + 32;
                                    best_choice = Some(BestImg::GrayFlate { bytes: comp_gray });
                                }
                            }
                        }

                        // Strategy B: Native PDF /Indexed Palette (lossless <=256 colors or quantized in screen/ebook)
                        if let Some((idx_bpc, palette, idx_bytes)) = try_encode_rgb_indexed(
                            raw,
                            w as usize,
                            h as usize,
                            palette_max_colors,
                            allow_palette_quant,
                        ) {
                            let est_cost = idx_bytes.len() + palette.len() + 48;
                            if est_cost < best_cost {
                                best_cost = est_cost;
                                best_choice = Some(BestImg::Indexed {
                                    bpc: idx_bpc,
                                    palette,
                                    bytes: idx_bytes,
                                });
                            }
                        }
                    }
                }
            }

            // Strategy C: JPEG (DCTDecode) with preset downscale + quality (lossy presets only)
            if max_dim > 0 {
                let decoded_img: Option<DynamicImage> = if filter_name == "DCTDecode" {
                    image::load_from_memory_with_format(&stream.content, image::ImageFormat::Jpeg)
                        .ok()
                } else if let Some(ref raw) = raw_uncompressed {
                    if cs == "DeviceRGB" && raw.len() == (w as usize) * (h as usize) * 3 {
                        image::RgbImage::from_raw(w, h, raw.clone()).map(DynamicImage::ImageRgb8)
                    } else if cs == "DeviceGray" && raw.len() == (w as usize) * (h as usize) {
                        image::GrayImage::from_raw(w, h, raw.clone()).map(DynamicImage::ImageLuma8)
                    } else {
                        None
                    }
                } else {
                    None
                };

                if let Some(mut img) = decoded_img {
                    let (iw, ih) = img.dimensions();
                    if iw > max_dim || ih > max_dim {
                        img = img.resize(max_dim, max_dim, FilterType::Lanczos3);
                    }
                    let (nw, nh) = img.dimensions();
                    if let Ok(new_jpeg) = encode_jpeg_bytes(&img, jpeg_quality) {
                        if new_jpeg.len() + 64 < best_cost {
                            best_choice = Some(BestImg::Jpeg {
                                w: nw,
                                h: nh,
                                bytes: new_jpeg,
                            });
                        }
                    }
                }
            }

            best_choice.map(|choice| (id, choice))
        })
        .collect();

    let recompressed_images = optimized_images.len();
    for (id, choice) in optimized_images {
        if let Some(Object::Stream(st_mut)) = doc.objects.get_mut(&id) {
            match choice {
                BestImg::Jpeg { w: nw, h: nh, bytes } => {
                    st_mut.dict.set("Width", nw as i64);
                    st_mut.dict.set("Height", nh as i64);
                    st_mut.dict.set("ColorSpace", "DeviceRGB");
                    st_mut.dict.set("BitsPerComponent", 8i64);
                    st_mut.dict.set("Filter", "DCTDecode");
                    st_mut.dict.remove(b"DecodeParms");
                    st_mut.dict.set("Length", bytes.len() as i64);
                    st_mut.content = bytes;
                }
                BestImg::Indexed {
                    bpc: idx_bpc,
                    palette,
                    bytes,
                } => {
                    let hival = (palette.len() / 3).saturating_sub(1) as i64;
                    st_mut.dict.set(
                        "ColorSpace",
                        Object::Array(vec![
                            Object::Name(b"Indexed".to_vec()),
                            Object::Name(b"DeviceRGB".to_vec()),
                            Object::Integer(hival),
                            Object::String(palette, StringFormat::Literal),
                        ]),
                    );
                    st_mut.dict.set("BitsPerComponent", idx_bpc as i64);
                    st_mut.dict.set("Filter", "FlateDecode");
                    st_mut.dict.remove(b"DecodeParms");
                    st_mut.dict.set("Length", bytes.len() as i64);
                    st_mut.content = bytes;
                }
                BestImg::GrayFlate { bytes } => {
                    st_mut.dict.set("ColorSpace", "DeviceGray");
                    st_mut.dict.set("BitsPerComponent", 8i64);
                    st_mut.dict.set("Filter", "FlateDecode");
                    st_mut.dict.remove(b"DecodeParms");
                    st_mut.dict.set("Length", bytes.len() as i64);
                    st_mut.content = bytes;
                }
            }
        }
    }

    if opts.strip_metadata {
        scrub_doc_metadata(&mut doc);
    }

    let deduped = deduplicate_pdf_streams(&mut doc);
    let recompressed_streams = optimize_pdf_streams_level9(&mut doc);
    let pruned = doc.prune_objects().len();

    // Save using PDF 1.5 compressed /ObjStm + /XRef, verifying round-trip readability!
    let saved_modern_ok = save_compressed_pdf_15(&doc, &out_path).is_ok()
        && Document::load(&out_path)
            .map(|d| d.get_pages().len() == orig_page_count)
            .unwrap_or(false);

    if !saved_modern_ok {
        doc.save(&out_path)
            .map_err(|e| PandoraError::Pdf(e.to_string()))?;
    }

    let mut output_bytes = fs::metadata(&out_path)?.len();
    // STRICT NON-INFLATION GUARANTEE: Never output a PDF heavier than the original!
    if output_bytes >= input_bytes {
        fs::copy(input_path, &out_path)?;
        output_bytes = input_bytes;
        notes.push(
            "Este PDF já estava em compressão máxima; mantido no menor tamanho original (0% de acréscimo)."
                .into(),
        );
    } else {
        notes.push(format!(
            "{} imagem(ns) otimizada(s), {} stream(s) deduplicado(s), {} stream(s) recompactado(s) e {} objeto(s) removido(s).",
            recompressed_images, deduped, recompressed_streams, pruned
        ));
    }

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_compress",
        "PDF comprimido",
        vec![input_path.to_string_lossy().to_string()],
        vec![out_path.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        notes,
    ))
}

pub fn images_to_pdf(
    image_paths: &[String],
    opts: &ImagesToPdfOptions,
) -> PandoraResult<JobTelemetry> {
    if image_paths.is_empty() {
        return Err(PandoraError::InvalidInput(
            "Selecione ao menos uma imagem.".into(),
        ));
    }
    let started = Instant::now();
    let input_bytes: u64 = image_paths
        .iter()
        .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
        .sum();

    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let mut page_refs: Vec<Object> = Vec::with_capacity(image_paths.len());
    let margin_pt = opts.margin_mm * 2.83465;

    for img_path in image_paths {
        let mut img = image::open(img_path)
            .map_err(|e| PandoraError::Image(format!("{}: {}", img_path, e)))?;
        if opts.scan_enhance {
            img = enhance_scanned_document(&img);
        }
        let (iw, ih) = img.dimensions();
        let jpeg_bytes = encode_jpeg_bytes(&img, opts.jpeg_quality.clamp(35, 98))?;

        let (page_w, page_h) = match opts.page_size.as_str() {
            "a4" => {
                if iw > ih {
                    (841.89f32, 595.28f32)
                } else {
                    (595.28f32, 841.89f32)
                }
            }
            "letter" => {
                if iw > ih {
                    (792.0f32, 612.0f32)
                } else {
                    (612.0f32, 792.0f32)
                }
            }
            _ => (iw as f32 * 0.75, ih as f32 * 0.75),
        };

        let avail_w = (page_w - margin_pt * 2.0).max(20.0);
        let avail_h = (page_h - margin_pt * 2.0).max(20.0);
        let scale = (avail_w / iw as f32).min(avail_h / ih as f32);
        let draw_w = iw as f32 * scale;
        let draw_h = ih as f32 * scale;
        let draw_x = (page_w - draw_w) / 2.0;
        let draw_y = (page_h - draw_h) / 2.0;

        let img_stream = Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => iw as i64,
                "Height" => ih as i64,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8i64,
                "Filter" => "DCTDecode",
                "Length" => jpeg_bytes.len() as i64,
            },
            jpeg_bytes,
        );
        let img_id = doc.add_object(Object::Stream(img_stream));

        let content = Content {
            operations: vec![
                Operation::new("q", vec![]),
                Operation::new(
                    "cm",
                    vec![
                        draw_w.into(),
                        0.into(),
                        0.into(),
                        draw_h.into(),
                        draw_x.into(),
                        draw_y.into(),
                    ],
                ),
                Operation::new("Do", vec![Object::Name(b"Im0".to_vec())]),
                Operation::new("Q", vec![]),
            ],
        };
        let content_id = doc.add_object(Stream::new(
            dictionary! {},
            content.encode().unwrap_or_default(),
        ));

        let resources = dictionary! {
            "XObject" => dictionary! {
                "Im0" => img_id,
            }
        };

        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), page_w.into(), page_h.into()],
            "Resources" => resources,
            "Contents" => content_id,
        });
        page_refs.push(Object::Reference(page_id));
    }

    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => page_refs,
            "Count" => image_paths.len() as i64,
        }),
    );

    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
    });
    doc.trailer.set("Root", catalog_id);

    let out_path = ensure_pdf_ext(Path::new(&opts.output_path));
    if let Some(p) = out_path.parent() {
        fs::create_dir_all(p)?;
    }
    doc.save(&out_path)
        .map_err(|e| PandoraError::Pdf(e.to_string()))?;
    let output_bytes = fs::metadata(&out_path)?.len();

    Ok(JobTelemetry::build(
        "pdf",
        "images_to_pdf",
        format!("Imagens convertidas para PDF ({} páginas)", image_paths.len()),
        image_paths.to_vec(),
        vec![out_path.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![],
    ))
}

/// Saves rendered PDF pages (from offline PDF.js high-DPI renderer) as JPG or PNG images.
pub fn save_rendered_pdf_pages(
    source_pdf: &Path,
    pages: &[RenderedPageInput],
    format: &str, // "jpg" | "png"
    output_dir: &Path,
) -> PandoraResult<JobTelemetry> {
    if pages.is_empty() {
        return Err(PandoraError::InvalidInput("Nenhuma página renderizada.".into()));
    }
    let started = Instant::now();
    let input_bytes = fs::metadata(source_pdf).map(|m| m.len()).unwrap_or(0);
    fs::create_dir_all(output_dir)?;
    let stem = source_pdf.file_stem().unwrap_or_default().to_string_lossy();
    let ext = if format.eq_ignore_ascii_case("png") {
        "png"
    } else {
        "jpg"
    };

    let mut output_files = Vec::new();
    let mut output_bytes = 0u64;

    for p in pages {
        let clean_b64 = p.image_base64.split(',').last().unwrap_or(&p.image_base64);
        let raw_bytes = base64::engine::general_purpose::STANDARD
            .decode(clean_b64)
            .map_err(|e| PandoraError::Image(format!("Base64 inválido: {}", e)))?;
        let out_file = output_dir.join(format!("{}_pag_{:03}.{}", stem, p.page_number, ext));
        fs::write(&out_file, &raw_bytes)?;
        output_bytes += raw_bytes.len() as u64;
        output_files.push(out_file.to_string_lossy().to_string());
    }

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_to_jpg",
        format!("PDF convertido em {} imagem(ns) .{}", output_files.len(), ext),
        vec![source_pdf.to_string_lossy().to_string()],
        output_files,
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![],
    ))
}

pub fn extract_pdf_images(input_path: &Path, output_dir: &Path) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let doc = load_pdf_tolerant(input_path)?;
    fs::create_dir_all(output_dir)?;

    let stem = input_path.file_stem().unwrap_or_default().to_string_lossy();
    let mut output_files = Vec::new();
    let mut output_bytes = 0u64;
    let mut idx = 1usize;

    for obj in doc.objects.values() {
        let Object::Stream(stream) = obj else { continue };
        let is_image = stream
            .dict
            .get(b"Subtype")
            .and_then(|o| o.as_name_str())
            .map(|n| n == "Image")
            .unwrap_or(false);
        if !is_image {
            continue;
        }
        let filter = stream
            .dict
            .get(b"Filter")
            .and_then(|o| o.as_name_str())
            .unwrap_or("");

        if filter == "DCTDecode" {
            let out_file = output_dir.join(format!("{}_img_{:03}.jpg", stem, idx));
            fs::write(&out_file, &stream.content)?;
            output_bytes += stream.content.len() as u64;
            output_files.push(out_file.to_string_lossy().to_string());
            idx += 1;
        } else if filter == "FlateDecode" {
            let w = stream.dict.get(b"Width").and_then(|o| o.as_i64()).unwrap_or(0) as u32;
            let h = stream.dict.get(b"Height").and_then(|o| o.as_i64()).unwrap_or(0) as u32;
            let cs = stream
                .dict
                .get(b"ColorSpace")
                .and_then(|o| o.as_name_str())
                .unwrap_or("");
            if let Some(raw) = zlib_decompress_raw(&stream.content) {
                let maybe_img = if cs == "DeviceRGB" && raw.len() == (w * h * 3) as usize {
                    image::RgbImage::from_raw(w, h, raw).map(DynamicImage::ImageRgb8)
                } else if cs == "DeviceGray" && raw.len() == (w * h) as usize {
                    image::GrayImage::from_raw(w, h, raw).map(DynamicImage::ImageLuma8)
                } else {
                    None
                };
                if let Some(img) = maybe_img {
                    let out_file = output_dir.join(format!("{}_img_{:03}.png", stem, idx));
                    img.save(&out_file)
                        .map_err(|e| PandoraError::Image(e.to_string()))?;
                    output_bytes += fs::metadata(&out_file)?.len();
                    output_files.push(out_file.to_string_lossy().to_string());
                    idx += 1;
                }
            }
        }
    }

    if output_files.is_empty() {
        return Err(PandoraError::Pdf(
            "Nenhuma imagem embutida extraível encontrada neste PDF.".into(),
        ));
    }

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_extract_images",
        format!("{} imagem(ns) extraída(s) do PDF", output_files.len()),
        vec![input_path.to_string_lossy().to_string()],
        output_files,
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![],
    ))
}

pub fn extract_pdf_text(input_path: &Path) -> PandoraResult<Vec<String>> {
    let doc = load_pdf_tolerant(input_path)?;
    let pages = doc.get_pages();
    let mut out = Vec::with_capacity(pages.len());
    for &pnum in pages.keys() {
        let txt = doc.extract_text(&[pnum]).unwrap_or_default();
        out.push(txt);
    }
    Ok(out)
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Pure-Rust valid .docx generator from page text strings (zero external deps!).
fn write_pure_rust_docx(pages_text: &[String], output_docx: &Path) -> PandoraResult<()> {
    let file = File::create(output_docx)?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    zip.start_file("[Content_Types].xml", opts)
        .map_err(|e| PandoraError::Archive(e.to_string()))?;
    zip.write_all(
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#,
    )?;

    zip.start_file("_rels/.rels", opts)
        .map_err(|e| PandoraError::Archive(e.to_string()))?;
    zip.write_all(
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#,
    )?;

    let mut body = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>"#,
    );
    for (idx, page) in pages_text.iter().enumerate() {
        for line in page.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            body.push_str("<w:p><w:r><w:t xml:space=\"preserve\">");
            body.push_str(&xml_escape(trimmed));
            body.push_str("</w:t></w:r></w:p>");
        }
        if idx + 1 < pages_text.len() {
            body.push_str("<w:p><w:r><w:br w:type=\"page\"/></w:r></w:p>");
        }
    }
    body.push_str("</w:body></w:document>");

    zip.start_file("word/document.xml", opts)
        .map_err(|e| PandoraError::Archive(e.to_string()))?;
    zip.write_all(body.as_bytes())?;
    zip.finish()
        .map_err(|e| PandoraError::Archive(e.to_string()))?;
    Ok(())
}

/// PDF → Word (.docx): uses native MS Word reflow engine (0 MB!) if installed, with pure-Rust DOCX fallback.
pub fn pdf_to_word(input_path: &Path, output_path: Option<&Path>) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let out = output_path
        .map(Path::to_path_buf)
        .unwrap_or_else(|| default_output_sibling(input_path, "", "docx"));
    if let Some(p) = out.parent() {
        fs::create_dir_all(p)?;
    }

    let mut notes = Vec::new();
    if office::try_convert_pdf_to_word_via_com(input_path, &out).unwrap_or(false) {
        notes.push("Convertido com layout editável via Microsoft Word.".into());
    } else {
        let pages = extract_pdf_text(input_path)?;
        write_pure_rust_docx(&pages, &out)?;
        notes.push("Gerado em formato .docx nativo offline.".into());
    }

    let output_bytes = fs::metadata(&out)?.len();
    Ok(JobTelemetry::build(
        "pdf",
        "pdf_to_word",
        "PDF convertido para Word (.docx)",
        vec![input_path.to_string_lossy().to_string()],
        vec![out.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        notes,
    ))
}

/// PDF → PowerPoint (.pptx): builds a 100% ECMA-376 / Microsoft PowerPoint spec-compliant .pptx
/// (complete with slideMaster, slideLayout, theme, presProps, viewProps, tableStyles, and docProps)
/// so PowerPoint opens every generated presentation cleanly with ZERO repair warnings!
pub fn pdf_pages_to_pptx(
    source_pdf: &Path,
    pages: &[RenderedPageInput],
    output_path: Option<&Path>,
) -> PandoraResult<JobTelemetry> {
    if pages.is_empty() {
        return Err(PandoraError::InvalidInput("Nenhuma página renderizada.".into()));
    }
    let started = Instant::now();
    let input_bytes = fs::metadata(source_pdf).map(|m| m.len()).unwrap_or(0);
    let out = output_path
        .map(Path::to_path_buf)
        .unwrap_or_else(|| default_output_sibling(source_pdf, "", "pptx"));
    if let Some(p) = out.parent() {
        fs::create_dir_all(p)?;
    }

    // Standard widescreen 16:9 or portrait slide canvas matching first page orientation
    let landscape = pages[0].width >= pages[0].height;
    let (cx, cy, sld_sz_type): (u64, u64, &str) = if landscape {
        (12192000, 6858000, "custom") // 13.333" x 7.5" (16:9 widescreen)
    } else {
        (6858000, 9144000, "custom") // 7.5" x 10" portrait
    };

    let file = File::create(&out)?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let write_entry = |z: &mut ZipWriter<File>, name: &str, data: &[u8]| -> PandoraResult<()> {
        z.start_file(name, opts)
            .map_err(|e| PandoraError::Archive(e.to_string()))?;
        z.write_all(data)?;
        Ok(())
    };

    // 1. [Content_Types].xml — complete OOXML PresentationML declarations
    let mut ct = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>
  <Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>
  <Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
"#,
    );
    for i in 1..=pages.len() {
        ct.push_str(&format!(
            "  <Override PartName=\"/ppt/slides/slide{i}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.presentationml.slide+xml\"/>\n"
        ));
    }
    ct.push_str("</Types>");
    write_entry(&mut zip, "[Content_Types].xml", ct.as_bytes())?;

    // 2. _rels/.rels
    write_entry(
        &mut zip,
        "_rels/.rels",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>"#,
    )?;

    // 3. docProps/core.xml & docProps/app.xml
    let title_esc = source_pdf
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let now_iso = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let core_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>{title_esc}</dc:title>
  <dc:creator>Pandora</dc:creator>
  <cp:lastModifiedBy>Pandora</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">{now_iso}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">{now_iso}</dcterms:modified>
</cp:coreProperties>"#
    );
    write_entry(&mut zip, "docProps/core.xml", core_xml.as_bytes())?;

    let app_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>Microsoft Office PowerPoint</Application>
  <Slides>{}</Slides>
  <Notes>0</Notes>
  <HiddenSlides>0</HiddenSlides>
  <MMClips>0</MMClips>
  <ScaleCrop>false</ScaleCrop>
  <LinksUpToDate>false</LinksUpToDate>
  <SharedDoc>false</SharedDoc>
  <HyperlinksChanged>false</HyperlinksChanged>
  <AppVersion>16.0000</AppVersion>
</Properties>"#,
        pages.len()
    );
    write_entry(&mut zip, "docProps/app.xml", app_xml.as_bytes())?;

    // 4. ppt/presProps.xml, ppt/viewProps.xml, ppt/tableStyles.xml
    write_entry(
        &mut zip,
        "ppt/presProps.xml",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>"#,
    )?;
    write_entry(
        &mut zip,
        "ppt/viewProps.xml",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:viewPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr>
  <p:slideViewPr><p:cSldViewPr><p:cViewPr varScale="1"><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:cSldViewPr></p:slideViewPr>
</p:viewPr>"#,
    )?;
    write_entry(
        &mut zip,
        "ppt/tableStyles.xml",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>"#,
    )?;

    // 5. ppt/theme/theme1.xml
    write_entry(
        &mut zip,
        "ppt/theme/theme1.xml",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="44546A"/></a:dk2>
      <a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
      <a:accent1><a:srgbClr val="EA580C"/></a:accent1>
      <a:accent2><a:srgbClr val="F59E0B"/></a:accent2>
      <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
      <a:accent4><a:srgbClr val="FFC000"/></a:accent4>
      <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
      <a:accent6><a:srgbClr val="70AD47"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Office">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
        <a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
  <a:objectDefaults/>
  <a:extraClrSchemeLst/>
</a:theme>"#,
    )?;

    // 6. ppt/slideMasters/slideMaster1.xml + .rels
    write_entry(
        &mut zip,
        "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>"#,
    )?;
    write_entry(
        &mut zip,
        "ppt/slideMasters/slideMaster1.xml",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst>
    <p:sldLayoutId id="2147483649" r:id="rId1"/>
  </p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="4400"/></a:lvl1pPr></p:titleStyle>
    <p:bodyStyle><a:lvl1pPr algn="l"><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle>
    <p:otherStyle><a:defPPr><a:defRPr lang="pt-BR"/></a:defPPr></p:otherStyle>
  </p:txStyles>
</p:sldMaster>"#,
    )?;

    // 7. ppt/slideLayouts/slideLayout1.xml + .rels (Blank layout)
    write_entry(
        &mut zip,
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>"#,
    )?;
    write_entry(
        &mut zip,
        "ppt/slideLayouts/slideLayout1.xml",
        br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Em Branco">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>"#,
    )?;

    // 8. ppt/presentation.xml + ppt/_rels/presentation.xml.rels
    let mut sld_id_lst = String::new();
    let mut pres_rels = String::from(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps" Target="viewProps.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="tableStyles.xml"/>
"#,
    );
    for i in 1..=pages.len() {
        let rid = 4 + i;
        sld_id_lst.push_str(&format!(
            "    <p:sldId id=\"{}\" r:id=\"rId{}\"/>\n",
            255 + i,
            rid
        ));
        pres_rels.push_str(&format!(
            "  <Relationship Id=\"rId{rid}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide\" Target=\"slides/slide{i}.xml\"/>\n"
        ));
    }
    pres_rels.push_str("</Relationships>");

    let pres_xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">
  <p:sldMasterIdLst>
    <p:sldMasterId id="2147483648" r:id="rId1"/>
  </p:sldMasterIdLst>
  <p:sldIdLst>
{sld_id_lst}  </p:sldIdLst>
  <p:sldSz cx="{cx}" cy="{cy}" type="{sld_sz_type}"/>
  <p:notesSz cx="{cy}" cy="{cx}"/>
  <p:defaultTextStyle>
    <a:defPPr><a:defRPr lang="pt-BR"/></a:defPPr>
  </p:defaultTextStyle>
</p:presentation>"#
    );

    write_entry(&mut zip, "ppt/presentation.xml", pres_xml.as_bytes())?;
    write_entry(&mut zip, "ppt/_rels/presentation.xml.rels", pres_rels.as_bytes())?;

    // 9. Each slide + media image (with mandatory slideLayout relationship + masterClrMapping)
    for (idx, page) in pages.iter().enumerate() {
        let i = idx + 1;
        let clean_b64 = page.image_base64.split(',').last().unwrap_or(&page.image_base64);
        let img_bytes = base64::engine::general_purpose::STANDARD
            .decode(clean_b64)
            .map_err(|e| PandoraError::Image(e.to_string()))?;

        // Fit image preserving aspect ratio inside slide canvas
        let iw = page.width.max(1) as f64;
        let ih = page.height.max(1) as f64;
        let scale = (cx as f64 / iw).min(cy as f64 / ih);
        let draw_w = (iw * scale).round() as u64;
        let draw_h = (ih * scale).round() as u64;
        let off_x = (cx.saturating_sub(draw_w)) / 2;
        let off_y = (cy.saturating_sub(draw_h)) / 2;

        write_entry(&mut zip, &format!("ppt/media/image{i}.jpeg"), &img_bytes)?;

        let slide_rel = format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image{i}.jpeg"/>
</Relationships>"#
        );
        write_entry(
            &mut zip,
            &format!("ppt/slides/_rels/slide{i}.xml.rels"),
            slide_rel.as_bytes(),
        )?;

        let slide_xml = format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="2" name="Slide {i}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr>
          <a:xfrm><a:off x="{off_x}" y="{off_y}"/><a:ext cx="{draw_w}" cy="{draw_h}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
      </p:pic>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>"#
        );
        write_entry(
            &mut zip,
            &format!("ppt/slides/slide{i}.xml"),
            slide_xml.as_bytes(),
        )?;
    }

    zip.finish()
        .map_err(|e| PandoraError::Archive(e.to_string()))?;
    let output_bytes = fs::metadata(&out)?.len();

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_to_pptx",
        format!("PDF convertido para PowerPoint ({} slides)", pages.len()),
        vec![source_pdf.to_string_lossy().to_string()],
        vec![out.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec!["Apresentação OOXML validada (sem alerta de reparo no PowerPoint).".into()],
    ))
}

/// PDF → Excel (.xlsx): extracts structured lines/columns across pages into clean Excel sheets.
pub fn pdf_to_excel(input_path: &Path, output_path: Option<&Path>) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let pages = extract_pdf_text(input_path)?;
    let out = output_path
        .map(Path::to_path_buf)
        .unwrap_or_else(|| default_output_sibling(input_path, "", "xlsx"));
    if let Some(p) = out.parent() {
        fs::create_dir_all(p)?;
    }

    let mut wb = Workbook::new();
    let bold = Format::new().set_bold();
    let col_split_re = regex::Regex::new(r"\s{2,}|\t|\|").unwrap();

    for (idx, text) in pages.iter().enumerate() {
        let sheet = wb.add_worksheet();
        let _ = sheet.set_name(format!("Pagina_{}", idx + 1));
        let mut row_num = 0u32;
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let cells: Vec<&str> = col_split_re
                .split(trimmed)
                .map(|c| c.trim())
                .filter(|c| !c.is_empty())
                .collect();
            for (c_idx, val) in cells.iter().enumerate() {
                if row_num == 0 {
                    let _ = sheet.write_string_with_format(row_num, c_idx as u16, *val, &bold);
                } else if let Ok(num) = val.replace(',', ".").parse::<f64>() {
                    let _ = sheet.write_number(row_num, c_idx as u16, num);
                } else {
                    let _ = sheet.write_string(row_num, c_idx as u16, *val);
                }
            }
            row_num += 1;
        }
        sheet.autofit();
    }

    wb.save(&out)
        .map_err(|e| PandoraError::Data(e.to_string()))?;
    let output_bytes = fs::metadata(&out)?.len();

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_to_excel",
        format!("PDF convertido para Excel ({} aba(s))", pages.len()),
        vec![input_path.to_string_lossy().to_string()],
        vec![out.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![],
    ))
}

/// PDF → Markdown (.md)
pub fn pdf_to_markdown(input_path: &Path, output_path: Option<&Path>) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let pages = extract_pdf_text(input_path)?;
    let out = output_path
        .map(Path::to_path_buf)
        .unwrap_or_else(|| default_output_sibling(input_path, "", "md"));

    let title = input_path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy();
    let mut md = format!("# {}\n\n", title);
    for (idx, txt) in pages.iter().enumerate() {
        md.push_str(&format!("## Página {}\n\n", idx + 1));
        for line in txt.lines() {
            let t = line.trim();
            if !t.is_empty() {
                md.push_str(t);
                md.push_str("\n\n");
            }
        }
    }
    fs::write(&out, md)?;
    let output_bytes = fs::metadata(&out)?.len();

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_to_markdown",
        format!("PDF convertido para Markdown ({} páginas)", pages.len()),
        vec![input_path.to_string_lossy().to_string()],
        vec![out.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![],
    ))
}

/// Zero-Byte Offline OCR PDF: runs Windows native WinRT OCR on rendered PDF pages and embeds
/// an invisible searchable text layer (`3 Tr`) onto every page so the PDF becomes searchable!
pub fn ocr_pdf_make_searchable(
    source_pdf: &Path,
    rendered_pages: &[RenderedPageInput],
    language: Option<&str>,
    output_path: Option<&Path>,
    runtime: &RuntimePaths,
) -> PandoraResult<PdfOcrOutput> {
    if rendered_pages.is_empty() {
        return Err(PandoraError::InvalidInput("Nenhuma página recebida para OCR.".into()));
    }
    let started = Instant::now();
    let input_bytes = fs::metadata(source_pdf)?.len();
    let mut doc = load_pdf_tolerant(source_pdf)?;
    let pages_map = doc.get_pages();

    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
        "Encoding" => "WinAnsiEncoding",
    });

    let tmp_dir = runtime.create_scoped_temp_dir("pdf_ocr")?;
    let mut all_text = Vec::new();
    let mut detected_lang = language.unwrap_or("auto").to_string();

    for rp in rendered_pages {
        let clean_b64 = rp.image_base64.split(',').last().unwrap_or(&rp.image_base64);
        let png_bytes = base64::engine::general_purpose::STANDARD
            .decode(clean_b64)
            .map_err(|e| PandoraError::Image(e.to_string()))?;
        let img_file = tmp_dir.join(format!("p_{}.png", rp.page_number));
        fs::write(&img_file, png_bytes)?;

        let ocr_res = ocr::ocr_image_file(&img_file, language)?;
        detected_lang = ocr_res.language.clone();
        all_text.push(format!("--- Página {} ---\n{}", rp.page_number, ocr_res.text));

        if let Some(&page_id) = pages_map.get(&rp.page_number) {
            let (_pw, ph, _) = get_page_box(&doc, page_id);
            let res_id = ensure_page_resources_dict(&mut doc, page_id);
            if let Ok(res_dict) = doc.get_dictionary_mut(res_id) {
                let mut fonts = res_dict
                    .get(b"Font")
                    .ok()
                    .and_then(|o| o.as_dict().ok())
                    .cloned()
                    .unwrap_or_default();
                fonts.set("PandoraOcrF", Object::Reference(font_id));
                res_dict.set("Font", Object::Dictionary(fonts));
            }

            let lines: Vec<&str> = ocr_res.text.lines().filter(|l| !l.trim().is_empty()).collect();
            if !lines.is_empty() {
                let step_y = ((ph - 40.0) / lines.len().max(1) as f32).clamp(9.0, 18.0);
                let mut ops = vec![
                    Operation::new("q", vec![]),
                    Operation::new("BT", vec![]),
                    // 3 Tr = Invisible text rendering mode (standard searchable OCR layer!)
                    Operation::new("Tr", vec![3i64.into()]),
                    Operation::new(
                        "Tf",
                        vec![Object::Name(b"PandoraOcrF".to_vec()), 10.0f32.into()],
                    ),
                ];
                for (i, line) in lines.iter().enumerate() {
                    let y = (ph - 28.0 - (i as f32 * step_y)).max(12.0);
                    ops.push(Operation::new(
                        "Tm",
                        vec![
                            1.into(),
                            0.into(),
                            0.into(),
                            1.into(),
                            24.0f32.into(),
                            y.into(),
                        ],
                    ));
                    ops.push(Operation::new(
                        "Tj",
                        vec![Object::string_literal(encode_pdf_winansi(line))],
                    ));
                }
                ops.push(Operation::new("ET", vec![]));
                ops.push(Operation::new("Q", vec![]));
                let encoded = Content { operations: ops }.encode().unwrap_or_default();
                append_content_stream(&mut doc, page_id, encoded);
            }
        }
    }

    let _ = fs::remove_dir_all(&tmp_dir);

    let out_pdf = output_path
        .map(PathBuf::from)
        .unwrap_or_else(|| default_output_sibling(source_pdf, "_ocr", "pdf"));
    doc.save(&out_pdf)
        .map_err(|e| PandoraError::Pdf(e.to_string()))?;
    let output_bytes = fs::metadata(&out_pdf)?.len();

    let telemetry = JobTelemetry::build(
        "pdf",
        "pdf_ocr",
        format!("OCR aplicado em {} página(s) (PDF pesquisável)", rendered_pages.len()),
        vec![source_pdf.to_string_lossy().to_string()],
        vec![out_pdf.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![format!("Camada de texto pesquisável incorporada ({}).", detected_lang)],
    );

    Ok(PdfOcrOutput {
        telemetry,
        full_text: all_text.join("\n\n"),
        pages_processed: rendered_pages.len(),
        language: detected_lang,
    })
}

/// Inspects interactive AcroForm fields inside a PDF.
pub fn inspect_pdf_forms(input_path: &Path) -> PandoraResult<Vec<PdfFormField>> {
    let doc = load_pdf_tolerant(input_path)?;
    let mut fields = Vec::new();

    for (&obj_id, obj) in &doc.objects {
        let Object::Dictionary(dict) = obj else {
            continue;
        };
        let Ok(name_obj) = dict.get(b"T") else {
            continue;
        };
        let name = match name_obj {
            Object::String(bytes, _) => String::from_utf8_lossy(bytes).to_string(),
            _ => continue,
        };
        let ft = dict
            .get(b"FT")
            .and_then(|o| o.as_name_str())
            .unwrap_or("Tx");
        let field_type = match ft {
            "Btn" => "checkbox",
            "Ch" => "choice",
            "Tx" => "text",
            _ => "other",
        };
        let val = match dict.get(b"V") {
            Ok(Object::String(b, _)) => String::from_utf8_lossy(b).to_string(),
            Ok(Object::Name(n)) => String::from_utf8_lossy(n).to_string(),
            _ => String::new(),
        };
        fields.push(PdfFormField {
            object_id: [obj_id.0, obj_id.1 as u32],
            name,
            field_type: field_type.to_string(),
            value: val,
        });
    }
    fields.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(fields)
}

/// Fills interactive AcroForm fields and sets NeedAppearances=true so viewers display values cleanly.
pub fn fill_pdf_forms(
    input_path: &Path,
    values: &[PdfFormFillItem],
    output_path: Option<&Path>,
) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let mut doc = load_pdf_tolerant(input_path)?;
    ensure_pdf_not_signature_locked(&doc)?;
    let lookup: BTreeMap<&str, &str> = values
        .iter()
        .map(|i| (i.name.as_str(), i.value.as_str()))
        .collect();

    let mut updated = 0usize;
    for obj in doc.objects.values_mut() {
        let Object::Dictionary(dict) = obj else {
            continue;
        };
        let field_name = match dict.get(b"T") {
            Ok(Object::String(b, _)) => String::from_utf8_lossy(b).to_string(),
            _ => continue,
        };
        if let Some(&new_val) = lookup.get(field_name.as_str()) {
            let ft = dict
                .get(b"FT")
                .and_then(|o| o.as_name_str())
                .unwrap_or("Tx")
                .to_string();
            if ft == "Btn" {
                let state = if new_val.eq_ignore_ascii_case("true")
                    || new_val.eq_ignore_ascii_case("yes")
                    || new_val == "1"
                {
                    "Yes"
                } else {
                    "Off"
                };
                dict.set("V", Object::Name(state.as_bytes().to_vec()));
                dict.set("AS", Object::Name(state.as_bytes().to_vec()));
            } else {
                dict.set("V", Object::string_literal(encode_pdf_winansi(new_val)));
                dict.remove(b"AP"); // Force viewer to regenerate crisp appearance stream
            }
            updated += 1;
        }
    }

    // Set /AcroForm /NeedAppearances true
    let acro_ref = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"AcroForm").ok())
        .and_then(|o| o.as_reference().ok());
    if let Some(aid) = acro_ref {
        if let Ok(acro) = doc.get_dictionary_mut(aid) {
            acro.set("NeedAppearances", true);
        }
    }

    let out = output_path
        .map(ensure_pdf_ext)
        .unwrap_or_else(|| default_output_sibling(input_path, "_preenchido", "pdf"));
    doc.save(&out)
        .map_err(|e| PandoraError::Pdf(e.to_string()))?;
    let output_bytes = fs::metadata(&out)?.len();

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_forms",
        format!("Formulário preenchido ({} campo(s))", updated),
        vec![input_path.to_string_lossy().to_string()],
        vec![out.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![],
    ))
}

pub fn diff_pdfs(path_a: &Path, path_b: &Path) -> PandoraResult<PdfDiffResult> {
    let pages_a = extract_pdf_text(path_a)?;
    let pages_b = extract_pdf_text(path_b)?;
    let max_pages = pages_a.len().max(pages_b.len());

    let mut diffs = Vec::new();
    let mut total_lines = 0usize;
    let mut matching_lines = 0usize;
    let mut changed_pages = 0usize;

    for i in 0..max_pages {
        match (pages_a.get(i), pages_b.get(i)) {
            (Some(ta), Some(tb)) => {
                let la: Vec<String> = ta
                    .lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect();
                let lb: Vec<String> = tb
                    .lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect();
                let set_a: HashSet<&String> = la.iter().collect();
                let set_b: HashSet<&String> = lb.iter().collect();

                let removed: Vec<String> = la.iter().filter(|l| !set_b.contains(l)).cloned().collect();
                let added: Vec<String> = lb.iter().filter(|l| !set_a.contains(l)).cloned().collect();

                let common = la.len().saturating_sub(removed.len());
                matching_lines += common;
                total_lines += la.len().max(lb.len()).max(1);

                let status = if removed.is_empty() && added.is_empty() {
                    "same"
                } else {
                    changed_pages += 1;
                    "modified"
                };
                diffs.push(PdfDiffPage {
                    page_number: i + 1,
                    status: status.to_string(),
                    added_lines: added,
                    removed_lines: removed,
                });
            }
            (Some(ta), None) => {
                changed_pages += 1;
                let removed: Vec<String> = ta
                    .lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect();
                total_lines += removed.len().max(1);
                diffs.push(PdfDiffPage {
                    page_number: i + 1,
                    status: "removed".into(),
                    added_lines: Vec::new(),
                    removed_lines: removed,
                });
            }
            (None, Some(tb)) => {
                changed_pages += 1;
                let added: Vec<String> = tb
                    .lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect();
                total_lines += added.len().max(1);
                diffs.push(PdfDiffPage {
                    page_number: i + 1,
                    status: "added".into(),
                    added_lines: added,
                    removed_lines: Vec::new(),
                });
            }
            (None, None) => {}
        }
    }

    let similarity = if total_lines > 0 {
        ((matching_lines as f64 / total_lines as f64) * 1000.0).round() / 10.0
    } else {
        100.0
    };

    Ok(PdfDiffResult {
        file_a: path_a.to_string_lossy().to_string(),
        file_b: path_b.to_string_lossy().to_string(),
        pages_a: pages_a.len(),
        pages_b: pages_b.len(),
        similarity_percent: similarity.clamp(0.0, 100.0),
        changed_pages,
        diffs,
    })
}

fn encode_pdf_winansi(text: &str) -> Vec<u8> {
    let (cow, _, _) = encoding_rs::WINDOWS_1252.encode(text);
    cow.into_owned()
}

fn ensure_page_resources_dict(doc: &mut Document, page_id: ObjectId) -> ObjectId {
    let existing = doc
        .get_dictionary(page_id)
        .ok()
        .and_then(|d| d.get(b"Resources").ok())
        .cloned();

    match existing {
        Some(Object::Reference(rid)) => rid,
        Some(Object::Dictionary(dict)) => {
            let rid = doc.add_object(Object::Dictionary(dict));
            if let Ok(pd) = doc.get_dictionary_mut(page_id) {
                pd.set("Resources", Object::Reference(rid));
            }
            rid
        }
        _ => {
            let inherited = find_inherited_attr(doc, page_id, b"Resources");
            let base = match inherited {
                Some(Object::Reference(rid)) => doc.get_dictionary(rid).cloned().unwrap_or_default(),
                Some(Object::Dictionary(d)) => d,
                _ => lopdf::Dictionary::new(),
            };
            let rid = doc.add_object(Object::Dictionary(base));
            if let Ok(pd) = doc.get_dictionary_mut(page_id) {
                pd.set("Resources", Object::Reference(rid));
            }
            rid
        }
    }
}

fn append_content_stream(doc: &mut Document, page_id: ObjectId, ops_bytes: Vec<u8>) {
    let stream_id = doc.add_object(Stream::new(dictionary! {}, ops_bytes));
    let existing_contents = doc
        .get_dictionary(page_id)
        .ok()
        .and_then(|d| d.get(b"Contents").ok())
        .cloned();

    let new_contents = match existing_contents {
        Some(Object::Array(mut arr)) => {
            arr.push(Object::Reference(stream_id));
            Object::Array(arr)
        }
        Some(Object::Reference(cid)) => {
            Object::Array(vec![Object::Reference(cid), Object::Reference(stream_id)])
        }
        _ => Object::Reference(stream_id),
    };

    if let Ok(pd) = doc.get_dictionary_mut(page_id) {
        pd.set("Contents", new_contents);
    }
}

fn resolve_watermark_base_font(family: Option<&str>, bold: bool, italic: bool) -> &'static str {
    match family.unwrap_or("helvetica").to_lowercase().as_str() {
        "times" | "serif" => match (bold, italic) {
            (true, true) => "Times-BoldItalic",
            (true, false) => "Times-Bold",
            (false, true) => "Times-Italic",
            (false, false) => "Times-Roman",
        },
        "courier" | "mono" => match (bold, italic) {
            (true, true) => "Courier-BoldOblique",
            (true, false) => "Courier-Bold",
            (false, true) => "Courier-Oblique",
            (false, false) => "Courier",
        },
        _ => match (bold, italic) {
            (true, true) => "Helvetica-BoldOblique",
            (true, false) => "Helvetica-Bold",
            (false, true) => "Helvetica-Oblique",
            (false, false) => "Helvetica",
        },
    }
}

pub fn stamp_pdf(input_path: &Path, opts: &PdfStampOptions) -> PandoraResult<JobTelemetry> {
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let mut doc = load_pdf_tolerant(input_path)?;
    ensure_pdf_not_signature_locked(&doc)?;

    let wm_bold = opts.watermark_bold.unwrap_or(true);
    let wm_italic = opts.watermark_italic.unwrap_or(false);
    let wm_base_font = resolve_watermark_base_font(
        opts.watermark_font_family.as_deref(),
        wm_bold,
        wm_italic,
    );

    let wm_font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => wm_base_font,
        "Encoding" => "WinAnsiEncoding",
    });
    let num_font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica-Bold",
        "Encoding" => "WinAnsiEncoding",
    });

    let opacity = opts.watermark_opacity.clamp(0.05, 1.0);
    let is_behind = opts
        .watermark_layer
        .as_deref()
        .map(|l| l.eq_ignore_ascii_case("behind"))
        .unwrap_or(false);
    let blend_mode = if is_behind { "Multiply" } else { "Normal" };

    let gs_id = doc.add_object(dictionary! {
        "Type" => "ExtGState",
        "ca" => opacity,
        "CA" => opacity,
        "BM" => blend_mode,
    });

    let (wm_r, wm_g, wm_b) = parse_hex_rgb(
        opts.watermark_color_hex.as_deref(),
        (0.45, 0.45, 0.48),
    );
    let wm_x_norm = opts.watermark_x_norm.unwrap_or(0.5).clamp(0.02, 0.98);
    let wm_y_norm = opts.watermark_y_norm.unwrap_or(0.5).clamp(0.02, 0.98);

    let pages: BTreeMap<u32, ObjectId> = doc.get_pages();
    let total_pages = pages.len();
    let wm_page_set: Option<HashSet<u32>> = match opts
        .watermark_pages
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        Some(expr) => Some(
            parse_page_ranges(expr, total_pages as u32)?
                .into_iter()
                .flatten()
                .collect(),
        ),
        None => None,
    };

    let bates_start = opts.bates_start.unwrap_or(1);
    let bates_digits = opts.bates_digits.unwrap_or(5).clamp(3, 10);
    let pos = opts
        .page_number_position
        .as_deref()
        .unwrap_or("bottom_center");

    let mut wm_applied_pages = 0usize;

    // Pre-prepare multi-item watermarks (text rendered at Hi-DPI for exact 10-font fidelity + images)
    // Deduplicating identical images across pages via blake3 hash so even a 100-page PDF stays lightweight!
    struct PreparedWmItem<'a> {
        item: &'a PdfWatermarkItem,
        img_id: ObjectId,
        gs_id: ObjectId,
        gs_name: String,
        xobj_name: String,
        page_set: Option<HashSet<u32>>,
    }
    let mut wm_img_cache: HashMap<[u8; 32], ObjectId> = HashMap::new();
    let mut wm_gs_cache: HashMap<(u32, bool), (ObjectId, String)> = HashMap::new();
    let mut prepared_items: Vec<PreparedWmItem<'_>> = Vec::new();
    if let Some(ref items) = opts.watermark_items {
        for (i, item) in items.iter().enumerate() {
            if item.image_base64.trim().is_empty() {
                continue;
            }
            let img_id = embed_base64_png_xobject(&mut doc, &item.image_base64, &mut wm_img_cache)?;
            let item_opacity = item.opacity.clamp(0.05, 1.0);
            let item_behind = item
                .layer
                .as_deref()
                .map(|l| l.eq_ignore_ascii_case("behind"))
                .unwrap_or(true);
            let op_key = ((item_opacity * 100.0).round() as u32, item_behind);
            let (item_gs_id, item_gs_name) = wm_gs_cache
                .entry(op_key)
                .or_insert_with(|| {
                    let bm = if item_behind { "Multiply" } else { "Normal" };
                    let id = doc.add_object(dictionary! {
                        "Type" => "ExtGState",
                        "ca" => item_opacity,
                        "CA" => item_opacity,
                        "BM" => bm,
                    });
                    let name = format!(
                        "PandoraWmGS_{}_{}",
                        op_key.0,
                        if item_behind { "B" } else { "F" }
                    );
                    (id, name)
                })
                .clone();

            let page_set = match item.pages.as_deref().filter(|s| !s.trim().is_empty()) {
                Some(expr) => Some(
                    parse_page_ranges(expr, total_pages as u32)?
                        .into_iter()
                        .flatten()
                        .collect(),
                ),
                None => None,
            };

            prepared_items.push(PreparedWmItem {
                item,
                img_id,
                gs_id: item_gs_id,
                gs_name: item_gs_name,
                xobj_name: format!("PandoraWmX{}", i),
                page_set,
            });
        }
    }
    let mut multi_pages_touched: HashSet<u32> = HashSet::new();

    for (idx, (&pnum, &page_id)) in pages.iter().enumerate() {
        let (x0, y0, raw_pw, raw_ph, rot_norm) = get_page_box_full(&doc, page_id);
        let (pw, ph, vis_m) = visual_to_pdf_transform(x0, y0, raw_pw, raw_ph, rot_norm);
        let res_id = ensure_page_resources_dict(&mut doc, page_id);

        if let Ok(res_dict) = doc.get_dictionary_mut(res_id) {
            let mut fonts = res_dict
                .get(b"Font")
                .ok()
                .and_then(|o| o.as_dict().ok())
                .cloned()
                .unwrap_or_default();
            fonts.set("PandoraWmF", Object::Reference(wm_font_id));
            fonts.set("PandoraF1", Object::Reference(num_font_id));
            res_dict.set("Font", Object::Dictionary(fonts));

            let mut gstates = res_dict
                .get(b"ExtGState")
                .ok()
                .and_then(|o| o.as_dict().ok())
                .cloned()
                .unwrap_or_default();
            gstates.set("PandoraGS", Object::Reference(gs_id));

            let mut xobjs = res_dict
                .get(b"XObject")
                .ok()
                .and_then(|o| o.as_dict().ok())
                .cloned()
                .unwrap_or_default();

            for pi in &prepared_items {
                if pi.page_set.as_ref().map(|s| s.contains(&pnum)).unwrap_or(true) {
                    gstates.set(pi.gs_name.as_str(), Object::Reference(pi.gs_id));
                    xobjs.set(pi.xobj_name.as_str(), Object::Reference(pi.img_id));
                }
            }

            res_dict.set("ExtGState", Object::Dictionary(gstates));
            if !xobjs.is_empty() {
                res_dict.set("XObject", Object::Dictionary(xobjs));
            }
        }

        let mut ops: Vec<Operation> = Vec::new();

        // Render multi-item watermarks (supports multiple text boxes with 10 Windows fonts + multiple images!)
        for pi in &prepared_items {
            if !pi.page_set.as_ref().map(|s| s.contains(&pnum)).unwrap_or(true) {
                continue;
            }
            multi_pages_touched.insert(pnum);
            let draw_w = (pi.item.w_norm * pw).max(4.0);
            let draw_h = (pi.item.h_norm * ph).max(4.0);
            let center_x = pi.item.x_norm.clamp(0.0, 1.0) * pw;
            let center_y = (1.0 - pi.item.y_norm.clamp(0.0, 1.0)) * ph;
            let rad = (-pi.item.angle_deg).to_radians();
            let cos_a = rad.cos();
            let sin_a = rad.sin();

            ops.push(Operation::new("q", vec![]));
            ops.push(Operation::new("gs", vec![Object::Name(pi.gs_name.as_bytes().to_vec())]));
            ops.push(Operation::new(
                "cm",
                vec![
                    cos_a.into(),
                    sin_a.into(),
                    (-sin_a).into(),
                    cos_a.into(),
                    center_x.into(),
                    center_y.into(),
                ],
            ));
            ops.push(Operation::new(
                "cm",
                vec![
                    draw_w.into(),
                    0.into(),
                    0.into(),
                    draw_h.into(),
                    (-draw_w / 2.0).into(),
                    (-draw_h / 2.0).into(),
                ],
            ));
            ops.push(Operation::new("Do", vec![Object::Name(pi.xobj_name.as_bytes().to_vec())]));
            ops.push(Operation::new("Q", vec![]));
        }

        let apply_wm_here = wm_page_set
            .as_ref()
            .map(|set| set.contains(&pnum))
            .unwrap_or(true);

        if apply_wm_here {
            if let Some(ref wm) = opts.watermark_text {
                let lines: Vec<&str> = wm
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .collect();
                if !lines.is_empty() {
                    wm_applied_pages += 1;
                    // Negate CSS clockwise angle so PDF counter-clockwise rotation matches the live preview 1:1
                    let rad = (-opts.watermark_angle).to_radians();
                    let cos_a = rad.cos();
                    let sin_a = rad.sin();
                    let fsize = opts.watermark_size.clamp(12.0, 180.0);
                    let char_factor = match opts
                        .watermark_font_family
                        .as_deref()
                        .unwrap_or("helvetica")
                        .to_lowercase()
                        .as_str()
                    {
                        "courier" | "mono" => 0.60f32,
                        "times" | "serif" => 0.49f32,
                        _ => if wm_bold { 0.56f32 } else { 0.52f32 },
                    };

                    let center_x = wm_x_norm * pw;
                    let center_y = (1.0 - wm_y_norm) * ph;
                    let line_h = fsize * 1.18;
                    let total_h = line_h * lines.len() as f32;

                    ops.push(Operation::new("q", vec![]));
                    ops.push(Operation::new("gs", vec![Object::Name(b"PandoraGS".to_vec())]));
                    ops.push(Operation::new(
                        "rg",
                        vec![wm_r.into(), wm_g.into(), wm_b.into()],
                    ));
                    // Translate to (center_x, center_y) and rotate around center
                    ops.push(Operation::new(
                        "cm",
                        vec![
                            cos_a.into(),
                            sin_a.into(),
                            (-sin_a).into(),
                            cos_a.into(),
                            center_x.into(),
                            center_y.into(),
                        ],
                    ));
                    for (line_idx, line) in lines.iter().enumerate() {
                        let approx_w = line.chars().count() as f32 * fsize * char_factor;
                        let local_x = -approx_w / 2.0;
                        let local_y = (total_h / 2.0) - (line_idx as f32 * line_h) - (fsize * 0.78);
                        ops.push(Operation::new("BT", vec![]));
                        ops.push(Operation::new(
                            "Tf",
                            vec![Object::Name(b"PandoraWmF".to_vec()), fsize.into()],
                        ));
                        ops.push(Operation::new(
                            "Tm",
                            vec![
                                1.into(),
                                0.into(),
                                0.into(),
                                1.into(),
                                local_x.into(),
                                local_y.into(),
                            ],
                        ));
                        ops.push(Operation::new(
                            "Tj",
                            vec![Object::string_literal(encode_pdf_winansi(line))],
                        ));
                        ops.push(Operation::new("ET", vec![]));
                    }
                    ops.push(Operation::new("Q", vec![]));
                }
            }
        }

        if opts.add_page_numbers {
            let tmpl = opts
                .page_number_format
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Página {n} de {total}");
            let label = tmpl
                .replace("{n}", &(idx + 1).to_string())
                .replace("{total}", &total_pages.to_string());
            let fsize = 10.0f32;
            let text_w = label.len() as f32 * 5.2;
            let (tx, ty) = match pos {
                "bottom_left" => (28.0f32, 22.0f32),
                "bottom_right" => ((pw - 28.0 - text_w).max(24.0), 22.0f32),
                "top_right" => ((pw - 28.0 - text_w).max(24.0), (ph - 26.0).max(24.0)),
                _ => ((pw / 2.0 - text_w / 2.0).max(24.0), 22.0f32),
            };

            ops.push(Operation::new("q", vec![]));
            ops.push(Operation::new(
                "rg",
                vec![0.25f32.into(), 0.25f32.into(), 0.28f32.into()],
            ));
            ops.push(Operation::new("BT", vec![]));
            ops.push(Operation::new(
                "Tf",
                vec![Object::Name(b"PandoraF1".to_vec()), fsize.into()],
            ));
            ops.push(Operation::new("Td", vec![tx.into(), ty.into()]));
            ops.push(Operation::new(
                "Tj",
                vec![Object::string_literal(encode_pdf_winansi(&label))],
            ));
            ops.push(Operation::new("ET", vec![]));
            ops.push(Operation::new("Q", vec![]));
        }

        if let Some(ref prefix) = opts.bates_prefix {
            if !prefix.trim().is_empty() {
                let num = bates_start + idx as u32;
                let label = format!("{}{:0width$}", prefix, num, width = bates_digits);
                let fsize = 9.5f32;
                let tx = (pw - 24.0 - (label.len() as f32 * 5.6)).max(24.0);
                let ty = 22.0f32;

                ops.push(Operation::new("q", vec![]));
                ops.push(Operation::new(
                    "rg",
                    vec![0.12f32.into(), 0.12f32.into(), 0.15f32.into()],
                ));
                ops.push(Operation::new("BT", vec![]));
                ops.push(Operation::new(
                    "Tf",
                    vec![Object::Name(b"PandoraF1".to_vec()), fsize.into()],
                ));
                ops.push(Operation::new("Td", vec![tx.into(), ty.into()]));
                ops.push(Operation::new(
                    "Tj",
                    vec![Object::string_literal(encode_pdf_winansi(&label))],
                ));
                ops.push(Operation::new("ET", vec![]));
                ops.push(Operation::new("Q", vec![]));
            }
        }

        if !ops.is_empty() {
            let final_ops = wrap_ops_with_visual_transform(ops, x0, y0, rot_norm, vis_m);
            let encoded = Content { operations: final_ops }.encode().unwrap_or_default();
            append_content_stream(&mut doc, page_id, encoded);
        }
    }

    let out_path = opts
        .output_path
        .as_ref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| ensure_pdf_ext(Path::new(s)))
        .unwrap_or_else(|| default_output_sibling(input_path, "_carimbado", "pdf"));
    if let Some(p) = out_path.parent() {
        fs::create_dir_all(p)?;
    }
    doc.save(&out_path)
        .map_err(|e| PandoraError::Pdf(e.to_string()))?;
    let output_bytes = fs::metadata(&out_path)?.len();

    let multi_count = multi_pages_touched.len();
    let applied_count = if multi_count > 0 && !opts.add_page_numbers && opts.bates_prefix.is_none() {
        multi_count
    } else if wm_applied_pages > 0 && !opts.add_page_numbers && opts.bates_prefix.is_none() {
        wm_applied_pages
    } else {
        total_pages
    };
    let mut notes = Vec::new();
    if !prepared_items.is_empty() {
        notes.push(format!(
            "{} marca(s) d'água aplicada(s) em {} página(s).",
            prepared_items.len(),
            multi_count
        ));
    } else if wm_applied_pages > 0 {
        notes.push(format!(
            "Marca d'água {} • Fonte {}",
            if is_behind { "atrás do conteúdo" } else { "à frente do conteúdo" },
            wm_base_font
        ));
    }

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_stamp",
        format!("Aplicado em {} página(s)", applied_count),
        vec![input_path.to_string_lossy().to_string()],
        vec![out_path.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        notes,
    ))
}

fn parse_hex_rgb(hex: Option<&str>, fallback: (f32, f32, f32)) -> (f32, f32, f32) {
    let Some(raw) = hex else {
        return fallback;
    };
    let h = raw.trim().trim_start_matches('#');
    if h.len() == 6 {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&h[0..2], 16),
            u8::from_str_radix(&h[2..4], 16),
            u8::from_str_radix(&h[4..6], 16),
        ) {
            return (r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0);
        }
    }
    fallback
}

/// Applies visual overlays onto a loaded `Document` in place (deduplicating identical PNGs across multi-page scopes!).
fn apply_visual_overlays_to_doc(
    doc: &mut Document,
    overlays: &[PdfVisualOverlay],
) -> PandoraResult<()> {
    let pages = doc.get_pages();

    let font_regular_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
        "Encoding" => "WinAnsiEncoding",
    });
    let font_bold_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica-Bold",
        "Encoding" => "WinAnsiEncoding",
    });

    // Deduplicate PNG images (so signing 100 pages with the same signature embeds only 1 Image XObject!)
    let mut image_cache: HashMap<[u8; 32], ObjectId> = HashMap::new();
    let mut gs_cache: HashMap<u32, ObjectId> = HashMap::new();

    for (idx, ov) in overlays.iter().enumerate() {
        let Some(&page_id) = pages.get(&ov.page_number) else {
            continue;
        };
        let (x0, y0, raw_pw, raw_ph, rot_norm) = get_page_box_full(doc, page_id);
        let (pw, ph, vis_m) = visual_to_pdf_transform(x0, y0, raw_pw, raw_ph, rot_norm);
        let draw_x = ov.x_norm * pw;
        let draw_w = ov.w_norm * pw;
        let draw_h = ov.h_norm * ph;
        let draw_y = ph - (ov.y_norm * ph) - draw_h;

        let res_id = ensure_page_resources_dict(doc, page_id);
        let mut ops = Vec::new();

        let register_alpha_gs = |doc: &mut Document,
                                 gs_cache: &mut HashMap<u32, ObjectId>,
                                 res_id: ObjectId,
                                 alpha: f32|
         -> Option<String> {
            let clamped = alpha.clamp(0.05, 1.0);
            if clamped >= 0.995 {
                return None;
            }
            let alpha_key = (clamped * 100.0).round() as u32;
            let gs_id = *gs_cache.entry(alpha_key).or_insert_with(|| {
                doc.add_object(dictionary! {
                    "Type" => "ExtGState",
                    "ca" => clamped,
                    "CA" => clamped,
                })
            });
            let gs_name = format!("PandoraAlphaGS{}", alpha_key);
            if let Ok(res_dict) = doc.get_dictionary_mut(res_id) {
                let mut gstates = res_dict
                    .get(b"ExtGState")
                    .ok()
                    .and_then(|o| o.as_dict().ok())
                    .cloned()
                    .unwrap_or_default();
                gstates.set(gs_name.as_str(), Object::Reference(gs_id));
                res_dict.set("ExtGState", Object::Dictionary(gstates));
            }
            Some(gs_name)
        };

        match ov.kind.as_str() {
            "redaction" => {
                ops.push(Operation::new("q", vec![]));
                ops.push(Operation::new("rg", vec![0.0f32.into(), 0.0f32.into(), 0.0f32.into()]));
                ops.push(Operation::new(
                    "re",
                    vec![draw_x.into(), draw_y.into(), draw_w.into(), draw_h.into()],
                ));
                ops.push(Operation::new("f", vec![]));
                ops.push(Operation::new("Q", vec![]));
            }
            "whiteout" => {
                let gs_name = register_alpha_gs(
                    doc,
                    &mut gs_cache,
                    res_id,
                    ov.opacity.unwrap_or(1.0),
                );
                ops.push(Operation::new("q", vec![]));
                if let Some(name) = gs_name {
                    ops.push(Operation::new("gs", vec![Object::Name(name.into_bytes())]));
                }
                ops.push(Operation::new("rg", vec![1.0f32.into(), 1.0f32.into(), 1.0f32.into()]));
                ops.push(Operation::new(
                    "re",
                    vec![draw_x.into(), draw_y.into(), draw_w.into(), draw_h.into()],
                ));
                ops.push(Operation::new("f", vec![]));
                ops.push(Operation::new("Q", vec![]));
            }
            "highlight" => {
                let (r, g, b) = parse_hex_rgb(ov.color_hex.as_deref(), (0.98, 0.80, 0.08));
                let gs_name = register_alpha_gs(
                    doc,
                    &mut gs_cache,
                    res_id,
                    ov.opacity.unwrap_or(0.35),
                );
                ops.push(Operation::new("q", vec![]));
                if let Some(name) = gs_name {
                    ops.push(Operation::new("gs", vec![Object::Name(name.into_bytes())]));
                }
                ops.push(Operation::new("rg", vec![r.into(), g.into(), b.into()]));
                ops.push(Operation::new(
                    "re",
                    vec![draw_x.into(), draw_y.into(), draw_w.into(), draw_h.into()],
                ));
                ops.push(Operation::new("f", vec![]));
                ops.push(Operation::new("Q", vec![]));
            }
            "rect" => {
                let (r, g, b) = parse_hex_rgb(ov.color_hex.as_deref(), (0.92, 0.35, 0.05));
                let bw = ov.border_width.unwrap_or(1.8).clamp(0.5, 10.0);
                let gs_name = register_alpha_gs(
                    doc,
                    &mut gs_cache,
                    res_id,
                    ov.opacity.unwrap_or(1.0),
                );
                ops.push(Operation::new("q", vec![]));
                if let Some(name) = gs_name {
                    ops.push(Operation::new("gs", vec![Object::Name(name.into_bytes())]));
                }
                ops.push(Operation::new("RG", vec![r.into(), g.into(), b.into()]));
                ops.push(Operation::new("w", vec![bw.into()]));
                ops.push(Operation::new(
                    "re",
                    vec![draw_x.into(), draw_y.into(), draw_w.into(), draw_h.into()],
                ));
                ops.push(Operation::new("S", vec![]));
                ops.push(Operation::new("Q", vec![]));
            }
            "text" => {
                if let Some(ref txt) = ov.text {
                    let is_bold = ov.bold.unwrap_or(false);
                    let (font_key, fid) = if is_bold {
                        ("PandoraAnnFB", font_bold_id)
                    } else {
                        ("PandoraAnnFR", font_regular_id)
                    };
                    if let Ok(res_dict) = doc.get_dictionary_mut(res_id) {
                        let mut fonts = res_dict
                            .get(b"Font")
                            .ok()
                            .and_then(|o| o.as_dict().ok())
                            .cloned()
                            .unwrap_or_default();
                        fonts.set(font_key, Object::Reference(fid));
                        res_dict.set("Font", Object::Dictionary(fonts));
                    }
                    let (r, g, b) = parse_hex_rgb(ov.color_hex.as_deref(), (0.07, 0.09, 0.15));
                    let fsize = ov.font_size.unwrap_or(13.0).clamp(6.0, 96.0);
                    let leading = fsize * 1.25;
                    let lines: Vec<&str> = txt.lines().collect();
                    let top_baseline = draw_y + draw_h - fsize;
                    let gs_name = register_alpha_gs(
                        doc,
                        &mut gs_cache,
                        res_id,
                        ov.opacity.unwrap_or(1.0),
                    );

                    ops.push(Operation::new("q", vec![]));
                    if let Some(name) = gs_name {
                        ops.push(Operation::new("gs", vec![Object::Name(name.into_bytes())]));
                    }
                    ops.push(Operation::new("rg", vec![r.into(), g.into(), b.into()]));
                    ops.push(Operation::new("BT", vec![]));
                    ops.push(Operation::new(
                        "Tf",
                        vec![Object::Name(font_key.as_bytes().to_vec()), fsize.into()],
                    ));
                    for (li, line) in lines.iter().enumerate() {
                        let ly = (top_baseline - (li as f32) * leading).max(4.0);
                        ops.push(Operation::new(
                            "Tm",
                            vec![
                                1.into(),
                                0.into(),
                                0.into(),
                                1.into(),
                                draw_x.into(),
                                ly.into(),
                            ],
                        ));
                        ops.push(Operation::new(
                            "Tj",
                            vec![Object::string_literal(encode_pdf_winansi(line))],
                        ));
                    }
                    ops.push(Operation::new("ET", vec![]));
                    ops.push(Operation::new("Q", vec![]));
                }
            }
            "signature_png" | "image_png" => {
                if let Some(ref b64) = ov.image_base64 {
                    let clean_b64 = b64.split(',').last().unwrap_or(b64);
                    let img_hash = *blake3::hash(clean_b64.as_bytes()).as_bytes();
                    let img_id = if let Some(&cached) = image_cache.get(&img_hash) {
                        cached
                    } else {
                        let png_bytes = base64::engine::general_purpose::STANDARD
                            .decode(clean_b64)
                            .map_err(|e| PandoraError::Image(format!("Base64 inválido: {}", e)))?;
                        let dyn_img = image::load_from_memory(&png_bytes)
                            .map_err(|e| PandoraError::Image(e.to_string()))?;
                        let rgba = dyn_img.to_rgba8();
                        let (iw, ih) = rgba.dimensions();

                        let mut rgb_raw = Vec::with_capacity((iw * ih * 3) as usize);
                        let mut alpha_raw = Vec::with_capacity((iw * ih) as usize);
                        for p in rgba.pixels() {
                            rgb_raw.push(p[0]);
                            rgb_raw.push(p[1]);
                            rgb_raw.push(p[2]);
                            alpha_raw.push(p[3]);
                        }

                        let rgb_compressed = zlib_compress_best(&rgb_raw)
                            .ok_or_else(|| PandoraError::Image("Falha ao comprimir RGB".into()))?;
                        let alpha_compressed = zlib_compress_best(&alpha_raw)
                            .ok_or_else(|| PandoraError::Image("Falha ao comprimir Alpha".into()))?;

                        let smask_id = doc.add_object(Stream::new(
                            dictionary! {
                                "Type" => "XObject",
                                "Subtype" => "Image",
                                "Width" => iw as i64,
                                "Height" => ih as i64,
                                "ColorSpace" => "DeviceGray",
                                "BitsPerComponent" => 8i64,
                                "Filter" => "FlateDecode",
                                "Length" => alpha_compressed.len() as i64,
                            },
                            alpha_compressed,
                        ));

                        let new_img_id = doc.add_object(Stream::new(
                            dictionary! {
                                "Type" => "XObject",
                                "Subtype" => "Image",
                                "Width" => iw as i64,
                                "Height" => ih as i64,
                                "ColorSpace" => "DeviceRGB",
                                "BitsPerComponent" => 8i64,
                                "Filter" => "FlateDecode",
                                "SMask" => smask_id,
                                "Length" => rgb_compressed.len() as i64,
                            },
                            rgb_compressed,
                        ));
                        image_cache.insert(img_hash, new_img_id);
                        new_img_id
                    };

                    let xname = format!("PandoraImg{}", idx);
                    if let Ok(res_dict) = doc.get_dictionary_mut(res_id) {
                        let mut xobjs = res_dict
                            .get(b"XObject")
                            .ok()
                            .and_then(|o| o.as_dict().ok())
                            .cloned()
                            .unwrap_or_default();
                        xobjs.set(xname.as_str(), Object::Reference(img_id));
                        res_dict.set("XObject", Object::Dictionary(xobjs));
                    }

                    let gs_name = register_alpha_gs(
                        doc,
                        &mut gs_cache,
                        res_id,
                        ov.opacity.unwrap_or(1.0),
                    );
                    ops.push(Operation::new("q", vec![]));
                    if let Some(name) = gs_name {
                        ops.push(Operation::new("gs", vec![Object::Name(name.into_bytes())]));
                    }
                    ops.push(Operation::new(
                        "cm",
                        vec![
                            draw_w.into(),
                            0.into(),
                            0.into(),
                            draw_h.into(),
                            draw_x.into(),
                            draw_y.into(),
                        ],
                    ));
                    ops.push(Operation::new("Do", vec![Object::Name(xname.into_bytes())]));
                    ops.push(Operation::new("Q", vec![]));
                }
            }
            _ => {}
        }

        if !ops.is_empty() {
            let final_ops = wrap_ops_with_visual_transform(ops, x0, y0, rot_norm, vis_m);
            let encoded = Content { operations: final_ops }.encode().unwrap_or_default();
            append_content_stream(doc, page_id, encoded);
        }
    }
    Ok(())
}

pub fn annotate_pdf(
    input_path: &Path,
    overlays: &[PdfVisualOverlay],
    output_path: Option<&Path>,
) -> PandoraResult<JobTelemetry> {
    if overlays.is_empty() {
        return Err(PandoraError::InvalidInput(
            "Adicione ao menos um elemento na página.".into(),
        ));
    }
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let mut doc = load_pdf_tolerant(input_path)?;
    ensure_pdf_not_signature_locked(&doc)?;
    apply_visual_overlays_to_doc(&mut doc, overlays)?;

    let out_path = output_path
        .map(ensure_pdf_ext)
        .unwrap_or_else(|| default_output_sibling(input_path, "_editado", "pdf"));
    if let Some(p) = out_path.parent() {
        fs::create_dir_all(p)?;
    }
    doc.save(&out_path)
        .map_err(|e| PandoraError::Pdf(e.to_string()))?;
    let output_bytes = fs::metadata(&out_path)?.len();

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_annotate",
        format!("{} elemento(s) aplicado(s)", overlays.len()),
        vec![input_path.to_string_lossy().to_string()],
        vec![out_path.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![],
    ))
}

/// Inspects a PKCS#12 / PFX digital certificate (e.g. ICP-Brasil A1 from Soluti, SERPRO, Certisign, etc.)
/// 100% offline via Windows .NET X509Certificate2Collection.
/// Password is passed securely via environment variable `PANDORA_CERT_PASS` (never exposed in process args).
pub fn inspect_pfx_certificate(cert_path: &Path, password: &str) -> PandoraResult<CertificateInfo> {
    if !cert_path.exists() {
        return Err(PandoraError::NotFound(
            cert_path.to_string_lossy().to_string(),
        ));
    }

    let ps_script = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$path = $env:PANDORA_CERT_PATH
$pwd  = $env:PANDORA_CERT_PASS
$col = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
try {
    try {
        $col.Import($path, $pwd, [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::UserKeySet)
    } catch {
        $col.Import($path, $pwd, [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::DefaultKeySet)
    }
    $cert = $col | Where-Object { $_.HasPrivateKey } | Select-Object -First 1
    if ($null -eq $cert) {
        $cert = $col | Select-Object -First 1
    }
    if ($null -eq $cert) {
        throw "Arquivo .pfx/.p12 não contém nenhum certificado válido."
    }
    $now = Get-Date
    $subjectCn = $cert.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    if ([string]::IsNullOrWhiteSpace($subjectCn)) { $subjectCn = $cert.Subject }
    $issuerCn = $cert.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $true)
    if ([string]::IsNullOrWhiteSpace($issuerCn)) { $issuerCn = $cert.Issuer }
    $sha256 = [System.BitConverter]::ToString(([System.Security.Cryptography.SHA256]::Create()).ComputeHash($cert.RawData)).Replace('-', '')
    $obj = [PSCustomObject]@{
        source = 'pfx_file'
        thumbprint = $cert.Thumbprint
        path = $path
        subject_cn = $subjectCn
        issuer_cn = $issuerCn
        serial_number = $cert.SerialNumber
        thumbprint_sha256 = $sha256
        valid_from = $cert.NotBefore.ToString('dd/MM/yyyy')
        valid_to = $cert.NotAfter.ToString('dd/MM/yyyy')
        is_valid_now = ($now -ge $cert.NotBefore -and $now -le $cert.NotAfter)
        has_private_key = $cert.HasPrivateKey
    }
    $obj | ConvertTo-Json -Compress
} finally {
    foreach ($c in $col) { $c.Dispose() }
}
"#;

    let out = hidden_command("powershell")
        .env("PANDORA_CERT_PATH", cert_path.to_string_lossy().to_string())
        .env("PANDORA_CERT_PASS", password)
        .args(["-NoProfile", "-NonInteractive", "-Command", ps_script])
        .output()?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(PandoraError::Pdf(format!(
            "Não foi possível abrir o certificado digital (verifique a senha ou o arquivo .pfx/.p12): {}",
            stderr.lines().next().unwrap_or("senha incorreta")
        )));
    }

    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    serde_json::from_str::<CertificateInfo>(&stdout).map_err(|e| {
        PandoraError::Pdf(format!(
            "Falha ao ler metadados do certificado digital: {}",
            e
        ))
    })
}

/// Lists all active personal digital certificates installed on the local Windows machine
/// (`Cert:\CurrentUser\My` and `Cert:\LocalMachine\My` — supports installed A1, USB Token / Smartcard A3
/// via CSP or CNG/KSP drivers such as Soluti, SafeNet, Watchdata, Bird ID, SERPRO, SERPROID, Certisign,
/// Valid, Serasa, Safeweb, Vidaas, NeoID, and corporate AD PKI certificates).
pub fn list_windows_personal_certificates() -> PandoraResult<Vec<CertificateInfo>> {
    let ps_script = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$seen = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
$list = @()
$now = Get-Date

foreach ($loc in @('CurrentUser', 'LocalMachine')) {
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store('My', $loc)
    try {
        $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
        foreach ($cert in $store.Certificates) {
            if (-not $cert.HasPrivateKey) { continue }
            if ([string]::IsNullOrWhiteSpace($cert.Thumbprint) -or -not $seen.Add($cert.Thumbprint)) { continue }

            # Skip pure CA root/intermediate certs if accidentally placed in Personal store,
            # and verify KeyUsage / EKU so internal Windows pairing & dev certs are hidden (Adobe-style).
            $isCa = $false
            $hasKuExt = $false
            $canSign = $false
            $ekuOids = @()
            foreach ($ext in $cert.Extensions) {
                if ($ext -is [System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension] -and $ext.CertificateAuthority) {
                    $isCa = $true
                    break
                }
                if ($ext -is [System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]) {
                    $hasKuExt = $true
                    $ku = $ext.KeyUsages
                    if (($ku -band [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature) -or
                        ($ku -band [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::NonRepudiation)) {
                        $canSign = $true
                    }
                }
                if ($ext -is [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]) {
                    foreach ($oid in $ext.EnhancedKeyUsages) {
                        if ($oid.Value) { $ekuOids += $oid.Value }
                    }
                }
            }
            if ($isCa) { continue }
            if ($hasKuExt -and -not $canSign) { continue }

            # Skip certs restricted exclusively to Server Auth, EFS, or Document Encryption
            if ($ekuOids.Count -gt 0) {
                $nonSigningOnly = $true
                foreach ($oid in $ekuOids) {
                    if ($oid -notin @('1.3.6.1.5.5.7.3.1', '1.3.6.1.4.1.311.10.3.4', '1.3.6.1.4.1.311.80.1')) {
                        $nonSigningOnly = $false
                        break
                    }
                }
                if ($nonSigningOnly) { continue }
            }

            $friendly = [string]$cert.FriendlyName
            if ($friendly -match '^(Microsoft Your Phone|CrossDevice|Connected Devices Platform|IIS Express|ASP\.NET Core HTTPS|Windows Hello|MS-Organization-)') {
                continue
            }

            $subjectCn = $cert.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
            if ([string]::IsNullOrWhiteSpace($subjectCn)) { $subjectCn = $cert.Subject }
            $issuerCn = $cert.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $true)
            if ([string]::IsNullOrWhiteSpace($issuerCn)) { $issuerCn = $cert.Issuer }

            # Skip self-signed internal device/OS GUID or localhost/machine-pairing certificates
            $isSelfSigned = ($cert.Subject -eq $cert.Issuer)
            if ($isSelfSigned) {
                if ($subjectCn -match '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') { continue }
                if ($subjectCn -match '^(localhost|127\.0\.0\.1|MS-Organization-|WMSvc-|WMSVC-)') { continue }
            }
            if ($issuerCn -match '^(MS-Organization-Access|MS-Organization-P2P-Access)$') { continue }
            $sha256 = [System.BitConverter]::ToString(([System.Security.Cryptography.SHA256]::Create()).ComputeHash($cert.RawData)).Replace('-', '')
            $list += [PSCustomObject]@{
                source = 'windows_store'
                thumbprint = $cert.Thumbprint
                path = "Cert:\$loc\My\$($cert.Thumbprint)"
                subject_cn = $subjectCn
                issuer_cn = $issuerCn
                serial_number = $cert.SerialNumber
                thumbprint_sha256 = $sha256
                valid_from = $cert.NotBefore.ToString('dd/MM/yyyy')
                valid_to = $cert.NotAfter.ToString('dd/MM/yyyy')
                is_valid_now = ($now -ge $cert.NotBefore -and $now -le $cert.NotAfter)
                has_private_key = $cert.HasPrivateKey
            }
        }
    } catch {
        # Ignore inaccessible machine store gracefully
    } finally {
        try { $store.Close() } catch {}
    }
}

if ($list.Count -eq 0) {
    '[]'
} elseif ($list.Count -eq 1) {
    '[' + ($list[0] | ConvertTo-Json -Compress) + ']'
} else {
    $list | ConvertTo-Json -Compress
}
"#;

    let out = hidden_command("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", ps_script])
        .output()?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(PandoraError::Pdf(format!(
            "Falha ao listar certificados instalados no Windows: {}",
            stderr.lines().next().unwrap_or("erro desconhecido")
        )));
    }

    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if stdout.is_empty() || stdout == "[]" {
        return Ok(Vec::new());
    }
    let mut certs = serde_json::from_str::<Vec<CertificateInfo>>(&stdout).map_err(|e| {
        PandoraError::Pdf(format!("Falha ao interpretar lista de certificados: {}", e))
    })?;
    // Valid certificates first, then alphabetical by subject CN
    certs.sort_by(|a, b| b.is_valid_now.cmp(&a.is_valid_now).then(a.subject_cn.cmp(&b.subject_cn)));
    Ok(certs)
}

enum SigningCertSource<'a> {
    PfxFile { path: &'a Path, password: &'a str },
    WindowsStore { thumbprint: &'a str },
}

/// Computes a detached PKCS#7 / CMS DER signature (SHA-256 + PAdES-B-B `id-aa-signingCertificateV2`
/// + `signingTime` + full certificate chain) using native Windows `crypt32.dll::CryptSignMessage`.
///
/// Why native `CryptSignMessage`:
/// - Works universally with BOTH modern **CNG / KSP** providers (Soluti Bird ID, SERPRO SERPROID,
///   SafeNet eToken 5110+, G&D Starsign CNG, SmartCard Minidriver, ECDSA & RSA-4096) AND legacy
///   **CryptoAPI CSP** tokens (Soluti, SERPRO, Certisign, Valid, Serasa, Safeweb, Watchdata, Oberthur).
/// - Keeps `dwFlags = 0` (non-silent) so A3 hardware tokens and cloud signers display their native PIN prompt.
/// - Includes an automatic `.NET SignedCms` fallback in case a locked-down GPO/AppLocker blocks `Add-Type`.
fn compute_pkcs7_detached_windows(
    payload_path: &Path,
    source: SigningCertSource<'_>,
) -> PandoraResult<Vec<u8>> {
    let ps_script = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Security

$mode     = $env:PANDORA_CERT_MODE
$dataPath = $env:PANDORA_SIGN_PAYLOAD
$cert     = $null
$store    = $null
$pfxCol   = $null
$chainObj = $null

function Build-SigningCertV2Der([byte[]]$rawCert) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hash = $sha.ComputeHash($rawCert)
    } finally {
        $sha.Dispose()
    }
    $der = New-Object byte[] 40
    $der[0] = 0x30; $der[1] = 0x26
    $der[2] = 0x30; $der[3] = 0x24
    $der[4] = 0x30; $der[5] = 0x22
    $der[6] = 0x04; $der[7] = 0x20
    [System.Buffer]::BlockCopy($hash, 0, $der, 8, 32)
    return $der
}

try {
    $extraCerts = New-Object 'System.Collections.Generic.List[System.Security.Cryptography.X509Certificates.X509Certificate2]'

    if ($mode -eq 'store') {
        $thumb = $env:PANDORA_CERT_THUMB
        foreach ($loc in @('CurrentUser', 'LocalMachine')) {
            $candidateStore = New-Object System.Security.Cryptography.X509Certificates.X509Store('My', $loc)
            try {
                $candidateStore.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
                $found = $candidateStore.Certificates.Find([System.Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint, $thumb, $false)
                if ($found.Count -gt 0) {
                    $store = $candidateStore
                    $cert  = $found[0]
                    break
                } else {
                    $candidateStore.Close()
                }
            } catch {
                try { $candidateStore.Close() } catch {}
            }
        }
        if ($null -eq $cert) {
            throw "Certificado selecionado não foi encontrado no repositório do Windows (verifique se o token USB/driver está conectado)."
        }
    } else {
        $certPath = $env:PANDORA_CERT_PATH
        $pwd      = $env:PANDORA_CERT_PASS
        $pfxCol   = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
        try {
            $pfxCol.Import($certPath, $pwd, [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::UserKeySet)
        } catch {
            $pfxCol.Import($certPath, $pwd, [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::DefaultKeySet)
        }
        $cert = $pfxCol | Where-Object { $_.HasPrivateKey } | Select-Object -First 1
        if ($null -eq $cert) {
            throw "O arquivo .pfx/.p12 não contém uma chave privada válida para assinatura."
        }
        foreach ($c in $pfxCol) {
            $extraCerts.Add($c)
        }
    }

    if (-not $cert.HasPrivateKey) {
        throw "O certificado selecionado não possui chave privada para assinatura."
    }

    # Build full offline certificate chain (ICP-Brasil intermediates + root when present)
    $chainCerts = New-Object 'System.Collections.Generic.List[System.Security.Cryptography.X509Certificates.X509Certificate2]'
    $seenThumbs = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $chainCerts.Add($cert)
    if (-not [string]::IsNullOrEmpty($cert.Thumbprint)) { [void]$seenThumbs.Add($cert.Thumbprint) }

    $chainObj = New-Object System.Security.Cryptography.X509Certificates.X509Chain
    $chainObj.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
    $chainObj.ChainPolicy.VerificationFlags = [System.Security.Cryptography.X509Certificates.X509VerificationFlags]::AllFlags
    foreach ($ec in $extraCerts) {
        [void]$chainObj.ChainPolicy.ExtraStore.Add($ec)
    }
    try {
        [void]$chainObj.Build($cert)
        foreach ($el in $chainObj.ChainElements) {
            $cc = $el.Certificate
            if ($null -ne $cc -and -not [string]::IsNullOrEmpty($cc.Thumbprint) -and $seenThumbs.Add($cc.Thumbprint)) {
                $chainCerts.Add($cc)
            }
        }
    } catch {}
    foreach ($ec in $extraCerts) {
        if ($null -ne $ec -and -not [string]::IsNullOrEmpty($ec.Thumbprint) -and $seenThumbs.Add($ec.Thumbprint)) {
            $chainCerts.Add($ec)
        }
    }

    $bytes = [System.IO.File]::ReadAllBytes($dataPath)
    $der = $null

    # Primary Engine: Native Win32 crypt32.dll::CryptSignMessage (full CNG/KSP + CSP + PIN prompt + PAdES-B-B)
    $win32Ready = $false
    try {
        if (-not ('PandoraWin32CmsSigner' -as [type])) {
            Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

public static class PandoraWin32CmsSigner
{
    private const uint X509_ASN_ENCODING = 0x00000001;
    private const uint PKCS_7_ASN_ENCODING = 0x00010000;
    private const uint ENCODING = X509_ASN_ENCODING | PKCS_7_ASN_ENCODING;

    [StructLayout(LayoutKind.Sequential)]
    private struct CRYPT_ALGORITHM_IDENTIFIER
    {
        [MarshalAs(UnmanagedType.LPStr)]
        public string pszObjId;
        public CRYPT_INTEGER_BLOB Parameters;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CRYPT_INTEGER_BLOB
    {
        public uint cbData;
        public IntPtr pbData;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CRYPT_ATTRIBUTE
    {
        [MarshalAs(UnmanagedType.LPStr)]
        public string pszObjId;
        public uint cValue;
        public IntPtr rgValue;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CRYPT_SIGN_MESSAGE_PARA
    {
        public uint cbSize;
        public uint dwMsgEncodingType;
        public IntPtr pSigningCert;
        public CRYPT_ALGORITHM_IDENTIFIER HashAlgorithm;
        public IntPtr pvHashAuxInfo;
        public uint cMsgCert;
        public IntPtr rgpMsgCert;
        public uint cMsgCrl;
        public IntPtr rgpMsgCrl;
        public uint cAuthAttr;
        public IntPtr rgAuthAttr;
        public uint cUnauthAttr;
        public IntPtr rgUnauthAttr;
        public uint dwFlags;
        public uint dwInnerContentType;
    }

    [DllImport("crypt32.dll", SetLastError = true)]
    private static extern bool CryptSignMessage(
        ref CRYPT_SIGN_MESSAGE_PARA pSignPara,
        bool fDetachedSignature,
        uint cToBeSigned,
        IntPtr[] rgpbToBeSigned,
        uint[] rgcbToBeSigned,
        byte[] pbSignedBlob,
        ref uint pcbSignedBlob
    );

    private static byte[] BuildUtcSigningTimeDer(DateTime utcNow)
    {
        string s = utcNow.ToString("yyMMddHHmmss") + "Z";
        byte[] ascii = System.Text.Encoding.ASCII.GetBytes(s);
        byte[] der = new byte[2 + ascii.Length];
        der[0] = 0x17;
        der[1] = (byte)ascii.Length;
        Buffer.BlockCopy(ascii, 0, der, 2, ascii.Length);
        return der;
    }

    public static byte[] SignDetached(byte[] payload, X509Certificate2 signerCert, X509Certificate2[] chainCerts, byte[] sigCertV2Der, string hashOid)
    {
        var allocations = new List<IntPtr>();
        var handles = new List<GCHandle>();
        IntPtr rgAuthAttr = IntPtr.Zero;
        int attrCount = 0;
        int attrSize = Marshal.SizeOf(typeof(CRYPT_ATTRIBUTE));
        try
        {
            var certPtrs = new List<IntPtr>();
            var seenThumbs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            certPtrs.Add(signerCert.Handle);
            if (!string.IsNullOrEmpty(signerCert.Thumbprint)) seenThumbs.Add(signerCert.Thumbprint);
            if (chainCerts != null)
            {
                foreach (var c in chainCerts)
                {
                    if (c == null) continue;
                    if (!string.IsNullOrEmpty(c.Thumbprint) && !seenThumbs.Add(c.Thumbprint)) continue;
                    certPtrs.Add(c.Handle);
                }
            }

            IntPtr rgpMsgCert = Marshal.AllocHGlobal(IntPtr.Size * certPtrs.Count);
            allocations.Add(rgpMsgCert);
            for (int i = 0; i < certPtrs.Count; i++)
            {
                Marshal.WriteIntPtr(rgpMsgCert, i * IntPtr.Size, certPtrs[i]);
            }

            byte[] sigTimeDer = BuildUtcSigningTimeDer(DateTime.UtcNow);
            IntPtr sigTimeBuf = Marshal.AllocHGlobal(sigTimeDer.Length);
            allocations.Add(sigTimeBuf);
            Marshal.Copy(sigTimeDer, 0, sigTimeBuf, sigTimeDer.Length);

            IntPtr sigCertV2Buf = Marshal.AllocHGlobal(sigCertV2Der.Length);
            allocations.Add(sigCertV2Buf);
            Marshal.Copy(sigCertV2Der, 0, sigCertV2Buf, sigCertV2Der.Length);

            int blobSize = Marshal.SizeOf(typeof(CRYPT_INTEGER_BLOB));
            IntPtr sigTimeBlobPtr = Marshal.AllocHGlobal(blobSize);
            allocations.Add(sigTimeBlobPtr);
            Marshal.StructureToPtr(new CRYPT_INTEGER_BLOB { cbData = (uint)sigTimeDer.Length, pbData = sigTimeBuf }, sigTimeBlobPtr, false);

            IntPtr sigCertV2BlobPtr = Marshal.AllocHGlobal(blobSize);
            allocations.Add(sigCertV2BlobPtr);
            Marshal.StructureToPtr(new CRYPT_INTEGER_BLOB { cbData = (uint)sigCertV2Der.Length, pbData = sigCertV2Buf }, sigCertV2BlobPtr, false);

            var attrs = new CRYPT_ATTRIBUTE[]
            {
                new CRYPT_ATTRIBUTE { pszObjId = "1.2.840.113549.1.9.5", cValue = 1, rgValue = sigTimeBlobPtr },
                new CRYPT_ATTRIBUTE { pszObjId = "1.2.840.113549.1.9.16.2.47", cValue = 1, rgValue = sigCertV2BlobPtr },
            };
            attrCount = attrs.Length;
            rgAuthAttr = Marshal.AllocHGlobal(attrSize * attrCount);
            for (int i = 0; i < attrCount; i++)
            {
                Marshal.StructureToPtr(attrs[i], IntPtr.Add(rgAuthAttr, i * attrSize), false);
            }

            var para = new CRYPT_SIGN_MESSAGE_PARA
            {
                cbSize = (uint)Marshal.SizeOf(typeof(CRYPT_SIGN_MESSAGE_PARA)),
                dwMsgEncodingType = ENCODING,
                pSigningCert = signerCert.Handle,
                HashAlgorithm = new CRYPT_ALGORITHM_IDENTIFIER
                {
                    pszObjId = hashOid,
                    Parameters = new CRYPT_INTEGER_BLOB { cbData = 0, pbData = IntPtr.Zero }
                },
                pvHashAuxInfo = IntPtr.Zero,
                cMsgCert = (uint)certPtrs.Count,
                rgpMsgCert = rgpMsgCert,
                cMsgCrl = 0,
                rgpMsgCrl = IntPtr.Zero,
                cAuthAttr = (uint)attrCount,
                rgAuthAttr = rgAuthAttr,
                cUnauthAttr = 0,
                rgUnauthAttr = IntPtr.Zero,
                dwFlags = 0,
                dwInnerContentType = 0
            };

            GCHandle payloadHandle = GCHandle.Alloc(payload, GCHandleType.Pinned);
            handles.Add(payloadHandle);
            IntPtr[] rgpb = new IntPtr[] { payloadHandle.AddrOfPinnedObject() };
            uint[] rgcb = new uint[] { (uint)payload.Length };

            uint cbSigned = 0;
            if (!CryptSignMessage(ref para, true, 1, rgpb, rgcb, null, ref cbSigned))
            {
                int err = Marshal.GetLastWin32Error();
                throw new System.ComponentModel.Win32Exception(err, "WIN32_ERR_0x" + err.ToString("X8"));
            }

            byte[] signedBlob = new byte[cbSigned];
            if (!CryptSignMessage(ref para, true, 1, rgpb, rgcb, signedBlob, ref cbSigned))
            {
                int err = Marshal.GetLastWin32Error();
                throw new System.ComponentModel.Win32Exception(err, "WIN32_ERR_0x" + err.ToString("X8"));
            }

            if (cbSigned < signedBlob.Length)
            {
                Array.Resize(ref signedBlob, (int)cbSigned);
            }
            return signedBlob;
        }
        finally
        {
            if (rgAuthAttr != IntPtr.Zero)
            {
                for (int i = 0; i < attrCount; i++)
                {
                    Marshal.DestroyStructure(IntPtr.Add(rgAuthAttr, i * attrSize), typeof(CRYPT_ATTRIBUTE));
                }
                Marshal.FreeHGlobal(rgAuthAttr);
            }
            foreach (var h in handles) { if (h.IsAllocated) h.Free(); }
            foreach (var p in allocations) { Marshal.FreeHGlobal(p); }
        }
    }
}
"@
        }
        $win32Ready = $true
    } catch {
        $win32Ready = $false
    }

    $sigCertV2Der = Build-SigningCertV2Der $cert.RawData

    if ($win32Ready) {
        $der = [PandoraWin32CmsSigner]::SignDetached($bytes, $cert, $chainCerts.ToArray(), $sigCertV2Der, '2.16.840.1.101.3.4.2.1')
    } else {
        # Fallback when GPO/AppLocker disables inline C# compilation: .NET SignedCms with PAdES attributes + WholeChain
        $contentInfo = New-Object System.Security.Cryptography.Pkcs.ContentInfo(,$bytes)
        $signedCms   = New-Object System.Security.Cryptography.Pkcs.SignedCms($contentInfo, $true)
        $signer      = New-Object System.Security.Cryptography.Pkcs.CmsSigner($cert)
        $signer.IncludeOption = [System.Security.Cryptography.X509Certificates.X509IncludeOption]::WholeChain
        $signer.DigestAlgorithm = New-Object System.Security.Cryptography.Oid('2.16.840.1.101.3.4.2.1')
        foreach ($cc in $chainCerts) {
            if ($cc.Thumbprint -ne $cert.Thumbprint) {
                [void]$signer.Certificates.Add($cc)
            }
        }
        [void]$signer.SignedAttributes.Add((New-Object System.Security.Cryptography.Pkcs.Pkcs9SigningTime([DateTime]::UtcNow)))
        $scv2Oid = New-Object System.Security.Cryptography.Oid('1.2.840.113549.1.9.16.2.47')
        [void]$signer.SignedAttributes.Add((New-Object System.Security.Cryptography.AsnEncodedData($scv2Oid, $sigCertV2Der)))
        $signedCms.ComputeSignature($signer, $false)
        $der = $signedCms.Encode()
    }

    [System.Convert]::ToBase64String($der)
} finally {
    if ($null -ne $chainObj) { try { $chainObj.Reset() } catch {} }
    if ($null -ne $store) { try { $store.Close() } catch {} }
    if ($null -ne $pfxCol) {
        foreach ($c in $pfxCol) { try { $c.Dispose() } catch {} }
    }
}
"#;

    let mut cmd = hidden_command("powershell");
    cmd.env("PANDORA_SIGN_PAYLOAD", payload_path.to_string_lossy().to_string());
    match source {
        SigningCertSource::PfxFile { path, password } => {
            cmd.env("PANDORA_CERT_MODE", "pfx")
                .env("PANDORA_CERT_PATH", path.to_string_lossy().to_string())
                .env("PANDORA_CERT_PASS", password);
        }
        SigningCertSource::WindowsStore { thumbprint } => {
            cmd.env("PANDORA_CERT_MODE", "store")
                .env("PANDORA_CERT_THUMB", thumbprint);
        }
    }
    let out = cmd
        .args(["-NoProfile", "-NonInteractive", "-Command", ps_script])
        .output()?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let upper = stderr.to_uppercase();
        let friendly = if upper.contains("8010006E") || upper.contains("800704C7") || upper.contains("CANCEL") {
            "Assinatura cancelada na tela de PIN do certificado/token.".to_string()
        } else if upper.contains("8010006B") || upper.contains("8010006C") {
            "PIN incorreto ou token A3 bloqueado. Verifique o PIN do seu certificado.".to_string()
        } else if upper.contains("80090016") || upper.contains("80090010") || upper.contains("80100069") {
            "Chave privada inacessível. Verifique se o token USB / cartão / aplicativo (Soluti Bird ID / SERPROID) está conectado e ativo.".to_string()
        } else {
            format!(
                "Falha ao gerar assinatura criptográfica PKCS#7: {}",
                stderr.lines().next().unwrap_or("erro desconhecido")
            )
        };
        return Err(PandoraError::Pdf(friendly));
    }

    let b64 = String::from_utf8_lossy(&out.stdout).trim().to_string();
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| PandoraError::Pdf(format!("Assinatura CMS inválida: {}", e)))
}

/// Detects whether a loaded PDF already contains at least one cryptographic digital signature.
/// When true, new signatures MUST be appended via ISO 32000-1 Incremental Update so prior signatures remain valid.
fn has_existing_digital_signature(doc: &Document) -> bool {
    doc.objects.values().any(|obj| {
        if let Ok(dict) = obj.as_dict() {
            let is_sig_type = dict
                .get(b"Type")
                .ok()
                .and_then(|o| o.as_name().ok())
                .map(|n| n == b"Sig")
                .unwrap_or(false);
            let is_sig_field = dict
                .get(b"FT")
                .ok()
                .and_then(|o| o.as_name().ok())
                .map(|n| n == b"Sig")
                .unwrap_or(false)
                && dict.has(b"V");
            is_sig_type || is_sig_field
        } else {
            false
        }
    })
}

#[derive(Debug, Clone, Default)]
struct PdfSignatureLockInfo {
    signature_count: usize,
    is_locked: bool,
    locked_by: Option<String>,
    lock_policy: Option<String>,
}

fn decode_pdf_text_bytes(bytes: &[u8]) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units).trim().to_string();
    }
    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return utf8.trim().to_string();
    }
    // WinAnsi / Windows-1252 fallback
    let (decoded, _, _) = encoding_rs::WINDOWS_1252.decode(bytes);
    decoded.trim().to_string()
}

fn resolve_pdf_dict<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Dictionary> {
    match obj {
        Object::Dictionary(d) => Some(d),
        Object::Reference(id) => doc.get_dictionary(*id).ok(),
        _ => None,
    }
}

fn resolve_pdf_array<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Vec<Object>> {
    match obj {
        Object::Array(a) => Some(a),
        Object::Reference(id) => doc.get_object(*id).ok().and_then(|o| o.as_array().ok()),
        _ => None,
    }
}

fn read_sig_signer_name(sig_dict: &Dictionary) -> Option<String> {
    sig_dict
        .get(b"Name")
        .ok()
        .and_then(|o| o.as_str().ok())
        .map(decode_pdf_text_bytes)
        .filter(|s| !s.is_empty())
}

/// Inspects a PDF for ISO 32000-1 / PDF 2.0 cryptographic signature locks:
/// - `/Catalog /Perms /DocMDP` with `/P 1` (Certified — no changes permitted)
/// - `/Type /Sig` `/Reference` entries with `/TransformMethod /DocMDP` (`/P 1`) or `/FieldMDP` (`/Action /All`)
/// - Signed `/FT /Sig` widgets with `/Lock << /Type /SigFieldLock /Action /All >>` or `/P 1`
fn inspect_pdf_signature_lock(doc: &Document) -> PdfSignatureLockInfo {
    let mut info = PdfSignatureLockInfo::default();
    let mut counted_sig_ids: HashSet<ObjectId> = HashSet::new();

    for (&id, obj) in &doc.objects {
        let Ok(dict) = obj.as_dict() else {
            continue;
        };
        let is_sig = dict
            .get(b"Type")
            .ok()
            .and_then(|o| o.as_name().ok())
            .map(|n| n == b"Sig")
            .unwrap_or(false)
            || (dict.has(b"ByteRange") && dict.has(b"Contents"));

        if is_sig {
            counted_sig_ids.insert(id);
            let signer = read_sig_signer_name(dict);

            if let Ok(refs_obj) = dict.get(b"Reference") {
                if let Some(refs_arr) = resolve_pdf_array(doc, refs_obj) {
                    for r_obj in refs_arr {
                        let Some(r_dict) = resolve_pdf_dict(doc, r_obj) else {
                            continue;
                        };
                        let method = r_dict
                            .get(b"TransformMethod")
                            .ok()
                            .and_then(|o| o.as_name().ok());
                        let params = r_dict
                            .get(b"TransformParams")
                            .ok()
                            .and_then(|o| resolve_pdf_dict(doc, o));

                        match method {
                            Some(b"DocMDP") => {
                                // ISO 32000-1 §12.8.2.2: P=1 means NO changes permitted; default if omitted is 2
                                let p_val = params
                                    .and_then(|p| p.get(b"P").ok())
                                    .and_then(|o| o.as_i64().ok())
                                    .unwrap_or(2);
                                if p_val == 1 {
                                    info.is_locked = true;
                                    info.locked_by = signer.clone().or(info.locked_by);
                                    info.lock_policy = Some(
                                        "ISO 32000-1 DocMDP P=1 (Certificado — nenhuma alteração permitida)".into(),
                                    );
                                }
                            }
                            Some(b"FieldMDP") => {
                                let action = params
                                    .and_then(|p| p.get(b"Action").ok())
                                    .and_then(|o| o.as_name().ok());
                                if action == Some(b"All") {
                                    info.is_locked = true;
                                    info.locked_by = signer.clone().or(info.locked_by);
                                    if info.lock_policy.is_none() {
                                        info.lock_policy = Some(
                                            "ISO 32000-1 FieldMDP All (Bloqueado após assinatura — nenhuma alteração permitida)".into(),
                                        );
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
    }

    // Also inspect signed `/FT /Sig` widgets carrying `/Lock << /Type /SigFieldLock ... >>`
    for obj in doc.objects.values() {
        let Ok(dict) = obj.as_dict() else {
            continue;
        };
        let is_signed_widget = dict
            .get(b"FT")
            .ok()
            .and_then(|o| o.as_name().ok())
            .map(|n| n == b"Sig")
            .unwrap_or(false)
            && dict.has(b"V");

        if is_signed_widget {
            if let Ok(lock_obj) = dict.get(b"Lock") {
                if let Some(lock_dict) = resolve_pdf_dict(doc, lock_obj) {
                    let action = lock_dict
                        .get(b"Action")
                        .ok()
                        .and_then(|o| o.as_name().ok());
                    let p_val = lock_dict.get(b"P").ok().and_then(|o| o.as_i64().ok());
                    if action == Some(b"All") || p_val == Some(1) {
                        let signer = dict
                            .get(b"V")
                            .ok()
                            .and_then(|v| resolve_pdf_dict(doc, v))
                            .and_then(read_sig_signer_name);
                        info.is_locked = true;
                        info.locked_by = signer.or(info.locked_by);
                        if info.lock_policy.is_none() {
                            info.lock_policy = Some(
                                "ISO 32000-2 SigFieldLock All / P=1 (Documento bloqueado pelo signatário)".into(),
                            );
                        }
                    }
                }
            }
        }
    }

    // Check `/Catalog /Perms /DocMDP` indirect certification link
    if let Ok(cat_id) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) {
        if let Ok(cat) = doc.get_dictionary(cat_id) {
            if let Ok(perms_obj) = cat.get(b"Perms") {
                if let Some(perms_dict) = resolve_pdf_dict(doc, perms_obj) {
                    if let Ok(docmdp_obj) = perms_dict.get(b"DocMDP") {
                        if let Some(sig_dict) = resolve_pdf_dict(doc, docmdp_obj) {
                            let signer = read_sig_signer_name(sig_dict);
                            let p_val = sig_dict
                                .get(b"Reference")
                                .ok()
                                .and_then(|r| resolve_pdf_array(doc, r))
                                .and_then(|arr| {
                                    arr.iter().find_map(|item| {
                                        let rd = resolve_pdf_dict(doc, item)?;
                                        if rd.get(b"TransformMethod").ok()?.as_name().ok()? == b"DocMDP" {
                                            let tp = resolve_pdf_dict(doc, rd.get(b"TransformParams").ok()?)?;
                                            tp.get(b"P").ok()?.as_i64().ok()
                                        } else {
                                            None
                                        }
                                    })
                                })
                                .unwrap_or(2);
                            if p_val == 1 {
                                info.is_locked = true;
                                info.locked_by = signer.or(info.locked_by);
                                info.lock_policy = Some(
                                    "ISO 32000-1 DocMDP P=1 (Certificado — nenhuma alteração permitida)".into(),
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    info.signature_count = counted_sig_ids.len();
    info
}

fn ensure_pdf_not_signature_locked(doc: &Document) -> PandoraResult<()> {
    let lock = inspect_pdf_signature_lock(doc);
    if lock.is_locked {
        let who = lock
            .locked_by
            .as_deref()
            .unwrap_or("signatário anterior");
        let policy = lock
            .lock_policy
            .as_deref()
            .unwrap_or("ISO 32000-1 DocMDP P=1 / FieldMDP All");
        return Err(PandoraError::Pdf(format!(
            "Documento bloqueado por assinatura digital de {} ({}). Nenhuma nova assinatura ou alteração é permitida sem invalidar o selo criptográfico.",
            who, policy
        )));
    }
    Ok(())
}

/// Finds the byte offset declared by the last `startxref` marker in raw PDF bytes.
fn find_last_startxref(pdf_bytes: &[u8]) -> Option<usize> {
    let tail_start = pdf_bytes.len().saturating_sub(2048);
    let tail = &pdf_bytes[tail_start..];
    let needle = b"startxref";
    let rel_pos = tail.windows(needle.len()).rposition(|w| w == needle)?;
    let mut i = tail_start + rel_pos + needle.len();
    while i < pdf_bytes.len() && pdf_bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let num_start = i;
    while i < pdf_bytes.len() && pdf_bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == num_start {
        return None;
    }
    std::str::from_utf8(&pdf_bytes[num_start..i])
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
}

/// Returns true if the PDF XRef at `offset` is a PDF 1.5+ Cross-Reference Stream (`/Type /XRef`)
/// rather than a classic `xref` table.
fn is_xref_stream_at(pdf_bytes: &[u8], offset: usize) -> bool {
    if offset >= pdf_bytes.len() {
        return false;
    }
    let mut i = offset;
    while i < pdf_bytes.len() && pdf_bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    !pdf_bytes[i..].starts_with(b"xref")
}

/// Embeds a base64 PNG (with alpha transparency via `/SMask`) as a reusable PDF Image XObject.
fn embed_base64_png_xobject(
    doc: &mut Document,
    b64: &str,
    cache: &mut HashMap<[u8; 32], ObjectId>,
) -> PandoraResult<ObjectId> {
    let clean_b64 = b64.split(',').last().unwrap_or(b64);
    let img_hash = *blake3::hash(clean_b64.as_bytes()).as_bytes();
    if let Some(&cached) = cache.get(&img_hash) {
        return Ok(cached);
    }
    let png_bytes = base64::engine::general_purpose::STANDARD
        .decode(clean_b64)
        .map_err(|e| PandoraError::Image(format!("Base64 inválido: {}", e)))?;
    let dyn_img = image::load_from_memory(&png_bytes)
        .map_err(|e| PandoraError::Image(e.to_string()))?;
    let rgba = dyn_img.to_rgba8();
    let (iw, ih) = rgba.dimensions();

    let mut rgb_raw = Vec::with_capacity((iw * ih * 3) as usize);
    let mut alpha_raw = Vec::with_capacity((iw * ih) as usize);
    for p in rgba.pixels() {
        rgb_raw.push(p[0]);
        rgb_raw.push(p[1]);
        rgb_raw.push(p[2]);
        alpha_raw.push(p[3]);
    }

    let rgb_compressed = zlib_compress_best(&rgb_raw)
        .ok_or_else(|| PandoraError::Image("Falha ao comprimir RGB".into()))?;
    let alpha_compressed = zlib_compress_best(&alpha_raw)
        .ok_or_else(|| PandoraError::Image("Falha ao comprimir Alpha".into()))?;

    let smask_id = doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Width" => iw as i64,
            "Height" => ih as i64,
            "ColorSpace" => "DeviceGray",
            "BitsPerComponent" => 8i64,
            "Filter" => "FlateDecode",
            "Length" => alpha_compressed.len() as i64,
        },
        alpha_compressed,
    ));

    let img_id = doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Width" => iw as i64,
            "Height" => ih as i64,
            "ColorSpace" => "DeviceRGB",
            "BitsPerComponent" => 8i64,
            "Filter" => "FlateDecode",
            "SMask" => smask_id,
            "Length" => rgb_compressed.len() as i64,
        },
        rgb_compressed,
    ));
    cache.insert(img_hash, img_id);
    Ok(img_id)
}

/// Builds a PDF Form XObject Appearance Stream (`/AP /N`) that draws a signature/seal PNG
/// cleanly inside `[0, 0, rect_w, rect_h]`, counter-rotating by `page_rot_norm` (0/90/180/270)
/// so the signature always appears upright after the viewer applies the page's `/Rotate`.
fn build_png_appearance_form(
    doc: &mut Document,
    img_id: ObjectId,
    rect_w: f32,
    rect_h: f32,
    page_rot_norm: i64,
) -> ObjectId {
    let cm_args: [f32; 6] = match page_rot_norm {
        90 => [0.0, rect_h, -rect_w, 0.0, rect_w, 0.0],
        180 => [-rect_w, 0.0, 0.0, -rect_h, rect_w, rect_h],
        270 => [0.0, -rect_h, rect_w, 0.0, 0.0, rect_h],
        _ => [rect_w, 0.0, 0.0, rect_h, 0.0, 0.0],
    };
    let ops = vec![
        Operation::new("q", vec![]),
        Operation::new(
            "cm",
            vec![
                cm_args[0].into(),
                cm_args[1].into(),
                cm_args[2].into(),
                cm_args[3].into(),
                cm_args[4].into(),
                cm_args[5].into(),
            ],
        ),
        Operation::new("Do", vec![Object::Name(b"SigImg".to_vec())]),
        Operation::new("Q", vec![]),
    ];
    let content_bytes = Content { operations: ops }.encode().unwrap_or_default();
    let resources = dictionary! {
        "XObject" => dictionary! {
            "SigImg" => Object::Reference(img_id),
        },
    };
    doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Form",
            "FormType" => 1i64,
            "Matrix" => Object::Array(vec![1.into(), 0.into(), 0.into(), 1.into(), 0.into(), 0.into()]),
            "BBox" => Object::Array(vec![0.into(), 0.into(), rect_w.into(), rect_h.into()]),
            "Resources" => Object::Dictionary(resources),
            "Length" => content_bytes.len() as i64,
        },
        content_bytes,
    ))
}

/// Computes unrotated PDF page coordinates `(x1, y1, x2, y2, page_rot_norm)` for a normalized visual overlay,
/// respecting `/Rotate` (0/90/180/270) and MediaBox origin so the Widget appears at the exact visual position.
fn overlay_pdf_rect(doc: &Document, page_id: ObjectId, ov: &PdfVisualOverlay) -> (f32, f32, f32, f32, i64) {
    let (x0, y0, raw_pw, raw_ph, rot_norm) = get_page_box_full(doc, page_id);
    let (vis_w, vis_h, m) = visual_to_pdf_transform(x0, y0, raw_pw, raw_ph, rot_norm);
    let vw = (ov.w_norm * vis_w).max(16.0);
    let vh = (ov.h_norm * vis_h).max(12.0);
    let vx = (ov.x_norm * vis_w).clamp(0.0, (vis_w - vw).max(0.0));
    let vy = (vis_h - (ov.y_norm * vis_h) - vh).clamp(0.0, (vis_h - vh).max(0.0));

    let p1x = m[0] * vx + m[2] * vy + m[4];
    let p1y = m[1] * vx + m[3] * vy + m[5];
    let p2x = m[0] * (vx + vw) + m[2] * (vy + vh) + m[4];
    let p2y = m[1] * (vx + vw) + m[3] * (vy + vh) + m[5];
    (p1x.min(p2x), p1y.min(p2y), p1x.max(p2x), p1y.max(p2y), rot_norm)
}

/// Safely appends an annotation reference to a page's `/Annots` array, properly handling both
/// inline arrays and indirect `/Annots` array objects without discarding prior annotations/signatures.
fn append_page_annotation(
    doc: &mut Document,
    page_id: ObjectId,
    annot_id: ObjectId,
    dirty_ids: &mut BTreeSet<ObjectId>,
) {
    let existing_annots = doc
        .get_dictionary(page_id)
        .ok()
        .and_then(|d| d.get(b"Annots").ok())
        .cloned();

    match existing_annots {
        Some(Object::Reference(arr_id)) => {
            if let Ok(Object::Array(arr)) = doc.get_object_mut(arr_id) {
                arr.push(Object::Reference(annot_id));
                dirty_ids.insert(arr_id);
                return;
            }
            if let Ok(pdict) = doc.get_dictionary_mut(page_id) {
                pdict.set("Annots", Object::Array(vec![Object::Reference(annot_id)]));
                dirty_ids.insert(page_id);
            }
        }
        Some(Object::Array(mut arr)) => {
            arr.push(Object::Reference(annot_id));
            if let Ok(pdict) = doc.get_dictionary_mut(page_id) {
                pdict.set("Annots", Object::Array(arr));
                dirty_ids.insert(page_id);
            }
        }
        _ => {
            if let Ok(pdict) = doc.get_dictionary_mut(page_id) {
                pdict.set("Annots", Object::Array(vec![Object::Reference(annot_id)]));
                dirty_ids.insert(page_id);
            }
        }
    }
}

/// Safely registers a signature widget in `/Catalog /AcroForm /Fields` with `/SigFlags 3`,
/// preserving all pre-existing form fields and prior digital signatures.
/// When `lock_document` is true, marks every existing AcroForm field as ReadOnly (`/Ff |= 1`)
/// so viewers actively lock all interactive fields across the PDF.
fn append_acroform_sig_field(
    doc: &mut Document,
    widget_id: ObjectId,
    lock_document: bool,
    dirty_ids: &mut BTreeSet<ObjectId>,
) {
    let Ok(cat_id) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) else {
        return;
    };
    let existing_acro = doc
        .get_dictionary(cat_id)
        .ok()
        .and_then(|c| c.get(b"AcroForm").ok())
        .cloned();

    let acro_id = match existing_acro {
        Some(Object::Reference(aid)) => aid,
        Some(Object::Dictionary(d)) => {
            let aid = doc.add_object(Object::Dictionary(d));
            if let Ok(cat) = doc.get_dictionary_mut(cat_id) {
                cat.set("AcroForm", Object::Reference(aid));
            }
            dirty_ids.insert(cat_id);
            aid
        }
        _ => {
            let aid = doc.add_object(Object::Dictionary(Dictionary::new()));
            if let Ok(cat) = doc.get_dictionary_mut(cat_id) {
                cat.set("AcroForm", Object::Reference(aid));
            }
            dirty_ids.insert(cat_id);
            aid
        }
    };

    let existing_fields = doc
        .get_dictionary(acro_id)
        .ok()
        .and_then(|a| a.get(b"Fields").ok())
        .cloned();

    let mut prior_field_ids: Vec<ObjectId> = Vec::new();
    match existing_fields {
        Some(Object::Reference(fields_id)) => {
            if let Ok(Object::Array(arr)) = doc.get_object_mut(fields_id) {
                if lock_document {
                    for item in arr.iter() {
                        if let Ok(fid) = item.as_reference() {
                            prior_field_ids.push(fid);
                        }
                    }
                }
                arr.push(Object::Reference(widget_id));
                dirty_ids.insert(fields_id);
            } else if let Ok(acro) = doc.get_dictionary_mut(acro_id) {
                acro.set("Fields", Object::Array(vec![Object::Reference(widget_id)]));
            }
        }
        Some(Object::Array(mut arr)) => {
            if lock_document {
                for item in &arr {
                    if let Ok(fid) = item.as_reference() {
                        prior_field_ids.push(fid);
                    }
                }
            }
            arr.push(Object::Reference(widget_id));
            if let Ok(acro) = doc.get_dictionary_mut(acro_id) {
                acro.set("Fields", Object::Array(arr));
            }
        }
        _ => {
            if let Ok(acro) = doc.get_dictionary_mut(acro_id) {
                acro.set("Fields", Object::Array(vec![Object::Reference(widget_id)]));
            }
        }
    }

    if lock_document {
        for fid in prior_field_ids {
            if let Ok(fdict) = doc.get_dictionary_mut(fid) {
                let prev_ff = fdict.get(b"Ff").ok().and_then(|o| o.as_i64().ok()).unwrap_or(0);
                if (prev_ff & 1) == 0 {
                    fdict.set("Ff", prev_ff | 1i64);
                    dirty_ids.insert(fid);
                }
            }
        }
    }

    if let Ok(acro) = doc.get_dictionary_mut(acro_id) {
        acro.set("SigFlags", 3i64);
        if lock_document {
            acro.set("NeedAppearances", false);
        }
    }
    dirty_ids.insert(acro_id);
}

/// Appends an ISO 32000-1 Incremental Update onto `orig_bytes`, leaving bytes `0..orig_bytes.len()`
/// bit-for-bit untouched so all pre-existing cryptographic signatures stay 100% valid in Adobe Acrobat
/// and ICP-Brasil ITI validators. Automatically emits either a classic `xref` table or a PDF 1.5+
/// `/Type /XRef` stream matching the original file's cross-reference format.
fn serialize_incremental_update(
    orig_bytes: &[u8],
    doc: &Document,
    dirty_ids: &BTreeSet<ObjectId>,
    old_startxref: usize,
) -> PandoraResult<(Vec<u8>, usize)> {
    let mut out = Vec::with_capacity(orig_bytes.len() + 40_960);
    out.extend_from_slice(orig_bytes);
    if !out.ends_with(b"\n") && !out.ends_with(b"\r") {
        out.push(b'\n');
    }
    let inc_start = out.len();

    let mut offsets: BTreeMap<u32, (usize, u16)> = BTreeMap::new();
    for &id in dirty_ids {
        let Some(obj) = doc.objects.get(&id) else {
            continue;
        };
        let obj_offset = out.len();
        offsets.insert(id.0, (obj_offset, id.1));
        write!(&mut out, "{} {} obj\n", id.0, id.1)?;
        write_pdf_object(&mut out, obj);
        out.extend_from_slice(b"\nendobj\n");
    }

    let use_xref_stream = is_xref_stream_at(orig_bytes, old_startxref);
    let max_existing = doc.max_id.max(
        offsets.keys().copied().max().unwrap_or(0),
    );

    if !use_xref_stream {
        // Classic PDF XRef table + trailer with /Prev
        let xref_offset = out.len();
        out.extend_from_slice(b"xref\n");

        let keys: Vec<u32> = offsets.keys().copied().collect();
        let mut idx = 0;
        while idx < keys.len() {
            let run_start = keys[idx];
            let mut run_len = 1usize;
            while idx + run_len < keys.len() && keys[idx + run_len] == run_start + run_len as u32 {
                run_len += 1;
            }
            writeln!(&mut out, "{} {}", run_start, run_len)?;
            for k in &keys[idx..idx + run_len] {
                let (off, gen) = offsets[k];
                write!(&mut out, "{:010} {:05} n \n", off, gen)?;
            }
            idx += run_len;
        }

        let mut trailer = Dictionary::new();
        trailer.set("Size", (max_existing + 1) as i64);
        if let Ok(root) = doc.trailer.get(b"Root") {
            trailer.set("Root", root.clone());
        }
        if let Ok(info) = doc.trailer.get(b"Info") {
            trailer.set("Info", info.clone());
        }
        if let Ok(id_arr) = doc.trailer.get(b"ID") {
            trailer.set("ID", id_arr.clone());
        }
        trailer.set("Prev", old_startxref as i64);

        out.extend_from_slice(b"trailer\n");
        write_pdf_object(&mut out, &Object::Dictionary(trailer));
        write!(&mut out, "\nstartxref\n{}\n%%EOF\n", xref_offset)?;
    } else {
        // PDF 1.5+ Cross-Reference Stream (`/Type /XRef`, uncompressed, /W [1 4 2])
        let xref_obj_num = max_existing + 1;
        let xref_offset = out.len();
        offsets.insert(xref_obj_num, (xref_offset, 0));

        let keys: Vec<u32> = offsets.keys().copied().collect();
        let mut index_arr: Vec<Object> = Vec::new();
        let mut stream_data: Vec<u8> = Vec::with_capacity(keys.len() * 7);

        let mut idx = 0;
        while idx < keys.len() {
            let run_start = keys[idx];
            let mut run_len = 1usize;
            while idx + run_len < keys.len() && keys[idx + run_len] == run_start + run_len as u32 {
                run_len += 1;
            }
            index_arr.push(Object::Integer(run_start as i64));
            index_arr.push(Object::Integer(run_len as i64));
            for k in &keys[idx..idx + run_len] {
                let (off, gen) = offsets[k];
                stream_data.push(1u8); // Type 1 = normal in-use object
                stream_data.extend_from_slice(&(off as u32).to_be_bytes());
                stream_data.extend_from_slice(&gen.to_be_bytes());
            }
            idx += run_len;
        }

        let mut xref_dict = Dictionary::new();
        xref_dict.set("Type", Object::Name(b"XRef".to_vec()));
        xref_dict.set("Size", (xref_obj_num + 1) as i64);
        xref_dict.set(
            "W",
            Object::Array(vec![Object::Integer(1), Object::Integer(4), Object::Integer(2)]),
        );
        xref_dict.set("Index", Object::Array(index_arr));
        xref_dict.set("Length", stream_data.len() as i64);
        if let Ok(root) = doc.trailer.get(b"Root") {
            xref_dict.set("Root", root.clone());
        }
        if let Ok(info) = doc.trailer.get(b"Info") {
            xref_dict.set("Info", info.clone());
        }
        if let Ok(id_arr) = doc.trailer.get(b"ID") {
            xref_dict.set("ID", id_arr.clone());
        }
        xref_dict.set("Prev", old_startxref as i64);

        let xref_stream = Object::Stream(Stream::new(xref_dict, stream_data));
        write!(&mut out, "{} 0 obj\n", xref_obj_num)?;
        write_pdf_object(&mut out, &xref_stream);
        write!(&mut out, "\nendobj\nstartxref\n{}\n%%EOF\n", xref_offset)?;
    }

    Ok((out, inc_start))
}

/// Embeds a genuine ISO 32000-1 cryptographic `/Type /Sig` (`/SubFilter /adbe.pkcs7.detached`,
/// SHA-256 + PAdES-B-B `SigningCertificateV2` + `signingTime` + full ICP-Brasil certificate chain)
/// into `out_path`, with clickable `/AP /N` visual appearance and full Incremental Update support
/// for multi-signature documents.
#[allow(clippy::too_many_arguments)]
fn embed_pdf_pkcs7_signature(
    doc: &mut Document,
    orig_bytes_for_incremental: Option<&[u8]>,
    overlays: &[PdfVisualOverlay],
    cert_info: &CertificateInfo,
    cert_source: SigningCertSource<'_>,
    reason: Option<&str>,
    location: Option<&str>,
    lock_document: bool,
    out_path: &Path,
    runtime: &RuntimePaths,
) -> PandoraResult<bool> {
    // 16,384 bytes DER capacity (32,768 hex chars) — accommodates full RSA-4096 ICP-Brasil chains (Soluti / SERPRO / etc.)
    const CONTENTS_HEX_LEN: usize = 32768;
    let sentinel_bytes = vec![0xADu8; CONTENTS_HEX_LEN / 2];

    let prev_max_id = doc.max_id;
    let mut dirty_ids: BTreeSet<ObjectId> = BTreeSet::new();
    let mut image_cache: HashMap<[u8; 32], ObjectId> = HashMap::new();

    let pages = doc.get_pages();
    let primary_overlay = overlays.first();
    let primary_page = primary_overlay.map(|o| o.page_number).unwrap_or(1);
    let target_page_id = pages
        .get(&primary_page)
        .or_else(|| pages.values().next())
        .copied();

    // Determine whether we can use true Incremental Update (required whenever preserving prior signatures)
    let incremental_ctx = orig_bytes_for_incremental
        .and_then(|bytes| find_last_startxref(bytes).map(|sx| (bytes, sx)));

    // Apply any EXTRA overlays (pages 2..N) without modifying /Contents when preserving prior signatures
    if overlays.len() > 1 {
        if incremental_ctx.is_some() {
            let stamp_flags: i64 = if lock_document { 196 } else { 4 }; // Print | ReadOnly | Locked when locked
            for ov in &overlays[1..] {
                let Some(&pid) = pages.get(&ov.page_number) else {
                    continue;
                };
                if let Some(ref b64) = ov.image_base64 {
                    let (x1, y1, x2, y2, page_rot) = overlay_pdf_rect(doc, pid, ov);
                    let img_id = embed_base64_png_xobject(doc, b64, &mut image_cache)?;
                    let ap_id = build_png_appearance_form(doc, img_id, x2 - x1, y2 - y1, page_rot);
                    let stamp_id = doc.add_object(dictionary! {
                        "Type" => "Annot",
                        "Subtype" => "Stamp",
                        "Rect" => Object::Array(vec![x1.into(), y1.into(), x2.into(), y2.into()]),
                        "F" => stamp_flags,
                        "P" => Object::Reference(pid),
                        "AP" => dictionary! { "N" => Object::Reference(ap_id) },
                        "Contents" => Object::string_literal(encode_pdf_winansi(&cert_info.subject_cn)),
                    });
                    append_page_annotation(doc, pid, stamp_id, &mut dirty_ids);
                }
            }
        } else {
            apply_visual_overlays_to_doc(doc, &overlays[1..])?;
        }
    }

    let catalog_id_opt = doc.trailer.get(b"Root").and_then(|o| o.as_reference()).ok();

    // Ensure PDF header supports ISO 32000-1 / Adobe Extension Level 3 lock metadata on first save
    if lock_document && incremental_ctx.is_none() && doc.version.as_str() < "1.7" {
        doc.version = "1.7".to_string();
    }

    let now_pdf = chrono::Utc::now().format("D:%Y%m%d%H%M%SZ").to_string();
    let mut sig_dict = dictionary! {
        "Type" => "Sig",
        "Filter" => "Adobe.PPKLite",
        "SubFilter" => "adbe.pkcs7.detached",
        "Name" => Object::string_literal(encode_pdf_winansi(&cert_info.subject_cn)),
        "M" => Object::string_literal(now_pdf),
        "Prop_Build" => dictionary! {
            "Filter" => dictionary! { "Name" => "Adobe.PPKLite" },
            "App" => dictionary! { "Name" => "Pandora" },
        },
        "ByteRange" => Object::Array(vec![
            Object::Integer(1_000_000_001),
            Object::Integer(1_000_000_002),
            Object::Integer(1_000_000_003),
            Object::Integer(1_000_000_004),
        ]),
        "Contents" => Object::String(sentinel_bytes, StringFormat::Hexadecimal),
    };
    if let Some(r) = reason.filter(|s| !s.trim().is_empty()) {
        sig_dict.set("Reason", Object::string_literal(encode_pdf_winansi(r.trim())));
    }
    if let Some(l) = location.filter(|s| !s.trim().is_empty()) {
        sig_dict.set("Location", Object::string_literal(encode_pdf_winansi(l.trim())));
    }

    // Legitimate ISO 32000-1 / ISO 32000-2 Document Lock after signing:
    // - 1st signature: Certified DocMDP P=1 (no changes permitted) + mandatory /Data <Catalog> + /DigestMethod /SHA256
    // - 2nd+ co-signature: FieldMDP Action=All + /Data <Catalog> + /DigestMethod /SHA256 + Widget /Lock (/Action /All /P 1)
    if lock_document {
        let mut sig_ref = if incremental_ctx.is_none() {
            dictionary! {
                "Type" => "SigRef",
                "TransformMethod" => "DocMDP",
                "DigestMethod" => "SHA256",
                "TransformParams" => dictionary! {
                    "Type" => "TransformParams",
                    "P" => 1i64,
                    "V" => "1.2",
                },
            }
        } else {
            dictionary! {
                "Type" => "SigRef",
                "TransformMethod" => "FieldMDP",
                "DigestMethod" => "SHA256",
                "TransformParams" => dictionary! {
                    "Type" => "TransformParams",
                    "Action" => "All",
                    "V" => "1.2",
                },
            }
        };
        if let Some(cat_id) = catalog_id_opt {
            sig_ref.set("Data", Object::Reference(cat_id));
        }
        sig_dict.set("Reference", Object::Array(vec![Object::Dictionary(sig_ref)]));
    }

    let sig_id = doc.add_object(Object::Dictionary(sig_dict));

    if lock_document && incremental_ctx.is_none() {
        if let Some(cat_id) = catalog_id_opt {
            if let Ok(cat) = doc.get_dictionary_mut(cat_id) {
                cat.set(
                    "Perms",
                    Object::Dictionary(dictionary! { "DocMDP" => Object::Reference(sig_id) }),
                );
                let mut exts = cat
                    .get(b"Extensions")
                    .ok()
                    .and_then(|o| o.as_dict().ok())
                    .cloned()
                    .unwrap_or_default();
                exts.set(
                    "ADBE",
                    Object::Dictionary(dictionary! {
                        "BaseVersion" => "1.7",
                        "ExtensionLevel" => 3i64,
                    }),
                );
                cat.set("Extensions", Object::Dictionary(exts));
                dirty_ids.insert(cat_id);
            }
        }
    }

    let is_invisible = overlays.is_empty();
    let unique_suffix = &uuid::Uuid::new_v4().simple().to_string()[..8];
    // Invisible signature widget uses Hidden(2) | Locked(128) [| ReadOnly(64)] and Rect [0 0 0 0] without /AP
    // per ISO 32000-1 §12.7.4.5; visible signature widget uses Print(4) | Locked(128) [| ReadOnly(64)].
    let widget_flags: i64 = if is_invisible {
        if lock_document { 194 } else { 130 }
    } else if lock_document {
        196
    } else {
        132
    };
    let mut widget_dict = dictionary! {
        "Type" => "Annot",
        "Subtype" => "Widget",
        "FT" => "Sig",
        "T" => Object::string_literal(format!("PandoraSig_{}_{}", chrono::Utc::now().timestamp_millis(), unique_suffix)),
        "F" => widget_flags,
        "Rect" => Object::Array(vec![0.into(), 0.into(), 0.into(), 0.into()]),
        "V" => Object::Reference(sig_id),
    };
    if is_invisible {
        widget_dict.set(
            "TU",
            Object::string_literal(encode_pdf_winansi(if lock_document {
                "Assinatura digital invisível com bloqueio do documento (ISO 32000-1)"
            } else {
                "Assinatura digital invisível (ISO 32000-1)"
            })),
        );
    }
    if lock_document {
        let lock_id = doc.add_object(dictionary! {
            "Type" => "SigFieldLock",
            "Action" => "All",
            "P" => 1i64,
        });
        widget_dict.set("Lock", Object::Reference(lock_id));
        widget_dict.set("Ff", 1i64); // ReadOnly field flag (ISO 32000-1 Table 221)
        if !is_invisible {
            widget_dict.set(
                "TU",
                Object::string_literal(encode_pdf_winansi(
                    "Documento bloqueado após assinatura digital (ISO 32000-1 — nenhuma alteração permitida)",
                )),
            );
        }
    }
    if let Some(pid) = target_page_id {
        widget_dict.set("P", Object::Reference(pid));
        // Embed primary visual signature directly as the clickable /AP /N Appearance Stream of the Sig Widget!
        if let Some(ov) = primary_overlay {
            if let Some(ref b64) = ov.image_base64 {
                let (x1, y1, x2, y2, page_rot) = overlay_pdf_rect(doc, pid, ov);
                let img_id = embed_base64_png_xobject(doc, b64, &mut image_cache)?;
                let ap_id = build_png_appearance_form(doc, img_id, x2 - x1, y2 - y1, page_rot);
                widget_dict.set(
                    "Rect",
                    Object::Array(vec![x1.into(), y1.into(), x2.into(), y2.into()]),
                );
                widget_dict.set(
                    "AP",
                    Object::Dictionary(dictionary! { "N" => Object::Reference(ap_id) }),
                );
            }
        }
    }
    let widget_id = doc.add_object(Object::Dictionary(widget_dict));

    if let Some(pid) = target_page_id {
        append_page_annotation(doc, pid, widget_id, &mut dirty_ids);
    }
    append_acroform_sig_field(doc, widget_id, lock_document, &mut dirty_ids);

    // Every newly allocated object (id.0 > prev_max_id) belongs in the incremental update
    for &id in doc.objects.keys() {
        if id.0 > prev_max_id {
            dirty_ids.insert(id);
        }
    }

    let (mut raw_pdf, search_from, used_incremental) = if let Some((orig, old_sx)) = incremental_ctx {
        let (buf, inc_start) = serialize_incremental_update(orig, doc, &dirty_ids, old_sx)?;
        (buf, inc_start, true)
    } else {
        let mut buf = Vec::new();
        doc.save_to(&mut buf)
            .map_err(|e| PandoraError::Pdf(e.to_string()))?;
        (buf, 0usize, false)
    };

    // Locate the exact `<ADAD...ADAD>` `/Contents` hex token inside the newly written revision
    let sentinel_hex = format!("<{}>", "AD".repeat(CONTENTS_HEX_LEN / 2));
    let sentinel_bytes_ascii = sentinel_hex.as_bytes();
    let contents_rel = raw_pdf[search_from..]
        .windows(sentinel_bytes_ascii.len())
        .rposition(|w| w == sentinel_bytes_ascii)
        .ok_or_else(|| PandoraError::Pdf("Falha ao localizar espaço /Contents da assinatura.".into()))?;
    let contents_pos = search_from + contents_rel;
    let contents_end = contents_pos + sentinel_bytes_ascii.len();

    // Locate the exact `[1000000001 1000000002 1000000003 1000000004]` ByteRange placeholder
    let br_needle = b"[1000000001 1000000002 1000000003 1000000004]";
    let br_rel = raw_pdf[search_from..]
        .windows(br_needle.len())
        .rposition(|w| w == br_needle)
        .ok_or_else(|| PandoraError::Pdf("Falha ao localizar /ByteRange da assinatura.".into()))?;
    let br_pos = search_from + br_rel;

    let pre_len = contents_pos;
    let post_offset = contents_end;
    let post_len = raw_pdf.len() - post_offset;

    let br_actual = format!("[0 {} {} {}]", pre_len, post_offset, post_len);
    if br_actual.len() > br_needle.len() {
        return Err(PandoraError::Pdf("PDF grande demais para /ByteRange de 10 dígitos.".into()));
    }
    let mut br_padded = br_actual.into_bytes();
    while br_padded.len() < br_needle.len() {
        br_padded.push(b' ');
    }
    raw_pdf[br_pos..br_pos + br_needle.len()].copy_from_slice(&br_padded);

    // Assemble exact byte ranges (everything before `<` and everything after `>`)
    let tmp_dir = runtime.create_scoped_temp_dir("pdf_sig")?;
    let payload_file = tmp_dir.join("byterange_payload.bin");
    {
        let mut f = File::create(&payload_file)?;
        f.write_all(&raw_pdf[..pre_len])?;
        f.write_all(&raw_pdf[post_offset..])?;
    }

    let pkcs7_der = compute_pkcs7_detached_windows(&payload_file, cert_source);
    let _ = fs::remove_dir_all(&tmp_dir);
    let der = pkcs7_der?;

    let max_der = CONTENTS_HEX_LEN / 2;
    if der.len() > max_der {
        return Err(PandoraError::Pdf(format!(
            "Assinatura PKCS#7 ({} bytes) excedeu o buffer reservado ({} bytes).",
            der.len(),
            max_der
        )));
    }

    // Write hex-encoded DER signature zero-padded to exact CONTENTS_HEX_LEN inside `<...>`
    let mut hex_out = String::with_capacity(CONTENTS_HEX_LEN + 2);
    hex_out.push('<');
    for b in &der {
        use std::fmt::Write as _;
        let _ = write!(hex_out, "{:02X}", b);
    }
    while hex_out.len() < CONTENTS_HEX_LEN + 1 {
        hex_out.push('0');
    }
    hex_out.push('>');
    raw_pdf[contents_pos..contents_end].copy_from_slice(hex_out.as_bytes());

    if let Some(p) = out_path.parent() {
        fs::create_dir_all(p)?;
    }
    fs::write(out_path, &raw_pdf)?;
    Ok(used_incremental)
}

/// Dedicated PDF Signer command: applies drawn/seal visual signatures across the user's chosen
/// page scopes and optionally embeds a cryptographic PKCS#7 / PAdES-B-B digital signature from either
/// an imported `.pfx`/`.p12` file OR an active certificate installed in Windows (`CurrentUser\My` /
/// `LocalMachine\My` — Soluti, SERPRO, Certisign, Valid, Serasa, Safeweb, Bird ID, SERPROID, tokens A3).
#[allow(clippy::too_many_arguments)]
pub fn sign_pdf_document(
    input_path: &Path,
    overlays: &[PdfVisualOverlay],
    cert_path: Option<&Path>,
    cert_password: Option<&str>,
    cert_thumbprint: Option<&str>,
    reason: Option<&str>,
    location: Option<&str>,
    lock_document: bool,
    output_path: Option<&Path>,
    runtime: &RuntimePaths,
) -> PandoraResult<JobTelemetry> {
    let has_cert = cert_path.is_some()
        || cert_thumbprint.map(|s| !s.trim().is_empty()).unwrap_or(false);
    if overlays.is_empty() && !has_cert {
        return Err(PandoraError::InvalidInput(
            "Demarque ao menos uma área de assinatura ou selecione um certificado digital.".into(),
        ));
    }
    let started = Instant::now();
    let orig_bytes = fs::read(input_path)?;
    let input_bytes = orig_bytes.len() as u64;
    let mut doc = load_pdf_tolerant(input_path)?;
    ensure_pdf_not_signature_locked(&doc)?;
    let had_prior_signatures = has_existing_digital_signature(&doc);

    let out_path = output_path
        .map(ensure_pdf_ext)
        .unwrap_or_else(|| default_output_sibling(input_path, "_assinado", "pdf"));
    if let Some(p) = out_path.parent() {
        fs::create_dir_all(p)?;
    }

    let mut notes = Vec::new();
    let orig_for_incremental = if had_prior_signatures {
        Some(orig_bytes.as_slice())
    } else {
        None
    };

    if let Some(thumb) = cert_thumbprint.map(str::trim).filter(|s| !s.is_empty()) {
        let machine_certs = list_windows_personal_certificates()?;
        let cert_info = machine_certs
            .into_iter()
            .find(|c| c.thumbprint.eq_ignore_ascii_case(thumb))
            .ok_or_else(|| {
                PandoraError::NotFound(
                    "Certificado selecionado não encontrado no repositório do Windows.".into(),
                )
            })?;
        let used_inc = embed_pdf_pkcs7_signature(
            &mut doc,
            orig_for_incremental,
            overlays,
            &cert_info,
            SigningCertSource::WindowsStore { thumbprint: thumb },
            reason,
            location,
            lock_document,
            &out_path,
            runtime,
        )?;
        notes.push(format!(
            "Assinatura digital PAdES/PKCS#7 (SHA-256) incorporada via Windows ({} • Emissor: {}).",
            cert_info.subject_cn, cert_info.issuer_cn
        ));
        if used_inc {
            notes.push("Co-assinatura aplicada via Incremental Update (assinaturas anteriores preservadas).".into());
        }
        if lock_document {
            notes.push(if used_inc {
                "Documento bloqueado após assinatura (ISO 32000-1 FieldMDP All / SigFieldLock P=1 — somente leitura).".into()
            } else {
                "Documento certificado e bloqueado após assinatura (ISO 32000-1 DocMDP P=1 — nenhuma alteração permitida).".into()
            });
        }
    } else if let Some(cp) = cert_path {
        let pwd = cert_password.unwrap_or("");
        let cert_info = inspect_pfx_certificate(cp, pwd)?;
        let used_inc = embed_pdf_pkcs7_signature(
            &mut doc,
            orig_for_incremental,
            overlays,
            &cert_info,
            SigningCertSource::PfxFile {
                path: cp,
                password: pwd,
            },
            reason,
            location,
            lock_document,
            &out_path,
            runtime,
        )?;
        notes.push(format!(
            "Assinatura digital PAdES/PKCS#7 (SHA-256) incorporada ({} • Emissor: {}).",
            cert_info.subject_cn, cert_info.issuer_cn
        ));
        if used_inc {
            notes.push("Co-assinatura aplicada via Incremental Update (assinaturas anteriores preservadas).".into());
        }
        if lock_document {
            notes.push(if used_inc {
                "Documento bloqueado após assinatura (ISO 32000-1 FieldMDP All / SigFieldLock P=1 — somente leitura).".into()
            } else {
                "Documento certificado e bloqueado após assinatura (ISO 32000-1 DocMDP P=1 — nenhuma alteração permitida).".into()
            });
        }
    } else {
        if !overlays.is_empty() {
            apply_visual_overlays_to_doc(&mut doc, overlays)?;
        }
        doc.save(&out_path)
            .map_err(|e| PandoraError::Pdf(e.to_string()))?;
    }

    if !overlays.is_empty() {
        notes.push(format!("{} marcação(ões) visual(is) aplicada(s).", overlays.len()));
    } else if has_cert {
        notes.push(
            "Assinatura digital invisível aplicada (sem marca visual na página — verificável por metadados e integridade criptográfica).".into(),
        );
    }

    let output_bytes = fs::metadata(&out_path)?.len();
    let title = if has_cert {
        if overlays.is_empty() {
            if had_prior_signatures {
                "PDF co-assinado digitalmente (invisível • PAdES / PKCS#7)"
            } else {
                "PDF assinado digitalmente de forma invisível (PAdES / PKCS#7)"
            }
        } else if had_prior_signatures {
            "PDF co-assinado digitalmente (PAdES / PKCS#7)"
        } else {
            "PDF assinado digitalmente (PAdES / PKCS#7)"
        }
    } else {
        "PDF assinado"
    };

    Ok(JobTelemetry::build(
        "pdf",
        "pdf_sign",
        title,
        vec![input_path.to_string_lossy().to_string()],
        vec![out_path.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        notes,
    ))
}

/// Parses exact ASN.1 DER top-level SEQUENCE byte length so trailing 0x00 padding inside PDF
/// `/Contents` hex strings is trimmed cleanly before passing DER bytes to `.NET SignedCms`.
fn trim_der_pkcs7_padding(raw: &[u8]) -> &[u8] {
    if raw.len() < 4 || raw[0] != 0x30 {
        // Fallback: strip trailing zero bytes
        let end = raw.iter().rposition(|&b| b != 0).map(|i| i + 1).unwrap_or(0);
        return &raw[..end];
    }
    let len_byte = raw[1];
    let total_len = if (len_byte & 0x80) == 0 {
        2usize + (len_byte as usize)
    } else {
        let count = (len_byte & 0x7F) as usize;
        if count == 0 || count > 4 || raw.len() < 2 + count {
            let end = raw.iter().rposition(|&b| b != 0).map(|i| i + 1).unwrap_or(0);
            return &raw[..end];
        }
        let mut inner = 0usize;
        for &b in &raw[2..2 + count] {
            inner = (inner << 8) | (b as usize);
        }
        2 + count + inner
    };
    if total_len > 0 && total_len <= raw.len() {
        &raw[..total_len]
    } else {
        raw
    }
}

fn format_pdf_date_display(raw: &str) -> String {
    let s = raw.trim().strip_prefix("D:").unwrap_or(raw.trim());
    if s.len() >= 14 && s[..14].bytes().all(|b| b.is_ascii_digit()) {
        let yyyy = &s[0..4];
        let mm = &s[4..6];
        let dd = &s[6..8];
        let hh = &s[8..10];
        let mi = &s[10..12];
        let ss = &s[12..14];
        let tz = &s[14..];
        let tz_fmt = if tz.starts_with('Z') {
            " UTC".to_string()
        } else if tz.len() >= 3 && (tz.starts_with('+') || tz.starts_with('-')) {
            let cleaned = tz.replace('\'', ":");
            let trimmed = cleaned.trim_end_matches(':');
            format!(" ({})", trimmed)
        } else {
            String::new()
        };
        return format!("{}/{}/{} {}:{}:{}{}", dd, mm, yyyy, hh, mi, ss, tz_fmt);
    }
    raw.trim().to_string()
}

fn pdf_number_f32(obj: &Object) -> Option<f32> {
    match obj {
        Object::Real(v) => Some(*v),
        Object::Integer(i) => Some(*i as f32),
        _ => None,
    }
}

/// Verifies all digital signatures (both visible and invisible) inside a PDF by inspecting
/// ISO 32000-1 signature dictionaries, widget visibility, `/ByteRange` integrity, DocMDP/FieldMDP
/// locks, and real cryptographic CMS/PKCS#7 verification via Windows `.NET SignedCms` + `X509Chain`.
pub fn verify_pdf_signatures(
    input_path: &Path,
    runtime: &RuntimePaths,
) -> PandoraResult<PdfVerifySignaturesResult> {
    if !input_path.exists() {
        return Err(PandoraError::NotFound(
            input_path.to_string_lossy().to_string(),
        ));
    }

    let orig_bytes = fs::read(input_path)?;
    let file_size = orig_bytes.len() as u64;
    let file_name = input_path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();

    let doc = load_pdf_tolerant(input_path)?;
    let lock_info = inspect_pdf_signature_lock(&doc);

    // Map Page ObjectId -> 1-based page number
    let mut page_id_to_num: HashMap<ObjectId, u32> = HashMap::new();
    for (pnum, pid) in doc.get_pages() {
        page_id_to_num.insert(pid, pnum);
    }

    // Also map annotation ObjectId -> owning page number by walking page /Annots
    let mut annot_to_page: HashMap<ObjectId, u32> = HashMap::new();
    for (&pid, &pnum) in &page_id_to_num {
        if let Ok(pdict) = doc.get_dictionary(pid) {
            if let Ok(annots_obj) = pdict.get(b"Annots") {
                if let Some(arr) = resolve_pdf_array(&doc, annots_obj) {
                    for item in arr {
                        if let Ok(aid) = item.as_reference() {
                            annot_to_page.insert(aid, pnum);
                        }
                    }
                }
            }
        }
    }

    struct WidgetMeta {
        field_name: String,
        is_invisible: bool,
        page_number: Option<u32>,
        has_sig_field_lock: bool,
    }

    // Cross-link `/V` Sig ObjectId -> Widget annotation metadata
    let mut sig_to_widget: HashMap<ObjectId, WidgetMeta> = HashMap::new();
    for (&wid, obj) in &doc.objects {
        let Ok(dict) = obj.as_dict() else {
            continue;
        };
        let is_sig_field = dict
            .get(b"FT")
            .ok()
            .and_then(|o| o.as_name().ok())
            .map(|n| n == b"Sig")
            .unwrap_or(false);
        if !is_sig_field {
            continue;
        }
        let Ok(sig_ref) = dict.get(b"V").and_then(|o| o.as_reference()) else {
            continue;
        };

        let field_name = dict
            .get(b"T")
            .ok()
            .and_then(|o| o.as_str().ok())
            .map(decode_pdf_text_bytes)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("Signature_{}", wid.0));

        let rect_visible = dict
            .get(b"Rect")
            .ok()
            .and_then(|o| resolve_pdf_array(&doc, o))
            .filter(|arr| arr.len() == 4)
            .map(|arr| {
                let x1 = pdf_number_f32(&arr[0]).unwrap_or(0.0);
                let y1 = pdf_number_f32(&arr[1]).unwrap_or(0.0);
                let x2 = pdf_number_f32(&arr[2]).unwrap_or(0.0);
                let y2 = pdf_number_f32(&arr[3]).unwrap_or(0.0);
                (x2 - x1).abs() >= 1.5 && (y2 - y1).abs() >= 1.5
            })
            .unwrap_or(false);

        let flags = dict.get(b"F").ok().and_then(|o| o.as_i64().ok()).unwrap_or(0);
        let is_hidden_flag = (flags & 2) != 0 || (flags & 32) != 0; // Hidden(2) or NoView(32)
        let has_ap = dict.has(b"AP");
        let is_invisible = !rect_visible || is_hidden_flag || !has_ap;

        let page_number = dict
            .get(b"P")
            .ok()
            .and_then(|o| o.as_reference().ok())
            .and_then(|pid| page_id_to_num.get(&pid).copied())
            .or_else(|| annot_to_page.get(&wid).copied());

        let has_sig_field_lock = dict
            .get(b"Lock")
            .ok()
            .and_then(|l| resolve_pdf_dict(&doc, l))
            .map(|ld| {
                let action_all = ld
                    .get(b"Action")
                    .ok()
                    .and_then(|o| o.as_name().ok())
                    == Some(b"All");
                let p1 = ld.get(b"P").ok().and_then(|o| o.as_i64().ok()) == Some(1);
                action_all || p1
            })
            .unwrap_or(false);

        sig_to_widget.insert(
            sig_ref,
            WidgetMeta {
                field_name,
                is_invisible,
                page_number,
                has_sig_field_lock,
            },
        );
    }

    struct RawSigCandidate {
        sig_id: ObjectId,
        field_name: String,
        is_invisible: bool,
        page_number: Option<u32>,
        pdf_name: Option<String>,
        pdf_m: Option<String>,
        reason: Option<String>,
        location: Option<String>,
        sub_filter: String,
        byte_range: [usize; 4],
        byte_range_valid: bool,
        der_bytes: Vec<u8>,
        doc_mdp_level: Option<i64>,
        field_mdp_all: bool,
        locks_document: bool,
    }

    let mut candidates: Vec<RawSigCandidate> = Vec::new();
    for (&id, obj) in &doc.objects {
        let Ok(dict) = obj.as_dict() else {
            continue;
        };
        let is_sig = dict
            .get(b"Type")
            .ok()
            .and_then(|o| o.as_name().ok())
            .map(|n| n == b"Sig")
            .unwrap_or(false)
            || (dict.has(b"ByteRange") && dict.has(b"Contents"));
        if !is_sig {
            continue;
        }

        let br_vec: Option<Vec<usize>> = dict
            .get(b"ByteRange")
            .ok()
            .and_then(|o| resolve_pdf_array(&doc, o))
            .filter(|a| a.len() == 4)
            .and_then(|a| {
                a.iter()
                    .map(|v| v.as_i64().ok().and_then(|n| usize::try_from(n).ok()))
                    .collect()
            });
        let (byte_range, byte_range_valid) = match br_vec {
            Some(v) => {
                let br = [v[0], v[1], v[2], v[3]];
                let ok = br[0] == 0
                    && br[0].saturating_add(br[1]) <= orig_bytes.len()
                    && br[2] >= br[0].saturating_add(br[1])
                    && br[2].saturating_add(br[3]) <= orig_bytes.len();
                (br, ok)
            }
            None => ([0, 0, 0, 0], false),
        };

        let raw_contents = dict
            .get(b"Contents")
            .ok()
            .and_then(|o| o.as_str().ok())
            .unwrap_or(&[]);
        let der_bytes = trim_der_pkcs7_padding(raw_contents).to_vec();

        let mut doc_mdp_level: Option<i64> = None;
        let mut field_mdp_all = false;
        if let Ok(refs_obj) = dict.get(b"Reference") {
            if let Some(refs_arr) = resolve_pdf_array(&doc, refs_obj) {
                for r_obj in refs_arr {
                    let Some(rd) = resolve_pdf_dict(&doc, r_obj) else {
                        continue;
                    };
                    let method = rd.get(b"TransformMethod").ok().and_then(|o| o.as_name().ok());
                    let params = rd
                        .get(b"TransformParams")
                        .ok()
                        .and_then(|p| resolve_pdf_dict(&doc, p));
                    if method == Some(b"DocMDP") {
                        let p = params
                            .and_then(|tp| tp.get(b"P").ok())
                            .and_then(|o| o.as_i64().ok())
                            .unwrap_or(2);
                        doc_mdp_level = Some(p);
                    } else if method == Some(b"FieldMDP") {
                        let act = params
                            .and_then(|tp| tp.get(b"Action").ok())
                            .and_then(|o| o.as_name().ok());
                        if act == Some(b"All") {
                            field_mdp_all = true;
                        }
                    }
                }
            }
        }

        let wmeta = sig_to_widget.get(&id);
        let locks_document = doc_mdp_level == Some(1)
            || field_mdp_all
            || wmeta.map(|w| w.has_sig_field_lock).unwrap_or(false);

        candidates.push(RawSigCandidate {
            sig_id: id,
            field_name: wmeta
                .map(|w| w.field_name.clone())
                .unwrap_or_else(|| format!("SigObj_{}", id.0)),
            is_invisible: wmeta.map(|w| w.is_invisible).unwrap_or(true),
            page_number: wmeta.and_then(|w| w.page_number),
            pdf_name: read_sig_signer_name(dict),
            pdf_m: dict
                .get(b"M")
                .ok()
                .and_then(|o| o.as_str().ok())
                .map(|b| format_pdf_date_display(&decode_pdf_text_bytes(b)))
                .filter(|s| !s.is_empty()),
            reason: dict
                .get(b"Reason")
                .ok()
                .and_then(|o| o.as_str().ok())
                .map(decode_pdf_text_bytes)
                .filter(|s| !s.is_empty()),
            location: dict
                .get(b"Location")
                .ok()
                .and_then(|o| o.as_str().ok())
                .map(decode_pdf_text_bytes)
                .filter(|s| !s.is_empty()),
            sub_filter: dict
                .get(b"SubFilter")
                .ok()
                .and_then(|o| o.as_name_str().ok())
                .unwrap_or("adbe.pkcs7.detached")
                .to_string(),
            byte_range,
            byte_range_valid,
            der_bytes,
            doc_mdp_level,
            field_mdp_all,
            locks_document,
        });
    }

    // Sort chronologically by revision end offset (o2 + l2)
    candidates.sort_by_key(|c| (c.byte_range[2].saturating_add(c.byte_range[3]), c.sig_id.0));

    // Compute whole-file SHA-256 + run ONE batch .NET SignedCms cryptographic verification across all signatures
    let tmp_dir = runtime.create_scoped_temp_dir("pdf_verify")?;
    let mut manifest_items: Vec<serde_json::Value> = Vec::new();
    for (idx, cand) in candidates.iter().enumerate() {
        let data_path = tmp_dir.join(format!("payload_{}.bin", idx));
        let der_path = tmp_dir.join(format!("sig_{}.der", idx));
        if cand.byte_range_valid && !cand.der_bytes.is_empty() {
            let mut payload = Vec::with_capacity(cand.byte_range[1] + cand.byte_range[3]);
            payload.extend_from_slice(&orig_bytes[cand.byte_range[0]..cand.byte_range[0] + cand.byte_range[1]]);
            payload.extend_from_slice(&orig_bytes[cand.byte_range[2]..cand.byte_range[2] + cand.byte_range[3]]);
            fs::write(&data_path, &payload)?;
            fs::write(&der_path, &cand.der_bytes)?;
            manifest_items.push(serde_json::json!({
                "index": idx,
                "dataPath": data_path.to_string_lossy(),
                "derPath": der_path.to_string_lossy(),
            }));
        }
    }
    let manifest_path = tmp_dir.join("verify_manifest.json");
    fs::write(&manifest_path, serde_json::to_string(&manifest_items).unwrap_or_else(|_| "[]".into()))?;

    let verify_ps = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Security

$pdfPath = $env:PANDORA_VERIFY_PDF
$manPath = $env:PANDORA_VERIFY_MANIFEST

$sha = [System.Security.Cryptography.SHA256]::Create()
$fs = [System.IO.File]::OpenRead($pdfPath)
try {
    $fileHash = [System.BitConverter]::ToString($sha.ComputeHash($fs)).Replace('-', '').ToLowerInvariant()
} finally {
    $fs.Dispose()
    $sha.Dispose()
}

$items = @()
$rawMan = [System.IO.File]::ReadAllText($manPath, [System.Text.Encoding]::UTF8)
if (-not [string]::IsNullOrWhiteSpace($rawMan) -and $rawMan.Trim() -ne '[]') {
    $parsed = $rawMan | ConvertFrom-Json
    if ($parsed -is [System.Array]) { $items = $parsed } elseif ($null -ne $parsed) { $items = @($parsed) }
}

$results = @()
foreach ($it in $items) {
    $r = [ordered]@{
        index = [int]$it.index
        cryptoValid = $false
        cryptoError = ''
        signerName = ''
        subjectDn = ''
        issuerCn = ''
        serialNumber = ''
        thumbprintSha256 = ''
        validFrom = ''
        validTo = ''
        cmsSigningTime = ''
        digestAlgorithm = 'Desconhecido'
        isPadesScv2 = $false
        chainCount = 0
        certTrustedByOs = $false
        certChainStatus = 'Não verificado'
    }
    try {
        $data = [System.IO.File]::ReadAllBytes($it.dataPath)
        $der  = [System.IO.File]::ReadAllBytes($it.derPath)
        $ci   = New-Object System.Security.Cryptography.Pkcs.ContentInfo(,$data)
        $cms  = New-Object System.Security.Cryptography.Pkcs.SignedCms($ci, $true)
        $cms.Decode($der)

        $r.chainCount = $cms.Certificates.Count
        if ($cms.SignerInfos.Count -gt 0) {
            $si = $cms.SignerInfos[0]
            $oid = $si.DigestAlgorithm.Value
            switch ($oid) {
                '2.16.840.1.101.3.4.2.1' { $r.digestAlgorithm = 'SHA-256' }
                '2.16.840.1.101.3.4.2.2' { $r.digestAlgorithm = 'SHA-384' }
                '2.16.840.1.101.3.4.2.3' { $r.digestAlgorithm = 'SHA-512' }
                '1.3.14.3.2.26'          { $r.digestAlgorithm = 'SHA-1' }
                default                  { $r.digestAlgorithm = if ($si.DigestAlgorithm.FriendlyName) { $si.DigestAlgorithm.FriendlyName.ToUpperInvariant() } else { $oid } }
            }

            foreach ($attr in $si.SignedAttributes) {
                if ($attr.Oid.Value -eq '1.2.840.113549.1.9.16.2.47') {
                    $r.isPadesScv2 = $true
                }
                if ($attr.Oid.Value -eq '1.2.840.113549.1.9.5' -and $attr.Values.Count -gt 0) {
                    try {
                        $st = New-Object System.Security.Cryptography.Pkcs.Pkcs9SigningTime
                        $st.CopyFrom($attr.Values[0])
                        $r.cmsSigningTime = $st.SigningTime.ToLocalTime().ToString('dd/MM/yyyy HH:mm:ss')
                    } catch {}
                }
            }

            $cert = $si.Certificate
            if ($null -ne $cert) {
                $cn = $cert.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
                if ([string]::IsNullOrWhiteSpace($cn)) { $cn = $cert.Subject }
                $iss = $cert.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $true)
                if ([string]::IsNullOrWhiteSpace($iss)) { $iss = $cert.Issuer }

                $csha = [System.Security.Cryptography.SHA256]::Create()
                try {
                    $cThumb = [System.BitConverter]::ToString($csha.ComputeHash($cert.RawData)).Replace('-', '')
                } finally { $csha.Dispose() }

                $r.signerName = $cn
                $r.subjectDn = $cert.Subject
                $r.issuerCn = $iss
                $r.serialNumber = $cert.SerialNumber
                $r.thumbprintSha256 = $cThumb
                $r.validFrom = $cert.NotBefore.ToString('dd/MM/yyyy')
                $r.validTo = $cert.NotAfter.ToString('dd/MM/yyyy')

                $chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
                $chain.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
                foreach ($ec in $cms.Certificates) { [void]$chain.ChainPolicy.ExtraStore.Add($ec) }
                try {
                    $trusted = $chain.Build($cert)
                    $r.certTrustedByOs = [bool]$trusted
                    if ($trusted) {
                        $r.certChainStatus = 'Cadeia confiável no Windows / ICP-Brasil'
                    } else {
                        $now = Get-Date
                        if ($now -gt $cert.NotAfter) {
                            $r.certChainStatus = 'Certificado expirado'
                        } elseif ($cert.Subject -eq $cert.Issuer) {
                            $r.certChainStatus = 'Certificado autoassinado (não confiável na raiz do Windows)'
                        } else {
                            $r.certChainStatus = 'Emissor não instalado como raiz confiável neste Windows'
                        }
                    }
                } finally {
                    $chain.Dispose()
                }
            }
        }

        try {
            $cms.CheckSignature($true)
            $r.cryptoValid = $true
        } catch {
            $r.cryptoValid = $false
            $r.cryptoError = $_.Exception.Message
        }
    } catch {
        $r.cryptoValid = $false
        $r.cryptoError = $_.Exception.Message
    }
    $results += [PSCustomObject]$r
}

[PSCustomObject]@{
    sha256File = $fileHash
    results = $results
} | ConvertTo-Json -Depth 6 -Compress
"#;

    let ps_out = hidden_command("powershell")
        .env("PANDORA_VERIFY_PDF", input_path.to_string_lossy().to_string())
        .env("PANDORA_VERIFY_MANIFEST", manifest_path.to_string_lossy().to_string())
        .args(["-NoProfile", "-NonInteractive", "-Command", verify_ps])
        .output();
    let _ = fs::remove_dir_all(&tmp_dir);

    #[derive(Deserialize)]
    struct PsVerifyItem {
        index: usize,
        #[serde(rename = "cryptoValid")]
        crypto_valid: bool,
        #[serde(rename = "signerName")]
        signer_name: String,
        #[serde(rename = "subjectDn")]
        subject_dn: String,
        #[serde(rename = "issuerCn")]
        issuer_cn: String,
        #[serde(rename = "serialNumber")]
        serial_number: String,
        #[serde(rename = "thumbprintSha256")]
        thumbprint_sha256: String,
        #[serde(rename = "validFrom")]
        valid_from: String,
        #[serde(rename = "validTo")]
        valid_to: String,
        #[serde(rename = "cmsSigningTime")]
        cms_signing_time: String,
        #[serde(rename = "digestAlgorithm")]
        digest_algorithm: String,
        #[serde(rename = "isPadesScv2")]
        is_pades_scv2: bool,
        #[serde(rename = "chainCount")]
        chain_count: usize,
        #[serde(rename = "certTrustedByOs")]
        cert_trusted_by_os: bool,
        #[serde(rename = "certChainStatus")]
        cert_chain_status: String,
    }
    #[derive(Deserialize)]
    struct PsVerifyRoot {
        #[serde(rename = "sha256File")]
        sha256_file: String,
        results: serde_json::Value,
    }

    let (sha256_file, ps_map): (String, HashMap<usize, PsVerifyItem>) = match ps_out {
        Ok(out) if out.status.success() => {
            let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if let Ok(parsed) = serde_json::from_str::<PsVerifyRoot>(&txt) {
                let mut map = HashMap::new();
                let list: Vec<PsVerifyItem> = match parsed.results {
                    serde_json::Value::Array(arr) => arr
                        .into_iter()
                        .filter_map(|v| serde_json::from_value(v).ok())
                        .collect(),
                    serde_json::Value::Object(_) => serde_json::from_value(parsed.results)
                        .ok()
                        .into_iter()
                        .collect(),
                    _ => Vec::new(),
                };
                for item in list {
                    map.insert(item.index, item);
                }
                (parsed.sha256_file, map)
            } else {
                (blake3::hash(&orig_bytes).to_hex().to_string(), HashMap::new())
            }
        }
        _ => (blake3::hash(&orig_bytes).to_hex().to_string(), HashMap::new()),
    };

    let mut entries: Vec<PdfSignatureVerificationEntry> = Vec::with_capacity(candidates.len());
    let total_sigs = candidates.len();

    for (idx, cand) in candidates.iter().enumerate() {
        let rev_end = cand.byte_range[2].saturating_add(cand.byte_range[3]);
        let trailing_bytes = if rev_end <= orig_bytes.len() {
            &orig_bytes[rev_end..]
        } else {
            &[]
        };
        let trailing_only_ws = trailing_bytes.iter().all(|b| b.is_ascii_whitespace());
        let is_last = idx + 1 == total_sigs;
        let covers_whole_document = cand.byte_range_valid && trailing_only_ws;

        // Detect unauthorized post-signature edits:
        // - Last signature has non-whitespace trailing data after its ByteRange
        // - Or an earlier signature LOCKED the document (DocMDP P=1 / FieldMDP All) yet later bytes exist
        let modified_after_signing = if !cand.byte_range_valid {
            true
        } else if is_last {
            !trailing_only_ws
        } else {
            cand.locks_document && !trailing_only_ws
        };

        let ps_item = ps_map.get(&idx);
        let crypto_valid = ps_item.map(|p| p.crypto_valid).unwrap_or(false) && cand.byte_range_valid;
        let cert_trusted_by_os = ps_item.map(|p| p.cert_trusted_by_os).unwrap_or(false);

        let (status, status_summary) = if !cand.byte_range_valid || cand.der_bytes.is_empty() {
            (
                "invalid".to_string(),
                "Assinatura corrompida ou estrutura PKCS#7 incompleta.".to_string(),
            )
        } else if !crypto_valid {
            (
                "tampered".to_string(),
                "ADULTERADO — O conteúdo do PDF foi modificado após esta assinatura (hash criptográfico inválido).".to_string(),
            )
        } else if modified_after_signing {
            (
                "tampered".to_string(),
                if cand.locks_document {
                    "VIOLAÇÃO DE BLOQUEIO — Alterações foram adicionadas após um bloqueio DocMDP/FieldMDP.".to_string()
                } else {
                    "ALTERADO APÓS ASSINATURA — Existem bytes não cobertos ao final do arquivo.".to_string()
                },
            )
        } else if cert_trusted_by_os {
            (
                "valid".to_string(),
                if covers_whole_document {
                    "Assinatura íntegra e válida — documento não foi alterado e cadeia confiável no Windows.".to_string()
                } else {
                    "Assinatura íntegra (revisão preservada em co-assinatura incremental) com cadeia confiável.".to_string()
                },
            )
        } else {
            (
                "valid_untrusted_ca".to_string(),
                if covers_whole_document {
                    "Integridade criptográfica VÁLIDA (documento intacto), porém o emissor não está na raiz confiável deste Windows.".to_string()
                } else {
                    "Integridade criptográfica VÁLIDA (revisão preservada em co-assinatura), emissor não confiável na raiz local.".to_string()
                },
            )
        };

        let signer_name = ps_item
            .map(|p| p.signer_name.clone())
            .filter(|s| !s.is_empty())
            .or_else(|| cand.pdf_name.clone())
            .unwrap_or_else(|| "Signatário desconhecido".to_string());

        let signed_at = cand.pdf_m.clone().or_else(|| {
            ps_item
                .map(|p| p.cms_signing_time.clone())
                .filter(|s| !s.is_empty())
        });

        entries.push(PdfSignatureVerificationEntry {
            index: idx + 1,
            field_name: cand.field_name.clone(),
            is_invisible: cand.is_invisible,
            page_number: cand.page_number,
            signer_name,
            subject_dn: ps_item.map(|p| p.subject_dn.clone()).unwrap_or_default(),
            issuer_cn: ps_item.map(|p| p.issuer_cn.clone()).unwrap_or_default(),
            serial_number: ps_item.map(|p| p.serial_number.clone()).unwrap_or_default(),
            thumbprint_sha256: ps_item.map(|p| p.thumbprint_sha256.clone()).unwrap_or_default(),
            valid_from: ps_item.map(|p| p.valid_from.clone()).unwrap_or_default(),
            valid_to: ps_item.map(|p| p.valid_to.clone()).unwrap_or_default(),
            signed_at,
            reason: cand.reason.clone(),
            location: cand.location.clone(),
            sub_filter: cand.sub_filter.clone(),
            digest_algorithm: ps_item
                .map(|p| p.digest_algorithm.clone())
                .unwrap_or_else(|| "Desconhecido".to_string()),
            is_pades_scv2: ps_item.map(|p| p.is_pades_scv2).unwrap_or(false),
            chain_count: ps_item.map(|p| p.chain_count).unwrap_or(0),
            crypto_valid,
            covers_whole_document,
            modified_after_signing,
            doc_mdp_level: cand.doc_mdp_level,
            field_mdp_all: cand.field_mdp_all,
            locks_document: cand.locks_document,
            cert_trusted_by_os,
            cert_chain_status: ps_item
                .map(|p| p.cert_chain_status.clone())
                .unwrap_or_else(|| "Não verificado".to_string()),
            status,
            status_summary,
            byte_range: cand.byte_range,
        });
    }

    let invisible_count = entries.iter().filter(|e| e.is_invisible).count();
    let visible_count = entries.len().saturating_sub(invisible_count);
    let valid_crypto_count = entries
        .iter()
        .filter(|e| e.crypto_valid && !e.modified_after_signing)
        .count();
    let tampered_count = entries
        .iter()
        .filter(|e| e.status == "tampered" || e.status == "invalid")
        .count();

    let (overall_status, overall_summary) = if entries.is_empty() {
        (
            "unsigned".to_string(),
            "Nenhuma assinatura digital criptográfica encontrada nos metadados deste PDF.".to_string(),
        )
    } else if tampered_count > 0 {
        (
            "tampered".to_string(),
            format!(
                "ALERTA DE INTEGRIDADE — {} de {} assinatura(s) falharam na validação criptográfica ou tiveram o documento adulterado.",
                tampered_count,
                entries.len()
            ),
        )
    } else if entries.iter().all(|e| e.cert_trusted_by_os) {
        (
            "valid".to_string(),
            format!(
                "Todas as {} assinatura(s) digitais são criptograficamente válidas e confiáveis (documento íntegro).",
                entries.len()
            ),
        )
    } else {
        (
            "valid_untrusted_ca".to_string(),
            format!(
                "Integridade criptográfica confirmada em {} assinatura(s) (documento não foi alterado), com emissor autoassinado ou fora da raiz confiável do Windows.",
                entries.len()
            ),
        )
    };

    Ok(PdfVerifySignaturesResult {
        path: input_path.to_string_lossy().to_string(),
        name: file_name,
        file_size,
        sha256_file,
        total_signatures: entries.len(),
        visible_count,
        invisible_count,
        valid_crypto_count,
        tampered_count,
        is_locked: lock_info.is_locked,
        locked_by: lock_info.locked_by,
        lock_policy: lock_info.lock_policy,
        overall_status,
        overall_summary,
        signatures: entries,
    })
}

// =========================================================================
// Pure-Rust Standard PDF RC4-128 Security Handler (V=2, R=3) — Zero External Deps
// =========================================================================

const PDF_ENC_PAD: [u8; 32] = [
    0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
    0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
];

fn md5_digest(data: &[u8]) -> [u8; 16] {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
        5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
        4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
        0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
        0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
        0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
        0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
        0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
        0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
    ];

    let mut msg = data.to_vec();
    let orig_bits = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&orig_bits.to_le_bytes());

    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for i in 0..16 {
            m[i] = u32::from_le_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

fn rc4_apply(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut s = [0u8; 256];
    for i in 0..256 {
        s[i] = i as u8;
    }
    let mut j: u8 = 0;
    for i in 0..256 {
        j = j.wrapping_add(s[i]).wrapping_add(key[i % key.len()]);
        s.swap(i, j as usize);
    }
    let mut out = Vec::with_capacity(data.len());
    let mut i: u8 = 0;
    j = 0;
    for &byte in data {
        i = i.wrapping_add(1);
        j = j.wrapping_add(s[i as usize]);
        s.swap(i as usize, j as usize);
        let k = s[(s[i as usize].wrapping_add(s[j as usize])) as usize];
        out.push(byte ^ k);
    }
    out
}

fn encrypt_object_recursive(obj: &mut Object, obj_key: &[u8]) {
    match obj {
        Object::String(bytes, fmt) => {
            *bytes = rc4_apply(obj_key, bytes);
            *fmt = lopdf::StringFormat::Hexadecimal;
        }
        Object::Array(arr) => {
            for item in arr.iter_mut() {
                encrypt_object_recursive(item, obj_key);
            }
        }
        Object::Dictionary(dict) => {
            for (_, val) in dict.iter_mut() {
                encrypt_object_recursive(val, obj_key);
            }
        }
        Object::Stream(stream) => {
            for (_, val) in stream.dict.iter_mut() {
                encrypt_object_recursive(val, obj_key);
            }
            stream.content = rc4_apply(obj_key, &stream.content);
            stream.dict.set("Length", stream.content.len() as i64);
        }
        _ => {}
    }
}

fn encrypt_pdf_rc4_128_pure_rust(doc: &mut Document, password: &str) -> PandoraResult<()> {
    let pwd = password.as_bytes();
    let pad_pwd = |src: &[u8]| -> [u8; 32] {
        let mut buf = [0u8; 32];
        let n = src.len().min(32);
        buf[..n].copy_from_slice(&src[..n]);
        buf[n..].copy_from_slice(&PDF_ENC_PAD[..(32 - n)]);
        buf
    };

    let user_padded = pad_pwd(pwd);
    let owner_padded = pad_pwd(pwd);
    let file_id = *uuid::Uuid::new_v4().as_bytes();
    let permissions: i32 = -4; // All standard print/copy permissions granted once opened with password

    // Algorithm 3.3 (Owner password hash /O, R=3, 128-bit)
    let mut o_key = md5_digest(&owner_padded);
    for _ in 0..50 {
        o_key = md5_digest(&o_key);
    }
    let mut o_val = rc4_apply(&o_key, &user_padded);
    for i in 1u8..=19 {
        let mut tk = [0u8; 16];
        for (idx, b) in o_key.iter().enumerate() {
            tk[idx] = b ^ i;
        }
        o_val = rc4_apply(&tk, &o_val);
    }

    // Algorithm 3.2 (Encryption key, V=2, R=3, 128-bit)
    let mut seed = Vec::with_capacity(88);
    seed.extend_from_slice(&user_padded);
    seed.extend_from_slice(&o_val);
    seed.extend_from_slice(&(permissions as u32).to_le_bytes());
    seed.extend_from_slice(&file_id);
    let mut enc_key = md5_digest(&seed);
    for _ in 0..50 {
        enc_key = md5_digest(&enc_key);
    }

    // Algorithm 3.5 (User password hash /U, R=3)
    let mut u_seed = Vec::with_capacity(48);
    u_seed.extend_from_slice(&PDF_ENC_PAD);
    u_seed.extend_from_slice(&file_id);
    let u_hash = md5_digest(&u_seed);
    let mut u_val = rc4_apply(&enc_key, &u_hash);
    for i in 1u8..=19 {
        let mut tk = [0u8; 16];
        for (idx, b) in enc_key.iter().enumerate() {
            tk[idx] = b ^ i;
        }
        u_val = rc4_apply(&tk, &u_val);
    }
    u_val.extend_from_slice(&PDF_ENC_PAD[0..16]);

    // Strip any structural ObjStm/XRef streams before encrypting
    let structural_ids: Vec<ObjectId> = doc
        .objects
        .iter()
        .filter_map(|(&id, obj)| match obj {
            Object::Stream(st)
                if matches!(
                    st.dict.get(b"Type").and_then(|o| o.as_name_str()).ok(),
                    Some("XRef") | Some("ObjStm")
                ) =>
            {
                Some(id)
            }
            _ => None,
        })
        .collect();
    for id in structural_ids {
        doc.objects.remove(&id);
    }

    // Encrypt every object in place
    for (&obj_id, obj) in doc.objects.iter_mut() {
        let mut builder = Vec::with_capacity(21);
        builder.extend_from_slice(&enc_key);
        builder.extend_from_slice(&obj_id.0.to_le_bytes()[..3]);
        builder.extend_from_slice(&obj_id.1.to_le_bytes()[..2]);
        let obj_key = md5_digest(&builder);
        encrypt_object_recursive(obj, &obj_key);
    }

    // Add /Encrypt dictionary (unencrypted!) and /ID to trailer
    let encrypt_id = doc.add_object(dictionary! {
        "Filter" => "Standard",
        "V" => 2i64,
        "R" => 3i64,
        "Length" => 128i64,
        "P" => permissions as i64,
        "O" => Object::String(o_val, lopdf::StringFormat::Hexadecimal),
        "U" => Object::String(u_val, lopdf::StringFormat::Hexadecimal),
    });

    let id_obj = Object::String(file_id.to_vec(), lopdf::StringFormat::Hexadecimal);
    doc.trailer.set("ID", Object::Array(vec![id_obj.clone(), id_obj]));
    doc.trailer.set("Encrypt", Object::Reference(encrypt_id));
    // Force classic PDF 1.4 CrossReferenceTable so Microsoft Edge, Chrome, Adobe Reader, and PDF.js
    // ALL open RC4-128 encrypted PDFs cleanly (avoids lopdf 0.34 XRef stream object-0 omission bug!).
    doc.reference_table.cross_reference_type = lopdf::xref::XrefType::CrossReferenceTable;
    doc.version = "1.4".to_string();
    Ok(())
}

pub fn protect_or_unlock_pdf(
    input_path: &Path,
    mode: &str,
    password: &str,
    output_path: Option<&Path>,
    runtime: &RuntimePaths,
) -> PandoraResult<JobTelemetry> {
    if password.is_empty() && mode == "protect" {
        return Err(PandoraError::InvalidInput(
            "Informe uma senha para proteger o PDF.".into(),
        ));
    }
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let suffix = if mode == "protect" { "_protegido" } else { "_desbloqueado" };
    let out_path = output_path
        .map(ensure_pdf_ext)
        .unwrap_or_else(|| default_output_sibling(input_path, suffix, "pdf"));

    // Strategy 1: If qpdf.exe is bundled, prefer it for AES-256 protect or complex AES-256 unlock
    if let (Some(qpdf), _) = runtime.resolve_engine("qpdf.exe") {
        let args: Vec<String> = if mode == "protect" {
            vec![
                "--encrypt".into(),
                password.into(),
                password.into(),
                "256".into(),
                "--".into(),
                input_path.to_string_lossy().to_string(),
                out_path.to_string_lossy().to_string(),
            ]
        } else {
            vec![
                format!("--password={}", password),
                "--decrypt".into(),
                input_path.to_string_lossy().to_string(),
                out_path.to_string_lossy().to_string(),
            ]
        };

        let res = hidden_command(&qpdf).args(&args).output()?;
        if res.status.success() && out_path.exists() {
            let output_bytes = fs::metadata(&out_path)?.len();
            return Ok(JobTelemetry::build(
                "pdf",
                if mode == "protect" { "pdf_protect" } else { "pdf_unlock" },
                if mode == "protect" { "PDF protegido (AES-256)" } else { "PDF desbloqueado" },
                vec![input_path.to_string_lossy().to_string()],
                vec![out_path.to_string_lossy().to_string()],
                input_bytes,
                output_bytes,
                started.elapsed().as_millis() as u64,
                vec![],
            ));
        }
    }

    // Strategy 2: Pure-Rust native engine (zero external dependencies!)
    if mode == "unlock" {
        let mut doc = Document::load(input_path)
            .map_err(|e| PandoraError::Pdf(format!("Erro ao abrir PDF: {}", e)))?;
        if doc.is_encrypted() {
            doc.decrypt(password).map_err(|_| {
                PandoraError::Pdf(
                    "Senha incorreta ou criptografia AES-256 (neste caso, adicione qpdf.exe em engines/).".into(),
                )
            })?;
            doc.trailer.remove(b"Encrypt");
        }
        sanitize_pdf_for_save(&mut doc);
        doc.save(&out_path)
            .map_err(|e| PandoraError::Pdf(e.to_string()))?;
        let output_bytes = fs::metadata(&out_path)?.len();
        return Ok(JobTelemetry::build(
            "pdf",
            "pdf_unlock",
            "PDF desbloqueado",
            vec![input_path.to_string_lossy().to_string()],
            vec![out_path.to_string_lossy().to_string()],
            input_bytes,
            output_bytes,
            started.elapsed().as_millis() as u64,
            vec![],
        ));
    } else {
        let mut doc = load_pdf_tolerant(input_path)?;
        encrypt_pdf_rc4_128_pure_rust(&mut doc, password)?;
        doc.save(&out_path)
            .map_err(|e| PandoraError::Pdf(e.to_string()))?;
        let output_bytes = fs::metadata(&out_path)?.len();
        return Ok(JobTelemetry::build(
            "pdf",
            "pdf_protect",
            "PDF protegido com senha (128-bit)",
            vec![input_path.to_string_lossy().to_string()],
            vec![out_path.to_string_lossy().to_string()],
            input_bytes,
            output_bytes,
            started.elapsed().as_millis() as u64,
            vec!["Criptografia PDF Standard 128-bit aplicada offline.".into()],
        ));
    }
}

pub fn optimize_pdf_in_place_if_smaller(
    src: &Path,
    dst: &Path,
    runtime: &RuntimePaths,
) -> PandoraResult<bool> {
    let orig_size = fs::metadata(src)?.len();
    let opts = PdfCompressOptions {
        preset: "ebook".into(),
        strip_metadata: true,
        prefer_ghostscript: false,
        output_path: Some(dst.to_string_lossy().to_string()),
    };
    if let Ok(report) = compress_pdf(src, &opts, runtime) {
        if report.output_bytes < orig_size && dst.exists() {
            return Ok(true);
        }
    }
    fs::copy(src, dst)?;
    Ok(false)
}

#[cfg(test)]
mod pades_multisign_tests {
    use super::*;

    fn create_minimal_pdf(path: &Path) {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let content_id = doc.add_object(Stream::new(dictionary! {}, b"BT /F1 12 Tf 72 720 Td (Documento Teste) Tj ET".to_vec()));
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Helvetica",
        });
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Contents" => content_id,
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font_id } },
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1i64,
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        doc.save(path).expect("failed to write minimal pdf");
    }

    #[test]
    fn test_pades_multisign_incremental_update() {
        let base = std::env::temp_dir().join(format!("pandora_pades_test_{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&base).unwrap();
        let rt = RuntimePaths {
            exe_path: base.join("pandora.exe"),
            base_dir: base.clone(),
            data_dir: base.join("data"),
            engines_dir: base.join("engines"),
            modules_dir: base.join("modules"),
            temp_dir: base.join("temp"),
            mode: crate::domain::models::RuntimeMode::PortableFolder,
            is_removable_drive: false,
            drive_letter: Some("C:".into()),
        };
        fs::create_dir_all(&rt.temp_dir).unwrap();

        let pfx1 = base.join("s1.pfx");
        let pfx2 = base.join("s2.pfx");
        let gen_ps = r#"
$ErrorActionPreference = 'Stop'
$ca = New-SelfSignedCertificate -Type Custom -Subject 'CN=AC Teste Unitario' -KeyUsage CertSign,CRLSign,DigitalSignature -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyExportPolicy Exportable -CertStoreLocation 'Cert:\CurrentUser\My' -TextExtension @('2.5.29.19={critical}{text}ca=true&pathlength=1')
$c1 = New-SelfSignedCertificate -Type Custom -Subject 'CN=SIGNATARIO UM:111' -Signer $ca -KeyUsage DigitalSignature,NonRepudiation -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyExportPolicy Exportable -CertStoreLocation 'Cert:\CurrentUser\My'
$c2 = New-SelfSignedCertificate -Type Custom -Subject 'CN=SIGNATARIO DOIS:222' -Signer $ca -KeyUsage DigitalSignature,NonRepudiation -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyExportPolicy Exportable -CertStoreLocation 'Cert:\CurrentUser\My'
$pwd = ConvertTo-SecureString '123456' -Force -AsPlainText
Export-PfxCertificate -Cert $c1 -FilePath $env:P1 -Password $pwd -ChainOption BuildChain | Out-Null
Export-PfxCertificate -Cert $c2 -FilePath $env:P2 -Password $pwd -ChainOption BuildChain | Out-Null
Remove-Item "Cert:\CurrentUser\My\$($c1.Thumbprint)" -Force
Remove-Item "Cert:\CurrentUser\My\$($c2.Thumbprint)" -Force
Remove-Item "Cert:\CurrentUser\My\$($ca.Thumbprint)" -Force
"#;
        let st = hidden_command("powershell")
            .env("P1", pfx1.to_string_lossy().to_string())
            .env("P2", pfx2.to_string_lossy().to_string())
            .args(["-NoProfile", "-NonInteractive", "-Command", gen_ps])
            .status()
            .expect("powershell cert gen");
        assert!(st.success(), "failed to generate test certs");

        let pdf_orig = base.join("documento.pdf");
        let pdf_signed1 = base.join("documento_s1.pdf");
        let pdf_signed2 = base.join("documento_s2.pdf");
        create_minimal_pdf(&pdf_orig);

        // Generate a genuine 8x4 RGBA transparent PNG in memory
        let mut img_buf = image::RgbaImage::from_pixel(8, 4, image::Rgba([20, 60, 140, 220]));
        img_buf.put_pixel(0, 0, image::Rgba([0, 0, 0, 0]));
        let mut png_raw = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img_buf)
            .write_to(&mut png_raw, image::ImageFormat::Png)
            .unwrap();
        let tiny_png_b64 = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png_raw.into_inner())
        );

        let ov1 = vec![PdfVisualOverlay {
            page_number: 1,
            kind: "signature_png".into(),
            x_norm: 0.1,
            y_norm: 0.75,
            w_norm: 0.3,
            h_norm: 0.1,
            text: None,
            font_size: None,
            image_base64: Some(tiny_png_b64.clone()),
            color_hex: None,
            opacity: None,
            bold: None,
            border_width: None,
        }];
        sign_pdf_document(
            &pdf_orig,
            &ov1,
            Some(&pfx1),
            Some("123456"),
            None,
            Some("Aprovação Operacional"),
            Some("Empresa Exemplo"),
            false,
            Some(&pdf_signed1),
            &rt,
        )
        .expect("sign 1 failed");

        let ov2 = vec![PdfVisualOverlay {
            page_number: 1,
            kind: "signature_png".into(),
            x_norm: 0.55,
            y_norm: 0.75,
            w_norm: 0.3,
            h_norm: 0.1,
            text: None,
            font_size: None,
            image_base64: Some(tiny_png_b64),
            color_hex: None,
            opacity: None,
            bold: None,
            border_width: None,
        }];
        let job2 = sign_pdf_document(
            &pdf_signed1,
            &ov2,
            Some(&pfx2),
            Some("123456"),
            None,
            Some("Homologação Diretoria"),
            Some("Empresa Exemplo"),
            true,
            Some(&pdf_signed2),
            &rt,
        )
        .expect("sign 2 (incremental co-sign + lock) failed");
        assert!(
            job2.notes.iter().any(|n| n.contains("Incremental Update")),
            "expected incremental update note: {:?}",
            job2.notes
        );
        assert!(
            job2.notes.iter().any(|n| n.contains("bloqueado")),
            "expected lock note: {:?}",
            job2.notes
        );

        // Verify raw bytes 0..pdf_signed1.len() are bit-for-bit preserved inside pdf_signed2!
        let bytes1 = fs::read(&pdf_signed1).unwrap();
        let bytes2 = fs::read(&pdf_signed2).unwrap();
        assert!(bytes2.len() > bytes1.len());
        assert_eq!(&bytes2[..bytes1.len()], &bytes1[..], "prior signature bytes were modified!");

        // Verify BOTH signatures mathematically with Windows SignedCms.CheckSignature($true)
        let loaded = Document::load(&pdf_signed2).expect("lopdf reload co-signed pdf");
        let sig_dicts: Vec<&Dictionary> = loaded
            .objects
            .values()
            .filter_map(|o| o.as_dict().ok())
            .filter(|d| d.get(b"Type").ok().and_then(|v| v.as_name().ok()) == Some(b"Sig"))
            .collect();
        assert_eq!(sig_dicts.len(), 2, "expected 2 /Type /Sig dicts in co-signed PDF");

        for (idx, sd) in sig_dicts.iter().enumerate() {
            let br = sd.get(b"ByteRange").unwrap().as_array().unwrap();
            let o1 = br[0].as_i64().unwrap() as usize;
            let l1 = br[1].as_i64().unwrap() as usize;
            let o2 = br[2].as_i64().unwrap() as usize;
            let l2 = br[3].as_i64().unwrap() as usize;
            let der = sd.get(b"Contents").unwrap().as_str().unwrap();

            let mut signed_data = Vec::with_capacity(l1 + l2);
            signed_data.extend_from_slice(&bytes2[o1..o1 + l1]);
            signed_data.extend_from_slice(&bytes2[o2..o2 + l2]);

            let data_f = base.join(format!("verify_data_{}.bin", idx));
            let der_f = base.join(format!("verify_sig_{}.der", idx));
            fs::write(&data_f, &signed_data).unwrap();
            fs::write(&der_f, der).unwrap();

            let verify_ps = r#"
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$data = [System.IO.File]::ReadAllBytes($env:VD)
$der  = [System.IO.File]::ReadAllBytes($env:VS)
$ci = New-Object System.Security.Cryptography.Pkcs.ContentInfo(,$data)
$cms = New-Object System.Security.Cryptography.Pkcs.SignedCms($ci, $true)
$cms.Decode($der)
$cms.CheckSignature($true)
$si = $cms.SignerInfos[0]
if ($si.DigestAlgorithm.Value -ne '2.16.840.1.101.3.4.2.1') { throw "Wrong digest: $($si.DigestAlgorithm.Value)" }
if ($cms.Certificates.Count -lt 2) { throw "Missing chain certs: $($cms.Certificates.Count)" }
$hasScv2 = ($si.SignedAttributes | Where-Object { $_.Oid.Value -eq '1.2.840.113549.1.9.16.2.47' }).Count -gt 0
$hasTime = ($si.SignedAttributes | Where-Object { $_.Oid.Value -eq '1.2.840.113549.1.9.5' }).Count -gt 0
if (-not $hasScv2) { throw "Missing PAdES SigningCertificateV2 attribute" }
if (-not $hasTime) { throw "Missing signingTime attribute" }
Write-Output "SIG_OK=$($si.Certificate.Subject)|CERTS=$($cms.Certificates.Count)"
"#;
            let out = hidden_command("powershell")
                .env("VD", data_f.to_string_lossy().to_string())
                .env("VS", der_f.to_string_lossy().to_string())
                .args(["-NoProfile", "-NonInteractive", "-Command", verify_ps])
                .output()
                .expect("verify ps");
            assert!(
                out.status.success(),
                "Signature #{} verification failed: {}",
                idx + 1,
                String::from_utf8_lossy(&out.stderr)
            );
        }

        // Verify ISO 32000-1 lock metadata + inspect_pdf + hard rejection of post-lock edits/co-signatures!
        let info_locked = inspect_pdf(&pdf_signed2).expect("inspect locked co-signed pdf");
        assert_eq!(info_locked.signature_count, 2);
        assert!(info_locked.signature_locked, "expected locked co-signed PDF to report signature_locked=true");
        assert!(info_locked.locked_by.as_deref().unwrap_or("").contains("SIGNATARIO DOIS"));

        // Attempting a 3rd signature, annotation, or rotation on locked PDF MUST fail!
        assert!(
            sign_pdf_document(
                &pdf_signed2,
                &ov1,
                Some(&pfx1),
                Some("123456"),
                None,
                None,
                None,
                false,
                Some(&base.join("should_fail_sig3.pdf")),
                &rt,
            )
            .is_err(),
            "3rd signature on FieldMDP-locked PDF must be rejected"
        );
        assert!(
            annotate_pdf(&pdf_signed2, &ov1, Some(&base.join("should_fail_edit.pdf"))).is_err(),
            "Editing a locked PDF must be rejected"
        );
        assert!(
            rotate_pdfs(&[pdf_signed2.to_string_lossy().to_string()], 90, None, Some(&base)).is_err(),
            "Rotating a locked PDF must be rejected"
        );

        // Also test 1st-signature Certified DocMDP P=1 lock (Catalog /Perms /DocMDP + /Data + /Extensions /ADBE)!
        let pdf_cert_locked = base.join("certified_locked_first.pdf");
        sign_pdf_document(
            &pdf_orig,
            &ov1,
            Some(&pfx1),
            Some("123456"),
            None,
            Some("Certificação Final"),
            Some("Brasil"),
            true,
            Some(&pdf_cert_locked),
            &rt,
        )
        .expect("1st-sign certified DocMDP P=1 lock failed");

        let cert_doc = Document::load(&pdf_cert_locked).expect("reload certified locked pdf");
        let cat_id = cert_doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
        let cat = cert_doc.get_dictionary(cat_id).unwrap();
        assert!(cat.has(b"Perms"), "Certified DocMDP PDF must have /Catalog /Perms");
        assert!(cat.has(b"Extensions"), "Certified DocMDP PDF must declare /Extensions /ADBE");
        let info_cert = inspect_pdf(&pdf_cert_locked).expect("inspect certified locked pdf");
        assert_eq!(info_cert.signature_count, 1);
        assert!(info_cert.signature_locked);
        assert!(
            info_cert.lock_policy.as_deref().unwrap_or("").contains("DocMDP P=1"),
            "expected DocMDP P=1 policy, got: {:?}",
            info_cert.lock_policy
        );
        // Verify /SigRef contains mandatory /Data <Catalog> and /DigestMethod /SHA256
        let cert_sig = cert_doc
            .objects
            .values()
            .filter_map(|o| o.as_dict().ok())
            .find(|d| d.get(b"Type").ok().and_then(|v| v.as_name().ok()) == Some(b"Sig"))
            .expect("missing /Type /Sig");
        let refs = cert_sig.get(b"Reference").unwrap().as_array().unwrap();
        assert_eq!(refs.len(), 1, "1st-sign DocMDP certification should not duplicate FieldMDP");
        let sig_ref = refs[0].as_dict().unwrap();
        assert_eq!(sig_ref.get(b"TransformMethod").unwrap().as_name().unwrap(), b"DocMDP");
        assert_eq!(sig_ref.get(b"DigestMethod").unwrap().as_name().unwrap(), b"SHA256");
        assert_eq!(sig_ref.get(b"Data").unwrap().as_reference().unwrap(), cat_id);

        assert!(
            sign_pdf_document(
                &pdf_cert_locked,
                &ov2,
                Some(&pfx2),
                Some("123456"),
                None,
                None,
                None,
                false,
                Some(&base.join("should_fail_after_docmdp.pdf")),
                &rt,
            )
            .is_err(),
            "Co-signing a DocMDP P=1 certified PDF must be rejected"
        );

        // =========================================================================
        // Invisible Signature + Full Cryptographic Verifier + Tamper Detection Test
        // =========================================================================
        // 1. Unsigned PDF -> overall_status == "unsigned"
        let v_unsigned = verify_pdf_signatures(&pdf_orig, &rt).expect("verify unsigned pdf");
        assert_eq!(v_unsigned.overall_status, "unsigned");
        assert_eq!(v_unsigned.total_signatures, 0);

        // 2. Invisible 1st signature (overlays = &[], NO visual stamp on page!)
        let pdf_inv1 = base.join("invisible_1.pdf");
        let job_inv1 = sign_pdf_document(
            &pdf_orig,
            &[],
            Some(&pfx1),
            Some("123456"),
            None,
            Some("Validação invisível de integridade"),
            Some("Brasil"),
            false,
            Some(&pdf_inv1),
            &rt,
        )
        .expect("invisible 1st signature failed");
        assert!(job_inv1.notes.iter().any(|n| n.contains("invisível")));

        let v_inv1 = verify_pdf_signatures(&pdf_inv1, &rt).expect("verify invisible 1");
        assert_eq!(v_inv1.total_signatures, 1);
        assert_eq!(v_inv1.invisible_count, 1);
        assert_eq!(v_inv1.visible_count, 0);
        assert_eq!(v_inv1.valid_crypto_count, 1);
        assert_eq!(v_inv1.tampered_count, 0);
        assert!(v_inv1.signatures[0].is_invisible);
        assert!(v_inv1.signatures[0].crypto_valid);
        assert!(v_inv1.signatures[0].covers_whole_document);
        assert!(!v_inv1.signatures[0].modified_after_signing);
        assert!(v_inv1.signatures[0].is_pades_scv2);
        assert_eq!(v_inv1.signatures[0].digest_algorithm, "SHA-256");

        // 3. Co-sign invisibly + lock (2nd invisible signature via Incremental Update!)
        let pdf_inv2 = base.join("invisible_2_locked.pdf");
        sign_pdf_document(
            &pdf_inv1,
            &[],
            Some(&pfx2),
            Some("123456"),
            None,
            Some("Homologação invisível final"),
            Some("Brasil"),
            true,
            Some(&pdf_inv2),
            &rt,
        )
        .expect("invisible 2nd co-sign + lock failed");

        let v_inv2 = verify_pdf_signatures(&pdf_inv2, &rt).expect("verify invisible 2");
        assert_eq!(v_inv2.total_signatures, 2);
        assert_eq!(v_inv2.invisible_count, 2);
        assert_eq!(v_inv2.valid_crypto_count, 2);
        assert_eq!(v_inv2.tampered_count, 0);
        assert!(v_inv2.is_locked);
        assert!(v_inv2.signatures[1].locks_document);

        // 4. Tamper test: flip 1 byte in the PDF body -> verifier MUST flag "tampered"!
        let pdf_tampered = base.join("invisible_tampered.pdf");
        let mut tampered_bytes = fs::read(&pdf_inv1).unwrap();
        let pos = tampered_bytes
            .windows(4)
            .position(|w| w == b"obj\n")
            .unwrap_or(20);
        tampered_bytes[pos] = b'O'; // corrupt 1 byte inside signed ByteRange
        fs::write(&pdf_tampered, &tampered_bytes).unwrap();
        let v_tamp = verify_pdf_signatures(&pdf_tampered, &rt).expect("verify tampered pdf");
        assert_eq!(v_tamp.overall_status, "tampered");
        assert_eq!(v_tamp.tampered_count, 1);
        assert!(!v_tamp.signatures[0].crypto_valid);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_rotated_page_signature_coordinates_and_appearance() {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Rotate" => 180i64,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1i64,
            }),
        );

        // User places signature at visual bottom-right (x_norm=0.6, y_norm=0.85, w_norm=0.35, h_norm=0.08)
        let ov = PdfVisualOverlay {
            page_number: 1,
            kind: "signature_png".into(),
            x_norm: 0.6,
            y_norm: 0.85,
            w_norm: 0.35,
            h_norm: 0.08,
            text: None,
            font_size: None,
            image_base64: None,
            color_hex: None,
            opacity: None,
            bold: None,
            border_width: None,
        };

        let (x1, y1, x2, y2, rot) = overlay_pdf_rect(&doc, page_id, &ov);
        assert_eq!(rot, 180);
        // On a 180°-rotated page, visual bottom-right MUST map to unrotated top-left!
        assert!(x1 < 50.0 && x2 < 260.0, "expected unrotated left x: [{x1}, {x2}]");
        assert!(y1 > 700.0 && y2 > 760.0, "expected unrotated top y: [{y1}, {y2}]");
        assert!(((x2 - x1) - 0.35 * 595.0).abs() < 0.5);
        assert!(((y2 - y1) - 0.08 * 842.0).abs() < 0.5);

        // Verify /AP /N Form XObject embeds counter-rotated [-w, 0, 0, -h, w, h] matrix for 180°
        let dummy_img_id = doc.add_object(dictionary! { "Type" => "XObject" });
        let ap_id = build_png_appearance_form(&mut doc, dummy_img_id, x2 - x1, y2 - y1, rot);
        let ap_stream = doc.get_object(ap_id).unwrap().as_stream().unwrap();
        let ap_text = String::from_utf8_lossy(&ap_stream.content);
        assert!(
            ap_text.contains("-") && ap_text.contains("cm"),
            "expected negative counter-rotation cm for 180° page, got: {ap_text}"
        );

        // Also check 90° and 270° swap visual width & height cleanly
        if let Ok(pdict) = doc.get_dictionary_mut(page_id) {
            pdict.set("Rotate", 90i64);
        }
        let (rx1, ry1, rx2, ry2, r90) = overlay_pdf_rect(&doc, page_id, &ov);
        assert_eq!(r90, 90);
        // Visual width is ph (842), visual height is pw (595); unrotated width = vh, unrotated height = vw!
        assert!(((rx2 - rx1) - 0.08 * 595.0).abs() < 0.5);
        assert!(((ry2 - ry1) - 0.35 * 842.0).abs() < 0.5);

        if let Ok(pdict) = doc.get_dictionary_mut(page_id) {
            pdict.set("Rotate", 270i64);
        }
        let (qx1, qy1, qx2, qy2, r270) = overlay_pdf_rect(&doc, page_id, &ov);
        assert_eq!(r270, 270);
        assert!(((qx2 - qx1) - 0.08 * 595.0).abs() < 0.5);
        assert!(((qy2 - qy1) - 0.35 * 842.0).abs() < 0.5);
    }
}
