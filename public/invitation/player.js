/* ---------- the groove: 108 bpm, all synthesised, nothing sampled ---------- */
const BPM = 108,
  S16 = 60 / BPM / 4;
const Snd = (() => {
  const SB = 121.6,
    S0 = 0.949,
    L0 = S0 + (8 * 60) / SB,
    LP = (56 * 60) / SB;
  let tune = "song",
    lvl = 0.85,
    lp = null,
    dry = null,
    hz = 230,
    sbuf = null,
    ssrc = null,
    sg = null,
    st0 = 0,
    sp = 0,
    fxb,
    scr8 = null;
  let C = null,
    out,
    bus,
    noise,
    muted = false,
    timer = 0,
    next = 0,
    step = 0,
    t0 = 0,
    pos = 0,
    on = false,
    energy = 1,
    pt0 = 0;
  const hits = { k: -9, l: -9, s: -9, r: -9, c: -9 };
  let q = [];
  function build(ctx) {
    C = ctx;
    out = C.createGain();
    out.gain.value = muted ? 0 : 0.9;
    const lim = C.createDynamicsCompressor();
    lim.threshold.value = -9;
    lim.ratio.value = 8;
    lim.attack.value = 0.004;
    lim.release.value = 0.14;
    bus = C.createGain();
    bus.gain.value = 0.62;
    bus.connect(lim);
    const sc = C.createWaveShaper(),
      cv = new Float32Array(1025);
    for (let i = 0; i < 1025; i++) {
      const x = i / 512 - 1,
        a = Math.abs(x);
      cv[i] = Math.sign(x) * (a < 0.7 ? a : 0.7 + 0.25 * Math.tanh((a - 0.7) / 0.25));
    }
    sc.curve = cv;
    lim.connect(sc);
    sc.connect(out);
    fxb = C.createGain();
    fxb.gain.value = 0.62;
    fxb.connect(lim);
    out.connect(C.destination);
    lp = C.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = hz;
    lp.Q.value = hz < 3000 ? 3 : 0.5;
    dry = C.createGain();
    dry.gain.value = hz < 3000 ? 0.07 : 0;
    lp.connect(out);
    dry.connect(out);
    noise = C.createBuffer(1, C.sampleRate, C.sampleRate);
    const d = noise.getChannelData(0);
    let s = 7;
    for (let i = 0; i < d.length; i++) {
      s = (s * 16807) % 2147483647;
      d[i] = s / 1073741823.5 - 1;
    }
  }
  // unpack the record before anyone presses play, so it starts the moment they do
  function load(ctx) {
    if (sbuf) return;
    live
      .song()
      .then((bytes) => ctx.decodeAudioData(bytes))
      .then((d) => {
        if (sbuf) return;
        sbuf = d;
        if (on && tune === "song" && C) {
          sp = api.time();
          songOn();
        }
      })
      .catch(() => {});
  }
  function wake() {
    if (!C) {
      const A = window.AudioContext || window.webkitAudioContext;
      if (A)
        try {
          build(new A());
          live.keepAwake(C);
          load(C);
        } catch (e) {}
    }
    if (C && C.state !== "running") C.resume().catch(() => {});
  }
  const env = (t, a, p, d) => {
    const g = C.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(p, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
    return g;
  };
  function pan(g, x) {
    if (C.createStereoPanner) {
      const p = C.createStereoPanner();
      p.pan.value = x;
      g.connect(p);
      p.connect(bus);
    } else g.connect(bus);
  }
  function osc(type, f, t, d, g) {
    const o = C.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    o.connect(g);
    o.start(t);
    o.stop(t + d);
    return o;
  }
  function nz(t, d, p, type, f, Q, a, px) {
    const s = C.createBufferSource();
    s.buffer = noise;
    const b = C.createBiquadFilter();
    b.type = type;
    b.frequency.value = f;
    b.Q.value = Q;
    const g = env(t, a || 0.002, p, d);
    s.connect(b);
    b.connect(g);
    pan(g, px || 0);
    s.start(t, (t * 7.3) % 0.8, d + 0.1);
  }
  const v = {
    kick(t, p) {
      const g = env(t, 0.002, 0.62 * p, 0.22);
      const o = osc("sine", 130, t, 0.4, g);
      o.frequency.exponentialRampToValueAtTime(46, t + 0.09);
      g.connect(bus);
      nz(t, 0.012, 0.16 * p, "lowpass", 2400, 0.5);
    },
    // log drum: a hollow knock on top, a round pitched body under it
    log(t, f, p, len) {
      const g = env(t, 0.004, 0.62 * p, len || 0.42),
        sh = C.createWaveShaper(),
        c = new Float32Array(257);
      for (let i = 0; i < 257; i++) c[i] = Math.tanh((i / 128 - 1) * 2.4);
      sh.curve = c;
      sh.connect(g);
      g.connect(bus);
      const o = osc("sine", f * 1.9, t, 0.9, sh);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.035);
      const m = env(t, 0.001, f * 2.2, 0.09);
      osc("sine", f * 2.01, t, 0.3, m);
      m.connect(o.frequency);
      const h = env(t, 0.001, 0.26 * p, 0.07);
      osc("triangle", f * 4.1, t, 0.12, h);
      h.connect(bus);
    },
    shk(t, p) {
      nz(t, 0.035 + 0.05 * p, 0.62 * p, "bandpass", 6800, 0.7, 0.012, 0.22);
    },
    rim(t, p) {
      nz(t, 0.03, 0.95 * p, "bandpass", 2100, 6, 0.001, -0.2);
      const g = env(t, 0.001, 0.3 * p, 0.04);
      osc("triangle", 820, t, 0.1, g);
      pan(g, -0.2);
    },
    cng(t, f, p) {
      const g = env(t, 0.002, 0.36 * p, 0.17);
      const o = osc("sine", f * 1.25, t, 0.35, g);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.03);
      pan(g, f > 250 ? 0.35 : -0.35);
      nz(t, 0.02, 0.07 * p, "bandpass", 1500, 1.5, 0.001, f > 250 ? 0.35 : -0.35);
    },
    bell(t, p) {
      for (const f of [1174, 1757]) {
        const g = env(t, 0.001, 0.035 * p, 0.16);
        osc("square", f, t, 0.3, g);
        pan(g, 0.45);
      }
    },
    key(t, n, p, d) {
      n.forEach((m, i) => {
        const f = 440 * 2 ** ((m - 69) / 12),
          g = env(t + i * 0.007, 0.006, 0.075 * p, d || 0.5);
        osc("triangle", f, t, 1.4, g);
        const h = env(t, 0.002, 0.02 * p, 0.12);
        osc("sine", f * 3, t, 0.4, h);
        h.connect(bus);
        pan(g, (i - 1.5) * 0.22);
      });
    },
  };
  const L = (m) => 440 * 2 ** ((m - 69) / 12);
  // four bars, original line in F sharp minor pentatonic: [step, midi, length]
  const LOG = [
    [
      [0, 42, 0.5],
      [3, 42, 0.2],
      [6, 45, 0.3],
      [10, 47, 0.22],
      [13, 45, 0.3],
    ],
    [
      [0, 42, 0.5],
      [5, 49, 0.18],
      [7, 47, 0.2],
      [10, 45, 0.4],
      [14, 40, 0.3],
    ],
    [
      [0, 38, 0.5],
      [3, 38, 0.2],
      [6, 42, 0.3],
      [9, 45, 0.22],
      [13, 42, 0.3],
    ],
    [
      [0, 40, 0.5],
      [4, 40, 0.2],
      [7, 44, 0.25],
      [10, 47, 0.2],
      [11, 49, 0.2],
      [14, 47, 0.3],
    ],
  ];
  const CH = [
    [57, 61, 64, 68],
    [57, 61, 64, 66],
    [57, 61, 62, 66],
    [56, 59, 64, 66],
  ];
  function play1(n, t) {
    const s = n % 16,
      b = (n >> 4) % 4,
      bar = n >> 4;
    t += (s % 2) * 0.011;
    const hit = (k) => q.push([t, k]);
    v.shk(t, [0.95, 0.35, 0.6, 0.42][s % 4] * (s === 14 ? 1.25 : 1));
    if (s % 4 === 0) hit("s");
    if ([0, 6, 8, 14].includes(s) && !(s === 14 && b !== 3)) {
      v.kick(t, s === 6 ? 0.6 : s === 8 ? 0.85 : 1);
      hit("k");
    }
    if ([3, 7, 12].includes(s) && bar > 0) {
      v.rim(t, s === 12 ? 1 : 0.7);
      hit("r");
    }
    if (bar > 0 || energy > 1)
      for (const [x, m, l] of LOG[b])
        if (x === s) {
          v.log(t, L(m), x === 0 ? 1 : 0.85, l);
          hit("l");
        }
    if (energy > 1) {
      const c = {
        2: [296, 0.6],
        5: [296, 0.8],
        8: [196, 0.9],
        10: [296, 0.55],
        11: [296, 0.8],
        15: [196, 0.7],
      }[s];
      if (c) {
        v.cng(t, c[0], c[1]);
        hit("c");
      }
    }
    if (energy > 2 && (s === 2 || s === 9 || (s === 14 && b % 2)))
      v.key(t, CH[b], s === 2 ? 1 : 0.75, s === 9 ? 0.7 : 0.32);
    if (energy > 3 && [0, 3, 6, 8, 11, 14].includes(s)) v.bell(t, s % 8 === 0 ? 0.9 : 0.6);
  }
  // Abel's track: a real recording, looped on the bar
  function songOn() {
    songOff();
    if (!sbuf || !C) return;
    const s = C.createBufferSource(),
      g = C.createGain(),
      t = C.currentTime + 0.03;
    s.buffer = sbuf;
    s.loop = true;
    s.loopStart = L0;
    s.loopEnd = L0 + LP;
    let o = sp;
    if (o >= L0 + LP) o = L0 + ((o - L0) % LP);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(lvl, t + 0.015);
    s.connect(g);
    g.connect(lp);
    g.connect(dry);
    s.start(t, o);
    ssrc = s;
    sg = g;
    st0 = t - sp;
  }
  function songOff() {
    if (ssrc) {
      const s = ssrc,
        g = sg,
        t = C.currentTime;
      ssrc = null;
      g.gain.cancelScheduledValues(t);
      g.gain.setTargetAtTime(0, t, 0.03);
      try {
        s.stop(t + 0.2);
      } catch (e) {}
    }
  }
  const now = () => (C && C.state === "running" ? C.currentTime : null);
  function tick() {
    if (tune === "song") return;
    const n = now();
    if (!on) return;
    if (n === null) return;
    if (next < n - 0.3) {
      step = Math.ceil((n - t0) / S16);
      next = t0 + step * S16;
    }
    while (next < n + 0.14) {
      play1(step, Math.max(next, n));
      step++;
      next = t0 + step * S16;
    }
  }
  const api = {
    build,
    load,
    v,
    play1,
    setE(e) {
      energy = e;
    },
    wake,
    hits,
    get muted() {
      return muted;
    },
    get ctx() {
      return C;
    },
    start() {
      wake();
      on = true;
      if (tune === "song") {
        pt0 = performance.now() / 1000 - sp;
        st0 = 0;
        songOn();
        return;
      }
      const go = () => {
        if (!on) return;
        const n = now();
        t0 = n + 0.06 - pos;
        step = Math.ceil(pos / S16 - 1e-6);
        next = t0 + step * S16;
        clearInterval(timer);
        timer = setInterval(tick, 30);
        tick();
      };
      pt0 = performance.now() / 1000 - pos;
      if (C && C.state !== "running")
        C.resume()
          .then(go)
          .catch(() => {});
      else if (C) go();
    },
    stop() {
      if (tune === "song") sp = this.time();
      else pos = this.time();
      on = false;
      q = [];
      clearInterval(timer);
      songOff();
    },
    get tune() {
      return tune;
    },
    setTune(t) {
      if (t === tune) return;
      const was = on;
      if (was) this.stop();
      tune = t;
      if (was) this.start();
    },
    raw() {
      return tune === "song" ? ((this.time() - S0) * SB) / 60 : this.time() / (60 / BPM);
    },
    beat() {
      const b = this.raw();
      return tune !== "song" || b < 64 ? b : 8 + ((b - 8) % 56);
    },
    seek(b) {
      const was = on;
      if (was) this.stop();
      if (tune === "song") sp = Math.max(0, S0 + (b * 60) / SB);
      else pos = 0;
      if (was) this.start();
    },
    // underwater to open. a trace stays dry so a phone speaker still gives you something
    tone(f, k) {
      hz = f;
      if (C) {
        const t = C.currentTime;
        lp.frequency.cancelScheduledValues(t);
        lp.frequency.setTargetAtTime(Math.min(f, C.sampleRate * 0.45), t, k);
        lp.Q.setTargetAtTime(f < 3000 ? 3 : 0.5, t, k);
        dry.gain.setTargetAtTime(f < 3000 ? 0.07 : 0, t, k);
      }
    },
    get hz() {
      return lp ? lp.frequency.value : hz;
    },
    level(v) {
      lvl = v;
      if (sg && C) sg.gain.setTargetAtTime(v, C.currentTime + 0.02, 0.12);
      if (bus && C) bus.gain.setTargetAtTime(0.62 * Math.min(1, v * 1.18), C.currentTime, 0.12);
    },
    get songReady() {
      return !!sbuf;
    },
    get buf() {
      return sbuf;
    },
    scratch(v) {
      // the noise a point makes in metal; v is speed 0..1, null lifts it off
      if (!C || C.state !== "running") return;
      const t = C.currentTime;
      if (v === null) {
        if (scr8) {
          scr8.g.gain.setTargetAtTime(0, t, 0.03);
          scr8.s.stop(t + 0.3);
          scr8 = null;
        }
        return;
      }
      if (!scr8) {
        const s = C.createBufferSource(),
          f = C.createBiquadFilter(),
          h = C.createBiquadFilter(),
          g = C.createGain();
        s.buffer = noise;
        s.loop = true;
        f.type = "bandpass";
        f.Q.value = 3.5;
        h.type = "peaking";
        h.frequency.value = 5400;
        h.gain.value = 14;
        h.Q.value = 9;
        g.gain.value = 0;
        s.connect(f);
        f.connect(h);
        h.connect(g);
        g.connect(fxb);
        s.start();
        scr8 = { s, f, g };
      }
      scr8.f.frequency.setTargetAtTime(1300 + 3300 * v, t, 0.02);
      scr8.g.gain.setTargetAtTime(Math.min(0.5, v * 0.62), t, 0.018);
    },
    /* back to where it was set going, for as long as this is called */
    hold() {
      pt0 = performance.now() / 1000 - sp;
    },
    reset() {
      pos = 0;
      pt0 = performance.now() / 1000;
      if (on && now() !== null) {
        t0 = now() + 0.05;
        step = 0;
        next = t0;
      }
    },
    time() {
      if (tune === "song") {
        if (!on) return sp;
        const n = now();
        return n === null || !st0
          ? Math.max(0, performance.now() / 1000 - pt0)
          : Math.max(0, n - st0);
      }
      if (!on) return pos;
      const n = now();
      return n === null || !t0 ? Math.max(0, performance.now() / 1000 - pt0) : Math.max(0, n - t0);
    },
    poll() {
      if (tune === "song" && on) {
        const b = this.beat(),
          h = performance.now() / 1000,
          a = Math.floor(b * 4);
        if (a !== this.lb && b >= 0) {
          this.lb = a;
          const m = ((a % 8) + 8) % 8;
          hits.s = h;
          if (m % 4 === 0) hits.k = h;
          if (m % 4 === 2) hits.r = h;
          if (m === 3 || m === 6) hits.l = h;
          if (m === 7 || m === 1) hits.c = h;
        }
        return;
      }
      const n = now();
      if (n === null) return;
      while (q.length && q[0][0] <= n) {
        hits[q[0][1]] = performance.now() / 1000;
        q.shift();
      }
    },
    mute(m) {
      muted = m;
      if (C) out.gain.setTargetAtTime(m ? 0 : 0.9, C.currentTime, 0.015);
    },
    hide(h) {
      if (C) h ? C.suspend() : C.resume().catch(() => {});
    },
    fx(k, a) {
      wake();
      if (!C) return;
      const go = () => {
        const t = C.currentTime + 0.005,
          keep = bus;
        bus = fxb;
        if (k === "down") {
          nz(t, 0.012, 0.5, "bandpass", 2600, 1.5, 0.0008);
          const g = env(t, 0.001, 0.32, 0.05);
          const o = osc("sine", 210, t, 0.1, g);
          o.frequency.exponentialRampToValueAtTime(90, t + 0.05);
          g.connect(bus);
        }
        if (k === "up") nz(t, 0.008, 0.26, "bandpass", 4200, 2, 0.0008);
        if (k === "stud") {
          nz(t, 0.01, 0.3, "bandpass", 5200, 3, 0.0008);
          [1318, 1975, 2637].forEach((f, i) => {
            const g = env(t + i * 0.05, 0.002, 0.05, 0.5);
            osc("sine", f * (1 + a * 0.06), t, 0.9, g);
            g.connect(bus);
          });
        }
        if (k === "rack")
          for (let i = 0; i < 11; i++)
            nz(
              t + i * 0.042 * (a ? 1 : 1 + i * 0.02),
              0.012,
              0.2 + 0.02 * i,
              "bandpass",
              a ? 1900 - i * 60 : 1500 + i * 110,
              3,
              0.0008,
            );
        if (k === "seat") {
          nz(t, 0.03, 0.5, "lowpass", 900, 1);
          const g = env(t, 0.002, 0.5, 0.12);
          const o = osc("sine", 120, t, 0.2, g);
          o.frequency.exponentialRampToValueAtTime(52, t + 0.1);
          g.connect(bus);
        }
        if (k === "stamp") {
          nz(t, 0.018, 0.4, "bandpass", 3100, 2, 0.0008);
          v.log(t, L(54 + [0, 3, 5, 7, 10][a % 5]), 0.55, 0.16);
        }
        if (k === "tap") {
          v.rim(t, 1);
          if (tune === "groove") v.log(t, L(a > 0 ? 54 : 49), 0.8, 0.3);
        }
        bus = keep;
      };
      C.state === "running"
        ? go()
        : C.resume()
            .then(go)
            .catch(() => {});
    },
  };
  return api;
})();
(() => {
  const O = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (O)
    setTimeout(() => {
      try {
        Snd.load(new O(1, 1, 44100));
      } catch (e) {}
    }, 250);
})();
/* ---------- the object: one implicit surface, meshed once at load ---------- */
const TOP = 1.6,
  HEM = -2,
  SCR = { x: 0, y: 0.655, w: 0.8, h: 0.545 },
  BTN = { x: 0.535, y: -0.31, z: 0.43, r: 0.215 },
  STUD = { x: 0, y: 1.455, z: 0.385 };
