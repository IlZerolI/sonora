import { describe, expect, it } from "vitest";
import type { Asset, Dataset, Experiment } from "../api/types";
import {
  datasetDeletedMessage,
  deleteDatasetPrompt,
  deleteExperimentPrompt,
  deleteRecordingPrompt,
  descendantIds,
  experimentDeletedMessage,
  plural,
  recordingDeletedMessage,
  uninstallModelPrompt,
} from "./library";

function asset(id: string, parentId: string | null = null): Asset {
  return { id, name: id + ".wav", parent_id: parentId } as unknown as Asset;
}

const DATASET = { id: "ds1", name: "Synthetic tones", item_count: 32 } as unknown as Dataset;

function experiment(status: string): Experiment {
  return { id: "ex1", name: "mfcc-baseline", status } as unknown as Experiment;
}

describe("descendantIds", () => {
  it("lists derived recordings breadth-first and ignores unrelated ones", () => {
    const assets = [
      asset("root"),
      asset("a", "root"),
      asset("b", "root"),
      asset("a1", "a"),
      asset("b1", "b"),
      asset("a2", "a1"),
      asset("other"),
      asset("other-child", "other"),
    ];
    expect(descendantIds(assets, "root")).toEqual(["a", "b", "a1", "b1", "a2"]);
    expect(descendantIds(assets, "other")).toEqual(["other-child"]);
    expect(descendantIds(assets, "missing")).toEqual([]);
  });

  it("terminates on a corrupt cycle instead of looping forever", () => {
    const assets = [asset("root", "child"), asset("child", "root")];
    expect(descendantIds(assets, "root")).toEqual(["child"]);
  });
});

describe("recording delete prompt and message", () => {
  const assets = [asset("root"), asset("c1", "root"), asset("c2", "root"), asset("g1", "c1")];

  it("counts every derived version that disappears with the recording", () => {
    const text = deleteRecordingPrompt(assets[0], assets);
    expect(text).toContain('Delete recording "root.wav"?');
    expect(text).toContain("3 derived versions made from it");
    expect(text).toContain("Job and pipeline run history are kept");
    expect(text).toContain("cannot be undone");
  });

  it("uses the singular and says when there are no derived versions", () => {
    const single = [asset("root"), asset("c1", "root")];
    expect(deleteRecordingPrompt(single[0], single)).toContain("1 derived version made from it");
    expect(deleteRecordingPrompt(asset("solo"), [asset("solo")])).toContain("It has no derived versions.");
  });

  it("summarises a deleted recording with its attached runs and freed space", () => {
    const message = recordingDeletedMessage("root.wav", {
      deleted: true, id: "root", name: "root.wav", deleted_asset_ids: ["root", "c1"], assets_deleted: 2,
      speech_runs_deleted: 1, classification_runs_deleted: 0, freed_bytes: 2048, files_missing: 0, note: "",
    });
    expect(message).toBe("Deleted 'root.wav': 2 recordings, 1 transcript removed · 2.0 KB freed.");
    expect(recordingDeletedMessage("solo", {
      deleted: true, id: "solo", name: "solo", deleted_asset_ids: ["solo"], assets_deleted: 1,
      speech_runs_deleted: 0, classification_runs_deleted: 0, freed_bytes: 0, files_missing: 0, note: "",
    })).toBe("Deleted 'solo': 1 recording removed.");
    expect(recordingDeletedMessage("busy", {
      deleted: true, id: "busy", name: "busy", deleted_asset_ids: ["busy"], assets_deleted: 1,
      speech_runs_deleted: 0, classification_runs_deleted: 2, freed_bytes: 0, files_missing: 0, note: "",
    })).toBe("Deleted 'busy': 1 recording, 2 classification runs removed.");
  });
});

describe("dataset delete prompt and message", () => {
  it("mentions the folder contents, the experiment guard and the undo warning", () => {
    const text = deleteDatasetPrompt(DATASET);
    expect(text).toContain('Delete dataset "Synthetic tones"?');
    expect(text).toContain("32 audio clips, manifest and cached features");
    expect(text).toContain("delete those experiments first");
    expect(text).toContain("cannot be undone");
  });

  it("summarises removed files and freed bytes", () => {
    const message = datasetDeletedMessage("Synthetic tones", { deleted: true, id: "ds1", name: "Synthetic tones", files_removed: 33, freed_bytes: 3 * 1024 * 1024, note: "" });
    expect(message).toBe("Deleted dataset 'Synthetic tones': 33 files removed · 3.00 MB freed.");
    expect(datasetDeletedMessage("Empty", { deleted: true, id: "ds2", name: "Empty", files_removed: 1, freed_bytes: 0, note: "" })).toBe("Deleted dataset 'Empty': 1 file removed.");
  });
});

describe("experiment delete prompt and message", () => {
  it("mentions the model artifact only for completed experiments", () => {
    const completed = deleteExperimentPrompt(experiment("completed"));
    expect(completed).toContain('Delete experiment "mfcc-baseline"?');
    expect(completed).toContain("model artifact (model.joblib, config.json)");
    expect(completed).toContain("dataset it was trained on is not changed");
    const failed = deleteExperimentPrompt(experiment("failed"));
    expect(failed).toContain("no model artifact was saved");
    expect(failed).not.toContain("model.joblib");
  });

  it("formats freed space when there is any", () => {
    expect(experimentDeletedMessage("mfcc-baseline", { deleted: true, id: "ex1", name: "mfcc-baseline", freed_bytes: 4096, note: "" })).toBe("Deleted experiment 'mfcc-baseline' · 4.0 KB freed.");
    expect(experimentDeletedMessage("failed-run", { deleted: true, id: "ex2", name: "failed-run", freed_bytes: 0, note: "" })).toBe("Deleted experiment 'failed-run'.");
  });
});

describe("uninstallModelPrompt", () => {
  it("names the model, the freed size and that saved runs are kept", () => {
    const text = uninstallModelPrompt("whisper-tiny", 75.3);
    expect(text).toContain("Remove whisper-tiny?");
    expect(text).toContain("(75.3 MB freed)");
    expect(text).toContain("Saved transcripts and classification runs are kept.");
    expect(text).not.toContain("cannot be undone");
  });

  it("omits the size when it is unknown", () => {
    expect(uninstallModelPrompt("YAMNet", 0)).not.toContain("MB freed");
    expect(uninstallModelPrompt("YAMNet", 0)).toContain("data/models.");
  });
});

describe("plural", () => {
  it("picks the singular only for exactly one", () => {
    expect(plural(0, "file")).toBe("0 files");
    expect(plural(1, "file")).toBe("1 file");
    expect(plural(2, "file")).toBe("2 files");
    expect(plural(2, "derived version")).toBe("2 derived versions");
    expect(plural(2, "class", "classes")).toBe("2 classes");
  });
});