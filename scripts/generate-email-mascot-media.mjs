import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

/**
 * The pixel kid's scenes for email. Each one stands on the email's footer strip, so its bottom edge
 * is the ground. Every animation plays twice, then rests on a finished picture. Outlook shows only
 * the first frame, so that has to make sense by itself too.
 */
const ROOT = new URL("../", import.meta.url);
const SOURCE_DIR = fileURLToPath(new URL("assets/email/mascots/plant-watering/", ROOT));
const OUTPUT_DIR = fileURLToPath(new URL("public/media/email/mascots/", ROOT));

const WIDTH = 320;
const HEIGHT = 148;
/** Whole-number enlargement keeps the pixels square on sharp screens. */
const SCALE = 2;
const PLAYS = 2;
const REST = 2600;
/** The drawings were made on a taller canvas. This is how far down the stage starts. */
const SOURCE_TOP = 92;
const KID_TOP = HEIGHT - 105;

const palette = {
  amber: "#b45309",
  amberDark: "#78350f",
  amberLight: "#d97706",
  cream: "#fef3c7",
  ink: "#292524",
  stone300: "#d6d3d1",
  stone500: "#78716c",
};

const pixelFont = {
  A: ["0110", "1001", "1111", "1001", "1001"],
  B: ["1110", "1001", "1110", "1001", "1110"],
  C: ["0111", "1000", "1000", "1000", "0111"],
  D: ["1110", "1001", "1001", "1001", "1110"],
  E: ["1111", "1000", "1110", "1000", "1111"],
  F: ["1111", "1000", "1110", "1000", "1000"],
  H: ["1001", "1001", "1111", "1001", "1001"],
  I: ["111", "010", "010", "010", "111"],
  K: ["1001", "1010", "1100", "1010", "1001"],
  L: ["1000", "1000", "1000", "1000", "1111"],
  M: ["10001", "11011", "10101", "10001", "10001"],
  N: ["1001", "1101", "1011", "1001", "1001"],
  O: ["0110", "1001", "1001", "1001", "0110"],
  S: ["0111", "1000", "0110", "0001", "1110"],
  T: ["11111", "00100", "00100", "00100", "00100"],
  U: ["1001", "1001", "1001", "1001", "0110"],
};

/** Small lettering for the signs. */
function pushPixelText(pieces, value, x, y, scale, fill) {
  let cursor = x;
  for (const character of value) {
    if (character === " ") {
      cursor += 3 * scale;
      continue;
    }
    const pattern = pixelFont[character];
    if (!pattern) continue;
    pattern.forEach((row, rowIndex) => {
      [...row].forEach((pixel, columnIndex) => {
        if (pixel === "1") {
          pieces.push(
            `<rect x="${cursor + columnIndex * scale}" y="${y + rowIndex * scale}" width="${scale}" height="${scale}" fill="${fill}"/>`,
          );
        }
      });
    });
    cursor += (pattern[0].length + 1) * scale;
  }
}

async function pixels(input) {
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const sprite = (name) => pixels(`${SOURCE_DIR}/${name}.png`);

/** A copy holding only the pixels `keep` accepts, so one drawing can move as separate parts. */
function part(source, keep) {
  const data = Buffer.from(source.data);
  for (let y = 0; y < source.height; y += 1) {
    for (let x = 0; x < source.width; x += 1) {
      if (!keep(x, y)) data[(y * source.width + x) * 4 + 3] = 0;
    }
  }
  return { ...source, data };
}

function drawing(pieces, { left, drop = 0 }) {
  return pixels(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" shape-rendering="crispEdges"><g transform="translate(${-left} ${drop - SOURCE_TOP})">${pieces.join("")}</g></svg>`,
    ),
  );
}

/** Stack parts onto one enlarged frame. Alpha is all or nothing, because GIF has no in-between. */
function frame(parts) {
  const width = WIDTH * SCALE;
  const out = Buffer.alloc(width * HEIGHT * SCALE * 4);
  for (const { art, x = 0, y = 0 } of parts) {
    for (let row = 0; row < art.height; row += 1) {
      for (let column = 0; column < art.width; column += 1) {
        const from = (row * art.width + column) * 4;
        const [toX, toY] = [column + x, row + y];
        if (art.data[from + 3] < 128) continue;
        if (toX < 0 || toY < 0 || toX >= WIDTH || toY >= HEIGHT) continue;
        for (let dy = 0; dy < SCALE; dy += 1) {
          for (let dx = 0; dx < SCALE; dx += 1) {
            const to = ((toY * SCALE + dy) * width + toX * SCALE + dx) * 4;
            art.data.copy(out, to, from, from + 3);
            out[to + 3] = 255;
          }
        }
      }
    }
  }
  return out;
}

