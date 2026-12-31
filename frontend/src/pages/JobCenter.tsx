import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Activity, Ban, BrainCircuit, FlaskConical, GitBranch, Layers, ListChecks, MessageSquareText, Play, Plus, RefreshCw, RotateCcw, Search, Trash2, X, type LucideIcon } from "lucide-react";
import { ApiError, api, errorMessage } from "../api/client";
import type { Asset, BatchAnalysisName, Job, JobLogLine, JobProgress, JobRequest, JobStats, JobType } from "../api/types";
import { PageHeader, Tabs } from "../components/page";
import { Badge, Button, Card, CopyButton, EmptyState, Field, InlineError, KV, Notice, Segmented, Spinner, Stat, Toggle, cx } from "../components/ui";
import { formatClock, formatNumber, formatPercent, formatRelativeTime, formatSeconds } from "../lib/format";
import { useAsync } from "../lib/hooks";
import {
  JOB_FILTER_LABELS,
  JOB_FILTERS,
  JOB_SEARCH_MAX,
  JOB_TYPE_OPTIONS,
  canCancelJob,
  canDeleteJob,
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
  mergeLogLines,
  normalizeJobSearch,
  progressPercent,
  type JobFilter,
} from "../lib/jobs";
import { useApp } from "../state/AppContext";
import { isTypingTarget } from "../lib/transport";
import { useJobsLive } from "../state/jobsLive";

const PAGE_SIZE = 50;
const LOG_BATCH = 2000;

/** Small pictogram per job type, used in the list and the detail header for quick scanning. */
const JOB_TYPE_ICONS: Record<JobType, LucideIcon> = {
  transcribe: MessageSquareText,
  classify: FlaskConical,
  train_experiment: BrainCircuit,
  batch_analysis: Layers,
  pipeline: GitBranch,
};

function TypeIcon({ type }: { type: JobType }) {
  const Icon = JOB_TYPE_ICONS[type] ?? ListChecks;
  return <Icon size={12} aria-hidden className="job-type-icon" />;
}

/** Tailwind-free class suffix for the progress fill colour. */
function progressTone(job: Pick<Job, "status" | "cancel_requested">): string {
  switch (job.status) {
    case "pending":
      return "is-pending";
    case "running":
      return job.cancel_requested ? "is-warn" : "";
    case "completed":
      return "is-good";
    case "failed":
      return "is-bad";
    case "cancelled":
      return "is-warn";
    default:
      return "";
  }
}

function isJobType(value: string): value is JobType {
  return JOB_TYPE_OPTIONS.some((option) => option.value === value && value !== "all");
}

