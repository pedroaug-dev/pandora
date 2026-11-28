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
    let candidates = [
        PathBuf::from(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        PathBuf::from(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
    ];
    candidates.into_iter().find(|p| p.exists())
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

/// Converts a local HTML file, raw HTML snippet, or web URL to a pixel-perfect PDF
/// using Windows built-in Microsoft Edge Headless (0 MB extra on USB!).
pub fn convert_html_to_pdf(
    source: &str,
    is_raw_html: bool,
    output_pdf: &Path,
    temp_dir: &Path,
) -> PandoraResult<String> {
    let Some(edge) = find_system_edge() else {
        return Err(PandoraError::MissingEngine {
            engine: "Microsoft Edge".into(),
            hint: "Microsoft Edge não foi encontrado para renderizar HTML para PDF.".into(),
        });
    };

    if let Some(p) = output_pdf.parent() {
        std::fs::create_dir_all(p)?;
    }

    let mut temp_html: Option<PathBuf> = None;
    let target_url = if is_raw_html {
        let html_path = temp_dir.join(format!("html2pdf_{}.html", uuid::Uuid::new_v4().simple()));
        std::fs::write(&html_path, source)?;
        let abs = std::fs::canonicalize(&html_path).unwrap_or(html_path.clone());
        let cleaned = abs
            .to_string_lossy()
            .strip_prefix(r"\\?\")
            .unwrap_or(&abs.to_string_lossy())
            .replace('\\', "/");
        temp_html = Some(html_path);
        format!("file:///{}", cleaned)
    } else if source.starts_with("http://") || source.starts_with("https://") || source.starts_with("file:///") {
        source.to_string()
    } else {
        let p = Path::new(source);
        if !p.exists() {
            return Err(PandoraError::NotFound(source.to_string()));
        }
        let abs = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        let cleaned = abs
            .to_string_lossy()
            .strip_prefix(r"\\?\")
            .unwrap_or(&abs.to_string_lossy())
            .replace('\\', "/");
        format!("file:///{}", cleaned)
    };

    let out_abs = output_pdf.to_string_lossy().to_string();
    let res = hidden_command(&edge)
        .args([
            "--headless=new",
            "--disable-gpu",
            "--no-pdf-header-footer",
            &format!("--print-to-pdf={}", out_abs),
            &target_url,
        ])
        .output()?;

    if let Some(th) = temp_html {
        let _ = std::fs::remove_file(th);
    }

    if res.status.success() && output_pdf.exists() {
        Ok("Microsoft Edge Headless".to_string())
    } else {
        Err(PandoraError::Pdf(format!(
            "Falha ao converter HTML para PDF: {}",
            String::from_utf8_lossy(&res.stderr).trim()
        )))
    }
}
