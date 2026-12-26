/* A box to sign in. Shared by a guest's own page and by "Something wrong? Fix it" on every invitation. */
const signature = (() => {
  const four = (value) => Math.round(value * 1e4) / 1e4;
  /* Points run from 0 to 1 across the pad, whichever invitation they came from.
     A very long scrawl is thinned out, not cut short. */
  function tidy(signed) {
    if (signed.typed) return { typed: signed.typed.trim().slice(0, 40) };
    const strokes = signed.strokes.filter((stroke) => stroke.length).slice(0, 120);
    const every = Math.ceil(strokes.reduce((sum, stroke) => sum + stroke.length, 0) / 5000) || 1;
    return {
      aspect: four(signed.aspect),
      strokes: strokes.map((stroke) =>
        stroke
          .filter((_, i) => i % every === 0 || i === stroke.length - 1)
          .map(([x, y]) => [four(x), four(y)]),
      ),
    };
  }

  /* `pad` is a canvas of 840 by 336. It starts with what they signed last time, and hands back a function
     that gives the new signature, or nothing if they left it alone. */
  function on(pad, saved) {
    const ctx = pad.getContext("2d");
    ctx.lineWidth = 8;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = ctx.strokeStyle = "#120d0a";
    let strokes = [],
      typed = "",
      active = null,
      lifted = 0;
    const fresh = () => !strokes.length && !typed;
    function show(signed) {
      ctx.clearRect(0, 0, 840, 336);
      if (signed?.typed) {
        ctx.font = "italic 130px LoraX,Georgia,serif";
        ctx.fillText(signed.typed, 420, 176, 760);
      } else if (signed?.strokes) {
        const aspect = signed.aspect || 2.5,
          w = Math.min(840, 336 * aspect),
          h = w / aspect;
        for (const stroke of signed.strokes) {
          ctx.beginPath();
          for (const [x, y] of stroke) ctx.lineTo((840 - w) / 2 + x * w, (336 - h) / 2 + y * h);
          ctx.stroke();
        }
      }
    }
    show(saved);
    function draw(e) {
      if (active !== e.pointerId) return;
      const r = pad.getBoundingClientRect(),
        x = (e.clientX - r.left) / r.width,
        y = (e.clientY - r.top) / r.height;
      const stroke = strokes.at(-1),
        [a, b] = stroke.at(-1) || [x, y];
      stroke.push([x, y]);
      ctx.beginPath();
      ctx.moveTo(a * 840, b * 336);
      ctx.lineTo(x * 840, y * 336);
      ctx.stroke();
    }
    pad.onpointerdown = (e) => {
      if (active !== null || strokes.length >= 120) return;
      // The first touch wipes the old one. So does coming back to it after a pause; a quick return is the dot on an i.
      if (fresh() || typed || performance.now() - lifted > 1500) {
        strokes = [];
        typed = "";
        show();
      }
      active = e.pointerId;
      pad.setPointerCapture(active);
      strokes.push([]);
      draw(e);
    };
    pad.onpointermove = draw;
    pad.onlostpointercapture = () => {
      active = null;
      lifted = performance.now();
      // A tap on its own only clears the box.
      if (strokes.length === 1 && strokes[0].length < 3) {
        strokes = [];
        show();
      }
    };
    // Anyone who can't draw can type into the same box.
    pad.onkeydown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Backspace") typed = typed.slice(0, -1);
      else if (e.key.length === 1) typed = (typed + e.key).slice(0, 40);
      else return;
      e.preventDefault();
      strokes = [];
      show({ typed });
    };
    return () =>
      typed.trim()
        ? tidy({ typed })
        : strokes.length
          ? tidy({ aspect: 2.5, strokes })
          : undefined;
  }
  return { tidy, on };
})();
