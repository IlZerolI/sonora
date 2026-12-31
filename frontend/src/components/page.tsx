import type { ReactNode } from "react";
import { AudioLines, Upload } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Button, EmptyState, cx } from "./ui";

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h2 className="page-title">{title}</h2>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-head-actions">{actions}</div>}
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; icon?: ReactNode }[]; value: T; onChange: (id: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={value === tab.id}
          className={cx("tab", value === tab.id && "is-active")}
          onClick={() => onChange(tab.id)}
        >
          {tab.icon}
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/** Shown by pages that operate on the globally selected recording. */
export function NoAsset({ message }: { message?: string }) {
  const { uploading, uploadFile, assetsLoading } = useApp();
  const pick = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".wav,.mp3,.flac,.ogg,.m4a";
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) void uploadFile(file);
    };
    input.click();
  };
  if (assetsLoading) {
    return (
      <div className="card">
        <div className="card-body">
          <p className="dim">Loading the audio library…</p>
        </div>
      </div>
    );
  }
  return (
    <div className="card">
      <div className="card-body">
        <EmptyState
          icon={<AudioLines size={22} />}
          title="No recording selected"
          action={
            <Button variant="primary" icon={<Upload size={15} />} busy={uploading} onClick={pick}>
              Import audio
            </Button>
          }
        >
          {message ?? "Import a WAV, FLAC, OGG, MP3 or M4A file to begin. Originals are stored untouched; every processed result is written as a new 24-bit WAV."}
        </EmptyState>
      </div>
    </div>
  );
}

/** Compact asset identity strip used at the top of tool pages. */
export function AssetLine() {
  const { selected } = useApp();
  if (!selected) return null;
  return (
    <div className="asset-line">
      <span className="asset-line-dot" aria-hidden />
      <span className="asset-line-name">{selected.name}</span>
      <span className="mono dim">
        {selected.sample_rate.toLocaleString()} Hz · {selected.channels === 1 ? "mono" : selected.channels + " ch"} · {selected.duration.toFixed(2)} s · {selected.format}
      </span>
    </div>
  );
}
