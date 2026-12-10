import "server-only";
import QRCode from "qrcode";
import type { AttendanceScope } from "./attendance";
import type { CheckinSession } from "./server";

/**
 * The public website's origin for links Core prints or sends (attendance QR codes, certificate
 * verification QR codes and download links). Throws on a value that is not a bare origin.
 */
export function publicWebsiteOrigin() {
  const origin = new URL(
    process.env.PUBLIC_WEBSITE_ORIGIN ?? "https://essqu.com"
  );
  if (
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== "/" ||
    (origin.protocol !== "https:" &&
      // Plain http only for a loopback website outside Vercel production,
      // matching the API's own origin rule.
      !(
        process.env.VERCEL_ENV !== "production" &&
        origin.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(origin.hostname)
      ))
  )
    throw new Error("Invalid public website origin");
  return origin.origin;
}

/** The website page where members check in: an event's, or a form's without an event (ADR 0047). */
export function attendanceUrl(scope: AttendanceScope, checkinCode?: string) {
  const url = new URL(
    `/${scope.kind === "form" ? "forms" : "events"}/${scope.id}/attendance`,
    publicWebsiteOrigin()
  );
  if (checkinCode) url.hash = `checkin=${checkinCode}`;
  return url.href;
}
export async function attendanceQr(url: string) {
  return QRCode.toDataURL(url, {
    errorCorrectionLevel: "M",
    width: 720,
    margin: 4,
  });
}

/** A member's pass (ADR 0032): the token as a QR an organizer's scanner reads at the door. */
export async function memberPassQr(token: string) {
  return QRCode.toDataURL(token, {
    errorCorrectionLevel: "M",
    width: 480,
    margin: 2,
  });
}

/**
 * What an organizer screen shows: while check-in is open, the live code for
 * the current minute (every screen derives the same one); otherwise the
 * attendance page, where members can sign in ahead of time.
 */
export async function checkinDisplay(
  scope: AttendanceScope,
  session: CheckinSession
) {
  const live = session.isOpen && session.checkinCode;
  const url = attendanceUrl(scope, live ? session.checkinCode! : undefined);
  return { ...session, url, qr: await attendanceQr(url) };
}
