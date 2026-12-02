export type RuntimeMode =
  | "portable_usb"
  | "portable_folder"
  | "installed_local"
  | "dev_workspace";

export interface EngineStatus {
  id: string;
  name: string;
  available: boolean;
  source: string;
  path: string | null;
  version: string | null;
  description: string;
}

export interface RemovableDrive {
  letter: string;
  label: string;
  total_gb: number;
  free_gb: number;
  has_pandora: boolean;
}

export interface SystemOverview {
  app_version: string;
  runtime_mode: RuntimeMode;
  exe_path: string;
  base_dir: string;
  data_dir: string;
  drive_letter: string | null;
  is_removable_drive: boolean;
  installed_on_pc: boolean;
  installed_pc_path: string;
  installed_pc_version: string | null;
  update_available_for_pc: boolean;
  context_menu_installed: boolean;
  os_name: string;
  os_version: string;
  cpu_brand: string;
  cpu_cores: number;
  total_memory_mb: number;
  gpu_encoders: string[];
  ms_office_apps: string[];
  engines: EngineStatus[];
  optional_modules: EngineStatus[];
  removable_drives: RemovableDrive[];
  total_jobs_run: number;
  total_bytes_saved: number;
  launch_args: string[];
}

export interface JobTelemetry {
  id: string;
  category: string;
  tool: string;
  title: string;
  input_files: string[];
  output_files: string[];
  input_bytes: number;
  output_bytes: number;
  saved_bytes: number;
  saved_percent: number;
  duration_ms: number;
  timestamp: string;
  notes: string[];
}

export interface AppConfig {
  theme: "dark" | "light";
  default_output_mode: "same_folder" | "custom_folder";
  custom_output_dir: string | null;
  clean_temp_on_exit: boolean;
  strip_metadata_default: boolean;
  max_threads: number;
  watch_folders: Array<{
    id: string;
    name: string;
    watch_path: string;
    output_path: string;
    recipe_id: string;
    enabled: boolean;
  }>;
}

export interface RecipeStep {
  action: string;
  label: string;
  params: Record<string, unknown>;
}

export interface Recipe {
  id: string;
  name: string;
  description: string;
  badge: string;
  builtin: boolean;
  accepted_extensions: string[];
  steps: RecipeStep[];
}

export interface FileEntryInfo {
  path: string;
  name: string;
  extension: string;
  size_bytes: number;
  is_dir: boolean;
}

export interface InstallOptions {
  create_desktop_shortcut: boolean;
  create_start_menu_shortcut: boolean;
  register_context_menu: boolean;
  copy_engines: boolean;
  copy_modules: boolean;
  copy_user_data: boolean;
}

export interface InstallReport {
  target_dir: string;
  copied_files: number;
  copied_bytes: number;
  shortcuts_created: string[];
  context_menu_registered: boolean;
  message: string;
}

export interface PdfPageInfo {
  page_number: number;
  width_pt: number;
  height_pt: number;
  rotation: number;
}

export interface PdfInspectResult {
  path: string;
  name: string;
  size_bytes: number;
  version: string;
  page_count: number;
  encrypted: boolean;
  image_count: number;
  title: string | null;
  author: string | null;
  creator: string | null;
  producer: string | null;
  pages: PdfPageInfo[];
  signature_count: number;
  signature_locked: boolean;
  locked_by: string | null;
  lock_policy: string | null;
}

export interface PdfSignatureVerificationEntry {
  index: number;
  field_name: string;
  is_invisible: boolean;
  page_number: number | null;
  signer_name: string;
  subject_dn: string;
  issuer_cn: string;
  serial_number: string;
  thumbprint_sha256: string;
  valid_from: string;
  valid_to: string;
  signed_at: string | null;
  reason: string | null;
  location: string | null;
  sub_filter: string;
  digest_algorithm: string;
  is_pades_scv2: boolean;
  chain_count: number;
  crypto_valid: boolean;
  covers_whole_document: boolean;
  modified_after_signing: boolean;
  doc_mdp_level: number | null;
  field_mdp_all: boolean;
  locks_document: boolean;
  cert_trusted_by_os: boolean;
  cert_chain_status: string;
  status: "valid" | "valid_untrusted_ca" | "tampered" | "invalid";
  status_summary: string;
  byte_range: [number, number, number, number];
}

