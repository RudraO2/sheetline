// Step list for long-running browser work (pipeline progress). Immutable snapshots so React can render each change.
export type StepStatus = "pending" | "active" | "done" | "error" | "skipped";

export type StepState = {
  id: string;
  label: string;
  status: StepStatus;
  detail?: string;
  progress?: { done: number; total: number };
};

export class StepTracker {
  private list: StepState[];
  private readonly onChange: (steps: StepState[]) => void;

  constructor(defs: readonly { id: string; label: string }[], onChange: (steps: StepState[]) => void) {
    this.list = defs.map((d) => ({ id: d.id, label: d.label, status: "pending" as const }));
    this.onChange = onChange;
  }

  get snapshot() {
    return this.list;
  }

  status(id: string) {
    return this.list.find((s) => s.id === id)?.status ?? "pending";
  }

  private update(id: string, patch: Partial<StepState>) {
    this.list = this.list.map((s) => (s.id === id ? { ...s, ...patch } : s));
    this.onChange(this.list);
  }

  start(id: string, detail?: string) {
    this.update(id, { status: "active", detail });
  }

  progress(id: string, done: number, total: number, detail?: string) {
    this.update(id, { status: "active", progress: { done, total }, ...(detail !== undefined ? { detail } : {}) });
  }

  done(id: string, detail?: string) {
    this.update(id, { status: "done", ...(detail !== undefined ? { detail } : {}) });
  }

  skip(id: string, detail: string) {
    this.update(id, { status: "skipped", detail, progress: undefined });
  }

  fail(id: string, message: string) {
    this.update(id, { status: "error", detail: message });
  }
}
