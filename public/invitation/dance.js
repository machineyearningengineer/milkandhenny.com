/* The step from Abel's reference clips, as joint positions for an empty pair of trousers. 16 beats, loops cleanly.
   beat = (audioSeconds - 0.949) * 121.6 / 60. Units: hip to floor is about 1.3. x right, y up, z towards the viewer.
   Returns hip centre, belt roll and turn (radians), then ankles and knees. Counts:
   0-11 feet planted, tall on the beat, down on the "and" with the hips out to a new side and a loose knee dropping in;
   12, 13, 14 three kicks, each one on the beat, as in the clip; 15 stamps down. First time round only: later it goes straight to high knees.
   A 360 on 58.2-61.8 (the big one, out of the hip roll into beat 40, is in shake.js). */
function shokotoStep(beat, e = 1) {
  const cl = (v) => Math.max(0, Math.min(1, v)),
    ss = (v) => {
      v = cl(v);
      return v * v * (3 - 2 * v);
    },
    b = ((beat % 64) + 64) % 64,
    k = b % 16;
  const raw = Math.sin(Math.PI * b),
    s = Math.tanh(2.1 * raw) / Math.tanh(2.1),
    dip = 0.5 - 0.5 * Math.cos(2 * Math.PI * b);
  const lift = ss((k - 11.4) / 0.6) * (1 - ss((k - 14.5) / 0.6)) * (b < 32),
    kick = lift * [12, 13, 14].reduce((a, i) => a + Math.exp(-Math.pow((k - i) * 3.6, 2)), 0),
    plant = 1 - lift;
  const turn = b > 58.2 && b < 61.8 ? ss((b - 58.2) / 3.6) * Math.PI * 2 : 0,
    sway = s * plant;
  const hip = [
      (0.15 * sway + 0.13 * lift) * e,
      0.385 - 0.02 * e - 0.055 * dip * (1 - 0.4 * lift) * e + 0.05 * lift * e,
      0.05 * Math.sin(2 * Math.PI * b + 0.6) * plant * e,
    ],
    roll = (-0.17 * sway - 0.2 * lift) * e;
  const free = (v) => Math.max(0, v) * plant * e;
  const aL = [-0.31 + 0.03 * free(s), -0.88 + 0.075 * free(s), 0.04 * free(s)],
    aR = [0.31 - 0.03 * free(-s), -0.88 + 0.075 * free(-s), 0.04 * free(-s)];
  const up = [-0.42 - 0.38 * kick, -0.6 + 0.3 * kick, 0.22 + 0.14 * kick];
  for (let i = 0; i < 3; i++) aL[i] += (up[i] - aL[i]) * lift * e;
  const c = Math.cos(roll),
    n = Math.sin(roll),
    sock = (d) => [hip[0] + d * 0.155 * c + n * 0.06, hip[1] - d * 0.155 * n - c * 0.06, hip[2]];
  const knee = (h, a, side, inn, L = 0.638) => {
    const d = a.map((v, i) => v - h[i]),
      l = Math.min(Math.hypot(...d), L * 1.999),
      r = Math.sqrt(L * L - (l * l) / 4);
    let w = [
      side * (0.42 - inn * 1.25) + 0.25 * Math.sin(2 * Math.PI * b) * plant * e,
      lift * (side < 0 ? 0.9 : 0),
      0.85,
    ];
    const q = (w[0] * d[0] + w[1] * d[1] + w[2] * d[2]) / (l * l);
    w = w.map((v, i) => v - q * d[i]);
    const m = Math.hypot(...w);
    return [0, 1, 2].map((i) => (h[i] + a[i]) / 2 + (w[i] / m) * r);
  };
  return {
    hip,
    roll,
    turn,
    aL,
    aR,
    kL: knee(sock(-1), aL, -1, free(s) * 0.8),
    kR: knee(sock(1), aR, 1, free(-s) * 0.8),
  };
}
/* The bit Abel loves, 13-17s of the full clip, measured from the footage: belt, seat, thighs and knees against the shoes.
   It's a hip roll, not a squat. The knees stay soft and nearly still; the pelvis draws a figure of eight over two beats:
   forward and up just after each beat, back round and down by the "and", out to the other side each time, with the belt tipping and
   twisting after it. It settles a little lower as it goes. The timing is Asake's; the size is bigger, because there's nobody
   in the trousers. n = 0..12 beats from beat 24. Same units as shokotoStep. */