export interface PdfVerifySignaturesResult {
  path: string;
  name: string;
  file_size: number;
  sha256_file: string;
  total_signatures: number;
  visible_count: number;
  invisible_count: number;
  valid_crypto_count: number;
  tampered_count: number;
  is_locked: boolean;
  locked_by: string | null;
  lock_policy: string | null;
  overall_status: "valid" | "valid_untrusted_ca" | "tampered" | "unsigned";
  overall_summary: string;
  signatures: PdfSignatureVerificationEntry[];
}

export interface PageOrderSpec {
  page_number: number;
  rotate_delta: number;
}

export interface PdfCompressOptions {
  preset: "screen" | "ebook" | "prepress" | "lossless" | "pdfa";
  strip_metadata: boolean;
  prefer_ghostscript: boolean;
  output_path: string | null;
}

export interface ImagesToPdfOptions {
  page_size: "a4" | "letter" | "fit";
  margin_mm: number;
  jpeg_quality: number;
  scan_enhance: boolean;
  output_path: string;
}

export interface PdfWatermarkItem {
  image_base64: string;
  x_norm: number;
  y_norm: number;
  w_norm: number;
  h_norm: number;
  angle_deg: number;
  opacity: number;
  layer?: "behind" | "front" | null;
  pages?: string | null;
}

export interface PdfStampOptions {
  watermark_text: string | null;
  watermark_opacity: number;
  watermark_angle: number;
  watermark_size: number;
  watermark_x_norm?: number | null;
  watermark_y_norm?: number | null;
  watermark_color_hex?: string | null;
  watermark_font_family?: "helvetica" | "times" | "courier" | null;
  watermark_bold?: boolean | null;
  watermark_italic?: boolean | null;
  watermark_layer?: "behind" | "front" | null;
  watermark_pages?: string | null;
  watermark_items?: PdfWatermarkItem[] | null;
  add_page_numbers: boolean;
  page_number_format: string | null;
  page_number_position?: "bottom_center" | "bottom_right" | "bottom_left" | "top_right" | null;
  bates_prefix: string | null;
  bates_start: number | null;
  bates_digits: number | null;
  output_path: string | null;
}

export interface PdfCropOptions {
  top_mm: number;
  bottom_mm: number;
  left_mm: number;
  right_mm: number;
  page_ranges: string | null;
  output_path: string | null;
}

export interface PdfFormField {
  object_id: [number, number];
  name: string;
  field_type: "text" | "checkbox" | "choice" | "other";
  value: string;
}

export interface PdfFormFillItem {
  name: string;
  value: string;
}

export interface RenderedPageInput {
  page_number: number;
  width: number;
  height: number;
  image_base64: string;
}

export interface PdfOcrOutput {
  telemetry: JobTelemetry;
  full_text: string;
  pages_processed: number;
  language: string;
}

export interface PdfVisualOverlay {
  page_number: number;
  kind:
    | "signature_png"
    | "image_png"
    | "redaction"
    | "text"
    | "highlight"
    | "rect"
    | "whiteout";
  x_norm: number;
  y_norm: number;
  w_norm: number;
  h_norm: number;
  text: string | null;
  font_size: number | null;
  image_base64: string | null;
  color_hex?: string | null;
  opacity?: number | null;
  bold?: boolean | null;
  border_width?: number | null;
}

export interface CertificateInfo {
  source?: "pfx_file" | "windows_store" | string;
  thumbprint?: string;
  path: string;
  subject_cn: string;
  issuer_cn: string;
  serial_number: string;
  thumbprint_sha256: string;
  valid_from: string;
  valid_to: string;
  is_valid_now: boolean;
  has_private_key: boolean;
}

