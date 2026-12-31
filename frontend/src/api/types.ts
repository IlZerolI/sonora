// Shared API response types. These mirror backend/app/schemas.py and the service return shapes.

export type AssetKind = "original" | "processed" | "pipeline" | "edited" | string;

export interface Asset {
  id: string;
  name: string;
  original_name: string | null;
  path: string;
  media_type: string;
  format: string;
  encoding: string;
  sample_rate: number;
  channels: number;
  duration: number;
  num_samples: number;
  bit_depth: number | null;
  size_bytes: number;
  kind: AssetKind;
  parent_id: string | null;
  operation: string;
  bit_rate?: number | null;
  created_at: string;
  url: string;
  download_url: string;
}

export interface ChannelStats {
  channel: number;
  peak: number;
  peak_dbfs: number;
  rms: number;
  rms_dbfs: number;
  mean: number;
  dc_offset: number;
  crest_factor: number;
  crest_factor_db: number;
  clipped_samples: number;
  clipped_ratio: number;
}

export interface OverallStats extends Omit<ChannelStats, "channel"> {
  peak_to_rms_db: number;
  dynamic_range_p95_p10_db: number;
  clipping_detected: boolean;
}

export interface AmplitudeStats {
  sample_rate: number;
  duration: number;
  overall: OverallStats;
  channels: ChannelStats[];
  silence: {
    threshold_dbfs: number;
    frame_ms: number;
    silent_seconds: number;
    silent_ratio: number;
    intervals: [number, number][];
  };
  snr: {
    estimate_db: number | null;
    method: string;
    noise_floor_dbfs?: number;
    is_reference_based: boolean;
    noise_region_s?: [number, number];
    note?: string;
  };
}

export interface AssetDetail extends Asset {
  stats?: AmplitudeStats;
}

export interface Waveform {
  asset_id: string;
  sample_rate: number;
  duration: number;
  channels_count: number;
  buckets: number;
  num_samples: number;
  channels: { min: number[]; max: number[]; rms: number[] }[];
}

export interface SpectrumPeak {
  frequency_hz: number;
  magnitude: number;
  magnitude_db: number;
}

export interface Spectrum {
  asset_id: string;
  sample_rate: number;
  freqs: number[];
  magnitude: number[];
  magnitude_db: number[];
  peaks: SpectrumPeak[];
  n_fft: number;
  window: string;
  frequency_resolution_hz: number;
  log_freq: boolean;
  points: number;
  truncated: boolean;
  truncated_note: string | null;
  unit: string;
}

export interface Spectrogram {
  freqs: number[];
  times: number[];
  data: number[][];
  vmin: number;
  vmax: number;
  unit: string;
  scale: string;
  representation: string;
  n_fft: number;
  hop_length: number;
  window: string;
  n_mels: number;
  fmin: number;
  fmax: number | null;
  frames: number;
  bins: number;
  display_shape: [number, number];
  frequency_resolution_hz: number;
  time_resolution_s: number;
  window_duration_s: number;
  asset_id: string;
  requested_hop_length: number;
  effective_hop_length: number;
  hop_adjusted: boolean;
  hop_note: string | null;
  duration: number;
  sample_rate: number;
}

export interface StatSummary {
  mean: number;
  std: number;
  min: number;
  max: number;
}

export interface Features {
  asset_id: string;
  sample_rate: number;
  duration: number;
  frames: number;
  bins: number;
  n_fft: number;
  hop_length: number;
  window: string;
  parameters: { n_fft: number; hop_length: number; window: string; n_mels: number; n_mfcc: number };
  spectral: {
    centroid_hz: StatSummary;
    bandwidth_hz: StatSummary;
    rolloff85_hz: StatSummary;
    flatness: StatSummary;
    flux: StatSummary;
  };
  zero_crossing_rate: number;
  centroid_series: { time: number[]; value: number[] };
  flatness_series: { time: number[]; value: number[] };
  mfcc: { index: number; mean: number; std: number }[];
  units: Record<string, string>;
}

export interface Segment {
  start: number;
  end: number;
  duration: number;
}

