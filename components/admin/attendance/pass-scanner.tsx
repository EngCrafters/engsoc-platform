"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  scanMessage,
  type AttendanceScope,
} from "@/lib/event-management/attendance";
import { scanPassAction } from "./actions";

type Outcome = ReturnType<typeof scanMessage> & { at: number };
type Detector = {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
};
type Decode = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { inversionAttempts?: "dontInvert" }
) => { data: string } | null;

const TONES: Record<Outcome["tone"], string> = {
  success: "border-emerald-600 text-emerald-700 dark:text-emerald-400",
  info: "border-sky-600 text-sky-700 dark:text-sky-400",
  error: "border-destructive text-destructive",
};

/**
 * Organizer check-in by member pass (ADR 0032). The device camera reads the pass QR (the browser's
 * BarcodeDetector where it has one, jsQR otherwise); a handheld scanner types it into the field
 * and presses Enter. The database verifies the pass, the session and the event's or form's rules.
 */
export function PassScanner({
  scope,
  live,
  onScanned,
}: {
  scope: AttendanceScope;
  live: boolean;
  onScanned: () => void;
}) {
  const [value, setValue] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [camera, setCamera] = useState<
    "off" | "starting" | "on" | "unavailable"
  >("off");
  const [pending, setPending] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const busy = useRef(false);
  const last = useRef<{ token: string; at: number } | null>(null);

  const submit = useCallback(
    async (raw: string, fromCamera = false) => {
      const token = raw.trim();
      if (!token || busy.current) return;
      // The camera sees the same pass many times a second: one request per pass every few
      // seconds. A typed or handheld-scanner submission is always sent.
      if (
        fromCamera &&
        last.current?.token === token &&
        Date.now() - last.current.at < 4_000
      )
        return;
      last.current = { token, at: Date.now() };
      busy.current = true;
      setPending(true);
      try {
        const result = await scanPassAction(scope, token);
        setOutcome({
          ...scanMessage(
            result.code,
            "name" in result ? result.name : null,
            result
          ),
          at: Date.now(),
        });
        if (result.code === "SUCCESS") onScanned();
      } finally {
        busy.current = false;
        setPending(false);
        setValue("");
      }
    },
    [scope, onScanned]
  );

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    setCamera((state) => (state === "unavailable" ? state : "off"));
  }, []);
  useEffect(
    () => () => stream.current?.getTracks().forEach((t) => t.stop()),
    []
  );
  // Scanning needs a live session; a paused or closed session turns the camera off.
  useEffect(() => {
    if (live || !stream.current) return;
    const id = setTimeout(stop, 0);
    return () => clearTimeout(id);
  }, [live, stop]);

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamera("unavailable");
      return;
    }
    setCamera("starting");
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      stream.current = media;
      if (video.current) {
        video.current.srcObject = media;
        await video.current.play();
      }
      setCamera("on");
    } catch {
      stream.current?.getTracks().forEach((track) => track.stop());
      stream.current = null;
      setCamera("unavailable");
    }
  };

  useEffect(() => {
    if (camera !== "on") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    let detector: Detector | null = null;
    const BarcodeDetector = (
      window as unknown as {
        BarcodeDetector?: new (options: { formats: string[] }) => Detector;
      }
    ).BarcodeDetector;
    try {
      if (BarcodeDetector)
        detector = new BarcodeDetector({ formats: ["qr_code"] });
    } catch {
      detector = null;
    }
    let decode: Decode | null = null;
    const tick = async () => {
      if (stopped) return;
      const frame = video.current;
      if (frame && frame.readyState >= 2 && frame.videoWidth) {
        try {
          let text: string | null = null;
          if (detector) {
            text = (await detector.detect(frame))[0]?.rawValue ?? null;
          } else if (context) {
            decode ??= (await import("jsqr")).default as unknown as Decode;
            const scale = Math.min(1, 640 / frame.videoWidth);
            canvas.width = Math.round(frame.videoWidth * scale);
            canvas.height = Math.round(frame.videoHeight * scale);
            context.drawImage(frame, 0, 0, canvas.width, canvas.height);
            const image = context.getImageData(
              0,
              0,
              canvas.width,
              canvas.height
            );
            text =
              decode(image.data, image.width, image.height, {
                inversionAttempts: "dontInvert",
              })?.data ?? null;
          }
          if (text?.startsWith("ESSQU-P1.")) void submit(text, true);
        } catch {
          // A frame that cannot be read is skipped.
        }
      }
      if (!stopped) timer = setTimeout(() => void tick(), 250);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [camera, submit]);

  return (
    <div className="grid content-start gap-4 rounded-lg border p-5">
      <h2 className="font-semibold">Scan member pass</h2>
      <p className="text-xs text-muted-foreground">
        Members show the pass from their profile or the attendance page. Scan it
        with this device&apos;s camera, or with a handheld scanner into the
        field below. A pass changes every minute and works for three, so
        screenshots soon stop working.
      </p>
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(value);
        }}
      >
        <Label htmlFor="pass-code">Member pass code</Label>
        <Input
          id="pass-code"
          value={value}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          placeholder="ESSQU-P1.…"
          disabled={!live || pending}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" disabled={!live || pending || !value.trim()}>
          Check in pass
        </Button>
      </form>
      {/* The preview stays mounted so the stream can attach before it is shown. */}
      <video
        ref={video}
        muted
        playsInline
        aria-label="Camera preview"
        className={camera === "on" ? "w-full rounded-md bg-black" : "hidden"}
      />
      <Button
        variant="outline"
        disabled={!live || camera === "starting"}
        onClick={() => (camera === "on" ? stop() : void start())}
      >
        {camera === "on" ? "Stop camera" : "Scan with camera"}
      </Button>
      {camera === "unavailable" && (
        <p className="text-xs text-muted-foreground">
          The camera is unavailable here (no camera, permission refused, or not
          a secure connection). Use the field above with a handheld scanner.
        </p>
      )}
      {!live && (
        <p className="text-xs text-muted-foreground">
          Open or resume check-in to scan passes.
        </p>
      )}
      {outcome && (
        <p
          key={outcome.at}
          role="status"
          aria-live="polite"
          dir="auto"
          className={`rounded-md border p-3 text-sm font-medium ${TONES[outcome.tone]}`}
        >
          {outcome.text}
        </p>
      )}
    </div>
  );
}
