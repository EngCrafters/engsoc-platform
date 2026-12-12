import "server-only";

import { authenticate } from "@/lib/api/auth";
import {
  corsHeaders,
  isAllowedOrigin,
  preflight,
  type CorsPolicy,
} from "@/lib/api/cors";
import {
  json,
  problem,
  readJsonBody,
  readMultipartBody,
  requestIdFrom,
} from "@/lib/api/http";
import { logServerError } from "@/lib/api/log";
import type { RegistrationConflictReason } from "@/lib/api/problems";
import { bearerToken, verifyMemberAccessToken } from "@/lib/auth/member";
import { resolveClientIp } from "@/lib/client-ip/server";
import { scheduleAutomaticCertificates } from "@/lib/certificates/schedule";
import { scheduleEmailDispatch } from "@/lib/email/dispatch";
import {
  formMyRegistration,
  formPublic,
  projectPublicForms,
  formRegister,
  formUpdateAnswers,
  formUploadBegin,
  formUploadReady,
  formWithdraw,
  type Result,
  type Submission,
} from "./server";
import type { PublicForm } from "./types";
import { publicStructure, teammateQuestions } from "./teammates";
import {
  checkFormFile,
  cleanFileName,
  formFileBucket,
  storeFormFile,
} from "./uploads";

// Core's public form API (ADR 0046). Routes check the transport (shape, size, origin, token);
// every rule (state, capacity, duplicates, answers, teams, files) is decided by the database.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A submission's answers and team: at most 64 KiB of JSON. */
export const MAX_SUBMISSION_BYTES = 64 * 1024;
const READ_CACHE = "public, s-maxage=15, stale-while-revalidate=60";

export const FORM_MEMBER_CORS: CorsPolicy = {
  methods: "GET, POST, PATCH, DELETE, OPTIONS",
  headers: "Authorization, Content-Type, X-Request-Id",
};
const PUBLIC_POST_CORS: CorsPolicy = {
  methods: "POST, OPTIONS",
  headers: "Authorization, Content-Type, X-Request-Id",
};

export const formPreflight = (request: Request) =>
  preflight(request, requestIdFrom(request), FORM_MEMBER_CORS);
export const uploadPreflight = (request: Request) =>
  preflight(request, requestIdFrom(request), PUBLIC_POST_CORS);

const REASONS: Record<string, RegistrationConflictReason> = {
  ALREADY_REGISTERED: "already-registered",
  ALREADY_WAITLISTED: "already-waitlisted",
  ALREADY_PENDING: "already-pending",
  ALREADY_IN_TEAM: "already-in-team",
  REGISTRATION_CLOSED: "registration-closed",
  REGISTRATION_AVAILABLE: "registration-available",
  NOT_OPEN: "not-open",
  MEMBERS_ONLY: "members-only",
  EDIT_NOT_ALLOWED: "edit-not-allowed",
  WITHDRAW_NOT_ALLOWED: "withdraw-not-allowed",
};

/** A routine's refusal as an RFC 9457 problem. */
export function formProblem(
  result: Result,
  requestId: string,
  headers: Record<string, string>
): Response {
  const code = result.code;
  if (code === "FORM_NOT_FOUND" || code === "NOT_FOUND")
    return problem("not-found", requestId, { headers });
  if (code === "MEMBER_REQUIRED" || code === "EMAIL_UNCONFIRMED")
    return problem("forbidden", requestId, {
      headers,
      errors: [{ field: "member", code }],
    });
  if (code === "RATE_LIMITED")
    return problem("rate-limited", requestId, {
      headers: { ...headers, "retry-after": "600" },
    });
  if (code === "VALIDATION_ERROR" || code === "PHONE_REQUIRED") {
    const problems = Array.isArray(result.problems)
      ? (result.problems as { question: string | null; code: string }[])
      : [];
    return problem("invalid-fields", requestId, {
      headers,
      errors:
        code === "PHONE_REQUIRED"
          ? [{ field: "phone", code: "required" }]
          : problems.length
            ? problems.slice(0, 100).map((p) => ({
                field: p.question ?? "answers",
                code: p.code,
              }))
            : [{ field: "form", code: "invalid" }],
    });
  }
  if (code === "FULL")
    return problem("conflict", requestId, {
      headers,
      reason: result.waitlist ? "event-full" : "waitlist-unavailable",
    });
  const reason = REASONS[code];
  if (reason) return problem("conflict", requestId, { headers, reason });
  return problem("service-unavailable", requestId, { headers });
}

