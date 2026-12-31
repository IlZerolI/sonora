import { Component, Suspense, lazy, type ErrorInfo, type ReactNode } from "react";
import { Layout } from "./components/Layout";
import { Spinner } from "./components/ui";
import { useApp } from "./state/AppContext";

// Every page is its own chunk. The app shell (sidebar, top bar, audio library) only downloads the
// page that is actually open, so the first load no longer carries every tool at once.
const Workspace = lazy(() => import("./pages/Workspace").then((m) => ({ default: m.Workspace })));
const SignalAnalysis = lazy(() => import("./pages/SignalAnalysis").then((m) => ({ default: m.SignalAnalysis })));
const SpectrogramPage = lazy(() => import("./pages/Spectrogram").then((m) => ({ default: m.SpectrogramPage })));
const Filters = lazy(() => import("./pages/Filters").then((m) => ({ default: m.Filters })));
const SpeechLab = lazy(() => import("./pages/SpeechLab").then((m) => ({ default: m.SpeechLab })));
const SoundClassification = lazy(() => import("./pages/SoundClassification").then((m) => ({ default: m.SoundClassification })));
const MLExperiments = lazy(() => import("./pages/MLExperiments").then((m) => ({ default: m.MLExperiments })));
const PipelineBuilder = lazy(() => import("./pages/PipelineBuilder").then((m) => ({ default: m.PipelineBuilder })));
const JobCenter = lazy(() => import("./pages/JobCenter").then((m) => ({ default: m.JobCenter })));
const Datasets = lazy(() => import("./pages/Datasets").then((m) => ({ default: m.Datasets })));
const Settings = lazy(() => import("./pages/Settings").then((m) => ({ default: m.Settings })));

// Exported for the component tests. `onReload` lets a test observe the Reload button without a real navigation.
export class ErrorBoundary extends Component<{ children: ReactNode; onReload?: () => void }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("SONORA page crashed", error, info);
  }
  render() {
    if (this.state.error) {
      return (
        <div className="crash" role="alert">
          <h2>Something went wrong in this view</h2>
          <p className="mono">{this.state.error.message}</p>
          <div className="btn-row wrap">
            <button type="button" className="btn btn-primary" onClick={() => this.setState({ error: null })}>
              <span>Try again</span>
            </button>
            <button type="button" className="btn btn-ghost" onClick={this.props.onReload ?? (() => window.location.reload())}>
              <span>Reload page</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function RoutedPage() {
  const { route } = useApp();
  switch (route) {
    case "workspace":
      return <Workspace />;
    case "analysis":
      return <SignalAnalysis />;
    case "spectrogram":
      return <SpectrogramPage />;
    case "filters":
      return <Filters />;
    case "speech":
      return <SpeechLab />;
    case "classification":
      return <SoundClassification />;
    case "ml":
      return <MLExperiments />;
    case "pipelines":
      return <PipelineBuilder />;
    case "jobs":
      return <JobCenter />;
    case "datasets":
      return <Datasets />;
    case "settings":
      return <Settings />;
    default:
      return <Workspace />;
  }
}

/** Shown for the moment a page chunk is downloading (usually a single frame on localhost). */
function PageLoading() {
  return (
    <div className="page-inner">
      <div className="card">
        <div className="card-body">
          <Spinner label="Loading view…" />
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const { route } = useApp();
  return (
    <Layout>
      <ErrorBoundary key={route}>
        <Suspense fallback={<PageLoading />}>
          <RoutedPage />
        </Suspense>
      </ErrorBoundary>
    </Layout>
  );
}
