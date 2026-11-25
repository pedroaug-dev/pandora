use std::path::Path;
use serde::{Deserialize, Serialize};

use crate::domain::error::{PandoraError, PandoraResult};
use crate::platform::windows::runtime::{hidden_command, RuntimePaths};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OcrResult {
    pub text: String,
    pub language: String,
    pub line_count: usize,
    pub char_count: usize,
    pub source: String,
}

/// Zero-byte offline OCR leveraging Windows 10/11 built-in WinRT `Windows.Media.Ocr`.
pub fn list_available_ocr_languages() -> PandoraResult<Vec<String>> {
    let ps = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$langs = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
$langs | ForEach-Object { $_.LanguageTag }
"#;
    let out = hidden_command("powershell")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps])
        .output()?;

    if !out.status.success() {
        return Ok(vec!["auto".to_string()]);
    }
    let langs: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    if langs.is_empty() {
        Ok(vec!["auto".to_string()])
    } else {
        Ok(langs)
    }
}

pub fn ocr_image_file(image_path: &Path, language: Option<&str>) -> PandoraResult<OcrResult> {
    if !image_path.exists() {
        return Err(PandoraError::NotFound(
            image_path.to_string_lossy().to_string(),
        ));
    }

    let abs_path = std::fs::canonicalize(image_path).unwrap_or_else(|_| image_path.to_path_buf());
    let clean_path = abs_path
        .to_string_lossy()
        .strip_prefix(r"\\?\")
        .unwrap_or(&abs_path.to_string_lossy())
        .to_string();

    let lang_arg = language.unwrap_or("auto").replace('\'', "");
    let escaped_path = clean_path.replace('\'', "''");

    let ps = format!(
        r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {{
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
}})[0]

function Await($WinRtTask, $ResultType) {{
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
}}

$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]

$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync('{path}')) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

$langReq = '{lang}'
$engine = $null
if ($langReq -and $langReq -ne 'auto') {{
    $langObj = [Windows.Globalization.Language]::new($langReq)
    if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($langObj)) {{
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langObj)
    }}
}}
if (-not $engine) {{
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}}
if (-not $engine) {{
    $avail = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
    if ($avail.Count -gt 0) {{
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($avail[0])
    }}
}}
if (-not $engine) {{
    throw 'Nenhum pacote de idioma OCR instalado no Windows.'
}}

$ocrResult = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines = $ocrResult.Lines | ForEach-Object {{ $_.Text }}
$joined = ($lines -join "`n")
$obj = [PSCustomObject]@{{
    language = $engine.RecognizerLanguage.LanguageTag
    line_count = $ocrResult.Lines.Count
    text = $joined
}}
$obj | ConvertTo-Json -Compress
"#,
        path = escaped_path,
        lang = lang_arg
    );

    let out = hidden_command("powershell")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &ps])
        .output()?;

    if !out.status.success() {
        return Err(PandoraError::Windows(format!(
            "Falha no OCR nativo do Windows: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }

    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    #[derive(Deserialize)]
    struct RawOcr {
        language: String,
        line_count: usize,
        text: String,
    }
    let parsed: RawOcr = serde_json::from_str(&stdout).map_err(|e| {
        PandoraError::Windows(format!(
            "Resposta inesperada do OCR Windows ({}): {}",
            e, stdout
        ))
    })?;

    Ok(OcrResult {
        char_count: parsed.text.chars().count(),
        text: parsed.text,
        language: parsed.language,
        line_count: parsed.line_count,
        source: clean_path,
    })
}

/// Captures an image directly from the Windows Clipboard (e.g. Win+Shift+S screenshot) and runs offline OCR!
pub fn ocr_clipboard_image(runtime: &RuntimePaths, language: Option<&str>) -> PandoraResult<OcrResult> {
    let tmp_dir = runtime.create_scoped_temp_dir("clip_ocr")?;
    let clip_png = tmp_dir.join("clipboard.png");
    let escaped = clip_png.to_string_lossy().replace('\'', "''");

    let ps = format!(
        r#"
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$img = [System.Windows.Forms.Clipboard]::GetImage()
if (-not $img) {{
    throw 'NO_CLIPBOARD_IMAGE'
}}
$img.Save('{out}', [System.Drawing.Imaging.ImageFormat]::Png)
$img.Dispose()
"#,
        out = escaped
    );

    let out = hidden_command("powershell")
        .args(["-STA", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &ps])
        .output()?;

    if !out.status.success() {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let stderr = String::from_utf8_lossy(&out.stderr);
        if stderr.contains("NO_CLIPBOARD_IMAGE") {
            return Err(PandoraError::InvalidInput(
                "Não há nenhuma imagem ou print na Área de Transferência. Tire um print (Win+Shift+S) e tente novamente.".to_string(),
            ));
        }
        return Err(PandoraError::Windows(format!(
            "Falha ao ler imagem da Área de Transferência: {}",
            stderr.trim()
        )));
    }

    let mut res = ocr_image_file(&clip_png, language)?;
    res.source = "Área de Transferência (Print)".to_string();
    let _ = std::fs::remove_dir_all(&tmp_dir);
    Ok(res)
}
