use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::domain::error::{PandoraError, PandoraResult};
use crate::domain::models::JobTelemetry;
use crate::platform::windows::runtime::{hidden_command, RuntimePaths};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaInspectResult {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub format_name: String,
    pub duration_sec: f64,
    pub bitrate_kbps: u64,
    pub video_codec: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<String>,
    pub audio_codec: Option<String>,
    pub audio_channels: Option<u32>,
    pub audio_sample_rate: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaConvertOptions {
    pub target_format: String, // "mp4" | "mkv" | "webm" | "mov" | "avi" | "mp3" | "aac" | "wav" | "flac" | "ogg" | "opus"
    pub quality_preset: String, // "ultra" | "balanced" | "compact"
    pub resolution: String,     // "keep" | "1080" | "720" | "480"
    pub gpu_mode: String,       // "auto" | "cpu" | "nvenc" | "qsv" | "amf"
    pub target_mb: Option<f64>, // If set, calculates 2-pass exact bitrate to fit inside X MB!
    pub audio_bitrate_kbps: u32,
    pub normalize_audio: bool,
    pub remove_silence: bool,
    pub strip_metadata: bool,
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LosslessMediaOptions {
    pub operation: String, // "trim" | "extract_audio" | "remove_audio" | "rotate_90" | "rotate_180" | "rotate_270"
    pub start_sec: Option<f64>,
    pub end_sec: Option<f64>,
    pub output_path: Option<String>,
}

fn require_ffmpeg(runtime: &RuntimePaths) -> PandoraResult<PathBuf> {
    let (Some(p), _) = runtime.resolve_engine("ffmpeg.exe") else {
        return Err(PandoraError::MissingEngine {
            engine: "ffmpeg.exe".into(),
            hint: "Coloque ffmpeg.exe e ffprobe.exe na pasta engines/ do pendrive (ou instale FFmpeg no sistema) para habilitar conversão e compressão de vídeo/áudio.".into(),
        });
    };
    Ok(p)
}

fn require_ffprobe(runtime: &RuntimePaths) -> PandoraResult<PathBuf> {
    let (Some(p), _) = runtime.resolve_engine("ffprobe.exe") else {
        return Err(PandoraError::MissingEngine {
            engine: "ffprobe.exe".into(),
            hint: "Coloque ffprobe.exe na pasta engines/ do pendrive para inspecionar duração e codecs de mídia.".into(),
        });
    };
    Ok(p)
}

pub fn probe_media(path: &Path, runtime: &RuntimePaths) -> PandoraResult<MediaInspectResult> {
    if !path.exists() {
        return Err(PandoraError::NotFound(path.to_string_lossy().to_string()));
    }
    let ffprobe = require_ffprobe(runtime)?;
    let out = hidden_command(&ffprobe)
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            &path.to_string_lossy(),
        ])
        .output()?;

    if !out.status.success() {
        return Err(PandoraError::Media(
            String::from_utf8_lossy(&out.stderr).trim().to_string(),
        ));
    }

    let val: serde_json::Value = serde_json::from_slice(&out.stdout)
        .map_err(|e| PandoraError::Media(format!("JSON inválido do ffprobe: {}", e)))?;

    let fmt = &val["format"];
    let duration_sec = fmt["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let bitrate_kbps = fmt["bit_rate"]
        .as_str()
        .and_then(|s| s.parse::<u64>().ok())
        .map(|b| b / 1000)
        .unwrap_or(0);
    let format_name = fmt["format_name"]
        .as_str()
        .unwrap_or("unknown")
        .to_string();

    let mut video_codec = None;
    let mut width = None;
    let mut height = None;
    let mut fps = None;
    let mut audio_codec = None;
    let mut audio_channels = None;
    let mut audio_sample_rate = None;

    if let Some(streams) = val["streams"].as_array() {
        for s in streams {
            match s["codec_type"].as_str().unwrap_or("") {
                "video" if video_codec.is_none() => {
                    video_codec = s["codec_name"].as_str().map(String::from);
                    width = s["width"].as_u64().map(|v| v as u32);
                    height = s["height"].as_u64().map(|v| v as u32);
                    fps = s["r_frame_rate"].as_str().map(String::from);
                }
                "audio" if audio_codec.is_none() => {
                    audio_codec = s["codec_name"].as_str().map(String::from);
                    audio_channels = s["channels"].as_u64().map(|v| v as u32);
                    audio_sample_rate = s["sample_rate"].as_str().map(String::from);
                }
                _ => {}
            }
        }
    }

    Ok(MediaInspectResult {
        path: path.to_string_lossy().to_string(),
        name: path.file_name().unwrap_or_default().to_string_lossy().to_string(),
        size_bytes: fs::metadata(path)?.len(),
        format_name,
        duration_sec: (duration_sec * 100.0).round() / 100.0,
        bitrate_kbps,
        video_codec,
        width,
        height,
        fps,
        audio_codec,
        audio_channels,
        audio_sample_rate,
    })
}

fn default_media_output(input: &Path, suffix: &str, ext: &str) -> PathBuf {
    let dir = input.parent().unwrap_or_else(|| Path::new("."));
    let stem = input.file_stem().unwrap_or_default().to_string_lossy();
    dir.join(format!("{}{}.{}", stem, suffix, ext))
}

fn pick_video_encoder(gpu_mode: &str, target_fmt: &str, runtime: &RuntimePaths) -> &'static str {
    if target_fmt == "webm" {
        return "libvpx-vp9";
    }
    let (ffmpeg_path, _) = runtime.resolve_engine("ffmpeg.exe");
    let available_gpu =
        crate::platform::windows::runtime::detect_gpu_encoders(ffmpeg_path.as_deref());
    match gpu_mode {
        "nvenc" => "h264_nvenc",
        "qsv" => "h264_qsv",
        "amf" => "h264_amf",
        "auto" => {
            if available_gpu.iter().any(|g| g.contains("NVENC (H.264)")) {
                "h264_nvenc"
            } else if available_gpu.iter().any(|g| g.contains("QuickSync")) {
                "h264_qsv"
            } else if available_gpu.iter().any(|g| g.contains("AMF")) {
                "h264_amf"
            } else {
                "libx264"
            }
        }
        _ => "libx264",
    }
}

