"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { FormTemplate } from "@/lib/forms/types";
import { duplicateTemplateAction, templateStatusAction } from "../actions";

/** What can be done with one template: use it, open or edit it, duplicate it, change its status. */
export function TemplateActions({
  template: t,
  owners,
  canUse,
}: {
  template: FormTemplate;
  owners: { value: string; label: string }[];
  canUse: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const status = (action: "publish" | "unpublish" | "archive" | "restore") =>
    start(async () => {
      const result = await templateStatusAction(t.id, action);
      if (!result.ok) return void toast.error(result.message);
      toast.success(result.message);
      router.refresh();
    });
  return (
    <div className="flex flex-wrap gap-2">
      {canUse && t.status === "published" ? (
        <Button asChild size="sm">
          <Link href={`/admin/forms?template=${t.id}#new-title`}>Use</Link>
        </Button>
      ) : null}
      <Button asChild size="sm" variant="outline">
        <Link href={`/admin/forms/templates/${t.id}`}>
          {t.abilities.edit ? "Edit" : "Open"}
        </Link>
      </Button>
      {owners.length ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            start(async () => {
              const owner =
                t.committeeId && owners.some((o) => o.value === t.committeeId)
                  ? t.committeeId
                  : owners[0].value || null;
              const result = await duplicateTemplateAction(t.id, owner);
              if (!result.ok) return void toast.error(result.message);
              toast.success(result.message);
              router.push(`/admin/forms/templates/${result.id}`);
            })
          }
        >
          Duplicate
        </Button>
      ) : null}
      {t.abilities.status ? (
        <>
          {t.status === "draft" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => status("publish")}
            >
              Publish
            </Button>
          ) : null}
          {t.status === "published" && !t.builtIn ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => status("unpublish")}
            >
              Unpublish
            </Button>
          ) : null}
          {t.status !== "archived" ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => status("archive")}
            >
              Archive
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => status("restore")}
            >
              Restore
            </Button>
          )}
        </>
      ) : null}
    </div>
  );
}
