import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { InvitationAdminView } from "@/features/invitation/types";
import { useAdminChoice } from "../hooks/useAdminChoice";
import { boardSignatures, drawBoard } from "../signature-board";

export function SignatureBoard({
  endpoint,
  authFetch,
  onClose,
}: {
  endpoint: string;
  authFetch: (url: string) => Promise<Response>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [logo, setLogo] = useState<HTMLImageElement>();
  const [error, setError] = useState("");
  const [typed, setTyped] = useState(false);
  const [colour, choose] = useAdminChoice("board-colour", "Burgundy", [
    "Burgundy",
    "Cream",
  ] as const);
  const { data, isError, refetch } = useQuery({
    queryKey: ["signature-board", endpoint],
    gcTime: 0,
    refetchInterval: 30000,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await authFetch(endpoint);
      if (!response.ok || signal.aborted) throw new Error("Board unavailable");
      return boardSignatures((await response.json()) as InvitationAdminView);
    },
  });
  useEffect(() => {
    dialog.current?.showModal();
    const image = new Image();
    image.onload = () => setLogo(image);
    image.onerror = () => setError("Sticker unavailable. Reopen the board to retry.");
    image.src = "/invitation/shiny-sticker.png";
  }, []);
  const signatures = data?.filter((s) => typed || "strokes" in s);
  useEffect(() => {
    if (canvas.current && logo && data)
      drawBoard(
        canvas.current,
        logo,
        data.filter((s) => typed || "strokes" in s),
        colour === "Cream",
      );
  }, [data, logo, typed, colour]);
  const save = (print: boolean) => {
    if (!logo || !signatures || !canvas.current) return;
    setError("");
    const output = print ? document.createElement("canvas") : canvas.current;
    try {
      if (print) drawBoard(output, logo, signatures, colour === "Cream", true);
      output.toBlob((blob) => {
        if (print) output.width = 0;
        if (!blob) {
          setError("Download failed. Try saving the Story size.");
          return;
        }
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `shiny-shokoto-${colour.toLowerCase()}-${print ? "print" : "story"}.png`;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      });
    } catch {
      setError("Download failed. Try saving the Story size.");
    }
  };
  return (
    <dialog
      ref={dialog}
      aria-label="Signature board"
      onClose={onClose}
      className="m-auto w-full max-w-md rounded-xl bg-background p-3 text-foreground backdrop:bg-black/70"
    >
      <div className="flex items-center justify-between font-mono text-xs">
        <div role="group" aria-label="Board colour" className="flex">
          {(["Burgundy", "Cream"] as const).map((t) => (
            <button
              type="button"
              key={t}
              className="min-h-11 px-3 aria-pressed:underline underline-offset-4"
              aria-pressed={colour === t}
              onClick={() => choose(t)}
            >
              {t}
            </button>
          ))}
        </div>
        <button type="button" className="min-h-11 px-3" onClick={() => dialog.current?.close()}>
          close
        </button>
      </div>
      {isError ? (
        <button type="button" className="min-h-11 underline" onClick={() => void refetch()}>
          Update failed. Retry
        </button>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {!isError && (!data || !logo) && !error ? <p role="status">Loading board…</p> : null}
      <canvas
        ref={canvas}
        aria-label="Shiny Shokoto signature artwork"
        hidden={!data || !logo}
        className="mx-auto max-h-[62dvh] max-w-full"
      />
      <div className="flex items-center justify-between font-mono text-xs">
        <span aria-live="polite">
          {signatures?.length ?? 0} {signatures?.length === 1 ? "signature" : "signatures"}
        </span>
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={typed} onChange={(e) => setTyped(e.target.checked)} />
          include typed names
        </label>
      </div>
      <p className="text-center font-mono text-micro theme-muted">
        Updates every 30s · Includes waiting guests. Check handwritten names before sharing.
      </p>
      <div className="flex justify-center gap-6 font-mono text-xs">
        {[false, true].map((print) => (
          <button
            key={String(print)}
            className="min-h-11 underline underline-offset-4 disabled:opacity-50"
            type="button"
            disabled={!signatures?.length || !logo || isError}
            onClick={() => save(print)}
          >
            {print ? "save print PNG" : "save Story PNG"}
          </button>
        ))}
      </div>
    </dialog>
  );
}
