import { Queue, Worker, type Job } from "bullmq";
import IORedis from "ioredis";
import { and, eq, inArray, lt } from "drizzle-orm";
import {
  getDb,
  offboardingRuns,
  workflowTasks,
  type OffboardDb,
} from "@exitseal/db";
import {
  dispatchDueScheduledRuns,
  executeSingleTask,
  findReadyTasks,
  type QueueDispatcher,
} from "./orchestrator";

export const EXITSEAL_TASK_QUEUE = "exitseal-workflow-tasks";
export const OFFBOARD_TASK_QUEUE = EXITSEAL_TASK_QUEUE;

export function getBullMqPrefix(): string {
  return process.env.BULLMQ_PREFIX?.trim() || "exitseal";
}

export interface TaskJobPayload {
  tenantId: string;
  runId: string;
  taskId: string;
}

export function createRedisConnection(redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379") {
  return new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
  });
}

export class BullMqDispatcher implements QueueDispatcher {
  private readonly queue: Queue<TaskJobPayload>;

  constructor(connection: IORedis) {
    this.queue = new Queue<TaskJobPayload>(EXITSEAL_TASK_QUEUE, {
      connection,
      prefix: getBullMqPrefix(),
      defaultJobOptions: {
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    });
  }

  async enqueueTask(payload: {
    tenantId: string;
    runId: string;
    taskId: string;
    delayMs?: number;
  }): Promise<void> {
    await this.queue.add(
      "execute-task",
      {
        tenantId: payload.tenantId,
        runId: payload.runId,
        taskId: payload.taskId,
      },
      {
        jobId: `task-${payload.taskId}-${Date.now()}`,
        delay: payload.delayMs && payload.delayMs > 0 ? payload.delayMs : undefined,
      }
    );
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}

export async function recoverStuckLeasesAndTimers(
  db: OffboardDb,
  dispatcher: QueueDispatcher
): Promise<{ scheduledDispatched: number; leasesRecovered: number }> {
  const scheduledDispatched = await dispatchDueScheduledRuns(db, dispatcher);

  // Recover tasks whose worker crashed mid-lease (leaseExpiresAt < now)
  const now = new Date();
  const expiredTasks = await db
    .select()
    .from(workflowTasks)
    .where(
      and(
        eq(workflowTasks.status, "running"),
        lt(workflowTasks.leaseExpiresAt, now)
      )
    );

  for (const t of expiredTasks) {
    await db
      .update(workflowTasks)
      .set({
        status: "pending",
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      })
      .where(eq(workflowTasks.id, t.id));
    await dispatcher.enqueueTask({
      tenantId: t.tenantId,
      runId: t.runId,
      taskId: t.id,
    });
  }

  // Enqueue any pending tasks whose nextRetryAt / holding timer has elapsed
  const runningRuns = await db
    .select({ id: offboardingRuns.id, tenantId: offboardingRuns.tenantId })
    .from(offboardingRuns)
    .where(inArray(offboardingRuns.status, ["running", "holding_period"]));

  if (runningRuns.length > 0) {
    const runIds = runningRuns.map((r) => r.id);
    const allTasks = await db
      .select()
      .from(workflowTasks)
      .where(inArray(workflowTasks.runId, runIds));

    const tasksByRun = new Map<string, typeof allTasks>();
    for (const t of allTasks) {
      const list = tasksByRun.get(t.runId) ?? [];
      list.push(t);
      tasksByRun.set(t.runId, list);
    }

    for (const run of runningRuns) {
      const tasks = tasksByRun.get(run.id) ?? [];
      for (const ready of findReadyTasks(tasks)) {
        await dispatcher.enqueueTask({
          tenantId: run.tenantId,
          runId: run.id,
          taskId: ready.id,
        });
      }
    }
  }

  return { scheduledDispatched, leasesRecovered: expiredTasks.length };
}

export function startBullMqWorker(options?: {
  redisUrl?: string;
  workerId?: string;
  concurrency?: number;
}) {
  const workerId = options?.workerId ?? `worker-${process.pid}`;
  const connection = createRedisConnection(options?.redisUrl);
  const workerConn = createRedisConnection(options?.redisUrl);
  const dispatcher = new BullMqDispatcher(connection);
  const db = getDb();

  const worker = new Worker<TaskJobPayload>(
    EXITSEAL_TASK_QUEUE,
    async (job: Job<TaskJobPayload>) => {
      await executeSingleTask(
        db,
        job.data.tenantId,
        job.data.runId,
        job.data.taskId,
        workerId,
        dispatcher
      );
    },
    {
      connection: workerConn,
      prefix: getBullMqPrefix(),
      concurrency: options?.concurrency ?? 8,
      drainDelay: 15,
    }
  );

  worker.on("failed", (job, err) => {
    console.error(`[worker:${workerId}] Job ${job?.id} (task=${job?.data?.taskId}) failed:`, err);
  });

  const sweepIntervalMs = Math.max(
    5_000,
    Number(process.env.WORKER_SWEEP_INTERVAL_MS ?? 60_000)
  );
  const sweepTimer = setInterval(() => {
    recoverStuckLeasesAndTimers(db, dispatcher).catch((err) => {
      console.error("[worker] Sweeper tick error:", err);
    });
  }, sweepIntervalMs);
  sweepTimer.unref();

  const stop = async () => {
    clearInterval(sweepTimer);
    await worker.close();
    await dispatcher.close();
    await connection.quit();
    await workerConn.quit();
  };

  return { worker, dispatcher, stop };
}
