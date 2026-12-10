import { getManagerContext } from "@/lib/auth/manager";
import { isUuid } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { formUploadFile } from "@/lib/forms/server";
import { readFormFile } from "@/lib/forms/uploads";

export const dynamic = "force-dynamic";

/**
 * A file answer of a registration (ADR 0046), downloaded by someone who sees the form's
 * responses. Private storage, never cached, always an attachment.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ upload: string }> }
) {
  const manager = await getManagerContext();
  const { upload } = await params;
  if (manager.kind !== "manager" || !isUuid(upload))
    return new Response(null, { status: 404 });
  try {
    const file = await formUploadFile(manager.userId, upload);
    if (file.code !== "SUCCESS" || !file.key || !file.mediaType)
      return new Response(null, { status: 404 });
    const bytes = await readFormFile(file.key);
    if (!bytes) return new Response(null, { status: 404 });
    const name = (file.fileName ?? "file").replace(/["\\\r\n]/g, "_");
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": file.mediaType,
        "content-disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    logServerError("form_file_failed", error);
    return new Response(null, { status: 503 });
  }
}
