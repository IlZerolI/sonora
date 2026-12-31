import { describe, expect, it } from "vitest";
import type { Job } from "../api/types";
import {
  JOB_FILTERS,
  JOB_POLL_FAST_MS,
  JOB_POLL_IDLE_MS,
  JOB_SEARCH_MAX,
  JOB_TYPE_OPTIONS,
  canCancelJob,
  canDeleteJob,
  filterJobs,
  formatLogTime,
  isActiveStatus,
  isTerminalStatus,
  jobCenterHash,
  jobCountsSignature,
  jobIdFromHash,
  jobListEmptyText,
  jobNewRequested,
  jobPollDelayMs,
  jobRetryLabel,
  jobStatusLabel,
  jobStatusTone,
  jobTypeLabel,
  jobsListSummary,
  matchesJobFilter,
  mergeLogLines,
  normalizeJobSearch,
  progressPercent,
} from "./jobs";

function job(status: Job["status"], extra: Partial<Job> = {}): Job {
  return {
    id: "j1",
    type: "classify",
    title: "Classify 'x'",
    status,
    progress: 0,
    stage: "",
    error: null,
    cancel_requested: false,
    worker: null,
    attempts: 0,
    log_count: 0,
    dedupe_key: null,
    created_at: "2026-12-30T10:00:00Z",
    started_at: null,
    finished_at: null,
    heartbeat_at: null,
    duration_s: null,
    queue_s: null,
    has_result: false,
    ...extra,
  };
}

describe("job filters", () => {
  const jobs = (["pending", "running", "completed", "failed", "cancelled"] as const).map((status, index) => job(status, { id: "j" + index }));

  it("treats 'all' as no filter and 'active' as pending + running", () => {
    expect(filterJobs(jobs, "all")).toHaveLength(5);
    expect(filterJobs(jobs, "active").map((item) => item.status)).toEqual(["pending", "running"]);
  });

  it("matches each concrete status exactly", () => {
    expect(filterJobs(jobs, "completed").map((item) => item.status)).toEqual(["completed"]);
    expect(filterJobs(jobs, "failed").map((item) => item.status)).toEqual(["failed"]);
    expect(filterJobs(jobs, "cancelled").map((item) => item.status)).toEqual(["cancelled"]);
    expect(filterJobs(jobs, "pending").map((item) => item.status)).toEqual(["pending"]);
    expect(filterJobs(jobs, "running").map((item) => item.status)).toEqual(["running"]);
  });

  it("never reports completed jobs as active", () => {
    expect(matchesJobFilter(job("completed"), "active")).toBe(false);
    expect(matchesJobFilter(job("failed"), "active")).toBe(false);
    expect(matchesJobFilter(job("cancelled"), "active")).toBe(false);
  });

  it("keeps the filter order stable for the tab strip", () => {
    expect(JOB_FILTERS).toEqual(["active", "pending", "running", "completed", "failed", "cancelled", "all"]);
  });
});

describe("job labels and tones", () => {
  it("labels queued, running, cancelling and terminal states", () => {
    expect(jobStatusLabel(job("pending"))).toBe("Queued");
    expect(jobStatusLabel(job("running"))).toBe("Running");
    expect(jobStatusLabel(job("running", { cancel_requested: true }))).toBe("Cancelling…");
    expect(jobStatusLabel(job("completed"))).toBe("Completed");
    expect(jobStatusLabel(job("failed"))).toBe("Failed");
    expect(jobStatusLabel(job("cancelled"))).toBe("Cancelled");
  });

  it("maps statuses to badge tones", () => {
    expect(jobStatusTone(job("pending"))).toBe("neutral");
    expect(jobStatusTone(job("running"))).toBe("accent");
    expect(jobStatusTone(job("running", { cancel_requested: true }))).toBe("warn");
    expect(jobStatusTone(job("completed"))).toBe("good");
    expect(jobStatusTone(job("failed"))).toBe("bad");
    expect(jobStatusTone(job("cancelled"))).toBe("warn");
  });

  it("gives every job type a friendly label", () => {
    expect(jobTypeLabel("transcribe")).toBe("Transcription");
    expect(jobTypeLabel("classify")).toBe("Classification");
    expect(jobTypeLabel("train_experiment")).toBe("Training");
    expect(jobTypeLabel("batch_analysis")).toBe("Batch analysis");
    expect(jobTypeLabel("pipeline")).toBe("Pipeline");
    expect(jobTypeLabel("something_new")).toBe("something_new");
    expect(JOB_TYPE_OPTIONS[0].value).toBe("all");
  });
});

