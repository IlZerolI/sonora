// Small typed fetch wrapper around the SONORA REST API.
import type {
  AmplitudeStats,
  Asset,
  AssetDetail,
  Benchmark,
  BenchmarkSummary,
  BosnianEvaluation,
  BosnianRules,
  ClassificationResult,
  ClassificationRunSummary,
  ClassificationStatus,
  Dataset,
  DeleteAssetResult,
  DeleteDatasetResult,
  DeleteExperimentResult,
  Experiment,
  Features,
  FilterResponse,
  FilterSpec,
  Job,
  JobList,
  JobLogs,
  JobProgress,
  JobRequest,
  JobStats,
  JobStatus,
  JobType,
  Pipeline,
  PipelineDefinition,
  PipelineRunResult,
  PipelineRunSummary,
  Prediction,
  ProcessResponse,
  SegmentsResponse,
  SpeechRun,
  SpeechRunSummary,
  SpeechStatus,
  Spectrogram,
  Spectrum,
  SystemInfo,
  SystemOverview,
  UninstallClassificationResult,
  UninstallSpeechResult,
  Waveform,
} from "./types";

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

type Query = Record<string, string | number | boolean | null | undefined>;

export function buildQuery(params: Query): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === "") continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? "?" + text : "";
}

async function parseError(response: Response): Promise<ApiError> {
  let message = response.statusText || "Request failed";
  let code: string | undefined;
  try {
    const body = await response.json();
    if (typeof body?.detail === "string") message = body.detail;
    else if (Array.isArray(body?.detail)) {
      message = body.detail
        .map((item: { loc?: (string | number)[]; msg?: string }) => (item.msg ? (item.loc ? item.loc.slice(1).join(".") + ": " + item.msg : item.msg) : JSON.stringify(item)))
        .join("; ");
    } else if (body?.detail) message = JSON.stringify(body.detail);
    code = body?.code;
  } catch {
    // Response was not JSON; keep the status text.
  }
  return new ApiError(message, response.status, code);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError("Cannot reach the SONORA backend. Is the API server running on 127.0.0.1:8000?", 0, "network");
  }
  if (!response.ok) throw await parseError(response);
  const type = response.headers.get("content-type") || "";
  if (!type.includes("application/json")) {
    return (await response.text()) as unknown as T;
  }
  return (await response.json()) as T;
}

function jsonBody(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function toForm(fields: Record<string, string | Blob | undefined | null>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) form.append(key, value);
  }
  return form;
}

