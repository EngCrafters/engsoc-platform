import { formPreflight, registerMember } from "@/lib/forms/api";

export const dynamic = "force-dynamic";
export const OPTIONS = formPreflight;

type Params = { params: Promise<{ id: string }> };

/** A signed-in member's registration through a form (ADR 0046). */
export async function POST(request: Request, { params }: Params) {
  return registerMember(request, (await params).id);
}
