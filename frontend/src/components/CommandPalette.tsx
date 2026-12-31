import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { FileAudio, Plus, RefreshCw, Search, Upload } from "lucide-react";
import { api, errorMessage } from "../api/client";
import type { Job } from "../api/types";
import { NAV_ITEMS } from "../nav";
import { highlightRanges, nextPaletteIndex, rankPaletteEntries, type PaletteSearchEntry } from "../lib/command";
import { formatDuration, formatRelativeTime } from "../lib/format";
import { jobStatusLabel, jobStatusTone, jobTypeLabel, openJobCenter } from "../lib/jobs";
import { useApp } from "../state/AppContext";
import { cx } from "./ui";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  /** Runs synchronously inside the user gesture so the hidden file input can open the file picker. */
  onImport: () => void;
}

type PaletteKind = "page" | "action" | "recording" | "job";

interface PaletteItem extends PaletteSearchEntry {
  key: string;
  kind: PaletteKind;
  icon: ReactNode;
  run: () => void;
}

interface RemoteJobs {
  term: string;
  items: Job[];
  total: number;
  error: string | null;
}

const SECTION_LABELS: Record<PaletteKind, string> = { page: "Pages", action: "Actions", recording: "Recordings", job: "Jobs" };
const KIND_TAGS: Record<PaletteKind, string> = { page: "Page", action: "Action", recording: "Recording", job: "Job" };
const RECENT_JOBS_LIMIT = 8;
const REMOTE_DEBOUNCE_MS = 180;
const LOCAL_RESULT_LIMIT = 15;
const RECORDING_RESULT_LIMIT = 5;
const LISTBOX_ID = "command-palette-list";
const optionId = (index: number) => "command-palette-option-" + index;

function formatRate(hz: number): string {
  return String(Number((hz / 1000).toFixed(2))) + " kHz";
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const ranges = highlightRanges(text, query);
  if (ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (range.start > cursor) parts.push(<Fragment key={"t" + index}>{text.slice(cursor, range.start)}</Fragment>);
    parts.push(<mark key={"m" + index}>{text.slice(range.start, range.end)}</mark>);
    cursor = range.end;
  });
  if (cursor < text.length) parts.push(<Fragment key="tail">{text.slice(cursor)}</Fragment>);
  return <>{parts}</>;
}

/**
 * Global command palette (Ctrl/⌘+K). Empty query: pages, actions and recent jobs, in that order.
 * With a query: pages, actions and recordings are ranked locally and highlighted; jobs come from
 * the server search and are appended last, so their arrival never moves the row under the cursor.
 */
