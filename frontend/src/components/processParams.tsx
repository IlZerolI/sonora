import { useEffect, useState, type ReactNode } from "react";
import type { FilterSpec } from "../api/types";
import { Field, Toggle, cx } from "./ui";

// ------------------------------------------------------------------ option lists
export const WINDOWS = ["hann", "hamming", "blackman", "blackmanharris", "rect"];
export const FIR_WINDOWS = ["hamming", "hann", "blackman", "kaiser"];
export const FILTER_TYPES: { value: FilterSpec["type"]; label: string }[] = [
  { value: "lowpass", label: "Low-pass" },
  { value: "highpass", label: "High-pass" },
  { value: "bandpass", label: "Band-pass" },
  { value: "bandstop", label: "Band-stop" },
  { value: "notch", label: "Notch" },
];
export const FILTER_TYPE_LABEL: Record<string, string> = Object.fromEntries(FILTER_TYPES.map((item) => [item.value, item.label]));
export const RESAMPLE_RATES = [8000, 11025, 16000, 22050, 32000, 44100, 48000, 96000];

export const DEFAULT_FILTER_SPEC: FilterSpec = {
  family: "iir",
  type: "lowpass",
  cutoff_hz: 1000,
  cutoff_low_hz: 300,
  cutoff_high_hz: 3400,
  order: 4,
  q: 8,
  zero_phase: true,
  window: "hamming",
};

export interface OpMeta {
  type: string;
  label: string;
  description: string;
  kind: "transform" | "analysis";
}

export const PROCESS_OPS: OpMeta[] = [
  { type: "filter", label: "Filter", description: "IIR Butterworth or windowed-sinc FIR filter (low/high/band/stop/notch).", kind: "transform" },
  { type: "gain", label: "Gain", description: "Multiply the signal by a constant decibel gain.", kind: "transform" },
  { type: "normalize", label: "Normalize", description: "Scale peak amplitude to a target dBFS level.", kind: "transform" },
  { type: "fade", label: "Fade", description: "Linear fade-in and fade-out at the file edges.", kind: "transform" },
  { type: "trim", label: "Trim", description: "Cut the recording to a start/end time.", kind: "transform" },
  { type: "resample", label: "Resample", description: "Band-limited polyphase resampling to a new sample rate.", kind: "transform" },
  { type: "channels", label: "Channels", description: "Downmix to mono or duplicate mono to stereo.", kind: "transform" },
  { type: "noise_reduce", label: "Noise reduce", description: "Experimental spectral gating from a noise-profile region.", kind: "transform" },
  { type: "segment", label: "Segment", description: "Energy-based activity detection; reports active intervals.", kind: "analysis" },
  { type: "extract_features", label: "Features", description: "Extract the fixed 49-dimensional MFCC + spectral feature vector.", kind: "analysis" },
  { type: "classify", label: "Classify (YAMNet)", description: "Score AudioSet sound events (needs the installed YAMNet model).", kind: "analysis" },
  { type: "export", label: "Export", description: "Write the working audio as a new 24-bit WAV asset.", kind: "analysis" },
];

export const OP_META: Record<string, OpMeta> = Object.fromEntries(PROCESS_OPS.map((item) => [item.type, item]));

export function defaultParams(type: string): Record<string, unknown> {
  switch (type) {
    case "gain":
      return { gain_db: -3 };
    case "normalize":
      return { target_dbfs: -1 };
    case "fade":
      return { fade_in_s: 0.05, fade_out_s: 0.05 };
    case "trim":
      return { start_s: 0, end_s: null };
    case "resample":
      return { target_sample_rate: 16000 };
    case "channels":
      return { mode: "mono" };
    case "filter":
      return { ...DEFAULT_FILTER_SPEC };
    case "noise_reduce":
      return { noise_start_s: 0, noise_end_s: 0.3, reduction_db: 12, sensitivity: 1.5 };
    case "segment":
      return { threshold_dbfs: -40, min_silence_s: 0.2, min_segment_s: 0.1 };
    case "extract_features":
      return { n_mfcc: 20 };
    case "classify":
      return { top_k: 5, timeline: false };
    case "export":
      return {};
    default:
      return {};
  }
}

export function specFromParams(params: Record<string, unknown>): FilterSpec {
  const type = String(params.type ?? "lowpass");
  const family = String(params.family ?? "iir") === "fir" ? "fir" : "iir";
  return {
    family,
    type: (FILTER_TYPES.some((item) => item.value === type) ? type : "lowpass") as FilterSpec["type"],
    cutoff_hz: Number(params.cutoff_hz ?? 1000),
    cutoff_low_hz: Number(params.cutoff_low_hz ?? 300),
    cutoff_high_hz: Number(params.cutoff_high_hz ?? 3400),
    order: params.order === null || params.order === undefined ? (family === "iir" ? 4 : 101) : Number(params.order),
    q: Number(params.q ?? 8),
    zero_phase: params.zero_phase !== false,
    window: String(params.window ?? "hamming"),
  };
}

