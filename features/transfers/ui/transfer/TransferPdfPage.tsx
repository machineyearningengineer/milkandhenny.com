import { useEffect, useRef, useState } from "react";
import {
  TextLayer,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import type { createPdfSelection } from "textglide";

type PdfSelection = ReturnType<typeof createPdfSelection>;
type PageSize = { width: number; height: number };

// iPhones refuse to draw a canvas larger than 4096 x 4096 pixels.
const MAX_RENDER_PIXELS = 16_000_000;

function pageRotation(page: PDFPageProxy, rotation: number): number {
  return (page.rotate + rotation) % 360;
}

// pdf.js lays text out for the unturned page, then expects the layer itself to be turned.
const TEXT_LAYER_TURN: Record<number, string> = {
  90: "rotate(90deg) translateY(-100%)",
  180: "rotate(180deg) translate(-100%, -100%)",
  270: "rotate(270deg) translateX(-100%)",
};

type TransferPdfPageProps = {
  selection: PdfSelection | null;
  pdf: PDFDocumentProxy;
  pageNumber: number;
  label: string;
  width: number;
  height: number;
  rotation: number;
};

/** One page in the scrolling column. It holds its space, and draws only while near the screen. */
function TransferPdfPage({
  selection,
  pdf,
  pageNumber,
  label,
  width,
  height,
  rotation,
}: TransferPdfPageProps) {
  const [near, setNear] = useState(false);
  const [error, setError] = useState("");
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries.at(-1)?.isIntersecting ?? false),
      { root: frame.closest("[data-pdf-viewport]"), rootMargin: "100%" },
    );
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!near || !canvas) return;
    // Safari holds on to a removed canvas's memory until it is resized to nothing.
    return () => {
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [near]);

  useEffect(() => {
    const text = textRef.current;
    if (!near || !text) return;
    let disposed = false;
    let task: RenderTask | null = null;
    let textLayer: TextLayer | null = null;
    let unregister: (() => void) | undefined;

    async function renderText(page: PDFPageProxy, layer: HTMLDivElement) {
      const angle = pageRotation(page, rotation);
      const content = await page.getTextContent({ disableNormalization: true });
      if (disposed || !frameRef.current) return;
      const scale = width / page.getViewport({ scale: 1, rotation: angle }).width;
      layer.style.setProperty("--total-scale-factor", String(scale));
      layer.style.transform = TEXT_LAYER_TURN[angle] ?? "";
      textLayer = new TextLayer({
        textContentSource: content,
        container: layer,
        viewport: page.getViewport({ scale, rotation: angle }),
      });
      await textLayer.render();
      if (disposed) return;
      unregister = selection?.registerPage({
        page: pageNumber,
        pageElement: frameRef.current,
        textLayer: layer,
        canvas: canvasRef.current,
        items: content.items as { str?: string }[],
        styles: content.styles,
        textDivs: textLayer.textDivs,
      });
    }

    async function renderPage() {
      setError("");
      let page: PDFPageProxy | null = null;
      try {
        page = await pdf.getPage(pageNumber);
        const canvas = canvasRef.current;
        if (disposed || !canvas) return;
        const pageAngle = pageRotation(page, rotation);
        const natural = page.getViewport({ scale: 1, rotation: pageAngle });
        const pixelRatio = Math.min(
          window.devicePixelRatio || 1,
          2,
          Math.sqrt(MAX_RENDER_PIXELS / (width * height)),
        );
        const viewport = page.getViewport({
          scale: (width / natural.width) * pixelRatio,
          rotation: pageAngle,
        });
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("This browser could not create a PDF canvas.");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        task = page.render({ canvas, canvasContext: context, viewport });
        await task.promise;
        // The page is already readable, so text that cannot be selected is not worth an error.
        if (!disposed && textRef.current) {
          await renderText(page, textRef.current).catch(() => undefined);
        }
      } catch (cause) {
        if (
          !disposed &&
          (!(cause instanceof Error) || cause.name !== "RenderingCancelledException")
        ) {
          setError(cause instanceof Error ? cause.message : "This page could not be rendered.");
        }
      } finally {
        if (!disposed) page?.cleanup();
      }
    }

    void renderPage();
    return () => {
      disposed = true;
      task?.cancel();
      textLayer?.cancel();
      unregister?.();
      text.replaceChildren();
    };
  }, [height, near, pageNumber, pdf, rotation, selection, width]);

  return (
    <div
      ref={frameRef}
      data-pdf-page={pageNumber}
      className="relative shrink-0 bg-white shadow-2xl"
      style={{ width, height }}
    >
      {error ? (
        <p role="alert" className="bg-background p-6 font-mono text-micro text-foreground">
          page {pageNumber} could not be displayed. {error}
        </p>
      ) : near ? (
        <>
          <canvas ref={canvasRef} role="img" aria-label={label} className="block h-full w-full" />
          <div
            ref={textRef}
            data-pdf-text-layer
            className="origin-top-left selection:bg-amber-500/35 selection:text-transparent"
          />
        </>
      ) : null}
    </div>
  );
}

export { pageRotation, TransferPdfPage };
export type { PageSize, PdfSelection };
