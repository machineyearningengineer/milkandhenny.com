/* What you can do once you're in: film ten seconds of them dancing, or get Abel a present. The same code in every invitation.
   The clip is made in the browser from the live picture and the song. Nothing is uploaded or stored, so it can be made again any time.
   CUT is the edit, in beats of the song: "oh baby I love the way you shake your body" into the hip roll, then straight to the knees and the gbossa.
   Both sides of the cut sit on the same count of eight, so the song carries on through it. */
function afterParty(o) {
  const W = 720,
    H = 1280,
    CUT = [
      [21, 32],
      [48, 58],
    ],
    FROM = CUT[0][0],
    BPS = 121.6 / 60,
    cc = document.createElement("canvas");
  cc.width = W;
  cc.height = H;
  const x = cc.getContext("2d"),
    coarse = () => matchMedia("(pointer:coarse)").matches,
    t = (s) => (o.low ? s.toLowerCase() : s);
  let file = null,
    rec = null,
    wait = 0,
    jump = 0,
    b = o.button;
  if (o.at) {
    const row = document.createElement("div");
    row.className = "after " + (o.row || "");
    row.innerHTML = `<button type="button" class="${o.cls || ""}">${t("Make a clip")}<span>${t(" to post")}</span></button><button type="button" class="${o.cls || ""}">${t("Get me a present")}</button>`;
    o.at.insertAdjacentElement(o.where || "afterend", row);
    b = row.firstChild;
    const g = row.lastChild;
    const st = document.createElement("style");
    st.textContent = `.after{display:flex;gap:0 20px;white-space:nowrap}.after span{display:contents}@media(max-width:359px){.after span{display:none}}.after button{min-height:44px;font-size:15px;flex:none;padding:0;text-decoration:underline;text-underline-offset:4px;text-decoration-thickness:1px;color:inherit}
.gift-d{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;border:0;box-sizing:border-box;padding:32px 24px;overflow:auto;letter-spacing:-.03em}.gift-d[open]{display:grid;place-items:center}.gift-d::backdrop{background:none}
.gift-d div{width:min(100%,400px)}.gift-d h2{font-size:clamp(32px,10vw,46px);line-height:1.02;letter-spacing:-.055em;margin:0 0 18px;outline:0}.gift-d p{font-size:17px;line-height:1.5;margin:0 0 10px}.gift-d .am{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin:22px 0 8px}
.gift-d .am button{height:58px;font:inherit;font-size:19px;font-weight:700;background:var(--i);color:var(--b);border:0;border-radius:3px;cursor:pointer}.after button[hidden],.gift-d [hidden]{display:none}.gift-d .any-amount{grid-column:1/-1;display:grid;grid-template-columns:minmax(0,1fr) 96px;gap:8px}.gift-d .any-amount label{min-width:0;display:flex;align-items:center;gap:4px;height:54px;padding:0 14px;border:2px solid;border-radius:3px;font-size:22px;font-weight:700}.gift-d .any-amount input{flex:1;min-width:0;height:100%;font:inherit;color:inherit;background:none;border:0;outline:0;padding:0}.gift-d .any-amount label:focus-within{outline:2px solid;outline-offset:2px}.gift-d .no_{min-height:48px;font:inherit;font-size:16px;color:inherit;background:none;border:0;padding:0;text-decoration:underline;text-underline-offset:4px;cursor:pointer}.gift-d .gm{font-size:14px;min-height:21px}`;
    document.head.append(st);
    const d = document.createElement("dialog");
    d.className = "gift-d";
    d.setAttribute("aria-labelledby", "gift-h");
    d.innerHTML = `<div><h2 id="gift-h" tabindex="-1">It is my birthday.</h2><p>I love a well thought out gift. But genuinely, this is fine too. 👉🏾👈🏾</p><div class="am"><button type="button">£5</button><button type="button">£10</button><button type="button">Other</button></div><p class="gm" role="status"></p><button type="button" class="no_">Just bring myself</button></div>`;
    document.body.append(d);
    g.hidden = !live.presents;
    const reset = live.gifts(d.querySelector(".am"), d.querySelector(".gm"));
    g.onclick = () => {
      const [bg, ink] = o.colours();
      d.style.cssText = `background:${bg};color:${ink};--b:${bg};--i:${ink};font-family:${o.font}`;
      reset();
      d.showModal();
      d.querySelector("h2").focus();
    };
    d.querySelector(".no_").onclick = () => d.close();
  }
  const ok = cc.captureStream && window.MediaRecorder;
  if (!ok) b.hidden = true;
  const line = (s, y, z, w) => {
    x.font = `${w} ${z}px ${o.font}`;
    try {
      x.letterSpacing = -z * (o.tight ?? 0.06) + "px";
    } catch (e) {}
    const m = x.measureText(s).width;
    if (m > W * 0.88) x.font = `${w} ${(z * W * 0.88) / m}px ${o.font}`;
    x.fillText(s, W / 2, y);
  };
  function paint() {
    const [bg, ink] = o.colours();
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.globalAlpha = 1;
    x.fillStyle = bg;
    x.fillRect(0, 0, W, H);
    o.draw(x, W, H, put);
    x.fillStyle = ink;
    x.textAlign = "center";
    x.textBaseline = "alphabetic";
    line("I'm in. Are you?", H * 0.815, 64, o.weight || 800);
    line("Friday 22 January (date might change), London", H * 0.86, 31, 600);
    line("milkandhenny.com", H * 0.9, 31, 600);
  }
  /* part of a canvas (in page pixels), as big as it goes inside a box, standing on the bottom of it */
  function put(c, [sx, sy, sw, sh], [dx, dy, dw, dh]) {
    const r = c.getBoundingClientRect(),
      q = c.width / r.width,
      k = Math.min(dw / sw, dh / sh);
    x.drawImage(
      c,
      (sx - r.left) * q,
      (sy - r.top) * q,
      sw * q,
      sh * q,
      dx + (dw - sw * k) / 2,
      dy + dh - sh * k,
      sw * k,
      sh * k,
    );
  }
  function begin() {
    const out = cc.captureStream(30),
      { ctx, buf } = o.sound() || {};
    jump = 0;
    const k = o.beat(),
      t1 = (CUT[0][1] - k) / BPS,
      len = t1 + (CUT[1][1] - CUT[1][0]) / BPS;
    if (ctx && buf && ctx.state === "running") {
      const to = ctx.createMediaStreamDestination(),
        n = ctx.currentTime,
        bit = (at, from, till) => {
          const s = ctx.createBufferSource(),
            g = ctx.createGain();
          s.buffer = buf;
          s.connect(g);
          g.connect(to);
          g.gain.setValueAtTime(0, at);
          g.gain.linearRampToValueAtTime(0.9, at + 0.008);
          g.gain.setValueAtTime(0.9, till - 0.008);
          g.gain.linearRampToValueAtTime(0, till);
          s.start(at, 0.949 + from / BPS);
          s.stop(till + 0.02);
        };
      bit(n, k, n + t1);
      bit(n + t1, CUT[1][0], n + len);
      out.addTrack(to.stream.getAudioTracks()[0]);
    } // its own copy of the song, so it has sound even if they've muted the page
    const ty = [
        "video/mp4;codecs=avc1.42E01F,mp4a.40.2",
        "video/mp4",
        "video/webm;codecs=vp9,opus",
        "video/webm",
      ].find((t) => MediaRecorder.isTypeSupported(t)),
      parts = [];
    rec = new MediaRecorder(out, { mimeType: ty, videoBitsPerSecond: 6e6 });
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    rec.onstop = () => {
      rec = null;
      file = new File(parts, "shiny-shokoto." + (ty.includes("mp4") ? "mp4" : "webm"), {
        type: ty.split(";")[0],
      });
      b.textContent = t(coarse() ? "Share your clip" : "Save your clip");
      b.disabled = false;
    };
    paint();
    rec.start();
    setTimeout(() => rec && rec.stop(), len * 1000);
  }
  b.addEventListener("click", async () => {
    if (rec || wait) return;
    if (file) {
      if (coarse() && navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file] });
        } catch (e) {}
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(file);
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      }
      return;
    }
    b.disabled = true;
    b.textContent = t("Filming them...");
    wait = performance.now();
    o.seek(FROM - 0.3);
  });
  /* call at the end of every drawn frame */
  return () => {
    if (wait) {
      const k = o.beat();
      if ((k >= FROM && k < FROM + 3) || performance.now() - wait > 4000) {
        wait = 0;
        begin();
      }
    } else if (rec) {
      if (!jump && o.beat() >= CUT[0][1] - 0.12) {
        jump = 1;
        o.seek(CUT[1][0] - 0.05);
      }
      paint();
    }
  };
}
