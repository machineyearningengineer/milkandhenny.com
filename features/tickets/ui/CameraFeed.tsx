"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { primeFeedback } from "@/lib/client/feedback";
import { useWakeLock } from "@/hooks/useWakeLock";

/**
 * QR camera preview shared by every scanner surface.
 *
 * Ref-stable callbacks so a re-render can never restart the camera, and a
 * paused flag so a verdict on screen stops further frames being decoded.
 * A refused camera is retryable with a tap — people mis-tap the permission
 * prompt at a busy door, and reloading the page to recover is not obvious.
 *
 * Decoding prefers the native BarcodeDetector, but that API does not exist
 * in Safari — and door helpers are mostly on iPhones — so a pure-JS decoder
 * (jsQR over a canvas) is the fallback rather than a "type it in" shrug.
 *
 * A running camera is what empties a phone, so it rests after a quiet minute, and
 * whenever the page is out of sight. One tap brings it back.
 */

/** How often a frame is looked at. Quicker than a hand can move, and a sixth of the work of every frame. */
const LOOK_EVERY_MS = 100;
/** With no code for this long, there is nobody in the queue. */
const REST_AFTER_MS = 60_000;
/** A code has to leave the picture for this long before it counts as shown again. */
const GONE_AFTER_MS = 1_500;

type Decoder = (video: HTMLVideoElement) => Promise<string | null>;

function nativeDecoder(): Decoder | null {
  const Detector = window.BarcodeDetector;
  if (!Detector) return null;
  const detector = new Detector({ formats: ["qr_code"] });
  return async (video) => {
    const codes = await detector.detect(video);
    return codes[0]?.rawValue ?? null;
  };
}

/**
 * Canvas + jsQR, downscaled: a full-size software decode drains an older iPhone.
 */
async function jsQrDecoder(): Promise<Decoder> {
  const { default: jsQR } = await import("jsqr");
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  return async (video) => {
    if (!context || video.videoWidth === 0) return null;
    const scale = Math.min(1, 640 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    const code = jsQR(image.data, image.width, image.height, {
      inversionAttempts: "dontInvert",
    });
    return code?.data ?? null;
  };
}

/** Picking who came from a group takes the camera off the screen for a moment. It comes back as it was. */
let leftRunning = false;

async function cameraAlreadyAllowed(): Promise<boolean> {
  try {
    const status = await navigator.permissions.query({ name: "camera" as PermissionName });
    return status.state === "granted";
  } catch {
    return false;
  }
}

export function CameraFeed({
  onCode,
  paused,
  startResting = false,
}: {
  /** Once each time a code comes into the picture, however long it is held there. */
  onCode: (raw: string) => void;
  paused: boolean;
  /** Wait for a tap, unless this phone has already said yes to the camera. */
  startResting?: boolean;
}) {
  const [awake, setAwake] = useState(!startResting || leftRunning);
  const videoRef = useRef<HTMLVideoElement>(null);
  const onCodeRef = useRef(onCode);
  const pausedRef = useRef(paused);
  const [message, setMessage] = useState("asking for camera access…");
  const [failed, setFailed] = useState(false);
  // Bumping this restarts the camera effect — the "try again" tap.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    onCodeRef.current = onCode;
  }, [onCode]);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    if (!startResting) return;
    let here = true;
    void cameraAlreadyAllowed().then((allowed) => {
      if (here && allowed) setAwake(true);
    });
    return () => {
      here = false;
    };
  }, [startResting]);

  useEffect(() => {
    window.addEventListener("pointerdown", primeFeedback);
    return () => window.removeEventListener("pointerdown", primeFeedback);
  }, []);

  // Out of sight, the camera is let go. Back in sight, it carries on if it was running.
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const running = awake && visible;
  useEffect(() => {
    leftRunning = awake;
  }, [awake]);
  useWakeLock(running && !failed);

  useEffect(() => {
    if (!running) return;
    let active = true;
    let stream: MediaStream | null = null;
    let next: ReturnType<typeof setTimeout> | undefined;
    let shown = { value: "", at: 0 };
    let lastCodeAt = Date.now();

    const stop = () => {
      active = false;
      clearTimeout(next);
      stream?.getTracks().forEach((track) => track.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
    };

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setFailed(true);
        setMessage("No camera in this browser — type or search below instead.");
        return;
      }

      let decode: Decoder;
      try {
        decode = nativeDecoder() ?? (await jsQrDecoder());
      } catch {
        setFailed(true);
        setMessage("No QR decoder available — type or search below instead.");
        return;
      }

      setFailed(false);
      setMessage("asking for camera access…");

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            frameRate: { ideal: 24, max: 30 },
          },
        });
        if (!active || !videoRef.current) return stop();
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        if (!active) return stop();
        setMessage("Point at their code.");

        lastCodeAt = Date.now();
        const look = async () => {
          if (!active || !videoRef.current) return;
          if (pausedRef.current) {
            // Nobody is looking, so what was in the picture is taken to be there still.
            shown.at = lastCodeAt = Date.now();
          } else {
            try {
              const raw = await decode(videoRef.current);
              const now = Date.now();
              if (raw && active) {
                const again = raw === shown.value && now - shown.at < GONE_AFTER_MS;
                shown = { value: raw, at: now };
                lastCodeAt = now;
                if (!again) onCodeRef.current(raw);
              }
            } catch {
              // Detection fails while the video warms up; the next look retries.
            }
          }
          if (!active) return;
          if (Date.now() - lastCodeAt > REST_AFTER_MS) return setAwake(false);
          next = setTimeout(() => void look(), LOOK_EVERY_MS);
        };
        void look();
      } catch {
        if (!active) return;
        setFailed(true);
        setMessage(
          attempt === 0
            ? "Camera access was refused — tap to try again."
            : "Still no camera. Allow camera for this site in your browser settings, then tap again.",
        );
      }
    };

    void start();
    return stop;
  }, [attempt, running]);

  const wake = useCallback(() => {
    setAwake(true);
    setAttempt((current) => current + 1);
  }, []);

  return (
    <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl border theme-border-strong bg-black/80">
      <video
        ref={videoRef}
        muted
        playsInline
        aria-label="Camera preview for scanning tickets"
        className="h-full w-full object-cover"
      />
      {failed || !awake ? (
        <button
          type="button"
          onClick={wake}
          className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black px-6 text-center font-mono text-white"
        >
          <span className="rounded-lg border border-white/70 px-5 py-3 text-base">
            {failed ? "tap to turn the camera on" : "tap to scan"}
          </span>
          <span className="text-micro text-white/70">
            {failed ? message : "Camera's off, saving battery."}
          </span>
        </button>
      ) : (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-[44%] aspect-square h-[72%] -translate-x-1/2 -translate-y-1/2 rounded-xl border-2 border-white/70"
          />
          <div className="absolute inset-x-0 bottom-0 flex min-h-11 items-center justify-between gap-4 bg-gradient-to-t from-black/80 to-transparent px-4 font-mono text-micro text-white">
            <p>{message}</p>
            <button
              type="button"
              onClick={() => setAwake(false)}
              className="min-h-11 shrink-0 underline underline-offset-4"
            >
              rest camera
            </button>
          </div>
        </>
      )}
    </div>
  );
}