function shokotoShake(n, e = 1) {
  const S = (a, b, v) => {
      v = Math.max(0, Math.min(1, (v - a) / (b - a)));
      return v * v * (3 - 2 * v);
    },
    P = Math.PI,
    g = e * (0.75 + 0.25 * S(2, 5, n)),
    u = n - 0.12;
  const fwd = Math.cos(2 * P * u),
    side = Math.sin(P * u),
    round = Math.cos(P * u),
    low = S(1, 8, n);
  const roll = -0.25 * side * g,
    pitch = 0.17 + 0.1 * low - 0.13 * fwd * g,
    tw = 0.3 * round * g,
    ct = Math.cos(tw),
    st = Math.sin(tw);
  const un = (v) => [ct * v[0] - st * v[2], v[1], ct * v[2] + st * v[0]]; // the belt twists, the feet don't: turn the pelvis, then turn everything else back
  const hip = un([
      0.15 * side * g,
      0.335 - 0.075 * low + 0.03 * fwd * g,
      -0.1 - 0.03 * low + 0.075 * fwd * g,
    ]),
    aL = un([-0.17, -0.88, 0.03]),
    aR = un([0.17, -0.88, -0.03]);
  const c = Math.cos(roll),
    k = Math.sin(roll),
    sock = (d) => [hip[0] + d * 0.155 * c + k * 0.06, hip[1] - d * 0.155 * k - c * 0.06, hip[2]];
  const knee = (h, a, o, L = 0.638) => {
    const d = a.map((v, i) => v - h[i]),
      l = Math.min(Math.hypot(...d), L * 1.999),
      r = Math.sqrt(L * L - (l * l) / 4);
    let w = un([o * 0.12, 0, 1]);
    const t = (w[0] * d[0] + w[1] * d[1] + w[2] * d[2]) / (l * l);
    w = w.map((v, i) => v - t * d[i]);
    const m = Math.hypot(...w);
    return [0, 1, 2].map((i) => (h[i] + a[i]) / 2 + (w[i] / m) * r);
  };
  return {
    hip,
    roll,
    pitch,
    turn: tw,
    aL,
    aR,
    kL: knee(sock(-1), aL, -1),
    kR: knee(sock(1), aR, 1),
  };
}
/* "Take all my money", second time round: hop from leg to leg, a knee snapped up on every beat, left first (48-53), both feet off the
   floor on every "and", hips still rolling round underneath. One loose roll on 54, sink on 55, then GBOSSA: the knee chambers tight
   while the body's still low, the leg whips out flat dead on 56 with a hop under it, overshoots, shudders and holds, then snaps back. */
