import { logServerError } from "@/lib/api/log";
import { preflight, type CorsPolicy } from "@/lib/api/cors";
import { memberRequest, memberResult } from "@/lib/event-management/api";
import { json, problem, requestIdFrom } from "@/lib/api/http";
import {
  MAX_PHOTO_UPLOAD_BYTES,
  preparePhoto,
  readPhoto,
  removePhoto,
  uploadPhoto,
} from "@/lib/members/photos";
import {
  memberFeatures,
  ownPhotoKey,
  setOwnPhoto,
} from "@/lib/members/profile";
import { boundedBytes } from "@/lib/api/bounded";
import { ImageError } from "@/lib/images/optimize";
import { IMAGE_TYPES } from "@/lib/images/profiles";
export const dynamic = "force-dynamic";

const PHOTO_CORS: CorsPolicy = {
  methods: "GET, PUT, DELETE, OPTIONS",
  headers: "Authorization, Content-Type, X-Request-Id",
};
export function OPTIONS(request: Request) {
  return preflight(request, requestIdFrom(request), PHOTO_CORS);
}

/** The member's own photo, to the member only (ADR 0023). */
export async function GET(request: Request) {
  const auth = await memberRequest(request);
  if (auth.response) return auth.response;
  try {
    const key = await ownPhotoKey(auth.actor!);
    const photo = key ? await readPhoto(key) : null;
    if (!photo)
      return problem("not-found", auth.requestId!, { headers: auth.cors });
    return new Response(new Uint8Array(photo.bytes), {
      headers: {
        ...auth.cors,
        "content-type": photo.type,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'",
        "x-request-id": auth.requestId!,
      },
    });
  } catch (error) {
    logServerError("member_photo_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
}

/**
 * Replaces the photo with what the image pipeline makes of a JPEG, PNG or WebP of at most 10 MB
 * (ADR 0044): a 512 px square WebP. The answer says what the upload became.
 */
export async function PUT(request: Request) {
  const auth = await memberRequest(request);
  if (auth.response) return auth.response;
  if (!memberFeatures().photoUploads)
    return problem("forbidden", auth.requestId!, {
      headers: auth.cors,
      errors: [{ field: "photo", code: "UPLOADS_DISABLED" }],
    });
  const type = request.headers.get("content-type") ?? "";
  if (!(IMAGE_TYPES as readonly string[]).includes(type))
    return problem("unsupported-media-type", auth.requestId!, {
      headers: auth.cors,
    });
  const bytes = await boundedBytes(request, MAX_PHOTO_UPLOAD_BYTES);
  if (!bytes || !bytes.length)
    return problem("payload-too-large", auth.requestId!, {
      headers: auth.cors,
    });
  let photo;
  try {
    photo = await preparePhoto(Buffer.from(bytes));
  } catch (error) {
    if (!(error instanceof ImageError)) {
      logServerError("member_photo_failed", error, auth.requestId);
      return problem("service-unavailable", auth.requestId!, {
        headers: auth.cors,
      });
    }
    return memberResult(
      { code: "VALIDATION_ERROR", field: "photo" },
      auth.requestId!,
      auth.cors!
    );
  }
  let uploaded;
  try {
    uploaded = await uploadPhoto(photo);
  } catch (error) {
    logServerError("member_photo_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
  try {
    const saved = await setOwnPhoto(auth.actor!, uploaded.key);
    if (saved.code !== "SUCCESS") {
      await removePhoto(uploaded.key);
      return memberResult(saved, auth.requestId!, auth.cors!);
    }
    if (typeof saved.previousKey === "string")
      await removePhoto(saved.previousKey);
    return json(
      {
        data: {
          code: "SUCCESS",
          photoVersion: uploaded.key.split("/")[1]!.split(".")[0],
          image: uploaded.report,
        },
      },
      {
        status: 201,
        requestId: auth.requestId!,
        cacheControl: "no-store",
        headers: auth.cors,
      }
    );
  } catch (error) {
    // The row may have committed; keep the object rather than risk a broken photo.
    logServerError("member_photo_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
}

/** Removing a photo is always allowed, even with uploads switched off. */
export async function DELETE(request: Request) {
  const auth = await memberRequest(request);
  if (auth.response) return auth.response;
  try {
    const saved = await setOwnPhoto(auth.actor!, null);
    if (saved.code === "SUCCESS" && typeof saved.previousKey === "string")
      await removePhoto(saved.previousKey);
    return memberResult(
      saved.code === "SUCCESS" ? { code: "SUCCESS" } : saved,
      auth.requestId!,
      auth.cors!
    );
  } catch (error) {
    logServerError("member_photo_failed", error, auth.requestId);
    return problem("service-unavailable", auth.requestId!, {
      headers: auth.cors,
    });
  }
}
