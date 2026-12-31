import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Copy, Filter, FlaskConical, Play, Plus, SlidersHorizontal, X } from "lucide-react";
import { api, assetFileUrl, errorMessage } from "../api/client";
import type { FilterSpec, ProcessResponse } from "../api/types";
import { LineChart } from "../components/charts";
import { AssetLine, NoAsset, PageHeader } from "../components/page";
import { DEFAULT_FILTER_SPEC, FilterFields, NodeParamsFields, OP_META, PROCESS_OPS, defaultParams } from "../components/processParams";
import { Badge, Button, Card, InlineError, KV, Notice, Spinner } from "../components/ui";
import { formatClock, formatDbfs, formatHz, formatNumber, formatSeconds } from "../lib/format";
import { useAsync, useDebounced } from "../lib/hooks";
import { useApp } from "../state/AppContext";

interface ChainOp {
  id: string;
  op: string;
  params: Record<string, unknown>;
}

let seq = 0;
function nextId(): string {
  seq += 1;
  return "op" + Date.now().toString(36) + seq;
}

function freshOp(type: string): ChainOp {
  return { id: nextId(), op: type, params: defaultParams(type) };
}

function summarize(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

export function Filters() {
  const { selected, registerAsset, refreshAssets, refreshDetail, selectAsset, navigate, noiseRegion, toast } = useApp();
  const assetId = selected?.id ?? null;
  const sampleRate = selected?.sample_rate;

  // ------------------------------------------------------------------ design & response
  const [spec, setSpec] = useState<FilterSpec>({ ...DEFAULT_FILTER_SPEC });
  const debouncedSpec = useDebounced(spec, 300);
  const preview = useAsync(
    () => api.filterResponse(assetId!, debouncedSpec, 360),
    [assetId, JSON.stringify(debouncedSpec)],
    !!assetId,
  );
  const designError = useMemo(() => {
    if (!preview.error) return null;
    return preview.error;
  }, [preview.error]);

  // ------------------------------------------------------------------ processing chain
  const [chain, setChain] = useState<ChainOp[]>(() => [freshOp("filter")]);
  const [newOp, setNewOp] = useState("gain");
  const [sourceName, setSourceName] = useState("");
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [result, setResult] = useState<ProcessResponse | null>(null);

  useEffect(() => {
    setResult(null);
    setRunError(null);
  }, [assetId]);

  const addStep = () => {
    setChain((list) => [...list, freshOp(newOp)]);
  };
  const updateStep = (id: string, params: Record<string, unknown>) => setChain((list) => list.map((step) => (step.id === id ? { ...step, params } : step)));
  const removeStep = (id: string) => setChain((list) => list.filter((step) => step.id !== id));
  const duplicateStep = (id: string) => setChain((list) => {
    const index = list.findIndex((step) => step.id === id);
    if (index < 0) return list;
    const copy: ChainOp = { id: nextId(), op: list[index].op, params: { ...list[index].params } };
    return [...list.slice(0, index + 1), copy, ...list.slice(index + 1)];
  });
  const moveStep = (id: string, direction: -1 | 1) => setChain((list) => {
    const index = list.findIndex((step) => step.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= list.length) return list;
    const copy = [...list];
    [copy[index], copy[target]] = [copy[target], copy[index]];
    return copy;
  });

  const runChain = async () => {
    if (!selected) return;
    if (chain.length === 0) {
      setRunError("Add at least one processing step before applying the chain.");
      return;
    }
    setRunning(true);
    setRunError(null);
    try {
      const response = await api.process(
        selected.id,
        chain.map((step) => ({ op: step.op, params: step.params })),
        sourceName.trim() || selected.name + " · chain",
      );
      setResult(response);
      registerAsset(response.asset);
      await refreshAssets();
      await refreshDetail();
      toast("success", "Chain applied (" + response.steps.length + " steps). Result saved as a new 24-bit WAV; source untouched.");
    } catch (error) {
      const message = errorMessage(error);
      setRunError(message);
      toast("error", "Processing failed: " + message);
    } finally {
      setRunning(false);
    }
  };

  const storedNoise = noiseRegion && noiseRegion.assetId === assetId ? { start: noiseRegion.start, end: noiseRegion.end } : null;

  return (
    <div className="page-inner">
      <PageHeader title="Filters & Processing" subtitle="Design a filter, inspect its real frequency response, then apply it alone or as part of a deterministic processing chain." actions={selected ? <AssetLine /> : undefined} />
      {!selected ? (
        <NoAsset message="Import or select a recording to design filters and process it." />
      ) : (
        <>
          <div className="grid-2 grid-filters">
            <Card title="Filter designer" icon={<SlidersHorizontal size={16} />} subtitle="Parameters below describe the filter; the response curve is computed by the backend for the selected recording's sample rate.">
              <FilterFields spec={spec} onChange={setSpec} sampleRate={sampleRate} />
              <div className="btn-row wrap" style={{ marginTop: 12 }}>
                <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setChain((list) => [...list, { id: nextId(), op: "filter", params: { ...spec } }])}>
                  Add this filter to the chain
                </Button>
                <button type="button" className="link-btn" onClick={() => setSpec({ ...DEFAULT_FILTER_SPEC })}>Reset designer</button>
              </div>
            </Card>

            <Card
              title="Frequency response"
              icon={<Filter size={16} />}
              subtitle={preview.data ? (preview.data.spec.family === "iir" ? "IIR Butterworth" : "FIR windowed sinc (" + preview.data.spec.window + ")") + " · " + preview.data.spec.type : "Magnitude response preview"}
              actions={preview.loading ? <Spinner /> : preview.data ? <Badge tone="good">computed</Badge> : undefined}
            >
              {designError && <InlineError message={designError} />}
              {preview.loading && !preview.data && <Spinner label="Computing filter response…" />}
              {preview.data && (
                <>
                  <LineChart
                    series={[{
                      name: "Magnitude (dB)",
                      color: "#4cc9f0",
                      fill: true,
                      points: preview.data.freqs.map((freq, index) => [freq, preview.data!.magnitude_db[index]] as [number, number]),
                    }]}
                    xLog
                    xFormat={formatHz}
                    xLabel="Frequency (Hz, log scale)"
                    yLabel="Magnitude (dB)"
                    yFormat={(value) => formatNumber(value, 1)}
                    height={260}
                    ariaLabel="Filter magnitude response in decibels over a logarithmic frequency axis"
                  />
                  <dl className="kv-list kv-2col" style={{ marginTop: 8 }}>
                    <KV label="Family">{preview.data.spec.family.toUpperCase()}</KV>
                    <KV label="Effective order / taps">{preview.data.spec.family === "iir" ? "order " + preview.data.spec.order + (preview.data.spec.zero_phase ? " (forward–backward = 2× slope)" : "") : (preview.data.spec.numtaps ?? "—") + " taps"}</KV>
                    <KV label="Cutoff">{typeof preview.data.spec.cutoff === "number" ? formatHz(preview.data.spec.cutoff) : (preview.data.spec.cutoff as number[]).map((value) => formatHz(value)).join(" – ")}</KV>
                    <KV label="Coefficients">{preview.data.coefficients.sos ? preview.data.coefficients.sos.length + " second-order sections" : preview.data.coefficients.b ? preview.data.coefficients.b.length + " b taps" : "—"}</KV>
                  </dl>
                  {spec.zero_phase && (
                    <p className="inline-note">Zero-phase is on: the response shown is |H(f)|² in dB with zero phase — the effective response of forward–backward filtering, which doubles the dB magnitude of the single pass.</p>
                  )}
                </>
              )}
              {!preview.loading && !preview.data && !designError && <p className="dim">Adjust the filter parameters to compute a response.</p>}
            </Card>
          </div>

          <Card
            title={"Processing chain (" + chain.length + ")"}
            icon={<FlaskConical size={16} />}
            subtitle="Steps run in order on an in-memory float buffer. Analysis steps report results in the run log; export writes a new file."
            actions={
              <div className="btn-row">
                <select className="input select select-sm" value={newOp} onChange={(event) => setNewOp(event.target.value)} aria-label="Step type to add">
                  {PROCESS_OPS.map((op) => <option key={op.type} value={op.type}>{op.label}</option>)}
                </select>
                <Button size="sm" icon={<Plus size={14} />} onClick={addStep}>Add step</Button>
                <Button size="sm" variant="subtle" onClick={() => setChain([])} disabled={chain.length === 0}>Clear</Button>
              </div>
            }
          >
            {chain.length === 0 ? (
              <div className="empty-inline">
                <p>The chain is empty. Add steps above, or add the filter you designed. A chain can contain any mix of transforms, analysis, classification and export; export is implied at the end if you omit it.</p>
                <div className="btn-row wrap">
                  <Button size="sm" onClick={() => setChain([freshOp("filter"), freshOp("normalize")])}>Start with Filter → Normalize</Button>
                  <Button size="sm" onClick={() => setChain([freshOp("filter"), freshOp("gain"), freshOp("normalize")])}>Start with Filter → Gain → Normalize</Button>
                </div>
              </div>
            ) : (
              <ol className="chain-list">
                {chain.map((step, index) => {
                  const meta = OP_META[step.op];
                  return (
                    <li key={step.id} className="chain-step">
                      <div className="chain-step-head">
                        <span className="chain-index">{index + 1}</span>
                        <div className="chain-step-title">
                          <strong>{meta?.label ?? step.op}</strong>
                          <span className="dim small">{meta?.description}</span>
                        </div>
                        <Badge tone={meta?.kind === "transform" ? "accent" : "info"}>{meta?.kind ?? "step"}</Badge>
                        <div className="chain-step-tools">
                          <button type="button" className="icon-btn" title="Move up" aria-label="Move step up" disabled={index === 0} onClick={() => moveStep(step.id, -1)}><ArrowUp size={14} /></button>
                          <button type="button" className="icon-btn" title="Move down" aria-label="Move step down" disabled={index === chain.length - 1} onClick={() => moveStep(step.id, 1)}><ArrowDown size={14} /></button>
                          <button type="button" className="icon-btn" title="Duplicate step" aria-label="Duplicate step" onClick={() => duplicateStep(step.id)}><Copy size={14} /></button>
                          <button type="button" className="icon-btn icon-btn-danger" title="Remove step" aria-label="Remove step" onClick={() => removeStep(step.id)}><X size={15} /></button>
                        </div>
                      </div>
                      <NodeParamsFields
                        type={step.op}
                        params={step.params}
                        onChange={(params) => updateStep(step.id, params)}
                        sampleRate={sampleRate}
                        noiseRegion={storedNoise}
                      />
                    </li>
                  );
                })}
              </ol>
            )}

            <div className="run-bar">
              <label className="run-name">
                <span className="field-label">Output name (optional)</span>
                <input className="input" type="text" value={sourceName} onChange={(event) => setSourceName(event.target.value)} placeholder={selected.name + " · chain"} maxLength={120} />
              </label>
              <Button variant="primary" icon={<Play size={15} />} busy={running} disabled={chain.length === 0} onClick={() => void runChain()}>
                {running ? "Applying chain…" : "Apply chain"}
              </Button>
            </div>
            {runError && <InlineError message={runError} onDismiss={() => setRunError(null)} />}
            <p className="inline-note">Processing always reads the selected source file and writes a new 24-bit PCM WAV under <span className="mono">data/derived</span>. Re-running never modifies or deletes earlier outputs.</p>
          </Card>

          {result && (
            <Card
              title={"Result: " + result.asset.name}
              icon={<FlaskConical size={16} />}
              subtitle={result.note}
              actions={
                <div className="btn-row wrap">
                  <Button size="sm" variant="primary" onClick={() => selectAsset(result.asset.id)}>Open result in Workspace</Button>
                  <a className="btn btn-ghost btn-sm" href={assetFileUrl(result.asset.id, true)} download>Download WAV</a>
                </div>
              }
            >
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>#</th><th>Step</th><th>Status</th><th>Input rate</th><th>Output rate</th><th>Channels</th><th>Duration</th><th>Peak</th><th>RMS</th></tr></thead>
                  <tbody>
                    {result.steps.map((step) => (
                      <tr key={step.index}>
                        <td className="mono">{step.index + 1}</td>
                        <td><strong>{OP_META[step.op]?.label ?? step.op}</strong><div className="dim small mono">{Object.entries(step.params).map(([key, value]) => key + "=" + summarize(value)).join(" · ")}</div></td>
                        <td>{step.ok ? <Badge tone="good">ok</Badge> : <Badge tone="bad">error</Badge>}</td>
                        <td className="mono">{step.input_sample_rate.toLocaleString()} Hz</td>
                        <td className="mono">{step.sample_rate.toLocaleString()} Hz</td>
                        <td className="mono">{step.channels}</td>
                        <td className="mono">{formatSeconds(step.duration, 3)}</td>
                        <td className="mono">{formatDbfs(step.peak_dbfs)}</td>
                        <td className="mono">{formatDbfs(step.rms_dbfs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <h3 className="subhead">Before / after comparison</h3>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Measure</th><th>Original</th><th>Processed</th><th>Change</th></tr></thead>
                  <tbody>
                    <tr><td>Duration</td><td className="mono">{formatSeconds(result.comparison.original.duration, 3)}</td><td className="mono">{formatSeconds(result.comparison.processed.duration, 3)}</td><td className="mono">{formatSeconds(result.comparison.delta.duration_s ?? result.comparison.processed.duration - result.comparison.original.duration, 3)}</td></tr>
                    <tr><td>Peak</td><td className="mono">{formatDbfs(result.comparison.original.peak_dbfs)}</td><td className="mono">{formatDbfs(result.comparison.processed.peak_dbfs)}</td><td className="mono">{formatNumber(result.comparison.processed.peak_dbfs - result.comparison.original.peak_dbfs, 2)} dB</td></tr>
                    <tr><td>RMS</td><td className="mono">{formatDbfs(result.comparison.original.rms_dbfs)}</td><td className="mono">{formatDbfs(result.comparison.processed.rms_dbfs)}</td><td className="mono">{formatNumber(result.comparison.processed.rms_dbfs - result.comparison.original.rms_dbfs, 2)} dB</td></tr>
                    <tr><td>Sample rate</td><td className="mono">{result.comparison.original.sample_rate.toLocaleString()} Hz</td><td className="mono">{result.comparison.processed.sample_rate.toLocaleString()} Hz</td><td className="mono">{result.comparison.delta.sample_rate ?? "—"}</td></tr>
                    <tr><td>Channels</td><td className="mono">{result.comparison.original.channels}</td><td className="mono">{result.comparison.processed.channels}</td><td className="mono">{result.comparison.delta.channels ?? "—"}</td></tr>
                    <tr><td>Samples</td><td className="mono">{result.comparison.original.num_samples.toLocaleString()}</td><td className="mono">{result.comparison.processed.num_samples.toLocaleString()}</td><td className="mono">{(result.comparison.processed.num_samples - result.comparison.original.num_samples).toLocaleString()}</td></tr>
                  </tbody>
                </table>
              </div>
              <div className="meta-row" style={{ marginTop: 12 }}>
                <Badge tone="good">{result.asset.encoding || "PCM"} · {result.asset.bit_depth ?? 24}-bit</Badge>
                <Badge tone="neutral">{formatNumber(result.asset.size_bytes / 1048576, 2)} MB</Badge>
                <Badge tone="neutral">created {formatClock(result.asset.created_at)}</Badge>
                <button type="button" className="link-btn" onClick={() => navigate("workspace")}>Open Workspace tools</button>
              </div>
            </Card>
          )}

          <Notice tone="info" title="What these operations do — and don't">
            <ul className="tight-list">
              <li><strong>Filter</strong> uses SciPy's Butterworth SOS sections (IIR) or a windowed-sinc FIR kernel. Zero-phase applies the filter forward and backward, doubling the dB response and cancelling phase shift.</li>
              <li><strong>Resample</strong> uses polyphase band-limited resampling; content above the new Nyquist frequency is removed, not aliased.</li>
              <li><strong>Noise reduce</strong> is an experimental spectral gate built from the chosen noise-only region. It can dull quiet detail and add “musical noise”. Listen before relying on it.</li>
              <li><strong>Gain</strong> and <strong>Normalize</strong> do not restore clipped peaks or remove distortion; they only change level.</li>
            </ul>
          </Notice>
        </>
      )}
    </div>
  );
}
