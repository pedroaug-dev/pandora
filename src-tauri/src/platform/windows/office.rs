use std::path::{Path, PathBuf};

use crate::domain::error::{PandoraError, PandoraResult};
use crate::platform::windows::runtime::hidden_command;

#[cfg(windows)]
struct ScopedWordPdfWarningGuard {
    restores: Vec<(String, Option<u32>)>,
}

#[cfg(windows)]
impl ScopedWordPdfWarningGuard {
    /// Temporarily sets `DisableConvertPdfWarning = 1` under `HKCU\Software\Microsoft\Office\<ver>\Word\Options`
    /// so MS Word opens and converts PDFs completely silently without showing the interactive
    /// "Agora o Word converterá o PDF..." dialog, restoring the user's original preference on drop.
    fn acquire() -> Self {
        use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
        use winreg::RegKey;

        let mut restores = Vec::new();
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let mut versions: Vec<String> = Vec::new();
        if let Ok(office_key) = hkcu.open_subkey_with_flags(r"Software\Microsoft\Office", KEY_READ) {
            for name in office_key.enum_keys().flatten() {
                if name.chars().next().is_some_and(|c| c.is_ascii_digit()) && name.contains('.') {
                    versions.push(name);
                }
            }
        }
        if versions.is_empty() {
            versions.push("16.0".to_string());
        }

        for ver in versions {
            let subkey_path = format!(r"Software\Microsoft\Office\{}\Word\Options", ver);
            if let Ok((key, _)) = hkcu.create_subkey(&subkey_path) {
                let prev: Option<u32> = key.get_value("DisableConvertPdfWarning").ok();
                if prev != Some(1) {
                    if let Ok(wkey) = hkcu.open_subkey_with_flags(&subkey_path, KEY_WRITE) {
                        if wkey.set_value("DisableConvertPdfWarning", &1u32).is_ok() {
                            restores.push((subkey_path, prev));
                        }
                    }
                }
            }
        }
        Self { restores }
    }
}

#[cfg(windows)]
impl Drop for ScopedWordPdfWarningGuard {
    fn drop(&mut self) {
        use winreg::enums::{HKEY_CURRENT_USER, KEY_WRITE};
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        for (subkey_path, prev) in &self.restores {
            if let Ok(key) = hkcu.open_subkey_with_flags(subkey_path, KEY_WRITE) {
                match prev {
                    Some(v) => {
                        let _ = key.set_value("DisableConvertPdfWarning", v);
                    }
                    None => {
                        let _ = key.delete_value("DisableConvertPdfWarning");
                    }
                }
            }
        }
    }
}

