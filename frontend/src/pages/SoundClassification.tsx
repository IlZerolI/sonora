import { useState } from "react";
import { Activity, Clock3, Download, FlaskConical, ListChecks, Play } from "lucide-react";
import { api, errorMessage } from "../api/client";
import type { ClassificationResult, ClassificationRunSummary } from "../api/types";
import { ScoreBars } from "../components/charts";
import { AssetLine, NoAsset, PageHeader } from "../components/page";
import { Badge, Button, Card, InlineError, KV, Notice, Spinner, Toggle, cx } from "../components/ui";
import { formatClock, formatPercent, formatSeconds } from "../lib/format";
import { useAsync } from "../lib/hooks";
import { openJobCenter } from "../lib/jobs";
import { useApp } from "../state/AppContext";

function scoreColor(score: number): string {
  const x = Math.min(1, Math.max(0, score));
  return "rgba(245, 165, 36, " + (0.14 + 0.8 * x).toFixed(3) + ")";
}

export function SoundClassification() {
  const { selected, refreshSystem, toast, play, selectAsset, assets } = useApp();
  const [nonce, setNonce] = useState(0);
  const status = useAsync(() => api.classificationStatus(), [nonce]);
  const [runsNonce, setRunsNonce] = useState(0);
  const runs = useAsync(() => api.classificationRuns(null), [runsNonce]);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [topK, setTopK] = useState(5);
  const [timeline, setTimeline] = useState(true);
  const [windowS, setWindowS] = useState(0.975);
  const [hopS, setHopS] = useState(0.48);
  const [busy, setBusy] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ClassificationResult | null>(null);
  const [resultAssetId, setResultAssetId] = useState<string | null>(null);

  const installed = !!status.data?.installed;
  const runtimeReady = !!status.data?.runtime_installed;

  const install = async () => {
    setInstalling(true);
    setInstallError(null);
    try {
      await api.installClassificationModel();
      toast("success", "YAMNet downloaded and verified. It now runs fully offline.");
      setNonce((value) => value + 1);
      await refreshSystem();
    } catch (err) {
      const message = errorMessage(err);
      setInstallError(message);
      toast("error", "YAMNet installation failed: " + message);
    } finally {
      setInstalling(false);
    }
  };

  const classify = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const response = await api.classify(selected.id, { top_k: topK, timeline, window_s: windowS, hop_s: hopS });
      setResult(response);
      setResultAssetId(selected.id);
      setRunsNonce((value) => value + 1);
      toast("success", "Classified locally. Top label: " + (response.top[0]?.label ?? "—") + " (" + formatPercent((response.top[0]?.score ?? 0) * 100, 1) + ").");
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast("error", "Classification failed: " + message);
    } finally {
      setBusy(false);
    }
  };

  const classifyInBackground = async () => {
    if (!selected) return;
    setQueueing(true);
    setError(null);
    try {
      const job = await api.createJob({ type: "classify", params: { asset_id: selected.id, top_k: topK, timeline, window_s: windowS, hop_s: hopS } });
      toast("success", "Queued classification of '" + selected.name + "' in the Job Center.");
      openJobCenter(job.id);
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast("error", "Could not queue classification: " + message);
    } finally {
      setQueueing(false);
    }
  };

  const openRun = async (summary: ClassificationRunSummary) => {
    // Saved runs store the full result; the selected asset's run is the usual case, but any asset can be classified on demand.
    if (summary.asset_id !== selected?.id) {
      const target = assets.find((item) => item.id === summary.asset_id);
      if (target) selectAsset(target.id);
      toast("info", "Switched to '" + (target?.name ?? summary.asset_id) + "' to show this run's recording context. Re-run Classify to recompute the timeline with current settings.");
      return;
    }
    setTopK(Math.max(1, Math.min(12, summary.top.length)));
    toast("info", "Loaded the most recent run summary. Saved runs store top labels; press Classify to recompute the full timeline for the current asset.");
  };

  const resultIsCurrent = result !== null && resultAssetId === selected?.id;
  const alternativeRun = runs.data?.items[0];

  return (
    <div className="page-inner">
      <PageHeader title="Sound Classification" subtitle="Score everyday sound events with YAMNet (AudioSet ontology) and follow how the prediction changes over time." actions={selected ? <AssetLine /> : undefined} />

      <Card
        title="YAMNet model"
        icon={<FlaskConical size={16} />}
        subtitle={status.data ? status.data.name + " · " + status.data.provider + " · " + status.data.labels_count + " AudioSet classes" : "Checking model status…"}
        actions={status.data?.installed ? <Badge tone="good">installed · {Math.round(status.data.installed_size_mb)} MB</Badge> : status.data ? <Badge tone="neutral">not installed</Badge> : undefined}
      >
        {status.loading && !status.data && <Spinner label="Checking classification model…" />}
        {status.error && <InlineError message={"Could not read model status: " + status.error} />}
        {installError && <InlineError message={installError} onDismiss={() => setInstallError(null)} />}
        {status.data && (
          <div className="model-status">
            <dl className="kv-list kv-2col">
              <KV label="Model">{status.data.name}</KV>
              <KV label="Task">Sound event classification (AudioSet, 521 classes)</KV>
              <KV label="Provider">{status.data.provider}</KV>
              <KV label="License">{status.data.license}</KV>
              <KV label="Source"><span className="mono small break">{status.data.source}</span></KV>
              <KV label="Upstream"><span className="mono small break">{status.data.upstream}</span></KV>
              <KV label="Download size">about {status.data.size_mb_approx} MB (explicit, on demand)</KV>
              <KV label="Runtime">{status.data.runtime_installed ? "onnxruntime " + (status.data.runtime_version ?? "") + " · CPU" : "onnxruntime not installed"}</KV>
              <KV label="Files"><span className="mono small break">{status.data.model_path}</span></KV>
            </dl>
            {!status.data.installed ? (
              <div className="install-block">
                <p className="dim">The model is not present yet. Installation downloads the ONNX graph, class map and metadata from {status.data.provider} (about {status.data.size_mb_approx} MB) into this project's <span className="mono">data/models/yamnet</span> folder. Nothing is downloaded until you press Install. Classification runs entirely offline afterwards.</p>
                <Button variant="primary" icon={<Download size={15} />} busy={installing} disabled={!runtimeReady || installing} onClick={() => void install()}>
                  {installing ? "Downloading YAMNet…" : "Install YAMNet (~" + status.data.size_mb_approx + " MB)"}
                </Button>
                {!runtimeReady && <p className="inline-note warn">Install <span className="mono">onnxruntime</span> from backend/requirements-optional.txt and restart the backend first.</p>}
              </div>
            ) : (
              <p className="inline-note">Installed and verified ({status.data.labels_count} labels). Model files: <span className="mono">{status.data.files_ok ? "verified" : "incomplete"}</span>. Scores below come from raw model logits passed through a sigmoid; they are independent per class, not calibrated probabilities, and the ontology has overlapping and inconsistent labels.</p>
            )}
            {status.data.notes.length > 0 && (
              <ul className="tight-list dim small">
                {status.data.notes.map((note, index) => <li key={index}>{note}</li>)}
              </ul>
            )}
          </div>
        )}
      </Card>

      {!selected ? (
        <NoAsset message="Import or select a recording to classify its sound events." />
      ) : (
        <div className="grid-2 grid-classify">
          <Card title="Classify selected recording" icon={<Activity size={16} />} subtitle="Scores overlapping ~1 s windows; each frame is a separate forward pass through YAMNet on CPU.">
            <div className="param-grid">
              <div className="field">
                <label className="field-label" htmlFor="cls-topk">Top classes (1–12): {topK}</label>
                <input id="cls-topk" type="range" min={1} max={12} step={1} value={topK} onChange={(event) => setTopK(Number(event.target.value))} />
                <p className="field-hint">How many labels to report for the overall score and each timeline frame.</p>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="cls-window">Window length (s)</label>
                <input id="cls-window" className="input mono" type="number" min={0.1} max={10} step={0.025} value={windowS} onChange={(event) => { const value = Number(event.target.value); if (Number.isFinite(value)) setWindowS(Math.min(10, Math.max(0.11, value))); }} />
                <p className="field-hint">Default 0.975 s matches YAMNet's native patch length (0.96 s).</p>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="cls-hop">Hop between windows (s)</label>
                <input id="cls-hop" className="input mono" type="number" min={0.05} max={10} step={0.01} value={hopS} onChange={(event) => { const value = Number(event.target.value); if (Number.isFinite(value)) setHopS(Math.min(10, Math.max(0.051, value))); }} />
                <p className="field-hint">Default 0.48 s gives roughly 50% overlap. Smaller hop = smoother timeline, more compute.</p>
              </div>
              <div className="field">
                <Toggle checked={timeline} onChange={setTimeline} label="Build timeline" hint="Off: one score over the first 30 s only. On: windows across the whole recording." />
              </div>
            </div>
            <div className="run-bar">
              <Button variant="primary" icon={<FlaskConical size={15} />} busy={busy} disabled={!installed || busy} onClick={() => void classify()}>
                {busy ? "Classifying locally…" : "Classify sound events"}
              </Button>
              <Button icon={<ListChecks size={15} />} busy={queueing} disabled={!installed || queueing} onClick={() => void classifyInBackground()}>
                {queueing ? "Queueing…" : "Classify in background"}
              </Button>
              {!installed && <span className="dim small">Install YAMNet above to enable classification.</span>}
              {installed && <span className="dim small">Background jobs use the same settings and keep running while you use other pages.</span>}
            </div>
            {error && <InlineError message={error} onDismiss={() => setError(null)} />}
          </Card>

          <Card title="Recent classification runs" icon={<Clock3 size={16} />} subtitle="Top labels are saved for each run; open Settings → Models to manage the model." actions={<Badge tone="neutral">{runs.data?.count ?? 0} saved</Badge>}>
            {runs.error && <InlineError message={runs.error} />}
            {runs.loading && !runs.data && <Spinner label="Loading runs…" />}
            {runs.data && runs.data.items.length === 0 && <p className="dim">No classification runs yet. Results are saved locally when you classify a recording.</p>}
            {runs.data && runs.data.items.length > 0 && (
              <ul className="item-list item-list-scroll">
                {runs.data.items.map((summary) => (
                  <li key={summary.id}>
                    <button type="button" className={cx("item-row", result?.id === summary.id && "is-active")} onClick={() => void openRun(summary)}>
                      <span className="item-main">
                        <strong>{summary.top[0]?.label ?? "—"} · {formatPercent((summary.top[0]?.score ?? 0) * 100, 1)}</strong>
                        <span className="dim small">{summary.frame_count} frame(s) · {summary.asset_id === selected?.id ? "this recording" : "another recording"}</span>
                      </span>
                      <span className="mono dim small">{formatClock(summary.created_at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {alternativeRun && alternativeRun.asset_id !== selected?.id && (
              <p className="inline-note">The latest saved run belongs to a different recording. Switch the recording selector in the top bar to view its context.</p>
            )}
          </Card>
        </div>
      )}

      {result && !resultIsCurrent && (
        <Notice tone="info" title="A result belongs to a different recording">
          The recording selector changed after this classification finished. Select the original recording again or press Classify to score the current one.
        </Notice>
      )}

      {result && (
        <Card
          title={"Result · " + (result.top[0]?.label ?? "no labels")}
          icon={<FlaskConical size={16} />}
          subtitle={"Model " + result.model + (result.model_version ? " (" + result.model_version + ")" : "") + " · " + (result.frames_analyzed ?? result.timeline.length) + " frames analysed" + (result.clip_truncated ? " · audio beyond the model's processing limit was ignored" : "")}
          actions={result.id ? <Badge tone="neutral">run {result.id}</Badge> : undefined}
        >
          <Notice tone="warn" title="Scores are not calibrated probabilities">
            {result.score_note} Each AudioSet class gets an independent sigmoid score; several overlapping labels can be high at once, and rare classes are under-represented in the training data.
          </Notice>

          <div className="meta-row">
            {result.window_s !== undefined && <Badge tone="neutral">window {result.window_s} s</Badge>}
            {result.hop_s !== undefined && <Badge tone="neutral">hop {result.hop_s} s</Badge>}
            {result.frames_analyzed !== undefined && <Badge tone="neutral">{result.frames_analyzed} frames</Badge>}
            {result.model_frames !== undefined && <Badge tone="neutral">{result.model_frames} model patches</Badge>}
            {result.duration_analyzed_s !== undefined && <Badge tone="neutral">{formatSeconds(result.duration_analyzed_s, 2)} analysed</Badge>}
            {result.license && <Badge tone="neutral">{result.license}</Badge>}
            {result.timeline_truncated && <Badge tone="warn">timeline truncated</Badge>}
          </div>

          <div className="grid-2">
            <div>
              <h3 className="subhead" style={{ marginTop: 4 }}>Top classes over the whole clip</h3>
              <ScoreBars
                items={result.top.map((item) => ({ label: item.label, value: item.score, sub: <span className="mono">{item.mid}</span> }))}
                format={(value) => value.toFixed(3)}
              />
            </div>
            <div>
              <h3 className="subhead" style={{ marginTop: 4 }}>How to read this</h3>
              <ul className="tight-list small">
                <li><strong>Score</strong> is a sigmoid output in [0, 1]. Around 0.5 is the model's own detection threshold on its training data; values far below it are weak evidence, not “no sound”.</li>
                <li><strong>AudioSet</strong> is a general ontology of everyday sounds — speech, music, animals, vehicles, alarms and more. It is not a fine-grained acoustic scene or speaker classifier.</li>
                <li>Use the timeline to see <em>when</em> a sound appears and to spot brief events that the clip-level top list hides.</li>
              </ul>
              {resultAssetId && <p className="inline-note">Tip: click any timeline frame or its Play button to audition that window.</p>}
            </div>
          </div>

          {result.timeline.length > 0 && (
            <>
              <h3 className="subhead">Sound event timeline</h3>
              {timeline && <p className="inline-note" style={{ marginTop: 0 }}>Each cell is one analysed window placed at its start time; the colour intensity is the top score and the label is the frame's top class. Scroll horizontally for long recordings. Click a frame to play its audio.</p>}
              <div className="timeline-scroll">
                <div className="timeline-strip" role="list" aria-label="Classification timeline">
                  {result.timeline.map((frame, index) => (
                    <button
                      key={index}
                      type="button"
                      role="listitem"
                      className="timeline-cell"
                      style={{ background: scoreColor(frame.top.score) }}
                      onClick={() => play(frame.start, frame.end)}
                      title={formatSeconds(frame.start, 2) + " – " + formatSeconds(frame.end, 2) + " · " + frame.top.label + " " + frame.top.score.toFixed(3) + (frame.alternatives.length ? " · also: " + frame.alternatives.map((alt) => alt.label + " " + alt.score.toFixed(2)).join(", ") : "")}
                    >
                      <span className="timeline-score mono">{Math.round(frame.top.score * 100)}</span>
                      <span className="timeline-label">{frame.top.label}</span>
                      <span className="timeline-time mono">{frame.start.toFixed(1)}s</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="table-wrap" style={{ marginTop: 12 }}>
                <table className="table table-compact">
                  <thead><tr><th>#</th><th>Window</th><th>Play</th><th>Top class</th><th>Score</th><th>Alternatives (score)</th></tr></thead>
                  <tbody>
                    {result.timeline.map((frame, index) => (
                      <tr key={index}>
                        <td className="mono">{index + 1}</td>
                        <td className="mono">{formatSeconds(frame.start, 2)} – {formatSeconds(frame.end, 2)}</td>
                        <td><Button size="sm" variant="subtle" icon={<Play size={12} />} onClick={() => play(frame.start, frame.end)}>Play</Button></td>
                        <td>{frame.top.label}</td>
                        <td className="mono">{frame.top.score.toFixed(3)}</td>
                        <td className="small">{frame.alternatives.map((alt) => alt.label + " (" + alt.score.toFixed(3) + ")").join(", ") || <span className="dim">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {result.timeline.length === 0 && <p className="dim" style={{ marginTop: 12 }}>No timeline frames were returned (timeline was disabled or the audio was too short for the chosen window/hop). The clip-level scores above are still valid for the analysed portion.</p>}
        </Card>
      )}
    </div>
  );
}
