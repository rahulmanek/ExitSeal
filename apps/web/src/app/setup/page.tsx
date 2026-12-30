import { redirect } from "next/navigation";
import { getDb, isWorkspaceInitialized } from "@exitseal/db";
import { runMigrations } from "@exitseal/db/migrate";
import { SetupWizard } from "@/components/SetupWizard";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  try {
    const db = getDb();
    await runMigrations(db);
    if (await isWorkspaceInitialized(db)) {
      redirect("/login");
    }
  } catch {
    // Allow SetupWizard to display live DB status check
  }

  return (
    <SetupWizard requiresSetupToken={Boolean(process.env.EXITSEAL_SETUP_TOKEN)} />
  );
}