export interface SegmentsResponse {
  asset_id: string;
  threshold_dbfs: number;
  min_silence_s: number;
  min_segment_s: number;
  method: string;
  segments: Segment[];
  count: number;
}

export interface RunSummary {
  sample_rate: number;
  channels: number;
  num_samples: number;
  duration: number;
  peak: number;
  peak_dbfs: number;
  rms: number;
  rms_dbfs: number;
}

export interface ProcessStep extends RunSummary {
  index: number;
  op: string;
  params: Record<string, unknown>;
  ok: boolean;
  input_sample_rate: number;
}

export interface ProcessResponse {
  source_asset_id: string;
  asset: Asset;
  steps: ProcessStep[];
  comparison: {
    original: RunSummary;
    processed: RunSummary;
    delta: Record<string, number>;
    original_asset_id: string;
    processed_asset_id: string;
  };
  note: string;
}

export interface FilterSpec {
  family: "iir" | "fir";
  type: "lowpass" | "highpass" | "bandpass" | "bandstop" | "notch";
  cutoff_hz: number;
  cutoff_low_hz: number;
  cutoff_high_hz: number;
  order?: number | null;
  q: number;
  zero_phase: boolean;
  window: string;
}

export interface FilterResponse {
  asset_id: string;
  sample_rate: number;
  freqs: number[];
  magnitude_db: number[];
  phase_rad: number[];
  spec: Omit<FilterSpec, "order"> & { order: number; numtaps: number | null; cutoff: number | number[] };
  coefficients: { b: number[] | null; sos: number[][] | null };
}

export interface SystemInfo {
  app: string;
  version: string;
  local_first: boolean;
  privacy: { processing: string; external_requests: string; retention: string };
  storage: {
    data_dir: string;
    audio_dir: string;
    derived_dir: string;
    models_dir: string;
    datasets_dir: string;
    experiments_dir: string;
    database: string;
    usage_mb: { audio: number; derived: number; models: number; datasets: number };
  };
  limits: { max_upload_mb: number; allowed_extensions: string[]; derived_retention_hours: number };
  runtime: { ffmpeg: boolean; ffprobe: boolean; ffmpeg_path: string | null; ffprobe_path: string | null };
  counts: Record<string, number>;
  models: { speech: SpeechStatus; classification: ClassificationStatus };
  python: { executable: string };
}

export interface SpeechModelInfo {
  id: "tiny" | "base" | "small";
  size_mb_approx: number;
  params: string;
  note: string;
  installed: boolean;
  installed_size_mb: number;
  download_estimate_mb: number;
  path: string;
}

export interface SpeechStatus {
  id: string;
  name: string;
  provider: string;
  backend_installed: boolean;
  backend_version: string;
  runtime_version?: string;
  license: string;
  source: string;
  installed: boolean;
  models: SpeechModelInfo[];
  languages: string[];
  notes: string[];
}

export interface SpeechWord {
  start: number;
  end: number;
  word: string;
  probability: number;
}

export interface SpeechSegment {
  index: number;
  id?: number | string;
  start: number;
  end: number;
  text: string;
  avg_logprob: number;
  no_speech_prob: number;
  compression_ratio?: number;
  words?: SpeechWord[];
}

export interface SpeechRun {
  id: string;
  asset_id: string;
  model: string;
  model_size?: string;
  device?: string;
  compute_type?: string;
  language: string | null;
  language_probability: number | null;
  language_probability_note?: string;
  duration: number;
  duration_after_vad?: number;
  segments: SpeechSegment[];
  text: string;
  confidence_note: string;
  created_at: string;
}

export interface SpeechRunSummary {
  id: string;
  asset_id: string;
  model: string;
  language: string | null;
  language_probability: number | null;
  duration: number;
  text: string;
  created_at: string;
  segment_count: number;
}

export interface ClassificationStatus {
  id: string;
  name: string;
  provider: string;
  runtime_installed: boolean;
  runtime_version?: string;
  installed: boolean;
  files_ok: boolean;
  model_path: string;
  size_mb_approx: number;
  installed_size_mb: number;
  labels_count: number;
  license: string;
  source: string;
  upstream: string;
  meta: Record<string, unknown>;
  notes: string[];
  recommended_pipeline_class_note?: string;
}

