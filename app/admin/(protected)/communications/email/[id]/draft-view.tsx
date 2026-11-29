import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { Campaign } from "@/lib/email/server";
import { when } from "../labels";

/**
 * A draft for someone who can see it but not change it (email.view, or email.send without
 * email.compose, in its scope; ADR 0035). The message as written so far; its audience is counted
 * when a composer or sender opens it.
 */
export function DraftView({ campaign }: { campaign: Campaign }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Draft</CardTitle>
        <CardDescription>
          From {campaign.committee ?? "the Society"}. Started{" "}
          {when(campaign.createdAt)}
          {campaign.createdByEmail ? ` by ${campaign.createdByEmail}` : ""}
          {campaign.updatedAt ? `, last saved ${when(campaign.updatedAt)}` : ""}
          . Only a composer of its scope can edit or send it.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 @3xl/main:grid-cols-2">
        {campaign.language !== "ar" ? (
          <div lang="en">
            <p className="font-medium">{campaign.subjectEn || "No subject"}</p>
            <pre className="mt-2 text-sm whitespace-pre-wrap">
              {campaign.bodyEn || "No message yet."}
            </pre>
          </div>
        ) : null}
        {campaign.language !== "en" ? (
          <div lang="ar" dir="rtl">
            <p className="font-medium">{campaign.subjectAr || "بدون موضوع"}</p>
            <pre className="mt-2 text-sm whitespace-pre-wrap">
              {campaign.bodyAr || "لا توجد رسالة بعد."}
            </pre>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