describe("job actions and progress", () => {
  it("clamps progress into 0–100 and tolerates bad values", () => {
    expect(progressPercent(42.5)).toBe(42.5);
    expect(progressPercent(-3)).toBe(0);
    expect(progressPercent(140)).toBe(100);
    expect(progressPercent(Number.NaN)).toBe(0);
    expect(progressPercent(null)).toBe(0);
    expect(progressPercent(undefined)).toBe(0);
  });

  it("only allows cancelling active jobs without a pending cancel request", () => {
    expect(canCancelJob(job("pending"))).toBe(true);
    expect(canCancelJob(job("running"))).toBe(true);
    expect(canCancelJob(job("running", { cancel_requested: true }))).toBe(false);
    expect(canCancelJob(job("completed"))).toBe(false);
    expect(canCancelJob(job("failed"))).toBe(false);
    expect(canCancelJob(job("cancelled"))).toBe(false);
  });

  it("only allows deleting terminal jobs", () => {
    expect(canDeleteJob(job("completed"))).toBe(true);
    expect(canDeleteJob(job("failed"))).toBe(true);
    expect(canDeleteJob(job("cancelled"))).toBe(true);
    expect(canDeleteJob(job("pending"))).toBe(false);
    expect(canDeleteJob(job("running"))).toBe(false);
  });

  it("classifies statuses", () => {
    expect(isActiveStatus("pending")).toBe(true);
    expect(isActiveStatus("running")).toBe(true);
    expect(isActiveStatus("completed")).toBe(false);
    expect(isTerminalStatus("cancelled")).toBe(true);
    expect(isTerminalStatus(null)).toBe(false);
  });
});

describe("job hash routing", () => {
  it("round-trips a job id through the hash", () => {
    const hash = jobCenterHash("abc123");
    expect(hash).toBe("#/jobs?job=abc123");
    expect(jobIdFromHash(hash)).toBe("abc123");
    expect(jobCenterHash(null)).toBe("#/jobs");
    expect(jobCenterHash()).toBe("#/jobs");
  });

  it("encodes ids and ignores unrelated hashes", () => {
    expect(jobCenterHash("a b/c")).toBe("#/jobs?job=a%20b%2Fc");
    expect(jobIdFromHash("#/jobs?job=a%20b%2Fc")).toBe("a b/c");
    expect(jobIdFromHash("#/jobs")).toBeNull();
    expect(jobIdFromHash("#/speech?job=x")).toBe("x");
    expect(jobIdFromHash("#/jobs?job=")).toBeNull();
    expect(jobIdFromHash("#/jobs?job=%20%20")).toBeNull();
    expect(jobIdFromHash("")).toBeNull();
  });

  it("builds and reads the new-job hash", () => {
    expect(jobCenterHash(null, true)).toBe("#/jobs?new=1");
    expect(jobCenterHash(undefined, true)).toBe("#/jobs?new=1");
    expect(jobCenterHash("abc123", true)).toBe("#/jobs?job=abc123");
    expect(jobNewRequested("#/jobs?new=1")).toBe(true);
    expect(jobNewRequested("#/jobs?job=abc123&new=1")).toBe(true);
    expect(jobNewRequested("#/jobs?new=0")).toBe(false);
    expect(jobNewRequested("#/jobs?new=true")).toBe(false);
    expect(jobNewRequested("#/jobs")).toBe(false);
    expect(jobNewRequested("")).toBe(false);
  });
});

describe("log helpers", () => {
  it("appends only lines newer than the last shown id", () => {
    const first = [
      { id: 1, message: "a" },
      { id: 2, message: "b" },
    ];
    expect(mergeLogLines(first, [])).toBe(first);
    expect(mergeLogLines([], [{ id: 5, message: "x" }])).toEqual([{ id: 5, message: "x" }]);
    const merged = mergeLogLines(first, [
      { id: 2, message: "b" },
      { id: 3, message: "c" },
      { id: 4, message: "d" },
    ]);
    expect(merged.map((line) => line.id)).toEqual([1, 2, 3, 4]);
    expect(mergeLogLines(merged, [{ id: 3, message: "c" }])).toBe(merged);
  });

  it("formats log timestamps as local HH:MM:SS", () => {
    const iso = new Date(2026, 11, 30, 9, 5, 7).toISOString();
    expect(formatLogTime(iso)).toBe("09:05:07");
    expect(formatLogTime("not a date")).toBe("--:--:--");
  });
});

