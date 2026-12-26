(() => {
  const $ = (s) => document.querySelector(s);
  let tracks = JSON.parse($("#initial").textContent),
    visible = [],
    picked,
    listing = false,
    busy = false,
    revision = 0;
  const norm = (s) =>
    s
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[^\p{L}\p{N}]/gu, "");
  /* How far what they've typed so far is from being somewhere in a name: 0 if it's there, a letter or two of
     slack once there's enough to go on, 9 if it isn't. The server has the last word on what counts as the same song. */
  function slips(typed, name) {
    if (name.includes(typed)) return 0;
    const most = typed.length < 4 ? 0 : typed.length < 8 ? 1 : 2;
    if (!most) return 9;
    let last = Array(name.length + 1).fill(0); // it may start anywhere
    for (let i = 1; i <= typed.length; i++) {
      const row = [i];
      for (let j = 1; j <= name.length; j++)
        row[j] = Math.min(
          last[j] + 1,
          row[j - 1] + 1,
          last[j - 1] + (typed[i - 1] === name[j - 1] ? 0 : 1),
        );
      last = row;
    }
    const least = Math.min(...last); // and end anywhere
    return least <= most ? least : 9;
  }
  const slots = [
    [7, 42, 146, 39],
    [169, 42, 117, 38],
    [303, 39, 109, 26],
    [12, 87, 103, 27],
    [131, 88, 156, 30],
    [300, 87, 113, 29],
    [6, 124, 122, 32],
    [144, 124, 127, 28],
    [284, 125, 126, 26],
    [14, 162, 119, 31],
    [287, 165, 122, 36],
    [3, 206, 133, 40],
    [288, 206, 126, 29],
    [9, 242, 130, 24],
    [280, 249, 129, 33],
    [3, 283, 117, 33],
    [131, 293, 144, 27],
    [288, 285, 125, 25],
    [14, 335, 161, 37],
    [195, 330, 89, 32],
    [299, 332, 108, 36],
    [9, 382, 129, 33],
    [152, 382, 142, 36],
    [310, 379, 94, 26],
  ];
  const art = $("#art");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let stroke,
    frame,
    last,
    suppressTap = false;
  const waves = [];
  // Keep the original text for kerning, navigation and hit testing. During a
  // gesture, position glyphs in the font's own units, then restore normal layout.
  let runs = [];
  function scatter() {
    if (runs.length) return;
    runs = Array.from(document.querySelectorAll("#words .title"), (node) => {
      const width = Number(node.getAttribute("textLength"));
      node.removeAttribute("textLength");
      return {
        node,
        width,
        x: Number(node.getAttribute("x")),
        y: Number(node.getAttribute("y")),
        transform: node.getAttribute("transform"),
      };
    });
    for (const run of runs) {
      const { node, x, y, width } = run;
      run.scale = width / Math.max(1, node.getComputedTextLength());
      const count = node.getNumberOfChars();
      const height = parseFloat(node.style.fontSize);
      run.letters = Array.from({ length: count }, (_, i) => {
        const start = node.getStartPositionOfChar(i).x - x;
        const end = node.getEndPositionOfChar(i).x - x;
        return {
          start,
          x: x + (start + end) * 0.5 * run.scale,
          y: y - height * 0.35,
          tx: 0,
          ty: 0,
          vx: 0,
          vy: 0,
        };
      });
    }
    for (const r of runs)
      r.node.setAttribute(
        "transform",
        (r.transform || "") + " translate(" + r.x + " " + r.y + ") scale(" + r.scale + " 1)",
      );
  }
  function restore() {
    for (const r of runs) {
      r.node.setAttribute("x", r.x);
      r.node.setAttribute("y", r.y);
      r.node.removeAttribute("rotate");
      if (r.transform) r.node.setAttribute("transform", r.transform);
      else r.node.removeAttribute("transform");
      r.node.setAttribute("textLength", r.width);
    }
    runs = [];
  }
  function flow(now) {
    const dt = Math.min(0.032, (now - last) / 1000 || 0.016);
    last = now;
    let active = false;
    const finger = stroke?.drag && !reduced.matches ? stroke : null;
    if (
      finger &&
      (!finger.ring ||
        (now - finger.ring > 85 && Math.hypot(finger.x - finger.rx, finger.y - finger.ry) > 18))
    ) {
      finger.ring = now;
      finger.rx = finger.x;
      finger.ry = finger.y;
      const ring = document.createElementNS(art.namespaceURI, "circle");
      ring.setAttribute("cx", finger.x);
      ring.setAttribute("cy", finger.y);
      $("#ripples").append(ring);
      waves.push({ x: finger.x, y: finger.y, at: now, ring });
    }
    while (waves.length && (reduced.matches || now - waves[0].at > 620))
      waves.shift().ring.remove();
    for (const wave of waves) {
      wave.radius = (now - wave.at) * 0.32;
      wave.ring.setAttribute("r", wave.radius * 0.57);
      wave.ring.setAttribute("opacity", 0.65 * (1 - wave.radius / 200) ** 2);
    }
    if (finger || waves.length) scatter();
    const decay = Math.exp(-15 * dt);
    for (const run of runs) {
      const xs = [],
        ys = [],
        angles = [];
      for (const p of run.letters) {
        let x = 0,
          y = 0;
        if (finger) {
          const dx = p.x - finger.x,
            dy = p.y - finger.y;
          const distance = Math.hypot(dx, dy);
          const push = 55 * Math.max(0, 1 - distance / 92) ** 2;
          x = (push * dx) / Math.max(9, distance) + finger.vx * push * 0.017;
          y = (push * dy) / Math.max(9, distance) + finger.vy * push * 0.017;
        }
        for (const wave of waves) {
          const dx = p.x - wave.x,
            dy = p.y - wave.y;
          const d = Math.max(1, Math.hypot(dx, dy));
          const phase = (d - wave.radius) / 32;
          if (Math.abs(phase) > 2) continue;
          const swell =
            9 * Math.cos(phase * 2) * Math.exp(-phase * phase) * (1 - wave.radius / 200);
          x += (dx / d) * swell;
          y += (dy / d) * swell;
        }

        p.vx = (p.vx + (x - p.tx) * 360 * dt) * decay;
        p.vy = (p.vy + (y - p.ty) * 360 * dt) * decay;
        p.tx += p.vx * dt;
        p.ty += p.vy * dt;
        if (
          !reduced.matches &&
          Math.abs(p.tx) + Math.abs(p.ty) + 0.05 * (Math.abs(p.vx) + Math.abs(p.vy)) > 0.06
        ) {
          active = true;
        } else {
          p.tx = p.ty = p.vx = p.vy = 0;
        }
        // Keep letters in reading order, even during a fast sweep.
        const shift = 3 * Math.tanh(p.tx / 15);
        xs.push((p.start + shift / run.scale).toFixed(2));
        ys.push((5 * Math.tanh(p.ty / 12)).toFixed(2));
        angles.push((7 * Math.tanh((p.tx + p.ty * 0.35) / 14)).toFixed(1));
      }
      run.node.setAttribute("x", xs.join(" "));
      run.node.setAttribute("y", ys.join(" "));
      run.node.setAttribute("rotate", angles.join(" "));
    }
    if (finger) {
      finger.vx *= decay;
      finger.vy *= decay;
    }
    frame = active || waves.length ? requestAnimationFrame(flow) : 0;
    if (!frame) restore();
  }
  art.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    suppressTap = false;
    stroke = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      box: art.getBoundingClientRect(),
    };
  });
  art.addEventListener("pointermove", (e) => {
    if (e.pointerId !== stroke?.id) return;
    if (!stroke.drag) {
      if (Math.hypot(e.clientX - stroke.startX, e.clientY - stroke.startY) < 8) return;
      stroke.drag = suppressTap = true;
      art.setPointerCapture(e.pointerId);
      close();
    }

    stroke.vx = Math.min(28, Math.max(-28, e.clientX - stroke.startX));
    stroke.vy = Math.min(28, Math.max(-28, e.clientY - stroke.startY));
    stroke.startX = e.clientX;
    stroke.startY = e.clientY;
    stroke.x = ((e.clientX - stroke.box.left) * 420) / stroke.box.width;
    stroke.y = ((e.clientY - stroke.box.top) * 400) / stroke.box.height;
    if (!frame && !reduced.matches) {
      last = undefined;
      frame = requestAnimationFrame(flow);
    }
  });
  function lift(e) {
    if (e.type === "lostpointercapture" && e.target !== art) return;
    if (e.pointerId === stroke?.id) stroke = null;
  }
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
    window.addEventListener(event, lift);
  art.addEventListener(
    "click",
    (e) => {
      if ((suppressTap || picked) && e.detail) {
        close();
        e.stopPropagation();
        suppressTap = false;
      }
    },
    true,
  );
  const measure = document.createElement("canvas").getContext("2d");
  const segments = Intl.Segmenter && new Intl.Segmenter(undefined, { granularity: "grapheme" });
  function draw(fresh) {
    const previous = new Map(visible.map((t) => [t.id, t.n]));
    const oldOrder = visible.map((t) => t.id);
    // Break ties by an editorial order, without counting the original list as votes.
    const opening = [
      "Azonto",
      "Loketo",
      "Skelewu",
      "Gasolina",
      "Amapiano",
      "uValo",
      "Jogodo",
      "Mopepe",
      "4 Kampé",
      "Ojuelegba",
      "Oliver Twist",
      "iPlan",
      "Charger",
      "Awe Mah",
      "WORSHIP",
      "ONOME",
      "FOMO",
      "Foreplay",
      "Gratitude",
      "BELE",
      "Pilé",
      "Free Me",
      "Chanel",
      "Yo Voy",
    ];
    const rank = (t) => (opening.includes(t.t) ? opening.indexOf(t.t) : opening.length);
    const sorted = [...tracks].sort((a, b) => b.n - a.n || rank(a) - rank(b));
    visible = sorted.slice(0, slots.length);
    const newest = sorted.find((t) => t.id === fresh);
    if (newest && !visible.includes(newest)) {
      visible.pop();
      visible.splice(Math.min(12, visible.length), 0, newest);
    }

    restore();
    $("#words").classList.toggle("settled", $("#words").childElementCount > 0);
    $("#words").replaceChildren();

    // Adjacent rows share an edge. Reserve space for the central disc,
    // letter descenders and the gentle pulse on a vote.
    const edges = [0, 55, 94, 132, 172, 213, 255, 302, 346, 398];
    const fitted = [];
    slots.forEach(([x, y, w, z], i) => {
      const t = visible[i];
      if (!t) return;
      const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      const radius = Math.hypot(x + w / 2 - 210, y - z / 2 - 200);
      g.style.setProperty("--lag", 40 + radius * 1.25 + "ms");
      g.style.setProperty("--period", 1.5 + (i % 5) * 0.17 + "s");

      if (t.id === fresh || (previous.has(t.id) && t.n > previous.get(t.id)))
        g.classList.add("fresh");
      else if (previous.size && (oldOrder[i] !== t.id || previous.get(t.id) !== t.n))
        g.classList.add("changed");
      const score = Math.sqrt(t.n / Math.max(sorted[0].n, 1));
      const leader = t.n > 0 && i < 3;
      const serif = !leader && [1, 3, 6, 9, 12, 15, 17, 18, 20, 22].includes(i);
      const weight = Math.round(leader ? 560 + score * 340 : 815 + score * 85);
      const ceiling = i < 3 ? 39 : i < 15 ? 30 : 34;
      const size = leader ? 19 + 6 * score : Math.min(ceiling, Math.max(23, z * 0.94) + score * 5);
      const el = document.createElementNS(art.namespaceURI, "text");
      el.classList.add("title");
      el.style.font = serif
        ? "italic " + (score > 0.85 ? 700 : 400) + " " + size + "px Georgia"
        : weight + " " + size + "px Geist";
      el.style.letterSpacing = leader ? "-.035em" : "-.05em";
      const label = t.t.replace(/ *\(.+\)$/, "") || t.t;
      // Fit within this slot's own envelope, including the peak of the pulse.
      // Truncate on a grapheme boundary before letters get too thin to read.
      // Leave room for italic overhang and colour emoji side bearings.
      const inset = /\p{Extended_Pictographic}/u.test(label) ? 24 : serif ? 7 : 0;
      const width = leader ? w - 8 : (w - inset) * (0.94 + score * 0.045);
      let display = serif || leader ? label : label.toUpperCase();
      measure.font = el.style.font;
      if (measure.measureText(display).width > width * 1.55) {
        display = label;
        const fit = Math.max(
          19,
          Math.min(size, (size * width * 1.55) / Math.max(1, measure.measureText(label).width)),
        );
        el.style.fontSize = fit + "px";
        measure.font = el.style.font;
      }
      let short = display;
      if (measure.measureText(display).width > width * 1.65) {
        short = "";
        for (const { segment } of segments?.segment(display) ??
          Array.from(display, (segment) => ({ segment }))) {
          if (short && measure.measureText(short + segment + "…").width > width * 1.65) break;
          short += segment;
        }
        short += "…";
      }
      el.textContent = short;
      const length = Math.min(width, measure.measureText(short).width * (leader ? 1.28 : 1.6));
      const left = x + (w - length) / 2;
      const baseline = leader ? 27 : y;
      el.setAttribute("x", left);
      el.setAttribute("y", baseline);
      el.setAttribute("textLength", length);
      el.setAttribute("lengthAdjust", "spacingAndGlyphs");
      if ([4, 11, 23].includes(i)) el.classList.add("accent");
      if (!leader)
        el.setAttribute(
          "transform",
          "rotate(" + [-2, 2, -2, 1.5][i % 4] + " " + (x + w / 2) + " " + y + ")",
        );
      if (leader) el.classList.add("hot");
      else if (t.mine) el.classList.add("mine");
      if (leader) {
        const pill = document.createElementNS(art.namespaceURI, "rect");
        for (const [k, v] of Object.entries({
          x: x - 3,
          y: 3,
          width: w + 6,
          height: 51,
          rx: 9,
          fill: "#3a0610",
        }))
          pill.setAttribute(k, v);
        const votes = document.createElementNS(art.namespaceURI, "text");
        votes.setAttribute("x", x + w / 2);
        votes.setAttribute("y", 47);
        votes.setAttribute("text-anchor", "middle");
        votes.classList.add("tally");
        votes.textContent = "♥ " + t.n;
        g.append(pill, votes);
      }
      if (!leader) {
        const row = edges.findIndex((edge) => edge > y);
        fitted.push({
          el,
          center: (edges[row - 1] + edges[row]) / 2,
          room: edges[row] - edges[row - 1] - 8,
        });
      }
      g.setAttribute("role", "button");
      g.setAttribute("aria-label", t.t + ", " + credit(t) + (t.mine ? ", Your pick" : ""));
      g.setAttribute("tabindex", "0");
      g.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          select(t);
        }
      };

      g.style.cursor = "pointer";
      g.onclick = () => select(t);
      g.append(el);
      $("#words").append(g);
    });
    // Batch SVG measurements before writing so the browser lays out once.
    const bounds = fitted.map(({ el }) => el.getBBox());
    fitted.forEach(({ el, center, room }, i) => {
      const box = bounds[i];
      const scale = Math.min(1, room / Math.max(1, box.height));
      const baseline = Number(el.getAttribute("y"));
      el.style.fontSize = parseFloat(el.style.fontSize) * scale + "px";
      el.setAttribute("y", center + (baseline - box.y - box.height / 2) * scale);
    });
  }
  const form = $("form"),
    title = $("#title"),
    artist = $("#artist"),
    status = $("#status"),
    submit = $("#submit");
  const credit = (t) => [t.a, t.n + " request" + (t.n === 1 ? "" : "s")].filter(Boolean).join(", ");
  const vinyl = $(".vinyl");
  let turn,
    rotation = 0,
    speed = 0,
    spinFrame,
    previous;
  function paintDisc() {
    vinyl.style.rotate = rotation + "rad";
  }
  function coast(now) {
    const dt = Math.max(0, Math.min(48, now - previous));
    previous = now;
    rotation += speed * dt;
    speed *= Math.exp(-dt / 410);
    paintDisc();
    if (Math.abs(speed) > 0.00012 && !reduced.matches) spinFrame = requestAnimationFrame(coast);
  }
  function launch(velocity) {
    cancelAnimationFrame(spinFrame);
    speed = velocity;
    previous = performance.now();
    if (!reduced.matches) spinFrame = requestAnimationFrame(coast);
  }
  const angle = (e) => Math.atan2(e.clientY - turn.y, e.clientX - turn.x);
  vinyl.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    cancelAnimationFrame(spinFrame);
    const box = vinyl.getBoundingClientRect();
    turn = {
      id: e.pointerId,
      x: box.left + box.width / 2,
      y: box.top + box.height / 2,
      time: e.timeStamp,
    };
    turn.angle = angle(e);
    speed = 0;
    vinyl.setPointerCapture(e.pointerId);
  };
  vinyl.onpointermove = (e) => {
    if (e.pointerId !== turn?.id) return;
    const a = angle(e);
    const diff = a - turn.angle;
    const step = Math.atan2(Math.sin(diff), Math.cos(diff));
    rotation += step;
    speed = Math.max(-0.032, Math.min(0.032, step / Math.max(8, e.timeStamp - turn.time)));
    turn.distance = (turn.distance || 0) + Math.abs(step);
    turn.angle = a;
    turn.time = e.timeStamp;
    paintDisc();
  };
  vinyl.onpointerup = (e) => {
    if (e.pointerId !== turn?.id) return;
    if (turn.distance > 0.08) launch(e.timeStamp - turn.time < 100 ? speed : 0);
    else if (reduced.matches) {
      rotation += Math.PI / 3;
      paintDisc();
    } else launch(0.018);
    turn = null;
  };
  vinyl.onlostpointercapture = () => {
    turn = null;
  };
  vinyl.onclick = (e) => {
    if (e.detail === 0) {
      if (reduced.matches) {
        rotation += Math.PI / 3;
        paintDisc();
      } else launch(0.018);
    }
  };
  let opener;
  function select(t) {
    if (!picked) opener = document.activeElement;
    picked = t;
    launch(0.011);
    $("#matches").hidden = true;
    $("#detail").hidden = false;
    $("#detail strong").textContent = t.t;
    $("#detail p").textContent = t.a;
    $("#side").textContent = t.mine ? "♥ Your pick" : "✳ Shiny Shokoto";
    $("#detail").classList.toggle("chosen", t.mine);
    $("#votes").textContent = t.n + " vote" + (t.n === 1 ? "" : "s");
    $(".pick").textContent = t.mine ? "Remove my request" : "♥  Vote for this song";
    $(".pick").focus({ preventScroll: true });
  }
  function close() {
    if (!picked) return;
    cancelAnimationFrame(spinFrame);
    turn = null;
    picked = null;
    $("#detail").hidden = true;
    if (opener?.isConnected && opener.matches(":focus-visible, [tabindex],button"))
      opener.focus({ preventScroll: true });
  }
  $("#close").onclick = close;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      close();
      $("#matches").hidden = true;
    }
  });
  function rows(node, items) {
    node.replaceChildren();
    for (const t of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "song";
      b.innerHTML = "<span><strong></strong></span><b></b>";
      b.querySelector("strong").textContent = t.t;
      b.firstChild.append(t.a);
      b.lastChild.textContent = (t.mine ? "♥ " : "♡ ") + t.n;
      b.setAttribute("aria-label", t.t + ", " + credit(t) + (t.mine ? ", your pick" : ""));
      b.onclick = () => select(t);
      node.append(b);
    }
  }
  function songList() {
    const list = $("#list");
    list.replaceChildren();
    for (const [heading, items] of [
      ["Your picks", tracks.filter((t) => t.mine)],
      ["All songs", tracks.filter((t) => !t.mine)],
    ]) {
      if (!items.length) continue;
      const label = document.createElement("h2");
      label.textContent = heading;
      const group = document.createElement("div");
      rows(group, items);
      const block = document.createElement("div");
      block.className = items[0].mine ? "picks" : "catalogue";
      block.append(label, group);
      list.append(block);
    }
  }
  function show(l) {
    listing = l;
    close();
    $("#matches").hidden = true;
    $("#list").hidden = !l;
    $("#art").style.visibility = l ? "hidden" : "visible";
    $("#all").setAttribute("aria-expanded", String(l));
    $("#all").title = l ? "Back to cloud" : "All songs and your picks";
    $("#all").setAttribute("aria-label", $("#all").title);
    if (l) songList();
  }
  $("#all").onclick = () => show(!listing);
  const music = $("#music");
  $("#sound").onclick = $("#badge").onclick = async () => {
    if (!music.paused) {
      music.pause();
      $("#art").classList.remove("playing");
      $("#sound").setAttribute("aria-pressed", "false");
      return;
    }
    try {
      await music.play();
      $("#art").classList.add("playing");
      $("#sound").setAttribute("aria-pressed", "true");
    } catch {
      status.textContent = "Sound unavailable. Try again later.";
    }
  };
  title.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      artist.focus();
    }
  });
  // Mobile Safari can shrink only the visual viewport while the keyboard is up.
  // Give the page room to scroll and keep both fields and the action above it.
  function fitForm() {
    const view = window.visualViewport;
    if (!form.contains(document.activeElement)) {
      document.body.style.removeProperty("--keyboard");
      return;
    }
    const height = view?.height ?? innerHeight;
    const edge = height + (view?.offsetTop ?? 0);
    document.body.style.setProperty("--keyboard", Math.max(0, innerHeight - height) + "px");
    const { top, bottom } = form.getBoundingClientRect();
    const delta = Math.min(bottom - edge + 8, top - (view?.offsetTop ?? 0) - 8);
    if (delta > 1) window.scrollBy(0, delta);
  }
  form.addEventListener("focusin", fitForm);
  form.addEventListener("focusout", () => requestAnimationFrame(fitForm));
  window.visualViewport?.addEventListener("resize", fitForm);
  new ResizeObserver(fitForm).observe(form);
  function ready() {
    const ok = Boolean(title.value.trim() && artist.value.trim());
    $("#reveal").classList.toggle("ready", ok);
    submit.disabled = busy || !ok;
    $(".pick").disabled = busy;
  }
  form.oninput = () => {
    close();
    ready();
    const q = norm(title.value),
      a = norm(artist.value);
    const near = (t) => slips(q, norm(t.t)) + slips(a, norm(t.a));
    const matches =
      q || a
        ? tracks
            .map((t) => [near(t), t])
            .filter(([n]) => n < 9)
            .sort((x, y) => x[0] - y[0])
            .slice(0, 2)
            .map(([, t]) => t)
        : [];
    rows($("#matches"), matches);
    $("#matches").hidden = !matches.length;
  };
  async function save(body) {
    if (busy) return;
    busy = true;
    revision++;
    ready();
    status.textContent = "Saving…";
    try {
      const res = await fetch("/songs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        try {
          localStorage.setItem(
            "shokoto-song",
            JSON.stringify({ body, until: Date.now() + 1200000 }),
          );
        } catch {}
        location.assign("/access?returnTo=%2Fsongs%3Fresume%3D1");
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        close();
        status.textContent = data.error || "Please try again.";
        return;
      }
      tag = null;
      tracks = data.songs;
      form.reset();
      show(false);
      draw(body.remove ? null : data.id);
      if (!body.remove && !reduced.matches && !art.classList.contains("playing")) {
        for (const motion of $("#badge").getAnimations({ subtree: true })) {
          if (["shuffle", "step", "toe", "flick", "twinkle"].includes(motion.animationName)) {
            motion.currentTime = 0;
            motion.play();
          }
        }
      }
      status.textContent = body.remove
        ? "Request removed."
        : "You requested " + tracks.find((t) => t.id === data.id).t + " ✓";
    } catch {
      close();
      status.textContent = "Couldn’t confirm that. Check the list or try again.";
    } finally {
      busy = false;
      ready();
    }
  }
  $(".pick").onclick = () => {
    if (picked) save({ id: picked.id, remove: picked.mine });
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    const existing = tracks.find(
      (t) => norm(t.t) === norm(title.value) && norm(t.a) === norm(artist.value),
    );
    if (existing) {
      select(existing);
      return;
    }
    save({ title: title.value.trim(), artist: artist.value.trim() });
  };
  let controller, timer, tag;
  // Spread refreshes out even when everyone opens the same announcement.
  const scheduleRefresh = () => setTimeout(refresh, 13000 + Math.random() * 4000);
  async function refresh() {
    const seen = revision;
    let again = true;
    try {
      if (
        document.hidden ||
        stroke ||
        frame ||
        picked ||
        busy ||
        form.contains(document.activeElement)
      )
        return;
      controller = new AbortController();
      const response = await fetch("/songs?tracks=1", {
        signal: controller.signal,
        headers: tag ? { "If-None-Match": tag } : {},
      });
      if (response.status === 304) return;
      if (!response.ok) {
        again = response.status >= 500;
        return;
      }
      const data = await response.json();
      if (
        seen !== revision ||
        frame ||
        stroke ||
        picked ||
        busy ||
        form.contains(document.activeElement)
      )
        return;
      const first = !tag;
      tag = response.headers.get("ETag");
      if (first && JSON.stringify(data.songs) === JSON.stringify(tracks)) return;
      tracks = data.songs;
      if (listing) songList();
      draw();
    } catch {
    } finally {
      if (again) timer = scheduleRefresh();
    }
  }
  window.addEventListener("pagehide", () => {
    controller?.abort();
    clearTimeout(timer);
  });
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) {
      clearTimeout(timer);
      timer = scheduleRefresh();
    }
  });
  timer = scheduleRefresh();
  // Measure after the variable font loads, with a fallback for slow connections.
  Promise.race([
    document.fonts.load("750 22px Geist"),
    new Promise((resolve) => setTimeout(resolve, 350)),
  ])
    .catch(() => {})
    .then(() => {
      if (!visible.length) draw();
    });
  ready();
  if (location.search === "?resume=1" && $("main").dataset.signedIn === "true") {
    history.replaceState(null, "", "/songs");
    try {
      const draft = JSON.parse(localStorage.getItem("shokoto-song") || "null");
      localStorage.removeItem("shokoto-song");
      if (draft?.until > Date.now()) {
        const t = tracks.find((song) => song.id === draft.body.id);
        if (t) select(t);
        else if (draft.body.title) {
          title.value = draft.body.title;
          artist.value = draft.body.artist;
          ready();
        }
        status.textContent = "You’re signed in. Confirm your request.";
      }
    } catch {}
  }
})();
