import { useEffect, useMemo, useState } from "react";
import { BrainCircuit, Dna, Download, FlaskConical, GitCompare, ListChecks, Play, RotateCcw, Target, Trash2, TrendingUp } from "lucide-react";
import { api, assetFileUrl, errorMessage } from "../api/client";
import type { Curve, Experiment, Prediction, SplitMetrics } from "../api/types";
import { LineChart, ScoreBars } from "../components/charts";
import { AssetLine, PageHeader } from "../components/page";
import { NumField, SelectField } from "../components/processParams";
import { Badge, Button, Card, EmptyState, InlineError, KV, Notice, Spinner, Stat, cx } from "../components/ui";
import { heatColor, seriesColor } from "../lib/color";
import { formatAccuracy, formatClock, formatNumber, formatPercent } from "../lib/format";
import { deleteExperimentPrompt, experimentDeletedMessage } from "../lib/library";
import { useAsync } from "../lib/hooks";
import { openJobCenter } from "../lib/jobs";
import { useApp } from "../state/AppContext";

const MODEL_OPTIONS = [
  { value: "logistic_regression", label: "Logistic regression (standardized features)" },
  { value: "random_forest", label: "Random forest" },
  { value: "svm_rbf", label: "Support vector machine (RBF kernel)" },
];
const MODEL_SHORT: Record<string, string> = { logistic_regression: "Logistic regression", random_forest: "Random forest", svm_rbf: "SVM (RBF)" };

function curvesToSeries(curves: Curve[] | undefined) {
  return (curves ?? []).map((curve, index) => ({
    name: curve.label + (curve.auc !== undefined ? " · AUC " + formatNumber(curve.auc, 3) : curve.average_precision !== undefined ? " · AP " + formatNumber(curve.average_precision, 3) : ""),
    color: seriesColor(index),
    points: curve.x.map((x, i) => [x, curve.y[i]] as [number, number]),
  }));
}

