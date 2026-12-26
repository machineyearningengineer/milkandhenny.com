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
    [131, 291, 144, 27],
    [288, 285, 125, 25],
    [14, 334, 161, 37],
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
    runs = Array.from(document.querySelectorAll("#words text"), (node) => {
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
        xs.push((p.start + p.tx / run.scale).toFixed(2));
        ys.push(p.ty.toFixed(2));
        angles.push((p.tx * 0.65 + p.ty * 0.23).toFixed(1));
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
  function draw(fresh) {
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
      visible = visible.filter((t) => t !== newest);
      visible.splice(Math.min(12, visible.length), 0, newest);
    }

    restore();
    $("#words").classList.toggle("settled", $("#words").childElementCount > 0);
    $("#words").replaceChildren();

    slots.forEach(([x, y, w, z], i) => {
      let t = visible[i];
      if (!t) return;
      const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      const radius = Math.hypot(x + w / 2 - 210, y - z / 2 - 200);
      g.style.setProperty("--lag", 40 + radius * 1.25 + "ms");
      g.style.setProperty("--dx", (210 - x - w / 2) * 0.18 + "px");
      g.style.setProperty("--dy", (200 - y) * 0.25 + "px");
      g.style.setProperty("--period", 1.5 + (i % 5) * 0.17 + "s");

      if (t.id === fresh) g.classList.add("fresh");
      z *= 0.97 + 0.08 * Math.min(1, t.n / Math.max(sorted[0].n, 1));
      let el = document.createElementNS("http://www.w3.org/2000/svg", "text");
      const serif = [1, 3, 6, 9, 12, 15, 17, 18, 20, 22].includes(i);
      let label = t.t.replace(/ *\(.+\)$/, "") || t.t;
      if (label.length > 14) label = label.slice(0, 12) + "…";
      el.textContent = serif ? label : label.toUpperCase();
      if (t.mine) z *= 1.02;
      el.style.font = serif ? "italic " + z + "px Georgia" : "900 " + z + "px Geist";
      el.style.letterSpacing = "-.05em";
      el.setAttribute("x", x);
      el.setAttribute("y", y);
      el.setAttribute("textLength", w);
      el.setAttribute("lengthAdjust", "spacingAndGlyphs");
      el.setAttribute("transform", "rotate(" + [-2, 1, -2, 2][i % 4] + " " + x + " " + y + ")");
      if (t.mine) el.classList.add("hot");
      if (t.n && i < 3) {
        const pill = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        for (const [k, v] of Object.entries({
          x: x - 4,
          y: 4,
          width: w + 8,
          height: 46,
          rx: 8,
          fill: "#3a0610",
        }))
          pill.setAttribute(k, v);
        g.append(pill);
        el.setAttribute("x", x + 4);
        el.setAttribute("textLength", w - 8);
        el.setAttribute("y", 36);
        el.removeAttribute("transform");
        el.style.font = "800 22px Geist";
        el.textContent = label + "  ♥ " + t.n;
        el.classList.add("hot");
      }
      g.setAttribute("role", "button");
      g.setAttribute("aria-label", t.t + " · " + credit(t) + (t.mine ? " · Your pick" : ""));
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
  }
  const form = $("form"),
    title = $("#title"),
    artist = $("#artist"),
    status = $("#status"),
    submit = $("#submit");
  const credit = (t) =>
    [t.a, t.n + " request" + (t.n === 1 ? "" : "s")].filter(Boolean).join(" · ");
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
      b.lastChild.textContent = (t.mine ? "♥ Yours · " : "♡ ") + t.n;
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
      list.append(label, group);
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
    const matches =
      q || a
        ? tracks.filter((t) => norm(t.t).includes(q) && norm(t.a).includes(a)).slice(0, 2)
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
      tracks = data.songs;
      form.reset();
      show(false);
      draw(body.remove ? null : data.id);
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
  let controller, timer;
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
      const response = await fetch("/songs?tracks=1", { signal: controller.signal });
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
        JSON.stringify(data.songs) === JSON.stringify(tracks)
      )
        return;
      tracks = data.songs;
      if (listing) songList();
      draw();
    } catch {
    } finally {
      if (again) timer = setTimeout(refresh, 15000);
    }
  }
  window.addEventListener("pagehide", () => {
    controller?.abort();
    clearTimeout(timer);
  });
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) {
      clearTimeout(timer);
      timer = setTimeout(refresh, 15000);
    }
  });
  timer = setTimeout(refresh, 15000);
  draw();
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
