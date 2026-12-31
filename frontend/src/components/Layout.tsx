import { useEffect, useRef, useState, type ReactNode } from "react";
import { AudioLines, CheckCircle2, Info, Menu, Search, TriangleAlert, Upload, X } from "lucide-react";
import { NAV_ITEMS, routeLabel, type RouteId } from "../nav";
import { paletteShortcutLabel } from "../lib/command";
import { useApp } from "../state/AppContext";
import { useJobsLive } from "../state/jobsLive";
import { CommandPalette } from "./CommandPalette";
import { Button, cx } from "./ui";

const GROUPS: { id: "workbench" | "intelligence" | "system"; label: string }[] = [
  { id: "workbench", label: "Workbench" },
  { id: "intelligence", label: "Intelligence" },
  { id: "system", label: "System" },
];

export function Layout({ children }: { children: ReactNode }) {
  const { route, navigate, assets, selectedId, selectAsset, uploading, uploadFile, toasts, dismissToast, system } = useApp();
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const firstRoute = useRef(true);
  const shortcutLabel = paletteShortcutLabel();
  const item = NAV_ITEMS.find((entry) => entry.id === route) ?? NAV_ITEMS[0];
  const accept = (system?.limits.allowed_extensions ?? [".wav", ".mp3", ".flac", ".ogg", ".m4a"]).join(",");
  // Shared queue stream: while jobs are queued or running, a count badge appears on Job Center
  // from any page, so background work stays visible without opening the Job Center.
  const jobsLive = useJobsLive();
  const activeJobs = jobsLive.connected && jobsLive.update ? jobsLive.update.counts.active : 0;
  const activeJobsLabel = activeJobs + " active job" + (activeJobs === 1 ? "" : "s");

  // Keep the browser tab in step with the open route (the shell owns the page title).
  useEffect(() => {
    document.title = routeLabel(route) + " · SONORA";
  }, [route]);

  // After client-side navigation, move keyboard and screen-reader focus into the new page.
  // Skipped on the first load so a fresh visit does not steal focus from the document.
  useEffect(() => {
    if (firstRoute.current) {
      firstRoute.current = false;
      return;
    }
    mainRef.current?.focus({ preventScroll: true });
  }, [route]);

  // Mobile drawer: Escape closes it and gives focus back to the menu button. The palette, when
  // open, handles Escape first (its handler stops the event before it reaches the window).
  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !paletteOpen && !event.defaultPrevented) {
        setMenuOpen(false);
        menuBtnRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen, paletteOpen]);

  // Ctrl+K / ⌘K opens (or closes) the command palette from anywhere, including while typing.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.key.toLowerCase() === "k" || event.code === "KeyK")) {
        if (event.repeat) return;
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (event.key === "Escape" && paletteOpen) setPaletteOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [paletteOpen]);

  const go = (id: RouteId) => {
    navigate(id);
    setMenuOpen(false);
  };

  // Closing the drawer without navigating gives focus back to the button that opened it.
  const closeMenu = (restoreFocus: boolean) => {
    setMenuOpen(false);
    if (restoreFocus) menuBtnRef.current?.focus();
  };

  const onPick = (file: File | null | undefined) => {
    if (!file) return;
    void uploadFile(file);
  };

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          // The app uses hash routing, so a plain "#main-content" link would be read as a route.
          event.preventDefault();
          mainRef.current?.focus();
        }}
      >
        Skip to main content
      </a>
      <aside className={cx("sidebar", menuOpen && "is-open")} aria-label="Main navigation">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            <AudioLines size={19} />
          </span>
          <div>
            <div className="brand-name">SONORA</div>
            <div className="brand-sub">Audio Intelligence Workstation</div>
          </div>
          <button type="button" className="icon-btn sidebar-close" onClick={() => closeMenu(true)} aria-label="Close navigation">
            <X size={16} />
          </button>
        </div>
        <nav className="nav" id="main-nav" aria-label="Pages">
          {GROUPS.map((group) => (
            <div className="nav-group" key={group.id}>
              <div className="nav-group-label">{group.label}</div>
              {NAV_ITEMS.filter((entry) => entry.group === group.id).map((entry) => {
                const Icon = entry.icon;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    className={cx("nav-item", route === entry.id && "is-active")}
                    aria-current={route === entry.id ? "page" : undefined}
                    title={entry.blurb}
                    onClick={() => go(entry.id)}
                  >
                    <Icon size={16} aria-hidden />
                    <span>{entry.label}</span>
                    {entry.id === "jobs" && activeJobs > 0 && (
                      <span className="nav-badge" title={activeJobsLabel} aria-label={activeJobsLabel}>
                        <span className="live-dot" aria-hidden />
                        {activeJobs}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="local-pill">
            <span className="dot" aria-hidden />
            Local-first · nothing leaves this machine
          </div>
          <div className="sidebar-version">SONORA {system?.version ?? "0.1.0"}</div>
        </div>
      </aside>

      {menuOpen && <div className="sidebar-backdrop" onClick={() => closeMenu(true)} aria-hidden />}

      <div className="main">
        <header className="topbar">
          <button
            type="button"
            ref={menuBtnRef}
            className="icon-btn menu-btn"
            onClick={() => setMenuOpen(true)}
            aria-label={menuOpen ? "Close navigation" : "Open navigation"}
            aria-expanded={menuOpen}
            aria-controls="main-nav"
          >
            <Menu size={18} />
          </button>
          <div className="topbar-title">
            <h1>{item.label}</h1>
            <p>{item.blurb}</p>
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className="palette-trigger"
              onClick={() => setPaletteOpen(true)}
              aria-label={"Search or jump to (" + shortcutLabel + ")"}
              aria-keyshortcuts={shortcutLabel === "⌘K" ? "Meta+K" : "Control+K"}
              aria-haspopup="dialog"
              aria-expanded={paletteOpen}
              title={"Search or jump to (" + shortcutLabel + ")"}
            >
              <Search size={15} aria-hidden />
              <span className="palette-trigger-label">Jump to…</span>
              <kbd>{shortcutLabel}</kbd>
            </button>
            <label className="asset-select">
              <span className="asset-select-label">Recording</span>
              <select
                value={selectedId ?? ""}
                onChange={(event) => selectAsset(event.target.value || null)}
                aria-label="Selected recording"
                disabled={assets.length === 0}
              >
                {assets.length === 0 && <option value="">No recordings yet</option>}
                {assets.map((asset) => (
                  <option key={asset.id} value={asset.id}>
                    {asset.name} · {asset.duration.toFixed(1)} s · {asset.kind}
                  </option>
                ))}
              </select>
            </label>
            <Button variant="primary" icon={<Upload size={15} />} busy={uploading} onClick={() => fileRef.current?.click()}>
              {uploading ? "Importing…" : "Import audio"}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept={accept}
              className="visually-hidden"
              aria-label="Import audio file"
              onChange={(event) => {
                onPick(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </div>
        </header>

        <main className="page" id="main-content" ref={mainRef} tabIndex={-1}>
          {children}
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} onImport={() => fileRef.current?.click()} />

      <div className="toast-stack" aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => (
          <div key={toast.id} className={cx("toast", "toast-" + toast.kind)} role={toast.kind === "error" ? "alert" : "status"}>
            {toast.kind === "success" ? <CheckCircle2 size={16} aria-hidden /> : toast.kind === "error" ? <TriangleAlert size={16} aria-hidden /> : <Info size={16} aria-hidden />}
            <span>{toast.message}</span>
            <button type="button" className="icon-btn" onClick={() => dismissToast(toast.id)} aria-label="Dismiss notification">
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