export interface PdfDiffPage {
  page_number: number;
  status: "same" | "modified" | "added" | "removed";
  added_lines: string[];
  removed_lines: string[];
}

export interface PdfDiffResult {
  file_a: string;
  file_b: string;
  pages_a: number;
  pages_b: number;
  similarity_percent: number;
  changed_pages: number;
  diffs: PdfDiffPage[];
}

export interface ImageProcessOptions {
  target_format: string;
  quality: number;
  png_level: number;
  max_width: number | null;
  max_height: number | null;
  aspect_crop: string | null;
  rotate_deg: number;
  flip_horizontal: boolean;
  flip_vertical: boolean;
  grayscale: boolean;
  scan_enhance: boolean;
  strip_metadata: boolean;
  output_dir: string | null;
  suffix: string | null;
}

export interface ArchiveEntryInfo {
  name: string;
  size_bytes: number;
  compressed_bytes: number;
  is_dir: boolean;
}

export interface ArchiveInspectResult {
  path: string;
  format: string;
  file_count: number;
  total_uncompressed: number;
  archive_size: number;
  entries: ArchiveEntryInfo[];
}

export interface ArchiveCreateOptions {
  format: "zip" | "7z" | "tar.gz";
  compression_level: number;
  password: string | null;
  encryption_mode?: "zipcrypto" | "aes256" | null;
  semantic_optimize: boolean;
  semantic_jpeg_quality: number;
  split_volume_mb: number | null;
  output_path: string;
}

export interface MediaInspectResult {
  path: string;
  name: string;
  size_bytes: number;
  format_name: string;
  duration_sec: number;
  bitrate_kbps: number;
  video_codec: string | null;
  width: number | null;
  height: number | null;
  fps: string | null;
  audio_codec: string | null;
  audio_channels: number | null;
  audio_sample_rate: string | null;
}

export interface MediaConvertOptions {
  target_format: string;
  quality_preset: "ultra" | "balanced" | "compact";
  resolution: "keep" | "1080" | "720" | "480";
  gpu_mode: "auto" | "cpu" | "nvenc" | "qsv" | "amf";
  target_mb: number | null;
  audio_bitrate_kbps: number;
  normalize_audio: boolean;
  remove_silence: boolean;
  strip_metadata: boolean;
  output_path: string | null;
}

export interface LosslessMediaOptions {
  operation: "trim" | "extract_audio" | "remove_audio" | "rotate_90" | "rotate_180" | "rotate_270";
  start_sec: number | null;
  end_sec: number | null;
  output_path: string | null;
}

export interface DataConvertOptions {
  target_format: "csv" | "xlsx" | "json" | "yaml" | "xml" | "md" | "html";
  csv_delimiter: string | null;
  excel_utf8_bom: boolean;
  output_path: string | null;
}

export interface DuplicateGroup {
  hash: string;
  size_bytes: number;
  wasted_bytes: number;
  files: string[];
}

export interface DuplicateScanResult {
  scanned_files: number;
  duplicate_groups: DuplicateGroup[];
  total_duplicate_files: number;
  total_wasted_bytes: number;
  duration_ms: number;
}

export interface BatchRenameOptions {
  prefix: string;
  suffix: string;
  find_text: string;
  replace_text: string;
  use_regex: boolean;
  case_mode: "keep" | "lower" | "upper" | "slug";
  add_numbering: boolean;
  start_number: number;
  pad_digits: number;
}

export interface BatchRenamePreview {
  original_path: string;
  original_name: string;
  new_name: string;
  new_path: string;
  changed: boolean;
  conflict: boolean;
}

export interface QrGenerateResult {
  svg: string;
  png_path: string | null;
}

export interface OcrResult {
  text: string;
  language: string;
  line_count: number;
  char_count: number;
  source: string;
}

export type NavSection =
  | "dashboard"
  | "pdf"
  | "archive"
  | "images"
  | "media"
  | "tools"
  | "recipes"
  | "portable";
