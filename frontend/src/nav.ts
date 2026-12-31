import {
  AudioLines,
  Binary,
  BrainCircuit,
  CircleGauge,
  FlaskConical,
  FolderOpen,
  GitBranch,
  ListChecks,
  MessageSquareText,
  Settings,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";

export type RouteId = "workspace" | "analysis" | "spectrogram" | "filters" | "speech" | "classification" | "ml" | "pipelines" | "jobs" | "datasets" | "settings";

export interface NavItem {
  id: RouteId;
  label: string;
  icon: LucideIcon;
  blurb: string;
  group: "workbench" | "intelligence" | "system";
}

export const NAV_ITEMS: NavItem[] = [
  { id: "workspace", label: "Workspace", icon: AudioLines, blurb: "Listen, inspect and process a recording", group: "workbench" },
  { id: "analysis", label: "Signal Analysis", icon: CircleGauge, blurb: "Levels, spectrum, spectral features and activity", group: "workbench" },
  { id: "spectrogram", label: "Spectrogram", icon: Binary, blurb: "Time-frequency view with linear, log and mel scales", group: "workbench" },
  { id: "filters", label: "Filters & Processing", icon: SlidersHorizontal, blurb: "Design filters and build a processing chain", group: "workbench" },
  { id: "speech", label: "Speech Lab", icon: MessageSquareText, blurb: "Local transcription and Bosnian WER/CER evaluation", group: "intelligence" },
  { id: "classification", label: "Sound Classification", icon: FlaskConical, blurb: "YAMNet AudioSet events with a timeline", group: "intelligence" },
  { id: "ml", label: "ML Experiments", icon: BrainCircuit, blurb: "Train, compare and reproduce custom audio classifiers", group: "intelligence" },
  { id: "pipelines", label: "Pipeline Builder", icon: GitBranch, blurb: "Chain processing, analysis and export nodes", group: "intelligence" },
  { id: "jobs", label: "Job Center", icon: ListChecks, blurb: "Background jobs: progress, logs, cancellation and history", group: "system" },
  { id: "datasets", label: "Datasets", icon: FolderOpen, blurb: "Synthetic and imported audio datasets", group: "system" },
  { id: "settings", label: "Settings", icon: Settings, blurb: "Models, storage, privacy and maintenance", group: "system" },
];

export const ROUTE_IDS = NAV_ITEMS.map((item) => item.id);

/** Human label for a route; also used for the browser tab title. */
export function routeLabel(route: RouteId): string {
  return (NAV_ITEMS.find((item) => item.id === route) ?? NAV_ITEMS[0]).label;
}

export function routeFromHash(hash: string): RouteId {
  const cleaned = hash.replace(/^#\/?/, "").split("?")[0].toLowerCase();
  return (ROUTE_IDS as string[]).includes(cleaned) ? (cleaned as RouteId) : "workspace";
}