// ------------------------------------------------------------------ NumberInput
interface NumberInputProps {
  id?: string;
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  allowEmpty?: boolean;
  className?: string;
  ariaLabel?: string;
}

/** Text-backed numeric input: lets you type intermediate states ("-", "1.") while committing every valid number. */
export function NumberInput({ id, value, onChange, min, max, step, placeholder, allowEmpty = false, className, ariaLabel }: NumberInputProps) {
  const display = value === null || value === undefined || !Number.isFinite(value) ? "" : String(value);
  const [text, setText] = useState(display);
  useEffect(() => {
    const parsed = text.trim() === "" ? null : Number(text);
    const same = parsed === null ? (value === null || value === undefined) : parsed === value;
    if (!same) setText(display);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const handle = (next: string) => {
    setText(next);
    if (next.trim() === "") {
      if (allowEmpty) onChange(null);
      return;
    }
    const parsed = Number(next);
    if (!Number.isFinite(parsed)) return;
    if (min !== undefined && parsed < min) return;
    if (max !== undefined && parsed > max) return;
    onChange(parsed);
  };
  const invalid = text.trim() !== "" && (!Number.isFinite(Number(text)) || (min !== undefined && Number(text) < min) || (max !== undefined && Number(text) > max));
  return (
    <input
      id={id}
      className={cx("input mono", invalid && "is-invalid", className)}
      type="number"
      inputMode="decimal"
      value={text}
      min={min}
      max={max}
      step={step ?? "any"}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(event) => handle(event.target.value)}
      onBlur={() => {
        if (text.trim() === "" && !allowEmpty) setText(display);
        else if (text.trim() === "" && allowEmpty) onChange(null);
        else if (!Number.isFinite(Number(text))) setText(display);
      }}
    />
  );
}

export function NumField({ label, value, onChange, min, max, step, hint, suffix, allowEmpty, placeholder }: {
  label: ReactNode;
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  hint?: ReactNode;
  suffix?: string;
  allowEmpty?: boolean;
  placeholder?: string;
}) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <div className="input-affix">
          <NumberInput id={id} value={value} onChange={onChange} min={min} max={max} step={step} allowEmpty={allowEmpty} placeholder={placeholder} />
          {suffix && <span className="affix">{suffix}</span>}
        </div>
      )}
    </Field>
  );
}