export const api = {
  // --- audio & analysis ---------------------------------------------------
  listAssets: () => request<{ items: Asset[]; count: number }>("/api/audio"),
  getAsset: (id: string) => request<AssetDetail>("/api/audio/" + encodeURIComponent(id)),
  uploadAsset: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<Asset>("/api/audio", { method: "POST", body: form });
  },
  waveform: (id: string, buckets: number) =>
    request<Waveform>("/api/audio/" + encodeURIComponent(id) + "/waveform" + buildQuery({ buckets })),
  stats: (id: string, params: { noise_start_s?: number | null; noise_end_s?: number | null } = {}) =>
    request<AmplitudeStats>("/api/audio/" + encodeURIComponent(id) + "/stats" + buildQuery(params)),
  spectrum: (id: string, params: { n_fft?: number | null; window?: string; log_freq?: boolean; points?: number } = {}) =>
    request<Spectrum>("/api/audio/" + encodeURIComponent(id) + "/spectrum" + buildQuery(params)),
  spectrogram: (
    id: string,
    params: {
      n_fft?: number;
      hop_length?: number;
      window?: string;
      scale?: string;
      representation?: string;
      n_mels?: number;
      fmin?: number;
      fmax?: number | null;
      width?: number;
      height?: number;
      dynamic_range_db?: number;
    },
  ) => request<Spectrogram>("/api/audio/" + encodeURIComponent(id) + "/spectrogram" + buildQuery(params)),
  features: (id: string, params: { n_fft?: number; hop_length?: number; window?: string; n_mels?: number; n_mfcc?: number } = {}) =>
    request<Features>("/api/audio/" + encodeURIComponent(id) + "/features" + buildQuery(params)),
  segments: (id: string, params: { threshold_dbfs?: number; min_silence_s?: number; min_segment_s?: number } = {}) =>
    request<SegmentsResponse>("/api/audio/" + encodeURIComponent(id) + "/segments" + buildQuery(params)),
  filterResponse: (id: string, spec: FilterSpec, n_points = 300) =>
    request<FilterResponse>("/api/audio/" + encodeURIComponent(id) + "/filter-response", jsonBody("POST", { ...spec, n_points })),
  process: (id: string, operations: { op: string; params: Record<string, unknown> }[], name?: string) =>
    request<ProcessResponse>("/api/audio/" + encodeURIComponent(id) + "/process", jsonBody("POST", { name: name || null, operations })),
  /** Delete a recording, its derived versions and the transcripts/classification runs attached to them. */
  deleteAsset: (id: string) => request<DeleteAssetResult>("/api/audio/" + encodeURIComponent(id), { method: "DELETE" }),

  // --- speech --------------------------------------------------------------
  speechStatus: () => request<SpeechStatus>("/api/speech/status"),
  installSpeechModel: (size: string) =>
    request<SpeechStatus & { installed?: boolean }>("/api/speech/models/" + encodeURIComponent(size) + "/install", { method: "POST" }),
  uninstallSpeechModel: (size: string) =>
    request<UninstallSpeechResult>("/api/speech/models/" + encodeURIComponent(size), { method: "DELETE" }),
  transcribe: (assetId: string, body: { model_size: string; language: string | null; beam_size: number; word_timestamps: boolean }) =>
    request<SpeechRun>("/api/speech/transcribe/" + encodeURIComponent(assetId), jsonBody("POST", body)),
  speechRuns: (assetId?: string | null) => request<{ items: SpeechRunSummary[]; count: number }>("/api/speech/runs" + buildQuery({ asset_id: assetId })),
  speechRun: (runId: string) => request<SpeechRun>("/api/speech/runs/" + encodeURIComponent(runId)),

  // --- sound classification --------------------------------------------------
  classificationStatus: () => request<ClassificationStatus>("/api/classification/status"),
  installClassificationModel: () => request<ClassificationStatus & { installed?: boolean }>("/api/classification/models/install", { method: "POST" }),
  uninstallClassificationModel: () => request<UninstallClassificationResult>("/api/classification/models", { method: "DELETE" }),
  classify: (assetId: string, body: { top_k: number; timeline: boolean; window_s: number; hop_s: number }) =>
    request<ClassificationResult>("/api/classification/classify/" + encodeURIComponent(assetId), jsonBody("POST", body)),
  classificationRuns: (assetId?: string | null) =>
    request<{ items: ClassificationRunSummary[]; count: number }>("/api/classification/runs" + buildQuery({ asset_id: assetId })),

  // --- bosnian evaluation ----------------------------------------------------
  bosnianRules: () => request<BosnianRules>("/api/bosnian/rules"),
  bosnianNormalize: (text: string, fold_diacritics = false) =>
    request<{ input: string; normalized: string }>("/api/bosnian/normalize", jsonBody("POST", { text, standard: true, fold_diacritics })),
  bosnianEvaluate: (body: { reference: string; hypothesis: string; normalization: "standard" | "none"; fold_diacritics: boolean }) =>
    request<BosnianEvaluation>("/api/bosnian/evaluate", jsonBody("POST", body)),
  bosnianBenchmark: (body: {
    dataset_name: string;
    model_name: string;
    normalization: "standard" | "none";
    fold_diacritics: boolean;
    segments: { id?: string; reference: string; hypothesis: string; condition?: string; accent?: string; duration_s?: number }[];
  }) => request<Benchmark>("/api/bosnian/benchmark", jsonBody("POST", body)),
  bosnianBenchmarks: () => request<{ items: BenchmarkSummary[]; count: number }>("/api/bosnian/benchmarks"),
  bosnianBenchmarkDetail: (id: string) => request<Benchmark>("/api/bosnian/benchmarks/" + encodeURIComponent(id)),

  // --- machine learning -------------------------------------------------------
  datasets: () => request<{ items: Dataset[]; count: number }>("/api/ml/datasets"),
  dataset: (id: string) => request<Dataset>("/api/ml/datasets/" + encodeURIComponent(id)),
  deleteDataset: (id: string) => request<DeleteDatasetResult>("/api/ml/datasets/" + encodeURIComponent(id), { method: "DELETE" }),
  createSyntheticDataset: (body: { name: string; description?: string; samples_per_class: number; seed: number }) =>
    request<Dataset>("/api/ml/datasets/synthetic", jsonBody("POST", body)),
  importDatasetZip: (file: File, name?: string, description?: string) =>
    request<Dataset>("/api/ml/datasets/import", { method: "POST", body: toForm({ file, name, description }) }),
  experiments: () => request<{ items: Experiment[]; count: number }>("/api/ml/experiments"),
  experiment: (id: string) => request<Experiment>("/api/ml/experiments/" + encodeURIComponent(id)),
  deleteExperiment: (id: string) => request<DeleteExperimentResult>("/api/ml/experiments/" + encodeURIComponent(id), { method: "DELETE" }),
  trainExperiment: (body: {
    name: string;
    dataset_id: string;
    model_type: string;
    test_size: number;
    validation_size: number;
    random_state: number;
    n_mfcc: number;
    hyperparameters: Record<string, unknown>;
  }) => request<Experiment>("/api/ml/experiments", jsonBody("POST", body)),
  reproduceExperiment: (id: string) => request<Experiment>("/api/ml/experiments/" + encodeURIComponent(id) + "/reproduce", { method: "POST" }),
  predict: (experimentId: string, assetId: string) =>
    request<Prediction>("/api/ml/experiments/" + encodeURIComponent(experimentId) + "/predict/" + encodeURIComponent(assetId), { method: "POST" }),
  artifactUrl: (experimentId: string) => "/api/ml/experiments/" + encodeURIComponent(experimentId) + "/artifact",

  // --- pipelines ----------------------------------------------------------------
  pipelines: () => request<{ items: Pipeline[]; count: number }>("/api/pipelines"),
  createPipeline: (body: { name: string; description: string; definition: PipelineDefinition }) =>
    request<Pipeline>("/api/pipelines", jsonBody("POST", body)),
  updatePipeline: (id: string, body: { name: string; description: string; definition: PipelineDefinition }) =>
    request<Pipeline>("/api/pipelines/" + encodeURIComponent(id), jsonBody("PUT", body)),
  deletePipeline: (id: string) => request<{ deleted: boolean }>("/api/pipelines/" + encodeURIComponent(id), { method: "DELETE" }),
  runPipeline: (body: { asset_id: string; definition?: PipelineDefinition; pipeline_id?: string; name?: string }) =>
    request<PipelineRunResult>("/api/pipelines/run", jsonBody("POST", body)),
  pipelineRuns: () => request<{ items: PipelineRunSummary[]; count: number }>("/api/pipelines/runs"),

  // --- background jobs -------------------------------------------------------------
  jobs: (params: { status?: JobStatus | "active" | null; type?: JobType | "all" | null; q?: string | null; limit?: number; offset?: number } = {}) =>
    request<JobList>("/api/jobs" + buildQuery({ status: params.status, type: params.type, q: params.q, limit: params.limit, offset: params.offset })),
  job: (id: string) => request<Job>("/api/jobs/" + encodeURIComponent(id)),
  jobProgress: (id: string) => request<JobProgress>("/api/jobs/" + encodeURIComponent(id) + "/progress"),
  jobLogs: (id: string, params: { offset?: number; limit?: number; after_id?: number } = {}) =>
    request<JobLogs>("/api/jobs/" + encodeURIComponent(id) + "/logs" + buildQuery({ offset: params.offset, limit: params.limit, after_id: params.after_id })),
  createJob: (body: JobRequest) => request<Job>("/api/jobs", jsonBody("POST", body)),
  cancelJob: (id: string) => request<Job>("/api/jobs/" + encodeURIComponent(id) + "/cancel", { method: "POST" }),
  /** Queue a fresh copy of a finished (completed, failed or cancelled) job from its stored parameters. */
  retryJob: (id: string) => request<Job>("/api/jobs/" + encodeURIComponent(id) + "/retry", { method: "POST" }),
  deleteJob: (id: string) => request<{ deleted: boolean; id?: string }>("/api/jobs/" + encodeURIComponent(id), { method: "DELETE" }),
  clearFinishedJobs: () =>
    request<{ deleted: number; job_ids: string[]; removed_log_lines: number; skipped_active: number }>("/api/jobs/finished", { method: "DELETE" }),
  jobStats: () => request<JobStats>("/api/jobs/stats"),
  setJobWorkers: (workers: number) => request<JobStats>("/api/jobs/workers", jsonBody("PUT", { workers })),
  jobEventsUrl: (id: string) => "/api/jobs/" + encodeURIComponent(id) + "/events",
  jobsEventsUrl: () => "/api/jobs/events",

  // --- system ---------------------------------------------------------------------
  system: () => request<SystemInfo>("/api/system"),
  overview: () => request<SystemOverview>("/api/overview"),
  setRetention: (hours: number) => request<{ retention_hours: number; note: string }>("/api/maintenance/retention", jsonBody("POST", { hours })),
  cleanupDerived: (maxAgeHours: number) =>
    request<{ removed: number; freed_bytes: number; note: string }>("/api/maintenance/cleanup-derived", jsonBody("POST", { max_age_hours: maxAgeHours })),
};

export function assetFileUrl(assetId: string, download = false): string {
  return "/api/audio/" + encodeURIComponent(assetId) + "/file" + (download ? "?download=1" : "");
}
