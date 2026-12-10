import { uploadFile, uploadPreflight } from "@/lib/forms/api";

export const dynamic = "force-dynamic";
export const OPTIONS = uploadPreflight;

type Params = { params: Promise<{ id: string }> };

/** A file answer, uploaded before the registration is sent (ADR 0046). */
export async function POST(request: Request, { params }: Params) {
  return uploadFile(request, (await params).id);
}