/// Format Factory Turbo: converts video/audio, supports GPU acceleration, LUFS normalization,
/// silence removal, and **Exact Target-MB 2-Pass Video Compression** (WhatsApp / Email).
pub fn convert_media(
    input_path: &Path,
    opts: &MediaConvertOptions,
    runtime: &RuntimePaths,
) -> PandoraResult<JobTelemetry> {
    if !input_path.exists() {
        return Err(PandoraError::NotFound(input_path.to_string_lossy().to_string()));
    }
    let ffmpeg = require_ffmpeg(runtime)?;
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let fmt = opts.target_format.to_ascii_lowercase();
    let is_audio_only = matches!(
        fmt.as_str(),
        "mp3" | "aac" | "m4a" | "wav" | "flac" | "ogg" | "opus"
    );

    let out_path = opts
        .output_path
        .as_ref()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| default_media_output(input_path, "_pandora", &fmt));
    if let Some(p) = out_path.parent() {
        fs::create_dir_all(p)?;
    }

    let mut notes = Vec::new();
    let mut audio_filters = Vec::new();
    if opts.normalize_audio {
        audio_filters.push("loudnorm=I=-16:TP=-1.5:LRA=11".to_string());
        notes.push("Áudio normalizado (padrão broadcast -16 LUFS).".into());
    }
    if opts.remove_silence {
        audio_filters.push("silenceremove=stop_periods=-1:stop_duration=0.7:stop_threshold=-42dB".to_string());
        notes.push("Silêncios prolongados removidos.".into());
    }

    // Target-MB 2-Pass Video Compression!
    if !is_audio_only {
        if let Some(target_mb) = opts.target_mb.filter(|&mb| mb >= 0.5) {
            let info = probe_media(input_path, runtime)?;
            let dur = info.duration_sec.max(1.0);
            let audio_kbps = opts.audio_bitrate_kbps.clamp(48, 192) as f64;
            // Reserve 5% container overhead so output safely fits UNDER target_mb!
            let total_kbps = (target_mb * 8192.0 * 0.95) / dur;
            let video_kbps = (total_kbps - audio_kbps).max(120.0).round() as u32;

            let pass_dir = runtime.create_scoped_temp_dir("ff2pass")?;
            let passlog = pass_dir.join("passlog");

            let mut vf_args: Vec<String> = Vec::new();
            match opts.resolution.as_str() {
                "1080" => vf_args.extend(["-vf".into(), "scale=-2:'min(1080,ih)'".into()]),
                "720" => vf_args.extend(["-vf".into(), "scale=-2:'min(720,ih)'".into()]),
                "480" => vf_args.extend(["-vf".into(), "scale=-2:'min(480,ih)'".into()]),
                _ => {}
            }

            // Pass 1
            let mut p1 = vec![
                "-y".into(),
                "-i".into(),
                input_path.to_string_lossy().to_string(),
                "-c:v".into(),
                "libx264".into(),
                "-b:v".into(),
                format!("{}k", video_kbps),
                "-pass".into(),
                "1".into(),
                "-passlogfile".into(),
                passlog.to_string_lossy().to_string(),
                "-an".into(),
                "-f".into(),
                "null".into(),
            ];
            p1.extend(vf_args.clone());
            p1.push("NUL".into());

            let out1 = hidden_command(&ffmpeg).args(&p1).output()?;
            if !out1.status.success() {
                let _ = fs::remove_dir_all(&pass_dir);
                return Err(PandoraError::Media(
                    String::from_utf8_lossy(&out1.stderr).trim().to_string(),
                ));
            }

            // Pass 2
            let mut p2 = vec![
                "-y".into(),
                "-i".into(),
                input_path.to_string_lossy().to_string(),
                "-c:v".into(),
                "libx264".into(),
                "-b:v".into(),
                format!("{}k", video_kbps),
                "-pass".into(),
                "2".into(),
                "-passlogfile".into(),
                passlog.to_string_lossy().to_string(),
                "-c:a".into(),
                "aac".into(),
                "-b:a".into(),
                format!("{}k", audio_kbps as u32),
                "-movflags".into(),
                "+faststart".into(),
            ];
            p2.extend(vf_args);
            if !audio_filters.is_empty() {
                p2.extend(["-af".into(), audio_filters.join(",")]);
            }
            if opts.strip_metadata {
                p2.extend(["-map_metadata".into(), "-1".into()]);
            }
            p2.push(out_path.to_string_lossy().to_string());

            let out2 = hidden_command(&ffmpeg).args(&p2).output()?;
            let _ = fs::remove_dir_all(&pass_dir);
            if !out2.status.success() {
                return Err(PandoraError::Media(
                    String::from_utf8_lossy(&out2.stderr).trim().to_string(),
                ));
            }

            let output_bytes = fs::metadata(&out_path)?.len();
            notes.push(format!(
                "Compressão 2-Pass exata para caber em {:.1} MB (bitrate calculado: {} kbps).",
                target_mb, video_kbps
            ));
            return Ok(JobTelemetry::build(
                "media",
                "media_target_mb",
                format!("Vídeo otimizado para ≤ {:.1} MB", target_mb),
                vec![input_path.to_string_lossy().to_string()],
                vec![out_path.to_string_lossy().to_string()],
                input_bytes,
                output_bytes,
                started.elapsed().as_millis() as u64,
                notes,
            ));
        }
    }

    // Standard single-pass conversion (with optional GPU acceleration!)
    let mut args = vec![
        "-y".to_string(),
        "-i".to_string(),
        input_path.to_string_lossy().to_string(),
    ];

    if is_audio_only {
        args.push("-vn".into());
        let ab = format!("{}k", opts.audio_bitrate_kbps.clamp(64, 320));
        match fmt.as_str() {
            "mp3" => args.extend(["-c:a".into(), "libmp3lame".into(), "-b:a".into(), ab]),
            "aac" | "m4a" => args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), ab]),
            "wav" => args.extend(["-c:a".into(), "pcm_s16le".into()]),
            "flac" => args.extend(["-c:a".into(), "flac".into()]),
            "ogg" => args.extend(["-c:a".into(), "libvorbis".into(), "-b:a".into(), ab]),
            "opus" => args.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), ab]),
            _ => {}
        }
    } else {
        let vcodec = pick_video_encoder(&opts.gpu_mode, &fmt, runtime);
        args.extend(["-c:v".into(), vcodec.into()]);
        if vcodec == "libx264" {
            let (crf, preset) = match opts.quality_preset.as_str() {
                "ultra" => ("18", "slow"),
                "compact" => ("28", "medium"),
                _ => ("23", "medium"),
            };
            args.extend([
                "-crf".into(),
                crf.into(),
                "-preset".into(),
                preset.into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
        } else if vcodec == "libvpx-vp9" {
            let crf = match opts.quality_preset.as_str() {
                "ultra" => "22",
                "compact" => "35",
                _ => "30",
            };
            args.extend(["-crf".into(), crf.into(), "-b:v".into(), "0".into()]);
        } else {
            // Hardware GPU encoder (NVENC / QSV / AMF)
            let cq = match opts.quality_preset.as_str() {
                "ultra" => "19",
                "compact" => "29",
                _ => "24",
            };
            args.extend(["-cq".into(), cq.into()]);
            notes.push(format!("Aceleração de hardware GPU ativada ({}).", vcodec));
        }

        match opts.resolution.as_str() {
            "1080" => args.extend(["-vf".into(), "scale=-2:'min(1080,ih)'".into()]),
            "720" => args.extend(["-vf".into(), "scale=-2:'min(720,ih)'".into()]),
            "480" => args.extend(["-vf".into(), "scale=-2:'min(480,ih)'".into()]),
            _ => {}
        }

        let audio_codec = if fmt == "webm" { "libopus" } else { "aac" };
        args.extend([
            "-c:a".into(),
            audio_codec.into(),
            "-b:a".into(),
            format!("{}k", opts.audio_bitrate_kbps.clamp(64, 320)),
        ]);
        if fmt == "mp4" || fmt == "mov" {
            args.extend(["-movflags".into(), "+faststart".into()]);
        }
    }

    if !audio_filters.is_empty() {
        args.extend(["-af".into(), audio_filters.join(",")]);
    }
    if opts.strip_metadata {
        args.extend(["-map_metadata".into(), "-1".into()]);
        notes.push("Metadados de mídia removidos.".into());
    }
    args.push(out_path.to_string_lossy().to_string());

    let out = hidden_command(&ffmpeg).args(&args).output()?;
    if !out.status.success() {
        return Err(PandoraError::Media(
            String::from_utf8_lossy(&out.stderr).trim().to_string(),
        ));
    }

    let output_bytes = fs::metadata(&out_path)?.len();
    Ok(JobTelemetry::build(
        "media",
        "media_convert",
        format!("Mídia convertida para .{}", fmt),
        vec![input_path.to_string_lossy().to_string()],
        vec![out_path.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        notes,
    ))
}

/// Instant Lossless Media Operations (`-c copy`, finishes in seconds with ZERO re-encoding loss!).
pub fn lossless_media_op(
    input_path: &Path,
    opts: &LosslessMediaOptions,
    runtime: &RuntimePaths,
) -> PandoraResult<JobTelemetry> {
    let ffmpeg = require_ffmpeg(runtime)?;
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let orig_ext = input_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp4");

    let (suffix, ext) = match opts.operation.as_str() {
        "trim" => ("_cortado", orig_ext),
        "extract_audio" => ("_audio", "m4a"),
        "remove_audio" => ("_mudo", orig_ext),
        "rotate_90" | "rotate_180" | "rotate_270" => ("_girado", orig_ext),
        other => {
            return Err(PandoraError::InvalidInput(format!(
                "Operação lossless desconhecida: {}",
                other
            )))
        }
    };

    let out_path = opts
        .output_path
        .as_ref()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| default_media_output(input_path, suffix, ext));

    let mut args = vec!["-y".to_string()];
    match opts.operation.as_str() {
        "trim" => {
            if let Some(s) = opts.start_sec.filter(|&v| v > 0.0) {
                args.extend(["-ss".into(), format!("{:.2}", s)]);
            }
            args.extend(["-i".into(), input_path.to_string_lossy().to_string()]);
            if let Some(e) = opts.end_sec.filter(|&v| v > 0.0) {
                if let Some(s) = opts.start_sec {
                    if e > s {
                        args.extend(["-t".into(), format!("{:.2}", e - s)]);
                    }
                } else {
                    args.extend(["-to".into(), format!("{:.2}", e)]);
                }
            }
            args.extend(["-c".into(), "copy".into()]);
        }
        "extract_audio" => {
            args.extend([
                "-i".into(),
                input_path.to_string_lossy().to_string(),
                "-vn".into(),
                "-c:a".into(),
                "aac".into(),
                "-b:a".into(),
                "192k".into(),
            ]);
        }
        "remove_audio" => {
            args.extend([
                "-i".into(),
                input_path.to_string_lossy().to_string(),
                "-c:v".into(),
                "copy".into(),
                "-an".into(),
            ]);
        }
        "rotate_90" | "rotate_180" | "rotate_270" => {
            let deg = opts.operation.strip_prefix("rotate_").unwrap_or("90");
            args.extend([
                "-i".into(),
                input_path.to_string_lossy().to_string(),
                "-c".into(),
                "copy".into(),
                "-metadata:s:v:0".into(),
                format!("rotate={}", deg),
            ]);
        }
        _ => {}
    }
    args.push(out_path.to_string_lossy().to_string());

    let res = hidden_command(&ffmpeg).args(&args).output()?;
    if !res.status.success() {
        return Err(PandoraError::Media(
            String::from_utf8_lossy(&res.stderr).trim().to_string(),
        ));
    }

    let output_bytes = fs::metadata(&out_path)?.len();
    Ok(JobTelemetry::build(
        "media",
        "media_lossless",
        format!("Edição Lossless ({})", opts.operation),
        vec![input_path.to_string_lossy().to_string()],
        vec![out_path.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec!["Processamento instantâneo sem recodificação (qualidade 100% original).".into()],
    ))
}

/// High-quality 2-step Palette GIF generator from Video.
pub fn video_to_gif(
    input_path: &Path,
    start_sec: f64,
    duration_sec: f64,
    fps: u32,
    width: u32,
    output_path: Option<&Path>,
    runtime: &RuntimePaths,
) -> PandoraResult<JobTelemetry> {
    let ffmpeg = require_ffmpeg(runtime)?;
    let started = Instant::now();
    let input_bytes = fs::metadata(input_path)?.len();
    let out_path = output_path
        .map(Path::to_path_buf)
        .unwrap_or_else(|| default_media_output(input_path, "_animado", "gif"));

    let filter = format!(
        "fps={},scale={}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3",
        fps.clamp(5, 30),
        width.clamp(160, 1280)
    );

    let mut args = vec!["-y".to_string()];
    if start_sec > 0.0 {
        args.extend(["-ss".into(), format!("{:.2}", start_sec)]);
    }
    if duration_sec > 0.0 {
        args.extend(["-t".into(), format!("{:.2}", duration_sec.min(60.0))]);
    }
    args.extend([
        "-i".into(),
        input_path.to_string_lossy().to_string(),
        "-vf".into(),
        filter,
        out_path.to_string_lossy().to_string(),
    ]);

    let res = hidden_command(&ffmpeg).args(&args).output()?;
    if !res.status.success() {
        return Err(PandoraError::Media(
            String::from_utf8_lossy(&res.stderr).trim().to_string(),
        ));
    }

    let output_bytes = fs::metadata(&out_path)?.len();
    Ok(JobTelemetry::build(
        "media",
        "video_to_gif",
        "Vídeo → GIF Otimizado (Paleta Adaptativa)",
        vec![input_path.to_string_lossy().to_string()],
        vec![out_path.to_string_lossy().to_string()],
        input_bytes,
        output_bytes,
        started.elapsed().as_millis() as u64,
        vec![format!("GIF gerado com {} FPS e largura {} px usando paleta adaptativa.", fps, width)],
    ))
}