function badBody(
  value: unknown
): { ok: true; spec: Submission } | { ok: false; field: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return { ok: false, field: "body" };
  const v = value as Record<string, unknown>;
  const allowed = [
    "name",
    "email",
    "phone",
    "intent",
    "participation",
    "answers",
    "team",
  ];
  const unexpected = Object.keys(v).find((k) => !allowed.includes(k));
  if (unexpected) return { ok: false, field: unexpected };
  for (const key of ["name", "email", "phone"] as const)
    if (v[key] !== undefined && typeof v[key] !== "string")
      return { ok: false, field: key };
  if (
    v.intent !== undefined &&
    v.intent !== "register" &&
    v.intent !== "join_waitlist"
  )
    return { ok: false, field: "intent" };
  if (
    v.participation !== undefined &&
    v.participation !== "individual" &&
    v.participation !== "team"
  )
    return { ok: false, field: "participation" };
  if (
    v.answers !== undefined &&
    (typeof v.answers !== "object" ||
      v.answers === null ||
      Array.isArray(v.answers))
  )
    return { ok: false, field: "answers" };
  if (
    v.team !== undefined &&
    v.team !== null &&
    (typeof v.team !== "object" || Array.isArray(v.team))
  )
    return { ok: false, field: "team" };
  return { ok: true, spec: v as Submission };
}

/**
 * A form as the website reads it: which questions are collected from teammates (ADR 0053) is a list
 * of its own, and the questions themselves keep the shape every website version knows.
 */
export const publicForm = (form: PublicForm): PublicForm => ({
  ...form,
  structure: publicStructure(form.structure),
  teammateQuestions: teammateQuestions(form.structure, form.participation),
});

/** GET /v1/forms/{id}: a published form for the website (the website's API key). */
export async function getForm(request: Request, id: string) {
  const requestId = requestIdFrom(request);
  const origin = request.headers.get("origin");
  const cors = corsHeaders(origin);
  if (origin !== null && !isAllowedOrigin(origin))
    return problem("forbidden", requestId, { headers: cors });
  const auth = await authenticate(request);
  if (!auth.ok) return problem(auth.reason, requestId, { headers: cors });
  if (!UUID.test(id)) return problem("not-found", requestId, { headers: cors });
  try {
    const result = await formPublic(id.toLowerCase());
    if (result.code !== "SUCCESS" || !result.form)
      return problem("not-found", requestId, { headers: cors });
    return json(
      { data: publicForm(result.form) },
      { requestId, cacheControl: READ_CACHE, headers: cors }
    );
  } catch (error) {
    logServerError("form_read_failed", error, requestId);
    return problem("service-unavailable", requestId, { headers: cors });
  }
}

/** GET /v1/projects/{id}/forms: a published project's forms, for its page (the website's API key). */
export async function getProjectForms(request: Request, id: string) {
  const requestId = requestIdFrom(request);
  const origin = request.headers.get("origin");
  const cors = corsHeaders(origin);
  if (origin !== null && !isAllowedOrigin(origin))
    return problem("forbidden", requestId, { headers: cors });
  const auth = await authenticate(request);
  if (!auth.ok) return problem(auth.reason, requestId, { headers: cors });
  if (!UUID.test(id)) return problem("not-found", requestId, { headers: cors });
  try {
    const result = await projectPublicForms(id.toLowerCase());
    if (result.code !== "SUCCESS")
      return problem("not-found", requestId, { headers: cors });
    return json(
      { data: result.forms ?? [] },
      { requestId, cacheControl: READ_CACHE, headers: cors }
    );
  } catch (error) {
    logServerError("project_forms_read_failed", error, requestId);
    return problem("service-unavailable", requestId, { headers: cors });
  }
}

const created = (
  result: Result,
  requestId: string,
  headers: Record<string, string>
) =>
  json(
    { data: { status: result.status, registrationId: result.registrationId } },
    { status: 201, requestId, cacheControl: "no-store", headers }
  );