const raw = (height, pageHeight) => ({
  raw: { width: WIDTH * SCALE, height, channels: 4, ...(pageHeight ? { pageHeight } : {}) },
});

async function writeGif(name, scenes) {
  const height = HEIGHT * SCALE;
  await sharp(
    Buffer.concat(scenes.map((scene) => frame(scene.parts))),
    raw(height * scenes.length, height),
  )
    .gif({
      delay: scenes.map((scene) => scene.ms),
      loop: PLAYS,
      colours: 64,
      dither: 0,
      effort: 10,
    })
    .toFile(`${OUTPUT_DIR}/${name}`);
}

const writePng = (name, parts) =>
  sharp(frame(parts), raw(HEIGHT * SCALE))
    .png({ palette: true })
    .toFile(`${OUTPUT_DIR}/${name}`);

const walk = await Promise.all(
  ["walk-stride-a", "walk-passing-a", "walk-stride-b", "walk-passing-c"].map(sprite),
);
const standing = await sprite("walk-passing-c");

/** Even steps with a small rise as the feet pass, ending on both feet at `to`. */
function walkIn(from, to, scenery) {
  const steps = Math.max(2, Math.round((to - from) / 12));
  const scenes = Array.from({ length: steps }, (_, step) => {
    const art = walk[step % walk.length];
    return {
      ms: 100,
      parts: [
        ...scenery,
        {
          art,
          // The strides are wider than the passing poses, so keep the body's middle on one path.
          x: Math.round(from + ((to - from) * step) / steps - (art.width - standing.width) / 2),
          y: KID_TOP - (step % 2 ? 2 : 0),
        },
      ],
    };
  });
  return [...scenes, { ms: 350, parts: [...scenery, { art: standing, x: to, y: KID_TOP }] }];
}

/** Up fast, a beat in the air, down, and a smaller one after it. */
const HOP = [0, -5, -8, -9, -7, -3, 0, 0, -3, -4, -2, 0];

// The action drawings each carry their own bottle. Lining the bottles up keeps it still on the
// ground while the kid moves around it.
const BOTTLE_X = 196;
const action = {
  arrive: { art: await sprite("action-arrive"), bottle: 558 },
  pourA: { art: await sprite("action-pour-a"), bottle: 547 },
  pourB: { art: await sprite("action-pour-b"), bottle: 550 },
  growA: { art: await sprite("action-grow-a"), bottle: 558 },
  growB: { art: await sprite("action-grow-b"), bottle: 562 },
};
const place = ({ bottle }, art, y = 0) => ({ art, x: BOTTLE_X - bottle, y: y - SOURCE_TOP });
const whole = (pose, y) => place(pose, pose.art, y);

const sprout = place(
  action.arrive,
  part(action.arrive.art, (x, y) => x >= 556 && y > 190 && !(x < 560 && y >= 203 && y < 216)),
);

/** Kid, sparks and plant as separate parts, split where nothing overlaps. */
function cheer(pose, edge) {
  const kid = part(pose.art, (x) => x < edge);
  const sparks = part(pose.art, (x, y) => x >= edge && y < 173);
  const plant = part(pose.art, (x, y) => x >= edge && y >= 173);
  return ({ lift = 0, sparkle = true }) => [
    place(pose, plant),
    ...(sparkle ? [place(pose, sparks, lift ? -2 : 0)] : []),
    place(pose, kid, lift),
  ];
}
const surprised = cheer(action.growA, 549);
const delighted = cheer(action.growB, 551);
const hop = HOP.map((lift) => ({ ms: 70, parts: delighted({ lift, sparkle: lift < 0 }) }));

await mkdir(`${OUTPUT_DIR}/plant-watering`, { recursive: true });

