import { useEffect, useState } from "react";
import { Binary, Info } from "lucide-react";
import type { Spectrogram } from "../api/types";
import { AssetLine, NoAsset, PageHeader } from "../components/page";
import { NumField, SelectField, WINDOWS } from "../components/processParams";
import { SpectrogramView, type SpectrogramParams } from "../components/SpectrogramView";
import { Badge, Card, Notice, Segmented, Stat } from "../components/ui";
import { formatHz, formatSeconds } from "../lib/format";
import { useDebounced } from "../lib/hooks";
import { useApp } from "../state/AppContext";

const DEFAULTS: SpectrogramParams = {
  n_fft: 2048,
  hop_length: 512,
  window: "hann",
  scale: "log",
  representation: "db",
  n_mels: 96,
  fmin: 0,
  fmax: null,
  dynamic_range_db: 80,
};

export function SpectrogramPage() {
  const { selected } = useApp();
  const [params, setParams] = useState<SpectrogramParams>(DEFAULTS);
  const [meta, setMeta] = useState<Spectrogram | null>(null);
  const debounced = useDebounced(params, 300);
  // When the recording changes the component refetches; drop stale meta until the new matrix arrives.
  useEffect(() => setMeta(null), [selected?.id]);
  const patch = (next: Partial<SpectrogramParams>) => setParams((prev) => ({ ...prev, ...next }));
  const isMel = debounced.scale === "mel";
  const nyquist = selected ? selected.sample_rate / 2 : null;

  return (
    <div className="page-inner">
      <PageHeader title="Spectrogram" subtitle="See how energy is distributed across time and frequency. Hover the plot for exact time, frequency and value readouts." actions={selected ? <AssetLine /> : undefined} />
      {!selected ? (
        <NoAsset message="Import or select a recording to compute its spectrogram." />
      ) : (
        <>
          <Card title="Display parameters" icon={<Binary size={16} />} subtitle="Changing a parameter re-requests the spectrogram from the backend; the image is a rendered matrix, not a decorative picture.">
            <div className="param-grid">
              <div className="field field-wide">
                <span className="field-label">Frequency scale</span>
                <Segmented
                  ariaLabel="Frequency scale"
                  value={params.scale}
                  onChange={(value) => patch({ scale: value })}
                  options={[
                    { value: "linear", label: "Linear", title: "STFT magnitude with evenly spaced frequency rows" },
                    { value: "log", label: "Log", title: "Log-spaced frequency rows" },
                    { value: "mel", label: "Mel", title: "Mel filterbank energies (perceptual scale)" },
                  ]}
                />
                <p className="field-hint">{isMel ? "Mel scale pools the STFT into perceptual bands; n_mels and fmin/fmax control the filterbank." : "STFT bins are resampled onto evenly spaced rows in the chosen scale for display. The axis labels reflect the real bin frequencies."}</p>
              </div>
              <div className="field field-wide">
                <span className="field-label">Representation</span>
                <Segmented
                  ariaLabel="Representation"
                  value={params.representation}
                  onChange={(value) => patch({ representation: value })}
                  options={[
                    { value: "db", label: "dB", title: "20·log10 of magnitude, clipped to the dynamic range" },
                    { value: "magnitude", label: "Magnitude", title: "Linear STFT magnitude" },
                    { value: "power", label: "Power", title: "Squared magnitude" },
                  ]}
                />
                <p className="field-hint">dB view clips everything below max − dynamic range so quiet detail becomes visible. Magnitude and power views are linear.</p>
              </div>
              <SelectField label="FFT size (n_fft)" value={String(params.n_fft)} onChange={(value) => patch({ n_fft: Number(value) })} options={[256, 512, 1024, 2048, 4096, 8192, 16384].map((value) => ({ value: String(value), label: value.toLocaleString() + " samples" }))} hint="Larger = finer frequency resolution, coarser time resolution." />
              <NumField label="Hop length" value={params.hop_length} onChange={(value) => patch({ hop_length: Math.max(1, Math.round(value ?? 512)) })} min={1} max={16384} step={64} suffix="samples" hint="Samples between successive frames. The backend may raise a too-small hop to keep the image manageable; the effective value is reported below the plot." />
              <SelectField label="Window" value={params.window} onChange={(value) => patch({ window: value })} options={WINDOWS.map((value) => ({ value, label: value }))} hint="Applied to each frame before the FFT." />
              <NumField label="Dynamic range" value={params.dynamic_range_db} onChange={(value) => patch({ dynamic_range_db: value ?? 80 })} min={10} max={160} step={5} suffix="dB" hint="Only affects the dB representation." />
              <NumField label="Mel bands" value={params.n_mels} onChange={(value) => patch({ n_mels: Math.round(value ?? 96) })} min={8} max={256} step={8} hint="Used only on the mel scale." />
              <NumField label="Min frequency" value={params.fmin} onChange={(value) => patch({ fmin: value ?? 0 })} min={0} step={10} suffix="Hz" />
              <NumField label="Max frequency (blank = Nyquist)" value={params.fmax} onChange={(value) => patch({ fmax: value })} min={1} step={100} suffix="Hz" allowEmpty placeholder={nyquist ? String(nyquist) : "Nyquist"} hint={nyquist ? "Nyquist for this recording is " + formatHz(nyquist) + "." : undefined} />
            </div>
            <div className="btn-row" style={{ marginTop: 12 }}>
              <button type="button" className="link-btn" onClick={() => setParams(DEFAULTS)}>Reset to defaults</button>
            </div>
          </Card>

          <Card
            title="Spectrogram"
            icon={<Binary size={16} />}
            subtitle={(debounced.scale === "linear" ? "Linear frequency" : debounced.scale === "log" ? "Log frequency" : "Mel") + " · " + debounced.representation + " representation"}
            actions={<Badge tone="accent">magma palette</Badge>}
          >
            <SpectrogramView assetId={selected.id} params={debounced} displayHeight={440} onData={setMeta} />
          </Card>

          {meta && (
            <div className="stat-grid stat-grid-4">
              <Stat label="Frequency resolution" value={formatHz(meta.frequency_resolution_hz)} sub={"n_fft " + meta.n_fft.toLocaleString() + " at " + meta.sample_rate.toLocaleString() + " Hz"} />
              <Stat label="Time resolution" value={Math.round(meta.time_resolution_s * 1000) + " ms"} sub={"hop " + meta.effective_hop_length + " samples"} />
              <Stat label="Window length" value={formatSeconds(meta.window_duration_s, 3)} sub={meta.window + " window"} />
              <Stat label="Frames analysed" value={meta.frames.toLocaleString()} sub={"bins " + meta.bins.toLocaleString() + (meta.fmax ? " · up to " + formatHz(meta.fmax) : "")} />
            </div>
          )}

          <Notice tone="info" title="Reading the plot">
            Time runs left to right and frequency bottom to top. Brighter colours mean more energy at that time–frequency cell. Use the mel scale to approximate human pitch perception, and the log scale for a finer low-frequency view. Hovering shows the exact matrix cell and its value.
            <div style={{ marginTop: 6 }} className="dim">
              <Info size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} aria-hidden />
              Resolution limits are physical: a 2048-sample window at 22.05 kHz spans about 93 ms and gives 10.8 Hz bins. Short transients smear across the window and closely spaced tones merge in short windows.
            </div>
          </Notice>
        </>
      )}
    </div>
  );
}
