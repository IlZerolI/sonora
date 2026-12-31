// One shared Server-Sent Events connection to /api/jobs/events for the whole tab.
//
// The server sends an `update` event (queue counts, worker count and the active jobs) whenever
// the queue changes: a job is queued, starts, makes progress or finishes. The sidebar uses it for
// the Job Center activity badge and the Job Center uses it to reload its list the moment the queue
// changes, so an idle page does not need to poll every second.
import { useSyncExternalStore } from "react";
import { api } from "../api/client";
import type { JobEngineUpdate } from "../api/types";

export interface JobsLiveState {
  /** Latest queue snapshot from the server, or null before the first event. */
  update: JobEngineUpdate | null;
  /** True while the event stream is open. When false, callers should fall back to polling. */
  connected: boolean;
}

const OFFLINE: JobsLiveState = { update: null, connected: false };

let state: JobsLiveState = OFFLINE;
let source: EventSource | null = null;
const listeners = new Set<() => void>();

function setState(next: JobsLiveState) {
  state = next;
  for (const listener of listeners) listener();
}

function open() {
  if (source || typeof EventSource === "undefined") return;
  let next: EventSource;
  try {
    next = new EventSource(api.jobsEventsUrl());
  } catch {
    return; // No EventSource support: callers keep polling.
  }
  source = next;
  next.addEventListener("update", (event) => {
    try {
      const update = JSON.parse((event as MessageEvent).data) as JobEngineUpdate;
      setState({ update, connected: true });
    } catch {
      // Ignore an unreadable event; polling still covers the page.
    }
  });
  next.onopen = () => {
    if (!state.connected) setState({ ...state, connected: true });
  };
  next.onerror = () => {
    // The browser reconnects by itself; mark the stream as down so callers poll until then.
    if (state.connected && source === next) setState({ ...state, connected: false });
  };
}

function close() {
  if (source) {
    source.close();
    source = null;
  }
  if (state !== OFFLINE) setState(OFFLINE);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  open();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) close();
  };
}

function getSnapshot(): JobsLiveState {
  return state;
}

/** Subscribe to the shared queue event stream. Opens it on first use, closes it after the last. */
export function useJobsLive(): JobsLiveState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