pub fn detect_ms_office_apps() -> Vec<String> {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_LOCAL_MACHINE;
        use winreg::RegKey;
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        let mut apps = Vec::new();
        for (exe, label) in [
            ("WINWORD.EXE", "Word"),
            ("EXCEL.EXE", "Excel"),
            ("POWERPNT.EXE", "PowerPoint"),
        ] {
            let key = format!(
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{}",
                exe
            );
            if hklm.open_subkey(&key).is_ok() {
                apps.push(label.to_string());
            }
        }
        apps
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

pub fn find_portable_libreoffice(modules_dir: &Path) -> Option<PathBuf> {
    let candidates = [
        modules_dir.join("office").join("program").join("soffice.exe"),
        modules_dir
            .join("office")
            .join("App")
            .join("libreoffice")
            .join("program")
            .join("soffice.exe"),
        modules_dir.join("office").join("soffice.exe"),
    ];
    for c in candidates {
        if c.exists() {
            return Some(c);
        }
    }
    None
}

pub fn find_system_edge() -> Option<PathBuf> {
    find_headless_browsers().into_iter().next().map(|(_, p)| p)
}

/// Discovers all installed Chromium-based browsers on Windows in priority order
/// (Microsoft Edge built-in -> Google Chrome -> Brave) for zero-byte HTML/URL to PDF rendering.
pub fn find_headless_browsers() -> Vec<(&'static str, PathBuf)> {
    let local_app = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let mut candidates: Vec<(&'static str, PathBuf)> = vec![
        (
            "Microsoft Edge Headless",
            PathBuf::from(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        ),
        (
            "Microsoft Edge Headless",
            PathBuf::from(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
        ),
        (
            "Google Chrome Headless",
            PathBuf::from(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        ),
        (
            "Google Chrome Headless",
            PathBuf::from(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
        ),
        (
            "Brave Headless",
            PathBuf::from(r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"),
        ),
    ];
    if !local_app.is_empty() {
        candidates.push((
            "Microsoft Edge Headless",
            PathBuf::from(&local_app).join(r"Microsoft\Edge\Application\msedge.exe"),
        ));
        candidates.push((
            "Google Chrome Headless",
            PathBuf::from(&local_app).join(r"Google\Chrome\Application\chrome.exe"),
        ));
        candidates.push((
            "Brave Headless",
            PathBuf::from(&local_app).join(r"BraveSoftware\Brave-Browser\Application\brave.exe"),
        ));
    }

    let mut found = Vec::new();
    let mut seen_names = std::collections::HashSet::new();
    for (name, path) in candidates {
        if path.exists() && seen_names.insert(name) {
            found.push((name, path));
        }
    }
    found
}

/// Converts Word (.doc/.docx), Excel (.xls/.xlsx), or PowerPoint (.ppt/.pptx) to PDF
/// via zero-byte native MS Office COM automation, or portable LibreOffice fallback.
pub fn convert_office_to_pdf(
    input_path: &Path,
    output_pdf: &Path,
    modules_dir: &Path,
) -> PandoraResult<String> {
    if !input_path.exists() {
        return Err(PandoraError::NotFound(
            input_path.to_string_lossy().to_string(),
        ));
    }

    let ext = input_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let abs_in = std::fs::canonicalize(input_path).unwrap_or_else(|_| input_path.to_path_buf());
    let in_str = abs_in
        .to_string_lossy()
        .strip_prefix(r"\\?\")
        .unwrap_or(&abs_in.to_string_lossy())
        .to_string();
    let out_str = output_pdf.to_string_lossy().to_string();

    if let Some(parent) = output_pdf.parent() {
        std::fs::create_dir_all(parent)?;
    }

    // Strategy 1: Portable LibreOffice module
    if let Some(soffice) = find_portable_libreoffice(modules_dir) {
        let out_dir = output_pdf.parent().unwrap_or_else(|| Path::new("."));
        let status = hidden_command(&soffice)
            .args([
                "--headless",
                "--convert-to",
                "pdf",
                "--outdir",
                &out_dir.to_string_lossy(),
                &in_str,
            ])
            .output()?;
        if status.status.success() {
            let expected = out_dir.join(
                input_path
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_string()
                    + ".pdf",
            );
            if expected.exists() && expected != output_pdf {
                let _ = std::fs::rename(&expected, output_pdf);
            }
            if output_pdf.exists() {
                return Ok("LibreOffice Portátil".to_string());
            }
        }
    }

    // Strategy 2: Zero-byte native Microsoft Office COM Automation
    let in_esc = in_str.replace('\'', "''");
    let out_esc = out_str.replace('\'', "''");

    let ps = match ext.as_str() {
        "doc" | "docx" | "rtf" | "odt" => format!(
            r#"
$ErrorActionPreference = 'Stop'
$app = New-Object -ComObject Word.Application
$app.Visible = $false
$app.ScreenUpdating = $false
$app.DisplayAlerts = 0
$app.AutomationSecurity = 3
try {{ $app.Options.ConfirmConversions = $false }} catch {{}}
$doc = $null
try {{
    $doc = $app.Documents.Open('{in_p}', $false, $true, $false)
    $doc.ExportAsFixedFormat('{out_p}', 17)
    $doc.Close($false)
}} finally {{
    if ($doc -ne $null) {{ [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($doc) }}
    $app.Quit()
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($app)
}}
"#,
            in_p = in_esc,
            out_p = out_esc
        ),
        "xls" | "xlsx" | "xlsm" => format!(
            r#"
$ErrorActionPreference = 'Stop'
$app = New-Object -ComObject Excel.Application
$app.Visible = $false
$app.ScreenUpdating = $false
$app.DisplayAlerts = $false
$app.AskToUpdateLinks = $false
$app.AutomationSecurity = 3
$wb = $null
try {{
    $wb = $app.Workbooks.Open('{in_p}', 0, $true)
    $wb.ExportAsFixedFormat(0, '{out_p}')
    $wb.Close($false)
}} finally {{
    if ($wb -ne $null) {{ [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) }}
    $app.Quit()
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($app)
}}
"#,
            in_p = in_esc,
            out_p = out_esc
        ),
        "ppt" | "pptx" => format!(
            r#"
$ErrorActionPreference = 'Stop'
$app = New-Object -ComObject PowerPoint.Application
try {{ $app.DisplayAlerts = 1 }} catch {{}}
try {{ $app.AutomationSecurity = 3 }} catch {{}}
$pres = $null
try {{
    $pres = $app.Presentations.Open('{in_p}', -1, 0, 0)
    $pres.SaveAs('{out_p}', 32)
    $pres.Close()
}} finally {{
    if ($pres -ne $null) {{ [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($pres) }}
    $app.Quit()
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($app)
}}
"#,
            in_p = in_esc,
            out_p = out_esc
        ),
        _ => {
            return Err(PandoraError::InvalidInput(format!(
                "Formato Office não suportado para PDF: .{}",
                ext
            )))
        }
    };

    let out = hidden_command("powershell")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &ps])
        .output()?;

    if out.status.success() && output_pdf.exists() {
        Ok("Microsoft Office Nativo".to_string())
    } else {
        Err(PandoraError::MissingEngine {
            engine: "Office → PDF".to_string(),
            hint: "Microsoft Office não encontrado neste PC e módulo modules/office/ ausente.".to_string(),
        })
    }
}

/// Converts a PDF to editable Microsoft Word (.docx) with full layout reflow using native MS Word COM.
/// Returns Ok(true) if MS Word succeeded, Ok(false) if Word is unavailable (caller uses pure-Rust DOCX fallback).
pub fn try_convert_pdf_to_word_via_com(input_pdf: &Path, output_docx: &Path) -> PandoraResult<bool> {
    if !detect_ms_office_apps().iter().any(|a| a == "Word") {
        return Ok(false);
    }

    #[cfg(windows)]
    let _pdf_warning_guard = ScopedWordPdfWarningGuard::acquire();

    let abs_in = std::fs::canonicalize(input_pdf).unwrap_or_else(|_| input_pdf.to_path_buf());
    let in_str = abs_in
        .to_string_lossy()
        .strip_prefix(r"\\?\")
        .unwrap_or(&abs_in.to_string_lossy())
        .replace('\'', "''");
    let out_str = output_docx.to_string_lossy().replace('\'', "''");

    let ps = format!(
        r#"
$ErrorActionPreference = 'Stop'
$app = New-Object -ComObject Word.Application
$app.Visible = $false
$app.ScreenUpdating = $false
$app.DisplayAlerts = 0
$app.AutomationSecurity = 3
try {{ $app.Options.ConfirmConversions = $false }} catch {{}}
$doc = $null
try {{
    $doc = $app.Documents.Open('{in_p}', $false, $true, $false)
    $doc.SaveAs2('{out_p}', 16)
    $doc.Close($false)
}} finally {{
    if ($doc -ne $null) {{ [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($doc) }}
    $app.Quit()
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($app)
}}
"#,
        in_p = in_str,
        out_p = out_str
    );

    let out = hidden_command("powershell")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &ps])
        .output()?;

    Ok(out.status.success() && output_docx.exists())
}

/// Encodes a Windows filesystem path into a standards-compliant `file:///` URI,
/// safely percent-encoding spaces, `#`, `%`, `?`, and UTF-8 accented characters.
fn path_to_file_url(path: &Path) -> String {
    let abs = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let raw = abs.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let forward = stripped.replace('\\', "/");

    let mut out = String::from("file:///");
    for (idx, seg) in forward.split('/').enumerate() {
        if idx > 0 {
            out.push('/');
        }
        // Keep Windows drive letter (e.g. "C:") unencoded
        if idx == 0 && seg.len() == 2 && seg.as_bytes()[0].is_ascii_alphabetic() && seg.as_bytes()[1] == b':' {
            out.push_str(seg);
            continue;
        }
        for &b in seg.as_bytes() {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                out.push(b as char);
            } else {
                use std::fmt::Write as _;
                let _ = write!(out, "%{:02X}", b);
            }
        }
    }
    out
}

/// Detects whether a user-entered string looks like a web URL (even without `https://`,
/// e.g. `www.gov.br`, `example.com/page`, `localhost:3000`).
pub fn looks_like_web_url(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.contains('\n') || s.contains('\r') || s.contains(' ') {
        return false;
    }
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return true;
    }
    // Reject obvious Windows paths like C:\... or \\server\...
    if s.starts_with('\\') || (s.len() >= 2 && s.as_bytes()[0].is_ascii_alphabetic() && s.as_bytes()[1] == b':') {
        return false;
    }
    if lower.starts_with("www.") || lower.starts_with("localhost") {
        return true;
    }
    // Domain-like pattern: host.tld(/path...) with no backslashes
    if !s.contains('\\') {
        let host = s.split('/').next().unwrap_or("");
        let host_no_port = host.split(':').next().unwrap_or("");
        if let Some((_, tld)) = host_no_port.rsplit_once('.') {
            if !host_no_port.starts_with('.')
                && tld.len() >= 2
                && tld.len() <= 12
                && tld.bytes().all(|b| b.is_ascii_alphabetic())
                && !matches!(tld.to_ascii_lowercase().as_str(), "html" | "htm" | "pdf" | "txt")
            {
                return true;
            }
        }
    }
    false
}

fn normalize_web_url(raw: &str) -> String {
    let s = raw.trim();
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        s.to_string()
    } else if lower.starts_with("localhost") || lower.starts_with("127.0.0.1") {
        format!("http://{}", s)
    } else {
        format!("https://{}", s)
    }
}

fn extract_clean_browser_error(stderr: &str) -> String {
    let meaningful: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|l| {
            !l.is_empty()
                && !l.contains("fallback_task_provider.cc")
                && !l.contains("DevTools listening")
                && !l.contains("DEPRECATED_ENDPOINT")
                && !l.contains("Passthrough is not supported")
                && !l.contains("edge_auth")
                && !l.contains("google_apis")
                && !l.contains("registration_request")
        })
        .take(3)
        .collect();
    meaningful.join(" | ")
}

fn is_valid_nonempty_pdf(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if meta.len() < 128 {
        return false;
    }
    let Ok(mut f) = std::fs::File::open(path) else {
        return false;
    };
    use std::io::Read as _;
    let mut head = [0u8; 5];
    f.read_exact(&mut head).is_ok() && &head == b"%PDF-"
}

/// Converts a local HTML file, raw HTML snippet, or web URL to a pixel-perfect PDF
/// using an isolated Chromium Headless profile (Microsoft Edge -> Google Chrome -> Brave fallback).
/// Always uses a unique `--user-data-dir` so an already-open Edge/Chrome window NEVER hijacks
/// the headless invocation or exits silently without writing the PDF.
pub fn convert_html_to_pdf(
    source: &str,
    is_raw_html: bool,
    output_pdf: &Path,
    temp_dir: &Path,
) -> PandoraResult<String> {
    let browsers = find_headless_browsers();
    if browsers.is_empty() {
        return Err(PandoraError::MissingEngine {
            engine: "Microsoft Edge / Google Chrome".into(),
            hint: "Nenhum navegador Chromium (Edge, Chrome ou Brave) foi encontrado para renderizar HTML para PDF.".into(),
        });
    }

    if let Some(p) = output_pdf.parent() {
        std::fs::create_dir_all(p)?;
    }
    std::fs::create_dir_all(temp_dir)?;

    let trimmed = source.trim();
    if trimmed.is_empty() {
        return Err(PandoraError::InvalidInput(
            "Informe um arquivo .html, código HTML ou endereço URL válido.".into(),
        ));
    }

    let mut temp_html: Option<PathBuf> = None;
    let is_remote_url: bool;
    let target_url = if is_raw_html {
        is_remote_url = false;
        let html_path = temp_dir.join(format!("html2pdf_{}.html", uuid::Uuid::new_v4().simple()));
        std::fs::write(&html_path, source)?;
        let url = path_to_file_url(&html_path);
        temp_html = Some(html_path);
        url
    } else if trimmed.to_ascii_lowercase().starts_with("file:///") {
        is_remote_url = false;
        trimmed.to_string()
    } else if Path::new(trimmed).is_file() {
        is_remote_url = false;
        path_to_file_url(Path::new(trimmed))
    } else if looks_like_web_url(trimmed) {
        is_remote_url = true;
        normalize_web_url(trimmed)
    } else {
        return Err(PandoraError::NotFound(format!(
            "Arquivo HTML não encontrado ou URL inválida: {}",
            trimmed
        )));
    };

    // Strip any \\?\ prefix from output path so Chromium --print-to-pdf writes reliably
    let out_raw = output_pdf.to_string_lossy();
    let out_abs = out_raw.strip_prefix(r"\\?\").unwrap_or(&out_raw).to_string();

    let mut last_err = String::new();
    let mut succeeded_engine: Option<String> = None;

    'outer: for (engine_name, bin_path) in &browsers {
        for headless_flag in ["--headless=new", "--headless"] {
            let _ = std::fs::remove_file(output_pdf);
            let profile_dir = temp_dir.join(format!("edge_prof_{}", uuid::Uuid::new_v4().simple()));
            let _ = std::fs::create_dir_all(&profile_dir);
            let prof_raw = profile_dir.to_string_lossy();
            let prof_str = prof_raw.strip_prefix(r"\\?\").unwrap_or(&prof_raw).to_string();

            let mut args: Vec<String> = vec![
                headless_flag.to_string(),
                format!("--user-data-dir={}", prof_str),
                "--no-first-run".into(),
                "--no-default-browser-check".into(),
                "--disable-gpu".into(),
                "--disable-extensions".into(),
                "--disable-sync".into(),
                "--disable-popup-blocking".into(),
                "--disable-features=Translate,msEdgeAccountConsistency".into(),
                "--mute-audio".into(),
                "--window-size=1280,900".into(),
                "--run-all-compositor-stages-before-draw".into(),
                "--no-pdf-header-footer".into(),
                "--print-to-pdf-no-header".into(),
                format!("--print-to-pdf={}", out_abs),
            ];
            if is_remote_url {
                args.push("--virtual-time-budget=10000".into());
            } else {
                args.push("--disable-background-networking".into());
                args.push("--allow-file-access-from-files".into());
                args.push("--virtual-time-budget=3000".into());
            }
            args.push(target_url.clone());

            let run_res = hidden_command(bin_path).args(&args).output();
            let _ = std::fs::remove_dir_all(&profile_dir);

            match run_res {
                Ok(out) => {
                    if is_valid_nonempty_pdf(output_pdf) {
                        succeeded_engine = Some((*engine_name).to_string());
                        break 'outer;
                    }
                    let clean_err = extract_clean_browser_error(&String::from_utf8_lossy(&out.stderr));
                    last_err = if clean_err.is_empty() {
                        format!("{} finalizou (código {:?}) sem gerar PDF válido", engine_name, out.status.code())
                    } else {
                        format!("{}: {}", engine_name, clean_err)
                    };
                }
                Err(e) => {
                    last_err = format!("Falha ao iniciar {}: {}", engine_name, e);
                }
            }
        }
    }

    if let Some(th) = temp_html {
        let _ = std::fs::remove_file(th);
    }

    if let Some(engine_used) = succeeded_engine {
        Ok(engine_used)
    } else if is_remote_url {
        Err(PandoraError::Pdf(format!(
            "Não foi possível converter a URL '{}' para PDF (verifique se o endereço está acessível ou exige login). Detalhe: {}",
            target_url, last_err
        )))
    } else {
        Err(PandoraError::Pdf(format!(
            "Falha ao converter HTML para PDF: {}",
            last_err
        )))
    }
}

#[cfg(test)]
mod html_to_pdf_tests {
    use super::*;
    use crate::engines::pdf_engine::inspect_pdf;

    #[test]
    fn test_html_file_raw_and_url_to_pdf() {
        let base = std::env::temp_dir().join(format!(
            "pandora_html2pdf_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let tmp = base.join("tmp");
        std::fs::create_dir_all(&tmp).unwrap();

        // 1. Local .html file with spaces, '#', parentheses, and Portuguese accents!
        let tricky_html = base.join("Relatório #1 (Cópia Teste).html");
        std::fs::write(
            &tricky_html,
            "<!doctype html><html lang='pt-BR'><head><meta charset='utf-8'><style>body{font-family:Arial;padding:24px;}h1{color:#1d4ed8;}</style></head><body><h1>Demonstrativo Financeiro — Ação &amp; Revisão</h1><p>Teste com acentuação UTF-8 e caracteres especiais no nome do arquivo.</p></body></html>",
        )
        .unwrap();
        let out_file = base.join("out_file.pdf");
        let eng1 = convert_html_to_pdf(&tricky_html.to_string_lossy(), false, &out_file, &tmp)
            .expect("local tricky .html file conversion failed");
        println!("Local .html engine={eng1}, bytes={}", std::fs::metadata(&out_file).unwrap().len());
        assert!(inspect_pdf(&out_file).expect("inspect out_file.pdf").page_count >= 1);

        // 2. Raw HTML code mode
        let out_raw = base.join("out_raw.pdf");
        let eng2 = convert_html_to_pdf(
            "<html><body><h2>Código HTML Direto</h2></body></html>",
            true,
            &out_raw,
            &tmp,
        )
        .expect("raw HTML conversion failed");
        println!("Raw HTML engine={eng2}, bytes={}", std::fs::metadata(&out_raw).unwrap().len());
        assert!(inspect_pdf(&out_raw).expect("inspect out_raw.pdf").page_count >= 1);

        // 3. URL detection & normalization checks
        assert!(looks_like_web_url("example.com"));
        assert!(looks_like_web_url("www.gov.br/pt-br"));
        assert!(looks_like_web_url("https://github.com/pedroaug-dev"));
        assert!(!looks_like_web_url(r"C:\Users\Administrador\Downloads\doc.html"));
        assert_eq!(normalize_web_url("example.com"), "https://example.com");

        // 4. Real web URL without https:// (auto-normalized to https://example.com)
        let out_url = base.join("out_url.pdf");
        let eng3 = convert_html_to_pdf("example.com", false, &out_url, &tmp)
            .expect("URL (example.com) conversion failed");
        println!("URL engine={eng3}, bytes={}", std::fs::metadata(&out_url).unwrap().len());
        assert!(inspect_pdf(&out_url).expect("inspect out_url.pdf").page_count >= 1);

        let _ = std::fs::remove_dir_all(&base);
    }
}
