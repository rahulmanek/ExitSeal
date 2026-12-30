import { getDb } from "@exitseal/db";
import { recoverStuckLeasesAndTimers } from "./bullmq-runtime";
import {
  executeSingleTask,
  type QueueDispatcher,
} from "./orchestrator";

/**
 * Lightweight zero-Redis in-process queue dispatcher for single-process
 * deployments (e.g., CloudPanel Node.js sites and shared Node.js hosting).
 */
export class InProcessDispatcher implements QueueDispatcher {
  private readonly concurrency: number;
  private readonly workerId: string;
  private readonly pendingQueue: Array<{
    tenantId: string;
    runId: string;
    taskId: string;
  }> = [];
  private readonly scheduledIds = new Set<string>();
  private activeCount = 0;

  constructor(options?: { concurrency?: number; workerId?: string }) {
    this.concurrency = Math.max(1, options?.concurrency ?? 4);
    this.workerId = options?.workerId ?? `exitseal-embedded-${process.pid}`;
  }

  async enqueueTask(payload: {
    tenantId: string;
    runId: string;
    taskId: string;
    delayMs?: number;
  }): Promise<void> {
    const delayMs = payload.delayMs ?? 0;

    // Long delays (>60s) rely on persisted scheduled timestamps picked up by sweep/cron.
    if (delayMs > 60_000) {
      return;
    }

    if (delayMs > 0) {
      const timer = setTimeout(() => {
        this.enqueueImmediate(payload);
      }, delayMs);
      timer.unref();
      return;
    }

    this.enqueueImmediate(payload);
  }

  private enqueueImmediate(payload: {
    tenantId: string;
    runId: string;
    taskId: string;
  }): void {
    if (this.scheduledIds.has(payload.taskId)) return;
    this.scheduledIds.add(payload.taskId);
    this.pendingQueue.push(payload);
    queueMicrotask(() => this.drain());
  }

  private drain(): void {
    while (this.activeCount < this.concurrency && this.pendingQueue.length > 0) {
      const job = this.pendingQueue.shift()!;
      this.activeCount += 1;
      void executeSingleTask(
        getDb(),
        job.tenantId,
        job.runId,
        job.taskId,
        this.workerId,
        this
      )
        .catch((err) => {
          console.error(
            `[embedded-worker] Task ${job.taskId} failed:`,
            err
          );
        })
        .finally(() => {
          this.activeCount -= 1;
          this.scheduledIds.delete(job.taskId);
          this.drain();
        });
    }
  }
}

let embeddedSweepTimer: ReturnType<typeof setInterval> | null = null;

export function startEmbeddedSweeper(
  dispatcher: QueueDispatcher,
  intervalMs = Math.max(10_000, Number(process.env.WORKER_SWEEP_INTERVAL_MS ?? 60_000))
): void {
  if (embeddedSweepTimer) return;

  const tick = async () => {
    try {
      await recoverStuckLeasesAndTimers(getDb(), dispatcher);
    } catch {
      // Ignore transient/pre-migration startup errors before /setup runs
    }
  };

  void tick();
  embeddedSweepTimer = setInterval(() => {
    void tick();
  }, intervalMs);
  embeddedSweepTimer.unref();
}
