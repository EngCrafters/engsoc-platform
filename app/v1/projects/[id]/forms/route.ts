import { getProjectForms } from "@/lib/forms/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** A published project's public registration forms (ADR 0046), for the website. */
export async function GET(request: Request, { params }: Params) {
  return getProjectForms(request, (await params).id);
}
