import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  getUser: vi.fn(),
  own: vi.fn(),
  read: vi.fn(),
  confirm: vi.fn(),
  certificates: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: state.getUser } }),
}));
vi.mock("@/lib/event-management/server", () => ({
  memberFormAttendance: state.read,
  confirmFormAttendance: state.confirm,
}));
vi.mock("@/lib/members/profile", () => ({ ownFormRegistrations: state.own }));
vi.mock("@/lib/certificates/schedule", () => ({
  scheduleAutomaticCertificates: state.certificates,
}));

import {
  attendancePath,
  attendanceScope,
  scanMessage,
} from "../lib/event-management/attendance";
import { attendanceUrl } from "../lib/event-management/qr";
import { renderDesign, withoutEmptyDetails } from "../lib/email/design";
import { campaignValues, statusLabel } from "../lib/email/render";
import { EVENT_TEMPLATES } from "../lib/event-comms/defaults";
import {
  commPath,
  commScope,
  formKinds,
  overviewScope,
} from "../lib/event-comms/kinds";

const list = await import("../app/v1/me/forms/route");
const attendance = await import("../app/v1/me/forms/[id]/attendance/route");

// Attendance, communications and certificates on registration forms (ADR 0047): the scopes that
// choose an event's routine or a form's, the form's links and emails, and the member API.

const USER = "11111111-1111-4111-8111-111111111111";
const FORM = "22222222-2222-4222-8222-222222222222";
const CODE = "a".repeat(64);
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJlLXZhbHVl";
const ctx = (id = FORM) => ({ params: Promise.resolve({ id }) });
const request = (method = "GET", body?: unknown, auth = true) =>
  new Request("https://api.essqu.com/v1/me/forms", {
    method,
    headers: {
      origin: "https://essqu.com",
      "content-type": "application/json",
      ...(auth ? { authorization: `Bearer ${JWT}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CORE_API_ALLOWED_ORIGINS", "https://essqu.com");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://synthetic.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "synthetic");
  vi.stubEnv("PUBLIC_WEBSITE_ORIGIN", "https://essqu.com");
  state.getUser.mockResolvedValue({
    data: { user: { id: USER } },
    error: null,
  });
});

describe("scopes", () => {
  it("accept only an event or a form with a UUID", () => {
    expect(attendanceScope({ kind: "form", id: FORM })).toEqual({
      kind: "form",
      id: FORM,
    });
    for (const bad of [
      null,
      FORM,
      { kind: "project", id: FORM },
      { kind: "form", id: "x" },
    ])
      expect(attendanceScope(bad)).toBeNull();
    // Communications also take the event id alone (the 0052 contract).
    expect(commScope(FORM)).toEqual({ kind: "event", id: FORM });
    expect(commScope({ kind: "form", id: FORM })?.kind).toBe("form");
    for (const bad of [null, "x", { kind: "project", id: FORM }, {}])
      expect(commScope(bad)).toBeNull();
  });

  it("lead to the event's or the form's pages", () => {
    expect(attendancePath({ kind: "form", id: FORM })).toBe(
      `/admin/forms/${FORM}/attendance`
    );
    expect(commPath({ kind: "event", id: FORM })).toBe(`/admin/events/${FORM}`);
    expect(overviewScope({ id: null, formId: FORM })).toEqual({
      kind: "form",
      id: FORM,
    });
    expect(attendanceUrl({ kind: "form", id: FORM }, CODE)).toBe(
      `https://essqu.com/forms/${FORM}/attendance#checkin=${CODE}`
    );
    expect(attendanceUrl({ kind: "event", id: FORM })).toBe(
      `https://essqu.com/events/${FORM}/attendance`
    );
  });

  it("keep the event-only kinds to events", () => {
    expect(formKinds(true)).toContain("cancellation");
    expect(formKinds(false)).toHaveLength(10);
    expect(formKinds(false)).not.toContain("date_changed");
  });
});

describe("a form's emails", () => {
  const delivery = (context: Record<string, unknown>) => ({
    email: "a@example.test",
    name: "A",
    language: "both" as const,
    subjectEn: null,
    subjectAr: null,
    bodyEn: null,
    bodyAr: null,
    context,
  });

  it("link to the form, and an event's to the event", () => {
    expect(campaignValues(delivery({ formId: FORM })).en.eventLink).toBe(
      `https://essqu.com/forms/${FORM}`
    );
    expect(
      campaignValues(delivery({ formId: FORM, eventId: USER })).en.eventLink
    ).toBe(`https://essqu.com/events/${USER}`);
    expect(statusLabel("pending", "en")).toBe("Awaiting review");
    expect(statusLabel("toString", "en")).toBeNull();
  });

  it("leave out the date, time and place a form does not have", () => {
    const render = (context: Record<string, unknown>) => {
      const values = campaignValues(
        delivery({ formId: FORM, eventName: "Open call", ...context })
      );
      return renderDesign(
        withoutEmptyDetails(EVENT_TEMPLATES.accepted.design, values),
        {
          language: "both",
          subject: "s",
          values: values.en,
          valuesAr: values.ar,
          assetOrigin: null,
          unsubscribeUrl: null,
        }
      ).text;
    };
    const bare = render({});
    expect(bare).toContain("Open call");
    for (const label of ["Date:", "Time:", "Location:", "المكان"])
      expect(bare).not.toContain(label);
    const placed = render({ eventLocation: "Hall B" });
    expect(placed).toContain("Location: Hall B");
    expect(placed).not.toContain("Date:");
  });
});

describe("the member API for forms", () => {
  it("lists the member's own form registrations, privately", async () => {
    expect((await list.GET(request("GET", undefined, false))).status).toBe(401);
    state.own.mockResolvedValue({ code: "SUCCESS", registrations: [] });
    const response = await list.GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).data.registrations).toEqual([]);
    expect(state.own).toHaveBeenCalledWith(USER);
    state.own.mockRejectedValue(new Error("secret SQL"));
    const failed = await list.GET(request());
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("secret SQL");
  });

  it("checks a member in with the live code only, and finishes a new certificate", async () => {
    expect((await attendance.GET(request(), ctx("x"))).status).toBe(404);
    state.read.mockResolvedValue({ code: "NOT_FOUND" });
    expect((await attendance.GET(request(), ctx())).status).toBe(404);
    for (const body of [{}, { challenge: "x" }, { challenge: CODE, more: 1 }])
      expect((await attendance.POST(request("POST", body), ctx())).status).toBe(
        409
      );
    expect(state.confirm).not.toHaveBeenCalled();
    state.confirm.mockResolvedValue({
      code: "SUCCESS",
      alreadyAttended: false,
    });
    expect(
      (await attendance.POST(request("POST", { challenge: CODE }), ctx()))
        .status
    ).toBe(200);
    expect(state.confirm).toHaveBeenCalledWith(USER, FORM, CODE);
    expect(state.certificates).toHaveBeenCalledTimes(1);
    state.confirm.mockResolvedValue({ code: "SUCCESS", alreadyAttended: true });
    await attendance.POST(request("POST", { challenge: CODE }), ctx());
    expect(state.certificates).toHaveBeenCalledTimes(1);
  });

  it("tells someone awaiting review so, not that the service failed", async () => {
    state.confirm.mockResolvedValue({ code: "PENDING_REVIEW" });
    const response = await attendance.POST(
      request("POST", { challenge: CODE }),
      ctx()
    );
    expect(response.status).toBe(409);
    expect((await response.json()).errors[0].code).toBe("PENDING_REVIEW");
    expect(scanMessage("PENDING_REVIEW", "Sara").text).toContain(
      "not accepted yet"
    );
  });
});
