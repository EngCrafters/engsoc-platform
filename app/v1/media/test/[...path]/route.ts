import { mediaConfiguration, readTestFile } from "@/lib/media/storage";

export const dynamic = "force-dynamic";

const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

/**
 * The test media storage's files (MEDIA_STORAGE=test, ADR 0043): local development and the browser
 * tests only. Anywhere else, including Vercel, this route answers 404.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const config = mediaConfiguration();
  if (!config.configured || config.storage.kind !== "test")
    return new Response(null, { status: 404 });
  const { path } = await params;
  const pathname = path.join("/");
  const type = TYPES[pathname.split(".").pop() ?? ""];
  const bytes = type ? await readTestFile(pathname) : null;
  if (!bytes) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": type,
      "Cache-Control": "public, max-age=31536000, immutable",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