function shokotoGbossa(b, e = 1) {
  const S = (a, c, v) => {
      v = Math.max(0, Math.min(1, (v - a) / (c - a)));
      return v * v * (3 - 2 * v);
    },
    P = Math.PI,
    raise = (c) => S(c - 0.4, c - 0.06, b) * (1 - S(c + 0.3, c + 0.66, b));
  const uL = (0.8 * raise(48) + 0.9 * raise(50) + raise(52)) * e,
    uR = (0.85 * raise(49) + 0.95 * raise(51) + raise(53)) * e,
    coil = S(54.55, 55.2, b) * (1 - S(55.68, 55.97, b)) * e,
    tuck = S(55.25, 55.6, b) * (1 - S(57.55, 57.95, b)) * e,
    out = S(55.68, 55.98, b) * (1 - S(57.25, 57.6, b)) * e,
    pop = Math.exp(-Math.pow((b - 55.86) * 8, 2)) * e;
  const hop = S(47.4, 47.9, b) * (1 - S(53.4, 53.9, b)) * e,
    roll8 = S(47.4, 48, b) * (1 - S(54.7, 55.2, b)) * e,
    air = Math.pow(0.5 - 0.5 * Math.cos(2 * P * b), 1.3) * hop,
    land = Math.exp(-Math.pow((((b + 0.36) % 1) - 0.5) * 5, 2)) * hop;
  const side = Math.cos(P * b) * roll8,
    fwd = Math.cos(2 * P * (b - 0.12)) * roll8,
    tw = 0.34 * Math.sin(P * b) * roll8,
    ct = Math.cos(tw),
    st = Math.sin(tw),
    un = (v) => [ct * v[0] - st * v[2], v[1], ct * v[2] + st * v[0]];
  const hit = Math.max(0, b - 55.98),
    hold = out * Math.exp(-3.4 * hit) * Math.sin(15 * hit),
    m = (a, c, k) => a + (c - a) * k;
  const hip = un([
      0.13 * side + 0.12 * tuck + 0.1 * out - 0.03 * coil,
      0.36 + 0.115 * air - 0.075 * land - 0.23 * coil + 0.09 * pop + 0.03 * out - 0.03 * hold,
      0.06 * fwd - 0.05 * coil,
    ]),
    roll = -0.21 * side - 0.1 * tuck - 0.28 * out - 0.1 * hold,
    pitch = 0.06 * roll8 - 0.1 * fwd;
  const aL = un([
      m(m(m(-0.25, -0.23, uL), -0.34, tuck), -1.02, out),
      m(m(-0.88 + 0.13 * air + 0.68 * uL, -0.22, tuck), 0.15 + 0.13 * hold, out),
      m(m(0.28 * uL, 0.16, tuck), 0.55, out),
    ]),
    aR = un([0.25 - 0.02 * uR, -0.88 + 0.13 * air + 0.68 * uR + 0.1 * pop, 0.28 * uR]);
  const c = Math.cos(roll),
    n = Math.sin(roll),
    sock = (d) => [hip[0] + d * 0.155 * c + n * 0.06, hip[1] - d * 0.155 * n - c * 0.06, hip[2]];
  const knee = (h, a, o, u, L = 0.638) => {
    const d = a.map((v, i) => v - h[i]),
      l = Math.min(Math.hypot(...d), L * 1.999),
      r = Math.sqrt(L * L - (l * l) / 4);
    let w = un([o * (0.4 + 0.1 * u), 0.7 * u, 1]);
    const t = (w[0] * d[0] + w[1] * d[1] + w[2] * d[2]) / (l * l);
    w = w.map((v, i) => v - t * d[i]);
    const q = Math.hypot(...w);
    return [0, 1, 2].map((i) => (h[i] + a[i]) / 2 + (w[i] / q) * r);
  };
  return {
    hip,
    roll,
    pitch,
    turn: tw,
    aL,
    aR,
    kL: knee(sock(-1), aL, -1, Math.max(uL, tuck)),
    kR: knee(sock(1), aR, 1, uR),
  };
}
/* The whole dance. Step; hip roll from 24, turning slowly away; from 35 the same turn keeps going and winds up into the spin, once and a half
   round, landing on "take all my money" at 40; shimmy; hops and gbossa 48-57; a last 360; round again. */
function shokotoDance(b, e = 1) {
  const S = (a, c, v) => {
      v = Math.max(0, Math.min(1, (v - a) / (c - a)));
      return v * v * (3 - 2 * v);
    },
    P = Math.PI,
    d = shokotoStep(b, e);
  const mix = (z, k) => {
    for (const n of ["hip", "kL", "aL", "kR", "aR"])
      d[n] = d[n].map((v, i) => v + (z[n][i] - v) * k);
    d.roll += (z.roll - d.roll) * k;
  };
  const k = S(23.5, 24.6, b) * (1 - S(35.2, 36.8, b)),
    g = S(47.2, 47.6, b) * (1 - S(57.3, 58, b));
  d.pitch = 0;
  d.shake = k;
  if (b > 23.4 && b < 40)
    d.turn = P * (0.66 * S(23.4, 24.8, b) + 0.24 * S(27, 35.5, b) + 3.1 * S(34.9, 39.9, b));
  if (k > 0) {
    const z = shokotoShake(b - 24, e);
    mix(z, k);
    d.pitch = z.pitch * k;
    d.turn += z.turn * k;
  }
  if (g > 0) {
    const z = shokotoGbossa(b, e);
    mix(z, g);
    d.pitch = z.pitch * g;
    d.turn += z.turn * g;
  }
  return d;
}
