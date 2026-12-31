// @vitest-environment jsdom
// CopyButton keeps a 1.6 second "Copied" confirmation on a window timer. These tests pin down the
// timing, the restart on a second click, the cleanup on unmount, and the execCommand fallback used
// when the async clipboard API is missing or blocked.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyButton } from "./ui";

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

// jsdom has no clipboard; the fallback path needs document.execCommand, which jsdom also lacks.
function stubExecCommand(impl: () => boolean) {
  Object.defineProperty(document, "execCommand", { value: vi.fn(impl), configurable: true });
}

// Click, then run the microtasks the copy promise needs, all inside act() so React flushes the update.
async function clickAndSettle(button: HTMLElement) {
  await act(async () => {
    fireEvent.click(button);
    for (let i = 0; i < 4; i++) await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
});

describe("CopyButton", () => {
  it("copies the text, confirms with 'Copied' and resets to the label after 1.6 seconds", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    render(<CopyButton text="hello sonora" />);
    const button = screen.getByRole("button", { name: "Copy" });
    await clickAndSettle(button);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("hello sonora");
    expect(button).toHaveTextContent(/^Copied$/);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1599);
    });
    expect(button).toHaveTextContent(/^Copied$/);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(button).toHaveTextContent(/^Copy$/);
  });

  it("restarts the full 1.6 second window when clicked again while it shows 'Copied'", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    render(<CopyButton text="again" label="Copy JSON" />);
    const button = screen.getByRole("button", { name: "Copy JSON" });
    await clickAndSettle(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(button).toHaveTextContent(/^Copied$/);
    await clickAndSettle(button);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    // 2 seconds after the first click the button must still say Copied, because the second click reset the timer.
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(button).toHaveTextContent(/^Copied$/);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(button).toHaveTextContent(/^Copy JSON$/);
  });

  it("clears its pending reset timer when unmounted before the reset fires", async () => {
    vi.useFakeTimers();
    stubClipboard(vi.fn().mockResolvedValue(undefined));
    const { unmount } = render(<CopyButton text="bye" />);
    await clickAndSettle(screen.getByRole("button", { name: "Copy" }));
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("falls back to a temporary textarea and execCommand('copy') when the async clipboard rejects", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("clipboard blocked"));
    stubClipboard(writeText);
    let selectedText = "";
    let textareasDuringCopy = -1;
    stubExecCommand(() => {
      textareasDuringCopy = document.querySelectorAll("textarea").length;
      selectedText = (document.querySelector("textarea") as HTMLTextAreaElement | null)?.value ?? "";
      return true;
    });
    render(<CopyButton text="fallback text" />);
    const button = screen.getByRole("button", { name: "Copy" });
    await clickAndSettle(button);
    expect(writeText).toHaveBeenCalledWith("fallback text");
    expect(document.execCommand).toHaveBeenCalledWith("copy");
    expect(textareasDuringCopy).toBe(1);
    expect(selectedText).toBe("fallback text");
    expect(document.querySelector("textarea")).toBeNull();
    expect(button).toHaveTextContent(/^Copied$/);
  });

  it("still confirms and removes the temporary textarea when execCommand throws too", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error("clipboard blocked")));
    stubExecCommand(() => {
      throw new Error("execCommand not supported");
    });
    render(<CopyButton text="nothing works" />);
    const button = screen.getByRole("button", { name: "Copy" });
    await clickAndSettle(button);
    expect(document.querySelector("textarea")).toBeNull();
    expect(button).toHaveTextContent(/^Copied$/);
  });
});
