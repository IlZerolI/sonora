// Pure helpers behind the delete and uninstall actions in the UI: which recordings go away
// together, and exactly what the confirmation dialogs and success messages say.
import type { Asset, Dataset, DeleteAssetResult, DeleteDatasetResult, DeleteExperimentResult, Experiment } from "../api/types";
import { formatBytes, formatNumber } from "./format";

export function plural(count: number, singular: string, pluralForm?: string): string {
  return count + " " + (count === 1 ? singular : pluralForm ?? singular + "s");
}

/** Ids of every recording derived (directly or indirectly) from `rootId`, breadth-first. */
export function descendantIds(assets: Asset[], rootId: string): string[] {
  const seen = new Set<string>([rootId]);
  const ordered: string[] = [];
  let frontier = [rootId];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const asset of assets) {
      if (asset.parent_id !== null && frontier.includes(asset.parent_id) && !seen.has(asset.id)) {
        seen.add(asset.id);
        ordered.push(asset.id);
        next.push(asset.id);
      }
    }
    frontier = next;
  }
  return ordered;
}

export function deleteRecordingPrompt(asset: Asset, assets: Asset[]): string {
  const descendants = descendantIds(assets, asset.id).length;
  return [
    'Delete recording "' + asset.name + '"?',
    "",
    "This permanently removes the audio file together with every transcript and classification run attached to it.",
    descendants === 0
      ? "It has no derived versions."
      : "This also deletes " + plural(descendants, "derived version") + " made from it, with their audio files.",
    "Job and pipeline run history are kept; datasets, experiments and saved pipelines are not affected. This cannot be undone.",
  ].join("\n");
}

export function recordingDeletedMessage(name: string, result: DeleteAssetResult): string {
  const parts: string[] = [plural(result.assets_deleted, "recording")];
  if (result.speech_runs_deleted > 0) parts.push(plural(result.speech_runs_deleted, "transcript"));
  if (result.classification_runs_deleted > 0) parts.push(plural(result.classification_runs_deleted, "classification run"));
  const freed = result.freed_bytes > 0 ? " · " + formatBytes(result.freed_bytes) + " freed" : "";
  return "Deleted '" + name + "': " + parts.join(", ") + " removed" + freed + ".";
}

export function deleteDatasetPrompt(dataset: Dataset): string {
  return [
    'Delete dataset "' + dataset.name + '"?',
    "",
    "This permanently removes the dataset folder under data/datasets (" + plural(dataset.item_count, "audio clip") + ", manifest and cached features) and its database record. This cannot be undone.",
    "If experiments were trained on it, delete those experiments first.",
  ].join("\n");
}

export function datasetDeletedMessage(name: string, result: DeleteDatasetResult): string {
  const freed = result.freed_bytes > 0 ? " · " + formatBytes(result.freed_bytes) + " freed" : "";
  return "Deleted dataset '" + name + "': " + plural(result.files_removed, "file") + " removed" + freed + ".";
}

export function deleteExperimentPrompt(experiment: Experiment): string {
  return [
    'Delete experiment "' + experiment.name + '"?',
    "",
    experiment.status === "completed"
      ? "This permanently removes its record, saved metrics and model artifact (model.joblib, config.json)."
      : "This permanently removes its record; no model artifact was saved.",
    "The dataset it was trained on is not changed. This cannot be undone.",
  ].join("\n");
}

export function experimentDeletedMessage(name: string, result: DeleteExperimentResult): string {
  const freed = result.freed_bytes > 0 ? " · " + formatBytes(result.freed_bytes) + " freed" : "";
  return "Deleted experiment '" + name + "'" + freed + ".";
}

export function uninstallModelPrompt(label: string, installedMb: number): string {
  const size = installedMb > 0 ? " (" + formatNumber(installedMb, 1) + " MB freed)" : "";
  return [
    "Remove " + label + "?",
    "",
    "This deletes the downloaded model files from data/models" + size + ". Saved transcripts and classification runs are kept.",
    "You can install the model again later; the download will be needed again.",
  ].join("\n");
}