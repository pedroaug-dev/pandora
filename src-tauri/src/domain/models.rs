use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeMode {
    PortableUsb,
    PortableFolder,
    InstalledLocal,
    DevWorkspace,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineStatus {
    pub id: String,
    pub name: String,
    pub available: bool,
    pub source: String, // "bundled" | "system_path" | "module" | "missing"
    pub path: Option<String>,
    pub version: Option<String>,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemovableDrive {
    pub letter: String,
    pub label: String,
    pub total_gb: f64,
    pub free_gb: f64,
    pub has_pandora: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemOverview {
    pub app_version: String,
    pub runtime_mode: RuntimeMode,
    pub exe_path: String,
    pub base_dir: String,
    pub data_dir: String,
    pub drive_letter: Option<String>,
    pub is_removable_drive: bool,
    pub installed_on_pc: bool,
    pub installed_pc_path: String,
    pub installed_pc_version: Option<String>,
    pub update_available_for_pc: bool,
    pub context_menu_installed: bool,
    pub os_name: String,
    pub os_version: String,
    pub cpu_brand: String,
    pub cpu_cores: usize,
    pub total_memory_mb: u64,
    pub gpu_encoders: Vec<String>,
    pub ms_office_apps: Vec<String>,
    pub engines: Vec<EngineStatus>,
    pub optional_modules: Vec<EngineStatus>,
    pub removable_drives: Vec<RemovableDrive>,
    pub total_jobs_run: usize,
    pub total_bytes_saved: i64,
    pub launch_args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobTelemetry {
    pub id: String,
    pub category: String,
    pub tool: String,
    pub title: String,
    pub input_files: Vec<String>,
    pub output_files: Vec<String>,
    pub input_bytes: u64,
    pub output_bytes: u64,
    pub saved_bytes: i64,
    pub saved_percent: f64,
    pub duration_ms: u64,
    pub timestamp: String,
    pub notes: Vec<String>,
}

impl JobTelemetry {
    pub fn build(
        category: impl Into<String>,
        tool: impl Into<String>,
        title: impl Into<String>,
        input_files: Vec<String>,
        output_files: Vec<String>,
        input_bytes: u64,
        output_bytes: u64,
        duration_ms: u64,
        notes: Vec<String>,
    ) -> Self {
        let saved_bytes = input_bytes as i64 - output_bytes as i64;
        let saved_percent = if input_bytes > 0 {
            (saved_bytes as f64 / input_bytes as f64) * 100.0
        } else {
            0.0
        };
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            category: category.into(),
            tool: tool.into(),
            title: title.into(),
            input_files,
            output_files,
            input_bytes,
            output_bytes,
            saved_bytes,
            saved_percent: (saved_percent * 10.0).round() / 10.0,
            duration_ms,
            timestamp: chrono::Local::now().to_rfc3339(),
            notes,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchFolderConfig {
    pub id: String,
    pub name: String,
    pub watch_path: String,
    pub output_path: String,
    pub recipe_id: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub theme: String,
    pub default_output_mode: String, // "same_folder" | "custom_folder"
    pub custom_output_dir: Option<String>,
    pub clean_temp_on_exit: bool,
    pub strip_metadata_default: bool,
    pub max_threads: usize,
    pub watch_folders: Vec<WatchFolderConfig>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            theme: "light".to_string(),
            default_output_mode: "same_folder".to_string(),
            custom_output_dir: None,
            clean_temp_on_exit: true,
            strip_metadata_default: true,
            max_threads: 0, // 0 = auto
            watch_folders: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecipeStep {
    pub action: String,
    pub label: String,
    pub params: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Recipe {
    pub id: String,
    pub name: String,
    pub description: String,
    pub badge: String,
    pub builtin: bool,
    pub accepted_extensions: Vec<String>,
    pub steps: Vec<RecipeStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntryInfo {
    pub path: String,
    pub name: String,
    pub extension: String,
    pub size_bytes: u64,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProgressEvent {
    pub job_id: String,
    pub stage: String,
    pub current: usize,
    pub total: usize,
    pub percent: f64,
    pub message: String,
}
