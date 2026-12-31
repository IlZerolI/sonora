import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AudioLines, Clock3, Download, Eraser, FileAudio, FolderInput, Gauge, GitBranch, Keyboard, Pause, Play, Repeat, RotateCcw, Scissors, Square, Trash2, Upload, Volume2, VolumeX, Waves,
} from "lucide-react";
import { api, assetFileUrl, errorMessage } from "../api/client";
import type { Asset, ProcessResponse } from "../api/types";
import { Badge, Button, Card, EmptyState, InlineError, KV, Notice, Segmented, Stat, Toggle, cx } from "../components/ui";
import { WaveformView } from "../components/WaveformView";
import { PageHeader } from "../components/page";
import { formatBytes, formatClock, formatDbfs, formatDuration, formatPercent, formatSeconds, formatSigned } from "../lib/format";
import { deleteRecordingPrompt, recordingDeletedMessage } from "../lib/library";
import { applyInOut, isTypingTarget, mutedToggle, type PendingMark } from "../lib/transport";
import { nudgeStep, visibleRange, zoomAt, type TimeRange, type TimeSelection } from "../lib/waveform";
import { useApp } from "../state/AppContext";

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function Workspace() {
  const app = useApp();
  const {
    selected, detail, detailLoading, assets, refreshAssets, registerAsset, selectAsset, navigate, uploadFile, uploading,
    currentTime, audioDuration, playing, play, pause, stop, loop, setLoop, playbackRate, setPlaybackRate, volume, setVolume, seek,
    noiseRegion, setNoiseRegion, toast,
  } = app;
  const [selection, setSelection] = useState<TimeSelection | null>(null);
  const [pendingMark, setPendingMark] = useState<PendingMark | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [zoom, setZoom] = useState<TimeRange | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ProcessResponse | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [bottomTab, setBottomTab] = useState<"details" | "children">("details");
  const dropDepth = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  // Volume to come back to when unmuting; 0 on the slider means muted.
  const restoreVolume = useRef(1);
  const muted = volume === 0;

  const assetId = selected?.id ?? null;
  useEffect(() => {
    setSelection(null);
    setPendingMark(null);
    setZoom(null);
    setError(null);
    setLastResult(null);
    setLibraryError(null);
  }, [assetId]);

  const duration = selected?.duration ?? 0;
  const stats = detail && detail.id === assetId ? detail.stats : undefined;
  const children = useMemo(() => (assetId ? assets.filter((item) => item.parent_id === assetId) : []), [assets, assetId]);
  const derived = useMemo(() => assets.filter((item) => item.kind !== "original"), [assets]);
  const noiseForAsset = noiseRegion && noiseRegion.assetId === assetId ? noiseRegion : null;

  const handleSelection = useCallback((next: TimeSelection | null) => {
    setSelection(next);
    setPendingMark(null);
  }, []);

  const clearSelection = useCallback(() => {
    setSelection(null);
    setPendingMark(null);
  }, []);

  const togglePlayback = useCallback(() => {
    if (playing) pause();
    else if (selection) play(selection.start, selection.end);
    else play();
  }, [playing, pause, play, selection]);

  const toggleMute = useCallback(() => {
    const next = mutedToggle(volume, restoreVolume.current);
    restoreVolume.current = next.restore;
    setVolume(next.volume);
  }, [volume, setVolume]);

  // Keyboard transport. It works anywhere on the page except inside form fields. The waveform
  // canvas handles its own arrows / + / - / 0 and marks those events as handled, so they are
  // skipped here; Space, Home/End, I/O, L, M, ? and Esc outside a field are handled here.
  useEffect(() => {
    if (!selected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (isTypingTarget(target?.tagName, target?.isContentEditable ?? false)) return;
      const key = event.key;
      if (key === " " || event.code === "Space") {
        event.preventDefault();
        if (!event.repeat) togglePlayback();
        return;
      }
      switch (key) {
        case "ArrowLeft":
        case "ArrowRight": {
          event.preventDefault();
          const step = nudgeStep(visibleRange(zoom, duration), event.shiftKey);
          seek(currentTime + (key === "ArrowRight" ? step : -step));
          return;
        }
        case "Home":
          event.preventDefault();
          seek(0);
          return;
        case "End":
          event.preventDefault();
          seek(duration);
          return;
        case "i":
        case "I": {
          event.preventDefault();
          const next = applyInOut({ selection, pending: pendingMark }, "in", currentTime);
          setSelection(next.selection);
          setPendingMark(next.pending);
          return;
        }
        case "o":
        case "O": {
          event.preventDefault();
          const next = applyInOut({ selection, pending: pendingMark }, "out", currentTime);
          setSelection(next.selection);
          setPendingMark(next.pending);
          return;
        }
        case "l":
        case "L":
          event.preventDefault();
          if (!event.repeat) setLoop(!loop);
          return;
        case "m":
        case "M":
          event.preventDefault();
          if (!event.repeat) toggleMute();
          return;
        case "Escape":
          if (selection || pendingMark || showShortcuts) {
            event.preventDefault();
            clearSelection();
            setShowShortcuts(false);
          }
          return;
        case "+":
        case "=":
          event.preventDefault();
          setZoom(zoomAt(zoom, 0.5, 0.5, duration));
          return;
        case "-":
        case "_":
          event.preventDefault();
          setZoom(zoomAt(zoom, 2, 0.5, duration));
          return;
        case "0":
          event.preventDefault();
          setZoom(null);
          return;
        case "?":
          event.preventDefault();
          if (!event.repeat) setShowShortcuts((value) => !value);
          return;
        default:
          return;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected, togglePlayback, toggleMute, selection, pendingMark, zoom, duration, currentTime, seek, loop, setLoop, showShortcuts, clearSelection]);

  const runOp = async (op: string, params: Record<string, unknown>, label: string) => {
    if (!selected) return;
    setBusy(op);
    setError(null);
    try {
      const result = await api.process(selected.id, [{ op, params }], selected.name + " · " + label);
      setLastResult(result);
      registerAsset(result.asset);
      await refreshAssets();
      selectAsset(result.asset.id);
      toast("success", label + " finished. A new derived recording was created; the original is unchanged.");
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast("error", label + " failed: " + message);
    } finally {
      setBusy(null);
    }
  };

  // Deletes the recording with everything derived from it and the runs attached to it. The backend
  // refuses with 409 while an active job still uses any of those recordings; the message says which.
  const deleteRecording = async (target: Asset) => {
    if (deleting) return;
    if (!window.confirm(deleteRecordingPrompt(target, assets))) return;
    setDeleting(true);
    setLibraryError(null);
    try {
      const result = await api.deleteAsset(target.id);
      await refreshAssets();
      toast("success", recordingDeletedMessage(target.name, result));
    } catch (err) {
      const message = errorMessage(err);
      setLibraryError(message);
      toast("error", "Delete failed: " + message);
    } finally {
      setDeleting(false);
    }
  };

  const onFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file) void uploadFile(file);
  };

  if (!selected) {
    return (
      <div className="page-inner">
        <div
          className={cx("dropzone dropzone-large", dragOver && "is-over")}
          onDragEnter={(event) => {
            event.preventDefault();
            dropDepth.current += 1;
            setDragOver(true);
          }}
          onDragOver={(event) => event.preventDefault()}
          onDragLeave={() => {
            dropDepth.current -= 1;
            if (dropDepth.current <= 0) setDragOver(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            dropDepth.current = 0;
            setDragOver(false);
            onFiles(event.dataTransfer.files);
          }}
        >
          <EmptyState
            icon={<FolderInput size={24} />}
            title={dragOver ? "Drop to import" : "Start with a recording"}
            action={
              <Button variant="primary" icon={<Upload size={15} />} busy={uploading} onClick={() => fileRef.current?.click()}>
                {uploading ? "Importing…" : "Choose an audio file"}
              </Button>
            }
          >
            <p>Drop a WAV, FLAC, OGG, MP3 or M4A file here, or browse. Everything stays on this machine: files are stored under the project data folder and nothing is uploaded elsewhere.</p>
            <p className="dim">WAV and FLAC are decoded natively. Compressed formats need FFmpeg on PATH (see Settings → Runtime).</p>
          </EmptyState>
          <input ref={fileRef} type="file" accept=".wav,.mp3,.flac,.ogg,.m4a" className="visually-hidden" aria-label="Import audio file" onChange={(event) => { onFiles(event.target.files); event.target.value = ""; }} />
        </div>
        <Card title="How SONORA works" icon={<GitBranch size={16} />}>
          <div className="feature-grid">
            <div><strong>Originals stay untouched</strong><span>Every edit writes a new 24-bit PCM WAV under data/derived and links it to its parent.</span></div>
            <div><strong>Real DSP, no mock data</strong><span>STFT, mel filterbanks, MFCCs, filters and metrics are computed locally with NumPy/SciPy.</span></div>
            <div><strong>Optional models are explicit</strong><span>Whisper and YAMNet download only when you press Install (size shown), then run offline.</span></div>
          </div>
        </Card>
      </div>
    );
  }

  const totalDuration = audioDuration || duration;
  const progress = totalDuration > 0 ? Math.min(1, currentTime / totalDuration) : 0;
  const channels = detail?.channels ?? selected.channels;

  return (
    <div className="page-inner">
      <PageHeader
        title="Workspace"
        subtitle="Listen, inspect and make non-destructive edits to the selected recording."
        actions={
          <div className="btn-row">
            <a className="btn btn-ghost btn-sm" href={assetFileUrl(selected.id, true)} download>
              <Download size={14} aria-hidden />
              <span>Download WAV</span>
            </a>
            <Button size="sm" variant="danger" icon={<Trash2 size={14} />} busy={deleting} disabled={deleting} onClick={() => void deleteRecording(selected)}>Delete recording</Button>
          </div>
        }
      />

      <div
        className={cx("card player-card", dragOver && "is-drop")}
        onDragEnter={(event) => { event.preventDefault(); dropDepth.current += 1; setDragOver(true); }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={() => { dropDepth.current -= 1; if (dropDepth.current <= 0) setDragOver(false); }}
        onDrop={(event) => { event.preventDefault(); dropDepth.current = 0; setDragOver(false); onFiles(event.dataTransfer.files); }}
      >
        <div className="player-head">
          <div className="player-title">
            <FileAudio size={18} aria-hidden />
            <div>
              <div className="player-name">{selected.name}</div>
              <div className="mono dim">
                {selected.format} · {selected.encoding || "PCM"} · {selected.sample_rate.toLocaleString()} Hz · {selected.channels === 1 ? "mono" : selected.channels + " ch"} · {formatBytes(selected.size_bytes)}
              </div>
            </div>
            <Badge tone={selected.kind === "original" ? "neutral" : selected.kind === "pipeline" ? "info" : "accent"}>{selected.kind}</Badge>
            {selected.operation && selected.operation !== "import" && <Badge tone="neutral">{selected.operation}</Badge>}
          </div>
          <div className="player-drop-hint dim">Drop an audio file anywhere on this panel to import it.</div>
        </div>

        <WaveformView
          assetId={selected.id}
          duration={duration}
          channelsCount={channels}
          selection={selection}
          onSelectionChange={handleSelection}
          zoom={zoom}
          onZoomChange={setZoom}
          noiseRegion={noiseForAsset}
          height={selected.channels > 2 ? 240 : 184}
        />

        <div className="transport">
          <div className="transport-buttons">
            <button
              type="button"
              className="transport-btn transport-main"
              onClick={togglePlayback}
              title={(playing ? "Pause" : selection ? "Play selection" : "Play") + " (Space)"}
              aria-label={playing ? "Pause" : "Play"}
            >
              {playing ? <Pause size={18} /> : <Play size={18} />}
            </button>
            <button type="button" className="transport-btn" onClick={stop} title="Stop and return to the start" aria-label="Stop">
              <Square size={14} />
            </button>
            <button
              type="button"
              className="transport-btn"
              disabled={!selection}
              onClick={() => selection && play(selection.start, selection.end, true)}
              title="Loop the selected region"
              aria-label="Loop selection"
            >
              <Repeat size={15} />
            </button>
          </div>

          <div className="transport-time">
            <span className="mono transport-now">{formatDuration(currentTime)}</span>
            <input
              className="transport-range"
              type="range"
              min={0}
              max={Math.max(0.01, totalDuration)}
              step={0.005}
              value={Math.min(currentTime, totalDuration)}
              onChange={(event) => seek(Number(event.target.value))}
              aria-label="Playhead position"
            />
            <span className="mono dim">{formatDuration(totalDuration)}</span>
            <div className="transport-progress" aria-hidden><span style={{ width: (progress * 100).toFixed(2) + "%" }} /></div>
          </div>

          <div className="transport-extra">
            <label className="inline-control">
              <span>Speed</span>
              <select className="input select select-sm" value={playbackRate} onChange={(event) => setPlaybackRate(Number(event.target.value))} aria-label="Playback speed">
                {RATES.map((rate) => <option key={rate} value={rate}>{rate}×</option>)}
              </select>
            </label>
            <Toggle checked={loop} onChange={setLoop} label="Loop" hint={selection ? "Loops the selection while playing" : "Loops the whole file (or selection once set)"} />
            <span className="inline-control volume">
              <button
                type="button"
                className="icon-btn volume-mute"
                aria-pressed={muted}
                aria-label="Mute"
                title={(muted ? "Unmute" : "Mute") + " (M)"}
                onClick={toggleMute}
              >
                {muted ? <VolumeX size={15} aria-hidden /> : <Volume2 size={15} aria-hidden />}
              </button>
              <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(event) => setVolume(Number(event.target.value))} aria-label="Playback volume" />
            </span>
            <button
              type="button"
              className="shortcut-toggle"
              aria-keyshortcuts="?"
              aria-expanded={showShortcuts}
              aria-controls="workspace-shortcuts"
              title="Keyboard shortcuts (?)"
              onClick={() => setShowShortcuts((value) => !value)}
            >
              <Keyboard size={14} aria-hidden />
              <span>Shortcuts</span>
              <kbd>?</kbd>
            </button>
          </div>
        </div>

        {showShortcuts && (
          <div className="shortcut-panel" id="workspace-shortcuts" role="region" aria-label="Workspace keyboard shortcuts">
            <div className="shortcut-panel-head">
              <strong>Keyboard shortcuts</strong>
              <span className="dim">Work anywhere on the Workspace page except while typing in a field.</span>
            </div>
            <dl className="shortcut-grid">
              <div><dt><kbd>Space</kbd></dt><dd>Play or pause; plays the selection first when one exists</dd></div>
              <div><dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Nudge the playhead back or forward</dd></div>
              <div><dt><kbd>Shift</kbd> + <kbd>←</kbd>/<kbd>→</kbd></dt><dd>Coarse nudge (×5 step)</dd></div>
              <div><dt><kbd>Home</kbd> <kbd>End</kbd></dt><dd>Jump to the start or end of the file</dd></div>
              <div><dt><kbd>I</kbd> <kbd>O</kbd></dt><dd>Set the in or out point at the playhead</dd></div>
              <div><dt><kbd>L</kbd></dt><dd>Toggle looping</dd></div>
              <div><dt><kbd>M</kbd></dt><dd>Mute or unmute; unmuting restores the previous volume</dd></div>
              <div><dt><kbd>Esc</kbd></dt><dd>Clear the selection or pending in/out point</dd></div>
              <div><dt><kbd>+</kbd> <kbd>−</kbd> <kbd>0</kbd></dt><dd>Zoom in, zoom out, show the whole file</dd></div>
              <div><dt><kbd>?</kbd></dt><dd>Show or hide this panel</dd></div>
            </dl>
            <p className="shortcut-note dim">Arrow steps are 1 s and 5 s with Shift; when the visible window is shorter than 2 s the step becomes a quarter of that window, as on the waveform. I and O move the matching edge of an existing selection, and pressing them at the same spot keeps a single pending mark. The speaker button beside the volume slider does the same as M, and M is ignored while typing in a field.</p>
          </div>
        )}

        <div className="selection-bar">
          <div className="selection-info">
            {selection ? (
              <>
                <Badge tone="info">Selection</Badge>
                <span className="mono">{formatDuration(selection.start)} → {formatDuration(selection.end)}</span>
                <span className="dim">({formatSeconds(selection.end - selection.start, 3)})</span>
              </>
            ) : pendingMark ? (
              <>
                <Badge tone={pendingMark.edge === "in" ? "accent" : "warn"}>{pendingMark.edge === "in" ? "In point" : "Out point"}</Badge>
                <span className="mono">{formatDuration(pendingMark.time)}</span>
                <span className="dim">Press {pendingMark.edge === "in" ? "O" : "I"} to close the region, or Esc to cancel.</span>
              </>
            ) : (
              <span className="dim">No selection — drag on the waveform, or press I and O at the playhead, to choose a region for trimming, looping or noise profiling.</span>
            )}
          </div>
          <div className="btn-row wrap">
            <Button size="sm" variant="subtle" icon={<Play size={13} />} disabled={!selection} onClick={() => selection && play(selection.start, selection.end)}>Play selection</Button>
            <Button size="sm" variant="subtle" icon={<Repeat size={13} />} disabled={!selection} onClick={() => selection && play(selection.start, selection.end, true)}>Loop selection</Button>
            <Button
              size="sm"
              variant="subtle"
              icon={<Waves size={13} />}
              disabled={!selection}
              onClick={() => {
                if (!selection) return;
                setNoiseRegion({ assetId: selected.id, start: Number(selection.start.toFixed(4)), end: Number(selection.end.toFixed(4)) });
                toast("info", "Noise profile stored from " + formatDuration(selection.start) + " to " + formatDuration(selection.end) + ". Use it in Filters → Noise reduce, or in Signal Analysis → Levels for a reference-based SNR.");
              }}
            >
              Store noise profile
            </Button>
            <Button size="sm" variant="subtle" icon={<Eraser size={13} />} disabled={!selection && !pendingMark} onClick={clearSelection}>Clear</Button>
          </div>
        </div>
      </div>

      {error && <InlineError message={error} onDismiss={() => setError(null)} />}

      <div className="workspace-grid">
        <Card title="Edit from selection" icon={<Scissors size={16} />} subtitle="Each action creates a new derived 24-bit WAV. The source file is never overwritten.">
          <div className="action-grid">
            <button
              type="button"
              className="action-tile"
              disabled={!selection || busy !== null}
              onClick={() => selection && void runOp("trim", { start_s: Number(selection.start.toFixed(4)), end_s: Number(selection.end.toFixed(4)) }, "Trim")}
            >
              <Scissors size={17} />
              <strong>{busy === "trim" ? "Trimming…" : "Trim to selection"}</strong>
              <span>{selection ? "Keep " + formatSeconds(selection.end - selection.start, 2) : "Drag a selection first"}</span>
            </button>
            <button type="button" className="action-tile" disabled={busy !== null} onClick={() => void runOp("gain", { gain_db: -3 }, "Gain -3 dB")}>
              <Gauge size={17} />
              <strong>{busy === "gain" ? "Applying…" : "Gain −3 dB"}</strong>
              <span>Constant attenuation, headroom-safe</span>
            </button>
            <button type="button" className="action-tile" disabled={busy !== null} onClick={() => void runOp("normalize", { target_dbfs: -1 }, "Normalize")}>
              <AudioLines size={17} />
              <strong>{busy === "normalize" ? "Normalizing…" : "Normalize to −1 dBFS"}</strong>
              <span>Scales the peak without clipping</span>
            </button>
            <button
              type="button"
              className="action-tile"
              disabled={busy !== null}
              onClick={() => {
                const target = selected.sample_rate === 16000 ? 22050 : 16000;
                void runOp("resample", { target_sample_rate: target }, "Resample " + (target / 1000) + " kHz");
              }}
            >
              <Clock3 size={17} />
              <strong>{busy === "resample" ? "Resampling…" : selected.sample_rate === 16000 ? "Resample to 22.05 kHz" : "Resample to 16 kHz"}</strong>
              <span>Band-limited polyphase resampling</span>
            </button>
          </div>
          <div className="btn-row wrap" style={{ marginTop: 14 }}>
            <Button size="sm" icon={<Upload size={14} />} busy={uploading} onClick={() => fileRef.current?.click()}>Import another file</Button>
            <Button size="sm" icon={<Waves size={14} />} disabled={!selection && !noiseForAsset} onClick={() => navigate("filters")}>Open in Filters &amp; Processing</Button>
            <Button size="sm" icon={<GitBranch size={14} />} onClick={() => navigate("pipelines")}>Build a pipeline</Button>
          </div>
          <input ref={fileRef} type="file" accept=".wav,.mp3,.flac,.ogg,.m4a" className="visually-hidden" aria-label="Import audio file" onChange={(event) => { onFiles(event.target.files); event.target.value = ""; }} />
        </Card>

        <Card title="Levels at a glance" icon={<Gauge size={16} />} subtitle="Measured from the decoded samples of this recording." actions={stats ? <Badge tone="good">measured</Badge> : undefined}>
          {stats ? (
            <>
              <div className="stat-grid stat-grid-3">
                <Stat label="Peak" value={formatDbfs(stats.overall.peak_dbfs)} sub={"linear " + stats.overall.peak.toFixed(4)} tone={stats.overall.clipping_detected ? "bad" : undefined} />
                <Stat label="RMS" value={formatDbfs(stats.overall.rms_dbfs)} sub={"linear " + stats.overall.rms.toFixed(4)} />
                <Stat label="Crest factor" value={formatSigned(stats.overall.peak_to_rms_db) + " dB"} sub="peak-to-RMS" />
                <Stat label="Silence" value={formatPercent(stats.silence.silent_ratio * 100)} sub={"below " + stats.silence.threshold_dbfs + " dBFS, " + stats.silence.frame_ms + " ms frames"} />
                <Stat label="DC offset" value={formatNumber(stats.overall.dc_offset, 5)} sub="mean sample value" />
                <Stat label="Clipped samples" value={String(stats.overall.clipped_samples)} sub={formatPercent(stats.overall.clipped_ratio * 100, 4)} tone={stats.overall.clipping_detected ? "bad" : undefined} />
              </div>
              <dl className="kv-list" style={{ marginTop: 14 }}>
                <KV label="Dynamic range (P95 − P10)">{formatDb(stats.overall.dynamic_range_p95_p10_db)}</KV>
                <KV label="SNR estimate">
                  {stats.snr.estimate_db === null ? <span className="dim">not available</span> : formatDb(stats.snr.estimate_db)}
                  <div className="dim small">{stats.snr.method}{stats.snr.is_reference_based ? " · reference region" : ""}</div>
                </KV>
                <KV label="Channels">{stats.channels.length === 1 ? "Mono" : stats.channels.length + " channels (per-channel stats in Signal Analysis)"}</KV>
              </dl>
              {stats.overall.clipping_detected && <p className="inline-note warn">Clipping was detected in the source samples. Processing cannot restore clipped peaks.</p>}
            </>
          ) : (
            <p className="dim">{detailLoading ? "Measuring levels…" : "Level statistics are not available for this recording."}</p>
          )}
        </Card>
      </div>

      {lastResult && (
        <Notice tone="good" title={"Created “" + lastResult.asset.name + "”"}>
          <div className="result-line">
            <span>{lastResult.note}</span>
            <div className="btn-row wrap">
              <Button size="sm" variant="primary" onClick={() => selectAsset(lastResult.asset.id)}>Keep working on the result</Button>
              <Button size="sm" icon={<RotateCcw size={13} />} onClick={() => { if (selected.parent_id) selectAsset(selected.parent_id); }} disabled={!selected.parent_id}>Back to source</Button>
            </div>
          </div>
        </Notice>
      )}

      <div className="workspace-grid">
        <Card
          title={bottomTab === "details" ? "Recording details" : "Derived from this recording"}
          icon={<FileAudio size={16} />}
          actions={<Segmented options={[{ value: "details", label: "Details" }, { value: "children", label: "Derived (" + children.length + ")" }]} value={bottomTab} onChange={setBottomTab} ariaLabel="Recording details or derived versions" />}
        >
          {bottomTab === "details" ? (
            <dl className="kv-list kv-2col">
              <KV label="Asset ID"><span className="mono small">{selected.id}</span></KV>
              <KV label="Kind"><Badge tone={selected.kind === "original" ? "neutral" : "accent"}>{selected.kind}</Badge></KV>
              <KV label="Original filename">{selected.original_name || selected.name}</KV>
              <KV label="Operation">{selected.operation || "—"}</KV>
              <KV label="Format">
                {selected.format} · {selected.encoding || "PCM"} · {selected.bit_depth ? selected.bit_depth + "-bit" : "compressed"}
              </KV>
              <KV label="Sample rate">{selected.sample_rate.toLocaleString()} Hz</KV>
              <KV label="Channels">{selected.channels}</KV>
              <KV label="Samples">{selected.num_samples.toLocaleString()}</KV>
              <KV label="Duration">{formatSeconds(selected.duration, 3)}</KV>
              <KV label="File size">{formatBytes(selected.size_bytes)}</KV>
              <KV label="Parent">{selected.parent_id ? <button type="button" className="link-btn" onClick={() => selectAsset(selected.parent_id!)}>{selected.parent_id}</button> : "—"}</KV>
              <KV label="Created">{formatClock(selected.created_at)}</KV>
            </dl>
          ) : children.length ? (
            <ul className="item-list">
              {children.map((child) => (
                <li key={child.id}>
                  <button type="button" className="item-row" onClick={() => selectAsset(child.id)}>
                    <span className="item-main"><strong>{child.name}</strong><span className="dim small">{child.operation} · {child.kind}</span></span>
                    <span className="mono dim small">{child.channels} ch · {(child.sample_rate / 1000).toFixed(1)} kHz · {child.duration.toFixed(2)} s</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="dim">No derived versions yet. Trim, normalize, filter or run a pipeline to create one.</p>
          )}
        </Card>

        <Card title="Library" icon={<FolderInput size={16} />} subtitle={"All recordings in this workspace (" + assets.length + ")"}>
          {derived.length > 0 && (
            <p className="inline-note" style={{ marginTop: 0 }}>{derived.length} derived file{derived.length === 1 ? "" : "s"} can be removed from Settings → Storage cleanup, or together with their source recording using the trash button; cleanup never deletes originals.</p>
          )}
          {libraryError && <InlineError message={libraryError} onDismiss={() => setLibraryError(null)} />}
          <ul className="item-list item-list-scroll">
            {assets.slice(0, 30).map((item) => (
              <li key={item.id} className="item-row-wrap">
                <button type="button" className={cx("item-row", item.id === selected.id && "is-active")} onClick={() => selectAsset(item.id)}>
                  <span className="item-main">
                    <strong>{item.name}</strong>
                    <span className="dim small">{formatClock(item.created_at)}</span>
                  </span>
                  <Badge tone={item.kind === "original" ? "neutral" : item.kind === "pipeline" ? "info" : "accent"}>{item.kind}</Badge>
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn-danger item-row-action"
                  title={"Delete '" + item.name + "' and its derived versions"}
                  aria-label={"Delete recording " + item.name}
                  disabled={deleting}
                  onClick={() => void deleteRecording(item)}
                >
                  <Trash2 size={14} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

function formatNumber(value: number, digits: number): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

function formatDb(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) + " dB" : "—";
}