/** POST /v1/forms/{id}/registrations: a guest registers (rate-limited by address). */
export async function registerGuest(request: Request, id: string) {
  const requestId = requestIdFrom(request);
  const origin = request.headers.get("origin");
  const cors = corsHeaders(origin, PUBLIC_POST_CORS);
  if (origin !== null && !isAllowedOrigin(origin))
    return problem("forbidden", requestId, { headers: cors });
  if (!UUID.test(id)) return problem("not-found", requestId, { headers: cors });
  const body = await readJsonBody(request, MAX_SUBMISSION_BYTES);
  if (!body.ok) return problem(body.reason, requestId, { headers: cors });
  const checked = badBody(body.value);
  if (!checked.ok)
    return problem("invalid-fields", requestId, {
      headers: cors,
      errors: [{ field: checked.field, code: "invalid" }],
    });
  if (
    typeof checked.spec.name !== "string" ||
    typeof checked.spec.email !== "string"
  )
    return problem("invalid-fields", requestId, {
      headers: cors,
      errors: [
        ...(typeof checked.spec.name !== "string"
          ? [{ field: "name", code: "required" }]
          : []),
        ...(typeof checked.spec.email !== "string"
          ? [{ field: "email", code: "required" }]
          : []),
      ],
    });
  const ip = resolveClientIp(request.headers);
  if (!ip.ok)
    return problem("service-unavailable", requestId, { headers: cors });
  try {
    const result = await formRegister(
      id.toLowerCase(),
      null,
      ip.ip,
      checked.spec
    );
    if (["SUCCESS", "WAITLISTED", "PENDING"].includes(result.code)) {
      // Automatic emails and, when confirmed, an automatic certificate (ADR 0047).
      scheduleEmailDispatch();
      if (result.code === "SUCCESS") scheduleAutomaticCertificates();
      return created(result, requestId, cors);
    }
    return formProblem(result, requestId, cors);
  } catch (error) {
    logServerError("form_registration_failed", error, requestId);
    return problem("service-unavailable", requestId, { headers: cors });
  }
}

/** The signed-in member of a request, with this policy's CORS headers. */
async function member(
  request: Request,
  policy: CorsPolicy
): Promise<
  | { response: Response }
  | { actor: string; requestId: string; cors: Record<string, string> }
> {
  const requestId = requestIdFrom(request);
  const cors = corsHeaders(request.headers.get("origin"), policy);
  if (
    request.headers.has("origin") &&
    !isAllowedOrigin(request.headers.get("origin"))
  )
    return { response: problem("forbidden", requestId, { headers: cors }) };
  const token = bearerToken(request);
  if (!token)
    return { response: problem("unauthorized", requestId, { headers: cors }) };
  const actor = await verifyMemberAccessToken(token);
  if (!actor.ok)
    return {
      response: problem(
        actor.reason === "unauthorized"
          ? "unauthorized"
          : "service-unavailable",
        requestId,
        { headers: cors }
      ),
    };
  return { actor: actor.userId, requestId, cors };
}

/** POST /v1/me/forms/{id}/registrations: a member registers (identity from the profile). */
export async function registerMember(request: Request, id: string) {
  const auth = await member(request, FORM_MEMBER_CORS);
  if ("response" in auth) return auth.response;
  const { actor, requestId, cors } = auth;
  if (!UUID.test(id)) return problem("not-found", requestId, { headers: cors });
  const body = await readJsonBody(request, MAX_SUBMISSION_BYTES);
  if (!body.ok) return problem(body.reason, requestId, { headers: cors });
  const checked = badBody(body.value);
  if (
    !checked.ok ||
    checked.spec.name !== undefined ||
    checked.spec.email !== undefined ||
    checked.spec.phone !== undefined
  )
    return problem("invalid-fields", requestId, {
      headers: cors,
      errors: [
        { field: checked.ok ? "identity" : checked.field, code: "invalid" },
      ],
    });
  try {
    const result = await formRegister(
      id.toLowerCase(),
      actor,
      null,
      checked.spec
    );
    if (["SUCCESS", "WAITLISTED", "PENDING"].includes(result.code)) {
      // Automatic emails and, when confirmed, an automatic certificate (ADR 0047).
      scheduleEmailDispatch();
      if (result.code === "SUCCESS") scheduleAutomaticCertificates();
      return created(result, requestId, cors);
    }
    return formProblem(result, requestId, cors);
  } catch (error) {
    logServerError("form_registration_failed", error, requestId);
    return problem("service-unavailable", requestId, { headers: cors });
  }
}

