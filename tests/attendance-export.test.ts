import { inflateRawSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ manager: vi.fn(), list: vi.fn() }));
vi.mock("@/lib/auth/manager", () => ({ getManagerContext: state.manager }));
vi.mock("@/lib/event-management/server", () => ({
  listAttendance: state.list,
}));
const { POST } =
  await import("../app/admin/(protected)/events/[id]/attendance/export/route");
const EVENT = "11111111-1111-4111-8111-111111111111";
const ctx = { params: Promise.resolve({ id: EVENT }) };
/** The text files inside a ZIP (an .xlsx), read from its central directory. */
function unzip(file: Buffer) {
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = file.readUInt16LE(end + 10);
  let at = file.readUInt32LE(end + 16);
  const files: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const size = file.readUInt32LE(at + 20);
    const nameLength = file.readUInt16LE(at + 28);
    const local = file.readUInt32LE(at + 42);
    const name = file.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const start = local + 30 + file.readUInt16LE(local + 26);
    files[name] = inflateRawSync(file.subarray(start, start + size)).toString(
      "utf8"
    );
    at += 46 + nameLength;
  }
  return files;
}
function request(
  origin = "https://admin.example",
  body = "filter=all&search="
) {
  return new Request(
    `https://admin.example/admin/events/${EVENT}/attendance/export`,
    {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body,
    }
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("APP_ORIGIN", "https://admin.example");
  state.manager.mockResolvedValue({
    kind: "manager",
    userId: "22222222-2222-4222-8222-222222222222",
  });
  state.list.mockResolvedValue({
    code: "SUCCESS",
    rows: [
      {
        id: EVENT,
        name: '=HYPERLINK("bad")',
        email: "member@example.test",
        status: "confirmed",
        attended: true,
        checkedInAt: "2026-10-20T10:00:00Z",
        registeredAt: "2026-10-19T10:00:00Z",
        method: "pass",
        walkIn: true,
        phone: "private-must-not-export",
      },
    ],
  });
});
describe("private attendance CSV", () => {
  it("requires same-origin POST and current management scope", async () => {
    expect((await POST(request("https://evil.test"), ctx)).status).toBe(403);
    expect(state.manager).not.toHaveBeenCalled();
    state.manager.mockResolvedValue({ kind: "anonymous" });
    expect((await POST(request(), ctx)).status).toBe(401);
    state.manager.mockResolvedValue({ kind: "manager", userId: EVENT });
    state.list.mockResolvedValue({ code: "NOT_FOUND" });
    expect((await POST(request(), ctx)).status).toBe(404);
  });
  it("exports a bounded explicit projection with formula escaping and no phone leakage", async () => {
    const response = await POST(request(), ctx);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const text = await response.text();
    expect(text).toContain('"\'=HYPERLINK(""bad"")"');
    expect(text).toContain("member@example.test");
    expect(text).not.toContain("private-must-not-export");
    expect(state.list).toHaveBeenCalledWith(
      expect.any(String),
      { kind: "event", id: EVENT },
      "all",
      "",
      0,
      10000,
      true,
      "csv"
    );
    expect(text.split(/\r?\n/)[0]).toContain('"Admission"');
    expect(text).toContain('"walk-in"');
  });
  it("exports the same projection as an Excel workbook of text cells, in Oman time", async () => {
    const response = await POST(
      request(undefined, "filter=walk_in&search=&format=xlsx"),
      ctx
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    expect(response.headers.get("content-disposition")).toBe(
      `attachment; filename="attendance-${EVENT}.xlsx"`
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(state.list).toHaveBeenCalledWith(
      expect.any(String),
      { kind: "event", id: EVENT },
      "walk_in",
      "",
      0,
      10000,
      true,
      "xlsx"
    );
    const files = unzip(Buffer.from(await response.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
    ]);
    const sheet = files["xl/worksheets/sheet1.xml"];
    // A formula stays an escaped inline string: never a <f> cell Excel would evaluate.
    expect(sheet).toContain("=HYPERLINK(&quot;bad&quot;)");
    expect(sheet).not.toContain("<f>");
    expect(sheet).toContain("Walk-in");
    expect(sheet).toContain("Member pass");
    expect(sheet).toContain("2026-10-20 14:00");
    expect(sheet).not.toContain("private-must-not-export");
  });
  it("refuses an unknown or repeated format", async () => {
    expect(
      (await POST(request(undefined, "filter=all&search=&format=pdf"), ctx))
        .status
    ).toBe(400);
    expect(
      (
        await POST(
          request(undefined, "filter=all&search=&format=csv&format=xlsx"),
          ctx
        )
      ).status
    ).toBe(400);
    expect(state.list).not.toHaveBeenCalled();
  });
  it("fails safely on export limits and database outages", async () => {
    state.list.mockResolvedValue({ code: "EXPORT_LIMIT" });
    expect((await POST(request(), ctx)).status).toBe(413);
    state.list.mockRejectedValue(new Error("secret SQL"));
    const failed = await POST(request(), ctx);
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("secret SQL");
  });
});
