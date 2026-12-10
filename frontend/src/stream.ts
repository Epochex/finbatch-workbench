import { api } from "./api";
import type { Run } from "./types";
import { workspaceEventPath } from "./session";

type Callbacks = {
  receive: (run: Run) => void;
  state: (state: string) => void;
  complete: () => void;
  error: (error: unknown) => void;
};
export function subscribeRun(id: string, callbacks: Callbacks): () => void {
  if (import.meta.env.VITE_RUNTIME === "browser") {
    let closed = false;
    let dispose = () => {};
    let latest = 0;
    const receive = (run: Run) => {
      if (closed || run.id !== id || run.seq < latest) return;
      latest = run.seq;
      callbacks.receive(run);
      if (run.status !== "RUNNING") {
        closed = true;
        dispose();
        callbacks.state("SNAPSHOT");
        callbacks.complete();
      }
    };
    callbacks.state("BROWSER LIVE");
    void import("./runtime/browser").then(({ watchBrowserRun }) => {
      if (closed) return;
      dispose = watchBrowserRun(id, receive);
      void api<Run>("/runs/" + encodeURIComponent(id)).then(receive).catch((error) => {
        if (!closed) callbacks.error(error);
      });
    });
    return () => { closed = true; dispose(); };
  }
  let closed = false,
    finished = false,
    errors = 0,
    latest = 0,
    inFlight = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const abort = new AbortController(),
    source = new EventSource(workspaceEventPath("/api/runs/" + encodeURIComponent(id) + "/events"));
  const stop = () => {
    source.close();
    if (timer) clearInterval(timer);
  };
  const consume = (run: Run) => {
    if (closed || finished || run.id !== id || run.seq < latest) return;
    latest = run.seq;
    callbacks.receive(run);
    if (run.status !== "RUNNING") {
      finished = true;
      stop();
      callbacks.state("SNAPSHOT");
      callbacks.complete();
    }
  };
  const poll = async () => {
    if (closed || finished || inFlight) return;
    inFlight = true;
    try {
      consume(
        await api<Run>(
          "/runs/" + encodeURIComponent(id),
          "GET",
          undefined,
          abort.signal,
        ),
      );
    } catch (error) {
      if (!closed && !finished) callbacks.error(error);
    } finally {
      inFlight = false;
    }
  };
  const receive = (event: MessageEvent<string>) => {
    try {
      const run = JSON.parse(event.data) as Run;
      errors = 0;
      consume(run);
    } catch {
      void poll();
    }
  };
  for (const name of ["snapshot", "task.updated", "progress", "run.completed"])
    source.addEventListener(name, receive as EventListener);
  source.onopen = () => {
    if (!closed && !finished) callbacks.state("SSE LIVE");
  };
  source.onerror = () => {
    if (closed || finished) return;
    errors++;
    callbacks.state("RECONNECTING");
    if (errors >= 3 && !timer) {
      source.close();
      callbacks.state("POLLING");
      void poll();
      timer = setInterval(() => void poll(), 500);
    }
  };
  callbacks.state("CONNECTING");
  void poll();
  return () => {
    closed = true;
    stop();
    abort.abort();
  };
}