await writeGif("plant-watering/walking-across.gif", [
  ...walkIn(8, 140, [sprout]),
  { ms: 650, parts: [whole(action.arrive)] },
  ...Array.from({ length: 8 }, (_, step) => ({
    ms: 150,
    parts: [whole(step % 2 ? action.pourB : action.pourA)],
  })),
  { ms: 220, parts: surprised({ sparkle: false }) },
  { ms: 420, parts: surprised({}) },
  ...hop,
  { ms: REST, parts: delighted({}) },
]);

await writeGif("ticket-celebration.gif", [
  { ms: 700, parts: delighted({}) },
  ...hop,
  { ms: 250, parts: delighted({}) },
  ...hop,
  { ms: REST, parts: delighted({}) },
]);

const signLeft = 320;
const signLetters = [];
pushPixelText(signLetters, "STUDIO", 569, 136, 2, palette.ink);
const sign = await drawing(
  [
    `<rect x="576" y="229" width="7" height="11" fill="${palette.stone500}"/>`,
    `<rect x="579" y="171" width="7" height="63" fill="${palette.stone500}"/>`,
    `<rect x="540" y="113" width="96" height="58" fill="${palette.ink}"/>`,
    `<rect x="546" y="119" width="84" height="46" fill="${palette.cream}"/>`,
    `<rect x="546" y="119" width="84" height="7" fill="${palette.amber}"/>`,
    ...signLetters,
  ],
  { left: signLeft },
);
const arrow = await drawing(
  [`<path d="M548 139h11v-5l8 8-8 8v-5h-11z" fill="${palette.amberLight}"/>`],
  { left: signLeft },
);
const pointing = (x) => [{ art: sign }, { art: arrow, x }];
const atSign = { art: standing, x: 160, y: KID_TOP };
await writeGif("walking-to-studio.gif", [
  ...walkIn(8, 160, pointing(0)),
  ...[-2, 0, 1, 0, -2, 0, 1, 0].map((x) => ({ ms: 120, parts: [...pointing(x), atSign] })),
  { ms: REST, parts: [...pointing(0), atSign] },
]);

const studioLetters = [];
pushPixelText(studioLetters, "STUDIO", 522, 123, 2, palette.ink);
const studio = (light) =>
  drawing(
    [
      `<rect x="490" y="96" width="130" height="134" fill="${palette.ink}"/>`,
      `<rect x="496" y="102" width="118" height="128" fill="${palette.cream}"/>`,
      `<rect x="486" y="96" width="134" height="10" fill="${palette.amber}"/>`,
      `<rect x="500" y="115" width="110" height="23" fill="${palette.amberLight}"/>`,
      `<rect x="506" y="121" width="98" height="11" fill="${palette.cream}"/>`,
      `<rect x="500" y="150" width="14" height="22" fill="${palette.stone500}"/>`,
      `<rect x="503" y="153" width="8" height="16" fill="${light}"/>`,
      `<rect x="518" y="145" width="66" height="85" fill="${palette.ink}"/>`,
      `<rect x="524" y="151" width="54" height="79" fill="${palette.amber}"/>`,
      `<rect x="532" y="158" width="38" height="27" fill="${palette.amberDark}"/>`,
      `<rect x="538" y="164" width="26" height="15" fill="${light}"/>`,
      `<rect x="565" y="194" width="6" height="6" fill="${palette.cream}"/>`,
      `<rect x="512" y="229" width="78" height="5" fill="${palette.stone500}"/>`,
      ...studioLetters,
    ],
    { left: 330, drop: 6 },
  );
const [dark, lit] = await Promise.all([studio(palette.amberDark), studio(palette.cream)]);
const atDoor = (light, lift = 0) => [{ art: light }, { art: standing, x: 92, y: KID_TOP + lift }];
await writeGif("today.gif", [
  ...walkIn(6, 92, [{ art: dark }]),
  // The lights flicker, then stay on.
  { ms: 90, parts: atDoor(lit) },
  { ms: 110, parts: atDoor(dark) },
  { ms: 450, parts: atDoor(lit) },
  ...HOP.map((lift) => ({ ms: 70, parts: atDoor(lit, lift) })),
  { ms: REST, parts: atDoor(lit) },
]);
await writePng("today.png", atDoor(lit));

