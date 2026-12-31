import { useEffect, useState } from "react";
import { BrainCircuit, Database, FileArchive, FlaskConical, FolderOpen, Info, Trash2, Upload } from "lucide-react";
import { api, errorMessage } from "../api/client";
import type { Dataset } from "../api/types";
import { DistributionBars } from "../components/charts";
import { PageHeader } from "../components/page";
import { Badge, Button, Card, EmptyState, InlineError, KV, Notice, Spinner } from "../components/ui";
import { formatClock } from "../lib/format";
import { datasetDeletedMessage, deleteDatasetPrompt } from "../lib/library";
import { useAsync } from "../lib/hooks";
import { useApp } from "../state/AppContext";

export function Datasets() {
  const { navigate, toast } = useApp();
  const [nonce, setNonce] = useState(0);
  const list = useAsync(() => api.datasets(), [nonce]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Keep the selection valid whenever a fresh list arrives: keep it if it still exists, otherwise
  // fall back to the first dataset (or nothing). A deleted dataset can never be re-selected from stale data.
  useEffect(() => {
    const data = list.data;
    if (!data) return;
    setSelectedId((current) => (current && data.items.some((item) => item.id === current) ? current : data.items[0]?.id ?? null));
  }, [list.data]);

  const detail = useAsync(() => api.dataset(selectedId!), [selectedId, nonce], !!selectedId);
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // A delete error belongs to the dataset it happened on; switching selection dismisses it.
  useEffect(() => {
    setDeleteError(null);
  }, [selectedId]);

  // --- synthetic
  const [synName, setSynName] = useState("synthetic-tones");
  const [synDesc, setSynDesc] = useState("Synthetic tone classes for verifying the ML pipeline end-to-end.");
  const [samplesPerClass, setSamplesPerClass] = useState(24);
  const [seed, setSeed] = useState(1337);
  const [creating, setCreating] = useState(false);
  const [synError, setSynError] = useState<string | null>(null);

  const createSynthetic = async () => {
    if (!synName.trim()) {
      setSynError("Enter a dataset name.");
      return;
    }
    setCreating(true);
    setSynError(null);
    try {
      const created = await api.createSyntheticDataset({ name: synName.trim(), description: synDesc, samples_per_class: Math.round(samplesPerClass), seed: Math.round(seed) });
      setSelectedId(created.id);
      setNonce((value) => value + 1);
      setDataset(created);
      toast("success", "Created synthetic dataset '" + created.name + "' with " + created.item_count + " items across " + created.label_count + " classes.");
    } catch (err) {
      const message = errorMessage(err);
      setSynError(message);
      toast("error", "Dataset creation failed: " + message);
    } finally {
      setCreating(false);
    }
  };

  // --- zip import
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [zipName, setZipName] = useState("");
  const [zipDesc, setZipDesc] = useState("");
  const [importing, setImporting] = useState(false);
  const [zipError, setZipError] = useState<string | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);

  const importZip = async () => {
    if (!zipFile) {
      setZipError("Choose a ZIP archive that contains manifest.csv and the audio files it references.");
      return;
    }
    setImporting(true);
    setZipError(null);
    try {
      const imported = await api.importDatasetZip(zipFile, zipName.trim() || undefined, zipDesc);
      setSelectedId(imported.id);
      setNonce((value) => value + 1);
      setDataset(imported);
      setZipFile(null);
      setZipName("");
      setZipDesc("");
      setFileInputKey((value) => value + 1);
      toast("success", "Imported '" + imported.name + "' with " + imported.item_count + " items across " + imported.label_count + " classes.");
    } catch (err) {
      const message = errorMessage(err);
      setZipError(message);
      toast("error", "Dataset import failed: " + message);
    } finally {
      setImporting(false);
    }
  };

  // Prefer a freshly created/imported dataset object until the detail query catches up.
  const shown = dataset && dataset.id === selectedId ? dataset : detail.data && detail.data.id === selectedId ? detail.data : null;

  // Deletes the shown dataset. The backend refuses with 409 while experiments trained on it still
  // exist; that message names them and the user deletes those in ML Experiments first.
  const removeDataset = async () => {
    if (!shown || deleting) return;
    if (!window.confirm(deleteDatasetPrompt(shown))) return;
    const target = shown;
    setDeleting(true);
    setDeleteError(null);
    try {
      const result = await api.deleteDataset(target.id);
      setDataset(null);
      setSelectedId(null);
      setNonce((value) => value + 1);
      toast("success", datasetDeletedMessage(target.name, result));
    } catch (err) {
      const message = errorMessage(err);
      setDeleteError(message);
      toast("error", "Dataset delete failed: " + message);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="page-inner">
      <PageHeader
        title="Datasets"
        subtitle="Labelled audio collections used to train and evaluate ML experiments. Everything is stored inside this project's data folder."
        actions={<Button variant="primary" icon={<BrainCircuit size={15} />} disabled={!shown} onClick={() => navigate("ml")}>Open ML Experiments</Button>}
      />

      <Notice tone="warn" title="Datasets determine what your classifier can learn">
        A model trained here is only as meaningful as its dataset. The synthetic generator creates simple tone/noise classes so you can verify the whole pipeline; its perfect scores say nothing about real-world audio. For anything real, import a labelled corpus you have the right to use.
      </Notice>

      <div className="grid-2">
        <Card title="Create a synthetic dataset" icon={<FlaskConical size={16} />} subtitle="Deterministic tone and noise classes generated with the backend's own DSP code.">
          <div className="param-grid">
            <div className="field">
              <label className="field-label" htmlFor="ds-name">Name</label>
              <input id="ds-name" className="input" value={synName} onChange={(event) => setSynName(event.target.value)} maxLength={120} placeholder="e.g. synthetic-tones" />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ds-samples">Samples per class (8–200)</label>
              <input id="ds-samples" className="input mono" type="number" min={8} max={200} step={1} value={samplesPerClass} onChange={(event) => { const value = Number(event.target.value); if (Number.isFinite(value)) setSamplesPerClass(Math.min(200, Math.max(8, Math.round(value)))); }} />
              <p className="field-hint">The generator defines the classes. More samples = longer feature extraction and training.</p>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ds-seed">Seed</label>
              <input id="ds-seed" className="input mono" type="number" step={1} value={seed} onChange={(event) => { const value = Number(event.target.value); if (Number.isFinite(value)) setSeed(Math.round(value)); }} />
              <p className="field-hint">Same seed and count reproduce the same synthetic corpus, which is what “Reproduce” relies on.</p>
            </div>
            <div className="field field-wide">
              <label className="field-label" htmlFor="ds-desc">Description (optional)</label>
              <input id="ds-desc" className="input" value={synDesc} onChange={(event) => setSynDesc(event.target.value)} maxLength={300} />
            </div>
          </div>
          <div className="run-bar">
            <Button variant="primary" icon={<Database size={15} />} busy={creating} disabled={creating} onClick={() => void createSynthetic()}>{creating ? "Generating audio…" : "Create synthetic dataset"}</Button>
            <span className="dim small">Writes WAV files under data/datasets and records the manifest in the local database.</span>
          </div>
          {synError && <InlineError message={synError} onDismiss={() => setSynError(null)} />}
        </Card>

        <Card title="Import a ZIP dataset" icon={<FileArchive size={16} />} subtitle="Bring labelled audio you already have. The archive is validated and extracted locally; nothing is uploaded.">
          <div className="param-grid">
            <div className="field field-wide">
              <label className="field-label" htmlFor="ds-zip">ZIP archive</label>
              <input
                key={fileInputKey}
                id="ds-zip"
                className="input input-file"
                type="file"
                accept=".zip,application/zip"
                onChange={(event) => setZipFile(event.target.files?.[0] ?? null)}
              />
              <p className="field-hint">{zipFile ? "Selected: " + zipFile.name + " (" + Math.ceil(zipFile.size / 1024) + " KB)" : "Maximum 300 MB compressed and 400 MB extracted; at most 600 audio files."}</p>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ds-zip-name">Dataset name (optional)</label>
              <input id="ds-zip-name" className="input" value={zipName} onChange={(event) => setZipName(event.target.value)} maxLength={120} placeholder="Defaults to the archive filename" />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="ds-zip-desc">Description (optional)</label>
              <input id="ds-zip-desc" className="input" value={zipDesc} onChange={(event) => setZipDesc(event.target.value)} maxLength={300} />
            </div>
          </div>
          <details className="details" style={{ marginTop: 10 }}>
            <summary><Info size={13} style={{ verticalAlign: "-2px", marginRight: 5 }} aria-hidden />Required ZIP structure and manifest format</summary>
            <div className="details-body small">
              <p>Place <span className="mono">manifest.csv</span> next to the audio folders (or inside one top-level folder with its audio; a single wrapping folder is supported). The CSV must have at least the columns <span className="mono">path</span> and <span className="mono">label</span>:</p>
              <pre className="code-block">manifest.csv{"\n"}audio/yes_001.wav,yes{"\n"}audio/yes_002.wav,yes{"\n"}audio/no_001.wav,no{"\n"}…</pre>
              <ul className="tight-list">
                <li><span className="mono">path</span> is relative to the folder containing manifest.csv and uses forward slashes.</li>
                <li>Accepted audio extensions match the app's import list (WAV, FLAC, OGG, MP3, M4A). Compressed files need FFmpeg for later feature extraction.</li>
                <li>At least 6 valid manifest rows and at least 2 distinct labels are required. Duplicate or missing paths are skipped; rows with empty label or path are ignored.</li>
                <li>Labels are trimmed and limited to 80 characters. Every class should have several examples; classes with fewer than two items can make per-class splits fail for training.</li>
                <li>Paths that are absolute or contain <span className="mono">..</span> are rejected. <span className="mono">__MACOSX</span> and <span className="mono">._</span> metadata entries are ignored.</li>
              </ul>
            </div>
          </details>
          <div className="run-bar">
            <Button variant="primary" icon={<Upload size={15} />} busy={importing} disabled={importing || !zipFile} onClick={() => void importZip()}>{importing ? "Validating and importing…" : "Import ZIP dataset"}</Button>
          </div>
          {zipError && <InlineError message={zipError} onDismiss={() => setZipError(null)} />}
        </Card>
      </div>

      <div className="pipeline-layout">
        <div className="stack">
          {!selectedId && list.data && list.data.items.length === 0 && (
            <Card>
              <EmptyState icon={<FolderOpen size={22} />} title="No datasets yet">Create a synthetic dataset or import a labelled ZIP above. Datasets appear here and become available in ML Experiments.</EmptyState>
            </Card>
          )}
          {selectedId && detail.error && !shown && <InlineError message={detail.error} />}
          {selectedId && detail.loading && !shown && <Spinner label="Loading dataset…" />}
          {shown && (
            <>
              {deleteError && <InlineError message={deleteError} onDismiss={() => setDeleteError(null)} />}
              <Card
                title={shown.name}
                icon={<Database size={16} />}
                subtitle={shown.description || "No description"}
                actions={<div className="btn-row wrap">{shown.is_synthetic ? <Badge tone="warn">synthetic · pipeline verification only</Badge> : <Badge tone="good">imported corpus</Badge>}<Badge tone="neutral">{shown.item_count} items · {shown.label_count} classes</Badge><Button size="sm" variant="danger" icon={<Trash2 size={13} />} busy={deleting} disabled={deleting} onClick={() => void removeDataset()}>Delete dataset</Button></div>}
              >
                {shown.provenance_note && <Notice tone={shown.is_synthetic ? "warn" : "info"} title={shown.is_synthetic ? "Synthetic provenance" : "Provenance"}>{shown.provenance_note}</Notice>}
                <dl className="kv-list kv-2col">
                  <KV label="Dataset ID"><span className="mono small">{shown.id}</span></KV>
                  <KV label="Source">{shown.source}</KV>
                  <KV label="Created">{formatClock(shown.created_at)}</KV>
                  <KV label="Classes ({shown.label_count})">{shown.classes.join(", ")}</KV>
                  <KV label="Stored under"><span className="mono small break">{shown.path}</span></KV>
                  <KV label="Items">{shown.item_count}</KV>
                </dl>

                <h3 className="subhead">Class distribution</h3>
                <DistributionBars items={shown.class_distribution.map((item) => ({ label: item.label, count: item.count }))} unit="items" />
                {shown.class_distribution.some((item) => item.count < 4) && (
                  <p className="inline-note warn">At least one class has fewer than 4 items. With a held-out test split plus validation split, such classes may not yield enough examples for training or a meaningful per-class metric.</p>
                )}
              </Card>

              <Card title="Manifest" icon={<FolderOpen size={16} />} subtitle={"Files belonging to this dataset" + (shown.items ? " (" + shown.items.length + " shown)" : "")}>
                {shown.items && shown.items.length > 0 ? (
                  <>
                    <div className="table-wrap table-scroll">
                      <table className="table table-compact">
                        <thead><tr><th>#</th><th>Path (relative to dataset folder)</th><th>Label</th></tr></thead>
                        <tbody>
                          {shown.items.slice(0, 300).map((item, index) => (
                            <tr key={item.path + index}><td className="mono">{index + 1}</td><td className="mono small">{item.path}</td><td><Badge tone="info">{item.label}</Badge></td></tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {shown.items.length > 300 && <p className="dim small">Showing the first 300 of {shown.items.length} manifest rows.</p>}
                  </>
                ) : (
                  <p className="dim">Manifest rows are not included in this response.</p>
                )}
              </Card>
            </>
          )}
        </div>

        <Card title={"All datasets (" + (list.data?.count ?? 0) + ")"} icon={<FolderOpen size={16} />} subtitle="Newest first. Select one to see its manifest and distribution.">
          {list.error && <InlineError message={list.error} />}
          {list.loading && !list.data && <Spinner label="Loading datasets…" />}
          {list.data && list.data.items.length === 0 && <p className="dim">No datasets yet.</p>}
          {list.data && list.data.items.length > 0 && (
            <ul className="item-list item-list-scroll">
              {list.data.items.map((item) => (
                <li key={item.id}>
                  <button type="button" className={"item-row" + (selectedId === item.id ? " is-active" : "")} onClick={() => setSelectedId(item.id)}>
                    <span className="item-main">
                      <strong>{item.name}</strong>
                      <span className="dim small">{item.item_count} items · {item.label_count} classes · {item.created_at ? formatClock(item.created_at) : ""}</span>
                      <span className="dim small clamp-1">{item.description || "No description"}</span>
                    </span>
                    <Badge tone={item.is_synthetic ? "warn" : "good"}>{item.is_synthetic ? "synthetic" : "zip"}</Badge>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="inline-note small">Deleting a dataset removes its folder under <span className="mono">data/datasets</span> (audio, manifest and cached features) and its database row. A dataset that experiments still use must have those experiments deleted first.</p>
        </Card>
      </div>
    </div>
  );
}