function buildBody() {
  const P = [
    [-0.9, 1.95],
    [0.9, 1.95],
    [0.93, 1.3],
    [0.985, 0.5],
    [1.02, -0.2],
    [1.15, -2.5],
    [0.17, -2.5],
    [0.085, -0.9],
    [0.05, -0.5],
    [-0.05, -0.5],
    [-0.085, -0.9],
    [-0.17, -2.5],
    [-1.15, -2.5],
    [-1.02, -0.2],
    [-0.985, 0.5],
    [-0.93, 1.3],
  ];
  const sd = (x, y) => {
    let d = 1e9,
      s = 1;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const ex = P[j][0] - P[i][0],
        ey = P[j][1] - P[i][1],
        wx = x - P[i][0],
        wy = y - P[i][1],
        t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / (ex * ex + ey * ey))),
        bx = wx - ex * t,
        by = wy - ey * t;
      d = Math.min(d, bx * bx + by * by);
      const a = y >= P[i][1],
        b = y < P[j][1],
        c = ex * wy > ey * wx;
      if ((a && b && c) || (!a && !b && !c)) s = -s;
    }
    return s * Math.sqrt(d);
  };
  // 2D distance, softened so the metal has no hard ridges
  const g = 0.03,
    X0 = -1.45,
    Y0 = -2.4,
    nx = 98,
    ny = 148;
  let A = new Float32Array(nx * ny),
    B = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) A[j * nx + i] = sd(X0 + i * g, Y0 + j * g);
  for (let k = 0; k < 7; k++) {
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const l = Math.max(0, i - 1),
          r = Math.min(nx - 1, i + 1);
        B[j * nx + i] = (A[j * nx + l] + 2 * A[j * nx + i] + A[j * nx + r]) / 4;
      }
    for (let j = 0; j < ny; j++) {
      const u = Math.max(0, j - 1) * nx,
        d = Math.min(ny - 1, j + 1) * nx;
      for (let i = 0; i < nx; i++) A[j * nx + i] = (B[u + i] + 2 * B[j * nx + i] + B[d + i]) / 4;
    }
  }
  const cub = (a, b, c, d, t) =>
    0.1666667 *
    (a * (1 - t) ** 3 +
      b * (3 * t * t * t - 6 * t * t + 4) +
      c * (-3 * t * t * t + 3 * t * t + 3 * t + 1) +
      d * t * t * t);
  const D = (x, y) => {
    const u = Math.max(1, Math.min(nx - 3, (x - X0) / g)),
      w = Math.max(1, Math.min(ny - 3, (y - Y0) / g)),
      i = u | 0,
      j = w | 0,
      a = u - i,
      b = w - j,
      r = [];
    for (let k = -1; k < 3; k++) {
      const o = (j + k) * nx + i;
      r.push(cub(A[o - 1], A[o], A[o + 1], A[o + 2], a));
    }
    return cub(r[0], r[1], r[2], r[3], b);
  };
  const T = 0.37,
    R = 0.66,
    ss = (a, b, x) => {
      x = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return x * x * (3 - 2 * x);
    };
  const smin = (a, b, k) => {
    const h = Math.max(k - Math.abs(a - b), 0) / k;
    return Math.min(a, b) - h * h * k * 0.25;
  };
  const box = (x, y, z, a, b, c, r) => {
    x = Math.abs(x) - a + r;
    y = Math.abs(y) - b + r;
    z = Math.abs(z) - c + r;
    return (
      Math.hypot(Math.max(x, 0), Math.max(y, 0), Math.max(z, 0)) +
      Math.min(Math.max(x, y, z), 0) -
      r
    );
  };
  const col = (x, y) => {
    // everything that does not depend on z
    const s = Math.min(1, -D(x, y) / R),
      ax = Math.abs(x),
      low = ss(-0.7, -1.5, y);
    let t = T + 0.028 * ss(1.265, 1.31, y);
    // cloth memory: a few soft drapes in the metal, deeper toward the hem
    t +=
      low * 0.013 * Math.sin(ax * 5 + y * 4.2 + 1) +
      0.014 * ss(-0.2, -0.5, y) * ss(-1.05, -0.6, y) * Math.exp(-ax * ax * 9) * Math.sin(y * 16) +
      low * 0.006 * Math.sin(ax * 3 - y * 9);
    return [s, t];
  };
  const f = (x, y, z, c) => {
    const s = c[0],
      T = c[1],
      H = T * T * (2 * s - s * s),
      gr = (T * T * 2 * (1 - s)) / R;
    let d = (z * z - H) / Math.sqrt(4 * z * z + gr * gr + 0.004);
    d = smin(d, box(x, y - SCR.y, z - 0.3, SCR.w + 0.075, SCR.h + 0.075, 0.125, 0.1), 0.12);
    const ax = Math.abs(x),
      bx = Math.hypot(ax - BTN.x, y - BTN.y) - 0.285,
      bz = Math.abs(z - 0.25) - 0.155;
    d = smin(
      d,
      Math.hypot(Math.max(bx + 0.05, 0), Math.max(bz + 0.05, 0)) +
        Math.min(Math.max(bx + 0.05, bz + 0.05), 0) -
        0.05,
      0.1,
    );
    d = smin(d, box(ax - 0.6, y - 1.45, Math.abs(z) - 0.345, 0.045, 0.155, 0.055, 0.03), 0.025);
    const cut = (a, b, k) => -smin(-a, -b, k);
    d = cut(d, y - TOP, 0.07);
    d = cut(d, HEM - y, 0.07);
    d = cut(d, -box(x, y - TOP, z, 0.79, 0.5, 0.15, 0.07), 0.05); // the slot the card lives in
    const lx = ax - 0.6 - 0.045 * (-y - 0.8);
    d = cut(d, -box(lx, y - HEM, z, 0.36, 0.22, 0.2, 0.12), 0.05); // open hems
    return d;
  };
  const h = 0.0245,
    NX = 98,
    NY = 157,
    NZ = 48,
    x0 = (-NX * h) / 2,
    y0 = -2.1,
    z0 = (-NZ * h) / 2 + 0.02,
    F = new Float32Array((NX + 1) * (NY + 1) * (NZ + 1)),
    sx = 1,
    sy = NX + 1,
    sz = (NX + 1) * (NY + 1);
  for (let j = 0; j <= NY; j++)
    for (let i = 0; i <= NX; i++) {
      const x = x0 + i * h,
        y = y0 + j * h,
        c = col(x, y);
      for (let k = 0; k <= NZ; k++) F[k * sz + j * sy + i] = f(x, y, z0 + k * h, c);
    }
  const id = new Int32Array(F.length).fill(-1),
    V = [],
    I = [];
  const full = (x, y, z) => f(x, y, z, col(x, y));
  for (let k = 0; k < NZ; k++)
    for (let j = 0; j < NY; j++)
      for (let i = 0; i < NX; i++) {
        const o = k * sz + j * sy + i;
        let m = 0,
          px = 0,
          py = 0,
          pz = 0,
          n = 0;
        for (let c = 0; c < 8; c++)
          if (F[o + (c & 1) + ((c >> 1) & 1) * sy + (c >> 2) * sz] < 0) m |= 1 << c;
        if (m === 0 || m === 255) continue;
        for (let a = 0; a < 8; a++)
          for (let e = 1; e < 8; e <<= 1) {
            if (a & e) continue;
            const b = a | e;
            if (((m >> a) & 1) === ((m >> b) & 1)) continue;
            const fa = F[o + (a & 1) + ((a >> 1) & 1) * sy + (a >> 2) * sz],
              fb = F[o + (b & 1) + ((b >> 1) & 1) * sy + (b >> 2) * sz],
              t = fa / (fa - fb);
            px += (a & 1) + (e === 1 ? t : 0);
            py += ((a >> 1) & 1) + (e === 2 ? t : 0);
            pz += (a >> 2) + (e === 4 ? t : 0);
            n++;
          }
        id[o] = V.length / 7;
        V.push(x0 + (i + px / n) * h, y0 + (j + py / n) * h, z0 + (k + pz / n) * h, 0, 0, 0, 1);
        const Q = (d1, d2, fl) => {
          const a = id[o],
            b = id[o - d1],
            c = id[o - d1 - d2],
            d = id[o - d2];
          if (b < 0 || c < 0 || d < 0) return;
          fl ? I.push(a, b, c, a, c, d) : I.push(a, c, b, a, d, c);
        };
        const s0 = F[o] < 0;
        if (F[o + sx] < 0 !== s0) Q(sy, sz, s0);
        if (F[o + sy] < 0 !== s0) Q(sz, sx, s0);
        if (F[o + sz] < 0 !== s0) Q(sx, sy, s0);
      }
  const e = 0.008;
  for (let i = 0; i < V.length; i += 7) {
    let x = V[i],
      y = V[i + 1],
      z = V[i + 2],
      gx,
      gy,
      gz,
      l;
    for (let k = 0; k < 3; k++) {
      const d = full(x, y, z);
      gx = full(x + e, y, z) - full(x - e, y, z);
      gy = full(x, y + e, z) - full(x, y - e, z);
      const c = col(x, y);
      gz = f(x, y, z + e, c) - f(x, y, z - e, c);
      l = Math.hypot(gx, gy, gz) || 1;
      gx /= l;
      gy /= l;
      gz /= l;
      if (k < 2) {
        const m = Math.max(-0.01, Math.min(0.01, d / (l / (2 * e))));
        x -= gx * m;
        y -= gy * m;
        z -= gz * m;
      }
    }
    let ao = 1;
    for (const r of [0.06, 0.14, 0.28])
      ao *=
        0.45 +
        0.55 * Math.max(0, Math.min(1, (full(x + gx * r, y + gy * r, z + gz * r) / r) * 1.15));
    V[i] = x;
    V[i + 1] = y;
    V[i + 2] = z;
    V[i + 3] = gx;
    V[i + 4] = gy;
    V[i + 5] = gz;
    V[i + 6] = ao;
  }
  return { v: new Float32Array(V), i: new Uint32Array(I) };
}
function lathe(pr, cx, cy, cz, N = 56) {
  const V = [],
    I = [],
    n = pr.length;
  for (let j = 0; j <= N; j++) {
    const a = (j / N) * 6.283185,
      c = Math.cos(a),
      s = Math.sin(a);
    for (let i = 0; i < n; i++) {
      const p = pr[Math.max(0, i - 1)],
        q = pr[Math.min(n - 1, i + 1)],
        dr = q[0] - p[0],
        dz = q[1] - p[1],
        l = Math.hypot(dr, dz) || 1,
        nr = -dz / l,
        nz = dr / l;
      V.push(cx + pr[i][0] * c, cy + pr[i][0] * s, cz + pr[i][1], nr * c, nr * s, nz, 1);
    }
  }
  for (let j = 0; j < N; j++)
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i,
        b = a + n;
      I.push(a, b, a + 1, b, b + 1, a + 1);
    }
  return { v: new Float32Array(V), i: new Uint32Array(I) };
}
function arc(r, z, rad, a0, a1, n) {
  const o = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    o.push([r + rad * Math.cos(a), z + rad * Math.sin(a)]);
  }
  return o;
}
function glass() {
  // a slightly domed pane with a rounded-rectangle edge
  const V = [],
    I = [],
    N = 44,
    M = 34,
    W = SCR.w,
    H = SCR.h,
    r = 0.13,
    n = 5;
  const sq = (x, y) => {
    const qx = Math.abs(x) - W + r,
      qy = Math.abs(y) - H + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
  const R = 16,
    A = [];
  for (let q = 0; q < 4; q++) {
    const u = [1, -1, -1, 1][q],
      w = [1, 1, -1, -1][q],
      l = q % 2 ? 2 * (H - r) : 2 * (W - r);
    for (let i = 0; i <= 14; i++) {
      const t = (q + i / 14) * 1.5708;
      A.push([u * (W - r) + r * Math.cos(t), w * (H - r) + r * Math.sin(t)]);
    }
    for (let i = 1; i < 12; i++) {
      const p = A[A.length - i],
        d = (l * i) / 12;
      A.push([p[0] - (q === 0 ? d : q === 2 ? -d : 0), p[1] - (q === 1 ? d : q === 3 ? -d : 0)]);
    }
  }
  const ring = A.length;
  for (let k = 0; k <= R; k++)
    for (let j = 0; j < ring; j++) {
      const a = Math.atan2(A[j][1], A[j][0]),
        c = Math.cos(a),
        s = Math.sin(a);
      let lo = 0,
        hi = 1.5;
      for (let b = 0; b < 20; b++) {
        const m = (lo + hi) / 2;
        sq(c * m, s * m) < 0 ? (lo = m) : (hi = m);
      }
      const u = 1 - (1 - k / R) ** 1.7,
        x = c * lo * u,
        y = s * lo * u,
        d = Math.min(1, -sq(x, y) / 0.05),
        ed = Math.sqrt(Math.max(0, 1 - (1 - d) * (1 - d)));
      const nx = x * 0.13 + (1 - ed) * c * 0.9,
        ny = y * 0.16 + (1 - ed) * s * 0.9,
        l = Math.hypot(nx, ny, 1);
      V.push(
        x,
        y + SCR.y,
        0.42 + 0.03 * ed + 0.018 * (1 - (x * x) / W / W) * (1 - (y * y) / H / H),
        nx / l,
        ny / l,
        1 / l,
        1,
      );
    }
  for (let k = 0; k < R; k++)
    for (let j = 0; j < ring; j++) {
      const a = k * ring + j,
        b = k * ring + ((j + 1) % ring);
      I.push(a, a + ring, b, b, a + ring, b + ring);
    }
  return { v: new Float32Array(V), i: new Uint32Array(I) };
}
/* ---------- raw WebGL2: chrome lit by a room that isn't on the page ---------- */
const VS = `#version 300 es
precision highp float;
layout(location=0)in vec3 P;layout(location=1)in vec3 N;layout(location=2)in float A;
uniform mat3 uR;uniform vec4 uV,uL,uQ;uniform vec4 uHip;uniform vec3 uOff;uniform vec2 uRes;uniform float uBob;
centroid out vec3 vN,vW,vO;out float vA;
vec3 def(vec3 p){float t=clamp((-.5-p.y)/1.5,0.,1.),s=p.x<0.?-1.:1.,k=16.*t*t*(1.-t)*(1.-t),h=1.-t*t*(3.-2.*t);vec4 L=p.x<0.?uL:uQ;
  float pa=uV.w*h,py=p.y+.35,pz=p.z;p.y=py*cos(pa)-pz*sin(pa)-.35;p.z=py*sin(pa)+pz*cos(pa);
 float a=uHip.w*h,ca=cos(a),sa=sin(a);p.xy=vec2(0,-.35)+mat2(ca,sa,-sa,ca)*(p.xy-vec2(0,-.35));p.x+=s*L.x*k+L.z*t*t+uHip.x*h;p.y+=L.y*t*t-uHip.y*h;p.z+=L.w*k+uHip.z*h;return p;}
void main(){vec3 p=P+uOff,q=def(p),t=normalize(abs(N.y)<.9?cross(N,vec3(0,1,0)):cross(N,vec3(1,0,0))),b=cross(N,t);
 vec3 a=def(p+t*.01)-q,c=def(p+b*.01)-q;vN=uR*normalize(cross(a,c));vec3 w=uR*q;w.y+=uBob;vW=w;vO=p;vA=A;
 float D=9.;vec2 c2=vec2(uV.x*2./uRes.x-1.,1.-uV.y*2./uRes.y);float cw=D-w.z;
 gl_Position=vec4(w.xy*uV.z*D*2./uRes+c2*cw,cw*1.0/ .3-D/.3+0.,cw);gl_Position.z=(cw-D)/3.*cw;}`;
const FS = `#version 300 es
precision highp float;
centroid in vec3 vN,vW,vO;in float vA;out vec4 o;uniform mat3 uR;float LOD=0.;
uniform int uM;uniform sampler2D uEnv,uScr,uGly,uEng,uSig;uniform vec3 uPage,uAcc,uF0,uF1;uniform float uWave,uOil0,uOil1,uOn,uT,uParty,uName,uPress,uSun;uniform vec4 uBeat;
const float PI=3.14159265;
vec3 room(vec3 d){float a=atan(d.x,d.z),e=asin(clamp(d.y,-1.,1.));vec4 t=textureLod(uEnv,vec2(a/(2.*PI)+.5,.5-e/PI),LOD);
 float L=t.r*t.r*1.75;vec3 pg=uPage*uPage;
 vec3 c=L*mix(vec3(1),pg,mix(.06,.66,smoothstep(.1,-.4,d.y)));
 // the party only exists in the metal
 float band=exp(-pow((e-.12)*5.,2.));vec3 l=vec3(0);
 for(int i=0;i<5;i++){float f=float(i),x=a-(f*1.26-2.5+.35*sin(uT*.9+f*2.));x=mod(x+PI,2.*PI)-PI;float y=e-.34-.12*sin(uT*1.3+f*1.7);float g=exp(-(x*x+y*y)*38.);
  vec3 h=.5+.5*cos(6.283*(f*.21+vec3(0.,.33,.67)));l+=mix(h,pg,.35)*g*(1.2+4.*(i%2==0?uBeat.x:uBeat.y));}
 c=mix(c,c*.3+pg*.075,uParty*t.g*.9);c+=l*uParty;c+=uParty*pg*t.b*(.25+1.1*uBeat.x);return c;}
vec3 F(vec3 b,float o_,float c,vec3 p){vec3 oil=.62+.42*cos(6.283*(c*1.15+p.y*.22+p.x*.16+vec3(.0,.33,.67)));return mix(b,oil,o_);}
vec3 sg(vec2 u){vec3 t=texture(uSig,u).rgb;vec2 e=vec2(.0022,.005);return vec3(texture(uSig,u+vec2(e.x,0)).r-texture(uSig,u-vec2(e.x,0)).r,texture(uSig,u+vec2(0,e.y)).r-texture(uSig,u-vec2(0,e.y)).r,t.r);}
float gr(float d,float w){return exp(-d*d/(w*w));}
void main(){
 vec3 v=normalize(vW-vec3(0,0,9.)),n=normalize(vN);
 float ao=vA,ink=0.,sat=0.,cut=0.,hot=0.;vec3 p=vO;
 if(uM==0){ // seams, pockets and engraving: cut into the normal, not painted on
  vec3 k=vec3(0);float d=p.y-1.295;k.y+=d/.014*gr(d,.014)*.55;ink=max(ink,gr(d,.010)*.75);
  d=p.y+1.85;k.y+=d/.011*gr(d,.011)*.4;ink=max(ink,gr(d,.007)*.5);
  if(p.z<0.){vec2 q=vec2(abs(p.x)-.47,p.y+.0);vec2 b=abs(q)-vec2(.27,.3);b.y+=q.y<0.?(.09*(1.-abs(q.x)/.27)-.09)*-1.:0.;float r=max(b.x,b.y);k.xy+=vec2(sign(q.x)*step(b.y,b.x),sign(q.y)*step(b.x,b.y))*r/.013*gr(r,.013)*.5;ink=max(ink,gr(r,.009)*.6);
   vec2 w=abs(vec2(p.x,p.y-.83))-vec2(.76,.33)+.07;float mm=length(max(w,0.))+min(max(w.x,w.y),0.)-.07;k.xy+=normalize(max(w,0.)+.001)*sign(vec2(p.x,p.y-.83))*gr(mm,.014)*.7;if(mm<0.){vec2 u=vec2(.5-p.x/1.52,.5-(p.y-.83)/.66);vec3 s=sg(u);k.xy+=vec2(s.x,s.y)*1.5;cut=s.z;hot=texture(uSig,u).g;sat=max(sat,.72*smoothstep(0.,-.01,mm));}
   vec2 u=vec2(.5-p.x/.9,.5-(p.y-1.45)/.225);if(u.y>0.&&u.y<1.&&u.x>0.&&u.x<1.){float h=texture(uEng,u).r;ink=max(ink,h*.94);vec2 z=abs(vec2(p.x,p.y-1.45))-vec2(.4,.1)+.04;float m=length(max(z,0.))+min(max(z.x,z.y),0.)-.04;sat=max(sat,smoothstep(.006,-.006,m));k.xy+=normalize(max(z,0.)+.001)*sign(vec2(p.x,p.y-1.45))*gr(m,.014)*.8;}
  }else{ // the name, stamped down the leg
   vec2 u=vec2((-.70-p.y)/1.06,(p.x-.335+p.y*.035)/.46);if(p.x>0.&&u.x>0.&&u.x<1.&&u.y>0.&&u.y<1.){vec3 s=sg(vec2(u.x,1.-u.y));float on=step(u.x,uName);cut=s.z*on;
    k.xy+=vec2(-s.y,s.x)*on;vec2 z=abs(vec2(u.x-.5,u.y-.5))*vec2(1.06,.46)-vec2(.52,.2)+.06;float m=length(max(z,0.))+min(max(z.x,z.y),0.)-.06;sat=smoothstep(.008,-.008,m)*smoothstep(uName*1.1,uName*1.1-.06,u.x);}}
  n=normalize(n+k);}
 if(uM==1){vec2 q=vec2(p.x,p.y-.655),z=abs(q)-vec2(.8,.545)+.13;vec2 zz=max(z,0.);float m=length(zz)+min(max(z.x,z.y),0.)-.13;vec2 gd=(z.x>0.&&z.y>0.)?normalize(zz):(z.x>z.y?vec2(1,0):vec2(0,1));float k=smoothstep(-.045,0.,m);n=normalize(uR*vec3(q*vec2(.13,.16)+gd*sign(q)*k*1.1,1.));}
 vec3 r=reflect(v,n);LOD=clamp(log2(length(fwidth(r))*163.)-.6,0.,7.);float c=clamp(-dot(v,n),0.,1.),fr=.7*pow(1.-c,5.);vec3 e=room(r),col;
 float w=smoothstep(uWave-.25,uWave,length(p.xy-vec2(0,1.45))+(p.z<0.?.6:0.));
 vec3 f0=mix(F(uF1,uOil1,c,p),F(uF0,uOil0,c,p),w);f0+=.9*gr(length(p.xy-vec2(0,1.45))-uWave+.12,.09)*step(.01,uWave)*step(uWave,5.);
 if(uM==0||uM==4){col=e*mix(f0,vec3(1),fr)*mix(.12,1.,ao);
  float df=.52+.42*max(0.,dot(n,normalize(vec3(-.25,.75,.6))));col=mix(col,mix(f0,vec3(1),.8)*df*.85+col*.10,sat*.93);col*=1.-ink*.96;
  // the cut itself: dark metal with an oil sheen, white hot where it is fresh
  float cc=smoothstep(.15,.55,cut);vec3 oil=.5+.5*cos(6.283*(c*.9+p.x*1.1+p.y*1.3+dot(e,vec3(.12))+vec3(.55,.2,.85)));col=mix(col,oil*oil*(.10+.42*min(e.g,1.4)),cc*.96);col=mix(col,mix(vec3(1.1,.09,.0),vec3(2.2,1.5,.55),hot*hot),smoothstep(0.,.45,hot));}
 else if(uM==1){ // black glass, lit from behind
  vec2 q=vec2(p.x/.8,(p.y-.655)/.545);vec2 u=q*.5+.5;u.y=1.-u.y;vec3 s=texture(uScr,u).rgb;vec2 px=fract(u*vec2(195.,133.));float grid=smoothstep(0.,.22,px.x)*smoothstep(0.,.22,px.y);
  col=vec3(.004,.005,.008)+s*s*mix(.8,1.06,grid)*uOn;col+=min(e,vec3(1.6))*mix(.035,1.,pow(1.-c,4.))*smoothstep(.5,1.,1.) ;}
 else if(uM==2||uM==3){vec3 b=uM==2?uAcc*uAcc:vec3(.012,.013,.017);vec2 q=(p.xy-vec2(p.x<0.?-.535:.535,-.31))/.17;vec2 u=q*.5+.5;u.y=1.-u.y;u.x=(clamp(u.x,0.,1.)+(p.x<0.?0.:1.))*.5;float g=texture(uGly,u).r;
  float dl=.55+.6*max(0.,dot(n,normalize(vec3(-.3,.8,.6))));col=b*dl*(uM==2?1.+uPress*.8+uSun*.35:1.);col=mix(col,uM==2?vec3(.006):vec3(.93),g);col+=min(e,vec3(2.))*mix(.05,.9,fr);}
 col=col/(1.+max(vec3(0),col-.75)*.55);
 o=vec4(pow(clamp(col,0.,1.),vec3(1./2.)),1);}`;
/* The room it reflects never changes and takes most of a second to paint, so scripts/dance-stills.mjs has saved one.
   makeEnv() is what it's saved from, and what stands in if it hasn't arrived. */
const ROOM = new Image();
ROOM.src = "/invitation/player-room-v1.webp";
const roomReady = ROOM.decode().then(
  () => true,
  () => false,
);
let room = false;
void roomReady.then((ok) => (room = ok));
function makeEnv() {
  // an empty photo studio by day; heads and shoulders along the horizon by night
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 512;
  const x = c.getContext("2d", { willReadFrequently: true }),
    W = 1024,
    H = 512;
  let g = x.createLinearGradient(0, 0, 0, H);
  [
    [0, 215],
    [0.22, 190],
    [0.36, 235],
    [0.455, 252],
    [0.478, 150],
    [0.492, 22],
    [0.53, 14],
    [0.56, 60],
    [0.64, 150],
    [0.78, 205],
    [1, 120],
  ].forEach(([a, v]) => g.addColorStop(a, `rgb(${v},${v},${v})`));
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  const R = (cx, cy, w, h, v, b, a = 1) => {
    x.filter = `blur(${b}px)`;
    x.fillStyle = `rgba(${v},${v},${v},${a})`;
    for (const o of [-W, 0, W]) x.fillRect(cx - w / 2 + o, cy - h / 2, w, h);
  };
  // black flags and tall softboxes give the metal its stripes
  R(398, 235, 34, 300, 10, 7);
  R(636, 250, 22, 330, 14, 5);
  R(300, 240, 60, 250, 255, 5);
  R(705, 215, 96, 270, 255, 4);
  R(795, 250, 36, 300, 30, 8);
  R(212, 250, 40, 320, 30, 8);
  R(512, 120, 250, 44, 255, 6);
  R(512, 185, 300, 20, 30, 7, 0.75);
  R(40, 230, 120, 260, 255, 8);
  R(930, 240, 40, 300, 60, 9);
  R(130, 220, 26, 300, 235, 4);
  x.filter = "none";
  const d = x.getImageData(0, 0, W, H),
    q = d.data;
  const c2 = document.createElement("canvas");
  c2.width = W;
  c2.height = H;
  const y = c2.getContext("2d", { willReadFrequently: true });
  y.fillStyle = "#000";
  y.fillRect(0, 0, W, H);
  let s = 11;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  y.fillStyle = "#f00";
  y.filter = "blur(1.2px)";
  for (let i = 0; i < 40; i++) {
    const X = i * 25.6 + rnd() * 14,
      h = 34 + rnd() * 46,
      r = 8 + rnd() * 3.5,
      Y = 262 - h;
    for (const o of [-W, 0, W]) {
      y.beginPath();
      y.arc(X + o, Y, r, 0, 7);
      y.fill();
      y.beginPath();
      y.moveTo(X + o - r * 2.1, 300);
      y.quadraticCurveTo(X + o - r * 2, Y + r * 1.3, X + o, Y + r * 1.1);
      y.quadraticCurveTo(X + o + r * 2, Y + r * 1.3, X + o + r * 2.1, 300);
      y.fill();
      if (rnd() > 0.62) {
        y.lineWidth = 6.5;
        y.strokeStyle = "#f00";
        y.lineCap = "round";
        y.beginPath();
        const k = rnd() > 0.5 ? 1 : -1;
        y.moveTo(X + o + k * r * 1.5, Y + r * 2);
        y.lineTo(X + o + k * r * 2.5, Y - r * 0.2);
        y.lineTo(X + o + k * r * 1.9, Y - r * 2.7);
        y.stroke();
      }
    }
  }
  y.fillRect(0, 270, W, 34);
  const m = y.getImageData(0, 0, W, H).data;
  y.globalCompositeOperation = "source-over";
  y.fillStyle = "#000";
  y.fillRect(0, 0, W, H);
  y.filter = "blur(9px)";
  y.fillStyle = "#00f";
  y.fillRect(-20, 226, W + 40, 26);
  const m2 = y.getImageData(0, 0, W, H).data;
  for (let i = 0; i < q.length; i += 4) {
    q[i + 1] = m[i];
    q[i + 2] = m2[i + 2] * (1 - m[i] / 255);
    q[i + 3] = 255;
  }
  x.putImageData(d, 0, 0);
  return c;
}
function makeGL(cv, scr, gly, eng, sig) {
  const g = cv.getContext("webgl2", {
    alpha: true,
    antialias: true,
    premultipliedAlpha: true,
    powerPreference: "high-performance",
  });
  if (!g) return null;
  const sh = (t, s) => {
    const o = g.createShader(t);
    g.shaderSource(o, s);
    g.compileShader(o);
    if (!g.getShaderParameter(o, g.COMPILE_STATUS)) throw Error(g.getShaderInfoLog(o));
    return o;
  };
  const pr = g.createProgram();
  g.attachShader(pr, sh(g.VERTEX_SHADER, VS));
  g.attachShader(pr, sh(g.FRAGMENT_SHADER, FS));
  g.linkProgram(pr);
  if (!g.getProgramParameter(pr, g.LINK_STATUS)) throw Error(g.getProgramInfoLog(pr));
  g.useProgram(pr);
  const U = {};
  for (let i = 0, n = g.getProgramParameter(pr, g.ACTIVE_UNIFORMS); i < n; i++) {
    const a = g.getActiveUniform(pr, i);
    U[a.name] = g.getUniformLocation(pr, a.name);
  }
  const mesh = (m) => {
    const a = g.createVertexArray();
    g.bindVertexArray(a);
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
    g.bufferData(g.ARRAY_BUFFER, m.v, g.STATIC_DRAW);
    g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, g.createBuffer());
    g.bufferData(g.ELEMENT_ARRAY_BUFFER, m.i, g.STATIC_DRAW);
    [
      [0, 3, 0],
      [1, 3, 12],
      [2, 1, 24],
    ].forEach(([l, n, o]) => {
      g.enableVertexAttribArray(l);
      g.vertexAttribPointer(l, n, g.FLOAT, false, 28, o);
    });
    return { a, n: m.i.length };
  };
  const cap = (x) =>
    lathe(
      [
        [0, 0.052],
        [0.05, 0.0515],
        [0.1, 0.047],
        [0.15, 0.039],
        ...arc(0.183, 0.008, 0.022, 1.25, 0, 6),
        [0.205, -0.09],
      ],
      x,
      BTN.y,
      BTN.z,
    );
  const ring = (x) => lathe(arc(0.238, -0.012, 0.03, Math.PI, -0.2, 10), x, BTN.y, BTN.z);
  const M = {
    body: mesh(buildBody()),
    glass: mesh(glass()),
    ca: mesh(cap(-BTN.x)),
    cb: mesh(cap(BTN.x)),
    ra: mesh(ring(-BTN.x)),
    rb: mesh(ring(BTN.x)),
    stud: mesh(
      lathe(
        [
          [0, 0.034],
          [0.028, 0.034],
          [0.036, 0.026],
          [0.05, 0.026],
          [0.058, 0.037],
          ...arc(0.083, 0.018, 0.022, 1.2, -0.3, 6),
          [0.1, -0.04],
        ],
        STUD.x,
        STUD.y,
        STUD.z,
      ),
    ),
  };
  const tex = (u, src, mip) => {
    const t = g.createTexture();
    const up = () => {
      g.activeTexture(g.TEXTURE0 + u);
      g.bindTexture(g.TEXTURE_2D, t);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, src);
      if (mip) g.generateMipmap(g.TEXTURE_2D);
    };
    up();
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, mip ? g.LINEAR_MIPMAP_LINEAR : g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, u !== 0 ? g.CLAMP_TO_EDGE : g.REPEAT);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    return up;
  };
  tex(0, room ? ROOM : makeEnv(), 1);
  const T = { scr: tex(1, scr, 1), gly: tex(2, gly, 1), eng: tex(3, eng, 1), sig: tex(4, sig, 1) };
  g.uniform1i(U.uSig, 4);
  g.uniform1i(U.uEnv, 0);
  g.uniform1i(U.uScr, 1);
  g.uniform1i(U.uGly, 2);
  g.uniform1i(U.uEng, 3);
  g.enable(g.DEPTH_TEST);
  g.clearColor(0, 0, 0, 0);
  return {
    T,
    draw(s) {
      const w = cv.width,
        h = cv.height;
      g.viewport(0, 0, w, h);
      g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);
      g.uniformMatrix3fv(U.uR, false, s.R);
      g.uniform4f(U.uV, s.cx, s.cy, s.S, s.tip);
      g.uniform2f(U.uRes, s.W, s.H);
      g.uniform4fv(U.uL, s.L);
      g.uniform4fv(U.uQ, s.Q);
      g.uniform4fv(U.uHip, s.hip);
      g.uniform1f(U.uBob, s.bob);
      g.uniform3fv(U.uPage, s.page);
      g.uniform3fv(U.uAcc, s.acc);
      g.uniform3fv(U.uF0, s.f0.c);
      g.uniform3fv(U.uF1, s.f1.c);
      g.uniform1f(U.uOil0, s.f0.o);
      g.uniform1f(U.uOil1, s.f1.o);
      g.uniform1f(U.uWave, s.wave);
      g.uniform1f(U.uOn, s.on);
      g.uniform1f(U.uT, s.t);
      g.uniform1f(U.uParty, s.party);
      g.uniform1f(U.uName, s.name);
      g.uniform4fv(U.uBeat, s.beat);
      g.uniform1f(U.uSun, s.glow);
      const d = (m, k, z, p) => {
        g.uniform1i(U.uM, k);
        g.uniform3f(U.uOff, 0, 0, z || 0);
        g.uniform1f(U.uPress, p || 0);
        g.bindVertexArray(m.a);
        g.drawElements(g.TRIANGLES, m.n, g.UNSIGNED_INT, 0);
      };
      d(M.body, 0);
      d(M.glass, 1);
      d(M.ra, 4);
      d(M.rb, 4);
      d(M.stud, 4, -s.pr[2] * 0.03);
      d(M.ca, 2, -s.pr[0] * 0.07, s.pr[0]);
      d(M.cb, 3, -s.pr[1] * 0.07, s.pr[1]);
    },
  };
}
(() => {
  "use strict";
  const $ = (i) => document.getElementById(i),
    root = document.documentElement,
    mq = matchMedia("(prefers-reduced-motion:reduce)");
  let calm = mq.matches;
  mq.addEventListener("change", (e) => (calm = e.matches));
  const cl = (x, a, b) => Math.max(a, Math.min(b, x)),
    mix = (a, b, t) => a + (b - a) * t,
    sm = (x) => {
      x = cl(x, 0, 1);
      return x * x * (3 - 2 * x);
    },
    hex = (h) => [1, 3, 5].map((i) => parseInt(h.substr(i, 2), 16) / 255);
  const mk = (w, h) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  };

  /* ---------- what it says ---------- */
  const T = [
    {
      h: "We go again.",
      b: ["Last January there were", "about 400 of us.", "It's my birthday again."],
      p: "#ff7a2f",
    },
    {
      h: "Shiny Shokoto.",
      b: ["Shokoto is Yoruba for", "trousers."],
      p: "#b9e532",
    },
    {
      h: "Friday 22 January.",
      b: ["(date might change)", "London. It's free. Your", "ticket has the address."],
      p: "#ff9ccb",
    },
    {
      h: "One shiny piece.",
      b: ["Shiny trouser, shirt or", "boot. An earring doesn't", "count. You have to dance."],
      p: "#76b8ff",
    },
    { h: "You coming?", b: ["The room only holds so", "many. RSVP quick and I'll", "say if there's still space."], p: "#ffcf26" },
  ];
  const FIN = [
    { n: "Chrome", c: [0.97, 0.98, 1], o: 0 },
    { n: "Gold", c: [1.04, 0.74, 0.27], o: 0 },
    { n: "Oil slick", c: [1, 1, 1], o: 1 },
    { n: "Red foil", c: [1.05, 0.17, 0.13], o: 0 },
  ];
  // song beats where each track starts. 24 to 36 belongs to the shake.
  const AT = [-1.92, 8, 40, 52, 64],
    DROP = 23.4;
  const PAGE0 = "#e9ebee";

  /* ---------- state ---------- */
  let mode = "idle",
    tr = 0,
    trAt = 0,
    playing = false,
    fin = 0,
    wave = 9,
    f0 = FIN[0],
    f1 = FIN[0],
    first = "",
    said = "",
    guest = "",
    stepB = false,
    tapN = 0,
    nameT = 0,
    nameGo = 0,
    doneAt = 0;
  const page = hex(PAGE0);
  let pageTo = hex(PAGE0),
    party = 0,
    on = 0;
  const press = [0, 0, 0],
    held = [0, 0, 0];
  let W = 1,
    H = 1,
    S = 100,
    cx = 0,
    cy = 0,
    dpr = 1,
    yaw = -0.42,
    pitch = 0.2,
    vy = 0,
    vp = 0,
    yawTo = 0,
    pitchTo = 0,
    drag = null,
    spin = 0,
    shake = 0,
    cardH = 420;
  const kick = [0, 0];

  /* ---------- tiny textures: screen, button faces, engraving ---------- */
  const scr = mk(780, 532),
    sx = scr.getContext("2d"),
    gly = mk(512, 256),
    gx = gly.getContext("2d"),
    eng = mk(1024, 256),
    ex = eng.getContext("2d"),
    dots = mk(156, 48),
    dx = dots.getContext("2d", { willReadFrequently: true });
  const FONT = "GeistMonoX,ui-monospace,Menlo,monospace";
  function fit(c, t, max, size, wt) {
    do {
      c.font = `${wt} ${size}px ${FONT}`;
      if (c.measureText(t).width <= max) break;
      size -= 2;
    } while (size > 16);
    return size;
  }
  function pants(c, x, y, u, o) {
    // little shokoto: hips at x,y; o = sway, bend, kickL, kickR
    c.lineCap = "butt";
    c.lineJoin = "miter";
    const hy = y + (o.b || 0) * u * 2.2,
      hx = x + (o.s || 0) * u * 2;
    c.fillRect(hx - u * 2.6, hy, u * 5.2, u * 2.6);
    c.lineWidth = u * 2.3;
    for (const s of [-1, 1]) {
      const k = s < 0 ? o.l || 0 : o.r || 0,
        fx = x + s * u * (2.1 + k * 1.5),
        fy = y + u * (9.6 - k * 2.2),
        kx = (hx + fx) / 2 + s * u * ((o.b || 0) * 2.6 + k * 1.6),
        ky = (hy + fy) / 2 + u * 0.6;
      c.beginPath();
      c.moveTo(hx + s * u * 1.45, hy + u * 2);
      c.lineTo(kx + s * u * 0.2, ky);
      c.lineTo(fx, fy);
      c.stroke();
    }
  }
  function drawScreen(now) {
    const c = sx,
      t = Snd.time(),
      col = mode === "idle" ? PAGE0 : T[tr].p,
      lit = mode === "done" ? "#ffffff" : col;
    c.fillStyle = "#000";
    c.fillRect(0, 0, 780, 532);
    c.textBaseline = "alphabetic";
    c.fillStyle = "#fff";
    let h = "",
      b = [],
      ka = "",
      kb = "";
    if (mode === "idle") {
      // asleep, one leg twitching
      dx.clearRect(0, 0, 156, 48);
      dx.fillStyle = dx.strokeStyle = "#fff";
      const z = calm ? 0 : Math.max(0, Math.sin(now * 1.6)) ** 8;
      pants(dx, 78, 3, 1.75, { r: z * 0.5 });
      c.imageSmoothingEnabled = false;
      c.globalAlpha = 0.5;
      c.drawImage(dots, 0, 0, 156, 24, -195, 180, 1170, 180);
      c.globalAlpha = 1;
      ka = "play";
      c.font = `600 46px ${FONT}`;
      c.globalAlpha = calm ? 1 : 0.75 + 0.25 * Math.sin(now * 3);
      c.fillText(ka, 60, 495);
      c.globalAlpha = 1;
      return;
    }
    if (mode === "play") {
      h = T[tr].h;
      b = T[tr].b;
      ka = tr === 4 ? "involve me" : playing ? "pause" : "play";
      kb = tr === 4 ? "not this year" : "next";
    }
    if (mode === "form") {
      h = $("n").value.trim() ? "Hi, " + firstOf() + "." : "Good answer.";
      b = ["Fill in the card,", "then slot it back in."];
    }
    if (mode === "card2") {
      h = $("n2").value.trim() ? firstOf("n2") + "?" : "Go on then.";
      b = [$("n2").value.trim() ? "Hope they own something shiny." : "Somebody who dances."];
    }
    if (mode === "feed") {
      h = "Reading...";
      b = ["Nice handwriting."];
    }
    if (mode === "done") {
      h = (live.standing() === "waiting" ? "Got you down, " : "You're in, ") + first + ".";
      b = guest
        ? [`I've emailed ${guest}.`, "They still have to RSVP."]
        : {
            waiting: ["I'll let you know when I", "accept your RSVP."],
            late: ["Your ticket email's late,", "but you're on the list."],
            again: ["You were in already.", "I've sent your ticket again."],
          }[live.standing()] || ["Ticket is in your email.", "Go and find your shine."];
      ka = playing ? "pause" : "play";
      kb = canBring() ? "add a +1" : "";
    }
    if (live.stage) {
      h = "Shiny Shokoto.";
      b = [];
      ka = kb = "";
    }
    if (mode === "sign") {
      h = "Other side.";
      b = [];
    }
    if (mode === "no") {
      h = "Fair enough.";
      b = ["I'll live."];
      ka = "wait, yes";
      kb = live.site ? "to the site" : "";
    }
    const age = now - trAt,
      show = calm || !h ? 1e9 : Math.floor(age * 46);
    c.fillStyle = lit;
    let sz = fit(c, h, 716, 88, 800);
    c.fillText(h.slice(0, show), 32, 102);
    let n = h.length + 4;
    c.fillStyle = "#fff";
    b.forEach((l, i) => {
      if (mode === "play" && tr === 1 && i === 2) {
        if (Snd.raw() < 18.5) return;
        n = 0;
        if (!said3) said3 = now;
        fit(c, l, 716, 45, 500);
        c.fillText(l.slice(0, calm ? 99 : Math.floor((now - said3) * 46)), 34, 170 + i * 55);
        return;
      }
      fit(c, l, 716, 45, 500);
      c.fillText(l.slice(0, Math.max(0, show - n)), 34, 170 + i * 55);
      n += l.length;
    });
    // the visualiser is five pairs of trousers, one per track, each listening to a different drum
    dx.clearRect(0, 0, 156, 48);
    const lv = ["k", "l", "s", "r", "c"].map(
        (k) => Math.exp(-(performance.now() / 1000 - Snd.hits[k]) * 7) * (calm ? 0 : 1),
      ),
      bt = t / (60 / BPM);
    for (let i = 0; i < 5; i++) {
      const go = playing && !calm && !holding(),
        live = mode !== "play" || i <= tr,
        v = go ? lv[i] : 0,
        sd = Math.floor(bt / (i % 2 ? 1 : 2) + i) % 2;
      dx.fillStyle = dx.strokeStyle = live
        ? i === tr && mode === "play"
          ? lit
          : "#fff"
        : "#5b5f68";
      pants(dx, 20 + i * 29, 3, 1.7, {
        b: v * 0.45,
        s: go ? Math.sin(bt * Math.PI + i) * 0.7 : 0,
        l: sd ? v : 0,
        r: sd ? 0 : v,
      });
    }
    c.imageSmoothingEnabled = false;
    if (mode === "done") {
      crew(calm ? 0 : Snd.beat(), lit);
      c.drawImage(dots, 0, 0, 156, 48, 0, 212, 780, 240);
      c.textAlign = "center";
      c.font = `600 44px ${FONT}`;
      c.fillStyle = "#9aa0ab";
      c.fillText(Snd.tune === "song" ? "side a" : "side b", 368, 500);
      c.textAlign = "left";
    } else if (mode !== "feed" || calm) c.drawImage(dots, 0, 0, 156, 24, 0, 322, 780, 120);
    if (mode === "feed") {
      c.fillStyle = lit;
      const k = cl((now - trAt) / 1.1, 0, 1);
      for (let i = 0; i < 24; i++) {
        c.globalAlpha = i / 24 < k ? 1 : 0.2;
        c.fillRect(34 + i * 30, 340, 20, 60);
      }
      c.globalAlpha = 1;
    }
    if (ka || kb) {
      c.fillStyle = "#fff";
      let q = fit(c, ka, 330, 44, tr === 4 && mode === "play" ? 800 : 600);
      c.fillStyle = lit;
      c.fillText(ka, 34, 500);
      c.fillStyle = "#fff";
      fit(c, kb, 360, 44, 600);
      c.textAlign = "right";
      c.fillText(kb, 746, 500);
      c.textAlign = "left";
    }
  }
  function crew(b, lit) {
    // three pairs doing Abel's step in dots
    dx.clearRect(0, 0, 156, 48);
    [
      [34, 20, 0],
      [122, 20, 0],
      [78, 27, 0],
    ].forEach(([x, z, o], i) => {
      const j = stepB ? null : shokotoDance(b),
        d = dx;
      d.fillStyle = d.strokeStyle = i === 2 ? "#fff" : "#7d828d";
      if (!j) {
        pants(d, x, 8, i === 2 ? 3.4 : 2.6, {
          b: 0.25 * (1 - Math.abs(Math.sin(b * Math.PI))),
          s: Math.sin((b * Math.PI) / 2) * 0.6,
          l: Math.max(0, Math.sin((b * Math.PI) / 2)) * 0.5,
          r: Math.max(0, -Math.sin((b * Math.PI) / 2)) * 0.5,
        });
        return;
      }
      const c = Math.cos(j.turn),
        P = (v) => [x + v[0] * c * z * 1.25 + v[2] * Math.sin(j.turn) * z * 0.4, 24 - v[1] * z],
        h = P(j.hip),
        R = j.roll,
        w = z * 0.3;
      d.save();
      d.translate(h[0], h[1]);
      d.rotate(-R * -1);
      d.fillRect(
        -w * Math.max(0.55, Math.abs(c)),
        -z * 0.16,
        2 * w * Math.max(0.55, Math.abs(c)),
        z * 0.3,
      );
      d.restore();
      d.lineWidth = z * 0.28;
      d.lineJoin = "round";
      d.lineCap = "butt";
      for (const [k, a, s] of [
        [j.kL, j.aL, -1],
        [j.kR, j.aR, 1],
      ]) {
        const K = P(k),
          A = P(a);
        d.beginPath();
        d.moveTo(h[0] + s * w * 0.52 * c, h[1] + z * 0.06);
        d.lineTo(K[0], K[1]);
        d.lineTo(A[0], A[1]);
        d.stroke();
      }
    });
  }
  function glyph() {
    const c = gx;
    c.fillStyle = "#000";
    c.fillRect(0, 0, 512, 256);
    c.fillStyle = c.strokeStyle = "#fff";
    c.lineWidth = 30;
    c.lineCap = c.lineJoin = "round";
    const at = (x, k) => {
      c.save();
      c.translate(x + 128, 128);
      const tri = (o, s) => {
        c.beginPath();
        c.moveTo(o - s * 0.5, -s * 0.62);
        c.lineTo(o + s * 0.62, 0);
        c.lineTo(o - s * 0.5, s * 0.62);
        c.closePath();
        c.lineWidth = 12;
        c.stroke();
        c.fill();
      };
      if (k === "play") tri(0, 88);
      if (k === "pause") {
        c.fillRect(-48, -54, 32, 108);
        c.fillRect(16, -54, 32, 108);
      }
      if (k === "next") {
        tri(-34, 58);
        tri(30, 58);
      }
      if (k === "yes") {
        c.beginPath();
        c.moveTo(-52, 4);
        c.lineTo(-14, 42);
        c.lineTo(54, -40);
        c.stroke();
      }
      if (k === "no") {
        c.beginPath();
        c.moveTo(-38, -38);
        c.lineTo(38, 38);
        c.moveTo(38, -38);
        c.lineTo(-38, 38);
        c.stroke();
      }
      if (k === "add") {
        c.beginPath();
        c.moveTo(-50, 0);
        c.lineTo(50, 0);
        c.moveTo(0, -50);
        c.lineTo(0, 50);
        c.stroke();
      }
      if (k === "go") {
        c.beginPath();
        c.moveTo(-50, 0);
        c.lineTo(48, 0);
        c.moveTo(8, -42);
        c.lineTo(50, 0);
        c.lineTo(8, 42);
        c.stroke();
      }
      c.restore();
    };
    const pp = playing ? "pause" : "play";
    const k = {
      idle: ["play", ""],
      play: tr === 4 ? ["yes", "no"] : [pp, "next"],
      form: ["", ""],
      feed: ["", ""],
      sign: ["", ""],
      card2: ["", ""],
      done: [pp, canBring() ? "add" : ""],
      no: ["yes", "go"],
    }[mode];
    at(0, k[0]);
    at(256, k[1]);
    G && G.T.gly();
    const A = $("a"),
      B = $("b"),
      la = {
        idle: "Play",
        play: tr === 4 ? "Involve me: yes, I am coming" : playing ? "Pause" : "Play",
        done: playing ? "Pause" : "Play",
        no: "Wait, yes",
      }[mode],
      lb = {
        play: tr === 4 ? "Not this year" : "Next track",
        done: canBring() ? "Add a +1" : "",
        no: live.site ? "Go to the site" : "",
      }[mode];
    A.hidden = !la;
    B.hidden = !lb;
    if (la) A.setAttribute("aria-label", la);
    if (lb) B.setAttribute("aria-label", lb);
    const k9 = $("back");
    k9.hidden = !((mode === "play" && tr > 0) || mode === "done");
    k9.setAttribute("aria-label", mode === "done" ? "Switch tune" : "Previous track");
  }
  function engrave() {
    const c = ex;
    c.fillStyle = "#000";
    c.fillRect(0, 0, 1024, 256);
    c.fillStyle = "#fff";
    c.textAlign = "center";
    c.font = `800 104px ${FONT}`;
    c.letterSpacing = "-7px";
    c.fillText("milk & henny", 512, 132);
    c.letterSpacing = "0px";
    c.font = `600 44px ${FONT}`;
    c.fillText("made for one Friday.", 512, 192);
    if (first) {
      c.textBaseline = "middle";
      const t = first.toUpperCase();
      c.letterSpacing = "-6px";
      fit(c, t, 900, 430, 800);
      c.textAlign = "center";
      c.fillText(t, 512, 790);
      c.letterSpacing = "0px";
      c.textBaseline = "alphabetic";
    }
    c.textAlign = "left";
    G && G.T.eng();
  }
  const canBring = () => live.canBring();
  const firstOf = (i = "n") => {
    const n = $(i).value.trim().split(/\s+/)[0] || "";
    return n.slice(0, 1).toUpperCase() + n.slice(1, 14);
  };

  /* ---------- flow ---------- */
  function say() {
    const s = {
      play: T[tr].h + " " + T[tr].b.join(" "),
      done:
        `${live.title(first, `You're in, ${first}.`)} ${live.ticketLine("Your ticket's in your email. Go and find your shine.")}` +
        (guest ? ` ${live.brought(guest)}` : ""),
      no: "Fair enough. I'll live.",
      form: "Card out. Fill it in, then slot it back in.",
      feed: "Reading your card.",
      sign: "Now sign it. It goes up at the party. You can type it instead.",
      card2: "Who are you bringing?",
    }[mode];
    if (s && s !== said) $("live").textContent = said = s;
  }
  function refresh() {
    trAt = performance.now() / 1000;
    const c = mode === "idle" ? PAGE0 : T[tr].p;
    pageTo = hex(c);
    document.querySelector("meta[name=theme-color]").content = c;
    $("skip").classList.toggle(
      "gone",
      (mode !== "idle" && mode !== "play") || (mode === "play" && tr === 4),
    );
    $("mark").classList.toggle(
      "gone",
      mode === "idle" || mode === "form" || mode === "feed" || mode === "sign" || mode === "card2",
    );
    $("sound").classList.toggle("gone", mode === "idle");
    $("sound").classList.toggle("low", isForm());
    $("sound").classList.toggle("mini", mode === "sign");
    openUp(1);
    Snd.level(
      mode === "done" || (mode === "play" && tr < 4)
        ? 0.85
        : mode === "play" || mode === "no"
          ? 0.4
          : 0.2,
    );
    Snd.setE(mode === "play" ? Math.min(3, tr + 1) : mode === "done" ? 4 : mode === "no" ? 1 : 3);
    document.body.classList.toggle("bringing", mode === "card2");
    if (mode === "done") {
      live.ending($("aft"), "solo");
    }
    glyph();
    layout();
    say();
    wakeUp();
  }
  function setPlay(p) {
    playing = p;
    p ? Snd.start() : Snd.stop();
    glyph();
    wakeUp();
  }
  // starts underwater and surfaces: a little per track, a jump at the drop, wide open once they're in
  let tone = 0;
  function openUp() {
    const b = Snd.raw(),
      f =
        mode === "done"
          ? 20000
          : mode === "play" && tr < 4
            ? b < 8
              ? 230
              : b < 15
                ? 500
                : b < DROP - 3
                  ? 1000
                  : b < DROP + 0.45
                    ? 1700
                    : 4000
            : mode === "form" || mode === "feed"
              ? 1000
              : 1700;
    if (f !== tone) {
      Snd.tone(f, f === 20000 || (f === 4000 && tone === 1700) ? 0.012 : 0.5);
      tone = f;
    }
  }
  let said3 = 0,
    _ = 0;
  // it stands there like a gadget until the song gives it a reason
  const holding = () => mode === "play" && (tr === 4 || Snd.raw() < DROP);
  function track(i, auto) {
    tr = cl(i, 0, 4);
    mode = "play";
    if (!auto) Snd.seek(AT[tr]);
    said3 = 0;
    refresh();
  }
  function nextTrack() {
    if (tr === 1 && Snd.raw() < DROP - 0.6) {
      Snd.seek(DROP - 0.6);
      said3 = 1;
    } else track(tr + 1);
  }
  function pressA() {
    if (mode === "idle") {
      track(0);
      setPlay(true);
    } else if (mode === "play" && tr === 4) openCard();
    else if (mode === "no") openCard();
    else if (mode === "play" || mode === "done") setPlay(!playing);
  }
  function pressB() {
    if (mode === "play" && tr === 4) {
      mode = "no";
      refresh();
    } else if (mode === "play") nextTrack();
    else if (mode === "done") openPlus();
    else if (mode === "no" && live.site) live.leave();
  }
  function openCard() {
    cd = $("card");
    $("card2").hidden = true;
    cd.hidden = false;
    tr = 4;
    mode = "form";
    refresh();
    Snd.fx("rack", 0);
    setTimeout(
      () => {
        $("well").classList.add("up");
        slide(1);
        setTimeout(
          () => {
            if (mode === "form")
              $(matchMedia("(pointer:coarse)").matches ? "ch" : "n").focus({ preventScroll: true });
          },
          calm ? 30 : 760,
        );
      },
      calm ? 0 : 180,
    );
  }
  let anim = null,
    busy = false,
    cd = $("card");
  function slide(up) {
    const c = cd;
    for (const k of ["card", "card2"]) $(k).hidden = $(k) !== cd;
    anim && anim.cancel();
    if (calm || late > 3) {
      c.style.transform = up ? "none" : "translateY(105%)";
      return Promise.resolve();
    }
    // ratchets out in steps, like a till
    const N = 7,
      kf = [];
    for (let i = 0; i <= N; i++) {
      const v = i / N,
        y = up ? 105 * (1 - v) ** 1.35 : 105 * v ** 1.35;
      kf.push({ transform: `translateY(${y}%)`, offset: v, easing: "cubic-bezier(.2,.9,.3,1)" });
    }
    c.style.transform = up ? "none" : "translateY(105%)";
    anim = c.animate(kf, { duration: up ? 560 : 640 });
    const an = anim;
    return Promise.race([
      an.finished.catch(() => {}),
      new Promise((r) =>
        setTimeout(
          () => {
            an.cancel();
            r();
          },
          up ? 800 : 900,
        ),
      ),
    ]);
  }
  function shut() {
    if ((mode !== "form" && mode !== "card2") || busy) return;
    const p = mode === "card2";
    busy = true;
    Snd.fx("rack", 1);
    slide(0).then(() => {
      busy = false;
      $("well").classList.remove("up");
      mode = p ? "done" : "play";
      refresh();
      $(p ? "b" : "a").focus({ preventScroll: true });
    });
  }
  function openPlus() {
    if (!canBring()) return;
    cd = $("card2");
    $("card").hidden = true;
    cd.hidden = false;
    mode = "card2";
    refresh();
    Snd.fx("rack", 0);
    setTimeout(
      () => {
        $("well").classList.add("up");
        slide(1);
        setTimeout(
          () => {
            if (mode === "card2")
              $(matchMedia("(pointer:coarse)").matches ? "ch2" : "n2").focus({
                preventScroll: true,
              });
          },
          calm ? 30 : 760,
        );
      },
      calm ? 0 : 180,
    );
  }
  $("shut2").onclick = shut;
  $("card2").addEventListener("submit", (e) => {
    e.preventDefault();
    if (mode !== "card2" || busy) return;
    const bad = ["n2", "m2"].filter((i) => !check(i));
    if (bad.length) {
      $(bad[0]).focus();
      shake = 1;
      Snd.fx("seat");
      wakeUp();
      return;
    }
    live
      .send(
        e.target.querySelector(".go"),
        () => live.bring($("n2").value, $("m2").value, $("k2").value),
        (error) => {
          $("em2").textContent = error.message;
          cardSize();
          shake = 1;
          Snd.fx("seat");
          wakeUp();
        },
      )
      .then((sent) => {
        if (!sent) return;
        document.activeElement.blur();
        guest = firstOf("n2");
        $("card2").reset();
        busy = true;
        Snd.fx("rack", 1);
        slide(0).then(() => {
          busy = false;
          $("well").classList.remove("up");
          Snd.fx("seat");
          shake = 1.6;
          mode = "done";
          refresh();
          $("a").focus({ preventScroll: true });
        });
      });
  });
  const rules = {
    n: (v) => (v.trim() ? "" : "The ticket needs a name on it."),
    n2: (v) => (v.trim() ? "" : "Who is it, though?"),
    m2: (v) =>
      /^\S+@\S+\.\S{2,}$/.test(v.trim())
        ? ""
        : v.trim()
          ? "That email doesn't look right."
          : "Their invite needs somewhere to go.",
    m: (v) =>
      /^\S+@\S+\.\S{2,}$/.test(v.trim())
        ? ""
        : v.trim()
          ? "That email doesn't look right."
          : "I need an email, so I can tell you.",
  };
  function check(id) {
    const i = $(id),
      m =
        id === "s"
          ? i.checked
            ? ""
            : "You have to promise this one. It's the whole party."
          : rules[id](i.value);
    $("e" + id).textContent = m;
    i.setAttribute("aria-invalid", !!m);
    cardSize();
    return !m;
  }
  ["n", "m", "s", "n2", "m2"].forEach((id) => {
    $(id).addEventListener(id === "s" ? "change" : "input", () => {
      if ($("e" + id).textContent) check(id);
      wakeUp();
    });
  });
  $("card").addEventListener("submit", (e) => {
    e.preventDefault();
    if (mode !== "form" || busy) return;
    const bad = ["n", "m", "s"].filter((i) => !check(i));
    if (bad.length) {
      $(bad[0]).focus();
      shake = 1;
      Snd.fx("seat");
      wakeUp();
      return;
    }
    const say = (m) => {
      $("ehb").textContent = m;
      cardSize();
    };
    if (!live.wished($("hb"), $("go"), say)) return;
    document.activeElement.blur();
    first = firstOf();
    engrave();
    mode = "feed";
    refresh();
    Snd.fx("rack", 1);
    slide(0).then(() => {
      $("well").classList.remove("up");
      Snd.fx("seat");
      shake = 1.6;
      setTimeout(startSign, calm ? 200 : 1100);
    });
  });
  $("shut").onclick = shut;
  $("skip").onclick = () => live.leave();
  $("sound").onclick = () => {
    const m = !Snd.muted;
    Snd.mute(m);
    $("sound").setAttribute("aria-pressed", m);
    $("sound").firstChild.textContent = m ? "Sound off" : "Sound on";
  };
  function shine() {
    fin = (fin + 1) % FIN.length;
    f0 = wave < 5 ? f1 : f0;
    f1 = FIN[fin];
    wave = 0;
    Snd.fx("stud", fin);
    $("live").textContent = FIN[fin].n;
    wakeUp();
  }
  // buttons act on release, like buttons
  const act = [pressA, pressB, shine];
  ["a", "b", "stud"].forEach((id, i) => {
    const e = $(id);
    e.addEventListener("pointerdown", () => {
      held[i] = 1;
      press[i] = Math.max(press[i], 0.6);
      if (i < 2) Snd.fx("down");
      wakeUp();
    });
    ["pointerup", "pointercancel", "pointerleave"].forEach((t) =>
      e.addEventListener(t, () => {
        if (held[i] && i < 2) Snd.fx("up");
        held[i] = 0;
        wakeUp();
      }),
    );
    e.addEventListener("click", (ev) => {
      if (!ev.detail) {
        press[i] = 1;
        if (i < 2) Snd.fx("down");
      }
      yawTo = Math.round(yaw / (Math.PI * 2)) * Math.PI * 2;
      act[i]();
    });
  });
  $("back").onclick = () => {
    if (mode === "done") {
      Snd.fx("down");
      Snd.setTune(Snd.tune === "song" ? "groove" : "song");
      if (!playing) setPlay(true);
    } else track(tr - 1);
  };
  addEventListener("keydown", (e) => {
    if (e.target.matches("input")) {
      if (e.key === "Escape") shut();
      return;
    }
    if (e.key === "Escape") shut();
    const tap = (i) => {
      const b = $(i);
      if (!b.hidden) {
        e.preventDefault();
        b.click();
      }
    };
    if (e.key === " " && !e.target.closest("button")) tap("a");
    if (e.key === "ArrowRight" && mode === "play" && tr < 4) tap("b");
    if (e.key === "ArrowLeft") tap("back");
    if (e.key === "m" && mode !== "idle" && mode !== "form") $("sound").click();
  });

  /* ---------- signing: a hot point in soft metal ---------- */
  const SW = 1024,
    SH = 446,
    sigBase = mk(SW, SH),
    bx = sigBase.getContext("2d", { willReadFrequently: true }),
    sig = mk(SW, SH),
    gx2 = sig.getContext("2d");
  // what gets stored: strokes of [x, y, weight], each 0..1, or a typed name
  let ink = { strokes: [], typed: "" },
    pen = null,
    fresh = [],
    sparks = [],
    dirty = true;
  bx.fillStyle = "#000";
  bx.fillRect(0, 0, SW, SH);
  function groove(a, b) {
    bx.globalCompositeOperation = "lighten";
    bx.lineCap = "round";
    const w = 9 + 17 * b[2];
    for (const [k, v] of [
      [1, 70],
      [0.78, 130],
      [0.55, 200],
      [0.3, 255],
    ]) {
      bx.strokeStyle = `rgb(${v},0,0)`;
      bx.lineWidth = w * k;
      bx.beginPath();
      bx.moveTo(a[0] * SW, a[1] * SH);
      bx.lineTo(b[0] * SW, b[1] * SH);
      bx.stroke();
    }
    bx.globalCompositeOperation = "source-over";
    dirty = true;
  }
  function wipe() {
    ink = { strokes: [], typed: "" };
    fresh = [];
    bx.fillStyle = "#000";
    bx.fillRect(0, 0, SW, SH);
    dirty = true;
  }
  function typed(t) {
    wipe();
    ink.typed = t;
    const c = bx;
    let z = 230;
    do {
      c.font = `italic 500 ${z}px "Snell Roundhand","Segoe Script","Brush Script MT",cursive`;
      z -= 8;
    } while (c.measureText(t).width > SW * 0.88 && z > 30);
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.lineJoin = "round";
    for (const [w, v] of [
      [9, 80],
      [5, 150],
      [0, 255],
    ]) {
      c.strokeStyle = c.fillStyle = `rgb(${v},0,0)`;
      c.lineWidth = w;
      if (w) c.strokeText(t, SW / 2, SH * 0.52);
      c.fillText(t, SW / 2, SH * 0.52);
    }
    dirty = true;
    wakeUp();
  }
  function inkFrame(now, dt) {
    // redraw the glow of anything cut in the last second or so
    while (fresh.length && now - fresh[0].t > 1.3) {
      fresh.shift();
      dirty = true;
    }
    if (dirty || fresh.length) {
      const c = gx2;
      c.globalCompositeOperation = "source-over";
      c.drawImage(sigBase, 0, 0);
      c.globalCompositeOperation = "lighter";
      c.lineCap = "round";
      for (const f of fresh) {
        const k = calm ? 0 : Math.exp(-(now - f.t) * 3.4);
        if (k < 0.02) continue;
        c.strokeStyle = `rgb(0,${Math.round(k * 255)},0)`;
        c.globalCompositeOperation = "lighten";
        c.lineWidth = (9 + 17 * f.b[2]) * 0.8;
        c.beginPath();
        c.moveTo(f.a[0] * SW, f.a[1] * SH);
        c.lineTo(f.b[0] * SW, f.b[1] * SH);
        c.stroke();
      }
      c.globalCompositeOperation = "source-over";
      dirty = false;
      G && G.T.sig();
    }
    const x = fxc.getContext("2d");
    if (sparks.length || fxc.live) {
      x.setTransform(dpr, 0, 0, dpr, 0, 0);
      x.clearRect(0, 0, W, H);
      fxc.live = sparks.length > 0;
      x.lineCap = "round";
      sparks = sparks.filter((s) => (s.l -= dt * 2.3) > 0);
      for (const s of sparks) {
        s.vy += 1500 * dt;
        const ox = s.x,
          oy = s.y;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        x.strokeStyle = s.l > 0.6 ? "#fffbe8" : "#ff8a1c";
        x.globalAlpha = Math.min(1, s.l * 1.6);
        x.lineWidth = 1.2 + s.l;
        x.beginPath();
        x.moveTo(ox - s.vx * 0.012, oy - s.vy * 0.012);
        x.lineTo(s.x, s.y);
        x.stroke();
      }
      x.globalAlpha = 1;
    }
    if (pen && now - pen.t > 0.05) Snd.scratch(0);
  }
  const pad = $("pad"),
    fxc = $("fx");
  function placePad() {
    const f = Math.cos(yaw) < 0 || !G,
      z = -0.37,
      m = G ? 1 : -1,
      a = proj(0.76 * m, 1.16, z),
      b = proj(-0.76 * m, 0.5, z);
    pad.style.width = Math.abs(b[0] - a[0]) + "px";
    pad.style.height = b[1] - a[1] + "px";
    pad.style.transform = `translate(${Math.min(a[0], b[0])}px,${a[1]}px)`;
    pad.style.pointerEvents = f ? "auto" : "none";
  }
  function put2(e) {
    const r = pad.getBoundingClientRect(),
      n = performance.now() / 1000,
      x = cl((e.clientX - r.left) / r.width, 0.012, 0.988),
      y = cl((e.clientY - r.top) / r.height, 0.03, 0.97),
      p = pen,
      dx1 = (x - p.x) * 2.3,
      dy1 = y - p.y,
      d = Math.hypot(dx1, dy1);
    if (d < 0.006 && p.pts.length > 1) return;
    const dt = Math.max(0.004, n - p.t),
      v = d / dt;
    p.v = mix(p.v, v, 0.35);
    const w = cl(1 - p.v / 9, 0.12, 1);
    p.w = mix(p.w, w, 0.25);
    // midpoint smoothing, so a shaky thumb still gets a clean line
    const m = [(p.x + x) / 2, (p.y + y) / 2, p.w],
      q0 = p.last;
    let a = q0;
    for (let i = 1; i <= 4; i++) {
      const t = i / 4,
        u = 1 - t,
        b = [
          u * u * q0[0] + 2 * u * t * p.x + t * t * m[0],
          u * u * q0[1] + 2 * u * t * p.y + t * t * m[1],
          mix(q0[2], m[2], t),
        ];
      groove(a, b);
      fresh.push({ a, b, t: n });
      a = b;
    }
    p.pts.push(m.map((q) => +q.toFixed(4)));
    p.last = m;
    p.x = x;
    p.y = y;
    p.t = n;
    Snd.scratch(cl(p.v / 7, 0.12, 1));
    if (!calm) {
      const k = Math.min(4, (1 + p.v * 0.5) | 0);
      for (let i = 0; i < k && sparks.length < 90; i++) {
        const s = Math.random();
        sparks.push({
          x: e.clientX,
          y: e.clientY,
          vx: (-dx1 / dt) * 22 * s + (Math.random() - 0.5) * 260,
          vy: (-dy1 / dt) * 16 * s - 60 - Math.random() * 260,
          l: 0.35 + Math.random() * 0.65,
        });
      }
    }
    wakeUp();
  }
  pad.addEventListener("pointerdown", (e) => {
    if (pen || mode !== "sign") return;
    e.preventDefault();
    pad.setPointerCapture(e.pointerId);
    if (ink.typed) {
      wipe();
      $("tn").value = "";
    }
    $("esg").textContent = "";
    const r = pad.getBoundingClientRect(),
      x = cl((e.clientX - r.left) / r.width, 0.012, 0.988),
      y = cl((e.clientY - r.top) / r.height, 0.03, 0.97),
      n = performance.now() / 1000;
    pen = {
      id: e.pointerId,
      x,
      y,
      t: n,
      v: 0,
      w: 0.8,
      last: [x, y, 0.8],
      pts: [[+x.toFixed(4), +y.toFixed(4), 0.8]],
    };
    ink.strokes.push(pen.pts);
    groove(pen.last, pen.last);
    fresh.push({ a: pen.last, b: pen.last, t: n });
    Snd.scratch(0.3);
    if (navigator.vibrate)
      try {
        navigator.vibrate(8);
      } catch (_) {}
    wakeUp();
  });
  pad.addEventListener("pointermove", (e) => {
    if (!pen || e.pointerId !== pen.id) return;
    const l = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    (l.length ? l : [e]).forEach(put2);
  });
  const lift = (e) => {
    if (!pen || e.pointerId !== pen.id) return;
    groove(pen.last, [pen.x, pen.y, pen.w * 0.5]);
    pen.pts.push([+pen.x.toFixed(4), +pen.y.toFixed(4), +(pen.w * 0.5).toFixed(4)]);
    pen = null;
    Snd.scratch(null);
    wakeUp();
  };
  ["pointerup", "pointercancel"].forEach((t) => pad.addEventListener(t, lift));
  $("again").onclick = () => {
    wipe();
    $("tn").value = "";
    $("esg").textContent = "";
    Snd.fx("stud", 0);
    shake = 0.8;
    wakeUp();
  };
  $("typeit").onclick = () => {
    const o = $("ty").hidden;
    $("ty").hidden = !o;
    $("typeit").textContent = o ? "draw it instead" : "type it instead";
    layout();
    if (o) {
      $("tn").value = $("tn").value || $("n").value.trim().slice(0, 28);
      typed($("tn").value);
      $("tn").focus({ preventScroll: true });
    } else {
      wipe();
      $("tn").value = "";
    }
    wakeUp();
  };
  $("tn").addEventListener("input", () => {
    typed($("tn").value);
    $("esg").textContent = "";
  });
  function startSign() {
    mode = "sign";
    wipe();
    fxc.width = W * dpr;
    fxc.height = H * dpr;
    yawTo = Math.round(yaw / (Math.PI * 2)) * Math.PI * 2 + (G ? Math.PI : 0);
    $("signing").classList.add("on");
    refresh();
    setTimeout(() => $("sgh").focus({ preventScroll: true }), 60);
  }
  /* something on the card was wrong: turn back round and hand it out again */
  function backToCard(field, message) {
    $("signing").classList.remove("on");
    yawTo = Math.round(yaw / (Math.PI * 2)) * Math.PI * 2;
    openCard();
    const id = { n: "n", e: "m", t: "p", ig: "ig" }[field];
    $("e" + id).textContent = message;
    $(id).setAttribute("aria-invalid", true);
    cardSize();
  }
  $("sb").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (mode !== "sign") return;
    let len = 0;
    for (const s of ink.strokes)
      for (let i = 1; i < s.length; i++)
        len += Math.hypot((s[i][0] - s[i - 1][0]) * 2.3, s[i][1] - s[i - 1][1]);
    if (!ink.typed.trim() && len < 0.35) {
      $("esg").textContent = ink.strokes.length
        ? "Bit short, that. Have another go."
        : "Nothing on it yet.";
      layout();
      shake = 1;
      Snd.fx("seat");
      wakeUp();
      return;
    }
    Snd.wake();
    const answered = await live.send(
      $("signed"),
      () =>
        live.rsvp({
          name: $("n").value,
          email: $("m").value,
          phone: $("p").value,
          instagram: $("ig").value,
          shiny: $("s").checked,
          signature: ink.typed.trim()
            ? { typed: ink.typed }
            : { aspect: SW / SH, strokes: ink.strokes },
        }),
      (error) => {
        if (error.field) return backToCard(error.field, error.message);
        $("esg").textContent = error.message;
        layout();
        shake = 1;
        Snd.fx("seat");
        wakeUp();
      },
    );
    if (!answered) return;
    document.activeElement.blur();
    fresh = [];
    dirty = true;
    inkFrame(performance.now() / 1000, 1);
    $("signing").classList.remove("on");
    guest = "";
    stepB = false;
    mode = "done";
    nameT = 0;
    doneAt = performance.now() / 1000;
    nameGo = doneAt + (calm ? 0 : 1.2);
    yawTo = (Math.floor(yaw / (Math.PI * 2) + 0.01) + 1) * Math.PI * 2;
    if (!G) yawTo = 0;
    Snd.fx("seat");
    if (playing) setPlay(false);
    Snd.setTune("song");
    Snd.seek(20);
    refresh();
    // turn round, let the name land, stand there. Then the record.
    setTimeout(
      () => {
        if (mode === "done" && !playing && Snd.tune === "song" && Snd.raw() < 20.1) setPlay(true);
      },
      calm ? 300 : 2650,
    );
    $("b").focus({ preventScroll: true });
  });

  /* ---------- holding it: drag to turn, tap a leg to drum on it ---------- */
  const st = $("stage");
  st.addEventListener("pointerdown", (e) => {
    if (mode === "sign") return;
    drag = { x: e.clientX, y: e.clientY, m: 0, t: performance.now() };
    st.setPointerCapture(e.pointerId);
    st.classList.add("drag");
    spin = 0;
    wakeUp();
  });
  st.addEventListener("pointermove", (e) => {
    if (!drag) {
      if (e.pointerType === "mouse" && !calm) {
        hover = [(e.clientX / W - 0.5) * 2, (e.clientY / H - 0.5) * 2];
        wakeUp();
      }
      return;
    }
    const x = e.clientX - drag.x,
      y = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    drag.m += Math.abs(x) + Math.abs(y);
    vy = x * 0.0085;
    vp = y * 0.006;
    yaw += vy;
    pitch = cl(pitch + vp, -0.75, 0.85);
    wakeUp();
  });
  const up = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    st.classList.remove("drag");
    if (d.m < 8 && performance.now() - d.t < 400) {
      const back = Math.cos(yaw) < 0;
      if (Math.cos(yaw + turn) < 0.45 && !back) setPlay(!playing);
      else if (back) yawTo = Math.round(yaw / (Math.PI * 2)) * Math.PI * 2;
      else {
        const u = (e.clientX - cx) / S,
          v = (cy - e.clientY) / S;
        if (Math.abs(u) < 1.2 && v < 0.1 && v > -2.1) {
          const i = u < 0 ? 0 : 1;
          kick[i] = 1;
          Snd.fx("tap", u);
          if (mode === "done") stepB = !stepB;
        } else if (Math.abs(u) < 1 && v < 1.7 && v > -0.1) shake = 0.6;
      }
    } else yawTo = Math.round((yaw + cl(vy * 14, -1.3, 1.3)) / Math.PI) * Math.PI;
    wakeUp();
  };
  st.addEventListener("pointerup", up);
  st.addEventListener("pointercancel", up);
  let hover = [0, 0];
  addEventListener("deviceorientation", (e) => {
    if (e.gamma == null || calm) return;
    hover = [cl(e.gamma / 30, -1, 1), cl((e.beta - 45) / 35, -1, 1)];
  });

  /* ---------- where it sits ---------- */
  const isForm = () => mode === "form" || mode === "feed" || mode === "card2";
  const to = { S: 100, cx: 0, cy: 0 };
  let put = false;
  function cardSize() {
    cardH = Math.min(cd.offsetHeight, H - 64);
    if (isForm()) layout(1);
  }
  function layout(k) {
    const flatland = W > H && H < 520;
    if (!k && isForm()) cardH = Math.min(cd.offsetHeight, H - 64);
    to.cx = W / 2;
    if (live.stage) {
      to.S = Math.min(W / 2.2, (H * 0.86) / 3.72);
      to.cy = H * 0.07 + TOP * to.S;
    } else if (flatland && mode === "sign") {
      to.S = Math.min((W * 0.46) / 1.6, 300);
      to.cy = H / 2 + 0.83 * to.S;
    } else if (flatland && !isForm()) {
      to.S = (H - 24) / 2.32;
      to.cy = 12 + TOP * to.S;
    } else if (mode === "sign") {
      to.S = Math.min((W - 22) / 1.6, (H - 190) / 1.35, 330);
      const top = $("sh").offsetHeight + 22,
        bot = H - $("sb").offsetHeight;
      to.cy = Math.max(top + TOP * to.S, mix(top + TOP * to.S, (top + bot) / 2 + 0.83 * to.S, 0.4));
      to.cy = Math.min(to.cy, bot - 14 + 0.5 * to.S);
    } else if (isForm()) {
      const cw = cd.offsetWidth;
      to.S = (cw + 44) / 1.8;
      const lip = cd.offsetTop + cardH - 26;
      to.cy = lip + TOP * to.S;
      $("well").style.height = lip + 26 + "px";
    } else {
      const b = mode === "idle";
      to.S = Math.min(
        (W *
          (b ? 0.8 : mode === "done" ? 0.83 : mode === "play" && tr > 0 && tr < 4 ? 0.86 : 0.935)) /
          2.2,
        (H - (b ? H * 0.24 : Math.max(118, H * 0.13))) / 3.72,
        b ? 185 : 225,
      );
      to.cy = H / 2 - 0.2 * to.S + (b ? -10 : 0);
      const under = mode === "done" && document.querySelector(".wa,.links");
      if (under) {
        // The buttons sit under its feet, so it moves up to stand clear of them.
        const head = 84,
          room = under.offsetTop - head;
        to.S = Math.min(to.S, room / 3.9);
        to.cy = head + (room - 3.75 * to.S) / 2 + TOP * to.S;
      }
    }
    if (!put) {
      S = to.S;
      cx = to.cx;
      cy = to.cy;
      put = true;
    }
  }
  let maxD = 2,
    slow = 0;
  function size() {
    W = innerWidth;
    H = $("stage").clientHeight || innerHeight;
    dpr = Math.min(devicePixelRatio || 1, maxD);
    const g = $("gl");
    g.width = Math.round(W * dpr);
    g.height = Math.round(H * dpr);
    layout();
    wakeUp();
  }
  let G = null;
  /* ---------- frame ---------- */
  let raf = 0,
    tmo = 0,
    late = 0,
    last = 0,
    scrAt = 0,
    idleAt = 0;
  const R = new Float32Array(9),
    L = new Float32Array(4),
    Q = new Float32Array(4),
    hip = new Float32Array(4),
    beat = new Float32Array(4);
  // some embedded viewers never deliver animation frames, so a timer stands in when one is late
  function queue() {
    clearTimeout(tmo);
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      late = 0;
      if (root.classList.contains("still")) root.classList.remove("still");
      run();
    });
    tmo = setTimeout(() => {
      if (++late > 3) root.classList.add("still");
      run();
    }, 120);
  }
  /* the clip and the present, shared/after.js */
  const clipFrame = afterParty({
    at: $("aft"),
    row: "pl gone",
    cls: "aft",
    font: "GeistMonoX,monospace",
    colours: () => [
      getComputedStyle(root).getPropertyValue("--page").trim() || "#ffce26",
      "#0c0d10",
    ],
    beat: () => Snd.beat(),
    sound: () => ({ ctx: Snd.ctx, buf: Snd.buf }),
    seek(b) {
      stepB = false;
      yawTo = 0;
      Snd.setTune("song");
      Snd.seek(b);
      if (!playing) setPlay(true);
    },
    draw(x, w, h, put) {
      const s = to.S;
      put(
        $("gl"),
        [0, Math.max(0, to.cy - 1.95 * s), W, Math.min(H, 3.95 * s)],
        [0, 60, w, h * 0.7 - 20],
      );
    },
  });
  function run() {
    queue();
    if (live.stage && (!last || live.holding())) {
      Snd.hold();
      if (last) return void (last = performance.now());
    }
    document.querySelector(".after").classList.toggle("gone", mode !== "done" || !G);
    try {
      frame(performance.now());
      clipFrame();
    } catch (e) {
      if (G) {
        console.warn(e.message);
        dropGL();
      } else if (!run.e) {
        run.e = 1;
        console.warn(e.message);
      }
    }
  }
  function wakeUp() {}
  function pose(now) {
    const bt = Snd.beat(),
      g = playing && !calm ? 1 : 0;
    dance = mix(dance, g * (mode === "done" && stepB ? 1.25 : 0), 0.08);
    const d = dance,
      a = Math.abs(Math.sin(bt * Math.PI)),
      side = Math.sin((bt * Math.PI) / 2 + 0.3),
      bar = Math.floor(bt / 4) % 4;
    hip[0] = d * 0.075 * side;
    hip[1] = d * 0.06 * (1 - a) ** 1.5 + shakeY;
    hip[2] = 0;
    const kn = d * 0.085 * (1 - a) ** 1.5;
    const lift = (s) => {
      const ph = (bt / 2 + (s ? 0 : 0.5)) % 1;
      return ph < 0.5 ? Math.sin(ph * 2 * Math.PI) ** 2 : 0;
    };
    const l0 = lift(0) * d,
      l1 = lift(1) * d,
      tw = bar === 3 ? 1.6 : 1;
    L[0] = kn + l0 * 0.05 + kick[0] * 0.12;
    L[1] = l0 * 0.1 * tw + kick[0] * 0.3;
    L[2] = -l0 * 0.05 * tw - kick[0] * 0.3;
    L[3] = l0 * 0.12 + kick[0] * 0.3;
    Q[0] = kn + l1 * 0.05 + kick[1] * 0.12;
    Q[1] = l1 * 0.1 * tw + kick[1] * 0.3;
    Q[2] = l1 * 0.05 * tw + kick[1] * 0.3;
    Q[3] = l1 * 0.12 + kick[1] * 0.3;
    hip[3] = 0;
    const lb = Snd.beat(),
      want = (mode === "done" && !stepB && g) || (mode === "play" && !holding() && g) ? 1 : 0;
    // no easing in: when it goes, it goes
    own = want
      ? mode === "play" && lb < 30
        ? sm((lb - 23.55) / 0.45)
        : mix(own, 1, 0.4)
      : mix(own, 0, 0.2);
    tip = mix(tip, mode === "no" && !calm ? 0.3 : 0, 0.1);
    if (!want) {
      turn = Math.atan2(Math.sin(turn), Math.cos(turn)) * 0.86;
      if (Math.abs(turn) < 0.002) turn = 0;
    }
    if (own > 0.01) {
      // Abel's step, worn by the player itself
      const j = shokotoDance(lb, mode === "done" ? 0.92 : mix(1, 0.8, sm((lb - 40) / 1.2))),
        K = 1.12,
        o = own,
        leg = (D, a, k, x, sg, ki) => {
          const sock = [j.hip[0] + sg * 0.155, j.hip[1] - 0.06, j.hip[2]],
            m = (i) => (sock[i] + a[i]) / 2;
          D[0] = mix(D[0], (k[0] - m(0)) * sg * 0.95 + ki * 0.12, o);
          D[1] = mix(D[1], (a[1] + 0.88) * K + ki * 0.3, o);
          D[2] = mix(D[2], (a[0] - x) * 0.8 + sg * ki * 0.3, o);
          D[3] = mix(D[3], (k[2] - m(2)) * 0.55 + a[2] * 0.8 + ki * 0.3, o);
        };
      leg(L, j.aL, j.kL, -0.31, -1, kick[0]);
      leg(Q, j.aR, j.kR, 0.31, 1, kick[1]);
      hip[0] = mix(hip[0], j.hip[0] * K, o);
      hip[1] = mix(hip[1], (0.385 - j.hip[1]) * K + shakeY, o);
      hip[2] = (j.hip[2] + 0.07 * j.shake) * o;
      hip[3] = j.roll * o;
      if (want) turn = mode === "play" && lb > 57.6 ? 0 : j.turn;
      tip = j.pitch * o;
    }
    return { side: side * (1 - own), a, d };
  }
  let own = 0,
    turn = 0,
    tip = 0;
  let dance = 0,
    shakeY = 0,
    bS = 0,
    bY = 0;
  function frame(ms) {
    const dt = cl((ms - last) / 1000, 0, 0.05);
    const raw = ms - last;
    last = ms;
    const now = ms / 1000;
    Snd.poll();
    if (raw > 24 && raw < 100) {
      if (++slow > 40 && maxD > 1) {
        maxD = Math.max(1, maxD - 0.4);
        slow = 0;
        size();
      }
    } else slow = Math.max(0, slow - 1);
    const k = (r) => (calm ? 1 : 1 - Math.exp(-dt * r));
    S = mix(bS || S, to.S, k(7));
    cx = mix(cx, to.cx, k(8));
    cy = mix(bS ? bY : cy, to.cy, k(7));
    bS = S;
    bY = cy;
    // step back for the wide moves, so nothing leaves a narrow screen. feet stay on the floor
    if (own > 0.01 && W / S < 3.6) {
      const b = Snd.beat(),
        u = (a, c, d, e) => sm((b - a) / (c - a)) * (1 - sm((b - d) / (e - d))),
        z =
          1 -
          own *
            (0.1 * u(23.6, 24.6, 39, 41) +
              0.13 * u(47, 48, 54.6, 55.4) +
              0.3 * u(55, 55.9, 57.2, 58.4)) *
            (b < 23 ? 0 : 1);
      cy += 2 * S * (1 - z);
      S *= z;
    }
    for (let i = 0; i < 3; i++) page[i] = mix(page[i], pageTo[i], k(7));
    const pg =
      "#" +
      page
        .map((v) =>
          Math.round(v * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("");
    if (pg !== frame.pg) {
      frame.pg = pg;
      root.style.setProperty("--page", pg);
    }
    for (let i = 0; i < 3; i++)
      press[i] = mix(press[i], held[i], 1 - Math.exp(-dt * (held[i] ? 60 : 20)));
    for (let i = 0; i < 2; i++) kick[i] *= Math.exp(-dt * 6);
    party = mix(
      party,
      mode === "idle" ? 0 : playing && !holding() ? 1 : 0.35,
      k(holding() ? 3 : 14),
    );
    on = mix(on, mode === "idle" ? 0.75 : 1, k(9));
    if (wave < 5) wave = calm ? 9 : wave + dt * 3.4;
    shake *= Math.exp(-dt * 6);
    const sh = calm ? 0 : shake * Math.sin(now * 70);
    shakeY = Math.abs(sh) * 0.02;
    openUp();
    if (mode === "sign") inkFrame(now, dt);
    if (mode === "done" && now > nameGo && nameT < 1) {
      const p = nameT;
      nameT = calm ? 1 : Math.min(1, nameT + dt / 0.95);
      const n = 7,
        a = Math.floor(p * n),
        b = Math.floor(nameT * n);
      if (a !== b) {
        Snd.fx("stamp", b);
        shake = 0.5;
      }
    }
    if (playing && mode === "play" && tr < 4 && Snd.raw() >= AT[tr + 1]) track(tr + 1, 1);
    const P = pose(now),
      form = isForm() || mode === "sign",
      sway = calm || form || holding() ? 0 : 1;
    if (!drag) {
      const y =
          yawTo +
          (form
            ? 0
            : sway *
                (mode === "idle"
                  ? -0.3 + 0.24 * Math.sin(now * 0.7)
                  : 0.13 * P.side * P.d + 0.05 * Math.sin(now * 0.5)) +
              hover[0] * 0.22 * sway) +
          (calm && !form ? (mode === "idle" ? -0.3 : 0) + 0.07 * Math.sin(now * 0.3) : 0),
        p =
          mode === "sign"
            ? 0
            : form
              ? -0.1
              : 0.13 + sway * 0.03 * Math.sin(now * 0.9) + hover[1] * 0.1 * sway;
      if (calm) {
        yaw = y;
        pitch = p;
      } else {
        const a = (y - yaw) * 42 - vy * 60 * 9.5;
        vy += (a * dt) / 60;
        yaw += vy * 60 * dt;
        pitch = mix(pitch, p, k(5));
        if (spin) {
          yaw -= spin;
          spin = 0;
          vy = 0;
        }
      }
    }
    const ya = yaw + turn,
      ro = (calm ? 0 : P.side * 0.035 * P.d) + sh * 0.02,
      c = Math.cos(ya),
      s = Math.sin(ya),
      cp = Math.cos(pitch),
      sp = Math.sin(pitch),
      cr = Math.cos(ro),
      sr = Math.sin(ro);
    // R = roll * pitch * yaw, column major
    const m = [
        [c, 0, s],
        [sp * s, cp, -sp * c],
        [-cp * s, sp, cp * c],
      ],
      r0 = m[0].map((v, i) => cr * v - sr * m[1][i]),
      r1 = m[0].map((v, i) => sr * v + cr * m[1][i]);
    for (let i = 0; i < 3; i++) {
      R[i * 3] = r0[i];
      R[i * 3 + 1] = r1[i];
      R[i * 3 + 2] = m[2][i];
    }
    const e = (k) => Math.exp(-(performance.now() / 1000 - Snd.hits[k]) * 6);
    const hb = holding() ? 0 : 1;
    beat[0] = calm ? 0.3 : e("k") * hb;
    beat[1] = calm ? 0.3 : e("l") * hb;
    const bob = mode === "idle" && !calm ? 0.025 * Math.sin(now * 1.1) : 0;
    if (now - scrAt > (playing || form ? 0.033 : 0.05)) {
      scrAt = now;
      drawScreen(now);
      G && G.T.scr();
    }
    const st8 = {
      tip,
      R,
      L,
      Q,
      hip,
      beat,
      cx,
      cy,
      S,
      W,
      H,
      bob,
      page,
      acc: mode === "idle" ? hex("#ff6a1f") : page,
      f0,
      f1,
      wave,
      on,
      t: now,
      party,
      name: nameT,
      pr: press,
      glow: mode === "idle" && !calm ? 0.5 + 0.5 * Math.sin(now * 3) : 0,
    };
    if (!G) {
      R.set([1, 0, 0, 0, 1, 0, 0, 0, 1]);
      hip[2] = 0;
      tip = 0;
      st8.c = mode === "sign" ? -1 : c;
    }
    place(c);
    if (G) {
      G.draw(st8);
      live.drawn();
    }
    else flat(st8);
    root.classList.remove("bare");
    if (mode === "sign") placePad();
    const sh8 = $("shade").style;
    sh8.opacity = form ? 0 : 1;
    sh8.transform = `translate(${cx + hip[0] * S * 0.4}px,${cy + (2.02 + 0.1) * S}px) scale(${(S * (0.75 + 0.25 * Math.abs(c))) / 100},${S / 100})`;
  }
  function proj(x, y, z) {
    if (tip) {
      const Y0 = y + 0.35,
        a = Math.cos(tip),
        b = Math.sin(tip);
      [y, z] = [Y0 * a - z * b - 0.35, Y0 * b + z * a];
    }
    if (hip[3]) {
      const a = Math.cos(hip[3]),
        b = Math.sin(hip[3]),
        Y0 = y + 0.35;
      [x, y] = [a * x - b * Y0, b * x + a * Y0 - 0.35];
    }
    x += hip[0];
    y -= hip[1];
    z += hip[2];
    const X = R[0] * x + R[3] * y + R[6] * z,
      Y = R[1] * x + R[4] * y + R[7] * z,
      Z = R[2] * x + R[5] * y + R[8] * z,
      f = 9 / (9 - Z);
    return [cx + X * S * f, cy - Y * S * f];
  }
  function place(c) {
    const f = c > 0.45,
      h = $("hits");
    h.style.visibility = "";
    const at = (id, p, s) => {
      $(id).style.transform =
        `translate(${p[0].toFixed(1)}px,${p[1].toFixed(1)}px)` + (s ? ` scale(${s})` : "");
    };
    at("a", proj(-BTN.x, BTN.y, BTN.z));
    at("b", proj(BTN.x, BTN.y, BTN.z));
    at("stud", proj(STUD.x, STUD.y, STUD.z));
    const p = proj(-SCR.w, SCR.y + SCR.h, 0.45);
    at("back", p);
    const w = 2 * SCR.w * S + "px",
      hh = 2 * SCR.h * S * 0.98 + "px",
      b = $("back");
    if (b.style.width !== w) {
      b.style.width = w;
      b.style.height = hh;
    }
    h.style.pointerEvents = f ? "" : "none";
    const D = Math.max(60, BTN.r * 2.15 * S);
    if (D !== place.d) {
      place.d = D;
      for (const i of ["a", "b"]) {
        const s = $(i).style;
        s.width = s.height = D + "px";
        s.margin = -D / 2 + "px";
      }
    }
  }
  /* no WebGL: the same object painted in 2D. It still dances, turns round and shakes */
  const poly = (c, p) => {
    c.beginPath();
    p.forEach((q, i) => (i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1])));
    c.closePath();
  };
  function flat(s) {
    const c = flat.c || (flat.c = $("gl").getContext("2d"));
    if (!c) return;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    c.setTransform(dpr * S, 0, 0, -dpr * S, cx * dpr, cy * dpr);
    const back = s.c < 0,
      F = s.f1,
      pg = page,
      o = (v, d = 0) =>
        `rgb(${F.c.map((q, i) => Math.round(255 * cl(mix(v * (F.o ? 0.6 + 0.4 * Math.cos(6.28 * (v + d + i / 3)) : q), v * pg[i], 0.35), 0, 1))).join()})`,
      ST = [
        [0, 0.3],
        [0.07, 1],
        [0.2, 0.85],
        [0.29, 0.12],
        [0.36, 0.5],
        [0.5, 1],
        [0.66, 0.92],
        [0.78, 0.16],
        [0.85, 0.75],
        [0.94, 1],
        [1, 0.3],
      ];
    const G2 = (a, b, y0, y1) => {
      const g = c.createLinearGradient(a, y0, b, y1);
      ST.forEach(([t, v]) => g.addColorStop(t, o(v, t)));
      return g;
    };
    c.translate(hip[0], -hip[1]);
    c.translate(0, -0.35);
    c.rotate(hip[3]);
    c.translate(0, 0.35);
    const wd = Math.max(0.35, Math.abs(s.c));
    c.scale(mode === "sign" ? 1 : wd, 1);
    c.lineJoin = "round";
    c.lineWidth = 0.025;
    c.strokeStyle = "#0009";
    // legs swing on their own, by the ankle offsets the 3D one uses
    for (const q of [-1, 1]) {
      const D = q < 0 ? L : Q,
        x = D[2],
        y = D[1] + hip[1],
        kx = q * D[0];
      c.fillStyle = G2(q * 0.08 + x * 0.5, q * 1.08 + x * 0.5, -1, -1.1);
      c.beginPath();
      c.moveTo(0, 0.3);
      c.lineTo(q * 0.98, 0.3);
      c.quadraticCurveTo(q * 1.02 + kx * 1.4, -0.9, q * 1.12 + x, -2 + y);
      c.lineTo(q * 0.15 + x, -2 + y);
      c.quadraticCurveTo(q * 0.1 + kx * 1.2, -1, q * 0.04, -0.52);
      c.closePath();
      c.fill();
      c.stroke();
      c.beginPath();
      c.moveTo(q * 1.11 + x, -1.85 + y);
      c.lineTo(q * 0.15 + x, -1.85 + y);
      c.stroke();
    }
    c.fillStyle = G2(-0.98, 0.98, 0.3, 0.1);
    poly(c, [
      [-0.89, 1.3],
      [0.89, 1.3],
      [0.99, -0.1],
      [0.7, -0.5],
      [0.04, -0.52],
      [-0.04, -0.52],
      [-0.7, -0.5],
      [-0.99, -0.1],
    ]);
    c.fill();
    let g = c.createLinearGradient(0, 1.6, 0, 1.28);
    [
      [0, 1],
      [0.3, 0.9],
      [0.5, 0.15],
      [0.62, 0.3],
      [1, 0.95],
    ].forEach(([t, v]) => g.addColorStop(t, o(v)));
    c.fillStyle = g;
    c.beginPath();
    c.roundRect ? c.roundRect(-0.91, 1.28, 1.82, 0.32, 0.06) : c.rect(-0.91, 1.28, 1.82, 0.32);
    c.fill();
    c.stroke();
    for (const x of [-0.6, 0.6]) {
      c.fillStyle = G2(x - 0.05, x + 0.05, 0, 0);
      c.fillRect(x - 0.05, 1.27, 0.1, 0.35);
      c.strokeRect(x - 0.05, 1.27, 0.1, 0.35);
    }
    const disc = (x, y, r, f) => {
      c.fillStyle = f;
      c.beginPath();
      c.arc(x, y, r, 0, 7);
      c.fill();
    };
    if (back) {
      for (const q of [-1, 1]) {
        c.save();
        c.translate(q * 0.47, 0);
        poly(c, [
          [-0.27, 0.3],
          [0.27, 0.3],
          [0.27, -0.2],
          [0, -0.29],
          [-0.27, -0.2],
        ]);
        c.stroke();
        c.restore();
      }
      c.fillStyle = "#d9dbe0";
      c.beginPath();
      c.roundRect ? c.roundRect(-0.76, 0.5, 1.52, 0.66, 0.07) : c.rect(-0.76, 0.5, 1.52, 0.66);
      c.fill();
      c.stroke();
      c.save();
      c.scale(1, -1);
      c.drawImage(flatInk(), -0.76, -1.16, 1.52, 0.66);
      c.restore();
      return;
    }
    disc(0, 1.445, 0.1, "#333");
    disc(0, 1.445, 0.08, o(0.95));
    disc(0, 1.445, 0.035, o(0.4));
    c.fillStyle = "#050608";
    c.beginPath();
    c.roundRect ? c.roundRect(-0.86, 0.05, 1.72, 1.2, 0.14) : c.rect(-0.86, 0.05, 1.72, 1.2);
    c.fill();
    c.strokeStyle = o(0.95);
    c.stroke();
    c.save();
    c.scale(1, -1);
    c.drawImage(scr, -0.78, -1.19, 1.56, 1.07);
    c.restore();
    [-1, 1].forEach((q, i) => {
      disc(q * 0.535, -0.31, 0.275, "#0007");
      disc(q * 0.535, -0.31, 0.265, G2(q * 0.535 - 0.26, q * 0.535 + 0.26, -0.1, -0.5));
      disc(q * 0.535, -0.31, 0.215, "#222");
      disc(
        q * 0.535,
        -0.31,
        0.205 - 0.012 * press[i],
        i ? "#101116" : `rgb(${s.acc.map((v) => (v * 255) | 0)})`,
      );
      c.save();
      c.scale(1, -1);
      const k = mk(256, 256),
        z = k.getContext("2d");
      z.drawImage(gly, -i * 256, 0);
      const d = z.getImageData(0, 0, 256, 256);
      for (let j = 0; j < d.data.length; j += 4) {
        d.data[j + 3] = d.data[j];
        d.data[j] = d.data[j + 1] = d.data[j + 2] = i ? 255 : 0;
      }
      z.putImageData(d, 0, 0);
      c.drawImage(k, q * 0.535 - 0.17, 0.31 - 0.17, 0.34, 0.34);
      c.restore();
    });
    if (nameT > 0) {
      c.save();
      c.translate(0.58 + Q[2] * 0.6, -1.23 + hip[1] * 0.5);
      c.rotate(-Math.PI / 2);
      c.scale(1, -1);
      c.fillStyle = "#dcdde1";
      c.fillRect(-0.52, -0.2, 1.04, 0.4);
      c.drawImage(flatInk(), -0.53, -0.23, 1.06, 0.46);
      c.restore();
    }
  }
  function flatInk() {
    const k = mk(512, 224),
      z = k.getContext("2d");
    z.drawImage(sigBase, 0, 0, 512, 224);
    const d = z.getImageData(0, 0, 512, 224);
    for (let i = 0; i < d.data.length; i += 4) {
      d.data[i + 3] = d.data[i] > 90 ? 255 : d.data[i];
      d.data[i] = 20;
      d.data[i + 1] = 20;
      d.data[i + 2] = 34;
    }
    z.putImageData(d, 0, 0);
    return k;
  }
  document.addEventListener("visibilitychange", () => {
    Snd.hide(document.hidden);
  });
  addEventListener("resize", size);
  function swapCanvas() {
    const o = $("gl"),
      n = o.cloneNode();
    o.replaceWith(n);
    flat.c = null;
    return n;
  }
  function dropGL() {
    G = null;
    swapCanvas();
    size();
    if (mode === "sign") yawTo = 0;
  }
  function startGL() {
    try {
      const n = swapCanvas();
      G = makeGL(n, scr, gly, eng, sig);
      if (G)
        n.addEventListener("webglcontextlost", (e) => {
          e.preventDefault();
          dropGL();
          if ((startGL.n = (startGL.n || 0) + 1) < 4)
            setTimeout(() => {
              if (mode !== "sign") startGL();
            }, 900);
        });
    } catch (e) {
      console.warn(e.message);
      swapCanvas();
      G = null;
    }
    size();
    glyph();
  }
  /* back from the email: the same player, already signed, waiting for somebody to press play */
  /* back from the email: gold, signed, and ready to go again */
  function restore({ name }) {
    first = name.slice(0, 14);
    mode = "done";
    tr = 4;
    nameT = 1;
    Snd.setTune("song");
    Snd.seek(20);
    if (live.stage) {
      tr = 2; // the pink one, to match the page around it
      playing = true;
      Snd.start();
    }
  }
  live.redraw=signature=>rewrite({signature});
  function rewrite({ signature }) {
    if (signature.typed) typed(signature.typed);
    else {
      wipe();
      ink.strokes = signature.strokes.map((s) => s.map(([x, y]) => [x, y, 0.6]));
      for (const s of ink.strokes) s.forEach((q, i) => groove(s[Math.max(0, i - 1)], q));
    }
    fresh = [];
    dirty = true;
    inkFrame(performance.now() / 1000, 1);
  }
  function boot() {
    if (live.guest) restore(live.guest);
    engrave();
    drawScreen(0);
    size();
    refresh();
    startGL();
    if (live.guest) rewrite(live.guest);
    run();
  }
  (document.fonts && document.fonts.load
    ? Promise.race([
        Promise.all([
          document.fonts.load("800 40px GeistMonoX"),
          document.fonts.load("500 40px GeistMonoX"),
          roomReady,
        ]),
        new Promise((r) => setTimeout(r, 900)),
      ])
    : Promise.resolve()
  ).then(boot, boot);
  window.__p = {
    track,
    mode(m) {
      mode = m;
      first = first || "Ada";
      refresh();
    },
    seek: (b) => Snd.seek(b),
    Snd,
    get sig() {
      return ink;
    },
    get s() {
      return {
        mode,
        tune: Snd.tune,
        stepB,
        guest,
        tr,
        playing,
        S,
        to: to.S,
        yaw,
        fin,
        nameT,
        maxD,
        gl: !!G,
      };
    },
    turn(y) {
      yawTo = y;
      wakeUp();
    },
  };
})();