const boardAt = { left: 228, drop: 6 };
const boardLetters = [];
pushPixelText(boardLetters, "FEEDBACK", 366, 123, 1, palette.ink);
const board = await drawing(
  [
    `<rect x="354" y="108" width="150" height="126" fill="${palette.stone300}"/>`,
    `<rect x="346" y="100" width="150" height="126" fill="${palette.ink}"/>`,
    `<rect x="352" y="106" width="138" height="114" fill="${palette.cream}"/>`,
    `<rect x="352" y="106" width="138" height="8" fill="${palette.amber}"/>`,
    `<rect x="380" y="92" width="66" height="20" fill="${palette.ink}"/>`,
    `<rect x="386" y="96" width="54" height="12" fill="${palette.amberLight}"/>`,
    `<rect x="360" y="144" width="114" height="2" fill="${palette.stone300}"/>`,
    `<rect x="360" y="153" width="14" height="14" fill="${palette.amberDark}"/>`,
    `<rect x="363" y="156" width="8" height="8" fill="${palette.cream}"/>`,
    `<rect x="384" y="156" width="76" height="4" fill="${palette.stone500}"/>`,
    `<rect x="384" y="163" width="48" height="2" fill="${palette.stone300}"/>`,
    `<rect x="360" y="176" width="14" height="14" fill="${palette.amberDark}"/>`,
    `<rect x="363" y="179" width="8" height="8" fill="${palette.cream}"/>`,
    `<rect x="384" y="179" width="64" height="4" fill="${palette.stone500}"/>`,
    `<rect x="384" y="186" width="82" height="2" fill="${palette.stone300}"/>`,
    `<rect x="360" y="199" width="14" height="14" fill="${palette.amberDark}"/>`,
    `<rect x="363" y="202" width="8" height="8" fill="${palette.cream}"/>`,
    `<rect x="384" y="202" width="40" height="4" fill="${palette.stone500}"/>`,
    `<rect x="384" y="209" width="58" height="2" fill="${palette.stone300}"/>`,
    ...boardLetters,
  ],
  boardAt,
);
const pencil = await drawing(
  [
    `<rect x="464" y="193" width="8" height="5" fill="${palette.ink}"/>`,
    `<rect x="460" y="198" width="8" height="5" fill="${palette.amberLight}"/>`,
    `<rect x="456" y="203" width="8" height="5" fill="${palette.amberLight}"/>`,
    `<rect x="452" y="208" width="8" height="5" fill="${palette.ink}"/>`,
    `<rect x="448" y="213" width="8" height="5" fill="${palette.stone500}"/>`,
  ],
  boardAt,
);
const ticks = await Promise.all(
  [0, 23, 46].map((y) =>
    drawing(
      [
        `<rect x="363" y="${161 + y}" width="3" height="3" fill="${palette.amberDark}"/>`,
        `<rect x="365" y="${163 + y}" width="3" height="3" fill="${palette.amberDark}"/>`,
        `<rect x="367" y="${160 + y}" width="3" height="3" fill="${palette.amberDark}"/>`,
        `<rect x="369" y="${157 + y}" width="3" height="3" fill="${palette.amberDark}"/>`,
      ],
      boardAt,
    ),
  ),
);
const RESTING = { x: 0, y: 0 };
/** The pencil's point lands on each box in turn. */
const answered = (count, at = RESTING, lift = 0) => [
  { art: board },
  ...ticks.slice(0, count).map((art) => ({ art })),
  { art: pencil, ...at },
  { art: standing, x: 60, y: KID_TOP + lift },
];
await writeGif("feedback-card.gif", [
  ...walkIn(4, 60, [{ art: board }, { art: pencil }]),
  ...[0, 1, 2].flatMap((row) => {
    const at = { x: -78, y: -50 + row * 23 };
    return [
      { ms: 180, parts: answered(row, at) },
      { ms: 120, parts: answered(row, { x: at.x + 3, y: at.y + 3 }) },
      { ms: 220, parts: answered(row + 1, { x: at.x + 8, y: at.y - 3 }) },
    ];
  }),
  { ms: 200, parts: answered(3) },
  ...HOP.map((lift) => ({ ms: 70, parts: answered(3, RESTING, lift) })),
  { ms: REST, parts: answered(3) },
]);
await writePng("feedback-card.png", answered(3));