export interface ClassScore {
  index: number;
  mid: string;
  label: string;
  score: number;
}

export interface TimelineFrame {
  start: number;
  end: number;
  top: ClassScore;
  alternatives: ClassScore[];
}

export interface ClassificationResult {
  id?: string;
  asset_id?: string;
  created_at?: string;
  model: string;
  model_id?: string;
  model_version?: string;
  license?: string;
  top: ClassScore[];
  timeline: TimelineFrame[];
  frames_analyzed?: number;
  model_frames?: number;
  duration?: number;
  duration_analyzed_s?: number;
  clip_truncated?: boolean;
  timeline_truncated?: boolean;
  window_s?: number;
  hop_s?: number;
  score_note: string;
  runtime?: Record<string, string>;
}

export interface ClassificationRunSummary {
  id: string;
  asset_id: string;
  model: string;
  created_at: string;
  top: ClassScore[];
  score_note?: string;
  frame_count: number;
}

export interface DatasetItem {
  path: string;
  label: string;
}

export interface Dataset {
  id: string;
  name: string;
  description: string;
  source: string;
  path: string;
  item_count: number;
  label_count: number;
  created_at: string;
  class_distribution: { label: string; count: number }[];
  classes: string[];
  is_synthetic: boolean;
  provenance_note?: string;
  items?: DatasetItem[];
}

export interface SplitSummary {
  total: number;
  [label: string]: number;
}

export interface PerClassMetric {
  label: string;
  precision: number;
  recall: number;
  f1: number;
  support: number;
}

export interface Curve {
  label: string;
  auc?: number;
  average_precision?: number;
  x: number[];
  y: number[];
}

export interface SplitMetrics {
  accuracy: number;
  balanced_accuracy?: number;
  macro_precision?: number;
  macro_recall?: number;
  macro_f1?: number;
  weighted_precision?: number;
  weighted_recall?: number;
  weighted_f1?: number;
  per_class?: PerClassMetric[];
  confusion_matrix?: number[][];
  labels?: string[];
  n_samples?: number;
  roc_auc_ovr_macro?: number | null;
  pr_auc_macro?: number | null;
  roc_curves?: Curve[];
  pr_curves?: Curve[];
  notes?: string[];
  note?: string;
}

export interface Experiment {
  id: string;
  name: string;
  dataset_id: string;
  artifact_path: string;
  status: string;
  created_at: string;
  config: {
    name: string;
    dataset_id: string;
    dataset_name: string;
    dataset_source: string;
    dataset_manifest_sha256: string;
    model_type: string;
    test_size: number;
    validation_size: number;
    train_size: number;
    random_state: number;
    n_mfcc: number;
    feature_config: Record<string, unknown>;
    hyperparameters: Record<string, unknown>;
    split_method: string;
    software_versions: Record<string, string>;
    reproduced_from?: string | null;
    artifact?: string;
  };
  results: {
    labels: string[];
    feature_dimension: number;
    dataset_items: number;
    per_class_counts: Record<string, number>;
    splits: { train: SplitSummary; validation: SplitSummary; test: SplitSummary };
    train: SplitMetrics;
    validation: SplitMetrics;
    test: SplitMetrics;
    test_is_held_out?: boolean;
    software_versions?: Record<string, string>;
    notes?: string[];
  };
}

export interface Prediction {
  experiment_id: string;
  asset_id: string;
  predicted_label: string;
  scores: { label: string; score: number }[];
  feature_dimension: number;
  note: string;
}

export interface PipelineNode {
  id: string;
  type: string;
  label?: string;
  params: Record<string, unknown>;
}

export interface PipelineDefinition {
  version: number;
  nodes: PipelineNode[];
}

export interface Pipeline {
  id: string;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
  definition: PipelineDefinition;
}

export interface PipelineLog {
  index: number;
  node_id: string;
  type: string;
  label: string;
  params: Record<string, unknown>;
  status: "ok" | "error" | "skipped" | string;
  timestamp?: string;
  message?: string;
  details?: Record<string, unknown>;
  error?: string;
}