export function SelectField({ label, value, onChange, options, hint }: {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string; disabled?: boolean }[];
  hint?: ReactNode;
}) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <select id={id} className="input select" value={value} onChange={(event) => onChange(event.target.value)}>
          {options.map((option) => (
            <option key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

// ------------------------------------------------------------------ FilterFields
export function FilterFields({ spec, onChange, sampleRate }: { spec: FilterSpec; onChange: (spec: FilterSpec) => void; sampleRate?: number }) {
  const patch = (next: Partial<FilterSpec>) => onChange({ ...spec, ...next });
  const nyquist = sampleRate ? sampleRate / 2 : null;
  const isBand = spec.type === "bandpass" || spec.type === "bandstop";
  const isNotch = spec.type === "notch";
  const orderValue = spec.order ?? (spec.family === "iir" ? 4 : 101);
  return (
    <div className="param-grid">
      <SelectField
        label="Family"
        value={spec.family}
        onChange={(value) => {
          const family = value as FilterSpec["family"];
          // Keep an order that is valid for the new family (IIR 1-12, FIR odd tap count).
          patch({ family, order: family === "fir" && (spec.order ?? 0) <= 12 ? 101 : family === "iir" && (spec.order ?? 0) > 12 ? 4 : orderValue, window: spec.window || "hamming" });
        }}
        options={[
          { value: "iir", label: "IIR · Butterworth (SOS)" },
          { value: "fir", label: "FIR · windowed sinc" },
        ]}
        hint="IIR: low order, nonlinear phase unless zero-phase. FIR: linear phase, more taps."
      />
      <SelectField label="Response" value={spec.type} onChange={(value) => patch({ type: value as FilterSpec["type"] })} options={FILTER_TYPES} />
      {isBand ? (
        <>
          <NumField label="Low cutoff" value={spec.cutoff_low_hz} onChange={(value) => patch({ cutoff_low_hz: value ?? 0 })} min={1} step={10} suffix="Hz" />
          <NumField label="High cutoff" value={spec.cutoff_high_hz} onChange={(value) => patch({ cutoff_high_hz: value ?? 0 })} min={1} step={10} suffix="Hz" />
        </>
      ) : (
        <NumField
          label={isNotch ? "Notch centre" : "Cutoff frequency"}
          value={spec.cutoff_hz}
          onChange={(value) => patch({ cutoff_hz: value ?? 0 })}
          min={1}
          step={10}
          suffix="Hz"
          hint={nyquist ? "Must stay below Nyquist (" + nyquist + " Hz) at this sample rate." : undefined}
        />
      )}
      {isNotch && <NumField label="Notch Q" value={spec.q} onChange={(value) => patch({ q: value ?? 1 })} min={0.2} step={0.5} hint="Higher Q = narrower notch (bandwidth = centre / Q)." />}
      <NumField
        label={spec.family === "iir" ? "Order (1–12)" : "Taps (odd, 3–4097)"}
        value={orderValue}
        onChange={(value) => patch({ order: value === null ? null : Math.round(value) })}
        min={spec.family === "iir" ? 1 : 3}
        max={spec.family === "iir" ? 12 : 4097}
        step={spec.family === "iir" ? 1 : 2}
        hint={spec.family === "iir" ? "A 4th-order IIR low-pass has a 24 dB/octave roll-off." : "Odd tap count is required for band filters; more taps = sharper transition."}
      />
      {spec.family === "fir" && (
        <SelectField label="Window" value={spec.window} onChange={(value) => patch({ window: value })} options={FIR_WINDOWS.map((w) => ({ value: w, label: w }))} hint="Kaiser uses β = 8.6 (about 85 dB stop-band attenuation)." />
      )}
      <div className="field field-wide">
        <Toggle
          checked={spec.zero_phase}
          onChange={(checked) => patch({ zero_phase: checked })}
          label="Zero-phase (forward–backward filtering)"
          hint="filtfilt applies the filter twice: the dB response doubles, phase shift is cancelled, and the signal edges are padded to reduce transients. Short signals fall back to a single pass."
        />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ NodeParamsFields
interface NodeParamsFieldsProps {
  type: string;
  params: Record<string, unknown>;
  onChange: (params: Record<string, unknown>) => void;
  sampleRate?: number;
  noiseRegion?: { start: number; end: number } | null;
  compact?: boolean;
}

export function NodeParamsFields({ type, params, onChange, sampleRate, noiseRegion }: NodeParamsFieldsProps) {
  const num = (key: string, fallback: number): number => (Number.isFinite(Number(params[key])) && params[key] !== null && params[key] !== undefined && params[key] !== "" ? Number(params[key]) : fallback);
  const set = (patch: Record<string, unknown>) => onChange({ ...params, ...patch });

  if (type === "filter") {
    return <FilterFields spec={specFromParams(params)} onChange={(next) => onChange({ ...params, ...next })} sampleRate={sampleRate} />;
  }
  if (type === "gain") {
    return (
      <div className="param-grid">
        <NumField label="Gain" value={num("gain_db", 0)} onChange={(value) => set({ gain_db: value ?? 0 })} step={0.5} suffix="dB" hint="Positive values boost; keep an eye on clipping (peak dBFS in the comparison)." />
      </div>
    );
  }
  if (type === "normalize") {
    return (
      <div className="param-grid">
        <NumField label="Target peak" value={num("target_dbfs", -1)} onChange={(value) => set({ target_dbfs: value ?? -1 })} min={-60} max={0} step={0.5} suffix="dBFS" hint="Scales the whole file so the highest sample sits at this level. −1 dBFS leaves headroom for later steps." />
      </div>
    );
  }
  if (type === "fade") {
    return (
      <div className="param-grid">
        <NumField label="Fade in" value={num("fade_in_s", 0)} onChange={(value) => set({ fade_in_s: value ?? 0 })} min={0} step={0.01} suffix="s" />
        <NumField label="Fade out" value={num("fade_out_s", 0)} onChange={(value) => set({ fade_out_s: value ?? 0 })} min={0} step={0.01} suffix="s" />
      </div>
    );
  }
  if (type === "trim") {
    const end = params.end_s === null || params.end_s === undefined || params.end_s === "" ? null : Number(params.end_s);
    return (
      <div className="param-grid">
        <NumField label="Start" value={num("start_s", 0)} onChange={(value) => set({ start_s: value ?? 0 })} min={0} step={0.01} suffix="s" />
        <NumField label="End (blank = file end)" value={end} onChange={(value) => set({ end_s: value })} min={0} step={0.01} suffix="s" allowEmpty placeholder="file end" />
      </div>
    );
  }
  if (type === "resample") {
    const rate = num("target_sample_rate", 16000);
    const options = RESAMPLE_RATES.includes(rate) ? RESAMPLE_RATES : [...RESAMPLE_RATES, rate].sort((a, b) => a - b);
    return (
      <div className="param-grid">
        <SelectField label="Target sample rate" value={String(rate)} onChange={(value) => set({ target_sample_rate: Number(value) })} options={options.map((r) => ({ value: String(r), label: r.toLocaleString() + " Hz" }))} hint="Uses band-limited polyphase resampling. Audio above the new Nyquist is removed." />
      </div>
    );
  }
  if (type === "channels") {
    return (
      <div className="param-grid">
        <SelectField label="Mode" value={String(params.mode ?? "mono")} onChange={(value) => set({ mode: value })} options={[{ value: "mono", label: "Downmix to mono (channel average)" }, { value: "stereo", label: "Duplicate to stereo" }]} />
      </div>
    );
  }
  if (type === "noise_reduce") {
    return (
      <div className="param-grid">
        <NumField label="Noise region start" value={num("noise_start_s", 0)} onChange={(value) => set({ noise_start_s: value ?? 0 })} min={0} step={0.05} suffix="s" />
        <NumField label="Noise region end" value={num("noise_end_s", 0.3)} onChange={(value) => set({ noise_end_s: value ?? 0.3 })} min={0} step={0.05} suffix="s" />
        <NumField label="Max reduction" value={num("reduction_db", 12)} onChange={(value) => set({ reduction_db: value ?? 12 })} min={0} max={60} step={1} suffix="dB" hint="Gain floor for gated time–frequency bins." />
        <NumField label="Sensitivity" value={num("sensitivity", 1.5)} onChange={(value) => set({ sensitivity: value ?? 1.5 })} min={0.1} step={0.1} hint="Threshold = noise magnitude × sensitivity. Higher = more aggressive." />
        {noiseRegion && (
          <div className="field field-wide">
            <button type="button" className="link-btn" onClick={() => set({ noise_start_s: Number(noiseRegion.start.toFixed(3)), noise_end_s: Number(noiseRegion.end.toFixed(3)) })}>
              Use stored noise profile ({noiseRegion.start.toFixed(2)} s – {noiseRegion.end.toFixed(2)} s)
            </button>
          </div>
        )}
        <p className="inline-note field-wide">Experimental: the region is assumed to contain noise only. Spectral gating can remove quiet detail and may add “musical noise”.</p>
      </div>
    );
  }
  if (type === "segment") {
    return (
      <div className="param-grid">
        <NumField label="Activity threshold" value={num("threshold_dbfs", -40)} onChange={(value) => set({ threshold_dbfs: value ?? -40 })} min={-100} max={0} step={1} suffix="dBFS" hint="20 ms frames below this RMS level count as silence." />
        <NumField label="Min silence gap" value={num("min_silence_s", 0.2)} onChange={(value) => set({ min_silence_s: value ?? 0.2 })} min={0} step={0.05} suffix="s" hint="Shorter silent gaps are merged inside one segment." />
        <NumField label="Min segment length" value={num("min_segment_s", 0.1)} onChange={(value) => set({ min_segment_s: value ?? 0.1 })} min={0} step={0.05} suffix="s" />
      </div>
    );
  }
  if (type === "extract_features") {
    return (
      <div className="param-grid">
        <NumField label="MFCC coefficients" value={num("n_mfcc", 20)} onChange={(value) => set({ n_mfcc: Math.round(value ?? 20) })} min={13} max={40} step={1} hint="Vector dimension = 2 × (n_mfcc − 1) MFCC statistics + 11 spectral statistics. At 20 MFCCs this is 49 dimensions." />
      </div>
    );
  }
  if (type === "classify") {
    return (
      <div className="param-grid">
        <NumField label="Top classes" value={num("top_k", 5)} onChange={(value) => set({ top_k: Math.round(value ?? 5) })} min={1} max={12} step={1} />
        <div className="field">
          <Toggle checked={params.timeline !== false} onChange={(checked) => set({ timeline: checked })} label="Build timeline" hint="Scores ~0.975 s windows every ~0.48 s. Off = single score over the first 30 s." />
        </div>
      </div>
    );
  }
  if (type === "export") {
    return <p className="inline-note">Writes the current working audio to a new 24-bit PCM WAV asset. If no export node is present, the pipeline still returns analysis but writes no file.</p>;
  }
  return null;
}
