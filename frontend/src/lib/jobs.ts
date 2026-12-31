// Pure helpers behind the Job Center and the background-run buttons.
import type { Job, JobCounts, JobStatus, JobType } from "../api/types";

/** List + stats refresh cadence while work is queued/running or the live stream is unavailable. */
export const JOB_POLL_FAST_MS = 1500;
/** Safety-net refresh cadence while nothing is active and the live stream is connected. */
export const JOB_POLL_IDLE_MS = 8000;

export type JobFilter = "active" | "pending" | "running" | "completed" | "failed" | "cancelled" | "all";

export const JOB_FILTERS: JobFilter[] = ["active", "pending", "running", "completed", "failed", "cancelled", "all"];

export const JOB_TYPE_OPTIONS: { value: JobType | "all"; label: string }[] = [
  { value: "all", label: "All types" },
  { value: "transcribe", label: "Transcription" },
  { value: "classify", label: "Classification" },
  { value: "train_experiment", label: "Training" },
  { value: "batch_analysis", label: "Batch analysis" },
  { value: "pipeline", label: "Pipeline" },
];

/** Text on the status tabs (also used in empty-state copy). */
export const JOB_FILTER_LABELS: Record<JobFilter, string> = {
  active: "Active",
  pending: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  all: "All",
};

const TYPE_LABELS: Record<JobType, string> = {
  transcribe: "Transcription",
  classify: "Classification",
  train_experiment: "Training",
  batch_analysis: "Batch analysis",
  pipeline: "Pipeline",
};

export function jobTypeLabel(type: JobType | string): string {
  return TYPE_LABELS[type as JobType] ?? String(type);
}

export type JobTone = "neutral" | "accent" | "good" | "bad" | "warn" | "info";

/** Completed, failed and cancelled jobs are final: no worker will touch them again. */
export function isTerminalStatus(status: JobStatus | string | null | undefined): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function isActiveStatus(status: JobStatus | string | null | undefined): boolean {
  return status === "pending" || status === "running";
}

export function matchesJobFilter(job: Pick<Job, "status">, filter: JobFilter): boolean {
  if (filter === "all") return true;
  if (filter === "active") return isActiveStatus(job.status);
  return job.status === filter;
}

export function filterJobs<T extends Pick<Job, "status">>(jobs: T[], filter: JobFilter): T[] {
  if (filter === "all") return jobs;
  return jobs.filter((job) => matchesJobFilter(job, filter));
}

export function jobStatusLabel(job: Pick<Job, "status" | "cancel_requested">): string {
  switch (job.status) {
    case "pending":
      return "Queued";
    case "running":
      return job.cancel_requested ? "Cancelling…" : "Running";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return String(job.status);
  }
}

export function jobStatusTone(job: Pick<Job, "status" | "cancel_requested">): JobTone {
  switch (job.status) {
    case "pending":
      return "neutral";
    case "running":
      return job.cancel_requested ? "warn" : "accent";
    case "completed":
      return "good";
    case "failed":
      return "bad";
    case "cancelled":
      return "warn";
    default:
      return "neutral";
  }
}

/** Clamp a stored 0–100 progress value into a safe width percentage. */
export function progressPercent(progress: number | null | undefined): number {
  if (progress === null || progress === undefined || !Number.isFinite(progress)) return 0;
  return Math.min(100, Math.max(0, progress));
}

export function canCancelJob(job: Pick<Job, "status" | "cancel_requested">): boolean {
  return isActiveStatus(job.status) && !job.cancel_requested;
}

export function canDeleteJob(job: Pick<Job, "status">): boolean {
  return isTerminalStatus(job.status);
}

/**
 * Label for the job detail action that queues a fresh copy of a finished job, or null while the job is
 * still pending or running (the server rejects retries of active jobs with 409).
 */
export function jobRetryLabel(status: JobStatus | string | null | undefined): string | null {
  if (status === "failed" || status === "cancelled") return "Retry";
  if (status === "completed") return "Run again";
  return null;
}

/** Read the selected job id from a location hash such as `#/jobs?job=abc123`. */
export function jobIdFromHash(hash: string): string | null {
  const index = hash.indexOf("?");
  if (index < 0) return null;
  const value = new URLSearchParams(hash.slice(index + 1)).get("job");
  const trimmed = value ? value.trim() : "";
  return trimmed || null;
}