export interface PipelineRunResult {
  id: string;
  pipeline_id: string | null;
  asset_id: string;
  status: "completed" | "failed" | string;
  error: string | null;
  logs: PipelineLog[];
  analysis: {
    segments: Segment[] | null;
    features: { representation: string; n_mfcc: number; dimension: number; values: number[] } | null;
    classification: { model: string; top: ClassScore[]; score_note: string } | null;
  };
  output_asset: Asset | null;
  source_asset?: Asset;
  started_summary?: RunSummary;
  final_summary?: RunSummary;
  definition: PipelineDefinition;
  software_versions?: Record<string, string>;
  created_at: string;
}

export interface PipelineRunSummary {
  id: string;
  pipeline_id: string | null;
  asset_id: string;
  status: string;
  output_asset_id: string | null;
  created_at: string;
  node_count: number;
  error: string | null;
}

export interface EditOperation {
  op: "equal" | "replace" | "insert" | "delete" | string;
  ref?: string;
  hyp?: string;
}

export interface ErrorRateResult {
  value: number;
  percent: number;
  substitutions: number;
  deletions: number;
  insertions: number;
  edits: number;
  reference_units: number;
  hypothesis_units: number;
  reference_empty: boolean;
  operations?: { items: EditOperation[]; total: number; truncated: boolean };
}

export interface BosnianEvaluation {
  wer: ErrorRateResult;
  cer: ErrorRateResult;
  normalization: { standard: boolean; fold_diacritics: boolean; rules: string };
  diacritic_sensitivity: { note?: string; wer_percent: number | null; cer_percent: number | null };
  reference_normalized?: string;
  hypothesis_normalized?: string;
  interpretation?: string;
}

export interface BenchmarkSegmentDetail {
  id: string | null;
  condition: string | null;
  accent?: string | null;
  duration_s?: number | null;
  wer_percent: number;
  cer_percent: number;
  word_edits: number;
  word_reference_units: number;
  word_substitutions?: number;
  word_deletions?: number;
  word_insertions?: number;
  char_edits: number;
  char_reference_units: number;
  reference_normalized: string;
  hypothesis_normalized: string;
  error_operations: EditOperation[];
  error_operations_truncated?: boolean;
  diacritic_sensitivity?: { note?: string; wer_percent: number | null; cer_percent: number | null };
}

export interface BenchmarkMetrics {
  corpus: {
    wer: number;
    wer_percent: number;
    cer: number;
    cer_percent: number;
    word_edits: number;
    word_reference_units: number;
    word_substitutions: number;
    word_deletions: number;
    word_insertions: number;
    char_edits: number;
    char_reference_units: number;
    segments: number;
  };
  by_condition: Record<
    string,
    { wer_percent: number; cer_percent: number; segments: number; total_duration_s: number; word_edits: number; word_reference_units: number }
  >;
  normalization: { standard: boolean; fold_diacritics: boolean; rules: string };
  reference_type?: string;
}

export interface Benchmark {
  id: string;
  dataset_name: string;
  model_name: string;
  created_at: string;
  metrics: BenchmarkMetrics;
  details: { segments: BenchmarkSegmentDetail[]; interpretation?: string };
}

export interface BenchmarkSummary {
  id: string;
  dataset_name: string;
  model_name: string;
  created_at: string;
  metrics: Partial<BenchmarkMetrics> & { corpus?: BenchmarkMetrics["corpus"] };
}

export interface BosnianRules {
  normalization: string[];
  wer: string;
  cer: string;
  corpus: string;
  diacritics: string;
  distinction: string;
}

export interface SystemOverview {
  counts: Record<string, number>;
  recent_experiments: Experiment[];
}

// --- background jobs ---------------------------------------------------------

export type JobType = "transcribe" | "classify" | "train_experiment" | "batch_analysis" | "pipeline";
export type JobStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export interface JobCounts {
  pending: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
  active: number;
  total: number;
}

