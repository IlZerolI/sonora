// @vitest-environment jsdom
// Toast auto-dismiss timers live in AppProvider. They must use 5.5 s for info/success and 10 s for
// errors, be cleared when a toast is dismissed early, and be cleared when the provider unmounts.
// Everything runs inside StrictMode, like the real app, so the double effect cycle is exercised too.
import { StrictMode, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProvider, useApp } from "./AppContext";

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

let noteSeq = 0;

function ToastHarness() {
  const { toasts, toast, dismissToast } = useApp();
  return (
    <div>
      <button type="button" onClick={() => toast("info", "Saved draft")}>add info</button>
      <button type="button" onClick={() => toast("success", "Exported")}>add success</button>
      <button type="button" onClick={() => toast("error", "Import failed")}>add error</button>
      <button type="button" onClick={() => toast("info", "note " + ++noteSeq)}>add note</button>
      <ul id="toast-list">
        {toasts.map((item) => (
          <li key={item.id} data-kind={item.kind}>
            <span>{item.message}</span>
            <button type="button" aria-label={"Dismiss " + item.message} onClick={() => dismissToast(item.id)}>
              x
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const messages = () => Array.from(document.querySelectorAll("#toast-list li span")).map((node) => node.textContent ?? "");

// Let the provider's initial /api/audio and /api/system promises settle.
async function flush(turns = 8) {
  await act(async () => {
    for (let i = 0; i < turns; i++) await Promise.resolve();
  });
}

function renderProvider(ui: ReactNode = <ToastHarness />) {
  return render(
    <StrictMode>
      <AppProvider>{ui}</AppProvider>
    </StrictMode>,
  );
}

beforeEach(() => {
  noteSeq = 0;
  window.localStorage.clear();
  window.location.hash = "";
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/audio") return jsonResponse({ items: [], count: 0 });
    return jsonResponse({});
  });
  vi.stubGlobal("fetch", fetchMock);
  // jsdom does not implement media playback; the provider calls load() on its hidden audio element.
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AppProvider toasts", () => {
  it("auto-dismisses info and success toasts after 5.5 s and error toasts after 10 s", async () => {
    vi.useFakeTimers();
    renderProvider();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "add info" }));
    fireEvent.click(screen.getByRole("button", { name: "add success" }));
    fireEvent.click(screen.getByRole("button", { name: "add error" }));
    expect(messages()).toEqual(["Saved draft", "Exported", "Import failed"]);
    expect(vi.getTimerCount()).toBe(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5499);
    });
    expect(messages()).toEqual(["Saved draft", "Exported", "Import failed"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    // 5500 ms: info and success are gone, the error toast stays.
    expect(messages()).toEqual(["Import failed"]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4499);
    });
    expect(messages()).toEqual(["Import failed"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(messages()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("removes a toast on early dismiss and clears its pending auto-dismiss timer", async () => {
    vi.useFakeTimers();
    renderProvider();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "add info" }));
    expect(messages()).toEqual(["Saved draft"]);
    expect(vi.getTimerCount()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss Saved draft" }));
    expect(messages()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears every pending auto-dismiss timer when the provider unmounts", async () => {
    vi.useFakeTimers();
    const { unmount } = renderProvider();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "add info" }));
    fireEvent.click(screen.getByRole("button", { name: "add error" }));
    expect(messages()).toEqual(["Saved draft", "Import failed"]);
    expect(vi.getTimerCount()).toBe(2);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps only the four newest toasts when a burst arrives", async () => {
    vi.useFakeTimers();
    renderProvider();
    await flush();
    const add = screen.getByRole("button", { name: "add note" });
    for (let i = 0; i < 6; i++) fireEvent.click(add);
    expect(messages()).toEqual(["note 3", "note 4", "note 5", "note 6"]);
  });
});
