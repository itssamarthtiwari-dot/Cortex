import { and, asc, eq, lte } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { jobs, type JobRow } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

export type JobType = "process_inbound_message";

export async function enqueueJob(input: {
  workspaceId: string | null;
  type: JobType;
  payload: Record<string, unknown>;
  maxAttempts?: number;
  runAt?: Date;
}): Promise<string> {
  const id = newId("job");
  const now = new Date();
  await getDb()
    .insert(jobs)
    .values({
      id,
      workspaceId: input.workspaceId,
      type: input.type,
      payload: JSON.stringify(input.payload),
      status: "queued",
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 3,
      runAt: input.runAt ?? now,
      createdAt: now,
      updatedAt: now,
    });
  return id;
}

/**
 * Claims due queued jobs by flipping them to `running` with a conditional
 * update (so two concurrent runners cannot claim the same job).
 */
export async function claimDueJobs(input: {
  workspaceId?: string;
  type?: JobType;
  limit?: number;
  now?: Date;
}): Promise<JobRow[]> {
  const db = getDb();
  const now = input.now ?? new Date();
  const conditions = [eq(jobs.status, "queued"), lte(jobs.runAt, now)];
  if (input.workspaceId) conditions.push(eq(jobs.workspaceId, input.workspaceId));
  if (input.type) conditions.push(eq(jobs.type, input.type));

  const candidates = await db
    .select()
    .from(jobs)
    .where(and(...conditions))
    .orderBy(asc(jobs.runAt), asc(jobs.createdAt))
    .limit(input.limit ?? 10);

  const claimed: JobRow[] = [];
  for (const candidate of candidates) {
    const updated = await db
      .update(jobs)
      .set({ status: "running", attempts: candidate.attempts + 1, updatedAt: new Date() })
      .where(and(eq(jobs.id, candidate.id), eq(jobs.status, "queued")))
      .returning();
    if (updated[0]) claimed.push(updated[0]);
  }
  return claimed;
}

export async function completeJob(jobId: string): Promise<void> {
  await getDb()
    .update(jobs)
    .set({ status: "completed", lastError: null, updatedAt: new Date() })
    .where(eq(jobs.id, jobId));
}

/**
 * Marks a job finished. With `retry: true` and attempts remaining, it goes
 * back to `queued` with linear backoff; otherwise it is permanently `failed`.
 */
export async function finishJobWithError(
  job: JobRow,
  errorMessage: string,
  options: { retry: boolean },
): Promise<"queued" | "failed"> {
  const now = Date.now();
  const safeMessage = errorMessage.slice(0, 500);
  const willRetry = options.retry && job.attempts < job.maxAttempts;
  await getDb()
    .update(jobs)
    .set({
      status: willRetry ? "queued" : "failed",
      lastError: safeMessage,
      runAt: willRetry ? new Date(now + 30_000 * Math.max(1, job.attempts)) : job.runAt,
      updatedAt: new Date(now),
    })
    .where(eq(jobs.id, job.id));
  return willRetry ? "queued" : "failed";
}