/** GET, PATCH (edit) and DELETE (withdraw) /v1/me/forms/{id}/registration. */
export async function ownRegistration(request: Request, id: string) {
  const auth = await member(request, FORM_MEMBER_CORS);
  if ("response" in auth) return auth.response;
  const { actor, requestId, cors } = auth;
  if (!UUID.test(id)) return problem("not-found", requestId, { headers: cors });
  const form = id.toLowerCase();
  try {
    if (request.method === "GET") {
      const result = await formMyRegistration(actor, form);
      if (result.code !== "SUCCESS")
        return formProblem(result, requestId, cors);
      return json(
        {
          data: {
            registration: result.registration,
            structure: result.structure && publicStructure(result.structure),
            canEdit: result.canEdit,
            canWithdraw: result.canWithdraw,
          },
        },
        { requestId, cacheControl: "private, no-store", headers: cors }
      );
    }
    if (request.method === "DELETE") {
      const result = await formWithdraw(actor, form);
      if (result.code !== "SUCCESS")
        return formProblem(result, requestId, cors);
      return json(
        { data: { status: "withdrawn" } },
        { requestId, cacheControl: "no-store", headers: cors }
      );
    }
    const body = await readJsonBody(request, MAX_SUBMISSION_BYTES);
    if (!body.ok) return problem(body.reason, requestId, { headers: cors });
    const checked = badBody(body.value);
    const spec = checked.ok ? checked.spec : null;
    if (
      !spec ||
      spec.name !== undefined ||
      spec.email !== undefined ||
      spec.phone !== undefined ||
      spec.intent !== undefined
    )
      return problem("invalid-fields", requestId, {
        headers: cors,
        errors: [
          { field: checked.ok ? "body" : checked.field, code: "invalid" },
        ],
      });
    const result = await formUpdateAnswers(actor, form, {
      participation: spec.participation,
      answers: spec.answers,
      team: spec.team,
    });
    if (result.code !== "SUCCESS") return formProblem(result, requestId, cors);
    return json(
      { data: { status: "updated" } },
      { requestId, cacheControl: "no-store", headers: cors }
    );
  } catch (error) {
    logServerError("form_own_registration_failed", error, requestId);
    return problem("service-unavailable", requestId, { headers: cors });
  }
}

/**
 * POST /v1/forms/{id}/uploads (multipart: questionId, file): a file answer, stored before the
 * registration is sent. A member's token is optional (then the member's limit applies, and
 * members-only forms accept it); without one the client address is the limit's key.
 */
export async function uploadFile(request: Request, id: string) {
  const requestId = requestIdFrom(request);
  const origin = request.headers.get("origin");
  const cors = corsHeaders(origin, PUBLIC_POST_CORS);
  if (origin !== null && !isAllowedOrigin(origin))
    return problem("forbidden", requestId, { headers: cors });
  if (!UUID.test(id)) return problem("not-found", requestId, { headers: cors });
  let actor: string | null = null;
  if (bearerToken(request)) {
    const auth = await member(request, PUBLIC_POST_CORS);
    if ("response" in auth) return auth.response;
    actor = auth.actor;
  }
  let ip: string | null = null;
  if (!actor) {
    const resolved = resolveClientIp(request.headers);
    if (!resolved.ok)
      return problem("service-unavailable", requestId, { headers: cors });
    ip = resolved.ip;
  }
  const body = await readMultipartBody(request);
  if (!body.ok) return problem(body.reason, requestId, { headers: cors });
  const keys = [...new Set([...body.form.keys()])];
  const file = body.form.get("file");
  const questionId = body.form.get("questionId");
  if (
    keys.some((k) => k !== "file" && k !== "questionId") ||
    body.form.getAll("file").length !== 1 ||
    !(file instanceof File) ||
    typeof questionId !== "string"
  )
    return problem("invalid-fields", requestId, {
      headers: cors,
      errors: [{ field: "file", code: "required" }],
    });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const checked = checkFormFile(bytes);
  if (!checked.ok)
    return problem(
      checked.code === "too_large" ? "payload-too-large" : "invalid-fields",
      requestId,
      {
        headers: cors,
        errors: [{ field: "file", code: checked.code }],
      }
    );
  let bucket: string;
  try {
    bucket = formFileBucket();
  } catch {
    return problem("service-unavailable", requestId, {
      headers: cors,
      reason: "not-configured",
    });
  }
  try {
    const begun = await formUploadBegin(id.toLowerCase(), actor, ip, {
      questionId,
      mediaType: checked.mediaType,
      byteSize: bytes.byteLength,
      sha256: checked.sha256,
      fileName: cleanFileName(file.name),
      bucket,
    });
    if (begun.code !== "SUCCESS" || !begun.id || !begun.key) {
      if (begun.code === "UNSUPPORTED_TYPE" || begun.code === "TOO_LARGE")
        return problem("invalid-fields", requestId, {
          headers: cors,
          errors: [
            {
              field: "file",
              code:
                begun.code === "TOO_LARGE" ? "too_large" : "unsupported_type",
            },
          ],
        });
      return formProblem(begun, requestId, cors);
    }
    await storeFormFile(begun.key, bytes, checked.mediaType);
    const ready = await formUploadReady(begun.id);
    if (ready.code !== "SUCCESS")
      return problem("service-unavailable", requestId, { headers: cors });
    return json(
      {
        data: {
          uploadId: begun.id,
          fileName: cleanFileName(file.name),
          mediaType: checked.mediaType,
          byteSize: bytes.byteLength,
        },
      },
      { status: 201, requestId, cacheControl: "no-store", headers: cors }
    );
  } catch (error) {
    logServerError("form_upload_failed", error, requestId);
    return problem("service-unavailable", requestId, { headers: cors });
  }
}
