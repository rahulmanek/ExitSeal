import { redirect } from "next/navigation";
import {
  getDb,
  isRuntimeEnvConfigured,
  isWorkspaceInitialized,
} from "@exitseal/db";
import { runMigrations } from "@exitseal/db/migrate";
import { SetupWizard } from "@/components/SetupWizard";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  if (isRuntimeEnvConfigured()) {
    try {
      const db = getDb();
      await runMigrations(db);
      if (await isWorkspaceInitialized(db)) {
        redirect("/login");
      }
    } catch {
      // Allow SetupWizard to show step 1 / DB diagnostics
    }
  }

  return (
    <SetupWizard requiresSetupToken={Boolean(process.env.EXITSEAL_SETUP_TOKEN)} />
  );
}
