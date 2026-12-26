(() => {
  const $ = (s) => document.querySelector(s),
    app = $("#app"),
    cv = $("canvas"),
    film = $("#film"),
    sub = $("#sub span"),
    skip = $(".skip"),
    go = $(".go");
  const still = matchMedia("(prefers-reduced-motion:reduce)").matches;
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)),
    mix = (a, b, t) => a + (b - a) * t,
    ss = (a, b, x) => {
      x = clamp((x - a) / (b - a));
      return x * x * (3 - 2 * x);
    };

  /* the script. each line owns a stretch of the take */
  const LINES = [
    [0.05, "Come in. You're early."],
    [0.17, "Last January I said outdress me or go home. A few hundred of you tried."],
    [0.37, "It's my birthday, so we go again. Friday 22 January (date might change), London."],
    [0.55, "This one's theme is Shiny Shokoto. Shokoto is Yoruba for trousers."],
    [0.71, "Wear one shiny piece. Trouser, shirt, boot. Tiny accessories don't count."],
    [0.87, "And be ready to dance, or you're not getting in."],
  ];
  /* the cut follows the song: [beat, place in the take]. the trousers drop on 16, turn round and shake on 24, and "take all my money" lands with the question on 40 */
  const BPM = 121.6,
    B0 = 0.949,
    REVEAL = 20,
    LOOP = [8, 64],
    FILM = [
      [0, 0],
      [1.2, 0.05],
      [4.4, 0.17],
      [10.2, 0.37],
      [16, 0.55],
      [24, 0.71],
      [32, 0.87],
      [40, 1],
    ];
  const lerpIn = (v, i, o) => {
      let k = 1;
      while (k < FILM.length - 1 && v > FILM[k][i]) k++;
      const a = FILM[k - 1],
        b = FILM[k];
      return a[o] + (b[o] - a[o]) * clamp((v - a[i]) / (b[i] - a[i]));
    },
    placeAt = (b) => lerpIn(b, 0, 1),
    beatAt = (p) => lerpIn(p, 1, 0);
  /* outside, before the take: the trousers try to sneak in and your tap is the bouncer's torch.
     it lasts three bars of the song through the door, counted in beats from the tap */
  const GATE = 12,
    GATE_FROM = 24,
    DOOR = 1.78,
    TALK = [
      [0, ""],
      [0.7, "Oi."],
      [2.9, "You on the list?"],
      [5.1, ""],
      [8.8, "Go on then."],
    ],
    // until then it goes round: [second, trousers x] and [second, torch x, y]. it keeps just missing them
    CREEP = [
      [0, -0.95],
      [0.8, -0.95],
      [2.2, -0.5],
      [3.6, -0.5],
      [5, -0.05],
      [6.1, -0.05],
      [6.9, -0.95],
      [9, -0.95],
    ],
    SEARCH = [
      [0, 0.9, 1.2],
      [1.2, 1.2, 1.7],
      [2.6, 0.35, 1],
      [3.5, 1.1, 1.5],
      [4.9, 1.3, 0.8],
      [5.8, 0.75, 1.1],
      [7.1, -0.1, 0.95],
      [8.1, 0.5, 1.7],
      [9, 0.9, 1.2],
    ],
    along = (K, t) => {
      let i = 1;
      while (i < K.length - 1 && t > K[i][0]) i++;
      return K[i].slice(1).map((v, n) => mix(K[i - 1][n + 1], v, ss(K[i - 1][0], K[i][0], t)));
    };
  const CUTS = [0, 0.12, 0.29, 0.46, 0.64, 0.79, 0.93, 1];

  /* camera: one move */
  const KEY = [
    // p, z, y, pitch, focal, x
    [0, -4.4, 0.95, 0.02, 2.32, 0],
    [0.16, -2.5, 1.08, 0.0, 1.85, 0],
    [0.3, 0.35, 1.42, -0.02, 1.5, 0.04],
    [0.6, 6.6, 1.5, 0.03, 1.5, 0.0],
    [0.78, 8.5, 1.4, 0.1, 1.45, -0.06],
    [1, 9.5, 1.25, 0.135, 1.4, -0.12],
  ];
  function cam(p) {
    let i = 0;
    while (i < KEY.length - 2 && p > KEY[i + 1][0]) i++;
    const a = KEY[i],
      b = KEY[i + 1],
      h = b[0] - a[0],
      t = clamp((p - a[0]) / h),
      z = KEY[Math.max(0, i - 1)],
      w = KEY[Math.min(KEY.length - 1, i + 2)];
    return a.map((v, k) => {
      // monotone-ish hermite so the dolly never stops between marks
      const s = (b[k] - v) / h,
        m0 = i
          ? s * (v - z[k]) > 0
            ? (2 * s * ((v - z[k]) / (a[0] - z[0]))) / (s + (v - z[k]) / (a[0] - z[0]))
            : 0
          : s,
        m1 =
          i < KEY.length - 2
            ? s * (w[k] - b[k]) > 0
              ? (2 * s * ((w[k] - b[k]) / (w[0] - b[0]))) / (s + (w[k] - b[k]) / (w[0] - b[0]))
              : 0
            : 0;
      const t2 = t * t,
        t3 = t2 * t;
      return (
        (2 * t3 - 3 * t2 + 1) * v +
        (t3 - 2 * t2 + t) * h * m0 +
        (3 * t2 - 2 * t3) * b[k] +
        (t3 - t2) * h * m1
      );
    });
  }

  const S = {
    sg: 0,
    torch: 0,
    tx: 0,
    ty: 5,
    w1: 0,
    w2: 0,
    alt: 0,
    state: "film",
    p: 0,
    tp: 0,
    vel: 0,
    hold: false,
    at: 0,
    bt: 0,
    auto: null,
    spin: 0.5,
    yaw: -0.35,
    sv: 0.22,
    dance: 0,
    danceT: 0,
    alive: 0,
    aim: 0,
    pw: 1,
    flare: 0,
    t0: 0,
    /* c: beats since the tap, or -1. x, z: the trousers. drop: how far above the wire they are */
    gate: {
      on: !still,
      c: -1,
      t: 0,
      x: -0.95,
      z: -0.85,
      yaw: Math.PI / 2,
      step: 0,
      lx: 0.9,
      ly: 1.2,
      lit: 0,
      door: 0,
      drop: 0,
      past: false,
    },
  };
  let rect = null,
    want = null,
    W = 0,
    H = 0;

  /* ---------- picture ---------- */
  let gl,
    U = {},
    scale = 0,
    dirty = true,
    frame = 0;
  function initGL() {
    gl = cv.getContext("webgl", {
      antialias: false,
      alpha: false,
      powerPreference: "high-performance",
    });
    if (!gl) throw 0;
    const mk = (t, s) => {
      const o = gl.createShader(t);
      gl.shaderSource(o, s);
      gl.compileShader(o);
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(o));
      return o;
    };
    const g = gl.createProgram();
    gl.attachShader(
      g,
      mk(gl.VERTEX_SHADER, "attribute vec2 a;void main(){gl_Position=vec4(a,0,1);}"),
    );
    gl.attachShader(g, mk(gl.FRAGMENT_SHADER, $("#fs").textContent));
    gl.linkProgram(g);
    if (!gl.getProgramParameter(g, gl.LINK_STATUS)) throw Error("link");
    gl.useProgram(g);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(g, "a");
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    for (const k of "R T F O SP YW RL AL AIM PW FL GR PIT YAW C W Z SG BT WR PT KB TP J FT MT MO DR".split(
      " ",
    ))
      U[k] = gl.getUniformLocation(g, k);
    paintWall();
    document.fonts &&
      document.fonts
        .load("800 100px GeistMonoX")
        .then(() => {
          paintWall();
          dirty = true;
        })
        .catch(() => {});
    gl.uniform1i(U.W, 0);
    gl.uniform1i(U.Z, 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, v] of [
      ["MIN_FILTER", "LINEAR"],
      ["MAG_FILTER", "LINEAR"],
      ["WRAP_S", "CLAMP_TO_EDGE"],
      ["WRAP_T", "CLAMP_TO_EDGE"],
    ])
      gl.texParameteri(gl.TEXTURE_2D, gl["TEXTURE_" + k], gl[v]);
    gl.enable(gl.SCISSOR_TEST);
  }
  function paintWall() {
    // the title is painted on the back wall
    const c = document.createElement("canvas");
    c.width = c.height = 1024;
    const x = c.getContext("2d");
    x.fillStyle = "#000";
    x.fillRect(0, 0, 1024, 1024);
    x.fillStyle = "#fff";
    x.textAlign = "center";
    x.textBaseline = "alphabetic";
    x.font = "800 250px GeistMonoX,monospace";
    try {
      x.letterSpacing = "-18px";
    } catch (e) {}
    if (live.stage) x.fillRect = x.fillText = () => {}; // the words are on the page around it
    x.save();
    x.translate(503, 232);
    x.scale(1.0, 1.0);
    x.fillStyle = "#f00";
    x.fillText("shiny", 0, 0);
    x.restore();
    x.save();
    x.translate(503, 440);
    x.scale(1.0, 1.0);
    x.globalCompositeOperation = "lighter";
    x.fillStyle = "#0f0";
    x.fillText("shokoto", 0, 0);
    x.restore();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  function flat() {
    app.classList.add("flat");
    S.gate.on = false;
    gl = null;
    setTimeout(() => {
      brush = null;
      ink.id = "ink";
      $("#flat").append(ink);
      redraw();
    }, 0);
  }
  try {
    if (/[?&]nogl/.test(location.search)) throw 0;
    initGL();
  } catch (e) {
    if (e) console.warn(e.message || e);
    flat();
  }
  cv.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    flat();
  });

  /* ---------- the pen: a torch in a long exposure ---------- */
  const ink = document.createElement("canvas");
  ink.width = 1024;
  ink.height = 512;
  const ix = ink.getContext("2d");
  let strokes = [],
    typed = "",
    inkDirty = true,
    cur = null,
    brush = null; // strokes: [[x,y,ms],...] with x and y in 0..1 of the wall
  function tip() {
    // red = the hot line, green = its glow. Without WebGL it's drawn plain white
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const x = c.getContext("2d"),
      d = x.createImageData(128, 128);
    for (let i = 0; i < 16384; i++) {
      const a = ((i % 128) - 63.5) / 64,
        b = ((i >> 7) - 63.5) / 64,
        q = Math.sqrt(a * a + b * b),
        core = clamp(1 - ss(0.085, 0.17, q)),
        halo = Math.pow(clamp(1 - q), 2.2) * 0.8;
      if (gl) d.data.set([core * 255, halo * 255, 0, 255], i * 4);
      else {
        const v = Math.max(core, halo * 0.35) * 255;
        d.data.set([v, v, v, 255], i * 4);
      }
    }
    x.putImageData(d, 0, 0);
    return c;
  }
  function dab(x, y, w) {
    const r = 62 * w;
    ix.drawImage(brush, x * 1024 - r, y * 512 - r, r * 2, r * 2);
  }
  function clean() {
    ix.globalCompositeOperation = "source-over";
    ix.fillStyle = "#000";
    ix.fillRect(0, 0, 1024, 512);
    ix.globalCompositeOperation = "lighten";
    brush = brush || tip();
    if (gl) {
      ix.strokeStyle = ix.fillStyle = "#00f";
      ix.lineWidth = 3;
      ix.beginPath();
      ix.moveTo(292, 385);
      ix.lineTo(732, 385);
      ix.moveTo(294, 354);
      ix.lineTo(310, 372);
      ix.moveTo(310, 354);
      ix.lineTo(294, 372);
      ix.stroke();
    }
    inkDirty = true;
  }
  /* one stroke as a run of dabs: slow is fat and bright, fast is thin */
  function run(st, from = 0) {
    const n = st.length;
    if (!st.w) st.w = 1;
    if (n == 1) {
      dab(st[0][0], st[0][1], 1.25);
      return;
    }
    for (let i = Math.max(1, from); i < n; i++) {
      const a = st[Math.max(0, i - 2)],
        b = st[i - 1],
        c = st[i],
        m0 = i > 1 ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : b,
        m1 = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
      const L = Math.hypot((c[0] - b[0]) * 1024, (c[1] - b[1]) * 512),
        v = L / Math.max(4, c[2] - b[2]),
        w = clamp(1.22 - v * 0.34, 0.58, 1.22),
        w0 = st.w;
      st.w += (w - st.w) * Math.min(1, L / 50 + 0.08);
      const k = Math.max(1, Math.ceil(L / 2.5));
      for (let j = 1; j <= k; j++) {
        const t = j / k,
          u = 1 - t;
        dab(
          u * u * m0[0] + 2 * u * t * b[0] + t * t * m1[0],
          u * u * m0[1] + 2 * u * t * b[1] + t * t * m1[1],
          mix(w0, st.w, t),
        );
      }
    }
    inkDirty = true;
  }
  function redraw() {
    clean();
    if (typed) {
      let z = 190;
      ix.font = `500 ${z}px GeistMonoX,monospace`;
      try {
        ix.letterSpacing = "0px";
      } catch (e) {}
      const w = ix.measureText(typed).width;
      z *= Math.min(1, 440 / w);
      ix.font = `500 ${z}px GeistMonoX,monospace`;
      ix.textAlign = "center";
      ix.textBaseline = "alphabetic";
      if (gl) {
        ix.shadowColor = "#0f0";
        ix.shadowBlur = 26;
        ix.fillStyle = "#0a0";
        ix.fillText(typed, 512, 365);
        ix.fillText(typed, 512, 365);
        ix.shadowBlur = 0;
        ix.fillStyle = "#f00";
      } else ix.fillStyle = "#fff";
      ix.fillText(typed, 512, 365);
    } else
      strokes.forEach((q) => {
        q.w = 1;
        run(q);
      });
  }
  clean();
  /* on the last frame the signature sits where "shiny" was: [centre x, centre y, scale] */
  function fitInk() {
    const d = ix.getImageData(0, 0, 1024, 512).data;
    let a = 1024,
      b = 512,
      c = 0,
      e = 0;
    for (let y = 0; y < 512; y += 2)
      for (let x = 0; x < 1024; x += 2)
        if (d[(y * 1024 + x) * 4] > 90) {
          if (x < a) a = x;
          if (x > c) c = x;
          if (y < b) b = y;
          if (y > e) e = y;
        }
    if (c < a) return [0.5, 0.5, 1];
    const w = ((c - a) / 1024) * 9.6 + 0.1,
      h = ((e - b) / 512) * 4.8 + 0.1;
    return [(a + c) / 2048, (b + e) / 1024, Math.min(1.4, 5.6 / w, 2 / h)];
  }
  /* where on the wall is the finger? undo the camera */
  function wall(cx, cy) {
    const v = S.view,
      b = app.getBoundingClientRect();
    cx -= b.left;
    cy -= b.top;
    const [x, y, w, h] = rect;
    if (!gl || !v) {
      return [clamp(cx / Math.min(W, 620)), clamp((cy - H * 0.14) / (Math.min(W, 620) / 2))];
    }
    let X = ((cx - x) * 2 - w) / h,
      Y = (h - (cy - y) * 2) / h,
      Q = v.F,
      c = Math.cos(v.P),
      n = -Math.sin(v.P);
    [Y, Q] = [c * Y + n * Q, -n * Y + c * Q];
    c = Math.cos(v.Y);
    n = Math.sin(v.Y);
    [X, Q] = [c * X + n * Q, -n * X + c * Q];
    const k = (20 - v.C[2]) / Q;
    return [clamp((v.C[0] + X * k + 4.8) / 9.6), clamp(1 - (v.C[1] + Y * k - 3.5) / 4.8)];
  }
  const aimTorch = (q) => {
    S.tx = q[0] * 9.6 - 4.8;
    S.ty = 3.5 + (1 - q[1]) * 4.8;
  };
  app.addEventListener("pointerdown", (e) => {
    if (S.state != "sign" || e.button || cur || e.target.closest("button,input,.cr")) return;
    e.preventDefault();
    wake();
    if (typed) {
      typed = "";
      $("#ty").value = "";
      clean();
    }
    try {
      app.setPointerCapture(e.pointerId);
    } catch (_) {}
    cur = [];
    cur.id = e.pointerId;
    const q = wall(e.clientX, e.clientY);
    cur.push([q[0], q[1], e.timeStamp]);
    strokes.push(cur);
    run(cur);
    aimTorch(q);
    inkDirty = true;
    $("#ei").textContent = "";
  });
  app.addEventListener("pointermove", (e) => {
    if (!cur || e.pointerId != cur.id) return;
    const n = cur.length;
    for (const c of e.getCoalescedEvents && e.getCoalescedEvents().length
      ? e.getCoalescedEvents()
      : [e]) {
      const q = wall(c.clientX, c.clientY),
        l = cur[cur.length - 1];
      if (Math.hypot((q[0] - l[0]) * 2, q[1] - l[1]) < 0.006) continue;
      cur.push([+q[0].toFixed(4), +q[1].toFixed(4), c.timeStamp]);
      aimTorch(q);
    }
    if (cur.length > n) {
      run(cur, n);
      S.zip = 1;
    }
  });
  const lift = (e) => {
    if (cur && e.pointerId == cur.id) cur = null;
  };
  app.addEventListener("pointerup", lift);
  app.addEventListener("pointercancel", lift);

  /* ---------- the track ---------- heard through a door, then not */
  const A = { muted: false, lvl: 0, cut: 240 };
  function wake() {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return;
    if (!A.c) {
      A.c = new C();
      live.keepAwake(A.c, () => S.hold || S.auto != null || S.state != "film");
      A.f = A.c.createBiquadFilter();
      A.f.type = "lowpass";
      A.f.frequency.value = 240;
      A.g = A.c.createGain();
      A.g.gain.value = 0;
      A.f.connect(A.g);
      A.g.connect(A.c.destination);
      live
        .song()
        .then((bytes) => A.c.decodeAudioData(bytes))
        .then(
          (x) => {
            A.b = x;
            A.drop != null
              ? play(Math.max(0, A.drop - performance.now() / 1000))
              : film_() && start();
          },
          () => {},
        );
    }
    if (A.c.state != "running") A.c.resume().catch(() => {});
    $(".mute").hidden = false;
  }
  /* the whole track, then round again from the first "oh baby". the reveal comes in just before the shake */
  function play(wait, from = REVEAL, over = false) {
    if (!A.b) return;
    const at = A.c.currentTime + wait;
    try {
      A.s && A.s.stop(over ? at : 0); // `over`: the old one plays right up to the new one
    } catch (e) {}
    const s = (A.s = A.c.createBufferSource()),
      q = 60 / BPM;
    s.buffer = A.b;
    s.loop = true;
    s.loopStart = B0 + LOOP[0] * q;
    s.loopEnd = B0 + LOOP[1] * q;
    s.connect(A.f);
    A.from = from;
    s.start(at, B0 + A.from * q);
    A.t0 = at;
    A.live = true;
  }
  /* outside, the song is already going. it goes back to the top when they're let in */
  function start() {
    const g = S.gate,
      out = waiting();
    play(0, out ? GATE_FROM + g.c : 0);
    g.song = out ? A.t0 - (g.c * 60) / BPM : null;
  }
  /* beat of the song, not of the clock: it goes round with the loop */
  const beat = () => {
    const b =
      A.live && (A.c.state == "running" || S.state != "done")
        ? ((A.c.currentTime - (A.c.outputLatency || 0) - A.t0) * BPM) / 60 + A.from
        : S.state == "done"
          ? ((performance.now() / 1000 - (S.yesAt || 0) - 1.1) * BPM) / 60 + REVEAL
          : S.bt;
    return b < LOOP[1] ? b : LOOP[0] + ((b - LOOP[0]) % (LOOP[1] - LOOP[0]));
  };
  /* underwater at the door, clearer with every step down the corridor, a jump when the trousers drop. all the way open only at the reveal */
  const EQ = [
    [0, 230],
    [0.1, 260],
    [0.2, 480],
    [0.37, 950],
    [0.54, 1700],
    [0.565, 4200],
    [0.75, 7000],
    [1, 9500],
  ];
  function mixer(dt, moving) {
    if (!A.c) return;
    let v = 0,
      cut = 240;
    const st = S.state;
    const c = EQ.findIndex((e) => S.p <= e[0]),
      k = c < 1 ? 0 : (S.p - EQ[c - 1][0]) / (EQ[c][0] - EQ[c - 1][0]),
      open = c < 1 ? EQ[0][1] : EQ[c - 1][1] * Math.pow(EQ[c][1] / EQ[c - 1][1], k);
    A.f.Q.value = mix(4, 0.5, ss(300, 5000, A.cut));
    if (st == "film") {
      v = S.hold || S.auto != null ? mix(0.95, 0.8, ss(0.1, 0.6, S.p)) : 0;
      cut = open;
      if (S.gate.door) cut = Math.max(cut, mix(230, 480, S.gate.door / DOOR));
      v *= mix(0.76, 1, ss(300, 5000, A.cut)); // the underwater filter boosts the bass: leave it room
    } else if (st == "ask") {
      v = 0.5;
      cut = 3600;
    } else if (st == "reply") {
      v = 0.26;
      cut = 620;
    } else if (st == "sign") {
      S.zip = Math.max(0, (S.zip || 0) - dt * 3);
      v = cur ? 0.5 : 0.26;
      cut = cur ? 420 + 1500 * S.zip : 420;
    } else if (st == "done") {
      const e = performance.now() / 1000 - S.yesAt;
      v = e > 1 ? 0.85 : 0;
      cut = e > 1 ? 19000 : 240;
    }
    const q =
      st == "done"
        ? 1 - Math.exp(-dt * 40)
        : 1 - Math.exp(-dt * (v > A.lvl ? 7 : st == "film" && !S.hold ? 16 : 3));
    A.lvl += (v - A.lvl) * q;
    A.cut *= Math.pow(cut / A.cut, q);
    if (st == "film" && !v && A.lvl < 0.01 && A.c.state == "running" && A.live) A.c.suspend();
    A.g.gain.value = A.muted ? 0 : A.lvl;
    A.f.frequency.value = A.cut;
  }
  $(".mute").onclick = (e) => {
    A.muted = !A.muted;
    e.currentTarget.setAttribute("aria-pressed", A.muted);
    e.currentTarget.setAttribute("aria-label", A.muted ? "Unmute" : "Mute");
    if (!A.muted) wake();
  };
  document.addEventListener("visibilitychange", () => {
    if (A.c)
      document.hidden
        ? A.c.suspend()
        : (S.hold || S.state != "film") && A.c.resume().catch(() => {});
    if (document.hidden && S.state == "film") pause();
  });

  /* ---------- the dance ---------- */

  const L3 = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
  const REST = () => ({
    hip: [0, 1.6, 0],
    roll: 0,
    pitch: 0,
    turn: 0,
    kL: [-0.325, 0.78, 0],
    aL: [-0.45, 0, 0],
    kR: [0.325, 0.78, 0],
    aR: [0.45, 0, 0],
  });
  /* one frame outside the door */
  function sneak(dt) {
    const g = S.gate;
    if (S.p > 0.27) g.door = 0; // the film's own door is open by now
    if (!g.on) return;
    if (S.state != "film") return shoo();
    const x0 = g.x,
      z0 = g.z;
    let yaw = g.yaw;
    if (g.bolt) {
      // somebody scrolled or skipped: they leg it and the torch goes out
      g.bolt += dt;
      g.x -= dt * 5;
      yaw = -Math.PI / 2;
      g.lit = Math.max(0, g.lit - dt * 5);
      if (g.bolt > 0.5) return shoo();
    } else if (g.c < 0) {
      g.t = (g.t + dt) % 9;
      [g.x] = along(CREEP, g.t);
      const [x, y] = along(SEARCH, g.t);
      g.lx = x;
      g.ly = y + 0.05 * Math.sin(S.t0 * 2.3);
      g.lit += (1 - g.lit) * (1 - Math.exp(-dt * 4));
      if (Math.abs(g.x - x0) > 1e-4) yaw = g.x > x0 ? Math.PI / 2 : -Math.PI / 2;
    } else {
      if (S.hold) {
        g.c += (dt * BPM) / 60;
        if (g.song != null && A.c.state == "running") {
          const real = ((A.c.currentTime - (A.c.outputLatency || 0) - g.song) * BPM) / 60;
          g.c += clamp(real - g.c, -0.5, 0.5) * (1 - Math.exp(-dt * 6));
          const left = GATE - ((A.c.currentTime - g.song) * BPM) / 60;
          if (left < 0.6) {
            play(Math.max(0, (left * 60) / BPM), 0, true);
            g.song = null;
          }
        }
      }
      const c = g.c,
        k = ss(0, 0.55, c);
      if (g.x0 == null) [g.x0, g.lx0, g.ly0] = [g.x, g.lx, g.ly];
      g.x =
        mix(mix(g.x0, Math.max(g.x0, -0.5), ss(3.2, 4.8, c)), 0.12, ss(9.1, 10.4, c)) + 3 * ss(13, 14.4, c);
      g.z = -0.85 + 11.6 * clamp((c - 10.6) / 3.6) ** 1.25;
      g.lx = mix(g.lx0, c < 1 ? g.x0 : g.x, k);
      g.ly = mix(g.ly0, 0.78, k) + 0.7 * ss(10.6, 12, c);
      g.lit = 1 - ss(10.8, 12.6, c);
      g.door = Math.max(g.door, DOOR * ss(10, 11.4, c));
      yaw =
        c < 3.4
          ? g.yaw
          : c < 9
            ? 0
            : c < 10.2
              ? Math.PI / 2
              : c < 13
                ? Math.PI
                : Math.PI / 2;
      // in, and back up on the wire as if nothing happened
      g.drop = 4 * (1 - ss(14.6, 16.2, c)) + 0.22 * Math.sin(clamp((c - 16.2) / 1.2) * Math.PI);
      if (c > 17.4) return shoo();
    }
    g.yaw += (yaw - g.yaw) * (1 - Math.exp(-dt * 11));
    g.step += Math.hypot(g.x - x0, g.z - z0) * (g.c > 9 || g.bolt ? 5.2 : 12);
  }
  /* they're gone, and the film is on its own */
  function shoo() {
    const g = S.gate;
    g.on = false;
    g.drop = 0;
    dirty = true;
  }
  const outside = () => S.gate.on && S.gate.c < 14.5;
  function sneakPose() {
    const g = S.gate,
      q = REST(),
      run = g.c > 9 || g.bolt,
      dance = ss(4.8, 5.2, g.c) * (1 - ss(8.8, 9.1, g.c)),
      walk = g.c < 0 || g.bolt ? 1 : Math.max(1 - ss(3.4, 4.2, g.c), ss(9.1, 9.4, g.c));
    if (dance > 0) {
      const d = shokotoDance(g.c + 4),
        m = (v, x = 0) => [v[0] * 1.28 + x, (v[1] + 0.88) * 1.28, -v[2] * 1.28],
        o = {
          hip: m(d.hip),
          kL: m(d.kL, -0.05),
          aL: m(d.aL, -0.1),
          kR: m(d.kR, 0.05),
          aR: m(d.aR, 0.1),
        };
      for (const k in o) q[k] = L3(q[k], o[k], dance);
      q.roll = d.roll * dance;
      q.pitch = d.pitch * dance;
    }
    if (walk > 0) {
      const wide = run ? 0.75 : 0.42,
        high = run ? 0.75 : 0.5;
      for (const [k, s, o] of [
        ["L", -1, 0],
        ["R", 1, Math.PI],
      ]) {
        const z = -wide * Math.sin(g.step + o),
          y = high * Math.max(0, Math.cos(g.step + o)),
          a = q["a" + k],
          n = q["k" + k];
        q["a" + k] = L3(a, [s * 0.24, y, z], walk);
        q["k" + k] = L3(n, [s * 0.23, 0.78 + y * 0.55, z * 0.5 - 0.3 - 0.35 * y], walk);
      }
      q.hip[1] -= 0.1 * walk;
      q.pitch += 0.12 * walk;
    }
    return joints(q, g.yaw, 0.04);
  }
  function pose() {
    if (outside()) return sneakPose();
    let q = REST();
    const b = beat();
    if (S.w1 > 0.001) {
      const d = shokotoDance(b),
        k = d.shake;
      d.pitch *= 1.1;
      const g = 1 - 0.8 * k,
        m = (v, x = 0) => [v[0] * 1.28 + x, (v[1] + 0.88) * 1.28, -v[2] * 1.28];
      const o = {
        hip: m(d.hip),
        kL: m(d.kL, -0.05 * g),
        aL: m(d.aL, -0.1 * g),
        kR: m(d.kR, 0.05 * g),
        aR: m(d.aR, 0.1 * g),
      };
      for (const k in o) q[k] = L3(q[k], o[k], S.w1);
      q.roll = d.roll * S.w1;
      q.pitch = d.pitch * S.w1;
      q.turn = d.turn * S.w1;
    }
    if (S.w2 > 0.001) {
      const o = REST(),
        z = S.state == "done" ? b : S.t0 * 2,
        h = Math.sin(Math.PI * z);
      o.hip[0] = -0.1 * h;
      o.roll = 0.1 * h;
      o.hip[1] -= 0.05 * Math.abs(Math.cos(Math.PI * z)); // knees up, one side then the other
      for (const [k, s] of [
        ["L", -1],
        ["R", 1],
      ]) {
        const u = Math.max(0, h * s);
        o["k" + k][0] += s * 0.2 * u;
        o["k" + k][1] += 0.24 * u;
        o["k" + k][2] -= 0.5 * u;
        o["a" + k][0] -= s * 0.1 * u;
        o["a" + k][1] += 0.42 * u;
        o["a" + k][2] -= 0.16 * u;
      }
      for (const k of ["hip", "kL", "aL", "kR", "aR"]) q[k] = L3(q[k], o[k], S.w2);
      q.roll = mix(q.roll, o.roll, S.w2);
      q.pitch *= 1 - S.w2;
      q.turn = mix(q.turn, Math.round(q.turn / 6.2832) * 6.2832, S.w2);
    }
    const yaw =
        q.turn +
        (1 - 0.8 * S.w1) *
          (still
            ? -0.25 + 0.15 * Math.sin(S.t0 * 0.42)
            : -0.12 + 0.5 * Math.sin(S.t0 * 0.42 - 0.6));
    return joints(q, yaw, mix(0.24, 0.05, S.w1) + S.gate.drop);
  }
  function joints(q, yaw, lift) {
    const c = Math.cos(yaw),
      n = Math.sin(yaw),
      cr = Math.cos(q.roll),
      sr = Math.sin(q.roll);
    const sock = (s) => [
        q.hip[0] + s * 0.2 * cr - 0.05 * sr,
        q.hip[1] - s * 0.2 * sr - 0.05 * cr,
        q.hip[2],
      ],
      W3 = (v) => [c * v[0] - n * v[2], v[1] + lift, 14.6 + n * v[0] + c * v[2]];
    return {
      yaw,
      roll: q.roll,
      pitch: q.pitch,
      j: [q.hip, sock(-1), q.kL, q.aL, sock(1), q.kR, q.aR].flatMap(W3),
    };
  }

  let quality = 1;
  function size() {
    W = app.clientWidth;
    H = app.clientHeight;
    const d = Math.min(devicePixelRatio || 1, 1.75),
      cap = Math.sqrt(8e5 / (W * H));
    scale = Math.max(0.5, Math.min(d, cap) * quality);
    if (gl) {
      cv.width = Math.round(W * scale);
      cv.height = Math.round(H * scale);
    }
    aim();
    dirty = true;
  }
  /* the frame: whatever the words don't need, the picture gets */
  function aim() {
    const wide = W >= 800,
      st = S.state,
      top = W < 800 && H <= 600 ? 44 : 64,
      safe = $(".mark").offsetTop;
    if (st == "done") want = [0, 0, W, H];
    else if (wide && st != "film") want = [0, 0, W * 0.58, H];
    else {
      const pan = st == "film" ? film : $("#" + st);
      const h = pan.offsetHeight;
      const t = top + safe;
      want = [0, t, W, Math.max(60, H - h - t)];
    }
    if (!rect || still) rect = want.slice();
  }
  new ResizeObserver(() => {
    size();
  }).observe(app);
  document.querySelectorAll(".panel").forEach((e) =>
    new ResizeObserver(() => {
      aim();
      dirty = true;
    }).observe(e),
  );

  function draw() {
    const k = cam(S.p),
      t = S.t0,
      sg = S.sg,
      sw = (still ? 0.6 : 1) * (1 - sg),
      J = pose();
    if (inkDirty) {
      inkDirty = false;
      gl.activeTexture(gl.TEXTURE1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, ink);
    }
    const doorA = Math.max(ss(0.045, 0.27, S.p) * DOOR, S.gate.door),
      g = S.gate;
    const [x, y, w, h] = rect.map((v) => v * scale),
      yb = cv.height - y - h;
    gl.viewport(0, 0, cv.width, cv.height);
    gl.scissor(0, 0, cv.width, cv.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.scissor(Math.round(x), Math.round(yb), Math.ceil(w), Math.ceil(h));
    const done = S.state == "done" ? S.open : 0,
      ar = w / h;
    gl.uniform4f(U.R, x, yb, w, h);
    gl.uniform1f(U.T, t);
    const v = (S.view = {
      F: mix(k[4] * mix(1, ar < 0.6 ? 0.86 : 1, done), 3, sg),
      C: [
        k[5] * (1 - sg) + sw * 0.02 * Math.sin(t * 0.7),
        k[2] + sw * 0.012 * Math.sin(t * 0.93 + 1),
        k[1],
      ],
      P: mix(k[3] - done * (ar < 0.6 ? 0.13 : 0.11), -0.36, sg) + sw * 0.0025 * Math.sin(t * 0.61),
      Y: sw * 0.004 * Math.sin(t * 0.47) + k[5] * 0.06 * (1 - sg),
    });
    /* gbossa: the lights suck down as they sink, then the kick knocks the camera back */
    const gb = beat(),
      hit =
        S.state == "done" && !still && S.w1 > 0.9 && gb >= 55.97 && gb < 59
          ? Math.exp(-2.6 * (gb - 55.97))
          : 0,
      hush = S.state == "done" && !still ? ss(54.5, 55.4, gb) * (gb < 55.97 ? 1 : 0) * S.w1 : 0;
    v.F *= 1 - 0.07 * hit + 0.03 * hush;
    v.C[1] += 0.1 * hit * Math.sin((gb - 55.97) * 22);
    v.P += 0.012 * hit * Math.sin((gb - 55.97) * 27);
    if (live.stage) {
      // The room fills the page. They dance in the top of it, above the words.
      v.F *= 1.22;
      v.P += 0.29;
    }
    gl.uniform1f(U.F, v.F);
    gl.uniform3f(U.C, ...v.C);
    gl.uniform1f(U.PIT, v.P);
    gl.uniform1f(U.YAW, v.Y);
    gl.uniform1f(U.SG, sg);
    const fit = S.state == "done" && (still || S.alive > 0) ? S.fit : null;
    fit ? gl.uniform4f(U.FT, ...fit, 1) : gl.uniform4f(U.FT, 0, 0, 1, 0);
    gl.uniform3f(U.TP, S.tx, S.ty, S.torch);
    gl.uniform4f(U.MT, g.lx, g.ly, g.lit, outside() ? 1 : 0);
    gl.uniform3f(U.MO, g.x, 0, g.z);
    gl.uniform1f(U.DR, outside() ? 0 : g.drop);
    gl.uniform3fv(U.J, J.j);
    gl.uniform1f(U.RL, J.roll);
    gl.uniform1f(U.PT, J.pitch);
    gl.uniform1f(
      U.BT,
      still
        ? 1
        : (0.8 + 0.55 * Math.pow(1 - (((gb % 1) + 1) % 1), 2) * S.w1) * (1 - 0.7 * hush) +
            1.3 * hit,
    );
    gl.uniform1f(
      U.KB,
      !still && S.state == "film" && S.hold && A.live ? Math.pow(1 - (((gb % 1) + 1) % 1), 2.5) : 0,
    );
    gl.uniform1f(U.WR, S.state == "done" ? 1 - S.w1 : Math.max(0, 1 - S.w1 * 1.6));
    gl.uniform1f(U.O, doorA);
    gl.uniform1f(U.SP, S.spin % 6.28318);
    gl.uniform1f(U.YW, J.yaw);
    gl.uniform1f(U.AL, S.alive);
    gl.uniform1f(U.AIM, S.aim);
    gl.uniform1f(U.PW, S.pw);
    gl.uniform1f(U.FL, S.flare);
    gl.uniform1f(U.GR, still ? 1 : frame % 97);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    clipFrame();
    live.drawn();
    if (frame < 3) {
      if (gl.isContextLost() || gl.getError()) return flat();
      cv.classList.remove("wait");
    }
  }

  /* ---------- the take ---------- */
  const _ = 0;
  let last = 0,
    acc = 0,
    slow = 0,
    seen = 0,
    line = null;
  let raf = 0,
    tmr = 0;
  function next() {
    const go = () => {
      cancelAnimationFrame(raf);
      clearTimeout(tmr);
      tick(performance.now());
    };
    raf = requestAnimationFrame(go);
    tmr = setTimeout(go, 120);
  } // some viewers never deliver a frame
  function tick(now) {
    next();
    if (live.stage && (!frame || live.holding())) {
      S.yesAt = now / 1000 - STAGE_FROM;
      if (frame) return void (last = now);
    }
    const raw = Math.max(0, (now - last) / 1000);
    last = now;
    const dt = Math.min(raw, 0.15);
    S.t0 += still ? dt * 0.22 : dt;
    // move
    if (S.state == "film" || S.state == "ask") {
      if (S.hold || S.state == "ask") S.bt += (dt * BPM) / 60;
      if (S.auto != null) {
        const d = S.auto - S.tp;
        S.tp += Math.sign(d) * Math.min(Math.abs(d), dt * S.rate);
        if (Math.abs(S.auto - S.tp) < 1e-4) S.auto = null;
      }
      if (S.hold) {
        S.vel += (1 - S.vel) * (1 - Math.exp(-dt * 3.5));
        if (!waiting()) S.at += ((dt * BPM) / 60) * S.vel;
        S.tp = placeAt(S.at);
      } else {
        S.vel = 0;
        S.at = beatAt(S.tp);
      }
    } else if (S.auto != null) {
      const d = S.auto - S.tp;
      S.tp += Math.sign(d) * Math.min(Math.abs(d), dt * S.rate);
    }
    sneak(dt);
    const op = S.p;
    S.p = still ? S.tp : S.p + (S.tp - S.p) * (1 - Math.exp(-dt * 6));
    if (Math.abs(S.tp - S.p) < 2e-4) S.p = S.tp;
    const moving = op != S.p;
    if (moving || S.gate.on) words();
    // frame
    let reframing = false;
    for (let i = 0; i < 4; i++) {
      const d = want[i] - rect[i];
      if (Math.abs(d) > 0.4) {
        rect[i] += d * (1 - Math.exp(-dt * (S.state == "done" ? 3 : 7)));
        reframing = true;
      } else rect[i] = want[i];
    }
    // room
    const e = now / 1000 - (S.yesAt || 0);
    if (S.state == "done") {
      S.w2 += ((now < S.alt && !still ? 1 : 0) - S.w2) * (1 - Math.exp(-dt * 9));
      if (still) {
        S.alive = 1;
        S.open = 1;
        S.sv = 0;
        S.aim = 0;
      } else {
        S.aim = ss(0.1, 0.85, e) * (1 - ss(1.25, 2.3, e));
        S.flare = Math.pow(ss(0.55, 0.98, e), 3) * (1 - ss(1.05, 2.0, e)) * 0.62;
        S.alive = ss(1.0, 1.2, e);
        S.open = ss(0.8, 1.8, e);
        S.w1 += ((e > 1.02 ? 1 : 0) - S.w1) * (1 - Math.exp(-dt * (e > 1.02 ? 5 : 9)));
        S.sv += (0.85 - S.sv) * dt * 1.2;
      }
    } else {
      const on = !still && S.state != "no" && S.p > 0.545 ? 1 : 0;
      S.w1 += (on - S.w1) * (1 - Math.exp(-dt * (on ? 5 : 6)));
      if (S.w1 < 0.004) S.w1 = 0;
      const kick = now < S.danceT && !still ? 1 : 0;
      S.w2 += (kick - S.w2) * (1 - Math.exp(-dt * 6));
      if (S.w2 < 0.004) S.w2 = 0;
      S.sv += (0.22 - S.sv) * dt * 1.6;
      S.alive += (0 - S.alive) * dt * 4;
    }
    const sgT = S.state == "sign" ? 1 : 0,
      g0 = S.sg;
    S.sg = still ? sgT : S.sg + (sgT - S.sg) * (1 - Math.exp(-dt * 4.5));
    if (Math.abs(sgT - S.sg) < 0.0008) S.sg = sgT;
    if (g0 != S.sg) dirty = true;
    const tt = cur ? 1 : S.sweep || 0;
    S.torch += (tt - S.torch) * (1 - Math.exp(-dt * (tt ? 16 : 5)));
    if (S.torch < 0.004) S.torch = 0;
    else dirty = true;
    if (inkDirty) dirty = true;
    mixer(dt, moving);
    S.spin += still ? 0.02 * dt : S.sv * dt;
    if (!gl) {
      app.style.setProperty("--p", S.p);
      app.classList.toggle("alive", S.state == "done");
      app.classList.toggle("signing", S.state == "sign");
      return;
    }
    // Keep audio in sync, but leave the GPU free for drawing a new signature.
    if (live.editing && frame > 0 && !reframing) return;
    // full rate while the camera moves, film rate while it rests
    acc += raw;
    const busy =
      moving ||
      reframing ||
      (S.gate.on && (S.hold || S.gate.bolt)) ||
      (S.w1 > 0 && S.state != "sign" && (S.hold || S.state == "ask")) ||
      S.state == "done" ||
      S.w2 > 0 ||
      S.torch > 0 ||
      S.sg != (S.state == "sign" ? 1 : 0);
    if (busy || dirty || acc > (still ? 1 / 12 : 1 / 25)) {
      if (now > 1500 && busy && !S.lock) {
        seen++;
        if (raw > 0.024) slow++;
        if (seen >= 40) {
          if (slow > 22 && quality > 0.55) {
            quality *= 0.82;
            size();
          }
          seen = slow = 0;
        }
      }
      acc = 0;
      dirty = false;
      frame++;
      draw();
    }
  }
  /* the film holds at the door until they're let in */
  const waiting = () => S.gate.on && S.gate.c >= 0 && S.gate.c < GATE && !S.gate.bolt;
  function words() {
    if (S.p >= 0.045) S.gate.past = false;
    const at = S.p < 0.045 && !S.gate.past ? "start" : "move";
    if (film.dataset.at != at && S.state == "film") {
      film.dataset.at = at;
      skip.hidden = at == "start";
    }
    go.firstElementChild.style.setProperty("--p", S.p);
    let i = -1;
    LINES.forEach((l, j) => {
      if (S.p >= l[0]) i = j;
    });
    let s = i < 0 ? "" : LINES[i][1];
    if (i < 0 && S.gate.past && S.gate.on && !S.gate.bolt)
      for (const l of TALK) if (S.gate.c >= l[0]) s = l[1];
    if (s != line) {
      line = s;
      sub.style.opacity = 0;
      clearTimeout(words.t);
      words.t = setTimeout(
        () => {
          sub.textContent = s;
          sub.style.opacity = 1;
        },
        still ? 0 : 110,
      );
    }
    label();
    if (S.state == "film" && S.p > 0.99) show("ask");
    else if (S.state == "ask" && S.p < 0.95) show("film");
  }
  /* one label: play, then a short reminder that it pauses */
  let lt = 0;
  function label() {
    const t = $(".go span"),
      x = still
        ? S.p < 0.045
          ? "Tap to go in"
          : "Tap for the next shot"
        : S.hold
          ? "Tap to pause"
          : "Tap to play";
    if (t.textContent != x) {
      t.textContent = x;
      clearTimeout(lt);
      t.style.opacity = 1;
      if (S.hold)
        lt = setTimeout(() => {
          if (S.hold) t.style.opacity = 0;
        }, 3200);
    }
  }
  function roll() {
    const g = S.gate,
      resume = waiting(); // paused while they were outside
    if (g.on && g.c < 0 && !g.bolt) {
      if (S.p < 0.02) {
        g.c = 0;
        g.past = true;
      } else shoo();
    }
    wake();
    if (resume && A.live) {
      // carry on from where it stopped
    } else if (S.p < 0.02 && A.b) {
      S.bt = 0;
      start();
    } else if (A.b && (!A.live || (A.s && !A.s.loop))) play(0, 0);
    S.auto = null;
    S.at = beatAt(S.tp);
    S.hold = true;
    label();
  }
  /* moved on by hand: they scatter, unless they're already in */
  function scatter() {
    const g = S.gate;
    if (!g.on) return;
    g.past = false;
    if (g.c >= 0 && g.song != null && A.b) play(0, 0);
    g.song = null;
    g.c > 10 ? shoo() : (g.bolt = g.bolt || 0.001);
  }
  function pause() {
    S.hold = false;
    S.auto = null;
    S.tp = S.p;
    label();
  }
  function show(s, focus) {
    S.state = s;
    document.querySelectorAll(".panel").forEach((e) => e.classList.toggle("on", e.id == s));
    skip.hidden = s != "film" || (S.p < 0.045 && !S.gate.past);
    S.hold = false;
    S.vel = 0;
    seen = slow = 0;
    document.documentElement.classList.toggle("ink", s == "sign");
    aim();
    dirty = true;
    if (focus || (keys && s == "ask")) {
      const h = $("#" + s + " h2") || (s == "film" ? go : null);
      h && setTimeout(() => h.focus({ preventScroll: true }), 30);
    }
  }

  /* ---------- one gesture ---------- */
  let keys = false,
    ptr = null;
  const film_ = () => S.state == "film" || S.state == "ask";
  function step(d = 1) {
    if (!film_()) return;
    const n =
      d > 0 ? CUTS.find((c) => c > S.tp + 0.02) : [...CUTS].reverse().find((c) => c < S.tp - 0.02);
    if (n == null) return;
    S.rate = 0.16;
    scatter();
    if (still) S.tp = n;
    else S.auto = n;
  }
  app.addEventListener("pointerdown", (e) => {
    keys = false;
    if (!film_() || e.button || e.target.closest(".skip,.site,.mute,#ask")) return;
    ptr = { id: e.pointerId, y: e.clientY, y0: e.clientY, m: 0 };
    try {
      app.setPointerCapture(e.pointerId);
    } catch (_) {}
  });
  app.addEventListener("pointermove", (e) => {
    if (!ptr || e.pointerId != ptr.id) return;
    const d = ptr.y - e.clientY;
    ptr.y = e.clientY;
    ptr.m = Math.max(ptr.m, Math.abs(e.clientY - ptr.y0));
    if (still || ptr.m <= 8) return;
    scatter();
    S.auto = null;
    S.tp = clamp(S.tp + d / (H * 1.5));
    S.at = beatAt(S.tp);
  });
  const up = (e) => {
    if (!ptr || e.pointerId != ptr.id) return;
    const q = ptr;
    ptr = null;
    if (e.type != "pointerup") return;
    if (still) {
      wake();
      return q.m < 9 ? S.state == "film" && step() : q.m > 30 && step(q.y0 - q.y > 0 ? 1 : -1);
    }
    if (q.m < 9 && S.state == "film") S.hold ? pause() : roll();
  };
  app.addEventListener("pointerup", up);
  app.addEventListener("pointercancel", up);
  app.addEventListener("contextmenu", (e) => {
    if (film_()) e.preventDefault();
  });
  let wl = 0;
  app.addEventListener(
    "wheel",
    (e) => {
      if (!film_()) return;
      e.preventDefault();
      if (still) {
        if (performance.now() - wl > 450) {
          wl = performance.now();
          step(Math.sign(e.deltaY));
        }
        return;
      }
      scatter();
      S.auto = null;
      S.tp = clamp(S.tp + (e.deltaY * (e.deltaMode ? 16 : 1)) / 4200);
      S.at = beatAt(S.tp);
    },
    { passive: false },
  );
  addEventListener("keydown", (e) => {
    keys = true;
    if (!film_()) return;
    const b = document.activeElement && document.activeElement.closest("button:not(.go)");
    const t = (e.key == " " || e.key == "Enter") && !b && S.state == "film",
      f = e.key == "ArrowUp" || e.key == "ArrowRight",
      r = e.key == "ArrowDown" || e.key == "ArrowLeft";
    if (!t && !f && !r) return;
    e.preventDefault();
    if (e.repeat) return;
    if (t && !still) return S.hold ? pause() : roll();
    wake();
    S.hold = false;
    step(r ? -1 : 1);
    label();
  });
  go.addEventListener("click", (e) => {
    if (e.detail === 0) still ? step() : S.hold ? pause() : roll();
  }); // screen readers
  skip.onclick = () => {
    scatter();
    wake();
    if (A.b && !A.live) play(0, 0);
    S.hold = false;
    S.rate = 0.62;
    if (still) S.tp = 1;
    else S.auto = 1;
    keys && go.focus();
    dirty = true;
    if (still) {
      S.p = 1;
      words();
    }
  };

  /* ---------- replies ---------- */
  $(".yes").onclick = () => {
    S.tp = S.p = 1;
    S.auto = null;
    show("reply");
    if (keys) $("#n").focus();
  };
  function leave(h, p, b) {
    $("#noh").textContent = h;
    $("#no .small").textContent = p;
    $(".back").textContent = b;
    S.rate = 0.42;
    S.auto = still ? null : 0;
    S.tp = still ? 0 : S.tp;
    show("no", true);
  }
  $(".nope").onclick = () =>
    leave("Next one, then.", "I'll leave the light on.", "Actually, I'm coming");
  $(".site").onclick = () => live.leave();
  $(".back").onclick = () => {
    S.rate = 0.6;
    if (still) {
      S.tp = S.p = 1;
      show("ask", true);
    } else {
      show("film");
      S.auto = 1;
    }
  };

  const f = $("form"),
    err = (i, m) => {
      $("#e" + i).textContent = m;
      $("#" + i).setAttribute("aria-invalid", !!m);
      return m ? $("#" + i) : null;
    };
  const V = {
    n: () => err("n", $("#n").value.trim().length > 1 ? "" : "I need a name for the door."),
    e: () =>
      err(
        "e",
        /^\S+@\S+\.\S{2,}$/.test($("#e").value.trim())
          ? ""
          : $("#e").value.trim()
            ? "That email doesn't look right."
            : "That's where I'll tell you if you're in.",
      ),
    s: () => err("s", $("#s").checked ? "" : "This one's the rule. Tick it or stay home."),
  };
  f.addEventListener("input", (e) => {
    if (!still) S.sv = Math.min(1.6, S.sv + 0.13);
    const i = e.target.id;
    if (V[i] && $("#e" + i).textContent) V[i]();
  });
  $("#s").addEventListener("change", (e) => {
    if (e.target.checked) {
      S.danceT = performance.now() + 2300;
      S.sv = 0.5;
    }
  });
  f.addEventListener("submit", (e) => {
    e.preventDefault();
    const bad = [V.n(), V.e(), V.s()].find(Boolean);
    if (bad) {
      bad.focus();
      return;
    }
    if (!live.wished($("#hb"), $("#reply .big"), (m) => ($("#ehb").textContent = m))) return;
    document.activeElement && document.activeElement.blur();
    show("sign", true);
  });

  /* ---------- sign, then the party ---------- */
  const ty = $("#ty"),
    tyRow = ty.parentElement;
  $(".again").onclick = () => {
    strokes = [];
    typed = ty.value = "";
    cur = null;
    clean();
    $("#ei").textContent = "";
    if (!tyRow.hidden) ty.focus();
  };
  $(".typed").onclick = (e) => {
    const on = tyRow.hidden;
    tyRow.hidden = !on;
    e.currentTarget.textContent = on ? "Draw it" : "Type it";
    $(".tip").hidden = on;
    $("#ei").textContent = "";
    strokes = [];
    if (on) {
      ty.value = typed = $("#n").value.trim().slice(0, 24);
      redraw();
      ty.focus();
      flick();
    } else {
      typed = ty.value = "";
      clean();
    }
  };
  function flick() {
    if (still) return;
    const t = performance.now();
    (function f() {
      const k = (performance.now() - t) / 900;
      if (k > 1 || cur || S.state != "sign") {
        S.sweep = 0;
        return;
      }
      S.sweep = 0.8;
      aimTorch([mix(0.22, 0.78, k), 0.62]);
      setTimeout(f, 16);
    })();
  } // the torch passes over the typed name
  ty.addEventListener("input", () => {
    typed = ty.value;
    redraw();
    $("#ei").textContent = "";
  });
  ty.addEventListener("keydown", (e) => {
    if (e.key == "Enter") $(".sent").click();
  });
  /* the drop: the name on the wall, the lights, the song */
  function party(first, delay = 1.1) {
    const h = $("#doneh");
    h.textContent = h.dataset.t = live.title(first, `You're in, ${first}.`);
    h.style.fontSize = first.length > 9 ? (W >= 800 ? "60px" : "32px") : "";
    $("#donep").textContent = live.ticketLine($("#donep").textContent);
    $(".plus").hidden = !live.canBring();
    live.ending($(".plus"), "big in");
    $(".give").hidden = !live.presents;
    S.fit = fitInk();
    S.open = 0;
    S.yesAt = performance.now() / 1000 + delay - 1.1;
    A.drop = S.yesAt + 1.1;
    wake();
    play(delay);
    show("done");
    if (live.stage) settle();
    setTimeout(() => h.focus({ preventScroll: true }), still ? 50 : 1700);
  }
  /* On a guest's own page they answered long ago: no drop, no flash, already dancing. */
  const STAGE_FROM = 2.5;
  function settle() {
    S.yesAt = performance.now() / 1000 - STAGE_FROM;
    S.w1 = S.alive = S.open = 1;
    S.sv = 0.85;
    rect = want.slice();
  }
  $(".sent").onclick = async () => {
    if (!typed.trim() && strokes.reduce((a, q) => a + q.length, 0) < 8) {
      $("#ei").textContent = strokes.length
        ? "Can't read that. Give it another go."
        : "Wall's still blank. Have a go.";
      return;
    }
    document.activeElement && document.activeElement.blur();
    cur = null;
    S.sweep = 0;
    wake(); // while it's still a tap: the reply takes a moment, and sound has to start from one
    $("#ei").textContent = "";
    const answered = await live.send(
      $(".sent"),
      () =>
        live.rsvp({
          name: $("#n").value,
          email: $("#e").value,
          phone: $("#t").value,
          instagram: $("#ig").value,
          shiny: $("#s").checked,
          signature: typed.trim() ? { typed } : { strokes, aspect: 2 },
        }),
      (error) => {
        if (!V[error.field] && !["t", "ig"].includes(error.field)) {
          $("#ei").textContent = error.message;
          return;
        }
        show("reply");
        err(error.field, error.message).focus();
      },
    );
    if (answered) party($("#n").value.trim().split(/\s+/)[0]);
  };
  app.addEventListener("click", (e) => {
    if (
      S.state == "done" &&
      !e.target.closest(".panel,button") &&
      performance.now() / 1000 - S.yesAt > 2
    )
      S.alt = performance.now() + (8 * 60000) / BPM;
  }); // tap them: the other step
  const adding = (on) => {
    $("#done").classList.toggle("adding", on);
    $("#doneh").textContent = on ? "Who's coming with you?" : $("#doneh").dataset.t;
  };
  /* the clip, see shared/after.js. the name is already in the picture here */
  const clipFrame = afterParty({
    button: $(".clip"),
    font: "GeistMonoX,monospace",
    colours: () => ["#0a0000", "#fff"],
    beat,
    sound: () => ({ ctx: A.c, buf: A.b }),
    seek(b) {
      wake();
      S.alt = 0;
      if (!A.b) return;
      play(0.05);
      A.s.stop();
      const s = (A.s = A.c.createBufferSource()),
        q = 60 / BPM;
      s.buffer = A.b;
      s.loop = true;
      s.loopStart = B0 + LOOP[0] * q;
      s.loopEnd = B0 + LOOP[1] * q;
      s.connect(A.f);
      A.t0 = A.c.currentTime + 0.05;
      A.from = b;
      s.start(A.t0, B0 + b * q);
    },
    draw(x, W, H) {
      const k = Math.max(W / cv.width, H / cv.height) * 1.07,
        w = cv.width * k,
        h = cv.height * k;
      x.drawImage(cv, (W - w) / 2, -h * 0.062, w, h);
      const g = x.createLinearGradient(0, H * 0.6, 0, H);
      g.addColorStop(0, "rgba(10,0,0,0)");
      g.addColorStop(0.42, "rgba(10,0,0,.8)");
      g.addColorStop(1, "rgba(10,0,0,.96)");
      x.fillStyle = g;
      x.fillRect(0, H * 0.6, W, H * 0.4);
    },
  });
  /* the gift: only ever offered after they're in */
  const ungift = live.gifts($(".amts"), $(".gm"));
  const gifting = (on) => {
    $("#done").classList.toggle("gifting", on);
    ungift();
    $("#doneh").textContent = on ? "It is my birthday." : $("#doneh").dataset.t;
  };
  $(".give").onclick = () => {
    gifting(true);
    $("#doneh").focus({ preventScroll: true });
  };
  $(".nogift").onclick = () => {
    gifting(false);
    $(".give").focus();
  };
  $(".plus").onclick = () => {
    adding(true);
    $("#pn").focus();
  };
  $(".cancel").onclick = () => {
    adding(false);
    $(".plus").focus();
  };
  const PV = {
    pn: () => err("pn", $("#pn").value.trim().length > 1 ? "" : "I need their name too."),
    pe: () => {
      const v = $("#pe").value.trim();
      return err(
        "pe",
        !/^\S+@\S+\.\S{2,}$/.test(v)
          ? "That email doesn't look right."
          : v.toLowerCase() == $("#e").value.trim().toLowerCase()
            ? "That's yours. I need theirs."
            : "",
      );
    },
  };
  $("#pf").addEventListener("input", (e) => {
    const i = e.target.id;
    if (PV[i] && $("#e" + i).textContent) PV[i]();
  });
  $("#pf").addEventListener("submit", (e) => {
    e.preventDefault();
    const bad = [PV.pn(), PV.pe()].find(Boolean);
    if (bad) {
      bad.focus();
      return;
    }
    live
      .send(
        $("#pf .big"),
        () => live.bring($("#pn").value, $("#pe").value, $("#pk").value),
        (error) => err("pe", error.message),
      )
      .then((sent) => {
        if (!sent) return;
        document.activeElement.blur();
        adding(false);
        $("#pf").reset();
        $(".plus").hidden = !live.canBring();
        $("#donep").textContent = live.brought(sent.name);
        $("#doneh").focus({ preventScroll: true });
      });
  });

  /* keep the form above the phone keyboard */
  if (window.visualViewport) {
    const vv = visualViewport,
      fit = () => {
        const k = /reply|sign|done/.test(S.state) && innerHeight - vv.height > 120;
        app.style.height = k ? vv.height + "px" : "";
        app.style.top = k ? vv.offsetTop + "px" : "";
        if (k) setTimeout(() => document.activeElement.scrollIntoView({ block: "nearest" }), 60);
      };
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
  }

  window.take = {
    S,
    show,
    words,
    wall,
    ink: () => strokes,
    beat,
    A,
    get rect() {
      return rect;
    },
    get q() {
      return quality;
    },
    jump(p) {
      S.p = S.tp = p;
      S.auto = null;
      words();
      dirty = true;
    },
  };
  if (matchMedia("(hover:hover) and (pointer:fine)").matches)
    $(".tip").textContent = $(".tip").textContent.replace("finger", "mouse");
  if (still) $(".go span").textContent = "Tap to go in";
  size();
  live.redraw=s=>{
    typed=s.typed||"";
    strokes=(s.strokes||[]).map(q=>q.map(([x,y])=>[x,y,0]));
    redraw();
    S.fit=fitInk();
  };
  if (live.guest) {
    const s = live.guest.signature;
    if (s.typed) typed = s.typed;
    else strokes = s.strokes.map((q) => q.map(([x, y]) => [x, y, 0]));
    redraw();
    S.tp = S.p = 1;
    party(live.guest.name, 0.2);
    app.addEventListener("pointerdown", wake);
  }
  last = performance.now();
  tick(last);
})();
