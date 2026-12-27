(() => {
  const cv = document.querySelector("canvas"),
    c = cv.getContext("2d", { alpha: false }),
    RM = matchMedia("(prefers-reduced-motion:reduce)").matches;
  const cl = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)),
    mix = (a, b, t) => a + (b - a) * t,
    ss = (a, b, v) => {
      v = cl((v - a) / (b - a));
      return v * v * (3 - 2 * v);
    },
    TAU = Math.PI * 2;
  const rnd = (s) => {
    s = Math.sin(s * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  };

  /* ---------- signatures ---------- */
  /* crop to the ink, then keep it as a picture and as strokes we can write again */
  function make(o) {
    const s = { name: o.name || "", id: o.id, here: Boolean(o.arrivedAt) };
    if (o.typed) {
      const t = document.createElement("canvas").getContext("2d"),
        f = 'italic 500 150px "Snell Roundhand","Segoe Script","Brush Script MT",cursive';
      t.font = f;
      const m = t.measureText(o.typed),
        w = Math.max(m.width, m.actualBoundingBoxRight) + 60, // script letters lean out past their own width
        h = 230;
      s.asp = w / h;
      s.text = o.typed;
      s.im = document.createElement("canvas");
      s.im.width = w;
      s.im.height = h;
      const g = s.im.getContext("2d");
      g.font = f;
      g.textBaseline = "middle";
      g.fillStyle = g.strokeStyle = "#fff3e4";
      g.lineWidth = 8;
      g.lineJoin = "round";
      g.strokeText(o.typed, 30, h * 0.52);
      g.fillText(o.typed, 30, h * 0.52);
      return s;
    }
    const as = o.aspect || 1;
    let x0 = 1e9,
      x1 = -1e9,
      y0 = 1e9,
      y1 = -1e9;
    const P = o.strokes.map((q) =>
      q.map(([x, y]) => {
        y /= as;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
        return [x, y];
      }),
    );
    const w = Math.max(x1 - x0, 0.02),
      h = Math.max(y1 - y0, w / 5, 0.02),
      pad = 0.07 * Math.max(w, h * 2.2);
    s.asp = (w + pad * 2) / (h + pad * 2);
    const my = (y0 + y1) / 2 - h / 2;
    s.st = P.map((q) =>
      q.map(([x, y]) => [(x - x0 + pad) / (w + pad * 2), (y - my + pad) / (h + pad * 2)]),
    );
    s.len = 0;
    for (const q of s.st)
      for (let i = 1; i < q.length; i++)
        s.len += Math.hypot((q[i][0] - q[i - 1][0]) * s.asp, q[i][1] - q[i - 1][1]);
    const H = s.asp > 2 ? 420 / s.asp : 210;
    s.im = document.createElement("canvas");
    s.im.width = Math.ceil(H * s.asp);
    s.im.height = Math.ceil(H);
    const g = s.im.getContext("2d");
    g.strokeStyle = "#fff3e4";
    ink(g, s, 0, 0, H, 12);
    return s;
  }
  /* draw up to `upto` of the line, return where the pen is */
  function ink(g, s, x, y, H, lw, upto = 1e9) {
    g.lineCap = g.lineJoin = "round";
    g.lineWidth = lw;
    let l = 0,
      tip = null;
    const X = (p) => x + p[0] * H * s.asp,
      Y = (p) => y + p[1] * H;
    for (const q of s.st) {
      g.beginPath();
      g.moveTo(X(q[0]), Y(q[0]));
      if (q.length < 2) g.lineTo(X(q[0]) + 0.1, Y(q[0]));
      for (let i = 1; i < q.length; i++) {
        l += Math.hypot((q[i][0] - q[i - 1][0]) * s.asp, q[i][1] - q[i - 1][1]);
        if (l > upto) {
          g.stroke();
          return tip || q[0];
        }
        tip = q[i];
        const m =
          i < q.length - 1 ? [(q[i][0] + q[i + 1][0]) / 2, (q[i][1] + q[i + 1][1]) / 2] : q[i];
        g.quadraticCurveTo(X(q[i]), Y(q[i]), X(m), Y(m));
      }
      g.stroke();
    }
    return null;
  }
  let sigs = [],
    queue = [],
    trouble = "";
  const seen = new Map(), // id: whether they've come through the door yet
    door = `/api/invitation/wall/${location.pathname.split("/").pop()}`;
  /* Everyone already signed is up there from the start. After that, a new signature writes itself across the
     middle, and so does an old one the moment its owner is scanned in at the door. */
  async function poll(first) {
    let wait = 4000;
    try {
      const response = await fetch(door, { cache: "no-store" });
      if (response.status === 404) {
        trouble = "This link has been turned off";
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      const { signatures, words: said = [], notes: told = [], code: at } = await response.json(),
        up = new Set(signatures.map((o) => o.id));
      trouble = "";
      extras(said, told, at, first);
      sigs = sigs.filter((s) => up.has(s.id));
      queue = queue.filter((s) => up.has(s.id));
      for (const id of seen.keys()) if (!up.has(id)) seen.delete(id);
      for (const o of signatures) {
        const here = Boolean(o.arrivedAt),
          was = seen.get(o.id);
        seen.set(o.id, here);
        if (was === undefined) {
          const s = make({ ...o, ...o.signature });
          first ? sigs.push(s) : queue.push(s);
        } else if (here && !was) {
          const waiting = queue.find((s) => s.id === o.id) || (big && big.all.find((s) => s.id === o.id)),
            s = waiting || sigs.find((q) => q.id === o.id);
          if (!s) continue;
          s.here = true;
          if (!waiting) arrive(s);
        }
      }
    } catch {
      trouble = "offline"; // keeps dancing with what it has, and tries again
      wait = 10000;
    }
    setTimeout(poll, wait, first && Boolean(trouble));
  }

  /* ---------- what goes up between dances ---------- words, notes from the room, and any film dropped on the page */
  let words = [],
    notes = [],
    fresh = [], // notes nobody has seen yet jump the queue
    films = [],
    card = null,
    cardAt = 0,
    cardsLeft = 2,
    turn = 0,
    code = "",
    qr = null;
  const known = new Set(),
    next = { words: 0, note: 0, film: 0 },
    /* every flood is one of the invitations */
    FLOODS = [
      ["#ffce26", "#17120d"],
      ["#3a0610", "#ff9d97"],
      ["#f4f4f2", "#0f7a4c"],
      ["#e3170a", "#fff6ea"],
      ["#ff9ccb", "#17131a"],
    ];
  function extras(said, told, at, first) {
    words = said;
    const up = new Set(told.map((q) => q.id));
    notes = told;
    fresh = fresh.filter((q) => up.has(q.id));
    if (card && card.k === "note" && !up.has(card.q.id)) card = null;
    for (const q of [...told].reverse())
      if (!known.has(q.id)) {
        known.add(q.id);
        if (!first) fresh.push(q);
      }
    if (at !== code) {
      code = at;
      qr = null;
      if (at) {
        fetch(`${door}?code=${at}`)
          .then((response) => {
            if (!response.ok) throw new Error(String(response.status));
            return response.blob();
          })
          .then((blob) => {
            const im = new Image();
            im.onload = () => code === at && (qr = im);
            im.src = URL.createObjectURL(blob);
          })
          .catch(() => code === at && (code = null)); // the next look at the list tries again
      }
    }
  }
  /* girl/boy is one word that can't make its mind up */
  const either = (w) => {
    const two = w.match(/^([\p{L}'’]+)\/([\p{L}'’]+)(\P{L}*)$/u);
    return two ? [two[1] + two[3], two[2] + two[3]] : [w];
  };
  /* the biggest type that fits: lines are broken wherever that leaves the most room */
  function fit(tx, wide, high, most) {
    const W_ = tx.split(" ");
    for (let z = most; z > 12; z *= 0.95) {
      c.font = `800 ${z}px GeistMonoX,monospace`;
      c.letterSpacing = -z * 0.06 + "px";
      const sp = c.measureText(" ").width,
        rows = [[]];
      let x = 0,
        ok = true;
      for (const w of W_) {
        const m = Math.max(...either(w).map((one) => c.measureText(one).width));
        if (m > wide) ok = false;
        if (x && x + m > wide) {
          rows.push([]);
          x = 0;
        }
        rows.at(-1).push([w, x, m]);
        x += m + sp;
      }
      if (ok && rows.length * z * 1.02 <= high) return { z, rows };
    }
    return { z: 12, rows: [W_.map((w, i) => [w, i * 60, 50])] };
  }
  const kinds = () =>
    [words.length && "words", notes.length && "note", films.length && "film"].filter(Boolean);
  function show(k, q) {
    if (big || card) return;
    if (k === "words") {
      if (!words.length) return;
      const i = next.words++;
      const tx = words[i % words.length],
        q60 = 60 / bpm;
      card = {
        k,
        t: now + (Math.ceil(beat()) - beat()) * q60, // the first word lands on the beat
        n: tx.split(" ").length,
        f: FLOODS[i % FLOODS.length],
        ...fit(tx, W * 0.88, H * 0.8, H * 0.4),
      };
      card.d = (card.n + 7) * q60;
    } else if (k === "note") {
      q = q || notes[next.note++ % (notes.length || 1)];
      if (!q) return;
      const box = codeBox(),
        x = box ? box[0] + box[2] + H * 0.07 : W * 0.1; // a long note stays clear of the code
      card = {
        k,
        q,
        x,
        t: now,
        d: 4.5 + q.body.length * 0.085,
        ...fit(q.body, W * 0.93 - x, H * 0.5, H * 0.17),
      };
    } else {
      if (!films.length) return;
      const m = films[next.film++ % films.length];
      card = { k, m, t: now, d: m.still ? 7 : cl(m.el.duration || 12, 8, 40) };
      if (!m.still) {
        m.el.playbackRate = m.beats ? cl(bpm / 121.6, 0.5, 2) : 1;
        m.el.currentTime = m.beats ? ((((beat() % 1) + 1) % 1) * 60) / 121.6 : 0;
        m.el.play().catch(() => {});
      }
    }
    cyc = Math.max(cyc, card.t + card.d + 5);
  }
  function drawCard() {
    const e = now - card.t,
      left = card.d - e;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.textAlign = "left";
    c.textBaseline = "alphabetic";
    if (card.k === "words") {
      const [bg, ink_] = card.f,
        q60 = 60 / bpm,
        at = e / q60, // in beats since the first word
        come = RM ? 1 : ss(-0.55, 0, at),
        go = RM ? 0 : ss(0.45, 0, left / q60),
        flip_ = !RM && at >= card.n - 1 && at < card.n; // the last word turns the colours round
      c.fillStyle = flip_ ? ink_ : bg;
      c.fillRect(0, H * (1 - come) - H * go, W, H);
      c.fillStyle = flip_ ? bg : ink_;
      const top = (H - card.rows.length * card.z * 1.02) / 2 + card.z * 0.8 - H * go;
      c.font = `800 ${card.z}px GeistMonoX,monospace`;
      c.letterSpacing = -card.z * 0.06 + "px";
      let i = 0,
        before = "";
      card.rows.forEach((row, y) =>
        row.forEach(([w, x, m]) => {
          const a = RM ? 9 : at - i++,
            points = w.startsWith("👍") && before.startsWith("🧍"); // a thumb after somebody points at them
          before = w;
          if (a < 0) return;
          const k = 1 + 0.32 * Math.exp(-a * 9);
          c.save();
          c.translate(W * 0.06 + x + m / 2, top + y * card.z * 1.02 - card.z * 0.35);
          c.scale(k, k);
          if (points) c.rotate(-TAU / 4);
          const [one, other = one] = either(w),
            turned = at % 2 < 1 ? one : other,
            tear = !RM && other !== one && at % 1 < 0.22;
          if (tear) {
            // caught between the two: strips of each, knocked sideways
            const tick = Math.floor(now * 22);
            for (let j = 0; j < 6; j++) {
              const r = rnd(tick * 7 + j);
              c.save();
              c.beginPath();
              c.rect(-m, card.z * (-0.6 + j * 0.2), m * 2, card.z * 0.2);
              c.clip();
              c.fillText(r > 0.5 ? one : other, -m / 2 + (r - 0.5) * card.z * 0.5, card.z * 0.35);
              c.restore();
            }
          } else c.fillText(turned, -m / 2, card.z * 0.35);
          c.restore();
        }),
      );
    } else if (card.k === "note") {
      const al = ss(0, 0.3, e) * ss(0, 0.5, left),
        n = RM ? 1e9 : e * 28;
      c.globalAlpha = al;
      c.fillStyle = "#fff6ea";
      c.font = `800 ${card.z}px GeistMonoX,monospace`;
      c.letterSpacing = -card.z * 0.06 + "px";
      const h = card.rows.length * card.z * 1.08,
        top = H * 0.44 - h / 2 + card.z * 0.8;
      let i = 0;
      card.rows.forEach((row, y) =>
        row.forEach(([w, x]) => {
          c.fillText(w.slice(0, Math.max(0, n - i)), card.x + x, top + y * card.z * 1.08);
          i += w.length + 1;
        }),
      );
      const z = Math.max(card.z * 0.42, H * 0.045);
      c.globalAlpha = al * ss(i / 28, i / 28 + 0.25, RM ? 9 : e);
      c.fillStyle = "#ffce26";
      c.font = `800 ${z}px GeistMonoX,monospace`;
      c.letterSpacing = -z * 0.05 + "px";
      c.fillText(card.q.name, card.x, top + (card.rows.length - 1) * card.z * 1.08 + z * 1.9);
    } else {
      const m = card.m.el,
        w = m.videoWidth || m.naturalWidth || 1,
        h = m.videoHeight || m.naturalHeight || 1,
        wide = w / h > 1.2,
        k = (wide ? Math.max : Math.min)(W / w, H / h);
      c.globalAlpha = ss(0, 0.4, e) * ss(0, 0.4, left);
      c.fillStyle = "#0b0303";
      c.fillRect(0, 0, W, H);
      c.drawImage(m, (W - w * k) / 2, (H - h * k) / 2, w * k, h * k);
    }
    c.globalAlpha = 1;
    if (left <= 0) {
      if (card.k === "note") last = { note: card.q.id };
      if (card.k === "film" && !card.m.still) card.m.el.pause();
      card = null;
      cardAt = now + 5;
      cardsLeft--;
    }
  }
  /* films and pictures live on this page only: nothing is uploaded, and they need no signal */
  function addFilms(files) {
    for (const file of files) {
      const still = file.type.startsWith("image/");
      if (!still && !file.type.startsWith("video/")) continue;
      const el = document.createElement(still ? "img" : "video");
      if (!still) {
        el.muted = el.loop = el.playsInline = true;
        el.preload = "auto";
      }
      el.src = URL.createObjectURL(file);
      films.push({ el, still, beats: /beats/i.test(file.name) });
    }
  }
  const picker = document.querySelector("#films");
  picker.addEventListener("change", () => {
    addFilms(picker.files);
    picker.value = "";
  });
  addEventListener("dragover", (e) => e.preventDefault());
  addEventListener("drop", (e) => {
    e.preventDefault();
    addFilms(e.dataTransfer.files);
  });

  /* ---------- the beat ---------- in the room it comes from tapping along to the DJ */
  let bpm = 121.6,
    b0 = performance.now() / 1000,
    taps = [],
    au = null,
    src = null,
    sT = 0,
    now = performance.now() / 1000;
  const beat = () =>
    src
      ? ((b) => (b < 64 ? b : 8 + ((b - 8) % 56)))(
          ((au.currentTime - (au.outputLatency || 0) - sT) * 121.6) / 60 + 8,
        )
      : ((now - b0) * bpm) / 60;
  async function song() {
    if (src) {
      src.stop();
      src = null;
      b0 = now;
      return;
    }
    if (song.loading) return; // pressed twice: still only one of it
    song.loading = true;
    try {
      au = au || new AudioContext();
      await au.resume();
      if (!song.b) {
        const response = await fetch("/audio/shiny-shokoto-v1.mp3");
        song.b = await au.decodeAudioData(await response.arrayBuffer());
      }
    } finally {
      song.loading = false;
    }
    const q = 60 / 121.6;
    src = au.createBufferSource();
    src.buffer = song.b;
    src.loop = true;
    src.loopStart = 0.949 + 8 * q;
    src.loopEnd = 0.949 + 64 * q;
    src.connect(au.destination);
    sT = au.currentTime;
    src.start(0, 0.949 + 8 * q);
    bpm = 121.6;
    if (!dance) flip(true);
  }

  /* ---------- the trousers, made of names ---------- */
  let dance = false,
    flipAt = -9,
    cyc = now + 16,
    danceB = 0;
  function flip(v = !dance) {
    if (v === dance) return;
    dance = v;
    flipAt = now;
    danceB = Math.floor(beat());
    cyc = now + (v ? (56 * 60) / bpm + 1 : 18);
    cardAt = now + 5;
    cardsLeft = 2;
    if (v && sigs.length > TN) shift += TN;
  }
  let shift = 0;
  const add = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k],
    cross = (a, b) => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ],
    norm = (a) => {
      const l = Math.hypot(...a) || 1;
      return a.map((v) => v / l);
    };
  const LR = [0.02, 0.1, 0.18, 0.26, 0.34, 0.42, 0.5, 0.58],
    ROW = 0.08; // rows up each half of a leg
  const TN = 2 * 2 * LR.length * 4 + 7 * 7;
  function tiles(b) {
    const d = shokotoDance(b, RM ? 0.25 : 1),
      out = [],
      cr = Math.cos(d.roll),
      sr = Math.sin(d.roll);
    const lim = (A, B, ra, rb, o) => {
      const ax = norm(add(B, A, -1)),
        L = Math.hypot(...add(B, A, -1)),
        e1 = norm(cross(ax, Math.abs(ax[2]) > 0.93 ? [0, 1, 0] : [0, 0, 1])),
        e2 = cross(e1, ax);
      LR.forEach((h, i) => {
        const k = h / 0.638,
          r = mix(ra, rb, k),
          p = add(A, ax, (k + 0.04) * L);
        for (let j = 0; j < 4; j++) {
          const a = ((j + ((i + o) % 2) * 0.5 + 0.25) * TAU) / 4,
            n = [0, 1, 2].map((q) => Math.cos(a) * e1[q] + Math.sin(a) * e2[q]);
          out.push([add(p, n, r), cross(ax, n), ax, n, r * 0.77]);
        }
      });
    };
    for (const [s, K, A] of [
      [-1, d.kL, d.aL],
      [1, d.kR, d.aR],
    ]) {
      const so = [
        d.hip[0] + s * 0.155 * cr + sr * 0.06,
        d.hip[1] - s * 0.155 * sr - cr * 0.06,
        d.hip[2],
      ];
      lim(A, K, 0.25, 0.17, 0);
      lim(K, so, 0.17, 0.215, 1);
    }
    const pt = d.pitch * 0.8,
      up = norm([sr, cr * Math.cos(pt), Math.sin(pt)]),
      rt = norm(cross(up, [0, 0, 1])),
      fw = cross(rt, up);
    for (let i = 0; i < 7; i++)
      for (let j = 0; j < 7; j++) {
        const a = ((j + (i % 2) * 0.5) * TAU) / 7,
          rx = mix(0.375, 0.305, i / 6),
          rz = mix(0.235, 0.215, i / 6),
          n = norm([0, 1, 2].map((q) => (Math.cos(a) * rt[q]) / rx + (Math.sin(a) * fw[q]) / rz));
        let p = add(d.hip, up, -0.04 + i * ROW);
        p = add(add(p, rt, Math.cos(a) * rx), fw, Math.sin(a) * rz);
        out.push([p, cross(up, n), up, n, 0.15]);
      }
    const y = d.turn + 0.1 * Math.sin(b * 0.4),
      cy = Math.cos(y),
      sy = Math.sin(y),
      R = (v) => [cy * v[0] + sy * v[2], v[1], cy * v[2] - sy * v[0]];
    return out.map(([p, u, v, n, w]) => [R(p), R(u), R(v), R(n), w]);
  }

  /* ---------- picture ---------- */
  let W = 0,
    H = 0;
  const size = () => {
    const k = Math.min(devicePixelRatio || 1, 1920 / innerWidth, 1.5);
    W = cv.width = Math.round(innerWidth * k);
    H = cv.height = Math.round(innerHeight * k);
  };
  addEventListener("resize", size);
  size();
  /* where the code sits, and nobody's name is ever underneath it */
  const codeBox = () => {
    const d = H * 0.34;
    return qr ? [H * 0.035, H - d - H * 0.035, d, d] : null;
  };
  let grid = { key: "" };
  function slots(n) {
    const box = codeBox(),
      key = [n, W, H, Boolean(box)].join();
    if (grid.key === key) return grid.at;
    const m = H * 0.085;
    for (let want = n; ; want++) {
      const cols = Math.max(3, Math.ceil(Math.sqrt((want * W) / H / 2.3))),
        rows = Math.ceil(want / cols),
        cw = (W - m * 1.2) / cols,
        ch = (H - m * 2) / rows,
        at = [];
      for (let i = 0; i < cols * rows; i++) {
        const q = i % cols,
          r = Math.floor(i / cols),
          x = m * 0.6 + q * cw,
          y = m + r * ch;
        if (box && x < box[0] + box[2] && y + ch > box[1] - H * 0.09) continue;
        at.push([
          x + (0.5 + (rnd(i + 3) - 0.5) * 0.16) * cw,
          y + (0.5 + (rnd(i + 9) - 0.5) * 0.2) * ch,
          Math.min(cw * 0.86, ch * 1.9),
          ch * 0.8,
          (rnd(i + 5) - 0.5) * 0.16,
        ]);
      }
      if (at.length >= n) {
        grid = { key, at };
        return at;
      }
    }
  }
  const slot = (i, n) => slots(n)[i];
  /* Whoever is waiting comes up together, then the room gets the wall back for a bit. More than two
     turns' worth and the earliest go straight up, so nobody is announced long after they walked in. */
  const TOGETHER = 6,
    REST = 8;
  let big = null,
    bigAt = 0,
    spot = 0,
    last = null;
  function arrive(s = sigs[Math.floor(Math.random() * sigs.length)]) {
    if (!s) return;
    sigs = sigs.filter((q) => q !== s);
    queue.push(s);
  }
  let pt = now,
    fr = 0;
  function frame(ms) {
    requestAnimationFrame(frame);
    now = ms / 1000;
    const dt = Math.min(0.05, now - pt);
    pt = now;
    fr++;
    if (!big && !card && queue.length && now > bigAt && (!dance || now - flipAt > 3)) {
      while (queue.length > TOGETHER * 2) sigs.unshift(queue.shift());
      const here = queue[0].here,
        all = queue.filter((s) => s.here === here).slice(0, TOGETHER);
      queue = queue.filter((s) => !all.includes(s));
      big = { all, t: now };
    }
    if (!big && !card && (!dance || now - flipAt > 3)) {
      if (fresh.length) show("note", fresh.shift());
      else if (!dance && cardsLeft > 0 && now > cardAt && kinds().length)
        show(kinds()[turn++ % kinds().length]);
    }
    if (!big && !card && now > cyc && !src) flip();
    if (src && !dance && now - flipAt > 12) flip(true);
    const b = beat(),
      pu = RM ? 0 : Math.pow(1 - (((b % 1) + 1) % 1), 2.2),
      B = src ? b : ((((b - danceB) % 56) + 56) % 56) + 8,
      m = dance ? ss(0, 1.7, now - flipAt) : 1 - ss(0, 1.5, now - flipAt),
      e = big ? now - big.t : 0;
    spot += (((big && e < 5.4) || (card && now > card.t - 0.3) ? 1 : 0) - spot) * (1 - Math.exp(-dt * 5));
    const g = c.createRadialGradient(W / 2, H * 0.42, 0, W / 2, H * 0.42, Math.hypot(W, H) * 0.6);
    const l = mix(0.5, 1, m) * (1 + 0.22 * pu * m) * (1 - 0.6 * spot);
    g.addColorStop(0, `rgb(${(150 * l) | 0},${(16 * l) | 0},${(11 * l) | 0})`);
    g.addColorStop(0.55, `rgb(${(54 * l) | 0},${(7 * l) | 0},${(6 * l) | 0})`);
    g.addColorStop(1, "#0b0303");
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
    const n = sigs.length,
      U = Math.min(H * 0.45, W * 0.58),
      fy = H * 0.9,
      cx = W / 2,
      T = m > 0.001 ? tiles(B) : null,
      N = Math.max(n, m > 0.001 ? TN : 0),
      D = [];
    if (n)
      for (let i = 0; i < N; i++) {
        const s = sigs[(i + shift) % n],
          own = i < n,
          [wx, wy, ww, wh, wr] = slot((i + shift) % n, Math.max(n, 24)),
          k = Math.min(ww / s.asp, wh),
          gl = RM
            ? 0
            : Math.max(0, Math.sin(((wx / W) * 1.4 + (wy / H) * 0.7) * 5 - (b * Math.PI) / 4));
        let M = [
            k * s.asp * Math.cos(wr),
            k * s.asp * Math.sin(wr),
            -k * Math.sin(wr),
            k * Math.cos(wr),
            wx,
            wy,
          ],
          al = own ? 0.5 + 0.5 * Math.pow(gl, 3) : 0,
          z = 0;
        if (T) {
          const q = ss(0, 1, cl(m * 1.6 - rnd(i + 40) * 0.6));
          if (i < TN) {
            const [p, u, v, nn, hw] = T[i],
              f = 4.6 / (4.6 - p[2]),
              h = Math.min((2.15 * hw) / s.asp, ROW * 1.75),
              w = h * s.asp;
            const t = [
              u[0] * w * U * f,
              -u[1] * w * U * f,
              -v[0] * h * U * f,
              v[1] * h * U * f,
              cx + p[0] * U * f,
              fy - (p[1] + 0.88) * U * f,
            ];
            M = M.map((x, j) => mix(x, t[j], q));
            al = mix(al, nn[2] > 0 ? 0.5 + 0.5 * nn[2] + 0.25 * pu : 0.05, q);
            z = nn[2] * q;
          } else al *= 1 - q;
        }
        if (al > 0.01) D.push([z, M, al, s]);
      }
    D.sort((a, b) => a[0] - b[0]);
    for (const [, M, al, s] of D) {
      c.setTransform(
        M[0] / s.im.width,
        M[1] / s.im.width,
        M[2] / s.im.height,
        M[3] / s.im.height,
        M[4] - (M[0] + M[2]) / 2,
        M[5] - (M[1] + M[3]) / 2,
      );
      c.globalAlpha = cl(al * (1 - 0.86 * spot));
      c.drawImage(s.im, 0, 0);
    }
    if (m > 0.02 && !RM) {
      // wet floor
      c.setTransform(1, 0, 0, 1, 0, 0);
      const h = H - fy;
      c.globalAlpha = 0.2 * m * (1 - spot);
      c.save();
      c.translate(0, fy * 2);
      c.scale(1, -1);
      c.drawImage(cv, W * 0.2, fy - h * 1.0, W * 0.6, h, W * 0.2, fy - h * 1.0, W * 0.6, h);
      c.restore();
    }
    if (big) {
      const { all } = big,
        wr = Math.max(...all.map((s) => (s.st ? 1.1 + Math.min(1.9, s.len * 0.22) : 1.3))),
        out = ss(wr + 2.6, wr + 3.5, e),
        pop = e > wr ? 1 + 0.05 * Math.exp(-(e - wr) * 7) : 1,
        rows = all.length > 3 ? 2 : 1,
        cols = Math.ceil(all.length / rows),
        code_ = codeBox(),
        edge = code_ ? code_[0] + code_[2] + H * 0.04 : W * 0.06, // everything stays clear of the code
        mid = cols > 1 ? (edge + W * 0.96) / 2 : W / 2,
        cell = cols > 1 ? (W * 0.96 - edge) / cols : W * 0.76,
        most = Math.min(W * 0.86, 2 * (mid - edge));
      all.forEach((s, i) => {
        const row = Math.floor(i / cols),
          across = Math.min(cols, all.length - row * cols),
          k = Math.min((cell * 0.86) / s.asp, H * (rows > 1 ? 0.27 : 0.46)),
          [wx, wy, ww, wh] = slot(i, Math.max(n + all.length, 24)),
          kk = mix(k, Math.min(ww / s.asp, wh), out),
          x = mix(mid + ((i % cols) - (across - 1) / 2) * cell, wx, out),
          y = mix(H * (0.42 + (row - (rows - 1) / 2) * 0.32), wy, out);
        c.setTransform(1, 0, 0, 1, x, y);
        c.globalAlpha = 1;
        let tip = null;
        c.save();
        c.scale(pop, pop);
        c.translate((-kk * s.asp) / 2, -kk / 2);
        if (s.st) {
          c.strokeStyle = "#ff5a3c";
          c.globalAlpha = 0.3;
          ink(c, s, 0, 0, kk, kk * 0.075, (e / wr) * s.len);
          c.globalAlpha = 1;
          c.strokeStyle = "#fff6ea";
          tip = ink(c, s, 0, 0, kk, kk * 0.026, (e / wr) * s.len);
        } else {
          c.beginPath();
          c.rect(0, 0, kk * s.asp * cl(e / wr), kk);
          c.clip();
          c.drawImage(s.im, 0, 0, kk * s.asp, kk);
        }
        if (tip && e < wr) {
          const tx = tip[0] * kk * s.asp,
            ty = tip[1] * kk,
            r = kk * 0.34,
            q = c.createRadialGradient(tx, ty, 0, tx, ty, r);
          q.addColorStop(0, "#fffc");
          q.addColorStop(0.12, "#ffd9b088");
          q.addColorStop(1, "#ff400000");
          c.fillStyle = q;
          c.fillRect(tx - r, ty - r, r * 2, r * 2);
        }
        c.restore();
      });
      c.setTransform(1, 0, 0, 1, 0, 0);
      const na = ss(wr, wr + 0.25, e) * (1 - ss(wr + 2.4, wr + 2.8, e));
      if (na > 0) {
        let z = H * 0.085;
        c.textAlign = "center";
        c.fillStyle = "#fff";
        try {
          c.letterSpacing = -z * 0.06 + "px";
        } catch (_) {}
        c.font = `800 ${z}px GeistMonoX,monospace`;
        const names = all.map((s) => s.name || "Somebody"),
          who =
            names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0],
          tx = who + (all[0].here ? (names.length > 1 ? " are here." : "'s here.") : " signed."),
          mw = c.measureText(tx).width;
        if (mw > most) c.font = `800 ${(z *= most / mw)}px GeistMonoX,monospace`;
        c.globalAlpha = na;
        c.fillText(tx, mid, H * (rows > 1 ? 0.86 : 0.8));
        c.globalAlpha = 1;
      }
      if (e > wr + 3.5) {
        sigs.unshift(...all);
        last = all;
        big = null;
        bigAt = now + REST;
      }
    }
    if (card) drawCard();
    const flood = card && card.k === "words";
    document.body.style.color = flood && now - card.t > -0.2 ? card.f[1] : "";
    const box = codeBox();
    if (box && !flood && !(card && card.k === "film")) {
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.globalAlpha = 1;
      c.drawImage(qr, ...box);
      const z = H * 0.026;
      c.font = `800 ${z}px GeistMonoX,monospace`;
      c.letterSpacing = -z * 0.05 + "px";
      c.textAlign = "left";
      c.fillStyle = "#fff6ea";
      c.fillText("Say something.", box[0] + z * 0.4, box[1] - z * 2.1);
      c.fillText("It goes up here.", box[0] + z * 0.4, box[1] - z * 0.85);
    }
    if (fr % 20 == 1) {
      const count = `${n + queue.length + (big ? big.all.length : 0)} signed`;
      document.querySelector("#ct").textContent = trouble ? `${count}, ${trouble}` : count;
    }
  }
  requestAnimationFrame(frame);
  poll(true);

  /* everyone who signed (minus anyone hidden) on one sheet, A2 at 300 dots an inch, ready to print. most signatures first come, first placed */
  async function poster() {
    const W = 4961,
      H = 7016,
      k = document.createElement("canvas");
    k.width = W;
    k.height = H;
    const g = k.getContext("2d"),
      m = 330,
      top = 1180,
      bot = H - 420,
      all = sigs,
      n = all.length;
    if (!n) return;
    await document.fonts.load("800 100px GeistMonoX");
    const q = g.createRadialGradient(W / 2, H * 0.4, 0, W / 2, H * 0.4, H * 0.72);
    q.addColorStop(0, "#8a0f0a");
    q.addColorStop(0.55, "#3a0605");
    q.addColorStop(1, "#0b0303");
    g.fillStyle = q;
    g.fillRect(0, 0, W, H);
    g.fillStyle = "#fff6ea";
    g.textAlign = "left";
    g.font = "800 520px GeistMonoX,monospace";
    g.letterSpacing = "-36px";
    g.fillText("Shiny Shokoto", m - 20, 770, W - 2 * m + 20);
    g.font = "600 118px GeistMonoX,monospace";
    g.letterSpacing = "-6px";
    g.fillText("Friday 22 January 2027, London", m, 980);
    g.textAlign = "right";
    g.fillText("milk & henny", W - m, H - m * 0.62);
    g.textAlign = "left";
    g.fillText(n + " of you", m, H - m * 0.62);
    const cols = Math.max(2, Math.round(Math.sqrt((n * (W - 2 * m)) / (bot - top) / 2))),
      rows = Math.ceil(n / cols),
      cw = (W - 2 * m) / cols,
      ch = (bot - top) / rows;
    all.forEach((s, i) => {
      const r = Math.floor(i / cols),
        c0 = i % cols,
        last_ = r === rows - 1 ? (cols - (n - r * cols)) / 2 : 0,
        h = Math.min((cw * 0.84) / s.asp, ch * 0.8),
        w = h * s.asp;
      g.save();
      g.translate(m + (c0 + last_ + 0.5) * cw, top + (r + 0.5) * ch);
      g.rotate((rnd(i + 5) - 0.5) * 0.14);
      g.translate(-w / 2, -h / 2);
      if (s.st) {
        g.strokeStyle = "#fff6ea";
        ink(g, s, 0, 0, h, h * 0.05);
      } else g.drawImage(s.im, 0, 0, w, h);
      g.restore();
    });
    const b = await new Promise((r) => k.toBlob(r, "image/png")),
      a = document.createElement("a");
    a.href = URL.createObjectURL(b);
    a.download = "shiny-shokoto-signatures.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 9000);
  }
  /* ---------- whoever is running it ---------- */
  function key(k) {
    if (k == "a") {
      bigAt = 0;
      arrive();
    } else if (k == "d") flip();
    else if (k == "s") song();
    else if (k == "f")
      document.fullscreenElement
        ? document.exitFullscreen()
        : document.documentElement.requestFullscreen?.();
    else if (k == "p") poster();
    else if (k == "w") show("words");
    else if (k == "n") show("note");
    else if (k == "v") films.length ? show("film") : picker.click();
    else if (k == "+") picker.click();
    else if (k == "x") {
      const s = big ? big.all : card && card.k === "note" ? { note: card.q.id } : last;
      if (!s) return;
      if (s.note) {
        notes = notes.filter((q) => q.id !== s.note);
        if (card && card.k === "note" && card.q.id === s.note) card = null;
      } else if (big) big = null;
      else sigs = sigs.filter((q) => !s.includes(q));
      last = null;
      for (const gone of s.note ? [{ kind: "note", id: s.note }] : s.map(({ id }) => ({ id })))
        fetch(door, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...gone, hidden: true }),
        })
          .then((response) => {
            if (!response.ok) throw new Error(String(response.status));
          })
          .catch(() => (trouble = "that one didn't hide, try again"));
    } else if (k == " ") {
      const t = performance.now() / 1000;
      if (t - (taps.at(-1) || 0) > 2) taps = [];
      taps.push(t);
      taps = taps.slice(-9);
      if (taps.length > 3) {
        const nb = cl((60 * (taps.length - 1)) / (t - taps[0]), 60, 200),
          o = beat();
        bpm = nb;
        b0 = t - (Math.round(o) * 60) / bpm;
      }
    }
  }
  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.repeat) return;
    const k = e.key.toLowerCase();
    if ("adsfxpwnv+ ".includes(k)) {
      e.preventDefault();
      key(k);
    }
  });
  document.querySelectorAll("#hp button").forEach(
    (b) =>
      (b.onclick = () => {
        key(b.dataset.k);
        b.blur();
      }),
  );
  let it = 0;
  const awake = () => {
    document.body.classList.remove("idle");
    clearTimeout(it);
    it = setTimeout(() => document.body.classList.add("idle"), 3500);
  };
  document.fonts.load("800 100px GeistMonoX");
  addEventListener("pointermove", awake);
  addEventListener("pointerdown", awake);
  awake();
  window.wall = {
    key,
    arrive,
    get n() {
      return sigs.length;
    },
    get dance() {
      return dance;
    },
    show,
    addFilms,
    get card() {
      return card;
    },
    get big() {
      return big;
    },
    beat,
    get bpm() {
      return bpm;
    },
    flip,
    set at(b) {
      danceB = beat() - b + 8;
    },
  };
})();
