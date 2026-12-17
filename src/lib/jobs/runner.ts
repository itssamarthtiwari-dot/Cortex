import { claimDueJobs, completeJob, finishJobWithError, type JobType } from "./queue";
import { processInboundMessageJob, type InboundJobPayload } from "@/lib/conversations/processor";

export type RunJobsResult = {
  processed: number;
  succeeded: number;
  failed: number;
};

/**
 * Runs due queued jobs. Each job is claimed atomically, executed, then marked
 * completed or failed. Exceptions are retried with backoff up to maxAttempts;
 * business outcomes (human handoff, etc.) complete the job without error.
 */
export async function runJobs(
  filter: { workspaceId?: string; type?: JobType; limit?: number } = {},
): Promise<RunJobsResult> {
  const claimed = await claimDueJobs(filter);
  let succeeded = 0;
  let failed = 0;

  for (const job of claimed) {
    try {
      if (job.type === "process_inbound_message") {
        const payload = JSON.parse(job.payload) as InboundJobPayload;
        const result = await processInboundMessageJob(payload);
        if (result.retry) {
          await finishJobWithError(job, result.note ?? "Temporary failure", { retry: true });
          failed += 1;
        } else {
          await completeJob(job.id);
          succeeded += 1;
        }
      } else {
        await finishJobWithError(job, `Unknown job type: ${job.type}`, { retry: false });
        failed += 1;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Job failed unexpectedly.";
      console.error(`[cortex] Job ${job.type} (${job.id}) threw:`, message);
      await finishJobWithError(job, message, { retry: true });
      failed += 1;
    }
  }

  return { processed: claimed.length, succeeded, failed };
}
