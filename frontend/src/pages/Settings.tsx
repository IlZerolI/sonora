import { useEffect, useState } from "react";
import { BookOpen, Boxes, Cpu, Database, Download, ExternalLink, HardDrive, Lock, RefreshCw, Settings as SettingsIcon, ShieldCheck, Terminal, Trash2 } from "lucide-react";
import { api, errorMessage } from "../api/client";
import { DistributionBars } from "../components/charts";
import { PageHeader } from "../components/page";
import { Badge, Button, Card, InlineError, KV, Notice, Spinner } from "../components/ui";
import { formatBytes, formatClock, formatNumber } from "../lib/format";
import { uninstallModelPrompt } from "../lib/library";
import { useApp } from "../state/AppContext";

function mbToBytes(mb: number): number {
  return Math.max(0, mb) * 1024 * 1024;
}

export function Settings() {
  const { system, systemError, refreshSystem, refreshAssets, toast, navigate, uploadFile, uploading } = useApp();
  const [installing, setInstalling] = useState<string | null>(null);
  const [uninstalling, setUninstalling] = useState<string | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [retention, setRetention] = useState<number | null>(24);
  const [savingRetention, setSavingRetention] = useState(false);
  const [retentionError, setRetentionError] = useState<string | null>(null);
  const [cleanupAge, setCleanupAge] = useState<number | null>(24);
  const [cleaning, setCleaning] = useState(false);
  const [cleanupError, setCleanupError] = useState<string | null>(null);
  const [cleanupNote, setCleanupNote] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (system) setRetention(system.limits.derived_retention_hours);
  }, [system?.limits.derived_retention_hours]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([refreshSystem(), refreshAssets()]);
    setRefreshing(false);
  };

  const installSpeech = async (id: string) => {
    setInstalling("speech:" + id);
    setModelError(null);
    try {
      await api.installSpeechModel(id);
      toast("success", "Whisper " + id + " installed. It now runs offline from data/models/whisper/" + id + ".");
      await refreshSystem();
    } catch (err) {
      const message = errorMessage(err);
      setModelError(message);
      toast("error", "Whisper installation failed: " + message);
    } finally {
      setInstalling(null);
    }
  };

  const installYamnet = async () => {
    setInstalling("yamnet");
    setModelError(null);
    try {
      await api.installClassificationModel();
      toast("success", "YAMNet installed. It now runs offline from data/models/yamnet.");
      await refreshSystem();
    } catch (err) {
      const message = errorMessage(err);
      setModelError(message);
      toast("error", "YAMNet installation failed: " + message);
    } finally {
      setInstalling(null);
    }
  };

  // Removes a downloaded model from data/models after an explicit confirmation. Saved transcripts
  // and classification runs stay; the model can be installed again later.
  const removeSpeech = async (id: string, installedMb: number) => {
    if (uninstalling !== null) return;
    if (!window.confirm(uninstallModelPrompt("whisper-" + id, installedMb))) return;
    setUninstalling("speech:" + id);
    setModelError(null);
    try {
      const result = await api.uninstallSpeechModel(id);
      toast("success", "Removed whisper-" + id + " (" + formatNumber(result.freed_mb, 1) + " MB freed). Saved transcripts are kept; you can install it again any time.");
      await refreshSystem();
    } catch (err) {
      const message = errorMessage(err);
      setModelError(message);
      toast("error", "Could not remove whisper-" + id + ": " + message);
    } finally {
      setUninstalling(null);
    }
  };

  const removeYamnet = async (installedMb: number) => {
    if (uninstalling !== null) return;
    if (!window.confirm(uninstallModelPrompt("YAMNet", installedMb))) return;
    setUninstalling("yamnet");
    setModelError(null);
    try {
      const result = await api.uninstallClassificationModel();
      toast("success", "Removed YAMNet (" + formatNumber(result.freed_mb, 1) + " MB freed). Saved classification runs are kept; you can install it again any time.");
      await refreshSystem();
    } catch (err) {
      const message = errorMessage(err);
      setModelError(message);
      toast("error", "Could not remove YAMNet: " + message);
    } finally {
      setUninstalling(null);
    }
  };

  const saveRetention = async () => {
    if (retention === null || !Number.isFinite(retention) || retention < 0) {
      setRetentionError("Retention must be a number of hours ≥ 0.");
      return;
    }
    setSavingRetention(true);
    setRetentionError(null);
    try {
      const result = await api.setRetention(retention);
      toast("success", "Derived-output retention preference saved: " + result.retention_hours + " h. Nothing is deleted until you run cleanup.");
      await refreshSystem();
    } catch (err) {
      const message = errorMessage(err);
      setRetentionError(message);
    } finally {
      setSavingRetention(false);
    }
  };

  const runCleanup = async () => {
    if (cleanupAge === null || !Number.isFinite(cleanupAge) || cleanupAge < 0.01) {
      setCleanupError("Cleanup age must be at least 0.01 hours (36 seconds) and at most 8760 hours.");
      return;
    }
    const ok = window.confirm(
      "Permanently delete derived files older than " + cleanupAge + " hour(s)?\n\nThis removes processed, edited and pipeline output WAVs and their library entries. Original imports and model files are never deleted. This cannot be undone.",
    );
    if (!ok) return;
    setCleaning(true);
    setCleanupError(null);
    setCleanupNote(null);
    try {
      const result = await api.cleanupDerived(cleanupAge);
      const note = "Removed " + result.removed + " derived file(s), freeing " + formatBytes(result.freed_bytes) + ". " + result.note;
      setCleanupNote(note);
      toast("success", note);
      await Promise.all([refreshSystem(), refreshAssets()]);
    } catch (err) {
      const message = errorMessage(err);
      setCleanupError(message);
      toast("error", "Cleanup failed: " + message);
    } finally {
      setCleaning(false);
    }
  };

  if (!system) {
    return (
      <div className="page-inner">
        <PageHeader title="Settings" subtitle="Models, storage, privacy and maintenance." />
        {systemError ? (
          <Notice tone="bad" title="Could not load system information">{systemError}. Check that the backend is running and press refresh.
            <div style={{ marginTop: 8 }}><Button size="sm" icon={<RefreshCw size={13} />} busy={refreshing} onClick={() => void refresh()}>Retry</Button></div>
          </Notice>
        ) : (
          <Card><Spinner label="Reading system information…" /></Card>
        )}
      </div>
    );
  }

  const usage = system.storage.usage_mb;
  const totalMb = usage.audio + usage.derived + usage.models + usage.datasets;
  const countEntries = Object.entries(system.counts);

  return (
    <div className="page-inner">
      <PageHeader
        title="Settings"
        subtitle="System status, models, storage, privacy and maintenance for this local installation."
        actions={
          <div className="btn-row wrap">
            <Button size="sm" icon={<RefreshCw size={13} />} busy={refreshing} onClick={() => void refresh()}>Refresh status</Button>
            <a className="btn btn-ghost btn-sm" href="/docs" target="_blank" rel="noreferrer"><BookOpen size={13} aria-hidden /><span>API docs (Swagger)</span><ExternalLink size={11} aria-hidden /></a>
          </div>
        }
      />

      <div className="stat-grid stat-grid-4">
        <div className="stat"><div className="stat-label">Total local storage</div><div className="stat-value">{formatNumber(totalMb, 2)} MB</div><div className="stat-sub">{formatBytes(mbToBytes(totalMb))} across audio, derived, models and datasets</div></div>
        <div className="stat"><div className="stat-label">Recordings</div><div className="stat-value">{system.counts.assets ?? 0}</div><div className="stat-sub">{system.counts.originals ?? 0} original · {system.counts.derived ?? 0} derived</div></div>
        <div className="stat"><div className="stat-label">Experiments</div><div className="stat-value">{system.counts.experiments ?? 0}</div><div className="stat-sub">{system.counts.datasets ?? 0} dataset(s) · {system.counts.pipeline_runs ?? 0} pipeline run(s)</div></div>
        <div className="stat"><div className="stat-label">Version</div><div className="stat-value">{system.app} {system.version}</div><div className="stat-sub">Python {system.python.executable.split(/[\\/]/).pop()} · local-first: {system.local_first ? "yes" : "no"}</div></div>
      </div>

      <div className="grid-2">
        <Card title="Privacy & data flow" icon={<ShieldCheck size={16} />} subtitle="What SONORA does with your audio and data.">
          <dl className="kv-list">
            <KV label="Processing">{system.privacy.processing}</KV>
            <KV label="External requests">{system.privacy.external_requests}</KV>
            <KV label="Retention">{system.privacy.retention}</KV>
          </dl>
          <Notice tone="good" title="Local-first by construction">
            Audio files, derived outputs, datasets, trained model artifacts and the SQLite database all live in the data folder shown below. The only outbound network requests the backend makes are the explicit, user-triggered model downloads for Whisper and YAMNet. There is no telemetry, no account system and no cloud processing. See PRIVACY.md for details.
          </Notice>
        </Card>

        <Card title="Storage locations & usage" icon={<HardDrive size={16} />} subtitle="Resolved for this running backend.">
          <dl className="kv-list">
            <KV label="Data dir"><span className="mono small break">{system.storage.data_dir}</span></KV>
            <KV label="Originals"><span className="mono small break">{system.storage.audio_dir}</span></KV>
            <KV label="Derived / pipeline outputs"><span className="mono small break">{system.storage.derived_dir}</span></KV>
            <KV label="Models"><span className="mono small break">{system.storage.models_dir}</span></KV>
            <KV label="Datasets"><span className="mono small break">{system.storage.datasets_dir}</span></KV>
            <KV label="Experiments"><span className="mono small break">{system.storage.experiments_dir}</span></KV>
            <KV label="Database"><span className="mono small break">{system.storage.database}</span></KV>
          </dl>
          <h3 className="subhead">Disk usage (MB)</h3>
          <DistributionBars
            unit="MB"
            items={[
              { label: "Original uploads", count: Number(usage.audio.toFixed(2)) },
              { label: "Derived & pipeline outputs", count: Number(usage.derived.toFixed(2)) },
              { label: "Installed models", count: Number(usage.models.toFixed(2)) },
              { label: "Datasets", count: Number(usage.datasets.toFixed(2)) },
            ]}
          />
          <p className="dim small">Sizes are measured from files on disk under the data folder. The database file itself is not included.</p>
        </Card>
      </div>

      <Card
        title="Models"
        icon={<Boxes size={16} />}
        subtitle="Optional local models. Nothing is downloaded until you press Install; each button shows the approximate download size, and installed models can be removed to reclaim space."
        actions={<Badge tone="neutral">stored under data/models</Badge>}
      >
        {modelError && <InlineError message={modelError} onDismiss={() => setModelError(null)} />}
        <h3 className="subhead" style={{ marginTop: 0 }}>Speech recognition · Whisper (faster-whisper, CPU int8)</h3>
        <div className="model-grid">
          {system.models.speech.models.map((model) => (
            <div key={model.id} className={"model-card" + (model.installed ? " is-installed" : "")}>
              <div className="model-head">
                <strong>whisper-{model.id}</strong>
                {model.installed ? <Badge tone="good">installed · {formatNumber(model.installed_size_mb, 1)} MB</Badge> : <Badge tone="neutral">not installed</Badge>}
              </div>
              <p className="dim small">{model.params} · about {model.size_mb_approx} MB download · {model.note}</p>
              <p className="mono dim small break">{model.path}</p>
              <div className="model-foot">
                {model.installed ? (
                  <>
                    <span className="dim small">Ready offline. {model.installed_size_mb > 0 ? "Measured size " + formatNumber(model.installed_size_mb, 1) + " MB." : ""}</span>
                    <Button size="sm" variant="danger" icon={<Trash2 size={13} />} busy={uninstalling === "speech:" + model.id} disabled={uninstalling !== null || installing !== null} onClick={() => void removeSpeech(model.id, model.installed_size_mb)}>Remove</Button>
                  </>
                ) : (
                  <Button size="sm" icon={<Download size={13} />} busy={installing === "speech:" + model.id} disabled={!system.models.speech.backend_installed || installing !== null || uninstalling !== null} onClick={() => void installSpeech(model.id)}>
                    Install whisper-{model.id} (~{model.download_estimate_mb} MB)
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
        {!system.models.speech.backend_installed && (
          <p className="inline-note warn">The faster-whisper backend is not installed in this Python environment ({system.models.speech.backend_version}). Install backend/requirements-optional.txt to enable downloads and transcription.</p>
        )}
        <dl className="kv-list" style={{ marginTop: 10 }}>
          <KV label="Backend">{system.models.speech.backend_installed ? "faster-whisper " + system.models.speech.backend_version + (system.models.speech.runtime_version ? " · ctranslate2 " + system.models.speech.runtime_version : "") : "not installed"}</KV>
          <KV label="License / source">{system.models.speech.license} · {system.models.speech.source}</KV>
        </dl>

        <h3 className="subhead">Sound event classification · YAMNet</h3>
        <div className="model-grid">
          <div className={"model-card" + (system.models.classification.installed ? " is-installed" : "")}>
            <div className="model-head">
              <strong>{system.models.classification.name}</strong>
              {system.models.classification.installed ? <Badge tone="good">installed · {formatNumber(system.models.classification.installed_size_mb, 1)} MB</Badge> : <Badge tone="neutral">not installed</Badge>}
            </div>
            <p className="dim small">{system.models.classification.labels_count} AudioSet classes · {system.models.classification.provider} · license {system.models.classification.license} · about {system.models.classification.size_mb_approx} MB download.</p>
            <p className="mono dim small break">{system.models.classification.model_path}</p>
            <div className="model-foot">
              {system.models.classification.installed ? (
                <>
                  <span className="dim small">Ready offline. Files {system.models.classification.files_ok ? "verified" : "incomplete — reinstall recommended"}.</span>
                  <Button size="sm" variant="danger" icon={<Trash2 size={13} />} busy={uninstalling === "yamnet"} disabled={uninstalling !== null || installing !== null} onClick={() => void removeYamnet(system.models.classification.installed_size_mb)}>Remove</Button>
                </>
              ) : (
                <Button size="sm" icon={<Download size={13} />} busy={installing === "yamnet"} disabled={!system.models.classification.runtime_installed || installing !== null || uninstalling !== null} onClick={() => void installYamnet()}>
                  Install YAMNet (~{system.models.classification.size_mb_approx} MB)
                </Button>
              )}
            </div>
          </div>
        </div>
        <dl className="kv-list" style={{ marginTop: 10 }}>
          <KV label="Runtime">{system.models.classification.runtime_installed ? "onnxruntime " + (system.models.classification.runtime_version ?? "") + " · CPU" : "onnxruntime not installed"}</KV>
          <KV label="Source">{system.models.classification.source} · upstream {system.models.classification.upstream}</KV>
        </dl>
        <Notice tone="info" title="Model downloads are explicit">
          SONORA never downloads models in the background. Pressing Install fetches only the chosen model into this project's data/models folder, verifies the files and reports the measured size. After that, all inference runs offline on CPU. Remove deletes those files again; saved transcripts and classification runs are kept.
        </Notice>
      </Card>

      <div className="grid-2">
        <Card title="Storage cleanup & retention" icon={<Trash2 size={16} />} subtitle="Reclaim space from derived WAVs you no longer need.">
          <Notice tone="warn" title="Destructive maintenance action">
            Cleanup permanently deletes derived files (processed, edited and pipeline outputs) older than the chosen age and removes their library entries. Original imports, datasets, experiments and models are never touched. Deleted outputs cannot be recovered from SONORA; download anything you want to keep first.
          </Notice>
          <div className="param-grid">
            <div className="field">
              <label className="field-label" htmlFor="retention-hours">Default retention preference (hours)</label>
              <div className="input-affix">
                <input id="retention-hours" className="input mono" type="number" min={0} max={8760} step={1} value={retention ?? ""} onChange={(event) => { const value = event.target.value === "" ? null : Number(event.target.value); setRetention(value); }} />
                <span className="affix">h</span>
              </div>
              <p className="field-hint">Stored as a preference for cleanup age. Current value: {system.limits.derived_retention_hours} h. Nothing is deleted automatically.</p>
            </div>
            <div className="field">
              <div className="field-label">Save preference</div>
              <div><Button size="sm" icon={<SettingsIcon size={13} />} busy={savingRetention} disabled={savingRetention} onClick={() => void saveRetention()}>Save retention preference</Button></div>
              <p className="field-hint">Does not delete anything by itself.</p>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="cleanup-age">Delete derived outputs older than (hours)</label>
              <div className="input-affix">
                <input id="cleanup-age" className="input mono" type="number" min={0.01} max={8760} step={0.5} value={cleanupAge ?? ""} onChange={(event) => { const value = event.target.value === "" ? null : Number(event.target.value); setCleanupAge(value); }} />
                <span className="affix">h</span>
              </div>
              <p className="field-hint">Minimum 0.01 h (36 s). 24 h = files created more than a day ago.</p>
            </div>
            <div className="field">
              <div className="field-label">Run cleanup</div>
              <div><Button size="sm" variant="danger" icon={<Trash2 size={13} />} busy={cleaning} disabled={cleaning} onClick={() => void runCleanup()}>{cleaning ? "Cleaning up…" : "Clean up derived outputs"}</Button></div>
              <p className="field-hint">You will be asked to confirm with the chosen age before anything is deleted.</p>
            </div>
          </div>
          {retentionError && <InlineError message={retentionError} onDismiss={() => setRetentionError(null)} />}
          {cleanupError && <InlineError message={cleanupError} onDismiss={() => setCleanupError(null)} />}
          {cleanupNote && <Notice tone="good" title="Cleanup finished">{cleanupNote}</Notice>}
        </Card>

        <Card title="Runtime environment" icon={<Cpu size={16} />} subtitle="Capabilities of the local installation.">
          <dl className="kv-list">
            <KV label="Backend">{system.app} {system.version} · Python at <span className="mono small break">{system.python.executable}</span></KV>
            <KV label="FFmpeg">{system.runtime.ffmpeg ? <Badge tone="good">on PATH</Badge> : <Badge tone="neutral">not found</Badge>} <span className="mono small break">{system.runtime.ffmpeg_path ?? "—"}</span></KV>
            <KV label="FFprobe">{system.runtime.ffprobe ? <Badge tone="good">on PATH</Badge> : <Badge tone="neutral">not found</Badge>} <span className="mono small break">{system.runtime.ffprobe_path ?? "—"}</span></KV>
            <KV label="Upload limit">{system.limits.max_upload_mb} MB</KV>
            <KV label="Accepted extensions"><span className="mono small">{system.limits.allowed_extensions.join(" ")}</span></KV>
            <KV label="Speech backend">{system.models.speech.backend_installed ? "available" : "missing optional packages"}</KV>
            <KV label="ONNX runtime">{system.models.classification.runtime_installed ? "available" : "missing optional packages"}</KV>
          </dl>
          {!system.runtime.ffmpeg && (
            <Notice tone="warn" title="FFmpeg is not on PATH">
              WAV and FLAC files work without it. MP3, M4A and some OGG files need FFmpeg for decoding and encoding; uploads in those formats will fail with a clear error until FFmpeg is installed. SONORA never installs system software automatically.
            </Notice>
          )}
          <div className="run-bar">
            <Button size="sm" icon={<Terminal size={13} />} onClick={() => { const input = document.createElement("input"); input.type = "file"; input.accept = system.limits.allowed_extensions.join(","); input.onchange = () => { const file = input.files?.[0]; if (file) void uploadFile(file); }; input.click(); }} busy={uploading} disabled={uploading}>Quick import a recording</Button>
            <Button size="sm" icon={<Lock size={13} />} onClick={() => navigate("workspace")}>Back to Workspace</Button>
          </div>
        </Card>
      </div>

      <Card title="Library counts" icon={<Database size={16} />} subtitle={"As recorded in the local database at " + formatClock(new Date().toISOString()) + "."}>
        {countEntries.length === 0 ? (
          <p className="dim">No counts reported.</p>
        ) : (
          <div className="count-grid">
            {countEntries.map(([key, value]) => (
              <div key={key} className="count-cell">
                <span className="count-value mono">{value}</span>
                <span className="count-label">{key.replace(/_/g, " ")}</span>
              </div>
            ))}
          </div>
        )}
        <p className="inline-note small">API reference: <a href="/docs" target="_blank" rel="noreferrer">interactive Swagger UI at /docs</a> · raw schema at <a href="/openapi.json" target="_blank" rel="noreferrer">/openapi.json</a>. Project documentation lives in the repository root (README.md, ARCHITECTURE.md, API.md, PRIVACY.md, TESTING.md).</p>
      </Card>
    </div>
  );
}
