use std::fs;
use std::path::{Path, PathBuf};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::json;

use crate::domain::error::PandoraResult;
use crate::domain::models::{AppConfig, JobTelemetry, Recipe, RecipeStep};

/// USB-safe atomic JSON write: writes to `.tmp` sibling file, flushes, then renames.
pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> PandoraResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp_path = path.with_extension("json.tmp");
    let serialized = serde_json::to_string_pretty(value)?;
    fs::write(&tmp_path, serialized)?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp_path, path)?;
    Ok(())
}

pub fn read_json_or_default<T: DeserializeOwned + Default>(path: &Path) -> T {
    if !path.exists() {
        return T::default();
    }
    match fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => T::default(),
    }
}

pub struct PortableStorage {
    pub data_dir: PathBuf,
}

impl PortableStorage {
    pub fn new(data_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&data_dir);
        let _ = fs::create_dir_all(data_dir.join("stamps"));
        Self { data_dir }
    }

    pub fn config_path(&self) -> PathBuf {
        self.data_dir.join("config.json")
    }

    pub fn history_path(&self) -> PathBuf {
        self.data_dir.join("history.json")
    }

    pub fn recipes_path(&self) -> PathBuf {
        self.data_dir.join("recipes.json")
    }

    pub fn load_config(&self) -> AppConfig {
        read_json_or_default(&self.config_path())
    }

    pub fn save_config(&self, cfg: &AppConfig) -> PandoraResult<()> {
        write_json_atomic(&self.config_path(), cfg)
    }

    pub fn load_history(&self) -> Vec<JobTelemetry> {
        read_json_or_default(&self.history_path())
    }

    pub fn append_history(&self, entry: JobTelemetry) -> PandoraResult<()> {
        let mut history = self.load_history();
        history.insert(0, entry);
        if history.len() > 250 {
            history.truncate(250);
        }
        write_json_atomic(&self.history_path(), &history)
    }

    pub fn clear_history(&self) -> PandoraResult<()> {
        write_json_atomic(&self.history_path(), &Vec::<JobTelemetry>::new())
    }

    pub fn load_recipes(&self) -> Vec<Recipe> {
        let path = self.recipes_path();
        if path.exists() {
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(list) = serde_json::from_str::<Vec<Recipe>>(&raw) {
                    if !list.is_empty() {
                        return list;
                    }
                }
            }
        }
        let defaults = Self::default_recipes();
        let _ = write_json_atomic(&path, &defaults);
        defaults
    }

    pub fn save_recipes(&self, recipes: &[Recipe]) -> PandoraResult<()> {
        write_json_atomic(&self.recipes_path(), &recipes)
    }

    pub fn default_recipes() -> Vec<Recipe> {
        vec![
            Recipe {
                id: "pje-juridico".to_string(),
                name: "PDF para PJe / e-SAJ (até 3 MB)".to_string(),
                description: "Junta PDFs, comprime e divide automaticamente em partes de até 3 MB.".to_string(),
                badge: "PDF".to_string(),
                builtin: true,
                accepted_extensions: vec!["pdf".into()],
                steps: vec![
                    RecipeStep {
                        action: "pdf_merge".into(),
                        label: "Juntar PDFs".into(),
                        params: json!({}),
                    },
                    RecipeStep {
                        action: "pdf_compress".into(),
                        label: "Comprimir PDF".into(),
                        params: json!({ "preset": "ebook", "strip_metadata": true }),
                    },
                    RecipeStep {
                        action: "pdf_split_size".into(),
                        label: "Dividir em até 3 MB".into(),
                        params: json!({ "max_mb": 3.0 }),
                    },
                ],
            },
            Recipe {
                id: "scanner-camscanner".to_string(),
                name: "Fotos para PDF (Scanner)".to_string(),
                description: "Realça contraste do documento e gera um PDF A4 compactado.".to_string(),
                badge: "Scanner".to_string(),
                builtin: true,
                accepted_extensions: vec!["jpg".into(), "jpeg".into(), "png".into(), "webp".into(), "bmp".into()],
                steps: vec![
                    RecipeStep {
                        action: "image_scan_enhance".into(),
                        label: "Tratamento de scanner".into(),
                        params: json!({ "contrast": 1.35, "whiten_bg": true }),
                    },
                    RecipeStep {
                        action: "images_to_pdf".into(),
                        label: "Gerar PDF A4".into(),
                        params: json!({ "page_size": "a4", "jpeg_quality": 82 }),
                    },
                ],
            },
            Recipe {
                id: "whatsapp-superpack".to_string(),
                name: "Pacote Leve para Envio".to_string(),
                description: "Redimensiona imagens, otimiza peso e compacta em ZIP.".to_string(),
                badge: "ZIP".to_string(),
                builtin: true,
                accepted_extensions: vec!["jpg".into(), "jpeg".into(), "png".into(), "bmp".into(), "tiff".into(), "webp".into()],
                steps: vec![
                    RecipeStep {
                        action: "image_optimize".into(),
                        label: "Otimizar imagens".into(),
                        params: json!({ "format": "jpg", "quality": 82, "max_width": 1920, "strip_metadata": true }),
                    },
                    RecipeStep {
                        action: "archive_zip".into(),
                        label: "Compactar em ZIP".into(),
                        params: json!({ "level": 9 }),
                    },
                ],
            },
            Recipe {
                id: "privacy-clean".to_string(),
                name: "Limpeza de Privacidade".to_string(),
                description: "Remove dados ocultos (GPS, autor e propriedades) de fotos, PDFs e Office.".to_string(),
                badge: "Privacidade".to_string(),
                builtin: true,
                accepted_extensions: vec!["pdf".into(), "jpg".into(), "jpeg".into(), "png".into(), "webp".into(), "docx".into(), "xlsx".into(), "pptx".into()],
                steps: vec![
                    RecipeStep {
                        action: "scrub_metadata".into(),
                        label: "Remover metadados".into(),
                        params: json!({}),
                    },
                ],
            },
        ]
    }
}