// =============================================================================== page
export function JobCenter() {
  const { toast, selectAsset, assets } = useApp();
  // Shared queue stream (one connection per tab): tells us the moment the queue changes.
  const live = useJobsLive();

  // --- list + stats
  const [stats, setStats] = useState<JobStats | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [listTotal, setListTotal] = useState(0);
  const [listReady, setListReady] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [filter, setFilter] = useState<JobFilter>("all");
  const [typeFilter, setTypeFilter] = useState<JobType | "all">("all");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [workerBusy, setWorkerBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [showForm, setShowForm] = useState(() => jobNewRequested(window.location.hash));
  // Search text as typed (query) and as applied to the list after a short debounce (search).
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  // Ticks once a minute so relative timestamps ("just now", "5m ago") in the list stay accurate.
  const [nowMs, setNowMs] = useState(() => Date.now());

  // --- selected job
  const [selectedId, setSelectedId] = useState<string | null>(() => jobIdFromHash(window.location.hash));
  const selectedRef = useRef<string | null>(selectedId);
  const [detail, setDetail] = useState<Job | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [logs, setLogs] = useState<JobLogLine[]>([]);
  const [logTotal, setLogTotal] = useState(0);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [sseLive, setSseLive] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const detailSeq = useRef(0);
  const listSeq = useRef(0);
  const logCursorRef = useRef(0);
  const logTotalRef = useRef(0);
  const detailActiveRef = useRef(false);
  const autoSelected = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  // Last serialised stats/list: identical poll results are dropped so an idle page does not re-render.
  const statsKeyRef = useRef("");
  const jobsKeyRef = useRef("");
  // Log count the detail view already holds; the job's SSE stream uses it to spot new log lines.
  const logCountRef = useRef(0);
  const jobSseLiveRef = useRef(false);
  const liveCountsSigRef = useRef("");

  // --- data loading -----------------------------------------------------------
  const refreshList = useCallback(async () => {
    const seq = ++listSeq.current;
    try {
      const [statsResult, listResult] = await Promise.all([
        api.jobStats(),
        api.jobs({
          status: filter === "all" ? null : filter,
          type: typeFilter === "all" ? null : typeFilter,
          q: search || null,
          limit,
        }),
      ]);
      if (seq !== listSeq.current) return;
      const statsKey = JSON.stringify(statsResult);
      if (statsKey !== statsKeyRef.current) {
        statsKeyRef.current = statsKey;
        setStats(statsResult);
      }
      const jobsKey = JSON.stringify(listResult.items);
      if (jobsKey !== jobsKeyRef.current) {
        jobsKeyRef.current = jobsKey;
        setJobs(listResult.items);
      }
      setListTotal(listResult.total);
      setListError(null);
    } catch (err) {
      if (seq === listSeq.current) setListError(errorMessage(err));
    } finally {
      if (seq === listSeq.current) setListReady(true);
    }
  }, [filter, typeFilter, search, limit]);

  const loadDetail = useCallback(async (id: string) => {
    const seq = ++detailSeq.current;
    try {
      const job = await api.job(id);
      if (seq !== detailSeq.current) return;
      setDetail(job);
      setDetailError(null);
      detailActiveRef.current = isActiveStatus(job.status);
      logCountRef.current = job.log_count;
      // Fetch log lines newer than the last one we hold. A fresh selection starts from the beginning.
      let useAfter = logCursorRef.current > 0;
      let cursor = logCursorRef.current;
      for (let round = 0; round < 4; round += 1) {
        const chunk = useAfter
          ? await api.jobLogs(id, { after_id: cursor, limit: LOG_BATCH })
          : await api.jobLogs(id, { limit: LOG_BATCH });
        if (seq !== detailSeq.current) return;
        logTotalRef.current = chunk.total;
        if (chunk.items.length > 0) {
          cursor = chunk.items[chunk.items.length - 1].id;
          logCursorRef.current = cursor;
          const incoming = chunk.items;
          setLogs((prev) => mergeLogLines(prev, incoming));
        }
        useAfter = true;
        if (chunk.items.length < LOG_BATCH) break;
      }
      setLogTotal(logTotalRef.current);
      setLogsError(null);
    } catch (err) {
      if (seq !== detailSeq.current) return;
      if (err instanceof ApiError && err.status === 404) {
        detailActiveRef.current = false;
        setDetail(null);
        setLogs([]);
        setLogTotal(0);
        logCursorRef.current = 0;
        setDetailError("This job no longer exists in the history. It may have been deleted.");
      } else {
        setDetailError(errorMessage(err));
      }
    } finally {
      if (seq === detailSeq.current) setDetailLoading(false);
    }
  }, []);

  const loadDetailRef = useRef(loadDetail);
  loadDetailRef.current = loadDetail;
  const refreshListRef = useRef(refreshList);
  refreshListRef.current = refreshList;

  const selectJob = useCallback(
    (id: string | null) => {
      detailSeq.current += 1; // invalidate any in-flight detail/log request
      selectedRef.current = id;
      setSelectedId(id);
      setDetail(null);
      setDetailError(null);
      setLogs([]);
      setLogTotal(0);
      logTotalRef.current = 0;
      logCursorRef.current = 0;
      logCountRef.current = 0;
      setLogsError(null);
      setConfirmDelete(null);
      setCancelling(false);
      setRetrying(false);
      detailActiveRef.current = id !== null;
      setDetailLoading(id !== null);
      const current = window.location.hash;
      const next = jobCenterHash(id);
      if (current.startsWith("#/jobs") && current !== next) window.history.replaceState(null, "", next);
      if (id) void loadDetail(id);
    },
    [loadDetail],
  );

  // Initial list loads, then again whenever a filter or the applied search changes.
  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  // The search box is debounced so typing does not send a request per keystroke; clearing applies at once.
  useEffect(() => {
    const next = normalizeJobSearch(query);
    if (next === search) return;
    const handle = window.setTimeout(() => {
      setSearch(next);
      setLimit(PAGE_SIZE);
      setConfirmClear(false);
    }, next ? 250 : 0);
    return () => window.clearTimeout(handle);
  }, [query, search]);

  // Minute ticker for the relative timestamps in the job list.
  useEffect(() => {
    const handle = window.setInterval(() => setNowMs(Date.now()), 60000);
    return () => window.clearInterval(handle);
  }, []);

  // Press "/" anywhere on this page to jump to the job search box. Ignored while typing in a field
  // (so a slash inside a search or job form behaves normally) and with Ctrl/⌘/Alt held.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (isTypingTarget(target?.tagName, target?.isContentEditable ?? false)) return;
      const input = searchRef.current;
      if (!input) return;
      event.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Pick up a job id passed in the hash (e.g. "Run in background" buttons or a shared link).
  // `#/jobs?new=1` (the command palette's "New job…" action) opens the form; the flag is then
  // removed from the hash so a reload does not reopen the form on its own.
  useEffect(() => {
    if (jobNewRequested(window.location.hash)) window.history.replaceState(null, "", jobCenterHash(selectedRef.current));
    const initial = selectedRef.current;
    if (initial) {
      detailActiveRef.current = true;
      setDetailLoading(true);
      void loadDetail(initial);
    }
  }, [loadDetail]);

  useEffect(() => {
    const onHash = () => {
      const hash = window.location.hash;
      const id = jobIdFromHash(hash);
      if (jobNewRequested(hash)) {
        setShowForm(true);
        const cleaned = jobCenterHash(id ?? selectedRef.current);
        if (hash !== cleaned) window.history.replaceState(null, "", cleaned);
      }
      if (id && id !== selectedRef.current) selectJob(id);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [selectJob]);

  // Adaptive polling loop. While work is queued or running (or the shared event stream is down)
  // the list refreshes every 1.5 s; once nothing is active and the stream is connected, the stream
  // itself reports queue changes, so only an occasional safety-net refresh is needed. The selected
  // job's detail is polled only when its own live stream is not connected. Pauses while hidden.
  const hasActiveJobs = (stats?.counts.active ?? 0) > 0 || (live.connected && (live.update?.counts.active ?? 0) > 0);
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "hidden") return;
      void refreshListRef.current();
      const current = selectedRef.current;
      if (current && detailActiveRef.current && !jobSseLiveRef.current) void loadDetailRef.current(current);
    };
    const handle = window.setInterval(tick, jobPollDelayMs(hasActiveJobs, live.connected));
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(handle);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [hasActiveJobs, live.connected]);

  // Shared queue stream: the "update" event fires the moment the queue changes (a job is queued,
  // starts, finishes or fails). Reload the list and stats only when the queue counts really changed,
  // so progress-only events do not cause needless list requests.
  const liveCountsSig = live.connected ? jobCountsSignature(live.update?.counts) : "";
  useEffect(() => {
    if (!liveCountsSig || liveCountsSig === liveCountsSigRef.current) return;
    liveCountsSigRef.current = liveCountsSig;
    void refreshListRef.current();
  }, [liveCountsSig]);

  // Select the newest job once, after the first list arrives, if nothing was requested in the hash.
  useEffect(() => {
    if (autoSelected.current || !listReady) return;
    autoSelected.current = true;
    if (selectedRef.current === null && jobs.length > 0) selectJob(jobs[0].id);
  }, [listReady, jobs, selectJob]);

  // --- live updates for the selected job via Server-Sent Events ---------------
  const listedSelected = selectedId ? jobs.find((item) => item.id === selectedId) : undefined;
  const selectedStatus = selectedId ? (detail?.id === selectedId ? detail.status : listedSelected?.status) : undefined;
  const selectedTerminal = selectedStatus !== undefined && isTerminalStatus(selectedStatus);

  useEffect(() => {
    if (!selectedId || selectedTerminal || typeof EventSource === "undefined") {
      setSseLive(false);
      return;
    }
    let source: EventSource;
    try {
      source = new EventSource(api.jobEventsUrl(selectedId));
    } catch {
      setSseLive(false);
      return;
    }
    let stopped = false;
    const applySnapshot = (snapshot: JobProgress) => {
      if (stopped || snapshot.id !== selectedId) return;
      const logsChanged = snapshot.log_count !== logCountRef.current;
      logCountRef.current = snapshot.log_count;
      setDetail((prev) =>
        prev && prev.id === snapshot.id
          ? {
              ...prev,
              status: snapshot.status,
              progress: snapshot.progress,
              stage: snapshot.stage,
              error: snapshot.error,
              cancel_requested: snapshot.cancel_requested,
              log_count: snapshot.log_count,
              started_at: snapshot.started_at,
              finished_at: snapshot.finished_at,
              heartbeat_at: snapshot.heartbeat_at,
              duration_s: snapshot.duration_s,
              queue_s: snapshot.queue_s,
            }
          : prev,
      );
      if (isTerminalStatus(snapshot.status)) {
        detailActiveRef.current = false;
        void loadDetailRef.current(selectedId);
        void refreshListRef.current(); // keep the list, tab counts and stats in step with the detail card
      } else if (logsChanged) {
        // New log lines were written: fetch the detail and only the log tail after our cursor.
        void loadDetailRef.current(selectedId);
      }
    };
    source.addEventListener("progress", (event) => {
      try {
        applySnapshot(JSON.parse((event as MessageEvent).data) as JobProgress);
      } catch {
        // Ignore an unreadable event; the next poll overwrites the state anyway.
      }
    });
    source.addEventListener("end", (event) => {
      try {
        applySnapshot(JSON.parse((event as MessageEvent).data) as JobProgress);
      } catch {
        // Unreadable final snapshot: fetch the job once so it settles on its real final state.
        if (!stopped) void loadDetailRef.current(selectedId);
      }
      stopped = true;
      source.close();
      setSseLive(false);
    });
    source.onerror = () => {
      // The browser reconnects on its own, but polling already covers progress; close to avoid noise.
      if (stopped) return;
      stopped = true;
      source.close();
      setSseLive(false);
    };
    setSseLive(true);
    return () => {
      stopped = true;
      source.close();
      setSseLive(false);
    };
  }, [selectedId, selectedTerminal]);

  // Let the polling tick see whether the selected job's own stream is live (refs avoid re-subscribing).
  useEffect(() => {
    jobSseLiveRef.current = sseLive;
  }, [sseLive]);

  // --- actions -----------------------------------------------------------------
  const changeFilter = (next: JobFilter) => {
    setFilter(next);
    setLimit(PAGE_SIZE);
    setConfirmClear(false);
  };
  const changeTypeFilter = (next: string) => {
    setTypeFilter(next === "all" || !isJobType(next) ? "all" : next);
    setLimit(PAGE_SIZE);
    setConfirmClear(false);
  };

  const changeWorkers = async (delta: number) => {
    if (!stats || workerBusy) return;
    const next = Math.min(stats.engine.max_workers, Math.max(1, stats.engine.workers + delta));
    if (next === stats.engine.workers) return;
    setWorkerBusy(true);
    try {
      const result = await api.setJobWorkers(next);
      statsKeyRef.current = JSON.stringify(result);
      setStats(result);
      toast("success", "Worker pool set to " + result.engine.workers + " worker" + (result.engine.workers === 1 ? "" : "s") + ". The setting is saved for future starts.");
    } catch (err) {
      toast("error", "Could not change the worker count: " + errorMessage(err));
    } finally {
      setWorkerBusy(false);
    }
  };

  const clearFinished = async () => {
    setClearing(true);
    try {
      const result = await api.clearFinishedJobs();
      setConfirmClear(false);
      if (result.deleted > 0) {
        toast("success", "Deleted " + result.deleted + " finished job" + (result.deleted === 1 ? "" : "s") + " (" + result.removed_log_lines + " log line" + (result.removed_log_lines === 1 ? "" : "s") + ").");
        if (selectedRef.current && detail && isTerminalStatus(detail.status) && result.job_ids.includes(detail.id)) {
          selectJob(null);
          autoSelected.current = true; // do not immediately auto-select another history item
        }
      } else {
        toast("info", "No finished jobs to clear.");
      }
      await refreshList();
    } catch (err) {
      toast("error", "Could not clear finished jobs: " + errorMessage(err));
    } finally {
      setClearing(false);
    }
  };

  const cancelSelected = async () => {
    if (!detail) return;
    setCancelling(true);
    try {
      const updated = await api.cancelJob(detail.id);
      if (selectedRef.current === updated.id) {
        setDetail(updated);
        detailActiveRef.current = isActiveStatus(updated.status);
      }
      if (updated.status === "cancelled") toast("success", "Queued job cancelled before it started.");
      else toast("info", "Cancellation requested. The worker stops at the next safe checkpoint.");
      await refreshList();
      if (selectedRef.current === updated.id) void loadDetail(updated.id);
    } catch (err) {
      toast("error", "Could not cancel the job: " + errorMessage(err));
    } finally {
      setCancelling(false);
    }
  };

  const deleteSelected = async () => {
    if (!detail || deleting) return;
    const target = detail;
    const nextId = jobs.find((item) => item.id !== target.id)?.id ?? null;
    setDeleting(true);
    try {
      await api.deleteJob(target.id);
      toast("success", "Deleted job " + target.id + " and its logs.");
      if (selectedRef.current === target.id) {
        autoSelected.current = true;
        selectJob(nextId);
      }
      await refreshList();
    } catch (err) {
      toast("error", "Could not delete the job: " + errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  // Queue a fresh copy of the finished job that is open in the detail panel. The server re-validates
  // the stored parameters (409 when an identical job is already active, 404 when an input is gone).
  const retrySelected = async () => {
    if (!detail || retrying) return;
    setRetrying(true);
    try {
      const job = await api.retryJob(detail.id);
      toast("success", "Queued again: " + job.title + ".");
      autoSelected.current = true;
      selectJob(job.id);
      void refreshList();
    } catch (err) {
      toast("error", "Could not retry the job: " + errorMessage(err));
    } finally {
      setRetrying(false);
    }
  };

  const onCreated = useCallback(
    (job: Job) => {
      toast("success", "Queued: " + job.title + ".");
      autoSelected.current = true;
      selectJob(job.id);
      void refreshList();
    },
    [refreshList, selectJob, toast],
  );

  const selectOutputAsset = useCallback(
    (id: string) => {
      selectAsset(id);
      toast("info", "Selected the output recording in the top bar. Open Workspace to play or process it.");
    },
    [selectAsset, toast],
  );

  // --- derived -------------------------------------------------------------------
  const counts = stats?.counts;
  const engine = stats?.engine;
  const tabs = useMemo(() => {
    return JOB_FILTERS.map((id) => {
      const count = counts ? (id === "all" ? counts.total : counts[id]) : 0;
      const label = JOB_FILTER_LABELS[id] + (count > 0 ? " (" + count + ")" : "");
      return { id, label };
    });
  }, [counts]);

  const empty = jobListEmptyText(filter, typeFilter, search);
  const readyToDelete = detail !== null && canDeleteJob(detail);

  return (
    <div className="page-inner">
      <PageHeader
        title="Job Center"
        subtitle="Long-running work — transcription, classification, training, batch analysis and pipelines — runs on background workers while you keep using SONORA. Progress, logs, results and history are stored locally in SQLite."
        actions={
          <>
            <Button variant={showForm ? "ghost" : "primary"} icon={showForm ? undefined : <Plus size={15} />} onClick={() => setShowForm((value) => !value)}>
              {showForm ? "Hide new job form" : "New job"}
            </Button>
            <Button
              icon={<RefreshCw size={14} />}
              onClick={() => {
                void refreshList();
                if (selectedRef.current) void loadDetail(selectedRef.current);
              }}
            >
              Refresh
            </Button>
          </>
        }
      />

      <div className="stat-grid jobs-stats">
        <Stat
          label={counts && counts.active > 0 ? <span className="stat-live"><span className="live-dot" aria-hidden />Active</span> : "Active"}
          value={counts ? counts.active : "—"}
          sub={counts ? counts.running + " running · " + counts.pending + " queued" : " "}
          tone={counts && counts.active > 0 ? "accent" : undefined}
        />
        <Stat label="Queued" value={counts ? counts.pending : "—"} sub="Waiting for a worker" />
        <Stat label="Running" value={counts ? counts.running : "—"} sub={engine ? "of " + engine.workers + " worker slot" + (engine.workers === 1 ? "" : "s") : " "} />
        <Stat label="Completed" value={counts ? counts.completed : "—"} sub="Results saved" />
        <Stat label="Failed" value={counts ? counts.failed : "—"} sub="Error kept in the job log" tone={counts && counts.failed > 0 ? "bad" : undefined} />
        <Stat label="Cancelled" value={counts ? counts.cancelled : "—"} sub="Stopped on request" />
      </div>

      <section className="card">
        <div className="card-body">
          <div className="jobs-toolbar" style={{ marginBottom: 0 }}>
            <div className="btn-row wrap">
              <Badge tone={engine?.running ? "good" : "neutral"}>{engine?.running ? "engine running" : "engine stopped"}</Badge>
              <span className="small">
                Worker pool: <strong className="mono">{engine ? engine.workers : "—"}</strong> of {engine ? engine.max_workers : "—"} slots
                <span className="dim"> · {engine ? engine.worker_threads_alive : "—"} thread(s) alive · {engine ? engine.active_jobs.length : 0} executing</span>
              </span>
            </div>
            <div className="btn-row wrap">
              <div className="btn-row" role="group" aria-label="Worker slots">
                <Button size="sm" variant="subtle" aria-label="Decrease worker slots" disabled={workerBusy || !engine || engine.workers <= 1} onClick={() => void changeWorkers(-1)}>
                  −
                </Button>
                <span className="mono small" aria-live="polite">{engine ? engine.workers : "—"} worker{engine && engine.workers === 1 ? "" : "s"}</span>
                <Button size="sm" variant="subtle" aria-label="Increase worker slots" disabled={workerBusy || !engine || engine.workers >= engine.max_workers} onClick={() => void changeWorkers(1)}>
                  +
                </Button>
              </div>
              {confirmClear ? (
                <>
                  <Button size="sm" variant="danger" icon={<Trash2 size={13} />} busy={clearing} onClick={() => void clearFinished()}>
                    Delete finished jobs
                  </Button>
                  <Button size="sm" variant="subtle" disabled={clearing} onClick={() => setConfirmClear(false)}>
                    Keep
                  </Button>
                </>
              ) : (
                <Button size="sm" variant="subtle" icon={<Trash2 size={13} />} disabled={!counts || counts.total - counts.active === 0} onClick={() => setConfirmClear(true)}>
                  Clear finished{counts && counts.total - counts.active > 0 ? " (" + (counts.total - counts.active) + ")" : ""}
                </Button>
              )}
            </div>
          </div>
          <p className="inline-note" style={{ marginTop: 8 }}>
            Queued jobs start as soon as a worker is free. {engine && engine.exclusive_types.length > 0 ? engine.exclusive_types.map(jobTypeLabel).join(", ") + " run one at a time; " : ""}
            other types share the pool. Changes to the pool size are saved and survive restarts. Jobs left running by an unclean shutdown are recovered when the backend starts again.
          </p>
        </div>
      </section>

      <div className="jobs-layout">
        {/* ------------------------------------------------------------ job list */}
        <Card className="jobs-list-card" title="Jobs" icon={<ListChecks size={16} />} subtitle={jobsListSummary(listTotal, search)}>
          <div className="jobs-toolbar">
            <Tabs<JobFilter> tabs={tabs} value={filter} onChange={changeFilter} />
            <select className="input select select-sm" aria-label="Filter by job type" value={typeFilter} onChange={(event) => changeTypeFilter(event.target.value)}>
              {JOB_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </div>
          <div className="jobs-search">
            <Search size={14} aria-hidden className="jobs-search-icon" />
            <input
              ref={searchRef}
              type="search"
              className="input input-sm"
              placeholder="Search title, id, type, stage or error"
              aria-label="Search jobs"
              aria-keyshortcuts="/"
              title="Press / to jump to search"
              maxLength={JOB_SEARCH_MAX}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  setQuery("");
                }
              }}
            />
            {query && (
              <button type="button" className="icon-btn jobs-search-clear" aria-label="Clear search" title="Clear search" onClick={() => setQuery("")}>
                <X size={13} />
              </button>
            )}
          </div>
          {listError && <InlineError message={"Could not load jobs: " + listError} onDismiss={() => setListError(null)} />}
          {!listReady && <Spinner label="Loading jobs…" />}
          {listReady && jobs.length === 0 && !listError && (
            <EmptyState
              icon={<ListChecks size={22} />}
              title={empty.title}
              action={search ? <Button size="sm" onClick={() => setQuery("")}>Clear search</Button> : undefined}
            >
              {empty.body}
            </EmptyState>
          )}
          {jobs.length > 0 && (
            <ul className="item-list job-list">
              {jobs.map((job) => (
                <li key={job.id}>
                  <JobRow job={job} active={job.id === selectedId} now={nowMs} onSelect={selectJob} />
                </li>
              ))}
            </ul>
          )}
          {jobs.length < listTotal && (
            <div className="run-bar">
              <Button size="sm" onClick={() => setLimit((value) => Math.min(500, value + PAGE_SIZE))}>
                Load more ({listTotal - jobs.length} remaining)
              </Button>
            </div>
          )}
        </Card>

        {/* ------------------------------------------------------------ new job + detail */}
        <div className="stack">
          {showForm && <NewJobForm assets={assets} onCreated={onCreated} />}

          {detailError && !detail && (
            <Card>
              <InlineError message={detailError} onDismiss={() => setDetailError(null)} />
              <p className="inline-note">Pick another job from the list on the left, or queue a new one.</p>
            </Card>
          )}

          {!detail && !detailError && (
            <Card>
              <div className="jobs-empty-detail">
                {detailLoading ? (
                  <Spinner label="Loading job…" />
                ) : (
                  <EmptyState icon={<Activity size={22} />} title="Select a job">
                    Choose a job on the left to see its stage, live progress, execution log, parameters and result. Use “New job” to queue work directly from here.
                  </EmptyState>
                )}
              </div>
            </Card>
          )}

          {detail && (
            <section className="card" aria-label={"Job " + detail.id}>
              <div className="card-body">
                <div className="job-detail-head">
                  <div className="job-detail-heading">
                    <div className="job-row-top">
                      <Badge tone={jobStatusTone(detail)}>{jobStatusLabel(detail)}</Badge>
                      <span className="dim small job-type"><TypeIcon type={detail.type} />{jobTypeLabel(detail.type)}</span>
                      {sseLive && isActiveStatus(detail.status) && <Badge tone="info" title="Live updates from the server event stream">live</Badge>}
                      {detail.attempts > 1 && <Badge tone="warn" title="The job was interrupted (for example by a restart) and picked up again">attempt {detail.attempts}</Badge>}
                    </div>
                    <h2 className="job-detail-title">{detail.title}</h2>
                    <div className="job-id-row">
                      <span className="job-id">{detail.id}</span>
                      <CopyButton text={detail.id} label="Copy ID" />
                    </div>
                  </div>
                  <div className="job-detail-actions">
                    {jobRetryLabel(detail.status) && (
                      <Button variant="primary" size="sm" icon={<RotateCcw size={13} />} busy={retrying} onClick={() => void retrySelected()}>
                        {jobRetryLabel(detail.status)}
                      </Button>
                    )}
                    {canCancelJob(detail) && (
                      <Button variant="danger" size="sm" icon={<Ban size={13} />} busy={cancelling} onClick={() => void cancelSelected()}>
                        Cancel job
                      </Button>
                    )}
                    {readyToDelete && (confirmDelete === detail.id ? (
                      <>
                        <Button variant="danger" size="sm" icon={<Trash2 size={13} />} busy={deleting} onClick={() => void deleteSelected()}>
                          Confirm delete
                        </Button>
                        <Button variant="subtle" size="sm" disabled={deleting} onClick={() => setConfirmDelete(null)}>
                          Keep
                        </Button>
                      </>
                    ) : (
                      <Button variant="danger" size="sm" icon={<Trash2 size={13} />} onClick={() => setConfirmDelete(detail.id)}>
                        Delete
                      </Button>
                    ))}
                  </div>
                </div>

                <div className="job-section">
                  <div className="job-progress-head">
                    <span className="job-progress-stage">
                      {detail.stage || (detail.status === "pending" ? "Waiting for a free worker slot" : detail.status === "completed" ? "Completed" : "—")}
                    </span>
                    <span className="job-progress-value">{formatPercent(progressPercent(detail.progress), 1)}</span>
                  </div>
                  <div
                    className="job-progress job-progress-lg"
                    role="progressbar"
                    aria-label="Job progress"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(progressPercent(detail.progress))}
                    aria-valuetext={formatPercent(progressPercent(detail.progress), 0)}
                  >
                    <span
                      className={cx("job-progress-fill", progressTone(detail), detail.status === "running" && "is-striped")}
                      style={{ width: progressPercent(detail.progress).toFixed(1) + "%" }}
                    />
                  </div>
                </div>

                {detail.cancel_requested && isActiveStatus(detail.status) && (
                  <div className="job-section">
                    <Notice tone="warn" title="Cancellation requested">
                      The worker stops at the next safe checkpoint. Progress shown above is kept for reference and no result is saved. Original audio is never modified.
                    </Notice>
                  </div>
                )}
                {detail.status === "failed" && (
                  <div className="job-section">
                    <Notice tone="bad" title="The job failed">
                      {detail.error || "No error message was recorded. Check the log below for the last step that ran."}
                    </Notice>
                  </div>
                )}
                {detail.status === "cancelled" && (
                  <div className="job-section">
                    <Notice tone="warn" title="Job cancelled">
                      This job stopped before finishing and saved no result. Progress shown above is where it stopped. Original audio is never modified.
                    </Notice>
                  </div>
                )}

                {detail.status === "completed" && (
                  <div className="job-section">
                    <h3 className="subhead">Result</h3>
                    {detail.result ? (
                      <JobResult job={detail} onSelectAsset={selectOutputAsset} />
                    ) : (
                      <p className="dim small">The job completed without storing a result payload. See the log below.</p>
                    )}
                  </div>
                )}

                <div className="job-section">
                  <h3 className="subhead">Details</h3>
                  <dl className="kv-list kv-2col">
                    <KV label="Created">{formatClock(detail.created_at)}</KV>
                    <KV label="Started">{formatClock(detail.started_at)}</KV>
                    <KV label="Finished">{formatClock(detail.finished_at)}</KV>
                    <KV label="Queue wait">{formatSeconds(detail.queue_s, 2)}</KV>
                    <KV label="Run time">
                      {detail.duration_s !== null ? formatSeconds(detail.duration_s, 2) : isActiveStatus(detail.status) ? (detail.status === "running" ? "in progress" : "not started") : "—"}
                    </KV>
                    <KV label="Worker"><span className="mono">{detail.worker ?? "—"}</span></KV>
                    <KV label="Attempts">{detail.attempts}</KV>
                    <KV label="Log lines">{detail.log_count}</KV>
                  </dl>
                </div>

                <div className="job-section">
                  <div className="job-progress-head" style={{ marginBottom: 6 }}>
                    <h3 className="subhead" style={{ margin: 0 }}>Execution log</h3>
                    <span className="mono dim small">{logs.length}{logTotal > logs.length ? " / " + logTotal : ""} line{logs.length === 1 && logTotal <= 1 ? "" : "s"}</span>
                  </div>
                  {logsError && <InlineError message={logsError} />}
                  {logs.length === 0 ? (
                    <p className="dim small" style={{ margin: 0 }}>
                      {isActiveStatus(detail.status) ? "No log lines yet. The worker writes here as soon as the job starts." : "This job did not write any log lines."}
                    </p>
                  ) : (
                    <LogLines key={detail.id} lines={logs} />
                  )}
                </div>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

// =============================================================================== list row
const JobRow = memo(function JobRow({ job, active, now, onSelect }: { job: Job; active: boolean; now: number; onSelect: (id: string) => void }) {
  const pct = progressPercent(job.progress);
  const stamp = job.finished_at ?? job.created_at;
  const subtitle = job.status === "failed" ? job.error || "Failed" : job.stage || (job.status === "pending" ? "Waiting for a free worker slot" : "");
  const showProgress = job.status === "running" || job.status === "pending";
  return (
    <button type="button" className={cx("item-row job-row", active && "is-active")} onClick={() => onSelect(job.id)} aria-current={active ? "true" : undefined}>
      <span className="item-main">
        <span className="job-row-top">
          <Badge tone={jobStatusTone(job)}>{jobStatusLabel(job)}</Badge>
          <span className="dim small job-type"><TypeIcon type={job.type} />{jobTypeLabel(job.type)}</span>
          <span className="job-row-time" title={(job.finished_at ? "Finished " : "Created ") + formatClock(stamp)}>{formatRelativeTime(stamp, now)}</span>
        </span>
        <span className="job-row-title">{job.title}</span>
        {subtitle && <span className="job-row-stage break" title={subtitle}>{subtitle}</span>}
        {showProgress && (
          <span className="job-row-bar">
            <span className="job-progress" aria-hidden>
              <span className={cx("job-progress-fill", progressTone(job), job.status === "running" && "is-striped")} style={{ width: pct.toFixed(1) + "%" }} />
            </span>
            <span className="job-row-pct">{Math.round(pct)}%</span>
          </span>
        )}
      </span>
    </button>
  );
});

// =============================================================================== log view
/** Execution log for the selected job. Follows the newest line while the reader stays at the bottom. */
const LogLines = memo(function LogLines({ lines }: { lines: JobLogLine[] }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  useEffect(() => {
    const box = boxRef.current;
    if (box && followRef.current) box.scrollTop = box.scrollHeight;
  }, [lines]);
  return (
    <div
      className="job-logs"
      role="log"
      aria-label="Execution log"
      ref={boxRef}
      onScroll={(event) => {
        const box = event.currentTarget;
        // Keep following only while the reader is at (or near) the bottom; scrolling up pauses it.
        followRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
      }}
    >
      {lines.map((line) => (
        <div key={line.id} className={cx("job-log-line", "job-log-" + (line.level || "info"))}>
          <span className="job-log-time">{formatLogTime(line.ts)}</span>
          <span className="job-log-level">{line.level || "info"}</span>
          <span className="job-log-msg">{line.message}</span>
        </div>
      ))}
    </div>
  );
});

// =============================================================================== result summaries
type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown, fallback = "—"): string {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return fallback;
}

function hasEntries(record: Json): boolean {
  return Object.keys(record).length > 0;
}

/** Collapsible pretty-printed JSON. The payload is only stringified once the section is opened. */
function JsonBlock({ label, value }: { label: string; value: unknown }) {
  const [opened, setOpened] = useState(false);
  const pretty = useMemo(() => (opened ? JSON.stringify(value, null, 2) : ""), [opened, value]);
  return (
    <details
      className="details"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary>{label}</summary>
      <div className="details-body">
        <pre className="code-block job-json">{pretty}</pre>
      </div>
    </details>
  );
}

const JobResult = memo(function JobResult({ job, onSelectAsset }: { job: Job; onSelectAsset: (assetId: string) => void }) {
  const result = asRecord(job.result);
  let body: ReactNode;
  if (job.type === "transcribe") body = <TranscribeResult result={result} />;
  else if (job.type === "classify") body = <ClassifyResult result={result} />;
  else if (job.type === "train_experiment") body = <TrainResult result={result} />;
  else if (job.type === "batch_analysis") body = <BatchResult result={result} />;
  else body = <PipelineResult result={result} onSelectAsset={onSelectAsset} />;
  return (
    <>
      {body}
      <div className="stack-sm" style={{ marginTop: 10 }}>
        {hasEntries(asRecord(job.params)) && <JsonBlock label="Job parameters (JSON)" value={job.params} />}
        <JsonBlock label="Full result (JSON)" value={job.result} />
      </div>
    </>
  );
});

function TranscribeResult({ result }: { result: Json }) {
  const segments = asArray(result.segments);
  const preview = segments
    .slice(0, 4)
    .map((segment) => text(asRecord(segment).text, ""))
    .filter(Boolean)
    .join(" ");
  const probability = typeof result.language_probability === "number" ? " (probability " + formatNumber(result.language_probability, 2) + ")" : "";
  return (
    <div className="stack-sm">
      <dl className="kv-list kv-2col">
        <KV label="Transcript run"><span className="mono">{text(result.id)}</span></KV>
        <KV label="Detected language">{text(result.language)}{probability}</KV>
        <KV label="Segments">{String(segments.length)}</KV>
        <KV label="Model">{text(result.model)}{text(result.model_size, "") ? " · " + text(result.model_size, "") : ""}</KV>
      </dl>
      {preview && (
        <p className="small" style={{ margin: 0 }}>
          <strong>Transcript preview:</strong> {preview}{segments.length > 4 ? " …" : ""}
        </p>
      )}
      <p className="dim small" style={{ margin: 0 }}>The full transcript and timed segments are stored with the run and listed in Speech Lab → Recent runs.</p>
    </div>
  );
}

function ClassifyResult({ result }: { result: Json }) {
  const top = asArray(result.top).map(asRecord);
  const frames = asArray(result.timeline).length;
  return (
    <div className="stack-sm">
      <dl className="kv-list kv-2col">
        <KV label="Classification run"><span className="mono">{text(result.id)}</span></KV>
        <KV label="Model">{text(result.model)}{text(result.model_version, "") ? " (" + text(result.model_version, "") + ")" : ""}</KV>
        <KV label="Timeline windows">{frames}</KV>
        <KV label="Window / hop">
          {result.window_s !== undefined ? text(result.window_s) + " s" : "—"} / {result.hop_s !== undefined ? text(result.hop_s) + " s" : "—"}
        </KV>
      </dl>
      {top.length > 0 ? (
        <div>
          <div className="dim small" style={{ marginBottom: 4 }}>Top labels (uncalibrated AudioSet scores)</div>
          <div className="chip-wrap">
            {top.map((item, index) => (
              <span key={index} className="chip">
                <strong>{text(item.label)}</strong>
                <span className="mono"> {typeof item.score === "number" ? item.score.toFixed(3) : "—"}</span>
              </span>
            ))}
          </div>
        </div>
      ) : (
        <p className="dim small" style={{ margin: 0 }}>No labels were returned.</p>
      )}
      <p className="dim small" style={{ margin: 0 }}>Scores are independent sigmoid outputs, not calibrated probabilities. The saved run is listed in Sound Classification → Recent runs.</p>
    </div>
  );
}

function TrainResult({ result }: { result: Json }) {
  const test = asRecord(asRecord(result.results).test);
  const config = asRecord(result.config);
  const accuracy = typeof test.accuracy === "number" ? test.accuracy : null;
  const notes = asArray(test.notes).map((note) => text(note, "")).filter(Boolean);
  return (
    <div className="stack-sm">
      <div className="job-summary-grid">
        <div className="job-mini">
          <div className="job-mini-label">Held-out accuracy</div>
          <div className="job-mini-value">{accuracy !== null ? formatPercent(accuracy * 100, 1) : "—"}</div>
        </div>
        <div className="job-mini">
          <div className="job-mini-label">Macro F1 (test)</div>
          <div className="job-mini-value">{formatNumber(typeof test.macro_f1 === "number" ? test.macro_f1 : null, 3)}</div>
        </div>
        <div className="job-mini">
          <div className="job-mini-label">Model</div>
          <div className="job-mini-value" style={{ fontSize: 12.5 }}>{text(result.model_type ?? config.model_type)}</div>
        </div>
      </div>
      <dl className="kv-list kv-2col">
        <KV label="Experiment"><span className="mono">{text(result.id)}</span></KV>
        <KV label="Name">{text(result.name)}</KV>
        <KV label="Dataset"><span className="mono">{text(result.dataset_id)}</span></KV>
        <KV label="Artifact"><span className="mono small break">{text(result.artifact_path)}</span></KV>
      </dl>
      {notes.length > 0 && <p className="dim small" style={{ margin: 0 }}>{notes.join(" ")}</p>}
      <p className="dim small" style={{ margin: 0 }}>Open ML Experiments to compare metrics, reproduce the run or predict on a recording.</p>
    </div>
  );
}

function BatchResult({ result }: { result: Json }) {
  const summary = asRecord(result.summary);
  const items = asArray(result.items).map(asRecord);
  return (
    <div className="stack-sm">
      <div className="job-summary-grid">
        <div className="job-mini">
          <div className="job-mini-label">Recordings analysed</div>
          <div className="job-mini-value">{text(summary.assets_ok, "0")} / {text(summary.assets, "0")}</div>
        </div>
        <div className="job-mini">
          <div className="job-mini-label">Steps succeeded</div>
          <div className="job-mini-value">{text(summary.steps_ok, "0")}</div>
        </div>
        <div className="job-mini">
          <div className="job-mini-label">Step failures</div>
          <div className="job-mini-value">{text(summary.steps_failed, "0")}</div>
        </div>
      </div>
      {items.length > 0 && (
        <div className="table-wrap">
          <table className="table table-compact">
            <thead>
              <tr><th>Recording</th><th>Status</th><th>Analyses</th><th>Errors</th></tr>
            </thead>
            <tbody>
              {items.map((item, index) => {
                const analyses = asRecord(item.analyses);
                const errors = asRecord(item.errors);
                const errorEntries = Object.entries(errors);
                return (
                  <tr key={text(item.asset_id, String(index))}>
                    <td><strong>{text(item.name, text(item.asset_id))}</strong></td>
                    <td><Badge tone={item.ok ? "good" : "bad"}>{item.ok ? "ok" : "issues"}</Badge></td>
                    <td className="small">{Object.keys(analyses).join(", ") || "—"}</td>
                    <td className="small">{errorEntries.length > 0 ? errorEntries.map(([key, value]) => key + ": " + text(value, "")).join("; ") : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {text(summary.note, "") && <p className="dim small" style={{ margin: 0 }}>{text(summary.note, "")}</p>}
      <p className="dim small" style={{ margin: 0 }}>Curves and long lists are summarised here to keep job results compact; the “Full result (JSON)” section below has every value that was stored.</p>
    </div>
  );
}

function PipelineResult({ result, onSelectAsset }: { result: Json; onSelectAsset: (assetId: string) => void }) {
  const output = asRecord(result.output_asset);
  const outputId = text(output.id, "");
  const logs = asArray(result.logs).map(asRecord);
  const analysis = asRecord(result.analysis);
  const segments = asArray(analysis.segments);
  const classification = asRecord(analysis.classification);
  const top = asArray(classification.top).map(asRecord);
  const features = asRecord(analysis.features);
  return (
    <div className="stack-sm">
      <dl className="kv-list kv-2col">
        <KV label="Pipeline run"><span className="mono">{text(result.id)}</span></KV>
        <KV label="Nodes executed">{logs.length}</KV>
        <KV label="Output recording">{outputId ? text(output.name, outputId) : "No file written (analysis only)"}</KV>
        <KV label="Output format">{outputId ? text(output.encoding, "PCM") + " · " + text(output.bit_depth, "24") + "-bit · " + text(output.sample_rate) + " Hz" : "—"}</KV>
      </dl>
      {outputId && (
        <div className="btn-row wrap">
          <Button size="sm" onClick={() => onSelectAsset(outputId)}>Select output in top bar</Button>
          <a className="btn btn-ghost btn-sm" href={"/api/audio/" + encodeURIComponent(outputId) + "/file?download=1"} download>
            <span>Download WAV</span>
          </a>
        </div>
      )}
      {logs.length > 0 && (
        <div className="table-wrap">
          <table className="table table-compact">
            <thead>
              <tr><th>#</th><th>Node</th><th>Status</th><th>Message</th></tr>
            </thead>
            <tbody>
              {logs.map((log, index) => (
                <tr key={index}>
                  <td className="mono">{index + 1}</td>
                  <td>{text(log.label, text(log.type, "node"))}</td>
                  <td><Badge tone={log.status === "ok" ? "good" : "warn"}>{text(log.status)}</Badge></td>
                  <td className="small">{log.status === "error" ? text(log.error, text(log.message)) : text(log.message, "—")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="dim small">
        Analysis collected: {segments.length > 0 ? segments.length + " activity segment(s)" : "no segments"}
        {hasEntries(features) ? " · feature vector (" + text(features.dimension) + " dims)" : ""}
        {top.length > 0 ? " · classification top: " + top.slice(0, 3).map((item) => text(item.label) + " (" + (typeof item.score === "number" ? item.score.toFixed(3) : "—") + ")").join(", ") : ""}
      </div>
      <p className="dim small" style={{ margin: 0 }}>The full run (every node log, analysis values and original definition) is kept in Pipeline Builder → Run history. Long segment lists are capped in the job result.</p>
    </div>
  );
}

// =============================================================================== new job form
const LANGUAGE_OPTIONS: { value: string; label: string }[] = [
  { value: "auto", label: "Auto-detect language" },
  { value: "bs", label: "Bosnian (bs)" },
  { value: "hr", label: "Croatian (hr)" },
  { value: "sr", label: "Serbian (sr)" },
  { value: "en", label: "English (en)" },
  { value: "de", label: "German (de)" },
  { value: "fr", label: "French (fr)" },
  { value: "es", label: "Spanish (es)" },
  { value: "it", label: "Italian (it)" },
  { value: "tr", label: "Turkish (tr)" },
  { value: "ar", label: "Arabic (ar)" },
  { value: "ru", label: "Russian (ru)" },
];

const JOB_TYPE_CHOICES: { value: JobType; label: string }[] = [
  { value: "transcribe", label: "Transcription" },
  { value: "classify", label: "Classification" },
  { value: "train_experiment", label: "Training" },
  { value: "batch_analysis", label: "Batch analysis" },
  { value: "pipeline", label: "Pipeline" },
];

const ANALYSIS_CHOICES: { value: BatchAnalysisName; label: string; hint: string }[] = [
  { value: "stats", label: "Levels, loudness & silence", hint: "Peak/RMS levels, crest factor, SNR and silence regions" },
  { value: "spectrum", label: "Spectrum peaks", hint: "Strongest frequency peaks; curve arrays are omitted" },
  { value: "features", label: "Spectral & MFCC features", hint: "Spectral summary, zero-crossing rate and mean MFCCs" },
  { value: "segments", label: "Activity segments", hint: "Non-silent regions with start/end times (capped at 500)" },
];

const SUBMIT_LABELS: Record<JobType, string> = {
  transcribe: "Queue transcription",
  classify: "Queue classification",
  train_experiment: "Queue training",
  batch_analysis: "Queue batch analysis",
  pipeline: "Queue pipeline",
};

function AssetSelect({ value, onChange, assets, hint }: { value: string; onChange: (id: string) => void; assets: Asset[]; hint?: ReactNode }) {
  return (
    <Field label="Recording" hint={hint}>
      {(id) => (
        <select id={id} className="input select" value={value} onChange={(event) => onChange(event.target.value)}>
          {assets.length === 0 && <option value="">No recordings in the library yet</option>}
          {assets.map((asset) => (
            <option key={asset.id} value={asset.id}>
              {asset.name} · {asset.duration.toFixed(1)} s · {asset.format}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

function NewJobForm({ assets, onCreated }: { assets: Asset[]; onCreated: (job: Job) => void }) {
  const { selected } = useApp();
  const datasets = useAsync(() => api.datasets(), []);
  const pipelines = useAsync(() => api.pipelines(), []);

  const [type, setType] = useState<JobType>("transcribe");
  const [assetId, setAssetId] = useState(() => selected?.id ?? "");
  const [modelSize, setModelSize] = useState("tiny");
  const [language, setLanguage] = useState("auto");
  const [beamSize, setBeamSize] = useState(5);
  const [wordTimestamps, setWordTimestamps] = useState(false);
  const [topK, setTopK] = useState(5);
  const [timeline, setTimeline] = useState(true);
  const [windowS, setWindowS] = useState(0.975);
  const [hopS, setHopS] = useState(0.48);
  const [expName, setExpName] = useState("");
  const [datasetId, setDatasetId] = useState("");
  const [modelType, setModelType] = useState("logistic_regression");
  const [testSize, setTestSize] = useState(0.2);
  const [validationSize, setValidationSize] = useState(0.2);
  const [randomState, setRandomState] = useState(42);
  const [nMfcc, setNMfcc] = useState(20);
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const [analyses, setAnalyses] = useState<BatchAnalysisName[]>(["stats", "spectrum"]);
  const [pipelineId, setPipelineId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Keep selections valid as the library changes.
  useEffect(() => {
    if (!assets.some((item) => item.id === assetId)) setAssetId(assets.length > 0 ? assets[0].id : "");
  }, [assets, assetId]);
  useEffect(() => {
    setBatchIds((ids) => {
      const next = ids.filter((id) => assets.some((item) => item.id === id));
      return next.length === ids.length ? ids : next;
    });
  }, [assets]);
  useEffect(() => {
    const list = datasets.data?.items ?? [];
    if (list.length > 0 && !list.some((item) => item.id === datasetId)) setDatasetId(list[0].id);
  }, [datasets.data, datasetId]);
  useEffect(() => {
    const list = pipelines.data?.items ?? [];
    if (list.length > 0 && !list.some((item) => item.id === pipelineId)) setPipelineId(list[0].id);
  }, [pipelines.data, pipelineId]);

  const toggleBatch = (id: string, checked: boolean) => {
    setBatchIds((ids) => (checked ? (ids.includes(id) ? ids : [...ids, id]) : ids.filter((item) => item !== id)));
  };
  const toggleAnalysis = (name: BatchAnalysisName, checked: boolean) => {
    setAnalyses((list) => (checked ? (list.includes(name) ? list : [...list, name]) : list.filter((item) => item !== name)));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);
    let request: JobRequest;
    if (type === "transcribe") {
      if (!assetId) return setFormError("Select a recording to transcribe.");
      request = {
        type: "transcribe",
        params: { asset_id: assetId, model_size: modelSize, language: language === "auto" ? null : language, beam_size: beamSize, word_timestamps: wordTimestamps },
      };
    } else if (type === "classify") {
      if (!assetId) return setFormError("Select a recording to classify.");
      if (!(windowS > 0.1 && windowS <= 10)) return setFormError("Window length must be greater than 0.1 s and at most 10 s.");
      if (!(hopS > 0.05 && hopS <= 10)) return setFormError("Hop between windows must be greater than 0.05 s and at most 10 s.");
      request = { type: "classify", params: { asset_id: assetId, top_k: topK, timeline, window_s: windowS, hop_s: hopS } };
    } else if (type === "train_experiment") {
      if (!expName.trim()) return setFormError("Give the experiment a name.");
      if (!datasetId) return setFormError("Choose a dataset. Create or import one on the Datasets page first.");
      request = {
        type: "train_experiment",
        params: {
          name: expName.trim(),
          dataset_id: datasetId,
          model_type: modelType,
          test_size: testSize,
          validation_size: validationSize,
          random_state: Math.round(randomState),
          n_mfcc: Math.round(nMfcc),
          hyperparameters: {},
        },
      };
    } else if (type === "batch_analysis") {
      if (batchIds.length === 0) return setFormError("Select at least one recording for the batch.");
      if (analyses.length === 0) return setFormError("Choose at least one analysis to run.");
      request = { type: "batch_analysis", params: { asset_ids: batchIds, analyses } };
    } else {
      if (!assetId) return setFormError("Select the recording the pipeline should process.");
      if (!pipelineId) return setFormError("Choose a saved pipeline, or run an ad-hoc definition from Pipeline Builder with “Run in background”.");
      request = { type: "pipeline", params: { asset_id: assetId, pipeline_id: pipelineId } };
    }
    setSubmitting(true);
    try {
      const job = await api.createJob(request);
      onCreated(job);
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card
      className="jobs-new-card"
      title="Queue a background job"
      icon={<Plus size={16} />}
      subtitle="The job is written to SQLite first and picked up by the next free worker. You can keep working or close other pages while it runs."
    >
      <form onSubmit={(event) => void submit(event)}>
        <div className="job-form-type">
          <span className="field-label">Job type</span>
          <Segmented<JobType> ariaLabel="Job type" options={JOB_TYPE_CHOICES} value={type} onChange={(next) => { setType(next); setFormError(null); }} />
        </div>

        {type === "transcribe" && (
          <div className="param-grid">
            <AssetSelect value={assetId} onChange={setAssetId} assets={assets} hint="Must already be in the audio library. Original audio is never modified." />
            <Field label="Whisper model" hint="Install whisper models in Speech Lab first; backgrounds jobs never download weights.">
              {(id) => (
                <select id={id} className="input select" value={modelSize} onChange={(event) => setModelSize(event.target.value)}>
                  <option value="tiny">tiny (fastest)</option>
                  <option value="base">base</option>
                  <option value="small">small (most accurate)</option>
                </select>
              )}
            </Field>
            <Field label="Language" hint="Auto-detect estimates the language from the first window.">
              {(id) => (
                <select id={id} className="input select" value={language} onChange={(event) => setLanguage(event.target.value)}>
                  {LANGUAGE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={"Beam size (" + beamSize + ")"} hint="1–10. Higher is slower and usually slightly more accurate.">
              {(id) => (
                <input id={id} className="input mono" type="number" min={1} max={10} step={1} value={beamSize} onChange={(event) => { const value = Math.round(Number(event.target.value)); if (Number.isFinite(value)) setBeamSize(Math.min(10, Math.max(1, value))); }} />
              )}
            </Field>
            <div className="field">
              <Toggle checked={wordTimestamps} onChange={setWordTimestamps} label="Word timestamps" hint="Adds per-word timing and probability." />
            </div>
          </div>
        )}

        {type === "classify" && (
          <div className="param-grid">
            <AssetSelect value={assetId} onChange={setAssetId} assets={assets} hint="YAMNet must be installed (Sound Classification)." />
            <Field label={"Top classes (" + topK + ")"} hint="How many labels to report for the clip and each window.">
              {(id) => <input id={id} className="input mono" type="number" min={1} max={12} step={1} value={topK} onChange={(event) => { const value = Math.round(Number(event.target.value)); if (Number.isFinite(value)) setTopK(Math.min(12, Math.max(1, value))); }} />}
            </Field>
            <Field label="Window length (s)" hint="0.1–10 s. 0.975 s matches YAMNet's native patch.">
              {(id) => <input id={id} className="input mono" type="number" min={0.11} max={10} step={0.025} value={windowS} onChange={(event) => { const value = Number(event.target.value); if (Number.isFinite(value)) setWindowS(value); }} />}
            </Field>
            <Field label="Hop between windows (s)" hint="0.05–10 s. 0.48 s gives roughly 50% overlap.">
              {(id) => <input id={id} className="input mono" type="number" min={0.051} max={10} step={0.01} value={hopS} onChange={(event) => { const value = Number(event.target.value); if (Number.isFinite(value)) setHopS(value); }} />}
            </Field>
            <div className="field">
              <Toggle checked={timeline} onChange={setTimeline} label="Build timeline" hint="Off: one score over the first 30 s only. On: sliding windows across the whole recording." />
            </div>
          </div>
        )}

        {type === "train_experiment" && (
          <div className="param-grid">
            <Field label="Experiment name" hint="Shown in ML Experiments and stored with the runs.">
              {(id) => <input id={id} className="input" value={expName} maxLength={120} onChange={(event) => setExpName(event.target.value)} placeholder="e.g. mfcc-baseline-bg" />}
            </Field>
            <Field label="Dataset" hint={datasets.data && datasets.data.items.length === 0 ? "No datasets yet. Create a synthetic or imported dataset on the Datasets page." : "Built-in MFCC features are extracted from every dataset item on the worker."}>
              {(id) => (
                <select id={id} className="input select" value={datasetId} onChange={(event) => setDatasetId(event.target.value)} disabled={!datasets.data || datasets.data.items.length === 0}>
                  {(datasets.data?.items ?? []).map((item) => (
                    <option key={item.id} value={item.id}>{item.name} · {item.item_count} items · {item.label_count} classes</option>
                  ))}
                  {(!datasets.data || datasets.data.items.length === 0) && <option value="">No datasets available</option>}
                </select>
              )}
            </Field>
            <Field label="Model" hint="Default hyperparameters are used (same as ML Experiments).">
              {(id) => (
                <select id={id} className="input select" value={modelType} onChange={(event) => setModelType(event.target.value)}>
                  <option value="logistic_regression">Logistic regression</option>
                  <option value="random_forest">Random forest</option>
                  <option value="svm_rbf">Support vector machine (RBF)</option>
                </select>
              )}
            </Field>
            <Field label="Held-out test size" hint="Fraction 0.05–0.45, e.g. 0.2 = 20%.">
              {(id) => <input id={id} className="input mono" type="number" min={0.05} max={0.45} step={0.05} value={testSize} onChange={(event) => { const value = Number(event.target.value); if (Number.isFinite(value)) setTestSize(value); }} />}
            </Field>
            <Field label="Validation size" hint="Fraction 0.05–0.45 carved out for model selection.">
              {(id) => <input id={id} className="input mono" type="number" min={0.05} max={0.45} step={0.05} value={validationSize} onChange={(event) => { const value = Number(event.target.value); if (Number.isFinite(value)) setValidationSize(value); }} />}
            </Field>
            <Field label="Random state" hint="Seed for the split and model; the same seed reproduces the run.">
              {(id) => <input id={id} className="input mono" type="number" min={0} step={1} value={randomState} onChange={(event) => { const value = Math.round(Number(event.target.value)); if (Number.isFinite(value)) setRandomState(Math.max(0, value)); }} />}
            </Field>
            <Field label="MFCC coefficients" hint="13–40. Default 20.">
              {(id) => <input id={id} className="input mono" type="number" min={13} max={40} step={1} value={nMfcc} onChange={(event) => { const value = Math.round(Number(event.target.value)); if (Number.isFinite(value)) setNMfcc(Math.min(40, Math.max(13, value))); }} />}
            </Field>
          </div>
        )}

        {type === "batch_analysis" && (
          <div className="stack-sm">
            <div className="field">
              <span className="field-label">Recordings ({batchIds.length} selected of {assets.length})</span>
              {assets.length === 0 ? (
                <p className="dim small" style={{ margin: 0 }}>The audio library is empty. Import recordings in Workspace first.</p>
              ) : (
                <>
                  <div className="btn-row wrap">
                    <Button size="sm" variant="subtle" onClick={() => setBatchIds(assets.map((item) => item.id))}>Select all</Button>
                    <Button size="sm" variant="subtle" disabled={batchIds.length === 0} onClick={() => setBatchIds([])}>Clear</Button>
                  </div>
                  <div className="job-asset-picker" role="group" aria-label="Recordings in this batch">
                    {assets.map((asset) => (
                      <label key={asset.id} className="job-check">
                        <input type="checkbox" checked={batchIds.includes(asset.id)} onChange={(event) => toggleBatch(asset.id, event.target.checked)} />
                        <span>
                          {asset.name}
                          <small>{asset.duration.toFixed(1)} s · {asset.format} · {asset.sample_rate.toLocaleString()} Hz</small>
                        </span>
                      </label>
                    ))}
                  </div>
                </>
              )}
              <p className="field-hint">Up to 100 recordings per job. Each recording is read independently and never modified.</p>
            </div>
            <div className="field">
              <span className="field-label">Analyses ({analyses.length} of {ANALYSIS_CHOICES.length})</span>
              <div className="job-asset-picker" role="group" aria-label="Analyses to run" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))" }}>
                {ANALYSIS_CHOICES.map((choice) => (
                  <label key={choice.value} className="job-check">
                    <input type="checkbox" checked={analyses.includes(choice.value)} onChange={(event) => toggleAnalysis(choice.value, event.target.checked)} />
                    <span>
                      {choice.label}
                      <small>{choice.hint}</small>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}

        {type === "pipeline" && (
          <div className="param-grid">
            <AssetSelect value={assetId} onChange={setAssetId} assets={assets} hint="The pipeline runs on the selected recording; Export nodes write a new file, never touching the original." />
            <Field label="Saved pipeline" hint="Only saved pipelines can be queued here. Build, save or run an unsaved definition from Pipeline Builder with “Run in background”.">
              {(id) => (
                <>
                  <select id={id} className="input select" value={pipelineId} onChange={(event) => setPipelineId(event.target.value)} disabled={!pipelines.data || pipelines.data.items.length === 0}>
                    {(pipelines.data?.items ?? []).map((item) => (
                      <option key={item.id} value={item.id}>{item.name} · {item.definition.nodes.length} node(s)</option>
                    ))}
                    {(!pipelines.data || pipelines.data.items.length === 0) && <option value="">No saved pipelines</option>}
                  </select>
                  {pipelines.error && <InlineError message={"Could not load pipelines: " + pipelines.error} />}
                </>
              )}
            </Field>
          </div>
        )}

        <div className="run-bar">
          <Button type="submit" variant="primary" icon={<Play size={15} />} busy={submitting} disabled={submitting}>
            {submitting ? "Queueing…" : SUBMIT_LABELS[type]}
          </Button>
          <span className="dim small">Identical jobs that are already queued or running are rejected instead of running twice.</span>
        </div>
        {formError && <InlineError message={formError} onDismiss={() => setFormError(null)} />}
      </form>
    </Card>
  );
}
