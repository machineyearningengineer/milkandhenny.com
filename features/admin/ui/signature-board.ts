import type { InvitationAdminView, InvitationSignature } from "@/features/invitation/types";

export function boardSignatures(view: InvitationAdminView) {
  return [
    ...view.requests.filter((r) => r.status === "waiting"),
    ...view.replies.filter((r) => !r.hidden),
  ]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((r) => r.signature);
}

// Keep the sticker in the middle and spread empty slots across rows as new guests join.
export function boardLayout(count: number, height: number) {
  const top = height * 0.15,
    available = height * 0.73;
  const cols = Math.max(3, Math.round(Math.sqrt(((count * 994) / available) * 0.7)) | 1);
  const gap = cols >= 7 ? 3 : 1;
  const rows = Math.max(5, Math.ceil((count + gap * 5) / cols));
  const middle = Math.floor((rows - 5) / 2);
  const width = 994 / cols,
    step = available / rows;
  const capacity = rows * cols - gap * 5;
  let seen = 0;
  const slots = [];
  for (let j = 0; j < rows; j++) {
    const split = j >= middle && j < middle + 5;
    const n = split ? cols - gap : cols;
    const total =
      Math.round(((seen + n) * count) / capacity) - Math.round((seen * count) / capacity);
    seen += n;
    for (let i = 0; i < total; i++) {
      const col = split ? Math.floor(((i + 0.5) * n) / total) : i + (cols - total) / 2;
      slots.push({
        x: 43 + (col + 0.5 + (split && col >= n / 2 ? gap : 0)) * width,
        y: top + (j + 0.5) * step,
        width,
        step,
      });
    }
  }
  return {
    slots,
    logoY: top + (middle + 2.5) * step,
    logoHeight: Math.min(270, step * 4.4, gap * width * 1.15),
  };
}

function ink(c: CanvasRenderingContext2D, s: InvitationSignature, w: number, h: number) {
  if ("typed" in s) {
    c.font = "italic " + Math.min(30, h * 0.62) + "px Georgia, serif";
    c.fillText(s.typed, 0, 0, w);
    return;
  }
  const points = s.strokes.flat(),
    xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const left = Math.min(...xs),
    right = Math.max(...xs),
    top = Math.min(...ys),
    bottom = Math.max(...ys);
  const scale = Math.min(
    w / Math.max(0.01, (right - left) * s.aspect),
    h / Math.max(0.01, bottom - top),
  );
  c.lineJoin = c.lineCap = "round";
  c.lineWidth = Math.min(4, w * 0.028);
  c.beginPath();
  for (const line of s.strokes) {
    line.forEach(([x, y], i) => {
      const px = (x - (left + right) / 2) * s.aspect * scale,
        py = (y - (top + bottom) / 2) * scale;
      if (i === 0) c.moveTo(px, py);
      c.lineTo(px + 0.01, py);
    });
  }
  c.stroke();
}

export function drawBoard(
  canvas: HTMLCanvasElement,
  logo: HTMLImageElement,
  signatures: InvitationSignature[],
  cream: boolean,
  print = false,
) {
  canvas.width = print ? 3000 : 1080;
  canvas.height = print ? 4243 : 1920;
  const c = canvas.getContext("2d");
  if (!c) throw new Error("Canvas unavailable");
  const scale = canvas.width / 1080,
    h = canvas.height / scale;
  c.scale(scale, scale);
  const bg = c.createRadialGradient(540, h / 2, 0, 540, h / 2, h * 0.68);
  bg.addColorStop(0, cream ? "#fff7df" : "#aa1713");
  bg.addColorStop(0.65, cream ? "#f9eacb" : "#620707");
  bg.addColorStop(1, cream ? "#ebd6ad" : "#220303");
  c.fillStyle = bg;
  c.fillRect(0, 0, 1080, h);
  const gold = cream ? "#b12a17" : "#ffcb5b";
  c.fillStyle = gold;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.font = "bold 25px monospace";
  c.letterSpacing = "7px";
  c.fillText("MILK & HENNY", 540, h * 0.066);
  c.font = "bold 31px monospace";
  c.letterSpacing = "3px";
  c.fillText("signed with love", 540, h * 0.915);
  c.fillStyle = c.strokeStyle = cream ? "#641116" : "#fff2da";
  c.font = "italic 104px Georgia, serif";
  c.letterSpacing = "-5px";
  c.fillText("Shiny Shokoto", 540, h * 0.109, 920);
  c.letterSpacing = "0px";
  const { slots, logoHeight, logoY } = boardLayout(signatures.length, h);
  const logoWidth = (logoHeight * logo.naturalWidth) / logo.naturalHeight;
  c.drawImage(logo, 540 - logoWidth / 2, logoY - logoHeight / 2, logoWidth, logoHeight);
  signatures.forEach((s, i) => {
    const { x, y, width, step } = slots[i]!;
    c.save();
    c.translate(x, y);
    c.rotate(Math.sin(i * 37) * 0.09);
    ink(c, s, width * 0.85, Math.min(step * 0.8, width * 0.85));
    c.restore();
  });
}