/** Whether a location hash asks the Job Center to open its "new job" form, e.g. `#/jobs?new=1`. */
export function jobNewRequested(hash: string): boolean {
  const index = hash.indexOf("?");
  if (index < 0) return false;
  return new URLSearchParams(hash.slice(index + 1)).get("new") === "1";
}

/** Job Center hash: a selected job, the new-job form, or the plain list. A job id wins over `newJob`. */
export function jobCenterHash(jobId?: string | null, newJob = false): string {
  if (jobId) return "#/jobs?job=" + encodeURIComponent(jobId);
  return newJob ? "#/jobs?new=1" : "#/jobs";
}

/** Navigate to the Job Center with a job preselected, or with the new-job form open (AppContext listens for hashchange). */
export function openJobCenter(jobId?: string | null, newJob = false): void {
  const next = jobCenterHash(jobId, newJob);
  if (window.location.hash !== next) window.location.hash = next;
}

/** Wall-clock time of a log line as HH:MM:SS in the viewer's local timezone. */
export function formatLogTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  const pad = (value: number) => String(value).padStart(2, "0");
  return pad(date.getHours()) + ":" + pad(date.getMinutes()) + ":" + pad(date.getSeconds());
}

/** Append freshly polled log lines, dropping any id already shown (safe to call repeatedly). */
export function mergeLogLines<T extends { id: number }>(current: T[], incoming: T[]): T[] {
  if (incoming.length === 0) return current;
  if (current.length === 0) return [...incoming];
  const lastId = current[current.length - 1].id;
  const fresh = incoming.filter((line) => line.id > lastId);
  return fresh.length ? [...current, ...fresh] : current;
}

/**
 * Refresh interval for the job list. With the shared event stream connected and nothing active,
 * the stream itself reports any queue change, so the list only needs an occasional safety-net
 * refresh. While work is active (live progress) or the stream is down, poll at the fast cadence.
 */
export function jobPollDelayMs(hasActive: boolean, liveConnected: boolean): number {
  return hasActive || !liveConnected ? JOB_POLL_FAST_MS : JOB_POLL_IDLE_MS;
}

/** Longest search text accepted by the job search box (the API accepts up to 200 characters). */
export const JOB_SEARCH_MAX = 120;

/** Collapse whitespace and trim a job search so "  a   b " and "a b" are treated as the same search. */
export function normalizeJobSearch(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, JOB_SEARCH_MAX);
}

export interface JobListEmptyText {
  title: string;
  body: string;
}

/** Empty-state copy for the job list, taking the status tab, type filter and search text into account. */
export function jobListEmptyText(filter: JobFilter, typeFilter: JobType | "all", search = ""): JobListEmptyText {
  const needle = normalizeJobSearch(search);
  const typeNote = typeFilter === "all" ? "" : " of type " + jobTypeLabel(typeFilter);
  if (needle) {
    const statusNote = filter === "all" ? "" : " with status " + JOB_FILTER_LABELS[filter].toLowerCase();
    return {
      title: "No jobs match “" + needle + "”",
      body: "Search looks in the title, id, type, stage and error of stored jobs" + statusNote + typeNote + ". Clear the search or widen the filters to see more.",
    };
  }
  if (filter === "active") {
    return {
      title: "No active jobs",
      body: "Nothing is queued or running" + typeNote + " right now. Start work from Speech Lab, Sound Classification, ML Experiments or Pipeline Builder, or queue one with “New job”.",
    };
  }
  if (filter === "all") {
    return {
      title: "No jobs yet",
      body: "Background jobs" + typeNote + " appear here with live progress, logs, results and history. Queue one with “New job” or from any tool page.",
    };
  }
  return {
    title: "No " + JOB_FILTER_LABELS[filter].toLowerCase() + " jobs",
    body: "No " + JOB_FILTER_LABELS[filter].toLowerCase() + " jobs" + typeNote + " are stored in the history.",
  };
}

/** Subtitle for the job list card: how many jobs are shown, and whether a search narrowed them. */
export function jobsListSummary(total: number, search = ""): string {
  const needle = normalizeJobSearch(search);
  const count = total + " job" + (total === 1 ? "" : "s");
  if (needle) return count + (total === 1 ? " matches “" : " match “") + needle + "” · newest first";
  return count + " in this view · newest first";
}

/** Compact signature of the queue counts; any change means the list and stats should be reloaded. */
export function jobCountsSignature(counts: Partial<JobCounts> | null | undefined): string {
  if (!counts) return "";
  return [counts.pending, counts.running, counts.completed, counts.failed, counts.cancelled, counts.active, counts.total].map((value) => value ?? 0).join(",");
}
