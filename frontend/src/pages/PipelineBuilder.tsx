import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Copy, Download, FilePlus2, GitBranch, ListChecks, Play, Plus, Save, Trash2, X } from "lucide-react";
import { api, assetFileUrl, errorMessage } from "../api/client";
import type { PipelineNode, PipelineRunResult } from "../api/types";
import { AssetLine, PageHeader } from "../components/page";
import { NodeParamsFields, OP_META, PROCESS_OPS, defaultParams } from "../components/processParams";
import { Badge, Button, Card, InlineError, Notice, Spinner, cx } from "../components/ui";
import { formatBytes, formatClock, formatDbfs, formatNumber, formatSeconds } from "../lib/format";
import { useAsync } from "../lib/hooks";
import { openJobCenter } from "../lib/jobs";
import { useApp } from "../state/AppContext";

let nodeSeq = 0;
function newNode(type: string, params?: Record<string, unknown>): PipelineNode {
  nodeSeq += 1;
  return { id: "n" + nodeSeq, type, params: params ? { ...params } : defaultParams(type) };
}

function starterNodes(): PipelineNode[] {
  return [newNode("filter"), newNode("normalize"), newNode("export")];
}

function summarize(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function paramsLine(params: Record<string, unknown>): string {
  const entries = Object.entries(params).filter(([, value]) => value !== null && value !== undefined && value !== "");
  return entries.length ? entries.map(([key, value]) => key + "=" + summarize(value)).join(" · ") : "default settings";
}

export function PipelineBuilder() {
  const { selected, registerAsset, refreshAssets, selectAsset, navigate, noiseRegion, toast } = useApp();
  const [nonce, setNonce] = useState(0);
  const saved = useAsync(() => api.pipelines(), [nonce]);
  const [runsNonce, setRunsNonce] = useState(0);
  const runs = useAsync(() => api.pipelineRuns(), [runsNonce]);

  const [pipelineId, setPipelineId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [nodes, setNodes] = useState<PipelineNode[]>(() => starterNodes());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [result, setResult] = useState<PipelineRunResult | null>(null);

  const storedNoise = selected && noiseRegion && noiseRegion.assetId === selected.id ? { start: noiseRegion.start, end: noiseRegion.end } : null;

  const addNode = (type: string) => setNodes((list) => [...list, newNode(type)]);
  const patchNode = (id: string, patch: Partial<PipelineNode>) => setNodes((list) => list.map((node) => (node.id === id ? { ...node, ...patch } : node)));
  const changeType = (id: string, type: string) => setNodes((list) => list.map((node) => (node.id === id ? { ...node, type, params: defaultParams(type) } : node)));
  const removeNode = (id: string) => setNodes((list) => list.filter((node) => node.id !== id));
  const duplicateNode = (id: string) => setNodes((list) => {
    const index = list.findIndex((node) => node.id === id);
    if (index < 0) return list;
    const copy: PipelineNode = { id: newNode(nodeType(list[index])).id, type: list[index].type, params: { ...list[index].params }, ...(list[index].label ? { label: list[index].label } : {}) };
    return [...list.slice(0, index + 1), copy, ...list.slice(index + 1)];
  });
  const moveNode = (id: string, direction: -1 | 1) => setNodes((list) => {
    const index = list.findIndex((node) => node.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= list.length) return list;
    const copy = [...list];
    [copy[index], copy[target]] = [copy[target], copy[index]];
    return copy;
  });

  const resetEditor = (keepNodes = false) => {
    setPipelineId(null);
    setName("");
    setDescription("");
    if (!keepNodes) setNodes(starterNodes());
    setSaveError(null);
    setRunError(null);
    setResult(null);
  };

  const loadPipeline = (id: string) => {
    const pipeline = saved.data?.items.find((item) => item.id === id);
    if (!pipeline) return;
    setPipelineId(pipeline.id);
    setName(pipeline.name);
    setDescription(pipeline.description);
    // Clone definitions so editing the editor never mutates cached objects.
    setNodes((pipeline.definition.nodes ?? []).map((node) => ({ id: node.id || newNode(node.type).id, type: node.type, params: { ...node.params }, ...(node.label ? { label: node.label } : {}) })));
    setSaveError(null);
    setRunError(null);
    setResult(null);
    toast("info", "Loaded saved pipeline '" + pipeline.name + "'. Editing here does not change the saved copy until you press Save changes.");
  };

  const save = async () => {
    if (!name.trim()) {
      setSaveError("Give the pipeline a name before saving.");
      return;
    }
    if (nodes.length === 0) {
      setSaveError("Add at least one node before saving.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    const definition = { version: 1, nodes: nodes.map((node) => ({ id: node.id, type: node.type, params: node.params, ...(node.label ? { label: node.label } : {}) })) };
    try {
      const response = pipelineId
        ? await api.updatePipeline(pipelineId, { name: name.trim(), description, definition })
        : await api.createPipeline({ name: name.trim(), description, definition });
      setPipelineId(response.id);
      setNonce((value) => value + 1);
      toast("success", pipelineId ? "Pipeline changes saved." : "Pipeline saved as '" + response.name + "'.");
    } catch (err) {
      const message = errorMessage(err);
      setSaveError(message);
      toast("error", "Save failed: " + message);
    } finally {
      setSaving(false);
    }
  };

  const removeSaved = async (id: string, label: string) => {
    if (!window.confirm("Delete the saved pipeline '" + label + "'? Saved run history stays, but this definition cannot be recovered.")) return;
    try {
      await api.deletePipeline(id);
      if (pipelineId === id) resetEditor(true);
      setNonce((value) => value + 1);
      toast("success", "Deleted saved pipeline '" + label + "'.");
    } catch (err) {
      toast("error", "Delete failed: " + errorMessage(err));
    }
  };

  const run = async () => {
    if (!selected) return;
    if (nodes.length === 0) {
      setRunError("Add at least one node before running.");
      return;
    }
    setRunning(true);
    setRunError(null);
    try {
      const response = await api.runPipeline({
        asset_id: selected.id,
        name: name.trim() || "Ad-hoc pipeline",
        definition: { version: 1, nodes: nodes.map((node) => ({ id: node.id, type: node.type, params: node.params, ...(node.label ? { label: node.label } : {}) })) },
      });
      setResult(response);
      setRunsNonce((value) => value + 1);
      if (response.status === "completed") {
        if (response.output_asset) registerAsset(response.output_asset);
        await refreshAssets();
        toast("success", "Pipeline completed in " + response.logs.length + " step(s)" + (response.output_asset ? " and wrote '" + response.output_asset.name + "'." : " without writing a file."));
      } else {
        toast("error", "Pipeline failed: " + (response.error ?? "see the run log for details."));
      }
    } catch (err) {
      const message = errorMessage(err);
      setRunError(message);
      toast("error", "Pipeline run failed: " + message);
    } finally {
      setRunning(false);
    }
  };

  const runInBackground = async () => {
    if (!selected) return;
    if (nodes.length === 0) {
      setRunError("Add at least one node before running.");
      return;
    }
    setQueueing(true);
    setRunError(null);
    try {
      // The background job runs exactly the definition currently in the editor (saved or not), like "Run on selected recording".
      const job = await api.createJob({
        type: "pipeline",
        params: {
          asset_id: selected.id,
          name: name.trim() || "Ad-hoc pipeline",
          definition: { version: 1, nodes: nodes.map((node) => ({ id: node.id, type: node.type, params: node.params, ...(node.label ? { label: node.label } : {}) })) },
        },
      });
      toast("success", "Queued pipeline '" + (name.trim() || "Ad-hoc pipeline") + "' in the Job Center.");
      openJobCenter(job.id);
    } catch (err) {
      const message = errorMessage(err);
      setRunError(message);
      toast("error", "Could not queue pipeline: " + message);
    } finally {
      setQueueing(false);
    }
  };

  const stats = useMemo(() => ({ transforms: nodes.filter((node) => OP_META[node.type]?.kind === "transform").length, analysis: nodes.filter((node) => OP_META[node.type]?.kind === "analysis").length }), [nodes]);

  return (
    <div className="page-inner">
      <PageHeader title="Pipeline Builder" subtitle="Chain processing, analysis, classification and export nodes into a repeatable recipe. The engine runs the same definition headlessly through the API." actions={selected ? <AssetLine /> : undefined} />

      {!selected && (
        <Notice tone="info" title="No recording selected">
          You can build and save pipelines now. To run one, import or select a recording first (top bar or Workspace).
        </Notice>
      )}

      <div className="pipeline-layout">
        <div className="stack">
          <Card
            title={"Pipeline definition (" + nodes.length + " node" + (nodes.length === 1 ? "" : "s") + ")"}
            icon={<GitBranch size={16} />}
            subtitle={pipelineId ? "Editing saved pipeline " + pipelineId + " — press “Save changes” to persist edits." : "New unsaved pipeline. Transforms run in order on the working buffer; analysis nodes report without changing audio; Export writes the file."}
            actions={
              <div className="btn-row">
                <Button size="sm" icon={<FilePlus2 size={13} />} onClick={() => resetEditor()}>New pipeline</Button>
              </div>
            }
          >
            <div className="param-grid">
              <div className="field">
                <label className="field-label" htmlFor="pl-name">Pipeline name</label>
                <input id="pl-name" className="input" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Speech cleanup + utterance analysis" maxLength={120} />
              </div>
              <div className="field field-wide">
                <label className="field-label" htmlFor="pl-desc">Description (optional)</label>
                <input id="pl-desc" className="input" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What is this chain for?" maxLength={500} />
              </div>
            </div>

            <div className="palette">
              <span className="field-label">Add a node</span>
              <div className="palette-row">
                {PROCESS_OPS.map((op) => (
                  <button key={op.type} type="button" className={cx("palette-chip", op.kind === "analysis" && "is-analysis")} title={op.description} onClick={() => addNode(op.type)}>
                    <Plus size={12} aria-hidden />
                    {op.label}
                  </button>
                ))}
              </div>
              <p className="field-hint">Click a node type to append it to the end of the chain. Transforms (amber) change audio; analysis nodes (blue) only report.</p>
            </div>

            {nodes.length === 0 ? (
              <div className="empty-inline">
                <p>This pipeline has no nodes. Add nodes from the palette above, then save or run.</p>
              </div>
            ) : (
              <ol className="chain-list pipeline-nodes">
                {nodes.map((node, index) => {
                  const meta = OP_META[node.type];
                  return (
                    <li key={node.id} className={cx("chain-step", "pipeline-node", meta?.kind === "analysis" && "is-analysis")}>
                      <div className="chain-step-head">
                        <span className="chain-index">{index + 1}</span>
                        <select className="input select select-sm node-type-select" value={node.type} onChange={(event) => changeType(node.id, event.target.value)} aria-label={"Node " + (index + 1) + " type"}>
                          {PROCESS_OPS.map((op) => <option key={op.type} value={op.type}>{op.label}</option>)}
                        </select>
                        <input className="input input-sm node-label-input" value={node.label ?? ""} onChange={(event) => patchNode(node.id, { label: event.target.value || undefined })} placeholder={meta?.label ?? node.type} aria-label={"Node " + (index + 1) + " label"} maxLength={80} />
                        <Badge tone={meta?.kind === "transform" ? "accent" : "info"}>{meta?.kind ?? "step"}</Badge>
                        <div className="chain-step-tools">
                          <button type="button" className="icon-btn" title="Move up" aria-label={"Move node " + (index + 1) + " up"} disabled={index === 0} onClick={() => moveNode(node.id, -1)}><ArrowUp size={14} /></button>
                          <button type="button" className="icon-btn" title="Move down" aria-label={"Move node " + (index + 1) + " down"} disabled={index === nodes.length - 1} onClick={() => moveNode(node.id, 1)}><ArrowDown size={14} /></button>
                          <button type="button" className="icon-btn" title="Duplicate node" aria-label={"Duplicate node " + (index + 1)} onClick={() => duplicateNode(node.id)}><Copy size={14} /></button>
                          <button type="button" className="icon-btn icon-btn-danger" title="Remove node" aria-label={"Remove node " + (index + 1)} onClick={() => removeNode(node.id)}><X size={15} /></button>
                        </div>
                      </div>
                      <p className="dim small node-description">{meta?.description}</p>
                      <NodeParamsFields
                        type={node.type}
                        params={node.params}
                        onChange={(params) => patchNode(node.id, { params })}
                        sampleRate={selected?.sample_rate}
                        noiseRegion={storedNoise}
                        compact
                      />
                    </li>
                  );
                })}
              </ol>
            )}

            <div className="run-bar">
              <Button icon={<Save size={15} />} busy={saving} disabled={saving} onClick={() => void save()}>{pipelineId ? "Save changes" : "Save pipeline"}</Button>
              <Button variant="primary" icon={<Play size={15} />} busy={running} disabled={running || !selected || nodes.length === 0} onClick={() => void run()}>{running ? "Running pipeline…" : "Run on selected recording"}</Button>
              <Button icon={<ListChecks size={15} />} busy={queueing} disabled={running || queueing || !selected || nodes.length === 0} onClick={() => void runInBackground()}>{queueing ? "Queueing…" : "Run in background"}</Button>
              <span className="dim small">{stats.transforms} transform{stats.transforms === 1 ? "" : "s"} · {stats.analysis} analysis node{stats.analysis === 1 ? "" : "s"} · {selected ? "target: " + selected.name : "no target recording"}</span>
            </div>
            {saveError && <InlineError message={saveError} onDismiss={() => setSaveError(null)} />}
            {runError && <InlineError message={runError} onDismiss={() => setRunError(null)} />}
            <p className="inline-note">Runs use the definition currently in the editor, saved or not. “Run in background” queues the same definition on a worker and opens it in the Job Center, so you can navigate away while it executes. If you added a Classify (YAMNet) node, install YAMNet in Sound Classification first; an uninstalled model makes the run fail at that node with a clear message in the log.</p>
          </Card>

          {result && (
            <Card
              title={"Run " + result.id + " · " + result.status}
              icon={<ListChecks size={16} />}
              subtitle={"Definition with " + result.definition.nodes.length + " node(s) run on asset " + result.asset_id + " · " + formatClock(result.created_at)}
              actions={result.status === "completed" ? <Badge tone="good">completed</Badge> : <Badge tone="bad">failed</Badge>}
            >
              {result.status === "failed" && (
                <Notice tone="bad" title="The pipeline stopped at a failed node">
                  {result.error ?? "See the failing step below."} No output file was written for this run.
                </Notice>
              )}
              {result.output_asset && (
                <div className="output-banner">
                  <div>
                    <strong>{result.output_asset.name}</strong>
                    <div className="mono dim small">{result.output_asset.encoding || "PCM"} · {result.output_asset.bit_depth ?? 24}-bit · {result.output_asset.sample_rate.toLocaleString()} Hz · {result.output_asset.channels} ch · {formatSeconds(result.output_asset.duration, 3)} · {formatBytes(result.output_asset.size_bytes)}</div>
                  </div>
                  <div className="btn-row wrap">
                    <Button size="sm" variant="primary" onClick={() => selectAsset(result.output_asset!.id)}>Show output in Workspace</Button>
                    <a className="btn btn-ghost btn-sm" href={assetFileUrl(result.output_asset.id, true)} download><Download size={13} aria-hidden /><span>Download WAV</span></a>
                  </div>
                </div>
              )}

              <h3 className="subhead">Run log</h3>
              <div className="table-wrap">
                <table className="table table-compact">
                  <thead><tr><th>#</th><th>Node</th><th>Type</th><th>Status</th><th>Message</th><th>Details</th></tr></thead>
                  <tbody>
                    {result.logs.map((log) => (
                      <tr key={log.index} className={log.status === "error" ? "row-error" : undefined}>
                        <td className="mono">{log.index + 1}</td>
                        <td>{log.label || OP_META[log.type]?.label || log.node_id}<div className="dim small mono">{paramsLine(log.params)}</div></td>
                        <td className="mono small">{log.type}</td>
                        <td><Badge tone={log.status === "ok" ? "good" : log.status === "skipped" ? "warn" : "bad"}>{log.status}</Badge></td>
                        <td className="small">{log.status === "error" ? log.error ?? log.message ?? "failed" : log.message ?? "—"}</td>
                        <td className="small mono">{log.details ? Object.entries(log.details).map(([key, value]) => key + "=" + summarize(value)).join(" · ") : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid-2" style={{ marginTop: 14 }}>
                <div>
                  <h3 className="subhead">Audio summary</h3>
                  {result.started_summary && result.final_summary ? (
                    <div className="table-wrap">
                      <table className="table table-compact">
                        <thead><tr><th>Measure</th><th>Start</th><th>Final</th></tr></thead>
                        <tbody>
                          <tr><td>Sample rate</td><td className="mono">{result.started_summary.sample_rate.toLocaleString()} Hz</td><td className="mono">{result.final_summary.sample_rate.toLocaleString()} Hz</td></tr>
                          <tr><td>Channels</td><td className="mono">{result.started_summary.channels}</td><td className="mono">{result.final_summary.channels}</td></tr>
                          <tr><td>Duration</td><td className="mono">{formatSeconds(result.started_summary.duration, 3)}</td><td className="mono">{formatSeconds(result.final_summary.duration, 3)}</td></tr>
                          <tr><td>Peak</td><td className="mono">{formatDbfs(result.started_summary.peak_dbfs)}</td><td className="mono">{formatDbfs(result.final_summary.peak_dbfs)}</td></tr>
                          <tr><td>RMS</td><td className="mono">{formatDbfs(result.started_summary.rms_dbfs)}</td><td className="mono">{formatDbfs(result.final_summary.rms_dbfs)}</td></tr>
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="dim">No audio summary was returned for this run.</p>
                  )}
                </div>
                <div>
                  <h3 className="subhead">Analysis collected</h3>
                  {result.analysis.segments && (
                    <p className="small"><strong>Activity segments:</strong> {result.analysis.segments.length} found{result.analysis.segments.length > 0 ? " — " + result.analysis.segments.slice(0, 6).map((segment) => formatSeconds(segment.start, 2) + "–" + formatSeconds(segment.end, 2)).join(", ") + (result.analysis.segments.length > 6 ? ", …" : "") : ""}</p>
                  )}
                  {result.analysis.features && (
                    <details className="details">
                      <summary><strong>Feature vector</strong> · {result.analysis.features.representation} · {result.analysis.features.dimension} dims · n_mfcc {result.analysis.features.n_mfcc}</summary>
                      <p className="mono small break">{result.analysis.features.values.map((value) => formatNumber(value, 3)).join(", ")}</p>
                    </details>
                  )}
                  {result.analysis.classification && (
                    <>
                      <p className="small"><strong>Classification</strong> · {result.analysis.classification.model}</p>
                      <ol className="tight-list small">
                        {result.analysis.classification.top.map((item) => <li key={item.mid}>{item.label} <span className="mono dim">{item.score.toFixed(3)}</span></li>)}
                      </ol>
                      <p className="inline-note small">{result.analysis.classification.score_note}</p>
                    </>
                  )}
                  {!result.analysis.segments && !result.analysis.features && !result.analysis.classification && <p className="dim">This run contained no analysis nodes. Add Segment, Features or Classify (YAMNet) to collect results here.</p>}
                </div>
              </div>
            </Card>
          )}
        </div>

        <div className="stack">
          <Card title="Saved pipelines" icon={<Save size={16} />} subtitle="Load a saved definition into the editor." actions={<Badge tone="neutral">{saved.data?.count ?? 0} saved</Badge>}>
            {saved.error && <InlineError message={saved.error} />}
            {saved.loading && !saved.data && <Spinner label="Loading pipelines…" />}
            {saved.data && saved.data.items.length === 0 && <p className="dim">No saved pipelines yet. Build a chain and press “Save pipeline”.</p>}
            {saved.data && saved.data.items.length > 0 && (
              <ul className="item-list">
                {saved.data.items.map((pipeline) => (
                  <li key={pipeline.id} className={cx("saved-pipeline", pipelineId === pipeline.id && "is-active")}>
                    <button type="button" className="item-row" onClick={() => loadPipeline(pipeline.id)}>
                      <span className="item-main">
                        <strong>{pipeline.name}</strong>
                        <span className="dim small clamp-2">{pipeline.description || "No description"}</span>
                        <span className="dim small">{pipeline.definition.nodes.length} node(s) · updated {formatClock(pipeline.updated_at)}</span>
                      </span>
                    </button>
                    <button type="button" className="icon-btn icon-btn-danger" title="Delete saved pipeline" aria-label={"Delete saved pipeline " + pipeline.name} onClick={() => void removeSaved(pipeline.id, pipeline.name)}><Trash2 size={14} /></button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Run history" icon={<ListChecks size={16} />} subtitle="Every run stores its definition, logs and analysis in the local database." actions={<Badge tone="neutral">{runs.data?.count ?? 0} runs</Badge>}>
            {runs.error && <InlineError message={runs.error} />}
            {runs.loading && !runs.data && <Spinner label="Loading runs…" />}
            {runs.data && runs.data.items.length === 0 && <p className="dim">No pipeline runs yet.</p>}
            {runs.data && runs.data.items.length > 0 && (
              <ul className="item-list item-list-scroll">
                {runs.data.items.map((item) => (
                  <li key={item.id} className={cx("run-item", result?.id === item.id && "is-active")}>
                    <span className="item-main">
                      <strong>{item.created_at ? formatClock(item.created_at) : item.id}</strong>
                      <span className="dim small">{item.node_count} node(s) · {item.output_asset_id ? "wrote output" : "no output"} · asset {item.asset_id.slice(0, 8)}…</span>
                      {item.error && <span className="small warn-text clamp-2">{item.error}</span>}
                    </span>
                    <Badge tone={item.status === "completed" ? "good" : "bad"}>{item.status}</Badge>
                  </li>
                ))}
              </ul>
            )}
            <p className="inline-note small">Run history is append-only. Saved pipelines can be deleted; past runs remain as a record of what was executed.</p>
          </Card>

          <Card title="Node reference" icon={<GitBranch size={16} />}>
            <ul className="tight-list small node-ref">
              {PROCESS_OPS.map((op) => (
                <li key={op.type}><strong>{op.label}</strong> <Badge tone={op.kind === "transform" ? "accent" : "info"}>{op.kind}</Badge><div className="dim">{op.description}</div></li>
              ))}
            </ul>
            <Button size="sm" variant="ghost" onClick={() => navigate("workspace")}>Back to Workspace</Button>
          </Card>
        </div>
      </div>
    </div>
  );
}

function nodeType(node: PipelineNode): string {
  return node.type;
}