export function CommandPalette({ open, onClose, onImport }: CommandPaletteProps) {
  const { assets, selectAsset, navigate, refreshAssets, refreshSystem, toast } = useApp();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [remote, setRemote] = useState<RemoteJobs>({ term: "", items: [], total: 0, error: null });
  const [jobsLoading, setJobsLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const jobsSeq = useRef(0);
  const term = query.trim();

  // Start fresh every time the palette opens; lock page scroll and give focus back on close.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    inputRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      // Clear the query while hidden so the next open never flashes the previous results.
      setQuery("");
      setActiveIndex(0);
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
    };
  }, [open]);

  // Job results come from the same search endpoint as the Job Center (debounced, newest first).
  useEffect(() => {
    if (!open) return;
    const seq = ++jobsSeq.current;
    setJobsLoading(true);
    const handle = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await api.jobs({ q: term || null, limit: RECENT_JOBS_LIMIT });
          if (seq !== jobsSeq.current) return;
          setRemote({ term, items: result.items, total: result.total, error: null });
        } catch (err) {
          if (seq !== jobsSeq.current) return;
          setRemote({ term, items: [], total: 0, error: errorMessage(err) });
        } finally {
          if (seq === jobsSeq.current) setJobsLoading(false);
        }
      })();
    }, term ? REMOTE_DEBOUNCE_MS : 0);
    return () => window.clearTimeout(handle);
  }, [open, term]);

  const refreshLibrary = async () => {
    try {
      await Promise.all([refreshAssets(), refreshSystem()]);
      toast("success", "Library refreshed.");
    } catch (err) {
      toast("error", "Refresh failed: " + errorMessage(err));
    }
  };

  const closeThen = (action: () => void) => () => {
    onClose();
    action();
  };

  const pageItems: PaletteItem[] = NAV_ITEMS.map((entry) => {
    const Icon = entry.icon;
    return {
      key: "page:" + entry.id,
      kind: "page",
      label: entry.label,
      hint: entry.blurb,
      keywords: [entry.id, entry.group, entry.blurb, "page", "open", "go to"],
      icon: <Icon size={16} aria-hidden />,
      run: closeThen(() => navigate(entry.id)),
    };
  });

  const actionItems: PaletteItem[] = [
    {
      key: "action:import",
      kind: "action",
      label: "Import audio…",
      hint: "Add a WAV, FLAC, OGG, MP3 or M4A file to the library",
      keywords: ["upload", "file", "add", "new recording", "open"],
      icon: <Upload size={15} aria-hidden />,
      run: closeThen(onImport),
    },
    {
      key: "action:new-job",
      kind: "action",
      label: "New job…",
      hint: "Open the Job Center form to queue background work",
      keywords: ["queue", "background", "create", "run", "transcribe", "classify", "train", "pipeline"],
      icon: <Plus size={15} aria-hidden />,
      run: closeThen(() => openJobCenter(null, true)),
    },
    {
      key: "action:refresh",
      kind: "action",
      label: "Refresh library",
      hint: "Reload recordings and system status",
      keywords: ["reload", "sync", "update", "assets"],
      icon: <RefreshCw size={15} aria-hidden />,
      run: closeThen(() => void refreshLibrary()),
    },
  ];

  const recordingItems: PaletteItem[] = term
    ? assets.map((asset) => ({
        key: "recording:" + asset.id,
        kind: "recording" as const,
        label: asset.name,
        hint: formatDuration(asset.duration, false) + " · " + asset.kind + " · " + formatRate(asset.sample_rate),
        keywords: [
          asset.id,
          asset.format,
          asset.encoding,
          asset.kind,
          asset.operation,
          asset.original_name ?? "",
          asset.sample_rate + " hz",
          asset.channels === 1 ? "mono" : asset.channels === 2 ? "stereo" : asset.channels + " channels",
          "recording",
          "audio",
        ],
        icon: <FileAudio size={15} aria-hidden />,
        run: closeThen(() => {
          selectAsset(asset.id);
          navigate("workspace");
        }),
      }))
    : [];

  // Local rows are ranked whenever there is a query; jobs are only shown when they belong to the
  // current term, and are appended after the local rows. Pages and actions are ranked together;
  // recordings are capped separately so a term that matches many recordings ("pipeline", "p") can
  // never push the Jobs section out of the first viewport.
  const localItems: PaletteItem[] = term
    ? [
        ...rankPaletteEntries(term, [...pageItems, ...actionItems], LOCAL_RESULT_LIMIT),
        ...rankPaletteEntries(term, recordingItems, RECORDING_RESULT_LIMIT),
      ]
    : [...pageItems, ...actionItems];
  const jobsReady = remote.term === term;
  const jobsPending = jobsLoading || !jobsReady;
  const jobSearchFailed = jobsReady && remote.error !== null;
  const jobItems: PaletteItem[] = jobsReady
    ? remote.items.map((job) => ({
        key: "job:" + job.id,
        kind: "job" as const,
        label: job.title,
        hint: jobStatusLabel(job) + " · " + jobTypeLabel(job.type) + " · " + formatRelativeTime(job.finished_at ?? job.created_at),
        keywords: [
          job.id,
          job.id.slice(0, 8),
          job.type,
          jobTypeLabel(job.type),
          job.status,
          jobStatusLabel(job),
          job.stage,
          job.error ?? "",
          "job",
          "background",
          "history",
        ],
        icon: <span className={cx("palette-dot", "tone-" + jobStatusTone(job))} aria-hidden />,
        run: closeThen(() => openJobCenter(job.id)),
      }))
    : [];
  const items: PaletteItem[] = [...localItems, ...jobItems];
  const safeActive = items.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), items.length - 1);

  // Keep the cursor inside the list when the query shrinks it.
  useEffect(() => {
    setActiveIndex((current) => (current > items.length - 1 ? Math.max(0, items.length - 1) : current));
  }, [items.length]);

  // Keep the active row visible while arrowing through a long list.
  useEffect(() => {
    if (!open || safeActive < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>('[data-index="' + safeActive + '"]');
    node?.scrollIntoView?.({ block: "nearest" });
  }, [open, safeActive, query, remote.items.length, remote.term]);

  if (!open) return null;

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      // Arrows wrap around; Home and End jump to the first and last row (lib/command nextPaletteIndex).
      event.preventDefault();
      const next = nextPaletteIndex(event.key, safeActive, items.length);
      if (next !== null) setActiveIndex(next);
    } else if (event.key === "Enter") {
      if (safeActive < 0) return;
      event.preventDefault();
      items[safeActive]?.run();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Tab") {
      event.preventDefault();
    }
  };

  const sectionLabel = (kind: PaletteKind) => (kind === "job" && !term ? "Recent jobs" : SECTION_LABELS[kind]);

  return (
    <div
      className="palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={onRootKeyDown}
    >
      <div className="palette-panel" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-search">
          <Search size={18} aria-hidden />
          <input
            ref={inputRef}
            className="palette-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={LISTBOX_ID}
            aria-autocomplete="list"
            aria-activedescendant={safeActive >= 0 ? optionId(safeActive) : undefined}
            aria-label="Search pages, actions, recordings and jobs"
            placeholder="Jump to a page, recording or job…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          <kbd>esc</kbd>
        </div>

        {items.length === 0 ? (
          <div className="palette-empty" role="status">
            {jobsPending ? (
              <>
                <strong>Searching…</strong>
                <span>Looking through pages, actions, recordings and jobs.</span>
              </>
            ) : (
              <>
                <strong>No matches for “{term}”</strong>
                <span>
                  {jobSearchFailed
                    ? "Jobs could not be searched: " + remote.error
                    : "Try a page name like “speech”, an action like “import”, a recording or a job."}
                </span>
              </>
            )}
          </div>
        ) : (
          <div className="palette-list" id={LISTBOX_ID} role="listbox" aria-label="Results" ref={listRef}>
            {items.map((item, index) => {
              const showSection = index === 0 || items[index - 1].kind !== item.kind;
              const active = index === safeActive;
              return (
                <Fragment key={item.key}>
                  {showSection && (
                    <div className="palette-section" role="presentation">
                      {sectionLabel(item.kind)}
                    </div>
                  )}
                  <div
                    id={optionId(index)}
                    data-index={index}
                    role="option"
                    aria-selected={active}
                    className={cx("palette-item", active && "is-active")}
                    title={item.label + (item.hint ? " — " + item.hint : "")}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => {
                      if (!active) setActiveIndex(index);
                    }}
                    onClick={() => item.run()}
                  >
                    <span className="palette-icon" aria-hidden>
                      {item.icon}
                    </span>
                    <span className="palette-main">
                      <span className="palette-label">
                        <Highlighted text={item.label} query={term} />
                      </span>
                      {item.hint && <span className="palette-hint">{item.hint}</span>}
                    </span>
                    {term && <span className="palette-kind">{KIND_TAGS[item.kind]}</span>}
                  </div>
                </Fragment>
              );
            })}
          </div>
        )}

        <div className="palette-foot">
          <span className={cx("palette-foot-status", jobSearchFailed && "is-error")} role="status" title={remote.error ?? undefined}>
            {jobSearchFailed
              ? "Job search failed: " + remote.error
              : jobsPending
                ? "Searching jobs…"
                : remote.total === 0
                  ? term
                    ? "No matching jobs"
                    : "No jobs yet"
                  : remote.total + " job" + (remote.total === 1 ? "" : "s") + (term ? " match" + (remote.total === 1 ? "es" : "") : " · newest first")}
          </span>
          <span className="palette-foot-hints" aria-hidden>
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> navigate
            </span>
            <span>
              <kbd>Home</kbd>
              <kbd>End</kbd> first / last
            </span>
            <span>
              <kbd>↵</kbd> open
            </span>
            <span>
              <kbd>esc</kbd> close
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}