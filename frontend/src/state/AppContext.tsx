import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { api, assetFileUrl, errorMessage } from "../api/client";
import type { Asset, AssetDetail, SystemInfo } from "../api/types";
import { routeFromHash, type RouteId } from "../nav";

export type ToastKind = "info" | "success" | "error";
export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
}

export interface NoiseRegion {
  assetId: string;
  start: number;
  end: number;
}

export interface BosnianDraft {
  reference: string;
  hypothesis: string;
}

interface AppContextValue {
  route: RouteId;
  navigate: (route: RouteId) => void;

  assets: Asset[];
  assetsLoading: boolean;
  refreshAssets: () => Promise<Asset[]>;
  selectedId: string | null;
  selected: Asset | null;
  selectAsset: (id: string | null) => void;
  detail: AssetDetail | null;
  detailLoading: boolean;
  refreshDetail: () => Promise<void>;
  registerAsset: (asset: Asset) => void;

  system: SystemInfo | null;
  systemError: string | null;
  refreshSystem: () => Promise<void>;

  uploading: boolean;
  uploadFile: (file: File) => Promise<Asset | null>;

  toasts: Toast[];
  toast: (kind: ToastKind, message: string) => void;
  dismissToast: (id: number) => void;

  noiseRegion: NoiseRegion | null;
  setNoiseRegion: (region: NoiseRegion | null) => void;
  bosnianDraft: BosnianDraft | null;
  setBosnianDraft: (draft: BosnianDraft | null) => void;

