import { getForm } from "@/lib/forms/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** A published registration form (ADR 0046), for the website. */
export async function GET(request: Request, { params }: Params) {
  return getForm(request, (await params).id);
}