export function MLExperiments() {
  const { selected, navigate, toast } = useApp();
  const datasets = useAsync(() => api.datasets(), []);
  const [listNonce, setListNonce] = useState(0);
  const experiments = useAsync(() => api.experiments(), [listNonce]);

  // --- new experiment form
  const [name, setName] = useState("mfcc-baseline");
  const [datasetId, setDatasetId] = useState("");
  const [modelType, setModelType] = useState("logistic_regression");
  const [testSize, setTestSize] = useState(0.2);
  const [validationSize, setValidationSize] = useState(0.2);
  const [randomState, setRandomState] = useState(42);
  const [nMfcc, setNMfcc] = useState(20);
  const [cParam, setCParam] = useState(1);
  const [nEstimators, setNEstimators] = useState(200);
  const [maxDepth, setMaxDepth] = useState("");
  const [gamma, setGamma] = useState("scale");
  const [training, setTraining] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const [trainError, setTrainError] = useState<string | null>(null);

  useEffect(() => {
    if (datasets.data && datasets.data.items.length > 0 && !datasets.data.items.some((item) => item.id === datasetId)) {
      setDatasetId(datasets.data.items[0].id);
    }
  }, [datasets.data, datasetId]);

  // --- active experiment
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Keep the selection valid whenever a fresh list arrives: keep a freshly trained/reproduced
  // experiment even while the refresh is in flight, otherwise fall back to the first one (or nothing).
  useEffect(() => {
    const data = experiments.data;
    if (!data) return;
    setSelectedId((current) => (current && data.items.some((item) => item.id === current) ? current : data.items[0]?.id ?? null));
  }, [experiments.data]);
  const activeQuery = useAsync(() => api.experiment(selectedId!), [selectedId], !!selectedId);
  // useAsync keeps the previous result while the next one loads; only trust it when it belongs to
  // the current selection, so a deleted or just-switched experiment never renders with stale data.
  const active = selectedId && activeQuery.data && activeQuery.data.id === selectedId ? activeQuery.data : null;

  const [reproducing, setReproducing] = useState(false);
  const [reproError, setReproError] = useState<string | null>(null);
  const [predicting, setPredicting] = useState(false);
  const [predictError, setPredictError] = useState<string | null>(null);
  const [prediction, setPrediction] = useState<Prediction | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setPrediction(null);
    setPredictError(null);
    setDeleteError(null);
  }, [selectedId, selected?.id]);

  const buildHyperparameters = (): Record<string, unknown> => {
    const hyperparameters: Record<string, unknown> = {};
    if (modelType === "logistic_regression") {
      hyperparameters.C = cParam;
    } else if (modelType === "random_forest") {
      hyperparameters.n_estimators = Math.round(nEstimators);
      hyperparameters.max_depth = maxDepth.trim() === "" ? null : Math.round(Number(maxDepth));
    } else {
      hyperparameters.C = cParam;
      hyperparameters.gamma = gamma === "scale" || gamma === "auto" ? gamma : Number(gamma);
    }
    return hyperparameters;
  };

  const trainInBackground = async () => {
    if (!name.trim()) {
      setTrainError("Give the experiment a name.");
      return;
    }
    if (!datasetId) {
      setTrainError("Create or import a dataset first, then choose it here.");
      return;
    }
    setQueueing(true);
    setTrainError(null);
    try {
      // Same parameters and hyperparameters as the synchronous "Train experiment" button.
      const job = await api.createJob({
        type: "train_experiment",
        params: {
          name: name.trim(),
          dataset_id: datasetId,
          model_type: modelType,
          test_size: testSize,
          validation_size: validationSize,
          random_state: Math.round(randomState),
          n_mfcc: Math.round(nMfcc),
          hyperparameters: buildHyperparameters(),
        },
      });
      toast("success", "Queued training of '" + name.trim() + "' in the Job Center.");
      openJobCenter(job.id);
    } catch (err) {
      const message = errorMessage(err);
      setTrainError(message);
      toast("error", "Could not queue training: " + message);
    } finally {
      setQueueing(false);
    }
  };

  const train = async () => {
    if (!name.trim()) {
      setTrainError("Give the experiment a name.");
      return;
    }
    if (!datasetId) {
      setTrainError("Create or import a dataset first, then choose it here.");
      return;
    }
    setTraining(true);
    setTrainError(null);
    const hyperparameters = buildHyperparameters();
    try {
      const experiment = await api.trainExperiment({
        name: name.trim(),
        dataset_id: datasetId,
        model_type: modelType,
        test_size: testSize,
        validation_size: validationSize,
        random_state: Math.round(randomState),
        n_mfcc: Math.round(nMfcc),
        hyperparameters,
      });
      setSelectedId(experiment.id);
      setListNonce((value) => value + 1);
      // Force the detail loader to refetch even if the id was already active.
      activeQuery.reload();
      toast("success", "Trained '" + experiment.name + "'. Held-out test accuracy " + formatAccuracy(experiment.results.test.accuracy) + ".");
    } catch (err) {
      const message = errorMessage(err);
      setTrainError(message);
      toast("error", "Training failed: " + message);
    } finally {
      setTraining(false);
    }
  };

  const reproduce = async () => {
    if (!active) return;
    setReproducing(true);
    setReproError(null);
    try {
      const experiment = await api.reproduceExperiment(active.id);
      setSelectedId(experiment.id);
      setListNonce((value) => value + 1);
      toast("success", "Reproduced '" + active.name + "' with the same seed and configuration as a new experiment '" + experiment.name + "'.");
    } catch (err) {
      const message = errorMessage(err);
      setReproError(message);
      toast("error", "Reproduce failed: " + message);
    } finally {
      setReproducing(false);
    }
  };

  const predict = async () => {
    if (!active || !selected) return;
    setPredicting(true);
    setPredictError(null);
    try {
      const result = await api.predict(active.id, selected.id);
      setPrediction(result);
      toast("success", "Predicted '" + result.predicted_label + "' for '" + selected.name + "'.");
    } catch (err) {
      const message = errorMessage(err);
      setPredictError(message);
      toast("error", "Prediction failed: " + message);
    } finally {
      setPredicting(false);
    }
  };

  // Deletes the active experiment and its artifact folder. The dataset it was trained on is not
  // touched; once the last experiment of a dataset is gone, that dataset can be deleted in Datasets.
  const removeExperiment = async () => {
    if (!active || deleting) return;
    if (!window.confirm(deleteExperimentPrompt(active))) return;
    const target = active;
    setDeleting(true);
    setDeleteError(null);
    try {
      const result = await api.deleteExperiment(target.id);
      const remaining = (experiments.data?.items ?? []).filter((item) => item.id !== target.id);
      setSelectedId(remaining[0]?.id ?? null);
      setListNonce((value) => value + 1);
      toast("success", experimentDeletedMessage(target.name, result));
    } catch (err) {
      const message = errorMessage(err);
      setDeleteError(message);
      toast("error", "Experiment delete failed: " + message);
    } finally {
      setDeleting(false);
    }
  };

  const datasetOptions = (datasets.data?.items ?? []).map((item) => ({ value: item.id, label: item.name + " · " + item.item_count + " items · " + item.label_count + " classes" }));
  const list = experiments.data?.items ?? [];

  // --- active metrics shortcuts
  const test = active?.results.test;
  const labels = active?.results.labels ?? test?.labels ?? [];
  const matrix = test?.confusion_matrix;
  const matrixMaxRow = useMemo(() => {
    if (!matrix) return 1;
    return Math.max(1, ...matrix.map((row) => row.reduce((a, b) => a + b, 0)));
  }, [matrix]);

  return (
    <div className="page-inner">
      <PageHeader title="ML Experiments" subtitle="Train small supervised classifiers on MFCC + spectral features extracted from local datasets, then compare and reproduce runs." />

      {datasets.data && datasets.data.items.length === 0 && (
        <Notice tone="info" title="No datasets yet">
          Experiments learn from labelled audio in Datasets. Create a synthetic dataset (for testing the pipeline end-to-end) or import your own ZIP with <span className="mono">manifest.csv</span>.
          <div style={{ marginTop: 8 }}><Button size="sm" variant="primary" onClick={() => navigate("datasets")}>Open Datasets</Button></div>
        </Notice>
      )}

      <Card title="Train a new experiment" icon={<FlaskConical size={16} />} subtitle="Features are extracted from each dataset item at n_mfcc (49 dimensions at 20 MFCCs). Split is made per class: test first, then validation, remainder train. The scaler is fit on the training split only.">
        <div className="param-grid">
          <div className="field">
            <label className="field-label" htmlFor="ml-name">Experiment name</label>
            <input id="ml-name" className="input" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} placeholder="e.g. rf-mfcc-20" />
          </div>
          <SelectField
            label="Dataset"
            value={datasetId}
            onChange={setDatasetId}
            options={datasetOptions.length ? datasetOptions : [{ value: "", label: "No datasets available — create one in Datasets" }]}
            hint={datasets.loading ? "Loading datasets…" : "Datasets are audio files grouped by label in data/datasets."}
          />
          <SelectField label="Model" value={modelType} onChange={setModelType} options={MODEL_OPTIONS} hint="All models are scikit-learn estimators trained on CPU." />
          <NumField label="Test fraction" value={testSize} onChange={(value) => setTestSize(value ?? 0.2)} min={0.05} max={0.45} step={0.05} hint="Held out first, per class. Must leave enough items for train + validation." />
          <NumField label="Validation fraction" value={validationSize} onChange={(value) => setValidationSize(value ?? 0.2)} min={0.05} max={0.45} step={0.05} hint="Taken from the remaining items, per class, for monitoring only." />
          <NumField label="Random seed" value={randomState} onChange={(value) => setRandomState(Math.round(value ?? 42))} step={1} hint="Controls the per-class shuffle. Reproduce reuses the same seed and split method." />
          <NumField label="MFCC coefficients" value={nMfcc} onChange={(value) => setNMfcc(Math.round(value ?? 20))} min={13} max={40} step={1} hint="Feature dimension = 2·(n_mfcc−1) + 11. Changing this changes the feature extractor for the whole experiment." />
          {(modelType === "logistic_regression" || modelType === "svm_rbf") && (
            <NumField label="Regularisation C" value={cParam} onChange={(value) => setCParam(value ?? 1)} min={0.0001} max={1000} step={0.1} hint={modelType === "logistic_regression" ? "Inverse regularisation strength for L2 logistic regression (lbfgs, max_iter 3000)." : "Penalty parameter C of the RBF SVM (probability=True)."} />
          )}
          {modelType === "random_forest" && (
            <>
              <NumField label="Number of trees" value={nEstimators} onChange={(value) => setNEstimators(Math.round(value ?? 200))} min={10} max={1000} step={10} hint="10–1000 trees; runs single-threaded for reproducible results." />
              <NumField label="Max depth (blank = unlimited)" value={maxDepth.trim() === "" ? null : Number(maxDepth)} onChange={(value) => setMaxDepth(value === null ? "" : String(Math.round(value)))} min={1} max={100} step={1} allowEmpty placeholder="unlimited" />
            </>
          )}
          {modelType === "svm_rbf" && (
            <div className="field">
              <label className="field-label" htmlFor="ml-gamma">Gamma</label>
              <input id="ml-gamma" className="input mono" value={gamma} onChange={(event) => setGamma(event.target.value)} placeholder="scale" />
              <p className="field-hint">“scale”, “auto” or a positive number.</p>
            </div>
          )}
        </div>
        <div className="run-bar">
          <Button variant="primary" icon={<BrainCircuit size={15} />} busy={training} disabled={training || !datasetId} onClick={() => void train()}>{training ? "Extracting features and training…" : "Train experiment"}</Button>
          <Button icon={<ListChecks size={15} />} busy={queueing} disabled={training || queueing || !datasetId} onClick={() => void trainInBackground()}>{queueing ? "Queueing…" : "Train in background"}</Button>
          <span className="dim small">Training extracts features for every dataset item and can take several seconds on CPU. Results and a joblib artifact are saved under data/experiments. Background training uses the same settings and keeps running while you use other pages.</span>
        </div>
        {trainError && <InlineError message={trainError} onDismiss={() => setTrainError(null)} />}
        <p className="inline-note">Synthetic datasets verify the pipeline only. High scores on synthetic tones do not mean the classifier will work on real-world audio.</p>
      </Card>

      <Card
        title={"Experiments (" + list.length + ")"}
        icon={<GitCompare size={16} />}
        subtitle="Click a row to inspect its metrics. The comparison table shows every saved experiment side by side."
        actions={<Badge tone="neutral">{list.filter((exp) => exp.status === "completed").length} completed</Badge>}
      >
        {experiments.error && <InlineError message={experiments.error} />}
        {experiments.loading && !experiments.data && <Spinner label="Loading experiments…" />}
        {experiments.data && list.length === 0 && <p className="dim">No experiments yet. Train your first one above.</p>}
        {list.length > 0 && (
          <div className="table-wrap">
            <table className="table table-selectable">
              <thead><tr><th>Name</th><th>Model</th><th>Dataset</th><th>Seed</th><th>Val acc</th><th>Test acc</th><th>Test macro F1</th><th>Status</th><th>Created</th></tr></thead>
              <tbody>
                {list.map((exp) => (
                  <tr key={exp.id} className={cx(selectedId === exp.id && "is-selected")} onClick={() => setSelectedId(exp.id)}>
                    <td><strong>{exp.name}</strong><div className="dim small mono">{exp.id}</div></td>
                    <td>{MODEL_SHORT[exp.config.model_type] ?? exp.config.model_type}</td>
                    <td>{exp.config.dataset_name}</td>
                    <td className="mono">{exp.config.random_state}</td>
                    <td className="mono">{exp.results?.validation ? formatAccuracy(exp.results.validation.accuracy) : "—"}</td>
                    <td className="mono"><strong>{exp.results?.test ? formatAccuracy(exp.results.test.accuracy) : "—"}</strong></td>
                    <td className="mono">{exp.results?.test?.macro_f1 !== undefined ? formatNumber(exp.results.test.macro_f1, 3) : "—"}</td>
                    <td><Badge tone={exp.status === "completed" ? "good" : exp.status === "failed" ? "bad" : "neutral"}>{exp.status}</Badge></td>
                    <td className="small">{formatClock(exp.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {!selectedId && experiments.data && list.length === 0 && (
        <Card>
          <EmptyState icon={<BrainCircuit size={22} />} title="No experiment selected">Train an experiment above to see its held-out metrics, confusion matrix, ROC and PR curves.</EmptyState>
        </Card>
      )}

      {selectedId && activeQuery.error && <InlineError message={activeQuery.error} />}
      {selectedId && activeQuery.loading && !active && <Spinner label="Loading experiment…" />}

      {active && test && (
        <>
          <Card
            title={active.name}
            icon={<Target size={16} />}
            subtitle={"Experiment " + active.id + " · created " + formatClock(active.created_at) + " · dataset '" + active.config.dataset_name + "' (" + active.config.dataset_source + ")"}
            actions={
              <div className="btn-row wrap">
                <Button size="sm" icon={<RotateCcw size={13} />} busy={reproducing} disabled={reproducing || deleting} onClick={() => void reproduce()}>Reproduce with same seed</Button>
                <a className="btn btn-ghost btn-sm" href={api.artifactUrl(active.id)} download><Download size={13} aria-hidden /><span>Download model artifact</span></a>
                <Button size="sm" variant="danger" icon={<Trash2 size={13} />} busy={deleting} disabled={deleting || reproducing} onClick={() => void removeExperiment()}>Delete experiment</Button>
              </div>
            }
          >
            {deleteError && <InlineError message={deleteError} onDismiss={() => setDeleteError(null)} />}
            {reproError && <InlineError message={reproError} onDismiss={() => setReproError(null)} />}
            <div className="stat-grid stat-grid-4">
              <Stat label="Held-out test accuracy" value={formatAccuracy(test.accuracy)} sub={(test.n_samples ?? 0) + " test samples · " + (active.results.test_is_held_out === false ? "not held out" : "never used for fitting or model selection")} tone="accent" />
              <Stat label="Balanced accuracy" value={test.balanced_accuracy !== undefined ? formatAccuracy(test.balanced_accuracy) : "—"} sub="mean per-class recall" />
              <Stat label="Macro F1" value={test.macro_f1 !== undefined ? formatNumber(test.macro_f1, 3) : "—"} sub="unweighted mean across classes" />
              <Stat label="Weighted F1" value={test.weighted_f1 !== undefined ? formatNumber(test.weighted_f1, 3) : "—"} sub="support-weighted mean" />
              <Stat label="Validation accuracy" value={formatAccuracy(active.results.validation.accuracy)} sub={(active.results.validation.n_samples ?? 0) + " samples · monitoring only, not for tuning automatically"} />
              <Stat label="Train accuracy" value={formatAccuracy(active.results.train.accuracy)} sub={(active.results.train.n_samples ?? 0) + " samples · apparent fit"} />
              <Stat label="ROC-AUC (OvR macro)" value={test.roc_auc_ovr_macro !== undefined && test.roc_auc_ovr_macro !== null ? formatNumber(test.roc_auc_ovr_macro, 3) : "n/a"} sub="one-vs-rest, macro averaged on test" />
              <Stat label="PR-AUC (macro)" value={test.pr_auc_macro !== undefined && test.pr_auc_macro !== null ? formatNumber(test.pr_auc_macro, 3) : "n/a"} sub="average precision, macro averaged on test" />
            </div>

            {(test.notes?.length ?? 0) > 0 && (
              <ul className="tight-list small dim" style={{ marginTop: 10 }}>
                {test.notes!.map((note, index) => <li key={index}>{note}</li>)}
              </ul>
            )}
            {test.note && <p className="inline-note">{test.note}</p>}

            <div className="grid-2" style={{ marginTop: 14 }}>
              <div>
                <h3 className="subhead" style={{ marginTop: 0 }}>Split comparison</h3>
                <div className="table-wrap">
                  <table className="table table-compact">
                    <thead><tr><th>Split</th><th>Samples</th><th>Accuracy</th><th>Balanced acc.</th><th>Macro F1</th><th>Weighted F1</th></tr></thead>
                    <tbody>
                      {(["train", "validation", "test"] as const).map((split) => {
                        const m: SplitMetrics = active.results[split];
                        return (
                          <tr key={split} className={split === "test" ? "row-emphasis" : undefined}>
                            <td>{split === "test" ? <strong>Test (held out)</strong> : split === "validation" ? "Validation" : "Train"}</td>
                            <td className="mono">{m.n_samples ?? active.results.splits[split].total}</td>
                            <td className="mono">{formatAccuracy(m.accuracy)}</td>
                            <td className="mono">{m.balanced_accuracy !== undefined ? formatAccuracy(m.balanced_accuracy) : "—"}</td>
                            <td className="mono">{m.macro_f1 !== undefined ? formatNumber(m.macro_f1, 3) : "—"}</td>
                            <td className="mono">{m.weighted_f1 !== undefined ? formatNumber(m.weighted_f1, 3) : "—"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {test.macro_precision !== undefined && (
                  <p className="inline-note small">Test macro precision {formatNumber(test.macro_precision, 3)} · macro recall {formatNumber(test.macro_recall, 3)} · weighted precision {formatNumber(test.weighted_precision, 3)} · weighted recall {formatNumber(test.weighted_recall, 3)}.</p>
                )}
                {active.results.notes && active.results.notes.length > 0 && (
                  <ul className="tight-list small dim">
                    {active.results.notes.map((note, index) => <li key={index}>{note}</li>)}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="subhead" style={{ marginTop: 0 }}>Experiment configuration</h3>
                <dl className="kv-list">
                  <KV label="Model">{MODEL_SHORT[active.config.model_type] ?? active.config.model_type}</KV>
                  <KV label="Hyperparameters"><span className="mono small">{JSON.stringify(active.config.hyperparameters)}</span></KV>
                  <KV label="Feature vector">{active.results.feature_dimension} dims · n_mfcc {active.config.n_mfcc} · {active.config.split_method}</KV>
                  <KV label="Split ratios">test {active.config.test_size} · validation {active.config.validation_size} · train {active.config.train_size} · seed {active.config.random_state}</KV>
                  <KV label="Feature parameters"><span className="small">{Object.entries(active.config.feature_config).map(([key, value]) => key + "=" + String(value)).join(" · ")}</span></KV>
                  <KV label="Dataset manifest SHA-256"><span className="mono small break">{active.config.dataset_manifest_sha256}</span></KV>
                  <KV label="Reproduced from">{active.config.reproduced_from ? <span className="mono small">{active.config.reproduced_from}</span> : "— (original run)"}</KV>
                  <KV label="Software">{Object.entries(active.config.software_versions ?? {}).map(([key, value]) => key + " " + value).join(" · ")}</KV>
                </dl>
                <p className="inline-note small">Reproduce re-extracts features, rebuilds the same per-class split from the recorded manifest and seed, fits a fresh estimator and saves a new experiment. Compare the two test accuracies — they should match exactly.</p>
                {observations(active, list)}
              </div>
            </div>
          </Card>

          <div className="grid-2">
            <Card title="Test confusion matrix" icon={<Target size={16} />} subtitle="Rows = true label, columns = predicted label. Shading is normalised within each true class (row), so the diagonal shows recall.">
              {matrix && labels.length > 0 ? (
                <div className="table-wrap">
                  <table className="confusion">
                    <thead>
                      <tr><th className="conf-corner">true ↓ / pred →</th>{labels.map((label) => <th key={label}>{label}</th>)}</tr>
                    </thead>
                    <tbody>
                      {matrix.map((row, i) => (
                        <tr key={labels[i] ?? i}>
                          <th>{labels[i]}</th>
                          {row.map((value, j) => (
                            <td key={j} style={{ background: heatColor(value / matrixMaxRow) }} title={labels[i] + " → " + labels[j] + ": " + value + " of " + row.reduce((a, b) => a + b, 0)}>
                              <span className="mono">{value}</span>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="dim">No confusion matrix is available for this experiment.</p>
              )}
            </Card>

            <Card title="Per-class test metrics" icon={<Dna size={16} />} subtitle={active.results.per_class_counts ? "Test support is the number of held-out items for each class." : "Precision, recall and F1 on the held-out test split."}>
              {test.per_class && test.per_class.length > 0 ? (
                <div className="table-wrap">
                  <table className="table table-compact">
                    <thead><tr><th>Class</th><th>Precision</th><th>Recall</th><th>F1</th><th>Support</th><th>Dataset items</th></tr></thead>
                    <tbody>
                      {test.per_class.map((row) => (
                        <tr key={row.label}>
                          <td><strong>{row.label}</strong></td>
                          <td className="mono">{formatNumber(row.precision, 3)}</td>
                          <td className="mono">{formatNumber(row.recall, 3)}</td>
                          <td className="mono">{formatNumber(row.f1, 3)}</td>
                          <td className="mono">{row.support}</td>
                          <td className="mono">{active.results.per_class_counts?.[row.label] ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="dim">No per-class metrics are available.</p>
              )}
              <h3 className="subhead">Per-class counts</h3>
              <ScoreBars items={Object.entries(active.results.per_class_counts).map(([label, count]) => ({ label, value: count }))} max={Math.max(1, ...Object.values(active.results.per_class_counts))} format={(value) => String(value)} tone="info" />
            </Card>
          </div>

          <div className="grid-2">
            <Card title="ROC curves (one-vs-rest, test)" icon={<TrendingUp size={16} />} subtitle="True positive rate against false positive rate per class. The dashed diagonal is chance level." actions={<Badge tone="neutral">AUC in legend</Badge>}>
              {test.roc_curves && test.roc_curves.length > 0 ? (
                <LineChart
                  series={curvesToSeries(test.roc_curves)}
                  xDomain={[0, 1]}
                  yDomain={[0, 1.03]}
                  xLabel="False positive rate"
                  yLabel="True positive rate"
                  xFormat={(value) => value.toFixed(1)}
                  yFormat={(value) => value.toFixed(1)}
                  height={300}
                  legend
                  diagonal
                  ariaLabel="One-vs-rest ROC curves on the test split"
                />
              ) : (
                <p className="dim">ROC curves are unavailable for this experiment (for example, a class is absent from the test split or predicts only one class).</p>
              )}
              {test.notes && test.notes.length > 0 && <p className="inline-note small">{test.notes.join(" ")}</p>}
            </Card>

            <Card title="Precision–recall curves (test)" icon={<TrendingUp size={16} />} subtitle="Precision against recall per class. Average precision (AP) is shown in the legend." actions={<Badge tone="neutral">AP in legend</Badge>}>
              {test.pr_curves && test.pr_curves.length > 0 ? (
                <LineChart
                  series={curvesToSeries(test.pr_curves)}
                  xDomain={[0, 1]}
                  yDomain={[0, 1.03]}
                  xLabel="Recall"
                  yLabel="Precision"
                  xFormat={(value) => value.toFixed(1)}
                  yFormat={(value) => value.toFixed(1)}
                  height={300}
                  legend
                  ariaLabel="Precision-recall curves on the test split"
                />
              ) : (
                <p className="dim">Precision–recall curves are unavailable for this experiment.</p>
              )}
              <p className="inline-note small">With small test splits these curves are coarse and should not be read as precise rankings. They are threshold sweeps over the held-out predictions, nothing more.</p>
            </Card>
          </div>

          <Card title="Compare experiments" icon={<GitCompare size={16} />} subtitle="Side-by-side held-out and validation figures for every saved experiment. Click a column header row to inspect an experiment above.">
            <div className="table-wrap">
              <table className="table table-compact table-selectable">
                <thead><tr><th>Experiment</th><th>Model</th><th>Dataset</th><th>Seed</th><th>n_mfcc</th><th>Train acc</th><th>Val acc</th><th>Test acc</th><th>Test macro F1</th><th>ROC-AUC</th><th>PR-AUC</th><th>Reproduced from</th></tr></thead>
                <tbody>
                  {list.filter((exp) => exp.status === "completed").map((exp) => (
                    <tr key={exp.id} className={cx(exp.id === active.id && "is-selected")} onClick={() => setSelectedId(exp.id)}>
                      <td><strong>{exp.name}</strong>{exp.id === active.id && <Badge tone="accent"> viewing</Badge>}</td>
                      <td>{MODEL_SHORT[exp.config.model_type] ?? exp.config.model_type}</td>
                      <td>{exp.config.dataset_name}</td>
                      <td className="mono">{exp.config.random_state}</td>
                      <td className="mono">{exp.config.n_mfcc}</td>
                      <td className="mono">{formatAccuracy(exp.results?.train?.accuracy)}</td>
                      <td className="mono">{formatAccuracy(exp.results?.validation?.accuracy)}</td>
                      <td className="mono"><strong>{formatAccuracy(exp.results?.test?.accuracy)}</strong></td>
                      <td className="mono">{exp.results?.test?.macro_f1 !== undefined ? formatNumber(exp.results.test.macro_f1, 3) : "—"}</td>
                      <td className="mono">{exp.results?.test?.roc_auc_ovr_macro !== undefined && exp.results?.test?.roc_auc_ovr_macro !== null ? formatNumber(exp.results.test.roc_auc_ovr_macro, 3) : "—"}</td>
                      <td className="mono">{exp.results?.test?.pr_auc_macro !== undefined && exp.results?.test?.pr_auc_macro !== null ? formatNumber(exp.results.test.pr_auc_macro, 3) : "—"}</td>
                      <td className="mono small">{exp.config.reproduced_from ? exp.config.reproduced_from : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title="Predict on a recording" icon={<Play size={16} />} subtitle="Extracts the same feature vector from the selected recording and asks the trained model for class scores." actions={selected ? <AssetLine /> : undefined}>
            {!selected ? (
              <p className="dim">Select or import a recording (top bar or Workspace) to run a prediction with this experiment's model.</p>
            ) : (
              <>
                <div className="btn-row wrap">
                  <Button variant="primary" icon={<Play size={15} />} busy={predicting} disabled={predicting} onClick={() => void predict()}>Predict “{selected.name}”</Button>
                  <a className="btn btn-ghost btn-sm" href={assetFileUrl(selected.id)} target="_blank" rel="noreferrer">Open audio</a>
                  <span className="dim small">Uses the exact feature extractor recorded in the experiment configuration.</span>
                </div>
                {predictError && <InlineError message={predictError} onDismiss={() => setPredictError(null)} />}
                {prediction && (
                  <div className="eval-result">
                    <div className="meta-row">
                      <Badge tone="accent">predicted: {prediction.predicted_label}</Badge>
                      <Badge tone="neutral">feature dimension {prediction.feature_dimension}</Badge>
                    </div>
                    <ScoreBars
                      items={prediction.scores.map((score) => ({ label: score.label, value: score.score }))}
                      format={(value) => value.toFixed(4)}
                      tone="info"
                    />
                    <p className="inline-note">{prediction.note}</p>
                    <p className="dim small">Scores are the model's output on this one recording and inherit every limitation of the training data — treat them as a sanity check, not a validated real-world prediction.</p>
                  </div>
                )}
              </>
            )}
          </Card>
        </>
      )}

      {active && !test && (
        <Card
          title={active.name}
          icon={<Target size={16} />}
          subtitle={"Experiment " + active.id + " · created " + formatClock(active.created_at) + " · " + active.status}
          actions={
            <div className="btn-row wrap">
              <Badge tone={active.status === "failed" ? "bad" : "neutral"}>{active.status}</Badge>
              <Button size="sm" variant="danger" icon={<Trash2 size={13} />} busy={deleting} disabled={deleting} onClick={() => void removeExperiment()}>Delete experiment</Button>
            </div>
          }
        >
          {deleteError && <InlineError message={deleteError} onDismiss={() => setDeleteError(null)} />}
          <Notice tone={active.status === "failed" ? "bad" : "info"} title={"This experiment " + active.status}>
            {String((active.results as unknown as { error?: unknown } | undefined)?.error ?? "No metrics or model artifact were saved for this experiment.")}
          </Notice>
          <p className="inline-note small">Failed experiments have no metrics, curves or model artifact. Their record can be deleted here; the dataset they were trained on is not changed.</p>
        </Card>
      )}
    </div>
  );
}

/** One-line factual notes derived only from the experiment record itself. */
function observations(active: Experiment, list: Experiment[]) {
  const notes: string[] = [];
  const test = active.results.test;
  const gap = active.results.train.accuracy - test.accuracy;
  if (gap > 0.15) notes.push("Train accuracy exceeds held-out test accuracy by " + formatPercent(gap * 100, 1) + " — a sign of overfitting or too little held-out data.");
  if (active.results.dataset_items < 100) notes.push("This dataset has only " + active.results.dataset_items + " items across " + active.results.labels.length + " classes, so each test estimate is based on very few samples.");
  const origin = list.find((exp) => exp.id === active.config.reproduced_from);
  if (origin) {
    const same = Math.abs(origin.results.test.accuracy - test.accuracy) < 1e-12;
    notes.push("Reproduction of '" + origin.name + "': test accuracy " + (same ? "matches exactly" : "differs") + " (" + formatAccuracy(origin.results.test.accuracy) + " vs " + formatAccuracy(test.accuracy) + ").");
  }
  return notes.length ? <ul className="tight-list small" style={{ marginTop: 10 }}>{notes.map((note, index) => <li key={index}>{note}</li>)}</ul> : null;
}
