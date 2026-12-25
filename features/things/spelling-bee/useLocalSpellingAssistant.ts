import { useCallback, useEffect, useRef, useState } from "react";
import { matchSpellingTranscript, type SpellingMatch } from "./letterMatcher";

export type AssistantStatus = "checking" | "disabled" | "loading" | "ready" | "listening" | "error";
export type AssistantBackend = "browser" | "whisper" | null;
export type BrowserSpeechAvailability =
  | "checking"
  | "available"
  | "downloadable"
  | "downloading"
  | "unavailable";

interface WorkerEvent {
  type: "progress" | "ready" | "transcript" | "error";
  text?: string;
  error?: string;
  device?: "webgpu" | "wasm";
  progress?: { progress?: number; loaded?: number; total?: number; status?: string };
}

interface BrowserRecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}

interface BrowserRecognitionEvent {
  resultIndex: number;
  results: ArrayLike<BrowserRecognitionResult>;
}

interface BrowserRecognition {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  processLocally: boolean;
  onresult: ((event: BrowserRecognitionEvent) => void) | null;
  onerror: ((event: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
}

const PIECE_MS = 2_200;

const AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  channelCount: 1,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

interface BrowserRecognitionConstructor {
  new (): BrowserRecognition;
  available?: (options: {
    langs: string[];
    processLocally: true;
    quality: "command";
  }) => Promise<Exclude<BrowserSpeechAvailability, "checking">>;
  install?: (options: {
    langs: string[];
    processLocally: true;
    quality: "command";
  }) => Promise<boolean>;
}

function recognitionConstructor() {
  const candidate = window as Window & {
    SpeechRecognition?: BrowserRecognitionConstructor;
    webkitSpeechRecognition?: BrowserRecognitionConstructor;
  };
  return candidate.SpeechRecognition ?? candidate.webkitSpeechRecognition ?? null;
}

function supportedMimeType() {
  return ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((type) =>
    MediaRecorder.isTypeSupported(type),
  );
}

async function audioBlobTo16Khz(blob: Blob) {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    const length = Math.max(1, Math.ceil(decoded.duration * 16_000));
    const offline = new OfflineAudioContext(1, length, 16_000);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    return new Float32Array((await offline.startRendering()).getChannelData(0));
  } finally {
    await context.close();
  }
}

function estimatedWhisperDownload() {
  const connection = (
    navigator as Navigator & { connection?: { downlink?: number; effectiveType?: string } }
  ).connection;
  const downlink = connection?.downlink;
  if (typeof downlink === "number" && downlink > 0) {
    const seconds = Math.max(5, Math.ceil((50 * 8) / downlink));
    return seconds < 60 ? `about ${seconds} seconds` : `about ${Math.ceil(seconds / 60)} minutes`;
  }
  if (connection?.effectiveType === "2g") return "a few minutes";
  return "usually under a minute on Wi-Fi";
}

export function useLocalSpellingAssistant() {
  const [status, setStatus] = useState<AssistantStatus>("disabled");
  const [backend, setBackend] = useState<AssistantBackend>(null);
  const [browserAvailability, setBrowserAvailability] =
    useState<BrowserSpeechAvailability>("checking");
  const [downloadEstimate, setDownloadEstimate] = useState("usually under a minute on Wi-Fi");
  const [progress, setProgress] = useState(0);
  const [inputLevel, setInputLevel] = useState(0);
  const [match, setMatch] = useState<SpellingMatch>({
    letters: "",
    matchedCount: 0,
    complete: false,
    mismatchAt: null,
  });
  const [message, setMessage] = useState<string | null>(
    "Check this device to turn on optional spoken-letter following.",
  );
  const workerRef = useRef<Worker | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const pieceTimerRef = useRef<number | null>(null);
  const recognitionRef = useRef<BrowserRecognition | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const targetRef = useRef("");
  const transcriptRef = useRef("");
  const browserFinalRef = useRef("");
  // The session whose piece the worker is reading, if any.
  const transcribingRef = useRef<number | null>(null);
  const listeningRef = useRef(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const levelFrameRef = useRef<number | null>(null);
  // Bumped by every stop, so a start still waiting on the permission prompt can tell it is stale.
  const sessionRef = useRef(0);

  const stopLevelMonitor = useCallback(() => {
    if (levelFrameRef.current !== null) cancelAnimationFrame(levelFrameRef.current);
    levelFrameRef.current = null;
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context) void context.close();
    setInputLevel(0);
  }, []);

  const startLevelMonitor = useCallback(
    async (stream: MediaStream) => {
      stopLevelMonitor();
      const context = new AudioContext();
      audioContextRef.current = context;
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.78;
      source.connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      let lastUpdate = 0;
      const readLevel = (now: number) => {
        analyser.getByteTimeDomainData(samples);
        if (now - lastUpdate >= 70) {
          let sum = 0;
          for (const sample of samples) {
            const amplitude = (sample - 128) / 128;
            sum += amplitude * amplitude;
          }
          const level = Math.min(1, Math.sqrt(sum / samples.length) * 8);
          setInputLevel(Math.round(level * 20) / 20);
          lastUpdate = now;
        }
        levelFrameRef.current = requestAnimationFrame(readLevel);
      };
      await context.resume();
      if (audioContextRef.current !== context) return;
      levelFrameRef.current = requestAnimationFrame(readLevel);
    },
    [stopLevelMonitor],
  );

  useEffect(() => {
    setDownloadEstimate(estimatedWhisperDownload());
  }, []);

  const stop = useCallback(() => {
    sessionRef.current += 1;
    listeningRef.current = false;
    if (pieceTimerRef.current !== null) window.clearInterval(pieceTimerRef.current);
    pieceTimerRef.current = null;
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    recorderRef.current = null;
    recognitionRef.current?.abort();
    recognitionRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    stopLevelMonitor();
    setStatus((current) => (current === "listening" ? "ready" : current));
  }, [stopLevelMonitor]);

  const disable = useCallback(async () => {
    stop();
    workerRef.current?.terminate();
    workerRef.current = null;
    transcribingRef.current = null;
    const wasWhisper = backend === "whisper";
    setBackend(null);
    setStatus("disabled");
    setProgress(0);
    setMatch({ letters: "", matchedCount: 0, complete: false, mismatchAt: null });
    if (wasWhisper) {
      try {
        await caches.delete("transformers-cache");
        for (const key of await caches.keys())
          if (key.startsWith("mah-optional-ai:")) await caches.delete(key);
      } catch {
        /* Storage may be unavailable. */
      }
    }
    setMessage("Following is off.");
  }, [backend, stop]);

  const loadWhisper = useCallback(() => {
    if (workerRef.current) return;
    if (
      !("Worker" in window) ||
      !("MediaRecorder" in window) ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      setStatus("error");
      setMessage("This browser cannot follow spoken spelling.");
      return;
    }
    setStatus("loading");
    setMessage(`Getting spoken-letter following ready—${estimatedWhisperDownload()}.`);
    const worker = new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    // A failed worker cannot be used again, so let go of it and let “try again” start a new one.
    const fail = (error: string) => {
      if (workerRef.current !== worker) return;
      stop();
      worker.terminate();
      workerRef.current = null;
      transcribingRef.current = null;
      setBackend(null);
      setProgress(0);
      setStatus("error");
      setMessage(error);
    };
    worker.onmessage = (event: MessageEvent<WorkerEvent>) => {
      if (workerRef.current !== worker) return;
      const data = event.data;
      if (data.type === "progress") {
        const next = data.progress?.progress;
        if (typeof next === "number" && Number.isFinite(next))
          setProgress(Math.max(0, Math.min(100, Math.round(next))));
        return;
      }
      if (data.type === "ready") {
        setBackend("whisper");
        setProgress(100);
        setStatus("ready");
        setMessage("Ready. What you say stays on this device.");
        return;
      }
      if (data.type === "error") {
        fail(data.error ?? "Spoken-letter following could not start.");
        return;
      }
      const session = transcribingRef.current;
      transcribingRef.current = null;
      const text = data.text?.trim();
      // Letters from an earlier word must not count towards this one.
      if (!text || session !== sessionRef.current) return;
      transcriptRef.current = `${transcriptRef.current} ${text}`.trim();
      setMatch(matchSpellingTranscript(transcriptRef.current, targetRef.current));
    };
    worker.onerror = () => fail("Spoken-letter following could not start.");
    // Worker.postMessage has no targetOrigin argument.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    worker.postMessage({ type: "load" });
  }, [stop]);

  const enable = useCallback(async () => {
    const Constructor = recognitionConstructor();
    // Capability probing can invoke a native speech service. Keep this optional work behind an
    // explicit gesture so unsupported services cannot prevent the game itself from opening.
    if (browserAvailability === "checking") {
      setStatus("checking");
      let availability: Exclude<BrowserSpeechAvailability, "checking"> = "unavailable";
      try {
        availability =
          (await Constructor?.available?.({
            langs: ["en-GB"],
            processLocally: true,
            quality: "command",
          })) ?? "unavailable";
      } catch {
        // A failed optional capability check leaves manual judging available.
      }
      setBrowserAvailability(availability);
      if (availability === "available") {
        setBackend("browser");
        setStatus("ready");
        setMessage("Ready. What you say stays on this device.");
      } else {
        setStatus("disabled");
        setMessage(
          availability === "downloadable" || availability === "downloading"
            ? "A one-time speech setup is needed before this device can listen."
            : `A one-time 50 MB setup is needed. It takes ${estimatedWhisperDownload()}.`,
        );
      }
      return;
    }
    if (browserAvailability === "available" && Constructor) {
      setBackend("browser");
      setStatus("ready");
      setMessage("Ready. What you say stays on this device.");
      return;
    }
    if (
      (browserAvailability === "downloadable" || browserAvailability === "downloading") &&
      Constructor?.install
    ) {
      setStatus("loading");
      setMessage("Getting spoken-letter following ready…");
      const installed = await Constructor.install({
        langs: ["en-GB"],
        processLocally: true,
        quality: "command",
      }).catch(() => false);
      if (installed) {
        setBrowserAvailability("available");
        setBackend("browser");
        setStatus("ready");
        setMessage("Ready. What you say stays on this device.");
      } else {
        setBrowserAvailability("unavailable");
        setStatus("disabled");
        setMessage(
          `One more setup step is needed: about 50 MB and ${estimatedWhisperDownload()}. Tap “set up once” again.`,
        );
      }
      return;
    }
    loadWhisper();
  }, [browserAvailability, loadWhisper]);

  const startBrowser = useCallback(
    async (target: string) => {
      const Constructor = recognitionConstructor();
      if (!Constructor) return;
      const session = sessionRef.current;
      targetRef.current = target;
      transcriptRef.current = "";
      browserFinalRef.current = "";
      setMatch({ letters: "", matchedCount: 0, complete: false, mismatchAt: null });
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: AUDIO_CONSTRAINTS,
          video: false,
        });
        if (sessionRef.current !== session) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        await startLevelMonitor(stream);
        if (sessionRef.current !== session) return;
      } catch {
        if (sessionRef.current !== session) return;
        stop();
        setStatus("error");
        setMessage("Microphone access is blocked. Allow it in your browser, then try again.");
        return;
      }
      const recognition = new Constructor();
      recognition.processLocally = true;
      recognition.lang = "en-GB";
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 3;
      recognition.onresult = (event) => {
        let interim = "";
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index];
          if (result.isFinal)
            browserFinalRef.current = `${browserFinalRef.current} ${result[0].transcript}`.trim();
          else interim += ` ${result[0].transcript}`;
        }
        const text = `${browserFinalRef.current} ${interim}`.trim();
        setMatch(matchSpellingTranscript(text, targetRef.current));
      };
      recognition.onerror = (event) => {
        if (event.error === "no-speech") {
          setMessage("Mic on · waiting to hear a letter.");
          return;
        }
        if (event.error === "aborted" && !listeningRef.current) return;
        listeningRef.current = false;
        streamRef.current?.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        stopLevelMonitor();
        setStatus("error");
        setMessage(
          event.error === "not-allowed" || event.error === "service-not-allowed"
            ? "Microphone access is blocked. Allow it in your browser, then try again."
            : event.error === "audio-capture"
              ? "No working microphone was found. Check this device’s audio input."
              : "Following stopped. Tap try again—the game can keep going.",
        );
      };
      recognition.onend = () => {
        if (!listeningRef.current) return;
        try {
          recognition.start();
        } catch {
          listeningRef.current = false;
          streamRef.current?.getTracks().forEach((track) => track.stop());
          streamRef.current = null;
          stopLevelMonitor();
          setStatus("error");
          setMessage("Following stopped. Tap try again—the game can keep going.");
        }
      };
      recognitionRef.current = recognition;
      listeningRef.current = true;
      try {
        recognition.start();
      } catch {
        listeningRef.current = false;
        streamRef.current?.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        stopLevelMonitor();
        setStatus("error");
        setMessage("Following could not start. Tap try again or keep playing without it.");
        return;
      }
      setStatus("listening");
      setMessage("Listening and following the spelling…");
    },
    [startLevelMonitor, stop, stopLevelMonitor],
  );

  const startWhisper = useCallback(
    async (target: string) => {
      if (!workerRef.current) return;
      const session = sessionRef.current;
      targetRef.current = target;
      transcriptRef.current = "";
      setMatch({ letters: "", matchedCount: 0, complete: false, mismatchAt: null });
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: AUDIO_CONSTRAINTS,
          video: false,
        });
        if (sessionRef.current !== session) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        await startLevelMonitor(stream);
        if (sessionRef.current !== session) return;
        const mimeType = supportedMimeType();
        // Only the first slice of a recording has the header that decoding needs, so each piece is
        // a recording of its own.
        const recordPiece = () => {
          const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
          recorder.ondataavailable = async (event) => {
            if (sessionRef.current !== session || event.data.size < 100) return;
            transcribingRef.current = session;
            try {
              const audio = await audioBlobTo16Khz(event.data);
              if (sessionRef.current !== session) throw new Error("This word is over.");
              workerRef.current?.postMessage({ type: "transcribe", audio }, [audio.buffer]);
            } catch {
              if (transcribingRef.current === session) transcribingRef.current = null;
            }
          };
          recorder.start();
          recorderRef.current = recorder;
        };
        recordPiece();
        pieceTimerRef.current = window.setInterval(() => {
          // While the last piece is still being read, keep recording this one.
          if (transcribingRef.current !== null) return;
          try {
            recorderRef.current?.stop();
            recordPiece();
          } catch {
            stop();
            setStatus("error");
            setMessage("Following stopped. Tap try again—the game can keep going.");
          }
        }, PIECE_MS);
        setStatus("listening");
        setMessage("Listening and following the spelling…");
      } catch {
        if (sessionRef.current !== session) return;
        stop();
        setStatus("error");
        setMessage("Microphone access is needed for live spelling assistance.");
      }
    },
    [startLevelMonitor, stop],
  );

  const start = useCallback(
    async (target: string) => {
      if (status !== "ready") return;
      stop();
      if (backend === "browser") await startBrowser(target);
      else if (backend === "whisper") await startWhisper(target);
    },
    [backend, startBrowser, startWhisper, status, stop],
  );

  const retry = useCallback(() => {
    stop();
    if (!backend) {
      loadWhisper();
      return;
    }
    setStatus("ready");
    setMessage("Ready to listen again.");
  }, [backend, loadWhisper, stop]);

  useEffect(
    () => () => {
      stop();
      workerRef.current?.terminate();
    },
    [stop],
  );

  return {
    status,
    backend,
    browserAvailability,
    progress,
    inputLevel,
    match,
    message,
    downloadEstimate,
    enable,
    disable,
    start,
    stop,
    retry,
  };
}
