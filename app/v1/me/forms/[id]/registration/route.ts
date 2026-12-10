import { formPreflight, ownRegistration } from "@/lib/forms/api";

export const dynamic = "force-dynamic";
export const OPTIONS = formPreflight;

type Params = { params: Promise<{ id: string }> };

/** The member's own registration: read it, edit its answers, or withdraw (ADR 0046). */
export async function GET(request: Request, { params }: Params) {
  return ownRegistration(request, (await params).id);
}
export async function PATCH(request: Request, { params }: Params) {
  return ownRegistration(request, (await params).id);
}
export async function DELETE(request: Request, { params }: Params) {
  return ownRegistration(request, (await params).id);
}
