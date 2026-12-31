import { useState } from "react";
import { Activity, BarChart3, CircleGauge, ListMusic, Play, Waves } from "lucide-react";
import { api } from "../api/client";
import { LineChart, MfccBars } from "../components/charts";
import { NumField, SelectField } from "../components/processParams";
import { AssetLine, NoAsset, PageHeader, Tabs } from "../components/page";
import { Badge, Button, Card, InlineError, KV, Notice, Spinner, Stat, Toggle } from "../components/ui";
import { WINDOWS } from "../components/processParams";
import { formatDb, formatDbfs, formatHz, formatNumber, formatPercent, formatSeconds } from "../lib/format";
import { useAsync, useDebounced } from "../lib/hooks";
import { useApp } from "../state/AppContext";

type Tab = "levels" | "spectrum" | "features" | "segments";

const N_FFTS = [512, 1024, 2048, 4096, 8192, 16384];

export function SignalAnalysis() {
  const { selected, detail, play } = useApp();
  const [tab, setTab] = useState<Tab>("levels");
  const steps = [
    { id: "levels" as Tab, label: "Levels & SNR", icon: <CircleGauge size={14} /> },
    { id: "spectrum" as Tab, label: "Spectrum", icon: <BarChart3 size={14} /> },
    { id: "features" as Tab, label: "Spectral features", icon: <Activity size={14} /> },
    { id: "segments" as Tab, label: "Activity segments", icon: <ListMusic size={14} /> },
  ];
  return (
    <div className="page-inner">
      <PageHeader title="Signal Analysis" subtitle="Objective measurements from the decoded samples: levels, frequency content, spectral shape and activity." actions={selected ? <AssetLine /> : undefined} />
      {!selected ? (
        <NoAsset message="Import or select a recording to analyse its levels, spectrum, spectral features and active regions." />
      ) : (
        <>
          <Tabs tabs={steps} value={tab} onChange={setTab} />
          {tab === "levels" && <LevelsTab assetId={selected.id} detailStats={detail && detail.id === selected.id ? detail.stats : undefined} />}
          {tab === "spectrum" && <SpectrumTab assetId={selected.id} />}
          {tab === "features" && <FeaturesTab assetId={selected.id} />}
          {tab === "segments" && <SegmentsTab assetId={selected.id} onPlay={(start, end) => play(start, end)} />}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Levels
function LevelsTab({ assetId, detailStats }: { assetId: string; detailStats?: import("../api/types").AmplitudeStats }) {
  const { noiseRegion, setNoiseRegion, toast } = useApp();
  const noise = noiseRegion && noiseRegion.assetId === assetId ? noiseRegion : null;
  const [useRef, setUseRef] = useState(false);
  const stats = useAsync(
    () => api.stats(assetId, useRef && noise ? { noise_start_s: noise.start, noise_end_s: noise.end } : {}),
    [assetId, useRef, noise?.start, noise?.end],
    true,
  );
  const data = stats.data ?? (useRef && noise ? null : detailStats) ?? null;

  return (
    <div className="stack">
      <Card
        title="Reference-based SNR (optional)"
        icon={<Waves size={16} />}
        subtitle="A noise-only region gives an SNR estimate grounded in your own recording instead of a heuristic."
        actions={noise ? <Button size="sm" variant="subtle" onClick={() => { setNoiseRegion(null); setUseRef(false); toast("info", "Noise profile cleared."); }}>Clear profile</Button> : undefined}
      >
        {noise ? (
          <div className="stack-sm">
            <Toggle
              checked={useRef}
              onChange={setUseRef}
              label={"Use noise profile " + formatSeconds(noise.start, 2) + " – " + formatSeconds(noise.end, 2) + " as the noise reference"}
              hint="Store a noise-only region from Workspace (drag a selection → Store noise profile). All SNR figures below are recomputed by the backend."
            />
            {useRef && <p className="inline-note">Noise reference is assumed to contain no target signal. Treat the result as an estimate for this specific region, not a universal quality score.</p>}
          </div>
        ) : (
          <p className="dim">No noise profile stored for this recording. In Workspace, drag across a noise-only region (silence, room tone, hiss) and press “Store noise profile”, then return here. Without a profile SONORA reports only its heuristic time-domain SNR estimate and labels it as such.</p>
        )}
      </Card>

      {stats.error && <InlineError message={stats.error} onDismiss={undefined} />}

      {!data ? (
        <Spinner label="Measuring levels…" />
      ) : (
        <>
          <div className="stat-grid stat-grid-4">
            <Stat label="Peak" value={formatDbfs(data.overall.peak_dbfs)} sub={"linear " + data.overall.peak.toFixed(4)} tone={data.overall.clipping_detected ? "bad" : undefined} />
            <Stat label="RMS" value={formatDbfs(data.overall.rms_dbfs)} sub={"linear " + data.overall.rms.toFixed(4)} />
            <Stat label="Crest factor" value={formatDb(data.overall.crest_factor_db)} sub={"peak-to-RMS linear " + formatNumber(data.overall.crest_factor, 2)} />
            <Stat label="DC offset" value={formatNumber(data.overall.dc_offset, 6)} sub={"mean " + formatNumber(data.overall.mean, 6)} />
            <Stat label="Dynamic range" value={formatDb(data.overall.dynamic_range_p95_p10_db)} sub="P95 − P10 sample amplitude" />
            <Stat label="Peak-to-RMS" value={formatDb(data.overall.peak_to_rms_db)} sub="difference of dB levels" />
            <Stat label="Clipped samples" value={data.overall.clipped_samples.toLocaleString()} sub={formatPercent(data.overall.clipped_ratio * 100, 4)} tone={data.overall.clipping_detected ? "bad" : "good"} />
            <Stat label="SNR estimate" value={data.snr.estimate_db === null ? "n/a" : formatDb(data.snr.estimate_db)} sub={data.snr.is_reference_based ? "reference-based" : "heuristic"} tone={data.snr.is_reference_based ? "good" : undefined} />
          </div>

          <div className="grid-2">
            <Card title="SNR details" icon={<CircleGauge size={16} />}>
              <dl className="kv-list">
                <KV label="Method">{data.snr.method}</KV>
                <KV label="Reference-based">{data.snr.is_reference_based ? <Badge tone="good">yes</Badge> : <Badge tone="neutral">no</Badge>}</KV>
                {data.snr.noise_floor_dbfs !== undefined && <KV label="Noise floor">{formatDbfs(data.snr.noise_floor_dbfs)}</KV>}
                {data.snr.noise_region_s && <KV label="Noise region">{formatSeconds(data.snr.noise_region_s[0], 3)} – {formatSeconds(data.snr.noise_region_s[1], 3)}</KV>}
                {data.snr.note && <KV label="Note">{data.snr.note}</KV>}
              </dl>
              {!data.snr.is_reference_based && (
                <Notice tone="warn" title="Heuristic estimate">
                  Without a stored noise profile this value is derived from the signal statistics themselves. It is not a calibrated measurement — store a noise-only region to get a reference-based estimate.
                </Notice>
              )}
            </Card>

            <Card title="Silence & gaps" icon={<Activity size={16} />}>
              <dl className="kv-list">
                <KV label="Silence threshold">{formatDbfs(data.silence.threshold_dbfs)} · {data.silence.frame_ms} ms frames</KV>
                <KV label="Silent time">{formatSeconds(data.silence.silent_seconds, 3)} ({formatPercent(data.silence.silent_ratio * 100, 1)} of duration)</KV>
                <KV label="Silent intervals">{data.silence.intervals.length}</KV>
              </dl>
              {data.silence.intervals.length > 0 && (
                <div className="chip-wrap" style={{ marginTop: 10 }}>
                  {data.silence.intervals.slice(0, 40).map((interval, index) => (
                    <span className="chip mono" key={index}>{interval[0].toFixed(2)}–{interval[1].toFixed(2)} s</span>
                  ))}
                  {data.silence.intervals.length > 40 && <span className="chip">+{data.silence.intervals.length - 40} more</span>}
                </div>
              )}
            </Card>
          </div>

          <Card title="Per-channel statistics" icon={<BarChart3 size={16} />} subtitle={"Sample rate " + data.sample_rate.toLocaleString() + " Hz · duration " + formatSeconds(data.duration, 3)}>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr><th>Channel</th><th>Peak (dBFS)</th><th>RMS (dBFS)</th><th>Mean / DC</th><th>Crest (dB)</th><th>Clipped samples</th></tr>
                </thead>
                <tbody>
                  {data.channels.map((channel) => (
                    <tr key={channel.channel}>
                      <td>CH {channel.channel + 1}</td>
                      <td className="mono">{formatDbfs(channel.peak_dbfs)}</td>
                      <td className="mono">{formatDbfs(channel.rms_dbfs)}</td>
                      <td className="mono">{formatNumber(channel.mean, 6)}</td>
                      <td className="mono">{formatNumber(channel.crest_factor_db, 2)}</td>
                      <td className="mono">{channel.clipped_samples.toLocaleString()} ({formatPercent(channel.clipped_ratio * 100, 4)})</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Spectrum
function SpectrumTab({ assetId }: { assetId: string }) {
  const [nFft, setNFft] = useState(4096);
  const [window, setWindow] = useState("hann");
  const [logFreq, setLogFreq] = useState(false);
  const [points, setPoints] = useState(1200);
  const debouncedPoints = useDebounced(points, 250);
  const spectrum = useAsync(() => api.spectrum(assetId, { n_fft: nFft, window, log_freq: logFreq, points: debouncedPoints }), [assetId, nFft, window, logFreq, debouncedPoints]);

  return (
    <div className="stack">
      <Card title="Averaged magnitude spectrum" icon={<BarChart3 size={16} />} subtitle="Welch-style averaged periodogram of the whole file (Hann-windowed frames, 50% overlap), shown in dBFS.">
        <div className="param-grid">
          <SelectField label="FFT size" value={String(nFft)} onChange={(value) => setNFft(Number(value))} options={N_FFTS.map((value) => ({ value: String(value), label: value.toLocaleString() + " samples" }))} hint={spectrum.data ? "Resolution " + formatNumber(spectrum.data.frequency_resolution_hz, 2) + " Hz" : undefined} />
          <SelectField label="Window" value={window} onChange={setWindow} options={WINDOWS.map((value) => ({ value, label: value }))} />
          <NumField label="Display points" value={points} onChange={(value) => setPoints(Math.round(value ?? 1200))} min={64} max={4000} step={50} hint="Maximum number of frequency points returned for plotting." />
          <div className="field">
            <Toggle checked={logFreq} onChange={setLogFreq} label="Logarithmic frequency axis" hint="Spaces display points evenly on a log scale." />
          </div>
        </div>
        {spectrum.error && <InlineError message={spectrum.error} />}
        {spectrum.loading && !spectrum.data && <Spinner label="Computing spectrum…" />}
        {spectrum.data && (
          <>
            <LineChart
              series={[{
                name: "Magnitude (dBFS)",
                color: "#f5a524",
                fill: true,
                points: spectrum.data.freqs.map((freq, index) => [freq, spectrum.data!.magnitude_db[index]] as [number, number]),
              }]}
              xLog={logFreq}
              xFormat={formatHz}
              xLabel="Frequency (Hz)"
              yLabel="Magnitude (dBFS)"
              yFormat={(value) => formatNumber(value, 1)}
              height={340}
              markers={spectrum.data.peaks.slice(0, 8).map((peak) => ({ x: peak.frequency_hz, y: peak.magnitude_db, label: formatHz(peak.frequency_hz), color: "#4cc9f0" }))}
              ariaLabel="Averaged magnitude spectrum in dBFS with the strongest peaks labelled"
            />
            <div className="meta-row">
              <Badge tone="neutral">{spectrum.data.points.toLocaleString()} points</Badge>
              <Badge tone="neutral">n_fft {spectrum.data.n_fft.toLocaleString()}</Badge>
              <Badge tone="neutral">{spectrum.data.window} window</Badge>
              <Badge tone="neutral">{formatNumber(spectrum.data.frequency_resolution_hz, 2)} Hz resolution</Badge>
              {spectrum.data.truncated && <Badge tone="warn">truncated</Badge>}
            </div>
            {spectrum.data.truncated_note && <p className="inline-note warn">{spectrum.data.truncated_note}</p>}
            <h3 className="subhead">Strongest peaks</h3>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>#</th><th>Frequency</th><th>Magnitude (dBFS)</th><th>Linear</th></tr></thead>
                <tbody>
                  {spectrum.data.peaks.map((peak, index) => (
                    <tr key={index}><td className="mono">{index + 1}</td><td className="mono">{formatHz(peak.frequency_hz)} <span className="dim">({formatNumber(peak.frequency_hz, 1)} Hz)</span></td><td className="mono">{formatNumber(peak.magnitude_db, 2)}</td><td className="mono">{formatNumber(peak.magnitude, 6)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ Features
function FeaturesTab({ assetId }: { assetId: string }) {
  const [nMfcc, setNMfcc] = useState(20);
  const features = useAsync(() => api.features(assetId, { n_mfcc: nMfcc }), [assetId, nMfcc]);

  return (
    <div className="stack">
      <Card title="Feature extraction" icon={<Activity size={16} />} subtitle="Frame-level descriptors computed from an STFT, with the parameters used for every number shown.">
        <div className="param-grid">
          <NumField label="MFCC coefficients" value={nMfcc} onChange={(value) => setNMfcc(Math.round(value ?? 20))} min={13} max={40} step={1} hint="Averages and standard deviations are reported per coefficient; std uses population (ddof=0) over frames." />
        </div>
        {features.error && <InlineError message={features.error} />}
        {features.loading && !features.data && <Spinner label="Extracting features…" />}
        {features.data && (
          <>
            <div className="meta-row">
              <Badge tone="neutral">n_fft {features.data.parameters.n_fft}</Badge>
              <Badge tone="neutral">hop {features.data.parameters.hop_length}</Badge>
              <Badge tone="neutral">{features.data.parameters.window} window</Badge>
              <Badge tone="neutral">{features.data.frames} frames × {features.data.bins} bins</Badge>
              <Badge tone="neutral">{features.data.parameters.n_mels} mel bands</Badge>
              <Badge tone="neutral">{features.data.parameters.n_mfcc} MFCCs</Badge>
            </div>

            <div className="stat-grid stat-grid-3">
              {[
                ["Centroid", features.data.spectral.centroid_hz, "Hz", "power-weighted mean frequency"],
                ["Bandwidth", features.data.spectral.bandwidth_hz, "Hz", "power-weighted spread around centroid"],
                ["Roll-off 85%", features.data.spectral.rolloff85_hz, "Hz", "frequency below which 85% of power lies"],
                ["Flatness", features.data.spectral.flatness, "", "geometric / arithmetic mean of power spectrum"],
                ["Flux", features.data.spectral.flux, "", "frame-to-frame change of normalised magnitude"],
              ].map(([label, summary, unit]) => {
                const s = summary as { mean: number; std: number; min: number; max: number };
                return (
                  <Stat
                    key={String(label)}
                    label={String(label)}
                    value={(unit === "Hz" ? formatNumber(s.mean, 1) + " Hz" : formatNumber(s.mean, 4))}
                    sub={"std " + (unit === "Hz" ? formatNumber(s.std, 1) + " Hz" : formatNumber(s.std, 4)) + " · range " + formatNumber(s.min, unit === "Hz" ? 0 : 3) + " – " + formatNumber(s.max, unit === "Hz" ? 0 : 3)}
                  />
                );
              })}
              <Stat label="Zero-crossing rate" value={formatNumber(features.data.zero_crossing_rate, 4)} sub="fraction of adjacent sample pairs with a sign change" />
            </div>

            <LineChart
              series={[{ name: "Spectral centroid", color: "#4cc9f0", fill: true, points: features.data.centroid_series.time.map((time, index) => [time, features.data!.centroid_series.value[index]] as [number, number]) }]}
              xLabel="Time (s)"
              yLabel="Centroid (Hz)"
              yFormat={(value) => formatNumber(value, 0)}
              height={260}
              ariaLabel="Spectral centroid over time"
            />
          </>
        )}
      </Card>

      {features.data && (
        <>
          <Card title="MFCC statistics" icon={<BarChart3 size={16} />} subtitle="Mean (bar) and ±1 standard deviation (whisker) for each cepstral coefficient. c0 is dominated by overall loudness and is omitted from the plot.">
            <MfccBars items={features.data.mfcc} />
            <div className="table-wrap" style={{ marginTop: 12 }}>
              <table className="table table-compact">
                <thead><tr><th>Index</th><th>Mean</th><th>Std</th></tr></thead>
                <tbody>
                  {features.data.mfcc.map((item) => (
                    <tr key={item.index}><td className="mono">c{item.index}</td><td className="mono">{formatNumber(item.mean, 3)}</td><td className="mono">{formatNumber(item.std, 3)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card title="Spectral flatness over time" icon={<Activity size={16} />} subtitle="Flatness near 1 suggests noise-like content; near 0 suggests tonal or harmonic content.">
            <LineChart
              series={[{ name: "Flatness", color: "#7ee081", fill: true, points: features.data.flatness_series.time.map((time, index) => [time, features.data!.flatness_series.value[index]] as [number, number]) }]}
              xLabel="Time (s)"
              yLabel="Flatness"
              yFormat={(value) => formatNumber(value, 3)}
              yIncludeZero
              height={240}
              ariaLabel="Spectral flatness over time"
            />
          </Card>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Segments
function SegmentsTab({ assetId, onPlay }: { assetId: string; onPlay: (start: number, end: number) => void }) {
  const [threshold, setThreshold] = useState(-40);
  const [minSilence, setMinSilence] = useState(0.2);
  const [minSegment, setMinSegment] = useState(0.1);
  const params = useDebounced({ threshold, minSilence, minSegment }, 250);
  const segments = useAsync(
    () => api.segments(assetId, { threshold_dbfs: params.threshold, min_silence_s: params.minSilence, min_segment_s: params.minSegment }),
    [assetId, params.threshold, params.minSilence, params.minSegment],
  );

  return (
    <div className="stack">
      <Card title="Energy-based activity detection" icon={<ListMusic size={16} />} subtitle="Frames whose RMS level sits above the threshold are active; short silent gaps are merged and short segments discarded.">
        <div className="param-grid">
          <NumField label="Activity threshold" value={threshold} onChange={(value) => setThreshold(value ?? -40)} min={-100} max={0} step={1} suffix="dBFS" />
          <NumField label="Minimum silence gap" value={minSilence} onChange={(value) => setMinSilence(value ?? 0.2)} min={0} max={10} step={0.05} suffix="s" />
          <NumField label="Minimum segment length" value={minSegment} onChange={(value) => setMinSegment(value ?? 0.1)} min={0} max={10} step={0.05} suffix="s" />
        </div>
        {segments.error && <InlineError message={segments.error} />}
        {segments.loading && !segments.data && <Spinner label="Detecting active regions…" />}
        {segments.data && (
          <>
            <div className="meta-row">
              <Badge tone="accent">{segments.data.count} segment{segments.data.count === 1 ? "" : "s"}</Badge>
              <Badge tone="neutral">{segments.data.method}</Badge>
              <Badge tone="neutral">threshold {segments.data.threshold_dbfs} dBFS</Badge>
            </div>
            {segments.data.segments.length === 0 ? (
              <p className="dim">No active segments at this threshold. Lower the threshold to include quieter regions.</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>#</th><th>Start</th><th>End</th><th>Duration</th><th>Preview</th></tr></thead>
                  <tbody>
                    {segments.data.segments.map((segment, index) => (
                      <tr key={index}>
                        <td className="mono">{index + 1}</td>
                        <td className="mono">{formatSeconds(segment.start, 3)}</td>
                        <td className="mono">{formatSeconds(segment.end, 3)}</td>
                        <td className="mono">{formatSeconds(segment.duration, 3)}</td>
                        <td><Button size="sm" variant="subtle" icon={<Play size={12} />} onClick={() => onPlay(segment.start, segment.end)}>Play</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="inline-note">This is a simple RMS gate reported by <span className="mono">{segments.data.method}</span>. It is not speech recognition or voice activity detection; quiet consonants inside an utterance can fall below the threshold.</p>
          </>
        )}
      </Card>
    </div>
  );
}
