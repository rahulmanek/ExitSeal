export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const { isRedisConfigured, getQueueDispatcher } = await import(
    "@/lib/server-context"
  );

  const shouldEmbed =
    !isRedisConfigured() || process.env.EXITSEAL_EMBEDDED_WORKER === "true";

  if (shouldEmbed) {
    const { startEmbeddedSweeper } = await import("@exitseal/workflow");
    startEmbeddedSweeper(getQueueDispatcher());
  }
}
