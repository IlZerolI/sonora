// @vitest-environment jsdom
// The crash boundary: a view that throws while rendering must be replaced by the crash card without
// taking down the shell, "Try again" must recover once the error is gone, and "Reload page" must
// call the injected reload handler. The last test exercises the real <App /> with a throwing page.
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App, { ErrorBoundary } from "./App";
import { AppProvider } from "./state/AppContext";

// Replace only the Workspace page chunk with a component that always throws while rendering.
vi.mock("./pages/Workspace", () => ({
  Workspace: () => {
    throw new Error("page exploded");
  },
}));

function Boom(): never {
  throw new Error("boom: render failed");
}

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = "";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/audio") return jsonResponse({ items: [], count: 0 });
      // Layout reads system.limits.allowed_extensions and system.version, so the stub needs both.
      if (url === "/api/system") return jsonResponse({ app: "SONORA", version: "0.1.0-test", limits: { allowed_extensions: [".wav", ".mp3"] }, models: {} });
      return jsonResponse({});
    }),
  );
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  // React and the boundary both log the caught error; keep the test output quiet.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ErrorBoundary", () => {
  it("replaces a crashed view with the crash card, its error message and both recovery buttons", () => {
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    const card = screen.getByRole("alert");
    expect(card).toHaveTextContent("Something went wrong in this view");
    expect(card).toHaveTextContent("boom: render failed");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
    expect(console.error).toHaveBeenCalled();
  });

  it("Try again clears the error and renders the view again once it stops throwing", () => {
    let broken = true;
    function Flaky() {
      if (broken) throw new Error("flaky view");
      return <p>Recovered view</p>;
    }
    render(
      <ErrorBoundary>
        <Flaky />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("flaky view");
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("Recovered view")).toBeInTheDocument();
  });

  it("Reload page calls the injected onReload handler once", () => {
    const onReload = vi.fn();
    render(
      <ErrorBoundary onReload={onReload}>
        <Boom />
      </ErrorBoundary>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload page" }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});

describe("App crash isolation", () => {
  it("shows the crash card inside the app shell when a lazy page throws, and keeps navigation available", async () => {
    render(
      <StrictMode>
        <AppProvider>
          <App />
        </AppProvider>
      </StrictMode>,
    );
    await act(async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    const card = await screen.findByRole("alert", {}, { timeout: 4000 });
    expect(card).toHaveTextContent("Something went wrong in this view");
    expect(card).toHaveTextContent("page exploded");
    // The shell around the crashed page is still there: brand and sidebar navigation remain usable.
    expect(screen.getByText("SONORA")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Signal Analysis/ }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
  });
});