describe("live update helpers", () => {
  it("polls fast while work is active or the event stream is down, slowly while idle and connected", () => {
    expect(jobPollDelayMs(true, true)).toBe(JOB_POLL_FAST_MS);
    expect(jobPollDelayMs(true, false)).toBe(JOB_POLL_FAST_MS);
    expect(jobPollDelayMs(false, false)).toBe(JOB_POLL_FAST_MS);
    expect(jobPollDelayMs(false, true)).toBe(JOB_POLL_IDLE_MS);
    expect(JOB_POLL_IDLE_MS).toBeGreaterThan(JOB_POLL_FAST_MS);
  });

  it("signs the queue counts so a live update only triggers a reload when they change", () => {
    const counts = { pending: 0, running: 1, completed: 4, failed: 1, cancelled: 1, active: 1, total: 7 };
    expect(jobCountsSignature(counts)).toBe("0,1,4,1,1,1,7");
    expect(jobCountsSignature({ ...counts })).toBe(jobCountsSignature(counts));
    expect(jobCountsSignature({ ...counts, running: 0, active: 0, completed: 5 })).not.toBe(jobCountsSignature(counts));
    expect(jobCountsSignature(null)).toBe("");
    expect(jobCountsSignature(undefined)).toBe("");
    expect(jobCountsSignature({ active: 2 })).toBe("0,0,0,0,0,2,0");
  });
});

describe("job search helpers", () => {
  it("normalises the search text", () => {
    expect(normalizeJobSearch("  šum   rijeke ")).toBe("šum rijeke");
    expect(normalizeJobSearch("\t\n ")).toBe("");
    expect(normalizeJobSearch("x".repeat(200))).toHaveLength(JOB_SEARCH_MAX);
    expect(JOB_SEARCH_MAX).toBe(120);
  });

  it("summarises the list count with and without a search", () => {
    expect(jobsListSummary(6)).toBe("6 jobs in this view · newest first");
    expect(jobsListSummary(1, "  ")).toBe("1 job in this view · newest first");
    expect(jobsListSummary(1, " pipeline ")).toBe("1 job matches “pipeline” · newest first");
    expect(jobsListSummary(0, "zzz")).toBe("0 jobs match “zzz” · newest first");
  });

  it("explains an empty list differently for a search, a filter or a new install", () => {
    const none = jobListEmptyText("all", "all", "zzz");
    expect(none.title).toBe("No jobs match “zzz”");
    expect(none.body).toContain("title, id, type, stage and error");
    const narrowed = jobListEmptyText("failed", "pipeline", "zzz");
    expect(narrowed.body).toContain("with status failed of type Pipeline");
    // Without a search the original messages are kept, and whitespace-only searches count as no search.
    expect(jobListEmptyText("all", "all").title).toBe("No jobs yet");
    expect(jobListEmptyText("active", "all", "   ").title).toBe("No active jobs");
    expect(jobListEmptyText("failed", "all").title).toBe("No failed jobs");
    expect(jobListEmptyText("failed", "pipeline").body).toContain("No failed jobs of type Pipeline");
  });
});

describe("jobRetryLabel", () => {
  it("offers Retry for failed and cancelled jobs and Run again for completed ones", () => {
    expect(jobRetryLabel("failed")).toBe("Retry");
    expect(jobRetryLabel("cancelled")).toBe("Retry");
    expect(jobRetryLabel("completed")).toBe("Run again");
  });

  it("offers nothing while a job is pending or running, or for unknown values", () => {
    expect(jobRetryLabel("pending")).toBeNull();
    expect(jobRetryLabel("running")).toBeNull();
    expect(jobRetryLabel(null)).toBeNull();
    expect(jobRetryLabel(undefined)).toBeNull();
    expect(jobRetryLabel("")).toBeNull();
    expect(jobRetryLabel("archived")).toBeNull();
  });

  it("is offered exactly for the jobs that can also be deleted", () => {
    for (const status of ["pending", "running", "completed", "failed", "cancelled"] as const) {
      expect(jobRetryLabel(status) !== null).toBe(canDeleteJob({ status }));
    }
  });
});
