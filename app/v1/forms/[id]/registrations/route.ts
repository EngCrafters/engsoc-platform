import { registerGuest, uploadPreflight } from "@/lib/forms/api";

export const dynamic = "force-dynamic";
export const OPTIONS = uploadPreflight;

type Params = { params: Promise<{ id: string }> };

/** A guest's registration through a form (ADR 0046). */
export async function POST(request: Request, { params }: Params) {
  return registerGuest(request, (await params).id);
}