export interface Job {
  id: string;
  type: JobType;
  title: string;
  status: JobStatus;
  /** Percent complete, 0–100. */
  progress: number;
  stage: string;
  error: string | null;
  cancel_requested: boolean;
  worker: string | null;
  attempts: number;
  log_count: number;
  dedupe_key: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  heartbeat_at: string | null;
  /** Seconds between start and finish (null while the job has not finished). */
  duration_s: number | null;
  /** Seconds between creation and start (null while the job has not started). */
  queue_s: number | null;
  has_result: boolean;
  /** Present on list and detail responses. */
  params?: Record<string, unknown>;
  /** Present on detail responses only. */
  result?: Record<string, unknown> | null;
}

export interface JobLogLine {
  id: number;
  ts: string;
  level: string;
  message: string;
}

export interface JobLogs {
  job_id: string;
  items: JobLogLine[];
  count: number;
  total: number;
  offset: number;
  limit: number;
}

export interface JobProgress {
  id: string;
  status: JobStatus;
  progress: number;
  stage: string;
  error: string | null;
  cancel_requested: boolean;
  log_count: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  heartbeat_at: string | null;
  duration_s: number | null;
  queue_s: number | null;
}

export interface ActiveJobSummary {
  id: string;
  type: JobType;
  worker?: string;
  stage: string;
  progress: number;
}

export interface JobEngineStatus {
  running: boolean;
  workers: number;
  worker_threads_alive: number;
  worker_slots: number[];
  active_jobs: ActiveJobSummary[];
  max_workers: number;
  stale_after_s: number;
  shutdown_grace_s: number;
  exclusive_types: JobType[];
  log_limit: number;
}

export interface JobStats {
  counts: JobCounts;
  engine: JobEngineStatus;
}

/** Payload of the shared `update` event on `/api/jobs/events`: throws whenever the queue changes. */
export interface JobEngineUpdate {
  counts: JobCounts;
  workers: number;
  active: ActiveJobSummary[];
}

export interface JobList {
  items: Job[];
  count: number;
  total: number;
  limit: number;
  offset: number;
}

export interface TranscribeJobParams {
  asset_id: string;
  model_size: string;
  language?: string | null;
  beam_size?: number;
  word_timestamps?: boolean;
}

export interface ClassifyJobParams {
  asset_id: string;
  top_k?: number;
  timeline?: boolean;
  window_s?: number;
  hop_s?: number;
}

export interface TrainJobParams {
  name: string;
  dataset_id: string;
  model_type?: string;
  test_size?: number;
  validation_size?: number;
  random_state?: number;
  n_mfcc?: number;
  hyperparameters?: Record<string, unknown>;
}

export type BatchAnalysisName = "stats" | "spectrum" | "features" | "segments";

export interface BatchAnalysisJobParams {
  asset_ids: string[];
  analyses: BatchAnalysisName[];
}

export interface PipelineJobParams {
  asset_id: string;
  definition?: PipelineDefinition | null;
  pipeline_id?: string | null;
  name?: string | null;
}

export type JobRequest =
  | { type: "transcribe"; params: TranscribeJobParams; dedupe?: boolean }
  | { type: "classify"; params: ClassifyJobParams; dedupe?: boolean }
  | { type: "train_experiment"; params: TrainJobParams; dedupe?: boolean }
  | { type: "batch_analysis"; params: BatchAnalysisJobParams; dedupe?: boolean }
  | { type: "pipeline"; params: PipelineJobParams; dedupe?: boolean };

// --- destructive action results -------------------------------------------------
export interface DeleteAssetResult {
  deleted: boolean;
  id: string;
  name: string;
  deleted_asset_ids: string[];
  assets_deleted: number;
  speech_runs_deleted: number;
  classification_runs_deleted: number;
  freed_bytes: number;
  files_missing: number;
  note: string;
}

export interface DeleteDatasetResult {
  deleted: boolean;
  id: string;
  name: string;
  files_removed: number;
  freed_bytes: number;
  note: string;
}

export interface DeleteExperimentResult {
  deleted: boolean;
  id: string;
  name: string;
  freed_bytes: number;
  note: string;
}

export interface UninstallSpeechResult {
  uninstalled: boolean;
  size: string;
  freed_mb: number;
  status: SpeechStatus;
}

export interface UninstallClassificationResult {
  uninstalled: boolean;
  freed_mb: number;
  status: ClassificationStatus;
}
