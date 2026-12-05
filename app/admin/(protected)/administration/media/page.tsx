import { ErrorState } from "@/components/admin/error-state";
import { AdminPageHeader } from "@/components/admin/page-header";
import { requireAnyPermission } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { mediaOverview } from "@/lib/media/server";
import { mediaConfiguration } from "@/lib/media/storage";
import type { MediaOverview } from "@/lib/media/types";
import { StorageDashboard } from "./library";

export const dynamic = "force-dynamic";

/** Administration → Storage & media (ADR 0043): the shared media library and its limits. */
export default async function MediaPage() {
  const actor = await requireAnyPermission(
    "media.view",
    "media.upload",
    "media.edit",
    "media.delete",
    "media.settings"
  );
  if (!actor)
    return (
      <ErrorState
        title="Storage & media needs a media permission"
        description="Media permissions are assigned under Administration → Permissions."
      />
    );
  let overview: MediaOverview | null = null;
  try {
    const result = await mediaOverview(actor.userId);
    if (result.code === "SUCCESS")
      overview = result as unknown as MediaOverview;
  } catch (error) {
    logServerError("media_overview_failed", error);
  }
  if (!overview)
    return (
      <ErrorState
        title="The media library could not be loaded"
        description="Reload the page to try again."
      />
    );
  const config = mediaConfiguration();
  return (
    <section aria-labelledby="media-title" className="flex flex-col gap-6">
      <AdminPageHeader
        headingId="media-title"
        title="Storage & media"
        description="Images shared by the email and certificate studios: logos, photos, backgrounds, frames and signatures. The Society's own storage limit keeps use below the provider's allowance."
      />
      <StorageDashboard
        overview={overview}
        storage={
          config.configured
            ? { configured: true, kind: config.storage.kind }
            : { configured: false, reason: config.reason }
        }
      />
    </section>
  );
}
