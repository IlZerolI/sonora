import { useEffect, useState } from "react";
import { BookOpenCheck, CheckCircle2, ClipboardList, Copy, Download, Languages, Link2, ListChecks, MessageSquareText, Mic, Play, Plus, Save, Trash2, Wand2 } from "lucide-react";
import { api, errorMessage } from "../api/client";
import type { Benchmark, BenchmarkSegmentDetail, BosnianEvaluation, BosnianRules, EditOperation, SpeechRun, SpeechRunSummary } from "../api/types";
import { AssetLine, NoAsset, PageHeader, Tabs } from "../components/page";
import { Badge, Button, Card, InlineError, KV, Notice, Spinner, Stat, Toggle, cx } from "../components/ui";
import { downloadText, formatClock, formatNumber, formatPercent, formatSeconds, safeFilename } from "../lib/format";
import { useAsync } from "../lib/hooks";
import { openJobCenter } from "../lib/jobs";
import { useApp } from "../state/AppContext";

type SpeechTab = "transcribe" | "bosnian";

const LANGUAGES: { value: string; label: string }[] = [
  { value: "", label: "Auto-detect language" },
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

export function SpeechLab() {
  const [tab, setTab] = useState<SpeechTab>("transcribe");
  const [lastRun, setLastRun] = useState<SpeechRun | null>(null);
  return (
    <div className="page-inner">
      <PageHeader title="Speech Lab" subtitle="Transcribe locally with Whisper on CPU and evaluate Bosnian transcripts with normalized WER/CER." />
      <Tabs
        tabs={[
          { id: "transcribe", label: "Transcribe", icon: <Mic size={14} /> },
          { id: "bosnian", label: "Bosnian evaluation", icon: <Languages size={14} /> },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "transcribe" ? <TranscribeTab onRun={setLastRun} latestRun={lastRun} /> : <BosnianTab latestRun={lastRun} />}
    </div>
  );
}

// ================================================================== Transcribe
function TranscribeTab({ latestRun, onRun }: { latestRun: SpeechRun | null; onRun: (run: SpeechRun) => void }) {
  const { selected, refreshSystem, toast, setBosnianDraft, play } = useApp();
  const [nonce, setNonce] = useState(0);
  const status = useAsync(() => api.speechStatus(), [nonce]);
  const [runsNonce, setRunsNonce] = useState(0);
  const runs = useAsync(() => api.speechRuns(null), [runsNonce]);
  const [modelSize, setModelSize] = useState("tiny");
  const [installing, setInstalling] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [language, setLanguage] = useState("");
  const [beamSize, setBeamSize] = useState(5);
  const [wordTimestamps, setWordTimestamps] = useState(true);
  const [busy, setBusy] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingRun, setLoadingRun] = useState(false);

  // Default to an installed model once status arrives.
  useEffect(() => {
    const data = status.data;
    if (!data) return;
    const current = data.models.find((item) => item.id === modelSize);
    if (!current?.installed) {
      const installed = data.models.find((item) => item.installed);
      if (installed) setModelSize(installed.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.data]);

  const info = status.data?.models.find((item) => item.id === modelSize);
  const backendReady = !!status.data?.backend_installed;
  const canTranscribe = !!selected && !!info?.installed && backendReady && !busy;

  const install = async (size: string, label: string) => {
    setInstalling(size);
    setInstallError(null);
    try {
      await api.installSpeechModel(size);
      toast("success", "Whisper " + label + " downloaded and verified. It now runs fully offline.");
      setModelSize(size);
      setNonce((value) => value + 1);
      await refreshSystem();
    } catch (err) {
      const message = errorMessage(err);
      setInstallError(message);
      toast("error", "Model installation failed: " + message);
    } finally {
      setInstalling(null);
    }
  };

  const transcribe = async () => {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const run = await api.transcribe(selected.id, { model_size: modelSize, language: language || null, beam_size: beamSize, word_timestamps: wordTimestamps });
      onRun(run);
      setRunsNonce((value) => value + 1);
      toast("success", "Transcription finished locally in " + formatSeconds(run.duration, 1) + ".");
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast("error", "Transcription failed: " + message);
    } finally {
      setBusy(false);
    }
  };

  const transcribeInBackground = async () => {
    if (!selected) return;
    setQueueing(true);
    setError(null);
    try {
      const job = await api.createJob({ type: "transcribe", params: { asset_id: selected.id, model_size: modelSize, language: language || null, beam_size: beamSize, word_timestamps: wordTimestamps } });
      toast("success", "Queued transcription of '" + selected.name + "' in the Job Center.");
      openJobCenter(job.id);
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast("error", "Could not queue transcription: " + message);
    } finally {
      setQueueing(false);
    }
  };

  const loadRun = async (summary: SpeechRunSummary) => {
    setLoadingRun(true);
    setError(null);
    try {
      onRun(await api.speechRun(summary.id));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoadingRun(false);
    }
  };

  return (
    <div className="stack">
      {!selected && <NoAsset message="Select or import a recording to transcribe it. Speech Lab works on the globally selected recording." />}

      <Card
        title="Local Whisper models"
        icon={<Mic size={16} />}
        subtitle={status.data ? status.data.name + " · " + status.data.provider + " · license " + status.data.license : "Checking speech backend…"}
        actions={status.data?.backend_installed ? <Badge tone="good">backend {status.data.backend_version}</Badge> : status.data ? <Badge tone="bad">backend missing</Badge> : undefined}
      >
        {status.loading && !status.data && <Spinner label="Checking speech backend…" />}
        {status.error && <InlineError message={"Could not read speech status: " + status.error} />}
        {installError && <InlineError message={installError} onDismiss={() => setInstallError(null)} />}
        {status.data && (
          <>
            {!status.data.backend_installed && (
              <Notice tone="warn" title="Whisper backend is not installed">
                Install the optional Python packages <span className="mono">faster-whisper</span> and <span className="mono">onnxruntime</span> (see <span className="mono">backend/requirements-optional.txt</span>), then restart the backend. Model downloads below also need network access; transcription itself runs offline.
              </Notice>
            )}
            <div className="model-grid">
              {status.data.models.map((item) => (
                <div key={item.id} className={cx("model-card", modelSize === item.id && "is-selected")}>
                  <div className="model-head">
                    <strong>{item.id}</strong>
                    {item.installed ? <Badge tone="good">installed · {formatNumber(item.installed_size_mb, 1)} MB</Badge> : <Badge tone="neutral">not installed</Badge>}
                  </div>
                  <p className="dim small">{item.params} · about {item.size_mb_approx} MB download · {item.note}</p>
                  <div className="model-foot">
                    {item.installed ? (
                      <Button size="sm" variant={modelSize === item.id ? "primary" : "ghost"} onClick={() => setModelSize(item.id)}>
                        {modelSize === item.id ? "Selected for transcription" : "Use this model"}
                      </Button>
                    ) : (
                      <Button size="sm" icon={<Download size={13} />} busy={installing === item.id} disabled={!status.data!.backend_installed || installing !== null} onClick={() => void install(item.id, item.id)}>
                        Install {item.id} (~{item.download_estimate_mb} MB)
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {status.data.notes.length > 0 && (
              <ul className="tight-list dim small">
                {status.data.notes.map((note, index) => <li key={index}>{note}</li>)}
              </ul>
            )}
          </>
        )}
      </Card>

      <div className="grid-2 grid-speech">
        <Card title="Transcribe selected recording" icon={<MessageSquareText size={16} />} subtitle="Runs on CPU with int8 weights. Audio longer than 30 s is processed in Whisper's sliding windows automatically." actions={selected ? <AssetLine /> : undefined}>
          {!selected ? (
            <p className="dim">No recording selected.</p>
          ) : (
            <>
              <div className="param-grid">
                <div className="field">
                  <label className="field-label" htmlFor="speech-model">Model</label>
                  <select id="speech-model" className="input select" value={modelSize} onChange={(event) => setModelSize(event.target.value)}>
                    {(status.data?.models ?? []).map((item) => (
                      <option key={item.id} value={item.id}>{item.id}{item.installed ? " · installed" : " · not installed"}</option>
                    ))}
                  </select>
                  {info && !info.installed && <p className="field-hint warn-text">The {modelSize} model is not installed. Install it above before transcribing.</p>}
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="speech-lang">Language</label>
                  <select id="speech-lang" className="input select" value={language} onChange={(event) => setLanguage(event.target.value)}>
                    {LANGUAGES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                  </select>
                  <p className="field-hint">Auto-detect estimates the language from the first window. Forcing Bosnian (bs) avoids misdetection on short clips.</p>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="speech-beam">Beam size ({beamSize})</label>
                  <input id="speech-beam" type="range" min={1} max={10} step={1} value={beamSize} onChange={(event) => setBeamSize(Number(event.target.value))} />
                  <p className="field-hint">Higher = more search, usually slightly better text, more CPU time.</p>
                </div>
                <div className="field">
                  <Toggle checked={wordTimestamps} onChange={setWordTimestamps} label="Word timestamps" hint="Adds per-word timing and probability from Whisper's cross-attention." />
                </div>
              </div>
              <div className="run-bar">
                <Button variant="primary" icon={<Mic size={15} />} busy={busy} disabled={!canTranscribe} onClick={() => void transcribe()}>
                  {busy ? "Transcribing locally…" : "Transcribe"}
                </Button>
                <Button icon={<ListChecks size={15} />} busy={queueing} disabled={!selected || !info?.installed || !backendReady || queueing} onClick={() => void transcribeInBackground()}>
                  {queueing ? "Queueing…" : "Transcribe in background"}
                </Button>
                <span className="dim small">Audio stays on this machine. The first run of a model takes longer while weights load. Background jobs keep running while you use other pages; follow them in the Job Center.</span>
              </div>
              {error && <InlineError message={error} onDismiss={() => setError(null)} />}
            </>
          )}
        </Card>

        <Card title="Recent runs" icon={<ClipboardList size={16} />} subtitle="Saved transcripts are stored in the local database." actions={<Badge tone="neutral">{runs.data?.count ?? 0} saved</Badge>}>
          {runs.error && <InlineError message={runs.error} />}
          {runs.loading && !runs.data && <Spinner label="Loading runs…" />}
          {runs.data && runs.data.items.length === 0 && <p className="dim">No transcripts yet. Finished runs appear here and stay available after reload.</p>}
          {runs.data && runs.data.items.length > 0 && (
            <ul className="item-list item-list-scroll">
              {runs.data.items.map((summary) => (
                <li key={summary.id}>
                  <button type="button" className={cx("item-row", latestRun?.id === summary.id && "is-active")} onClick={() => void loadRun(summary)} disabled={loadingRun}>
                    <span className="item-main">
                      <strong>{summary.model.replace("whisper-", "")} · {summary.language ?? "auto"} · {summary.segment_count} seg</strong>
                      <span className="dim small clamp-1">{summary.text || "(empty transcript)"}</span>
                    </span>
                    <span className="mono dim small">{formatClock(summary.created_at)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {latestRun && (
        <Card
          title={"Transcript · " + latestRun.model.replace("whisper-", "")}
          icon={<CheckCircle2 size={16} />}
          subtitle={"Asset " + latestRun.asset_id + " · created " + formatClock(latestRun.created_at)}
          actions={
            <div className="btn-row wrap">
              <Button size="sm" icon={<Copy size={13} />} onClick={() => { void navigator.clipboard?.writeText(latestRun.text).then(() => toast("success", "Transcript copied.")).catch(() => toast("error", "Clipboard unavailable.")); }}>Copy text</Button>
              <Button size="sm" icon={<Download size={13} />} onClick={() => downloadText(safeFilename("transcript-" + latestRun.id, ".txt"), latestRun.text + "\n")}>Download .txt</Button>
              <Button size="sm" variant="primary" icon={<Languages size={13} />} onClick={() => { setBosnianDraft({ reference: "", hypothesis: latestRun.text }); toast("info", "Transcript sent to the Bosnian evaluation tab as the hypothesis. Add a human reference to score it."); }}>
                Send to Bosnian evaluation
              </Button>
            </div>
          }
        >
          <div className="meta-row">
            <Badge tone="accent">{latestRun.model}</Badge>
            <Badge tone="neutral">device {latestRun.device ?? "cpu"} · {latestRun.compute_type ?? "int8"}</Badge>
            <Badge tone="neutral">language {latestRun.language ?? "auto"}{latestRun.language_probability !== null ? " (" + formatPercent(latestRun.language_probability * 100, 0) + ")" : ""}</Badge>
            <Badge tone="good">{formatSeconds(latestRun.duration, 2)} audio</Badge>
            {latestRun.duration_after_vad !== undefined && <Badge tone="neutral">after VAD {formatSeconds(latestRun.duration_after_vad, 2)}</Badge>}
          </div>
          {latestRun.language_probability_note && <p className="inline-note">{latestRun.language_probability_note}</p>}
          <blockquote className="transcript">{latestRun.text || <span className="dim">(Whisper returned no text for this audio. It may contain no speech, or speech below the model's detection threshold.)</span>}</blockquote>
          <div className="transcript-actions">
            <Button size="sm" icon={<Play size={13} />} onClick={() => play(0, null)}>Play whole recording</Button>
            <span className="dim small">Use the segment play buttons to audition each part.</span>
          </div>
          {latestRun.segments.length === 0 ? (
            <p className="dim">No speech segments were detected.</p>
          ) : (
            <ul className="segment-list">
              {latestRun.segments.map((segment) => (
                <li key={segment.index} className="segment-card">
                  <div className="segment-head">
                    <Button size="sm" variant="subtle" icon={<Play size={12} />} onClick={() => play(segment.start, segment.end)}>{formatSeconds(segment.start, 2)} – {formatSeconds(segment.end, 2)}</Button>
                    <span className="dim small mono">avg_logprob {formatNumber(segment.avg_logprob, 3)} · no_speech_prob {formatNumber(segment.no_speech_prob, 3)}{segment.compression_ratio !== undefined ? " · compression " + formatNumber(segment.compression_ratio, 2) : ""}</span>
                  </div>
                  <p className="segment-text">{segment.text}</p>
                  {segment.words && segment.words.length > 0 && (
                    <div className="word-wrap">
                      {segment.words.map((word, index) => (
                        <span key={index} className="word-chip" title={formatSeconds(word.start, 2) + " – " + formatSeconds(word.end, 2) + " · p=" + formatNumber(word.probability, 3)}>
                          {word.word}
                          <i>{formatNumber(word.probability, 2)}</i>
                        </span>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          <Notice tone="warn" title="How to read these numbers">
            {latestRun.confidence_note} <span className="mono">avg_logprob</span> is an average log-probability of the decoded tokens (closer to 0 is more likely under the model); <span className="mono">no_speech_prob</span> is the model's estimate that a window contains no speech. Neither is a calibrated accuracy guarantee.
          </Notice>
        </Card>
      )}
    </div>
  );
}

// ================================================================== Bosnian evaluation
interface BenchRow {
  id: string;
  reference: string;
  hypothesis: string;
  condition: string;
  accent: string;
  duration_s: string;
}

let segSeq = 0;
function newRow(partial: Partial<BenchRow> = {}): BenchRow {
  segSeq += 1;
  return { id: "seg-" + segSeq, reference: "", hypothesis: "", condition: "", accent: "", duration_s: "", ...partial };
}

const OP_TONE: Record<string, string> = { equal: "op-equal", replace: "op-replace", insert: "op-insert", delete: "op-delete" };

function OpChips({ items, total, truncated }: { items: EditOperation[]; total?: number; truncated?: boolean }) {
  const shown = total ?? items.length;
  return (
    <div className="chip-wrap">
      {items.map((op, index) => (
        <span key={index} className={cx("chip", "op-chip", OP_TONE[op.op] ?? "")} title={op.op + (op.ref ? " ref: " + op.ref : "") + (op.hyp ? " hyp: " + op.hyp : "")}>
          <b>{op.op[0].toUpperCase()}</b>
          {op.ref !== undefined && op.ref !== "" && <span>−{op.ref}</span>}
          {op.hyp !== undefined && op.hyp !== "" && <span>+{op.hyp}</span>}
        </span>
      ))}
      {(truncated || shown > items.length) && <span className="chip">+{Math.max(0, shown - items.length)} more edits</span>}
    </div>
  );
}

function BosnianTab({ latestRun }: { latestRun: SpeechRun | null }) {
  const { bosnianDraft, setBosnianDraft, toast } = useApp();
  const rules = useAsync<BosnianRules>(() => api.bosnianRules(), []);

  // --- quick evaluation
  const [reference, setReference] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [normalization, setNormalization] = useState<"standard" | "none">("standard");
  const [fold, setFold] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [evalResult, setEvalResult] = useState<BosnianEvaluation | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);

  useEffect(() => {
    if (!bosnianDraft) return;
    setReference(bosnianDraft.reference);
    setHypothesis(bosnianDraft.hypothesis);
    setEvalResult(null);
    setEvalError(null);
    setBosnianDraft(null);
  }, [bosnianDraft, setBosnianDraft]);

  const evaluate = async () => {
    setEvaluating(true);
    setEvalError(null);
    try {
      setEvalResult(await api.bosnianEvaluate({ reference, hypothesis, normalization, fold_diacritics: fold }));
    } catch (err) {
      setEvalError(errorMessage(err));
    } finally {
      setEvaluating(false);
    }
  };

  // --- benchmark corpus builder
  const [rows, setRows] = useState<BenchRow[]>([newRow({ condition: "clean", id: "utt-01" })]);
  const [datasetName, setDatasetName] = useState("bosnian-mini-corpus");
  const [modelName, setModelName] = useState("whisper-tiny");
  const [benchBusy, setBenchBusy] = useState(false);
  const [benchError, setBenchError] = useState<string | null>(null);
  const [benchmark, setBenchmark] = useState<Benchmark | null>(null);
  const [benchNonce, setBenchNonce] = useState(0);
  const saved = useAsync(() => api.bosnianBenchmarks(), [benchNonce]);
  const [loadingSaved, setLoadingSaved] = useState<string | null>(null);

  const patchRow = (id: string, patch: Partial<BenchRow>) => setRows((list) => list.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  const runBenchmark = async () => {
    const usable = rows.filter((row) => row.reference.trim() !== "" || row.hypothesis.trim() !== "");
    if (usable.length === 0) {
      setBenchError("Add at least one segment with a reference and/or hypothesis before running the corpus benchmark.");
      return;
    }
    setBenchBusy(true);
    setBenchError(null);
    try {
      const result = await api.bosnianBenchmark({
        dataset_name: datasetName.trim() || "unnamed-dataset",
        model_name: modelName.trim() || "unnamed-model",
        normalization,
        fold_diacritics: fold,
        segments: usable.map((row) => ({
          id: row.id || undefined,
          reference: row.reference,
          hypothesis: row.hypothesis,
          condition: row.condition.trim() || undefined,
          accent: row.accent.trim() || undefined,
          duration_s: row.duration_s.trim() !== "" && Number.isFinite(Number(row.duration_s)) ? Number(row.duration_s) : undefined,
        })),
      });
      setBenchmark(result);
      setBenchNonce((value) => value + 1);
      toast("success", "Corpus benchmark saved. WER " + formatPercent(result.metrics.corpus.wer_percent, 2) + ", CER " + formatPercent(result.metrics.corpus.cer_percent, 2) + " pooled over " + result.metrics.corpus.segments + " segment(s).");
    } catch (err) {
      const message = errorMessage(err);
      setBenchError(message);
      toast("error", "Benchmark failed: " + message);
    } finally {
      setBenchBusy(false);
    }
  };

  const openSaved = async (id: string) => {
    setLoadingSaved(id);
    setBenchError(null);
    try {
      setBenchmark(await api.bosnianBenchmarkDetail(id));
    } catch (err) {
      setBenchError(errorMessage(err));
    } finally {
      setLoadingSaved(null);
    }
  };

  const diacriticNote = (evalResult ?? null)?.diacritic_sensitivity;

  return (
    <div className="stack">
      <Notice tone="warn" title="WER and CER are measurements against a human reference — not model confidence">
        They require a reference transcript written or verified by a person. Without a reference you can still normalise text, but no accuracy number is produced. The micro-corpus bundled with the project is for tool verification only and is not representative of Bosnian speech in general.
      </Notice>

      <Card title="Quick evaluation" icon={<BookOpenCheck size={16} />} subtitle="Compare one reference/hypothesis pair with explicit normalisation.">
        <div className="grid-2 grid-eval">
          <div className="field">
            <label className="field-label" htmlFor="bos-ref">Reference (human transcript)</label>
            <textarea id="bos-ref" className="input textarea" rows={5} value={reference} onChange={(event) => setReference(event.target.value)} placeholder="npr. Čuo sam šum rijeke i pjesmu ptica." lang="bs" spellCheck={false} />
            <p className="field-hint">{reference.trim().split(/\s+/).filter(Boolean).length} words · {reference.length} characters</p>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="bos-hyp">Hypothesis (model transcript)</label>
            <textarea id="bos-hyp" className="input textarea" rows={5} value={hypothesis} onChange={(event) => setHypothesis(event.target.value)} placeholder="Transcript from Speech Lab → Transcribe, or paste one here." lang="bs" spellCheck={false} />
            <p className="field-hint">{hypothesis.trim().split(/\s+/).filter(Boolean).length} words · {hypothesis.length} characters</p>
          </div>
        </div>
        <div className="param-grid" style={{ marginTop: 8 }}>
          <div className="field">
            <label className="field-label" htmlFor="bos-norm">Normalisation</label>
            <select id="bos-norm" className="input select" value={normalization} onChange={(event) => setNormalization(event.target.value as "standard" | "none")}>
              <option value="standard">Standard (recommended): lowercase, punctuation → space, whitespace collapsed, diacritics kept</option>
              <option value="none">None: compare raw strings as typed</option>
            </select>
            <p className="field-hint">Standard normalisation removes casing and punctuation differences so only wording is scored.</p>
          </div>
          <div className="field">
            <Toggle checked={fold} onChange={setFold} label="Fold diacritics (č/ć→c, đ→dj, š→s, ž→z)" hint="Sensitivity analysis only: shows how much error is purely diacritic. Off keeps č, ć, đ, š, ž distinct, which is correct for Bosnian." />
          </div>
        </div>
        <div className="btn-row wrap" style={{ marginTop: 10 }}>
          <Button variant="primary" icon={<Wand2 size={15} />} busy={evaluating} disabled={evaluating} onClick={() => void evaluate()}>Evaluate WER / CER</Button>
          <Button size="sm" variant="ghost" disabled={!latestRun} onClick={() => { if (latestRun) { setHypothesis(latestRun.text); setEvalResult(null); } }}>Use last transcript as hypothesis</Button>
          <Button size="sm" variant="ghost" onClick={() => { setReference(""); setHypothesis(""); setEvalResult(null); setEvalError(null); }}>Clear</Button>
        </div>
        {evalError && <InlineError message={evalError} onDismiss={() => setEvalError(null)} />}

        {evalResult && (
          <div className="eval-result">
            <div className="stat-grid stat-grid-4">
              <Stat label="WER" value={formatPercent(evalResult.wer.percent, 2)} sub={evalResult.wer.edits + " word edits / " + evalResult.wer.reference_units + " reference words"} tone={evalResult.wer.percent <= 10 ? "good" : evalResult.wer.percent >= 40 ? "bad" : undefined} />
              <Stat label="CER" value={formatPercent(evalResult.cer.percent, 2)} sub={evalResult.cer.edits + " char edits / " + evalResult.cer.reference_units + " reference chars"} tone={evalResult.cer.percent <= 5 ? "good" : evalResult.cer.percent >= 25 ? "bad" : undefined} />
              <Stat label="Word edits" value={"S " + evalResult.wer.substitutions + " · D " + evalResult.wer.deletions + " · I " + evalResult.wer.insertions} sub="substitutions · deletions · insertions" />
              <Stat label="Char edits" value={"S " + evalResult.cer.substitutions + " · D " + evalResult.cer.deletions + " · I " + evalResult.cer.insertions} sub={"hypothesis has " + evalResult.wer.hypothesis_units + " words"} />
            </div>
            {evalResult.wer.reference_empty && <Notice tone="warn" title="Reference is empty">With no reference words, WER is defined as 0 when the hypothesis is also empty and 1 otherwise (reported as 100%). Add a human reference for a meaningful score.</Notice>}
            {diacriticNote && (
              <p className="inline-note">
                <strong>Diacritic sensitivity: </strong>{diacriticNote.note}
                {diacriticNote.wer_percent !== null && diacriticNote.cer_percent !== null && <> — with diacritics folded, WER would be {formatPercent(diacriticNote.wer_percent, 2)} and CER {formatPercent(diacriticNote.cer_percent, 2)}.</>}
              </p>
            )}
            {evalResult.reference_normalized !== undefined && (
              <div className="norm-compare">
                <div><span className="field-label">Reference (normalised)</span><p className="mono small">{evalResult.reference_normalized || <span className="dim">(empty)</span>}</p></div>
                <div><span className="field-label">Hypothesis (normalised)</span><p className="mono small">{evalResult.hypothesis_normalized || <span className="dim">(empty)</span>}</p></div>
              </div>
            )}
            {evalResult.wer.operations && evalResult.wer.operations.items.length > 0 && (
              <div>
                <span className="field-label">Word alignment</span>
                <OpChips items={evalResult.wer.operations.items} total={evalResult.wer.operations.total} truncated={evalResult.wer.operations.truncated} />
                <p className="inline-note"><span className="chip op-chip op-equal"><b>E</b></span> equal · <span className="chip op-chip op-replace"><b>S</b></span> substitution · <span className="chip op-chip op-delete"><b>D</b></span> deletion (in reference only) · <span className="chip op-chip op-insert"><b>I</b></span> insertion (in hypothesis only).</p>
              </div>
            )}
            {evalResult.wer.reference_units === 0 && evalResult.cer.operations && (
              <p className="inline-note dim">No reference words were available for word alignment; character edits are counted in CER ({evalResult.cer.edits} over {evalResult.cer.reference_units} characters).</p>
            )}
          </div>
        )}
      </Card>

      <Card
        title="Corpus benchmark builder"
        icon={<ClipboardList size={16} />}
        subtitle="Score several utterances together. Corpus WER/CER pool edits and reference units across segments, so longer utterances carry proportionally more weight."
        actions={<Badge tone="neutral">{rows.length} segment{rows.length === 1 ? "" : "s"}</Badge>}
      >
        <div className="param-grid">
          <div className="field">
            <label className="field-label" htmlFor="bench-dataset">Dataset / corpus name</label>
            <input id="bench-dataset" className="input" value={datasetName} onChange={(event) => setDatasetName(event.target.value)} maxLength={120} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="bench-model">System / model name</label>
            <input id="bench-model" className="input" value={modelName} onChange={(event) => setModelName(event.target.value)} maxLength={120} />
          </div>
        </div>
        <p className="inline-note">The normalisation settings above (currently <strong>{normalization === "standard" ? "standard" : "none"}</strong>, diacritics <strong>{fold ? "folded" : "preserved"}</strong>) are applied to every segment of the corpus.</p>

        <div className="bench-rows">
          {rows.map((row, index) => (
            <div key={row.id} className="bench-row">
              <div className="bench-row-head">
                <span className="chain-index">{index + 1}</span>
                <input className="input input-sm mono" value={row.id} onChange={(event) => patchRow(row.id, { id: event.target.value })} placeholder="utterance id" aria-label={"Segment " + (index + 1) + " id"} style={{ maxWidth: 130 }} />
                <input className="input input-sm" value={row.condition} onChange={(event) => patchRow(row.id, { condition: event.target.value })} placeholder="condition (clean, noisy, …)" aria-label={"Segment " + (index + 1) + " condition"} style={{ maxWidth: 200 }} />
                <input className="input input-sm" value={row.accent} onChange={(event) => patchRow(row.id, { accent: event.target.value })} placeholder="accent / speaker (optional)" aria-label={"Segment " + (index + 1) + " accent"} style={{ maxWidth: 200 }} />
                <input className="input input-sm mono" value={row.duration_s} onChange={(event) => patchRow(row.id, { duration_s: event.target.value })} placeholder="duration s" aria-label={"Segment " + (index + 1) + " duration"} style={{ maxWidth: 110 }} />
                <button type="button" className="icon-btn icon-btn-danger" onClick={() => setRows((list) => list.filter((item) => item.id !== row.id))} disabled={rows.length === 1} title="Remove segment" aria-label={"Remove segment " + (index + 1)}><Trash2 size={14} /></button>
              </div>
              <div className="bench-row-text">
                <textarea className="input textarea textarea-sm" rows={2} value={row.reference} onChange={(event) => patchRow(row.id, { reference: event.target.value })} placeholder="Reference (human transcript)" aria-label={"Segment " + (index + 1) + " reference"} lang="bs" spellCheck={false} />
                <textarea className="input textarea textarea-sm" rows={2} value={row.hypothesis} onChange={(event) => patchRow(row.id, { hypothesis: event.target.value })} placeholder="Hypothesis (system transcript)" aria-label={"Segment " + (index + 1) + " hypothesis"} lang="bs" spellCheck={false} />
              </div>
            </div>
          ))}
        </div>

        <div className="btn-row wrap" style={{ marginTop: 12 }}>
          <Button size="sm" icon={<Plus size={14} />} onClick={() => setRows((list) => [...list, newRow({ condition: "clean" })])}>Add segment</Button>
          <Button size="sm" variant="ghost" disabled={!reference.trim() && !hypothesis.trim()} onClick={() => setRows((list) => [...list, newRow({ condition: "clean", reference, hypothesis })])}>Add current quick-evaluation pair</Button>
          <Button size="sm" variant="ghost" icon={<Mic size={13} />} disabled={!latestRun} onClick={() => setRows((list) => [...list, newRow({ condition: "transcribed", hypothesis: latestRun?.text ?? "", accent: latestRun?.model ?? "", duration_s: latestRun ? String(latestRun.duration) : "" })])}>Add a segment with last transcript as hypothesis</Button>
        </div>
        <div className="run-bar">
          <Button variant="primary" icon={<Save size={15} />} busy={benchBusy} disabled={benchBusy} onClick={() => void runBenchmark()}>{benchBusy ? "Scoring corpus…" : "Run and save benchmark"}</Button>
          <span className="dim small">Saved benchmarks live in the local database and can be reopened below.</span>
        </div>
        {benchError && <InlineError message={benchError} onDismiss={() => setBenchError(null)} />}
      </Card>

      {benchmark && <BenchmarkView benchmark={benchmark} />}

      <div className="grid-2">
        <Card title="Saved benchmarks" icon={<Save size={16} />} subtitle="Click a record to view its pooled metrics and per-segment detail." actions={<Badge tone="neutral">{saved.data?.count ?? 0} saved</Badge>}>
          {saved.error && <InlineError message={saved.error} />}
          {saved.loading && !saved.data && <Spinner label="Loading benchmarks…" />}
          {saved.data && saved.data.items.length === 0 && <p className="dim">No benchmarks saved yet. Build a corpus above and press “Run and save benchmark”.</p>}
          {saved.data && saved.data.items.length > 0 && (
            <ul className="item-list item-list-scroll">
              {saved.data.items.map((item) => (
                <li key={item.id}>
                  <button type="button" className={cx("item-row", benchmark?.id === item.id && "is-active")} disabled={loadingSaved === item.id} onClick={() => void openSaved(item.id)}>
                    <span className="item-main">
                      <strong>{item.dataset_name} · {item.model_name}</strong>
                      <span className="dim small">{item.metrics.corpus ? "WER " + formatPercent(item.metrics.corpus.wer_percent, 2) + " · CER " + formatPercent(item.metrics.corpus.cer_percent, 2) + " · " + item.metrics.corpus.segments + " segment(s)" : "corpus metrics unavailable"}</span>
                    </span>
                    <span className="mono dim small">{formatClock(item.created_at)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Rules SONORA applies" icon={<Languages size={16} />} subtitle="Shown from the backend so the documentation and the implementation cannot drift apart.">
          {rules.loading && !rules.data && <Spinner label="Loading rules…" />}
          {rules.data && (
            <dl className="kv-list">
              <KV label="Normalisation">
                <ul className="tight-list small">{rules.data.normalization.map((line, index) => <li key={index}>{line}</li>)}</ul>
              </KV>
              <KV label="WER">{rules.data.wer}</KV>
              <KV label="CER">{rules.data.cer}</KV>
              <KV label="Corpus">{rules.data.corpus}</KV>
              <KV label="Diacritics">{rules.data.diacritics}</KV>
              <KV label="Note">{rules.data.distinction}</KV>
            </dl>
          )}
        </Card>
      </div>
    </div>
  );
}

function BenchmarkView({ benchmark }: { benchmark: Benchmark }) {
  const corpus = benchmark.metrics.corpus;
  const conditions = Object.entries(benchmark.metrics.by_condition);
  return (
    <Card
      title={"Benchmark · " + benchmark.dataset_name}
      icon={<CheckCircle2 size={16} />}
      subtitle={"Model / system: " + benchmark.model_name + " · saved " + formatClock(benchmark.created_at) + " · id " + benchmark.id}
      actions={
        <div className="btn-row wrap">
          <Button size="sm" icon={<Download size={13} />} onClick={() => downloadText(safeFilename("sonora-benchmark-" + benchmark.id, ".json"), JSON.stringify(benchmark, null, 2), "application/json")}>Download JSON</Button>
          <Button size="sm" icon={<Link2 size={13} />} onClick={() => { void navigator.clipboard?.writeText(benchmark.id); }}>Copy id</Button>
        </div>
      }
    >
      <div className="stat-grid stat-grid-4">
        <Stat label="Corpus WER" value={formatPercent(corpus.wer_percent, 2)} sub={corpus.word_edits + " edits / " + corpus.word_reference_units + " reference words"} tone={corpus.wer_percent <= 10 ? "good" : corpus.wer_percent >= 40 ? "bad" : undefined} />
        <Stat label="Corpus CER" value={formatPercent(corpus.cer_percent, 2)} sub={corpus.char_edits + " edits / " + corpus.char_reference_units + " reference chars"} tone={corpus.cer_percent <= 5 ? "good" : corpus.cer_percent >= 25 ? "bad" : undefined} />
        <Stat label="Word errors" value={"S " + corpus.word_substitutions + " · D " + corpus.word_deletions + " · I " + corpus.word_insertions} sub="substitutions · deletions · insertions" />
        <Stat label="Segments" value={String(corpus.segments)} sub={benchmark.metrics.reference_type ?? "human references"} />
      </div>
      <p className="inline-note">Normalisation: <strong>{benchmark.metrics.normalization.standard ? "standard" : "none"}</strong>, diacritics <strong>{benchmark.metrics.normalization.fold_diacritics ? "folded" : "preserved"}</strong>. {benchmark.details.interpretation ?? ""}</p>

      {conditions.length > 1 && (
        <>
          <h3 className="subhead">By condition</h3>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Condition</th><th>Segments</th><th>Audio duration</th><th>WER</th><th>CER</th><th>Word edits / ref words</th></tr></thead>
              <tbody>
                {conditions.map(([name, item]) => (
                  <tr key={name}>
                    <td><Badge tone="info">{name}</Badge></td>
                    <td className="mono">{item.segments}</td>
                    <td className="mono">{formatSeconds(item.total_duration_s, 2)}</td>
                    <td className="mono">{formatPercent(item.wer_percent, 2)}</td>
                    <td className="mono">{formatPercent(item.cer_percent, 2)}</td>
                    <td className="mono">{item.word_edits} / {item.word_reference_units}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h3 className="subhead">Per-segment detail</h3>
      <div className="bench-detail-list">
        {benchmark.details.segments.map((segment: BenchmarkSegmentDetail, index: number) => (
          <div key={segment.id ?? index} className="bench-detail">
            <div className="bench-detail-head">
              <strong>{segment.id ?? "segment " + (index + 1)}</strong>
              {segment.condition && <Badge tone="info">{segment.condition}</Badge>}
              {segment.accent && <Badge tone="neutral">{segment.accent}</Badge>}
              {segment.duration_s !== null && segment.duration_s !== undefined && <Badge tone="neutral">{formatSeconds(segment.duration_s, 2)}</Badge>}
              <span className="mono small">WER {formatPercent(segment.wer_percent, 2)} ({segment.word_edits}/{segment.word_reference_units}) · CER {formatPercent(segment.cer_percent, 2)} ({segment.char_edits}/{segment.char_reference_units})</span>
            </div>
            <div className="norm-compare">
              <div><span className="field-label">Reference (normalised)</span><p className="mono small">{segment.reference_normalized || <span className="dim">(empty)</span>}</p></div>
              <div><span className="field-label">Hypothesis (normalised)</span><p className="mono small">{segment.hypothesis_normalized || <span className="dim">(empty)</span>}</p></div>
            </div>
            {segment.error_operations.length > 0 && <OpChips items={segment.error_operations} truncated={segment.error_operations_truncated} />}
            {segment.diacritic_sensitivity?.note && <p className="inline-note small">{segment.diacritic_sensitivity.note}{segment.diacritic_sensitivity.wer_percent !== null ? " (folded WER " + formatPercent(segment.diacritic_sensitivity.wer_percent, 2) + ", CER " + formatPercent(segment.diacritic_sensitivity.cer_percent, 2) + ")" : ""}</p>}
          </div>
        ))}
      </div>
      <p className="dim small">Raw counts are shown alongside percentages so every figure can be recomputed. Pooled percentages are never averages of per-segment percentages. Reference type recorded by the backend: <span className="mono">{benchmark.metrics.reference_type ?? "unspecified"}</span>.</p>
    </Card>
  );
}
