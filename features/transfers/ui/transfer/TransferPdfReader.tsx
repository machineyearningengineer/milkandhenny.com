import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import {
  getDocument,
  GlobalWorkerOptions,
  PasswordResponses,
  type OnProgressParameters,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import { buildPageLayoutFromTextContent, createPdfSelection } from "textglide";
import "textglide/styles.css";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import {
  pageRotation,
  TransferPdfPage,
  type PageSize,
  type PdfSelection,
} from "@/features/transfers/ui/transfer/TransferPdfPage";
import {
  nextZoom,
  TransferPdfToolbar,
  type Zoom,
} from "@/features/transfers/ui/transfer/TransferPdfToolbar";

type TransferPdfReaderProps = {
  filename: string;
  sourceUrl: string;
  downloadUrl: string;
  onClose: () => void;
};

// Matches the p-4 and gap-4 around the pages.
const PAGE_GAP = 16;

function naturalSize(page: PDFPageProxy): PageSize {
  const { width, height } = page.getViewport({ scale: 1, rotation: pageRotation(page, 0) });
  return { width, height };
}

function pageFrames(viewport: HTMLElement): HTMLElement[] {
  return [...viewport.querySelectorAll<HTMLElement>("[data-pdf-page]")];
}

/** The page filling most of the screen. Ties go to the first, except at the very end. */
function mostVisiblePage(viewport: HTMLElement, frames: HTMLElement[]): number {
  const top = viewport.scrollTop;
  const bottom = top + viewport.clientHeight;
  if (top > 0 && bottom >= viewport.scrollHeight - 1) return frames.length;
  let best = 1;
  let bestHeight = 0;
  frames.forEach((frame, index) => {
    const visible =
      Math.min(bottom, frame.offsetTop + frame.offsetHeight) - Math.max(top, frame.offsetTop);
    if (visible > bestHeight + 1) {
      best = index + 1;
      bestHeight = visible;
    }
  });
  return best;
}

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

function TransferPdfReader({ filename, sourceUrl, downloadUrl, onClose }: TransferPdfReaderProps) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [selection, setSelection] = useState<PdfSelection | null>(null);
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [rotation, setRotation] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [loadingProgress, setLoadingProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState("");
  const passwordCallbackRef = useRef<((password: string) => void) | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  // What sits at the top of the screen, so zooming or rotating keeps the reader's place.
  const anchorRef = useRef<{ index: number; fraction: number } | null>(null);
  // Where the last jump landed. Short final pages cannot all reach the top, so the page
  // asked for stays current until the reader scrolls away from here.
  const heldTopRef = useRef<number | null>(null);
  const dialogRef = useFocusTrap<HTMLDivElement>(true);

  const showPage = useCallback((nextPage: number) => {
    setPage(nextPage);
    setPageInput(String(nextPage));
  }, []);

  const changePage = useCallback(
    (nextPage: number) => {
      const viewport = viewportRef.current;
      if (!pdf || !viewport) return;
      const clamped = Math.min(pdf.numPages, Math.max(1, nextPage));
      const frame = pageFrames(viewport)[clamped - 1];
      if (!frame) return;
      viewport.scrollTo({ top: frame.offsetTop - PAGE_GAP });
      heldTopRef.current = viewport.scrollTop;
      showPage(clamped);
    },
    [pdf, showPage],
  );

  const handleScroll = () => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const frames = pageFrames(viewport);
    const top = viewport.scrollTop;
    const index = frames.findIndex((frame) => frame.offsetTop + frame.offsetHeight > top);
    const frame = frames[index];
    if (!frame) return;
    anchorRef.current = { index, fraction: (top - frame.offsetTop) / frame.offsetHeight };
    if (heldTopRef.current !== null && Math.abs(heldTopRef.current - top) <= 1) return;
    heldTopRef.current = null;
    const visiblePage = mostVisiblePage(viewport, frames);
    if (visiblePage !== page) showPage(visiblePage);
  };

  useEffect(() => {
    let disposed = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;

    async function loadPdf() {
      try {
        if (disposed) return;
        GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
          import.meta.url,
        ).toString();
        loadingTask = getDocument({ url: sourceUrl });
        loadingTask.onProgress = ({ loaded, total }: OnProgressParameters) => {
          if (!disposed && total > 0) setLoadingProgress(Math.round((loaded / total) * 100));
        };
        loadingTask.onPassword = (updatePassword: (password: string) => void, reason: number) => {
          if (disposed) return;
          passwordCallbackRef.current = updatePassword;
          setPassword("");
          setPasswordError(
            reason === PasswordResponses.INCORRECT_PASSWORD
              ? "That password did not open this PDF."
              : "This PDF is password protected.",
          );
          setNeedsPassword(true);
        };
        const document = await loadingTask.promise;
        const firstSize = naturalSize(await document.getPage(1));
        if (disposed) return;
        setPdf(document);
        setSizes(Array.from({ length: document.numPages }, () => firstSize));
        setLoadingProgress(null);
        setNeedsPassword(false);
        setPasswordError("");

        // The first page can be read while the other sizes arrive. Most documents never change.
        const others = await Promise.allSettled(
          Array.from({ length: document.numPages - 1 }, (_, index) => document.getPage(index + 2)),
        );
        if (disposed) return;
        const actual = others.map((result) =>
          result.status === "fulfilled" ? naturalSize(result.value) : firstSize,
        );
        if (
          actual.some((size) => size.width !== firstSize.width || size.height !== firstSize.height)
        ) {
          setSizes([firstSize, ...actual]);
        }
      } catch (cause) {
        if (disposed) return;
        setError(cause instanceof Error ? cause.message : "This PDF could not be opened.");
      }
    }

    void loadPdf();
    return () => {
      disposed = true;
      void loadingTask?.destroy();
    };
  }, [sourceUrl]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const updateWidth = () => setViewportWidth(viewport.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const anchor = anchorRef.current;
    if (!viewport || !anchor) return;
    const frame = pageFrames(viewport)[anchor.index];
    if (!frame) return;
    viewport.scrollTop = frame.offsetTop + anchor.fraction * frame.offsetHeight;
    heldTopRef.current = viewport.scrollTop;
  }, [rotation, sizes, viewportWidth, zoom]);

  useEffect(() => {
    const scroller = viewportRef.current;
    if (!pdf || !scroller) return;
    const controller = createPdfSelection({
      scroller,
      pageCount: pdf.numPages,
      // Select all and long drags reach pages that have not been drawn.
      loadPageLayout: async (pageNumber) => {
        const pdfPage = await pdf.getPage(pageNumber);
        return buildPageLayoutFromTextContent(
          pageNumber,
          await pdfPage.getTextContent({ disableNormalization: true }),
          pdfPage.getViewport({ scale: 1, rotation: pageRotation(pdfPage, rotation) }),
        );
      },
    });
    setSelection(controller);
    return () => {
      setSelection(null);
      controller.destroy();
    };
  }, [pdf, rotation]);

  // Lets the arrow keys and space bar scroll straight away.
  useEffect(() => {
    if (pdf) viewportRef.current?.focus({ preventScroll: true });
  }, [pdf]);

  useEffect(() => {
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      // Text selection answers first: Escape clears it, Shift and the arrows extend it.
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (isEditableTarget(event.target) || !pdf || needsPassword) return;
      if (event.shiftKey && event.key !== "+") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = {
        ArrowLeft: page - 1,
        PageUp: page - 1,
        ArrowRight: page + 1,
        PageDown: page + 1,
        Home: 1,
        End: pdf.numPages,
      }[event.key];
      if (target !== undefined) {
        event.preventDefault();
        changePage(target);
      }
      if (event.key === "+" || event.key === "=") setZoom((current) => nextZoom(current, 1));
      if (event.key === "-") setZoom((current) => nextZoom(current, -1));
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [changePage, needsPassword, onClose, page, pdf]);

  const handlePageSubmit = (event: FormEvent) => {
    event.preventDefault();
    const requested = Number.parseInt(pageInput, 10);
    if (Number.isFinite(requested)) changePage(requested);
    else setPageInput(String(page));
  };

  const handlePasswordSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!password || !passwordCallbackRef.current) return;
    setNeedsPassword(false);
    setPasswordError("");
    passwordCallbackRef.current(password);
  };

  return (
    // react-doctor-disable-next-line prefer-html-dialog -- focus trapping and keyboard handling provide modal behavior
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="transfer-pdf-title"
      className="fixed inset-0 z-50 flex flex-col bg-background"
    >
      <TransferPdfToolbar
        filename={filename}
        downloadUrl={downloadUrl}
        page={page}
        totalPages={pdf?.numPages ?? null}
        pageInput={pageInput}
        zoom={zoom}
        onPageInputChange={setPageInput}
        onPageSubmit={handlePageSubmit}
        onPageChange={changePage}
        onZoomChange={setZoom}
        onRotate={() => setRotation((value) => (value + 90) % 360)}
        onClose={onClose}
      />

      <div
        ref={viewportRef}
        data-pdf-viewport
        role="region"
        aria-label="PDF pages"
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll area must be reachable by keyboard
        tabIndex={0}
        onScroll={handleScroll}
        className="relative flex flex-1 items-start overflow-auto bg-stone-200 [--textglide-color:var(--color-amber-500)] [--textglide-opacity:0.35] [overflow-anchor:none] dark:bg-stone-950"
        aria-busy={!pdf}
      >
        {!pdf && !error && !needsPassword ? (
          <div className="m-auto text-center font-mono text-micro theme-muted" role="status">
            opening PDF{loadingProgress === null ? "..." : ` · ${loadingProgress}%`}
          </div>
        ) : null}

        {needsPassword ? (
          <form
            onSubmit={handlePasswordSubmit}
            className="m-auto w-full max-w-sm rounded-sm border theme-border bg-background p-6"
          >
            <h2 className="font-serif text-xl text-foreground">Protected PDF</h2>
            <p className="mt-2 font-mono text-micro theme-muted">{passwordError}</p>
            <label htmlFor="pdf-password" className="mt-5 block font-mono text-micro">
              password
            </label>
            <input
              id="pdf-password"
              type="password"
              autoComplete="off"
              autoFocus
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="mt-2 min-h-11 w-full rounded-sm border theme-border bg-transparent px-3 font-mono text-sm"
            />
            <button
              type="submit"
              disabled={!password}
              className="mt-4 min-h-11 font-mono text-micro text-amber-600 transition-opacity hover:opacity-60 disabled:opacity-30"
            >
              [ open PDF ]
            </button>
          </form>
        ) : null}

        {error ? (
          <div className="m-auto max-w-md text-center">
            <p className="font-serif text-xl text-foreground">This PDF could not be displayed.</p>
            <p className="mt-3 font-mono text-micro theme-muted">{error}</p>
            <a
              href={downloadUrl}
              className="mt-5 inline-flex min-h-11 items-center font-mono text-micro text-amber-600 transition-opacity hover:opacity-60"
            >
              [ download the original ]
            </a>
          </div>
        ) : null}

        {pdf && viewportWidth > 0 && !needsPassword && !error ? (
          // Growing with the widest page keeps the left edge of a zoomed page within reach.
          <div className="flex w-max min-w-full shrink-0 flex-col items-center gap-4 p-4">
            {sizes.map((size, index) => {
              const sideways = rotation % 180 !== 0;
              const width = sideways ? size.height : size.width;
              const height = sideways ? size.width : size.height;
              const scale =
                zoom === "fit"
                  ? Math.min(3, Math.max(0.1, (viewportWidth - PAGE_GAP * 2) / width))
                  : zoom;
              const pageNumber = index + 1;
              return (
                <TransferPdfPage
                  key={pageNumber}
                  pdf={pdf}
                  selection={selection}
                  pageNumber={pageNumber}
                  label={`${filename}, page ${pageNumber} of ${pdf.numPages}`}
                  width={Math.round(width * scale)}
                  height={Math.round(height * scale)}
                  rotation={rotation}
                />
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export { TransferPdfReader };