  audioRef: RefObject<HTMLAudioElement>;
  playing: boolean;
  currentTime: number;
  audioDuration: number;
  playbackRate: number;
  setPlaybackRate: (rate: number) => void;
  volume: number;
  setVolume: (volume: number) => void;
  loop: boolean;
  setLoop: (loop: boolean) => void;
  play: (from?: number, to?: number | null, loop?: boolean) => void;
  pause: () => void;
  toggle: () => void;
  seek: (time: number) => void;
  stop: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

const SELECTED_KEY = "sonora.selectedAsset";

export function AppProvider({ children }: { children: ReactNode }) {
  // --- routing ------------------------------------------------------------
  const [route, setRoute] = useState<RouteId>(() => routeFromHash(window.location.hash));
  useEffect(() => {
    const onHash = () => setRoute(routeFromHash(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const navigate = useCallback((next: RouteId) => {
    if (window.location.hash !== "#/" + next) window.location.hash = "#/" + next;
    setRoute(next);
  }, []);

  // --- toasts ---------------------------------------------------------------
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  // Auto-dismiss timers by toast id, so an early dismiss or an unmount never leaves one pending.
  const toastTimers = useRef(new Map<number, number>());
  const dismissToast = useCallback((id: number) => {
    const timer = toastTimers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimers.current.delete(id);
    }
    setToasts((list) => list.filter((item) => item.id !== id));
  }, []);
  const toast = useCallback(
    (kind: ToastKind, message: string) => {
      const id = ++toastSeq.current;
      setToasts((list) => [...list.slice(-3), { id, kind, message }]);
      toastTimers.current.set(id, window.setTimeout(() => dismissToast(id), kind === "error" ? 10000 : 5500));
    },
    [dismissToast],
  );
  // Clear pending auto-dismiss timers when the provider goes away (unmount / hot reload).
  useEffect(
    () => () => {
      for (const timer of toastTimers.current.values()) window.clearTimeout(timer);
      toastTimers.current.clear();
    },
    [],
  );

  // --- assets -----------------------------------------------------------------
  const [assets, setAssets] = useState<Asset[]>([]);
  const [assetsLoading, setAssetsLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(SELECTED_KEY);
    } catch {
      return null;
    }
  });
  const [detail, setDetail] = useState<AssetDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailNonce, setDetailNonce] = useState(0);

  const refreshAssets = useCallback(async () => {
    try {
      const result = await api.listAssets();
      setAssets(result.items);
      setSelectedId((current) => {
        if (current && result.items.some((item) => item.id === current)) return current;
        return result.items.length ? result.items[0].id : null;
      });
      return result.items;
    } catch (error) {
      toast("error", "Could not load the audio library: " + errorMessage(error));
      return [];
    } finally {
      setAssetsLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void refreshAssets();
  }, [refreshAssets]);

  const selected = useMemo(() => assets.find((item) => item.id === selectedId) ?? null, [assets, selectedId]);

  useEffect(() => {
    try {
      if (selectedId) window.localStorage.setItem(SELECTED_KEY, selectedId);
      else window.localStorage.removeItem(SELECTED_KEY);
    } catch {
      // Storage can be unavailable in private modes; selection still works in memory.
    }
  }, [selectedId]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedId) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    api
      .getAsset(selectedId)
      .then((result) => {
        if (!cancelled) setDetail(result);
      })
      .catch((error) => {
        if (!cancelled) {
          setDetail(null);
          toast("error", "Could not load the selected recording: " + errorMessage(error));
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, detailNonce, toast]);

  const refreshDetail = useCallback(async () => {
    setDetailNonce((value) => value + 1);
  }, []);

  const selectAsset = useCallback((id: string | null) => setSelectedId(id), []);

  const registerAsset = useCallback(
    (asset: Asset) => {
      setAssets((list) => {
        const exists = list.some((item) => item.id === asset.id);
        return exists ? list.map((item) => (item.id === asset.id ? asset : item)) : [asset, ...list];
      });
    },
    [],
  );

  const [uploading, setUploading] = useState(false);
  const uploadFile = useCallback(
    async (file: File) => {
      setUploading(true);
      try {
        const asset = await api.uploadAsset(file);
        await refreshAssets();
        setSelectedId(asset.id);
        toast("success", "Imported '" + asset.name + "' (" + asset.format + ", " + (asset.sample_rate / 1000).toFixed(1) + " kHz, " + asset.channels + " ch).");
        return asset;
      } catch (error) {
        toast("error", "Import failed: " + errorMessage(error));
        return null;
      } finally {
        setUploading(false);
      }
    },
    [refreshAssets, toast],
  );

  // --- system / model status ------------------------------------------------
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [systemError, setSystemError] = useState<string | null>(null);
  const refreshSystem = useCallback(async () => {
    try {
      setSystem(await api.system());
      setSystemError(null);
    } catch (error) {
      setSystemError(errorMessage(error));
    }
  }, []);
  useEffect(() => {
    void refreshSystem();
  }, [refreshSystem]);

  // --- cross-page drafts ---------------------------------------------------------
  const [noiseRegion, setNoiseRegion] = useState<NoiseRegion | null>(null);
  const [bosnianDraft, setBosnianDraft] = useState<BosnianDraft | null>(null);

  // --- shared audio player -----------------------------------------------------------
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [volume, setVolumeState] = useState(1);
  const [loop, setLoopState] = useState(false);
  const loopRef = useRef(false);
  const limitRef = useRef<{ start: number; end: number } | null>(null);

  // Load a new source whenever the selected recording changes.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    limitRef.current = null;
    loopRef.current = false;
    setLoopState(false);
    setPlaying(false);
    setCurrentTime(0);
    setAudioDuration(0);
    if (selected) {
      audio.src = assetFileUrl(selected.id);
      audio.load();
    } else {
      audio.removeAttribute("src");
      audio.load();
    }
  }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = playbackRate;
  }, [playbackRate]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.volume = volume;
  }, [volume]);

  // Keep the volume/rate applied right after the element (re)loads a source.
  const onLoadedMetadata = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = playbackRate;
    audio.volume = volume;
    setAudioDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
  }, [playbackRate, volume]);

  const onTimeUpdate = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const limit = limitRef.current;
    if (limit && audio.currentTime >= limit.end - 0.004) {
      if (loopRef.current) {
        audio.currentTime = limit.start;
        setCurrentTime(limit.start);
        return;
      }
      const stopAt = limit.end;
      limitRef.current = null;
      audio.pause();
      setCurrentTime(stopAt);
      return;
    }
    setCurrentTime(audio.currentTime);
  }, []);

  const pause = useCallback(() => {
    audioRef.current?.pause();
  }, []);

  const play = useCallback((from?: number, to?: number | null, loopOverride?: boolean) => {
    const audio = audioRef.current;
    if (!audio || !audio.src) return;
    const start = from ?? audio.currentTime;
    if (to !== undefined && to !== null) {
      limitRef.current = { start, end: to };
    } else if (from !== undefined) {
      limitRef.current = null;
    }
    if (loopOverride !== undefined) {
      loopRef.current = loopOverride;
      setLoopState(loopOverride);
    }
    const apply = () => {
      try {
        audio.currentTime = Math.max(0, start);
      } catch {
        // Ignore seeks before metadata is ready; the play() below still starts from 0.
      }
      audio.playbackRate = playbackRate;
      audio.volume = volume;
      void audio.play().catch(() => setPlaying(false));
    };
    if (audio.readyState >= 1) apply();
    else audio.addEventListener("loadedmetadata", apply, { once: true });
  }, [playbackRate, volume]);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !audio.src) return;
    if (audio.paused) play();
    else audio.pause();
  }, [play]);

  const seek = useCallback((time: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const limit = limitRef.current;
    const max = audioDuration || audio.duration || 0;
    const next = Math.min(Math.max(0, time), max > 0 ? Math.max(0, max - 0.001) : time);
    if (limit) limitRef.current = { start: Math.min(limit.start, next), end: Math.max(limit.end, next + 0.01) };
    try {
      audio.currentTime = next;
    } catch {
      // Seeking before metadata is available is ignored by the browser.
    }
    setCurrentTime(next);
  }, [audioDuration]);

  const stop = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    limitRef.current = null;
    audio.pause();
    try {
      audio.currentTime = 0;
    } catch {
      // ignore
    }
    setCurrentTime(0);
  }, []);

  const setLoop = useCallback((value: boolean) => {
    loopRef.current = value;
    setLoopState(value);
  }, []);

  const setPlaybackRate = useCallback((rate: number) => setPlaybackRateState(rate), []);
  const setVolume = useCallback((value: number) => setVolumeState(value), []);

  const value = useMemo<AppContextValue>(
    () => ({
      route,
      navigate,
      assets,
      assetsLoading,
      refreshAssets,
      selectedId,
      selected,
      selectAsset,
      detail,
      detailLoading,
      refreshDetail,
      registerAsset,
      system,
      systemError,
      refreshSystem,
      uploading,
      uploadFile,
      toasts,
      toast,
      dismissToast,
      noiseRegion,
      setNoiseRegion,
      bosnianDraft,
      setBosnianDraft,
      audioRef,
      playing,
      currentTime,
      audioDuration,
      playbackRate,
      setPlaybackRate,
      volume,
      setVolume,
      loop,
      setLoop,
      play,
      pause,
      toggle,
      seek,
      stop,
    }),
    [
      route, navigate, assets, assetsLoading, refreshAssets, selectedId, selected, selectAsset, detail, detailLoading, refreshDetail,
      registerAsset, system, systemError, refreshSystem, uploading, uploadFile, toasts, toast, dismissToast, noiseRegion, bosnianDraft,
      playing, currentTime, audioDuration, playbackRate, setPlaybackRate, volume, setVolume, loop, setLoop, play, pause, toggle, seek, stop,
    ],
  );

  return (
    <AppContext.Provider value={value}>
      {children}
      <audio
        ref={audioRef}
        preload="auto"
        onLoadedMetadata={onLoadedMetadata}
        onDurationChange={onLoadedMetadata}
        onTimeUpdate={onTimeUpdate}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          limitRef.current = null;
        }}
      />
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error("useApp must be used inside AppProvider");
  return context;
}
