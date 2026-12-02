pub mod commands;
pub mod domain;
pub mod engines;
pub mod platform;

use std::sync::Arc;

use crate::commands::AppState;
use crate::domain::storage::PortableStorage;
use crate::platform::windows::runtime::RuntimePaths;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let launch_args: Vec<String> = std::env::args().skip(1).collect();
    let runtime = Arc::new(RuntimePaths::discover());
    let storage = Arc::new(PortableStorage::new(runtime.data_dir.clone()));

    // Clean stale scratch files on startup
    runtime.cleanup_temp();

    let runtime_for_exit = Arc::clone(&runtime);
    let storage_for_exit = Arc::clone(&storage);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            runtime,
            storage,
            launch_args,
        })
        .on_window_event(move |_window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let cfg = storage_for_exit.load_config();
                if cfg.clean_temp_on_exit {
                    runtime_for_exit.cleanup_temp();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            // System / Portable / Installer
            commands::get_system_overview,
            commands::get_config,
            commands::save_config,
            commands::get_history,
            commands::clear_history,
            commands::get_recipes,
            commands::save_recipes,
            commands::inspect_files,
            commands::read_file_base64,
            commands::install_to_pc,
            commands::export_to_usb,
            commands::uninstall_from_pc,
            commands::toggle_context_menu,
            commands::reveal_in_explorer,
            commands::copy_file_to,
            commands::render_office_preview_pdf,
            // PDF Suite (Complete iLovePDF + Adobe Pro)
            commands::pdf_inspect,
            commands::pdf_merge,
            commands::pdf_split,
            commands::pdf_remove_pages,
            commands::pdf_extract_pages,
            commands::pdf_organize,
            commands::pdf_rotate,
            commands::pdf_crop,
            commands::pdf_repair,
            commands::pdf_compress,
            commands::pdf_from_images,
            commands::pdf_save_rendered_pages,
            commands::pdf_extract_images,
            commands::pdf_extract_text,
            commands::pdf_to_word,
            commands::pdf_to_pptx,
            commands::pdf_to_excel,
            commands::pdf_to_markdown,
            commands::pdf_ocr_searchable,
            commands::pdf_forms_inspect,
            commands::pdf_forms_fill,
            commands::pdf_diff,
            commands::pdf_stamp,
            commands::pdf_annotate,
            commands::pdf_inspect_certificate,
            commands::pdf_list_machine_certificates,
            commands::pdf_verify_signatures,
            commands::pdf_sign_document,
            commands::pdf_protect_unlock,
            commands::office_to_pdf,
            commands::html_to_pdf,
            // Image Suite
            commands::image_inspect,
            commands::image_process_batch,
            // Archive & Semantic Compression
            commands::archive_inspect,
            commands::archive_create,
            commands::archive_extract,
            // Media Suite
            commands::media_probe,
            commands::media_convert,
            commands::media_lossless,
            commands::media_to_gif,
            // Data, Privacy, Duplicates, Rename, QR, OCR
            commands::data_convert,
            commands::privacy_scrub_metadata,
            commands::scan_duplicates,
            commands::delete_duplicate_files,
            commands::rename_preview,
            commands::rename_apply,
            commands::qr_generate,
            commands::ocr_list_languages,
            commands::ocr_image,
            commands::ocr_clipboard,
            // Recipes / Pipelines
            commands::run_recipe,
        ])
        .run(tauri::generate_context!())
        .expect("erro ao iniciar Pandora");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engines::archive_engine::{create_archive, extract_archive, inspect_archive, ArchiveCreateOptions};
    use crate::engines::data_engine::{convert_data, find_duplicates, generate_qr_code, DataConvertOptions};
    use crate::engines::image_engine::{process_images_batch, ImageProcessOptions};
    use crate::engines::pdf_engine::{
        compress_pdf, diff_pdfs, images_to_pdf, inspect_pdf, merge_pdfs, organize_pdf, split_pdf,
        stamp_pdf, ImagesToPdfOptions, PageOrderSpec, PdfCompressOptions, PdfStampOptions,
    };
    use std::fs;

    fn make_test_png(path: &std::path::Path, w: u32, h: u32) {
        let mut img = image::RgbaImage::new(w, h);
        for (x, y, p) in img.enumerate_pixels_mut() {
            *p = image::Rgba([
                ((x * 3) % 255) as u8,
                ((y * 5) % 255) as u8,
                (((x + y) * 2) % 255) as u8,
                255,
            ]);
        }
        img.save(path).unwrap();
    }

    #[test]
    fn end_to_end_core_engines_work() {
        let rt = RuntimePaths::discover();
        let dir = rt.create_scoped_temp_dir("unit_suite").unwrap();

        // 1. Image Engine: PNG -> JPG + ICO + OxiPNG + Scan Enhance
        let png1 = dir.join("foto1.png");
        let png2 = dir.join("foto2.png");
        make_test_png(&png1, 400, 300);
        make_test_png(&png2, 400, 300);

        let img_job = process_images_batch(
            &[png1.to_string_lossy().to_string()],
            &ImageProcessOptions {
                target_format: "png".into(),
                png_level: 3,
                scan_enhance: true,
                output_dir: Some(dir.to_string_lossy().to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(img_job.output_files.len(), 1);

        let ico_job = process_images_batch(
            &[png1.to_string_lossy().to_string()],
            &ImageProcessOptions {
                target_format: "ico".into(),
                output_dir: Some(dir.to_string_lossy().to_string()),
                suffix: Some("_icon".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(std::path::Path::new(&ico_job.output_files[0]).exists());

        // 2. PDF Engine: Images -> PDF, Merge, Organize, Stamp, Compress, Split by Max MB, Diff
        let pdf1 = dir.join("doc1.pdf");
        let pdf2 = dir.join("doc2.pdf");
        images_to_pdf(
            &[png1.to_string_lossy().to_string(), png2.to_string_lossy().to_string()],
            &ImagesToPdfOptions {
                page_size: "a4".into(),
                margin_mm: 10.0,
                jpeg_quality: 85,
                scan_enhance: false,
                output_path: pdf1.to_string_lossy().to_string(),
            },
        )
        .unwrap();
        images_to_pdf(
            &[png2.to_string_lossy().to_string()],
            &ImagesToPdfOptions {
                page_size: "fit".into(),
                margin_mm: 0.0,
                jpeg_quality: 85,
                scan_enhance: false,
                output_path: pdf2.to_string_lossy().to_string(),
            },
        )
        .unwrap();

        let merged_pdf = dir.join("merged.pdf");
        merge_pdfs(
            &[pdf1.to_string_lossy().to_string(), pdf2.to_string_lossy().to_string()],
            &merged_pdf,
        )
        .unwrap();
        let inspected = inspect_pdf(&merged_pdf).unwrap();
        assert_eq!(inspected.page_count, 3);

        let org_pdf = dir.join("organized.pdf");
        organize_pdf(
            &merged_pdf,
            &[
                PageOrderSpec { page_number: 3, rotate_delta: 90 },
                PageOrderSpec { page_number: 1, rotate_delta: 0 },
            ],
            Some(&org_pdf),
        )
        .unwrap();
        assert_eq!(inspect_pdf(&org_pdf).unwrap().page_count, 2);

        let stamped = dir.join("stamped.pdf");
        stamp_pdf(
            &org_pdf,
            &PdfStampOptions {
                watermark_text: Some("CONFIDENCIAL PANDORA".into()),
                watermark_opacity: 0.25,
                watermark_angle: 45.0,
                watermark_size: 36.0,
                add_page_numbers: true,
                page_number_format: Some("Página {n} de {total}".into()),
                page_number_position: Some("bottom_center".into()),
                bates_prefix: Some("PROC-".into()),
                bates_start: Some(1),
                bates_digits: Some(5),
                output_path: Some(stamped.to_string_lossy().to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(stamped.exists());

        let comp = compress_pdf(
            &merged_pdf,
            &PdfCompressOptions {
                preset: "screen".into(),
                strip_metadata: true,
                prefer_ghostscript: false,
                output_path: Some(dir.join("compressed.pdf").to_string_lossy().to_string()),
            },
            &rt,
        )
        .unwrap();
        assert!(comp.output_bytes > 0);
        assert!(comp.output_bytes <= comp.input_bytes, "compress_pdf must NEVER inflate size!");

        // Optional real-world check on Downloads\sample-100-pages.pdf (read-only)
        let sample_100 = std::path::Path::new(r"C:\Users\Administrador\Downloads\sample-100-pages.pdf");
        if sample_100.exists() {
            for preset in ["screen", "ebook", "lossless"] {
                let out_file = dir.join(format!("sample100_{}.pdf", preset));
                let comp100 = compress_pdf(
                    sample_100,
                    &PdfCompressOptions {
                        preset: preset.into(),
                        strip_metadata: true,
                        prefer_ghostscript: false,
                        output_path: Some(out_file.to_string_lossy().to_string()),
                    },
                    &rt,
                )
                .expect("compress sample-100-pages");
                println!(
                    "sample-100-pages.pdf [{}]: {} bytes -> {} bytes ({:.1}% saved) notes={:?}",
                    preset, comp100.input_bytes, comp100.output_bytes, comp100.saved_percent, comp100.notes
                );
                assert!(
                    comp100.output_bytes <= comp100.input_bytes,
                    "sample-100-pages.pdf [{}] must NEVER come out heavier!",
                    preset
                );
                assert!(
                    comp100.output_bytes < comp100.input_bytes,
                    "sample-100-pages.pdf [{}] should achieve genuine compression!",
                    preset
                );
                let reloaded = inspect_pdf(&out_file).expect("re-inspect compressed sample-100-pages");
                assert_eq!(reloaded.page_count, 100);
            }
        }

        let split_res = split_pdf(
            &merged_pdf,
            "every_n",
            None,
            Some(2),
            None,
            Some(&dir.join("splits")),
        )
        .unwrap();
        assert_eq!(split_res.output_files.len(), 2);

        let diff = diff_pdfs(&pdf1, &merged_pdf).unwrap();
        assert_eq!(diff.pages_a, 2);
        assert_eq!(diff.pages_b, 3);

        // 3. Archive Engine: Semantic ZIP + 7z LZMA2 + Inspect + Extract
        let sem_zip = dir.join("semantic.zip");
        let arch_job = create_archive(
            &[png1.to_string_lossy().to_string(), merged_pdf.to_string_lossy().to_string()],
            &ArchiveCreateOptions {
                format: "zip".into(),
                compression_level: 9,
                password: None,
                encryption_mode: None,
                semantic_optimize: true,
                semantic_jpeg_quality: 78,
                split_volume_mb: None,
                output_path: sem_zip.to_string_lossy().to_string(),
            },
            &rt,
        )
        .unwrap();
        assert!(arch_job.output_bytes > 0);
        let arch_info = inspect_archive(&sem_zip).unwrap();
        assert_eq!(arch_info.file_count, 2);
        let ext_dir = dir.join("extracted");
        extract_archive(&sem_zip, &ext_dir, None).unwrap();
        assert!(ext_dir.join("foto1.png").exists());

        let seven_z = dir.join("pack.7z");
        create_archive(
            &[png1.to_string_lossy().to_string()],
            &ArchiveCreateOptions {
                format: "7z".into(),
                compression_level: 9,
                password: None,
                encryption_mode: None,
                semantic_optimize: false,
                semantic_jpeg_quality: 80,
                split_volume_mb: None,
                output_path: seven_z.to_string_lossy().to_string(),
            },
            &rt,
        )
        .unwrap();
        assert!(seven_z.exists());

        // 4. Data Engine: CSV (Latin-1 broken accents) -> XLSX -> JSON, Duplicates, QR Code
        let csv_path = dir.join("clientes.csv");
        let (latin1, _, _) = encoding_rs::WINDOWS_1252.encode("Nome;Cidade;Valor\nJoão;São Paulo;1500\nAção;Brasília;2300\n");
        fs::write(&csv_path, latin1).unwrap();

        let xlsx_path = dir.join("clientes.xlsx");
        convert_data(
            &csv_path,
            &DataConvertOptions {
                target_format: "xlsx".into(),
                csv_delimiter: None,
                excel_utf8_bom: true,
                output_path: Some(xlsx_path.to_string_lossy().to_string()),
            },
        )
        .unwrap();
        assert!(xlsx_path.exists());

        let json_path = dir.join("clientes.json");
        convert_data(
            &xlsx_path,
            &DataConvertOptions {
                target_format: "json".into(),
                csv_delimiter: None,
                excel_utf8_bom: false,
                output_path: Some(json_path.to_string_lossy().to_string()),
            },
        )
        .unwrap();
        let json_txt = fs::read_to_string(&json_path).unwrap();
        assert!(json_txt.contains("São Paulo"));
        assert!(json_txt.contains("Ação"));

        // Duplicate scan
        let dup_dir = dir.join("dups");
        fs::create_dir_all(&dup_dir).unwrap();
        fs::write(dup_dir.join("a.bin"), vec![42u8; 4096]).unwrap();
        fs::write(dup_dir.join("b.bin"), vec![42u8; 4096]).unwrap();
        let dups = find_duplicates(&dup_dir, 1024).unwrap();
        assert_eq!(dups.duplicate_groups.len(), 1);
        assert_eq!(dups.total_wasted_bytes, 4096);

        // QR Code
        let qr = generate_qr_code("https://pandora.suite.local", Some(&dir.join("qr.png"))).unwrap();
        assert!(qr.svg.contains("<svg"));
        assert!(dir.join("qr.png").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_merge_real_workspace_pdfs() {
        let p1 = std::path::Path::new(r"C:\ativa-project\TCE-GO_Tecnico_Controle_Externo_TI_Grade_Completa.pdf");
        let p2 = std::path::Path::new(r"C:\ativa-project\Termo_de_Referencia_Software_SST_Ativa.pdf");
        if !p1.exists() || !p2.exists() {
            println!("Sample PDFs not present, skipping");
            return;
        }
        let i1 = inspect_pdf(p1).expect("inspect p1");
        let i2 = inspect_pdf(p2).expect("inspect p2");
        println!("p1: {} pages (v{}, enc={}), p2: {} pages (v{}, enc={})",
            i1.page_count, i1.version, i1.encrypted, i2.page_count, i2.version, i2.encrypted);

        let rt = RuntimePaths::discover();
        let dir = rt.create_scoped_temp_dir("merge_real").unwrap();
        let out = dir.join("merged_real.pdf");
        let job = merge_pdfs(
            &[p1.to_string_lossy().to_string(), p2.to_string_lossy().to_string()],
            &out,
        ).expect("merge_pdfs failed");
        println!("Merged OK: {} bytes -> {} bytes ({} ms)", job.input_bytes, job.output_bytes, job.duration_ms);
        let im = inspect_pdf(&out).expect("re-load merged PDF failed");
        println!("Reloaded merged PDF: {} pages", im.page_count);
        assert_eq!(im.page_count, i1.page_count + i2.page_count);

        // Verify text extraction still works on pages from BOTH documents!
        let texts = crate::engines::pdf_engine::extract_pdf_text(&out).expect("extract_pdf_text");
        assert_eq!(texts.len(), im.page_count);

        // Test Remove Pages, Extract Pages, Rotate, Crop, Repair, PDF->Word/Excel/MD/PDF-A, Protect/Unlock!
        let removed_out = dir.join("removed.pdf");
        crate::engines::pdf_engine::remove_pages_pdf(p2, "1-2", Some(&removed_out)).expect("remove_pages");
        assert_eq!(inspect_pdf(&removed_out).unwrap().page_count, i2.page_count - 2);

        let ext_job = crate::engines::pdf_engine::extract_pages_pdf(p2, "1,3", false, None).expect("extract_pages");
        assert_eq!(inspect_pdf(std::path::Path::new(&ext_job.output_files[0])).unwrap().page_count, 2);
        let _ = fs::remove_file(&ext_job.output_files[0]);

        let rot_copy = dir.join("rot_src.pdf");
        fs::copy(p2, &rot_copy).unwrap();
        let rot_job = crate::engines::pdf_engine::rotate_pdfs(&[rot_copy.to_string_lossy().to_string()], 90, Some("1-2"), None).expect("rotate");
        let rot_info = inspect_pdf(std::path::Path::new(&rot_job.output_files[0])).unwrap();
        assert_eq!(rot_info.pages[0].rotation, 90);

        let crop_out = dir.join("cropped.pdf");
        crate::engines::pdf_engine::crop_pdf(
            p2,
            &crate::engines::pdf_engine::PdfCropOptions {
                top_mm: 10.0,
                bottom_mm: 10.0,
                left_mm: 10.0,
                right_mm: 10.0,
                page_ranges: None,
                output_path: Some(crop_out.to_string_lossy().to_string()),
            },
        ).expect("crop_pdf");
        assert!(inspect_pdf(&crop_out).unwrap().pages[0].width_pt < i2.pages[0].width_pt);

        // Repair with junk bytes prepended before %PDF-
        let damaged = dir.join("damaged.pdf");
        let mut raw = b"JUNK_HEADER_CORRUPTION_12345".to_vec();
        raw.extend_from_slice(&fs::read(p2).unwrap());
        fs::write(&damaged, raw).unwrap();
        let repaired = dir.join("repaired.pdf");
        crate::engines::pdf_engine::repair_pdf(&damaged, Some(&repaired), &rt).expect("repair_pdf");
        assert_eq!(inspect_pdf(&repaired).unwrap().page_count, i2.page_count);

        // PDF -> Excel, Markdown, PDF/A-2b, Protect + Unlock round-trip
        let xlsx_out = dir.join("out.xlsx");
        crate::engines::pdf_engine::pdf_to_excel(p2, Some(&xlsx_out)).expect("pdf_to_excel");
        assert!(fs::metadata(&xlsx_out).unwrap().len() > 500);

        let md_out = dir.join("out.md");
        crate::engines::pdf_engine::pdf_to_markdown(p2, Some(&md_out)).expect("pdf_to_markdown");
        assert!(fs::read_to_string(&md_out).unwrap().contains("## Página 1"));

        let pdfa_out = dir.join("out_pdfa.pdf");
        compress_pdf(
            p2,
            &PdfCompressOptions {
                preset: "pdfa".into(),
                strip_metadata: false,
                prefer_ghostscript: false,
                output_path: Some(pdfa_out.to_string_lossy().to_string()),
            },
            &rt,
        ).expect("pdf_to_pdfa");
        assert_eq!(inspect_pdf(&pdfa_out).unwrap().page_count, i2.page_count);

        // Protect & Unlock pure-Rust round-trip!
        let locked = dir.join("locked.pdf");
        crate::engines::pdf_engine::protect_or_unlock_pdf(p2, "protect", "pandora2026", Some(&locked), &rt)
            .expect("protect_pdf");
        let locked_info = inspect_pdf(&locked).expect("inspect locked");
        assert!(locked_info.encrypted);
        // Wrong password must fail
        assert!(crate::engines::pdf_engine::protect_or_unlock_pdf(&locked, "unlock", "wrongpass", None, &rt).is_err());
        // Right password must succeed
        let unlocked = dir.join("unlocked.pdf");
        crate::engines::pdf_engine::protect_or_unlock_pdf(&locked, "unlock", "pandora2026", Some(&unlocked), &rt)
            .expect("unlock_pdf");
        let unlocked_info = inspect_pdf(&unlocked).expect("inspect unlocked");
        assert!(!unlocked_info.encrypted);
        assert_eq!(unlocked_info.page_count, i2.page_count);

        // Forms inspection
        let _ = crate::engines::pdf_engine::inspect_pdf_forms(p2).expect("inspect_forms");

        // Benchmark & verify split_pdf(max_mb) on BOTH real PDFs (v1.4 39 pages & v1.7 16 pages)!
        let split_dir_1 = dir.join("split_tce_mb");
        let split_tce = split_pdf(p1, "max_mb", None, None, Some(0.4), Some(&split_dir_1))
            .expect("split_pdf max_mb on TCE-GO failed");
        println!(
            "split_pdf(max_mb=0.4) TCE-GO (39p): {} volumes in {} ms (notes: {:?})",
            split_tce.output_files.len(),
            split_tce.duration_ms,
            split_tce.notes
        );
        assert!(split_tce.output_files.len() >= 2);
        let mut total_split_pages = 0usize;
        for vf in &split_tce.output_files {
            let vinfo = inspect_pdf(std::path::Path::new(vf)).expect("inspect split volume");
            total_split_pages += vinfo.page_count;
        }
        assert_eq!(total_split_pages, i1.page_count);
        assert!(split_tce.duration_ms < 10_000, "split_pdf max_mb too slow: {} ms", split_tce.duration_ms);

        let split_dir_2 = dir.join("split_termo_mb");
        let split_termo = split_pdf(p2, "max_mb", None, None, Some(0.08), Some(&split_dir_2))
            .expect("split_pdf max_mb on Termo failed");
        println!(
            "split_pdf(max_mb=0.08) Termo (16p): {} volumes in {} ms",
            split_termo.output_files.len(),
            split_termo.duration_ms
        );
        let mut termo_pages = 0usize;
        for vf in &split_termo.output_files {
            termo_pages += inspect_pdf(std::path::Path::new(vf)).unwrap().page_count;
        }
        assert_eq!(termo_pages, i2.page_count);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_pptx_ooxml_and_pkcs7_signing_and_edit_overlays() {
        use base64::Engine as _;
        use crate::engines::pdf_engine::{
            annotate_pdf, inspect_pfx_certificate, pdf_pages_to_pptx, sign_pdf_document,
            PdfVisualOverlay, RenderedPageInput,
        };
        use crate::platform::windows::runtime::hidden_command;

        let rt = RuntimePaths::discover();
        let dir = rt.create_scoped_temp_dir("pptx_sig_edit").unwrap();

        // Build 2-page PDF + JPEG slide samples
        let png1 = dir.join("p1.png");
        make_test_png(&png1, 480, 270);
        let jpg_bytes = crate::engines::image_engine::encode_jpeg_bytes(
            &image::open(&png1).unwrap(),
            85,
        )
        .unwrap();
        let jpg_b64 = format!(
            "data:image/jpeg;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&jpg_bytes)
        );
        let png_b64 = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(fs::read(&png1).unwrap())
        );

        let pdf_src = dir.join("base.pdf");
        images_to_pdf(
            &[png1.to_string_lossy().to_string(), png1.to_string_lossy().to_string()],
            &ImagesToPdfOptions {
                page_size: "a4".into(),
                margin_mm: 8.0,
                jpeg_quality: 85,
                scan_enhance: false,
                output_path: pdf_src.to_string_lossy().to_string(),
            },
        )
        .unwrap();

        // 1. Validate OOXML PPTX generation (every mandatory PowerPoint part present)
        let pptx_out = dir.join("valid_slides.pptx");
        let pptx_job = pdf_pages_to_pptx(
            &pdf_src,
            &[
                RenderedPageInput {
                    page_number: 1,
                    width: 1280,
                    height: 720,
                    image_base64: jpg_b64.clone(),
                },
                RenderedPageInput {
                    page_number: 2,
                    width: 1280,
                    height: 720,
                    image_base64: jpg_b64,
                },
            ],
            Some(&pptx_out),
        )
        .expect("pdf_pages_to_pptx failed");
        assert!(pptx_job.output_bytes > 1000);

        let zfile = fs::File::open(&pptx_out).unwrap();
        let mut zar = zip::ZipArchive::new(zfile).unwrap();
        for required in [
            "[Content_Types].xml",
            "_rels/.rels",
            "docProps/core.xml",
            "docProps/app.xml",
            "ppt/presentation.xml",
            "ppt/_rels/presentation.xml.rels",
            "ppt/presProps.xml",
            "ppt/viewProps.xml",
            "ppt/tableStyles.xml",
            "ppt/theme/theme1.xml",
            "ppt/slideMasters/slideMaster1.xml",
            "ppt/slideMasters/_rels/slideMaster1.xml.rels",
            "ppt/slideLayouts/slideLayout1.xml",
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            "ppt/slides/slide1.xml",
            "ppt/slides/_rels/slide1.xml.rels",
            "ppt/slides/slide2.xml",
            "ppt/slides/_rels/slide2.xml.rels",
            "ppt/media/image1.jpeg",
            "ppt/media/image2.jpeg",
        ] {
            assert!(zar.by_name(required).is_ok(), "Missing OOXML part: {}", required);
        }

        // 2. Validate rich exclusive Edit PDF overlays (text, highlight, rect, whiteout, image_png)
        let edited_out = dir.join("edited.pdf");
        annotate_pdf(
            &pdf_src,
            &[
                PdfVisualOverlay {
                    page_number: 1,
                    kind: "whiteout".into(),
                    x_norm: 0.1,
                    y_norm: 0.1,
                    w_norm: 0.3,
                    h_norm: 0.05,
                    text: None,
                    font_size: None,
                    image_base64: None,
                    color_hex: None,
                    opacity: None,
                    bold: None,
                    border_width: None,
                },
                PdfVisualOverlay {
                    page_number: 1,
                    kind: "text".into(),
                    x_norm: 0.1,
                    y_norm: 0.1,
                    w_norm: 0.3,
                    h_norm: 0.06,
                    text: Some("Linha 1\nLinha 2".into()),
                    font_size: Some(14.0),
                    image_base64: None,
                    color_hex: Some("#1d4ed8".into()),
                    opacity: None,
                    bold: Some(true),
                    border_width: None,
                },
                PdfVisualOverlay {
                    page_number: 1,
                    kind: "highlight".into(),
                    x_norm: 0.1,
                    y_norm: 0.25,
                    w_norm: 0.4,
                    h_norm: 0.04,
                    text: None,
                    font_size: None,
                    image_base64: None,
                    color_hex: Some("#facc15".into()),
                    opacity: Some(0.35),
                    bold: None,
                    border_width: None,
                },
                PdfVisualOverlay {
                    page_number: 2,
                    kind: "rect".into(),
                    x_norm: 0.2,
                    y_norm: 0.2,
                    w_norm: 0.3,
                    h_norm: 0.15,
                    text: None,
                    font_size: None,
                    image_base64: None,
                    color_hex: Some("#dc2626".into()),
                    opacity: None,
                    bold: None,
                    border_width: Some(2.5),
                },
            ],
            Some(&edited_out),
        )
        .expect("annotate_pdf rich overlays failed");
        assert_eq!(inspect_pdf(&edited_out).unwrap().page_count, 2);

        // 3. Generate temporary self-signed A1 .pfx, inspect it, sign PDF cryptographically (PKCS#7), and verify ByteRange CMS!
        let pfx_path = dir.join("test_a1.pfx");
        let pfx_pass = "PandoraTest2026!";
        let mk_pfx = hidden_command("powershell")
            .env("PANDORA_TEST_PFX", pfx_path.to_string_lossy().to_string())
            .env("PANDORA_TEST_PWD", pfx_pass)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                r#"
$ErrorActionPreference = 'Stop'
$cert = New-SelfSignedCertificate -Subject 'CN=Pandora Test Signer' -Type CodeSigningCert -KeySpec Signature -KeyExportPolicy Exportable -CertStoreLocation 'Cert:\CurrentUser\My'
try {
    $sec = ConvertTo-SecureString -String $env:PANDORA_TEST_PWD -Force -AsPlainText
    Export-PfxCertificate -Cert $cert -FilePath $env:PANDORA_TEST_PFX -Password $sec | Out-Null
} finally {
    Remove-Item -Path "Cert:\CurrentUser\My\$($cert.Thumbprint)" -Force -ErrorAction SilentlyContinue
}
"#,
            ])
            .output()
            .expect("spawn powershell for test pfx");
        assert!(
            mk_pfx.status.success() && pfx_path.exists(),
            "failed to create temp pfx: {}",
            String::from_utf8_lossy(&mk_pfx.stderr)
        );

        let cert_info = inspect_pfx_certificate(&pfx_path, pfx_pass).expect("inspect_pfx_certificate");
        assert!(cert_info.subject_cn.contains("Pandora Test Signer"));
        assert!(cert_info.has_private_key);
        assert!(cert_info.is_valid_now);
        assert!(inspect_pfx_certificate(&pfx_path, "wrong-password").is_err());

        let signed_out = dir.join("signed_pkcs7.pdf");
        let sign_job = sign_pdf_document(
            &pdf_src,
            &[PdfVisualOverlay {
                page_number: 1,
                kind: "signature_png".into(),
                x_norm: 0.5,
                y_norm: 0.75,
                w_norm: 0.35,
                h_norm: 0.12,
                text: None,
                font_size: None,
                image_base64: Some(png_b64),
                color_hex: None,
                opacity: None,
                bold: None,
                border_width: None,
            }],
            Some(&pfx_path),
            Some(pfx_pass),
            None,
            Some("Aprovação contratual"),
            Some("Goiânia, BR"),
            false,
            Some(&signed_out),
            &rt,
        )
        .expect("sign_pdf_document failed");
        println!("Signed PDF: {} bytes, notes={:?}", sign_job.output_bytes, sign_job.notes);
        assert_eq!(inspect_pdf(&signed_out).unwrap().page_count, 2);

        // Cryptographically verify the embedded PKCS#7 CMS signature over the exact PDF /ByteRange!
        let verify_cms = hidden_command("powershell")
            .env("PANDORA_SIGNED_PDF", signed_out.to_string_lossy().to_string())
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                r#"
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$raw = [System.IO.File]::ReadAllBytes($env:PANDORA_SIGNED_PDF)
$txt = [System.Text.Encoding]::GetEncoding('ISO-8859-1').GetString($raw)
$m = [regex]::Match($txt, '/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]')
if (-not $m.Success) { throw 'ByteRange not found' }
$o1 = [int]$m.Groups[1].Value; $l1 = [int]$m.Groups[2].Value
$o2 = [int]$m.Groups[3].Value; $l2 = [int]$m.Groups[4].Value
$hexStr = $txt.Substring($o1 + $l1 + 1, ($o2 - ($o1 + $l1)) - 2).TrimEnd('0')
if ($hexStr.Length % 2 -ne 0) { $hexStr += '0' }
$der = New-Object byte[] ($hexStr.Length / 2)
for ($i = 0; $i -lt $der.Length; $i++) { $der[$i] = [Convert]::ToByte($hexStr.Substring($i*2, 2), 16) }
$payload = New-Object byte[] ($l1 + $l2)
[Array]::Copy($raw, $o1, $payload, 0, $l1)
[Array]::Copy($raw, $o2, $payload, $l1, $l2)
$ci = New-Object System.Security.Cryptography.Pkcs.ContentInfo(,$payload)
$cms = New-Object System.Security.Cryptography.Pkcs.SignedCms($ci, $true)
$cms.Decode($der)
$cms.CheckSignature($true)
Write-Host "CMS_CRYPTO_VERIFIED_OK Signer=$($cms.SignerInfos[0].Certificate.Subject)"
"#,
            ])
            .output()
            .expect("verify cms");
        println!("CMS Verify STDOUT: {}", String::from_utf8_lossy(&verify_cms.stdout));
        assert!(
            verify_cms.status.success(),
            "PKCS#7 ByteRange verification failed: {}",
            String::from_utf8_lossy(&verify_cms.stderr)
        );

        // 4. Verify PDF protect + unlock with exact 75-char password (classic XRef + Hex strings!)
        let long_pwd = "68465105648906156150sadf65 ad64asfd5 40afd5 40saf654 5654 36405456we 0rt as";
        let locked_long = dir.join("locked_long.pdf");
        crate::engines::pdf_engine::protect_or_unlock_pdf(
            &pdf_src,
            "protect",
            long_pwd,
            Some(&locked_long),
            &rt,
        )
        .expect("protect with 75-char password failed");
        let locked_raw = fs::read(&locked_long).unwrap();
        assert!(
            locked_raw.windows(6).any(|w| w == b"\nxref\n")
                || locked_raw.windows(8).any(|w| w == b"\r\nxref\r\n"),
            "Encrypted PDF must use classic CrossReferenceTable for Edge/Adobe compatibility"
        );
        let unlocked_long = dir.join("unlocked_long.pdf");
        crate::engines::pdf_engine::protect_or_unlock_pdf(
            &locked_long,
            "unlock",
            long_pwd,
            Some(&unlocked_long),
            &rt,
        )
        .expect("unlock with 75-char password failed");
        assert_eq!(inspect_pdf(&unlocked_long).unwrap().page_count, 2);

        // 5. Verify Windows-Explorer-compatible ZipCrypto archive creation + extraction round-trip!
        let zip_win = dir.join("win_compat.zip");
        create_archive(
            &[pdf_src.to_string_lossy().to_string()],
            &ArchiveCreateOptions {
                format: "zip".into(),
                compression_level: 6,
                password: Some("SenhaWin2026!".into()),
                encryption_mode: Some("zipcrypto".into()),
                semantic_optimize: false,
                semantic_jpeg_quality: 80,
                split_volume_mb: None,
                output_path: zip_win.to_string_lossy().to_string(),
            },
            &rt,
        )
        .expect("zipcrypto create_archive failed");
        let zip_ext = dir.join("win_compat_out");
        extract_archive(&zip_win, &zip_ext, Some("SenhaWin2026!"))
            .expect("zipcrypto extract_archive failed");
        assert!(zip_ext.join("base.pdf").exists());
        assert_eq!(
            fs::metadata(zip_ext.join("base.pdf")).unwrap().len(),
            fs::metadata(&pdf_src).unwrap().len()
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
