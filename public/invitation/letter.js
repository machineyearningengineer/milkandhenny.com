const HEADURL = "/invitation/head-v1.webp";
const mountHead = HeadEngine.mountHead;
const RM = matchMedia("(prefers-reduced-motion:reduce)").matches;
const TPL = document.getElementById("letter-markup").innerHTML;
/* Background: Abel's OpenShaders field from nairaa & chill, recoloured to milk and henny, with the same ripple maths. */
const FIELD = `#version 300 es
precision highp float;uniform vec2 R;uniform float T;uniform vec4 rip[6];uniform int rn;uniform float lit;out vec4 o;
vec2 wave(vec2 p){vec2 g=vec2(0.);float wl=.24,k=6.2832/wl,w2=wl*wl;for(int i=0;i<6;i++){if(i>=rn)break;vec4 q=rip[i];vec2 d=p-q.xy;float r=length(d),f=.32*q.z,s=r-f;
float e=exp(-s*s/w2)*exp(-.85*q.z)*smoothstep(0.,.35,q.z)*smoothstep(0.,wl*.7,r)*inversesqrt(1.+f/wl*.2);g+=d/max(r,1e-4)*(k*cos(s*k)-2.*s/w2*sin(s*k))*e*wl*.16;}return g;}
vec3 ok(float L,float C,float h){float a=C*cos(h),b=C*sin(h);vec3 l=vec3(L+.3963*a+.2158*b,L-.1056*a-.0639*b,L-.0895*a-1.2915*b);l=l*l*l;return mat3(4.0767,-1.2684,-.0042,-3.3077,2.6098,-.7034,.2310,-.3413,1.7076)*l;}
float h1(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
void main(){vec2 sp=(gl_FragCoord.xy-.5*R)/R.y;vec2 w=wave(sp);vec2 pos=-(sp+w*.055);float t=T*.42+59.4,br=(-sin(T*.87)+sin(T*.58+1.))*.25+.5;
vec2 u=(pos-vec2(-.509,-.449))*(.992-br*.106);float c=cos(-2.473),s=sin(-2.473);u=mat2(c,s,-s,c)*u;mat2 F=mat2(cos(2.1434),sin(2.1434),-.9712,cos(2.1434));vec3 col=vec3(0.);
for(float i=1.;i<=60.;i++){u.x-=sin(u.y*.4957+t+i*.007)*.1142;u.y-=sin(u.x*2.418-t+i*.02)*.0275;u=F*u*.957;vec2 q=u-vec2(.384+br*.1,-.022);vec2 a=vec2(q.x*2.52,q.y*.209);float g=.0023/(dot(a,a)+.00214);
vec2 e=vec2((q.x+.127)*2.52,a.y);g+=.68*.0023/(dot(e,e)+.00214);g*=.25+br*.4;float r=length(u),k=sin(i*.18+t*1.2+r*1.833)*.5+.5;
col+=g*clamp(ok(.46+.36*k*k,.125-.075*k*k,mix(.62,1.42,k)),0.,1.)*exp2(-r*.31);}
col=col*(2.51*col+.03)/(col*(2.43*col+.59)+.14);col*=mix(.50,.95,lit);col*=1.-smoothstep(.25,1.1,length(sp*vec2(1.2,1.)))*.55;col=vec3(.043,.026,.02)+col*.96;
col+=dot(w,vec2(.5,.8))*.018*vec3(1.,.8,.5);float sh=dot(col,vec3(.333));vec2 gp=floor(gl_FragCoord.xy);float fr=floor(T*20.);col+=(h1(gp+fr*1.7)+h1(gp*1.3-fr)-1.)*(.012+.05*sh*(1.-sh));o=vec4(clamp(col,0.,1.),1.);}`;
function field(cv, host) {
  const g = cv.getContext("webgl2", { antialias: false, alpha: false });
  if (!g) return () => {};
  const P = g.createProgram();
  for (const [t, s] of [
    [
      g.VERTEX_SHADER,
      "#version 300 es\nvoid main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.-1.,0.,1.);}",
    ],
    [g.FRAGMENT_SHADER, FIELD],
  ]) {
    const o = g.createShader(t);
    g.shaderSource(o, s);
    g.compileShader(o);
    if (!g.getShaderParameter(o, g.COMPILE_STATUS)) console.error(g.getShaderInfoLog(o));
    g.attachShader(P, o);
  }
  g.linkProgram(P);
  g.useProgram(P);
  const L = (n) => g.getUniformLocation(P, n),
    uR = L("R"),
    uT = L("T"),
    uP = L("rip"),
    uN = L("rn"),
    uL = L("lit");
  let rs = [],
    T = 0,
    lit = 0;
  host.addEventListener("pointerdown", (e) => {
    if (RM) return;
    const r = host.getBoundingClientRect();
    rs.push([
      (e.clientX - r.left - r.width / 2) / r.height,
      (r.height / 2 - e.clientY + r.top) / r.height,
      T,
    ]);
    if (rs.length > 6) rs.shift();
  });
  return (dt, want) => {
    T += RM ? dt * 0.3 : dt;
    lit += (want - lit) * 0.04;
    rs = rs.filter((r) => T - r[2] < 5);
    const k = Math.min(0.55, 620 / cv.clientHeight),
      w = Math.round(cv.clientWidth * k),
      h = Math.round(cv.clientHeight * k);
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }
    g.viewport(0, 0, w, h);
    g.uniform2f(uR, w, h);
    g.uniform1f(uT, T);
    g.uniform1f(uL, lit);
    const v = new Float32Array(24);
    rs.forEach((r, i) => v.set([r[0], r[1], T - r[2], 1], i * 4));
    g.uniform4fv(uP, v);
    g.uniform1i(uN, rs.length);
    g.drawArrays(g.TRIANGLES, 0, 3);
  };
}
/* Pen flourishes: a centre line becomes a broad-nib stroke, thick on the downstroke, and is revealed as if written. */
const NS = "http://www.w3.org/2000/svg";
let uid = 0;
function nib(svg, d, max = 4.2, min = 0.7, delay = 0, dur = 1.1, mirror) {
  const mk = (n, a, p) => {
    const e = document.createElementNS(NS, n);
    for (const k in a) e.setAttribute(k, a[k]);
    p.append(e);
    return e;
  };
  const g = mk("g", mirror ? { transform: `translate(${mirror} 0) scale(-1 1)` } : {}, svg),
    c = mk("path", { d, fill: "none" }, g),
    n = c.getTotalLength(),
    N = Math.ceil(n / 1.6),
    A = [],
    B = [];
  for (let i = 0; i <= N; i++) {
    const s = (i / N) * n,
      p = c.getPointAtLength(s),
      a = c.getPointAtLength(Math.max(0, s - 0.6)),
      b = c.getPointAtLength(Math.min(n, s + 0.6)),
      th = Math.atan2(b.y - a.y, b.x - a.x),
      u = i / N,
      tp = Math.min(1, u * 7, (1 - u) * 9),
      w =
        ((min + (max - min) * Math.pow(Math.abs(Math.sin(th - 0.35)), 1.7)) * (0.25 + 0.75 * tp)) /
        2,
      x = -Math.sin(th) * w,
      y = Math.cos(th) * w;
    A.push((p.x + x).toFixed(2) + " " + (p.y + y).toFixed(2));
    B.unshift((p.x - x).toFixed(2) + " " + (p.y - y).toFixed(2));
  }
  const id = "nb" + ++uid,
    m = mk("mask", { id, maskUnits: "userSpaceOnUse", x: -60, y: -60, width: 520, height: 320 }, g),
    r = mk(
      "path",
      {
        d,
        fill: "none",
        stroke: "#fff",
        "stroke-width": max + 5,
        "stroke-linecap": "round",
        "stroke-dasharray": n + 2,
        class: "wr",
      },
      m,
    );
  r.style.setProperty("--n", n + 2);
  r.style.setProperty("--d", delay + "s");
  r.style.setProperty("--t", dur + "s");
  mk(
    "path",
    { d: "M" + A.join("L") + "L" + B.join("L") + "Z", fill: "currentColor", mask: `url(#${id})` },
    g,
  );
  c.remove();
}
function decorate(root) {
  const q = (s) => root.querySelector(s);
  for (const s of root.querySelectorAll(".crown")) {
    for (const m of [0, 300]) {
      nib(
        s,
        "M150 47C176 47 186 13 215 13C239 13 246 38 227 41C212 43 208 27 219 24C228 22 233 32 226 35",
        4,
        0.6,
        0.15,
        1,
        m,
      );
      nib(
        s,
        "M176 37C204 54 248 52 281 33C296 24 293 10 283 14C275 18 281 29 292 25",
        3.2,
        0.55,
        0.5,
        0.9,
        m,
      );
      nib(s, "M196 45C206 56 222 60 236 55", 2.6, 0.5, 0.95, 0.5, m);
    }
    nib(s, "M150 40C141 31 141 19 150 8", 3.6, 0.5, 0.05, 0.5);
    nib(s, "M150 40C159 31 159 19 150 8", 3.6, 0.5, 0.05, 0.5);
  }
  const t = q(".ttl");
  nib(t, "M34 42C14 47-5 35-2 17C1 1 25-2 29 14C32 27 17 33 10 23", 3.6, 0.6, 0.7, 0.7);
  nib(
    t,
    "M327 81C352 83 362 100 332 107C272 120 206 92 128 109C88 118 68 110 73 100C78 91 95 97 88 108C84 115 74 117 62 114",
    5,
    0.7,
    1.7,
    1.5,
  );
  for (const s of root.querySelectorAll(".tail"))
    for (const m of [0, 300]) {
      nib(
        s,
        "M158 16C186 30 214 2 246 12C262 17 262 30 252 29C244 28 246 19 254 20",
        3,
        0.5,
        1.9,
        0.9,
        m,
      );
    }
  for (const s of root.querySelectorAll(".tail")) {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", "M150 12L154 16L150 20L146 16Z");
    p.setAttribute("fill", "currentColor");
    s.append(p);
  }
  nib(
    q(".sw"),
    "M8 13C52 25 104 4 150 12C172 16 171 27 161 26C153 25 155 16 165 15",
    3.2,
    0.6,
    2.5,
    0.8,
  );
}
function frame_(inn) {
  let s = inn.querySelector(".fr");
  if (!s) {
    s = document.createElementNS(NS, "svg");
    s.setAttribute("class", "fr");
    s.setAttribute("aria-hidden", "true");
    inn.prepend(s);
  }
  const W = inn.clientWidth,
    H = inn.offsetHeight;
  s.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const p = (i, r) =>
    `M${i + r} ${i}H${W - i - r}A${r} ${r} 0 0 0 ${W - i} ${i + r}V${H - i - r}A${r} ${r} 0 0 0 ${W - i - r} ${H - i}H${i + r}A${r} ${r} 0 0 0 ${i} ${H - i - r}V${i + r}A${r} ${r} 0 0 0 ${i + r} ${i}Z`;
  s.innerHTML = `<path d="${p(12, 15)}" fill="none" stroke="currentColor" stroke-width=".8"/>`;
}
/* Every loop goes through here: some in-app viewers pause animation frames, so a timer steps in. */
const tick = (f) => {
  let d = 0;
  const r = () => {
    if (d) return;
    d = 1;
    f(performance.now());
  };
  requestAnimationFrame(r);
  setTimeout(r, 120);
};
/* The head game is the real one from owenabel.com (src/game-head.ts). This only gets him out of the stamp and back, and covers everything behind him while he's out. */
function headGame(el, stamp) {
  const G = document.createElement("div");
  G.className = "game";
  G.inert = true;
  G.innerHTML =
    '<button type="button" class="game-head" aria-label="Abel\'s head. Try to hit it."><span class="head-bubble" data-head-bubble aria-hidden="true"></span></button><button type="button" class="quit mono">leave him alone</button>';
  el.append(G);
  const hd = G.querySelector(".game-head");
  let on = false,
    idle,
    out = false,
    won = false;
  const rest = () => {
    clearTimeout(idle);
    if (on) idle = setTimeout(end, 14000);
  };
  const eng = mountHead(hd, new AbortController().signal, {
    dare: true,
    onTouch: rest,
    onWin() {
      won = true;
      stamp.classList.add("hit");
      end();
    },
  });
  const place = () => {
    const r = stamp.getBoundingClientRect(),
      b = el.getBoundingClientRect(),
      l = Math.max(8, Math.min(b.width - 104, r.left - b.left + r.width / 2 - 48)),
      t = r.top - b.top + r.height / 2 - 52;
    hd.style.left = l + "px";
    hd.style.top = t + "px";
    return `translate(${r.left - b.left + r.width / 2 - 48 - l}px,3px) scale(.62)`;
  };
  function end() {
    if (!on) return;
    on = false;
    out = false;
    clearTimeout(idle);
    eng.leave();
    G.classList.remove("up");
    const f = place();
    setTimeout(
      () =>
        hd
          .animate([{ transform: "none" }, { transform: f }], {
            duration: RM ? 1 : 420,
            easing: "cubic-bezier(.4,0,.2,1)",
            fill: "forwards",
          })
          .finished.then((a) => {
            G.classList.remove("on");
            G.inert = true;
            stamp.classList.remove("empty");
            a.cancel();
            el.dispatchEvent(new Event("gameover"));
          }),
      RM ? 0 : 430,
    );
  }
  G.querySelector(".quit").onclick = end;
  el.addEventListener("keydown", (e) => {
    if (e.key === "Escape") end();
  });
  return {
    start() {
      if (on) return;
      on = true;
      const f = place();
      G.inert = false;
      G.classList.add("on", "up");
      stamp.classList.add("empty");
      rest();
      hd.animate(
        [
          { transform: f },
          { transform: f.replace("3px)", "-30px)"), offset: 0.4 },
          { transform: "scale(1.12,.92)", offset: 0.82 },
          { transform: "none" },
        ],
        { duration: RM ? 1 : 560, easing: "cubic-bezier(.3,.7,.2,1)" },
      ).finished.then(() => {
        if (on) {
          out = true;
          hd.focus({ preventScroll: true });
          eng.begin();
        }
      });
    },
    get on() {
      return on;
    },
    get won() {
      return won;
    },
    state: eng.state,
    end,
  };
}
/* Signing in liquid gold. Points are kept as 0..1 of the pad, so the signature scales to any size and stores as text. */
function pad(cv) {
  const c = cv.getContext("2d");
  let S = [],
    cur = null,
    px = 0.3,
    py = 0.2,
    fl = [],
    lt = 0;
  const spill = (x, y, vx, vy, r) => {
    if (!RM && fl.length < 420)
      fl.push([x, y, vx, vy, r, Math.random() * 6.3, 0.7 + Math.random() * 0.7]);
  };
  const W = () => cv.clientWidth,
    H = () => cv.clientHeight,
    d = Math.min(devicePixelRatio || 1, 2.5),
    off = document.createElement("canvas"),
    o = off.getContext("2d");
  const pt = (e) => {
    const r = cv.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, performance.now()];
  };
  cv.onpointerdown = (e) => {
    e.preventDefault();
    cv.setPointerCapture?.(e.pointerId);
    const p = pt(e);
    cur = [[p[0], p[1], 1]];
    cur.t = p[2];
    if (S.text) S = [];
    S.push(cur);
    cv.dispatchEvent(new Event("ink"));
  };
  cv.onpointermove = (e) => {
    const m = pt(e);
    px = m[0];
    py = m[1];
    if (!cur) return;
    for (const q of e.getCoalescedEvents?.() ?? [e]) {
      const p = pt(q),
        l = cur.at(-1),
        dx = (p[0] - l[0]) * W(),
        dy = (p[1] - l[1]) * H(),
        D = Math.hypot(dx, dy);
      if (D < 1.6) continue;
      const v = D / Math.max(1, (q.timeStamp || p[2]) - (cur.ts ?? (q.timeStamp || p[2]) - 8));
      cur.ts = q.timeStamp || p[2];
      const w = Math.max(0.42, Math.min(1.25, 1.3 - v * 0.55));
      cur.push([p[0], p[1], l[2] + (w - l[2]) * 0.28]);
      if (Math.random() < 0.55)
        spill(
          p[0] * W(),
          p[1] * H(),
          dx * 2.2 + (Math.random() - 0.5) * 50,
          dy * 2.2 - Math.random() * 60,
          0.6 + Math.random() * 1.5,
        );
    }
  };
  cv.onpointerup = cv.onpointercancel = () => {
    cur = null;
    cv.dispatchEvent(new Event("ink"));
  };
  function trace(k, strokes, w, h, base) {
    if (strokes.text) {
      let f = h * 0.62;
      k.textAlign = "center";
      do {
        k.font = `italic 500 ${(f -= 2)}px LoraX,serif`;
      } while (k.measureText(strokes.text).width > w * 0.84 && f > 10);
      k.fillText(strokes.text, w / 2, h * 0.72);
      if (base > 0) {
        k.lineWidth = k === o ? 0.01 : h * 0.008;
        k.stroke && k.strokeText(strokes.text, w / 2, h * 0.72);
      }
      return;
    }
    k.lineCap = k.lineJoin = "round";
    for (const s of strokes) {
      if (s.length < 3) {
        k.beginPath();
        k.arc(s[0][0] * w, s[0][1] * h, base * 0.6, 0, 7);
        k.fill();
        continue;
      }
      for (let i = 1; i < s.length - 1; i++) {
        const a = s[i - 1],
          b = s[i],
          e = s[i + 1];
        k.lineWidth = Math.max(
          0.5,
          base * b[2] * Math.min(1, 0.3 + i * 0.11, 0.3 + (s.length - 1 - i) * 0.09),
        );
        k.beginPath();
        k.moveTo(((a[0] + b[0]) / 2) * w, ((a[1] + b[1]) / 2) * h);
        k.quadraticCurveTo(b[0] * w, b[1] * h, ((b[0] + e[0]) / 2) * w, ((b[1] + e[1]) / 2) * h);
        k.stroke();
      }
    }
  }
  function draw(target, strokes, t, light = [0.4, 0.3]) {
    const k = target.getContext("2d"),
      w = target.clientWidth,
      h = target.clientHeight;
    if (!w) return;
    const Wp = Math.round(w * d),
      Hp = Math.round(h * d);
    if (target.width !== Wp || target.height !== Hp) {
      target.width = Wp;
      target.height = Hp;
    }
    if (off.width !== Wp || off.height !== Hp) {
      off.width = Wp;
      off.height = Hp;
    }
    const base = Math.max(2.4, w * 0.0165);
    k.setTransform(d, 0, 0, d, 0, 0);
    k.clearRect(0, 0, w, h);
    if (!strokes.length && !strokes.text) return;
    k.strokeStyle = k.fillStyle = "#7a480c";
    trace(k, strokes, w, h, base);
    o.setTransform(d, 0, 0, d, 0, 0);
    o.globalCompositeOperation = "source-over";
    o.clearRect(0, 0, w, h);
    o.save();
    o.translate(-0.35, -0.5);
    o.strokeStyle = o.fillStyle = "#fff";
    trace(o, strokes, w, h, base * 0.8);
    o.restore();
    o.globalCompositeOperation = "source-in";
    const g = o.createLinearGradient(-w * 0.2, 0, w * 1.1, h * 0.9),
      s = (light[0] * 0.5 + (RM ? 0 : Math.sin(t * 0.5) * 0.18) + 1) % 1;
    for (let i = 0; i <= 32; i++) {
      const u = i / 32,
        b = Math.pow(0.5 + 0.5 * Math.cos((u * 4 - s * 4) * 6.283), 2.2);
      g.addColorStop(u, `rgb(${(158 + 97 * b) | 0},${(98 + 140 * b) | 0},${(24 + 160 * b) | 0})`);
    }
    o.fillStyle = g;
    o.fillRect(-9, -9, w + 18, h + 18);
    k.setTransform(1, 0, 0, 1, 0, 0);
    k.drawImage(off, 0, 0);
  }
  return {
    get strokes() {
      return S;
    },
    set strokes(v) {
      S = v;
    },
    len: () =>
      S.text
        ? 999
        : S.reduce((a, s) => {
            for (let i = 1; i < s.length; i++)
              a += Math.hypot((s[i][0] - s[i - 1][0]) * W(), (s[i][1] - s[i - 1][1]) * H());
            return a;
          }, 0),
    wipe() {
      S = [];
      fl = [];
    },
    clear() {
      for (const s of S)
        for (let i = 0; i < s.length; i += 2)
          spill(
            s[i][0] * W(),
            s[i][1] * H(),
            (Math.random() - 0.5) * 130,
            -Math.random() * 130,
            1 + Math.random() * 2.4,
          );
      S = [];
      navigator.vibrate?.(12);
      cv.dispatchEvent(new Event("ink"));
    },
    draw: (t) => {
      draw(cv, S, t, [px, py]);
      const dt = Math.min(0.04, Math.max(0, t - lt));
      lt = t;
      if (!fl.length) return;
      if (!cv.width) return;
      c.setTransform(d, 0, 0, d, 0, 0);
      fl = fl.filter((f) => (f[6] -= dt) > 0);
      for (const f of fl) {
        f[3] += 520 * dt;
        f[0] += f[2] * dt;
        f[1] += f[3] * dt;
        f[5] += dt * 9;
        const g = Math.abs(Math.sin(f[5]));
        c.globalAlpha = Math.min(1, f[6] * 2.4);
        c.fillStyle = `rgb(${(165 + 90 * g) | 0},${(104 + 130 * g) | 0},${(30 + 140 * g) | 0})`;
        c.fillRect(
          f[0] - f[4] * (0.3 + 0.7 * g),
          f[1] - f[4],
          f[4] * 2 * (0.3 + 0.7 * g),
          f[4] * 2,
        );
      }
      c.globalAlpha = 1;
    },
    drawOn: draw,
    svg: () =>
      S.text
        ? "text:" + S.text
        : S.filter((s) => s.length > 1)
            .map(
              (s) => "M" + s.map((p) => ((p[0] * 1000) | 0) + " " + ((p[1] * 400) | 0)).join("L"),
            )
            .join(""),
  };
}

/* Abel's track. It leaks out when the seal breaks and fades, then plays in full once you've signed. */
/* The whole track. It breaks out of the seal at "oh baby", drops to the next room while you read and sign, then comes back for the trousers. */
const SPB = 60 / 121.6,
  BEAT0 = 0.949,
  wrapBeat = (b) => (b < 64 ? b : 8 + ((b - 8) % 56));
function player() {
  let A,
    buf,
    src,
    g,
    lp,
    t0 = 0,
    from = 0,
    off = false,
    lvl = 0,
    asked = 0,
    shut = false,
    level = [0, 19000],
    raw = live.song();
  const prime = () => {
    if (A) {
      if (A.state !== "running") A.resume().catch(() => {});
      return;
    }
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return;
    A = new C();
    g = A.createGain();
    lp = A.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 19000;
    g.gain.value = 0;
    lp.connect(g);
    g.connect(A.destination);
    buf = raw.then((bytes) => A.decodeAudioData(bytes));
    buf.catch(() => {});
    A.resume().catch(() => {});
    live.keepAwake(A);
  };
  const to = (v, f, s) => {
    lvl = v;
    if (!A) return;
    const n = A.currentTime;
    g.gain.cancelScheduledValues(n);
    g.gain.setTargetAtTime(off ? 0 : v, n, s);
    lp.frequency.cancelScheduledValues(n);
    lp.frequency.setTargetAtTime(f, n, s);
  };
  const start = async (b0, v, f = 19000) => {
    prime();
    if (!A) return;
    const mine = ++asked;
    level = [v, f];
    try {
      B_ = await buf;
    } catch {
      return; // no song, still an invitation
    }
    if (mine !== asked) return; // they moved on while it was loading
    src?.stop();
    src = A.createBufferSource();
    src.buffer = B_;
    src.loop = true;
    src.loopStart = BEAT0 + 8 * SPB;
    src.loopEnd = BEAT0 + 64 * SPB;
    src.connect(lp);
    from = b0;
    t0 = A.currentTime;
    src.start(t0, BEAT0 + b0 * SPB);
    to(...level, 0.03);
  };
  document.addEventListener(
    "visibilitychange",
    () => A && (document.hidden ? A.suspend() : A.resume().catch(() => {})),
  );
  let B_;
  return {
    prime,
    at: (b) => start(b, 0.9),
    raw: () => ({ ctx: A, buf: B_ }),
    /* Shut inside the envelope, from their first tap: as muffled as a phone's speaker can still play. */
    inside() {
      if (!A || shut) return;
      shut = true;
      start(0, 0.6, 450);
    },
    leak() {
      shut = false;
      start(6.6, 0.6);
    },
    full: () => start(20, 0.9),
    under() {
      level = [0.17, 700];
      if (src) to(...level, 0.9);
    },
    stop() {
      shut = false;
      asked++;
      if (!src || !A) return;
      const n = A.currentTime,
        s = src;
      src = null;
      to(0, 700, 0.18);
      s.stop(n + 0.9);
    },
    toggle() {
      off = !off;
      if (A) g.gain.setTargetAtTime(off ? 0 : lvl, A.currentTime, 0.06);
      return off;
    },
    beat: () =>
      src && A && A.state === "running"
        ? wrapBeat((A.currentTime - (A.outputLatency || 0) - t0) / SPB + from)
        : null,
  };
}
/* this renderer turns the other way */
const choreo = (b, e) => {
  const d = shokotoDance(b, e);
  d.turn *= -1;
  d.pitch *= 0.65;
  d.hip[2] += 0.07 * d.shake;
  const w = 0.07 * Math.max(0, Math.min(1, (b - 47) * 2, (55.5 - b) * 2));
  d.aL[0] -= w;
  d.kL[0] -= w / 2;
  d.aR[0] += w;
  d.kR[0] += w / 2;
  /* wide cloth: keep the hems from touching mid-hop */ return d;
};
const ENV = `vec3 env(vec3 r){float a=atan(r.x,r.z);vec3 c=mix(vec3(.05,.022,.008),vec3(.34,.17,.06),smoothstep(-.6,.9,r.y));
c+=vec3(1.,.93,.78)*1.9*smoothstep(.17,.05,abs(a-.75))*smoothstep(-.5,.1,r.y);
c+=vec3(1.,.8,.52)*1.1*smoothstep(.3,.08,abs(a+1.1))*smoothstep(-.7,.2,r.y);
c+=vec3(1.,.95,.85)*1.5*smoothstep(.72,.92,r.y);c+=vec3(.5,.24,.09)*smoothstep(-.35,-.9,r.y);return c;}`;
const VS = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";
/* Gold wax. heat: 0 cold, 1 soft. It loses the letters, slumps and runs before it gives. side: 0 whole, 1 the half that goes up with the flap, -1 the half that stays. gap: how far apart they are, for the strings of wax between them. */
const SEAL = `precision highp float;uniform vec2 R,tilt;uniform float side,gap,heat,glow,T,zm;uniform sampler2D tx;${ENV}
float edge(float a){return .84+.035*sin(a*3.+.6)+.022*sin(a*5.+2.)+.012*sin(a*11.)+heat*.05;}
vec2 run(vec2 q){float s=.17*smoothstep(.20,.03,abs(q.x+.33))+.30*smoothstep(.19,.02,abs(q.x-.07))+.10*smoothstep(.17,.03,abs(q.x-.45));q.y+=heat*heat*s*smoothstep(-.25,-.95,q.y);return q;}
float H(vec2 q0){vec2 q=run(q0);float d=length(q),e=edge(atan(q.y,q.x)),k=1.-.88*smoothstep(.15,1.,heat);float b=smoothstep(e,e-.17-.12*heat,d);float lip=exp(-pow((d-e+.17)/.085,2.));
float dish=smoothstep(.63,.55,d);float ring=exp(-pow((d-.53)/.018,2.));
float g=texture2D(tx,q/1.16*.5+.5).r*step(d,.6);return b*.2+k*(lip*.09-dish*.07+ring*.03+g*.1)+heat*.035*sin(4.2*q.x+T*1.7)*sin(3.6*q.y-T*1.3);}
float J(float x){return -.04+.075*sin(5.*x+.4)+.028*sin(13.*x+1.)+.008*sin(37.*x);}
float inside(vec2 q0){vec2 q=run(q0);return edge(atan(q.y,q.x))-length(q);}
void main(){vec2 q=(gl_FragCoord.xy*2.-R)/R.y*zm;float px=2.*zm/R.y,in_=inside(q),cut=side==0.?1.:(q.y-J(q.x))*side;
float a=smoothstep(0.,.02,in_)*smoothstep(0.,px*1.5,cut);
float rim=side==0.?0.:smoothstep(.055,0.,cut)*step(0.,cut);
if(side<0.&&gap>0.){for(int i=0;i<4;i++){float f=float(i),br=.62+.2*sin(f*2.6),len=gap<br?gap:max(0.,br-(gap-br)*1.5),sx=-.46+f*.30+.05*sin(f*7.),y=(q.y-J(sx))/max(len,.001);float w=(.052-.03*min(gap/.62,1.))*(1.+1.6*pow(abs(y*2.-1.),3.))*(1.-.18*f*.5);if(gap>=br)w*=1.-.6*y;
 float st=smoothstep(px*1.5,0.,abs(q.x-sx-.03*sin(y*3.+f)*gap)-w)*step(0.,y)*step(y,1.);if(st>a){a=st;rim=.35;}}}
if(a<=0.){gl_FragColor=vec4(0.);return;}
float h=.009;vec2 g=vec2(H(q+vec2(h,0.))-H(q-vec2(h,0.)),H(q+vec2(0.,h))-H(q-vec2(0.,h)))/(2.*h);
vec3 n=normalize(vec3(-g*1.05,1.));vec3 r=reflect(normalize(vec3(q*.35-tilt*.7,-1.)),n);
vec3 c=env(r)*vec3(1.,.70,.27)*1.05+vec3(.24,.12,.025);
float core=exp(-dot(q,q)*1.7);c=mix(c,c*vec3(1.05,.94,.80)+vec3(.40,.17,.025)*core+vec3(.05,.015,.0),glow);
c=mix(c,vec3(.95,.52,.14),rim*.75);
gl_FragColor=vec4(pow(c,vec3(.82))*a,a);}`;
const TROU =
  `precision highp float;uniform vec2 R;uniform vec3 hp,kl,al,kr,ar;uniform float T,yaw,roll,pt;${ENV}
float rc(vec3 p,vec3 a,vec3 b,float r1,float r2){vec3 ba=b-a,pa=p-a;float l=dot(ba,ba),rr=r1-r2,a2=l-rr*rr,i=1./l,y=dot(pa,ba),z=y-l;vec3 q=pa*l-ba*y;float x2=dot(q,q),y2=y*y*l,z2=z*z*l,k=sign(rr)*rr*rr*x2;
if(sign(z)*a2*z2>k)return sqrt(x2+z2)*i-r2;if(sign(y)*a2*y2<k)return sqrt(x2+y2)*i-r1;return(sqrt(x2*a2*i)+y*rr)*i-r1;}
float sm(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
float leg(vec3 p,vec3 h,vec3 k,vec3 a){return sm(rc(p,h,k,.225,.175),rc(p,k,a,.175,.30),.07);}
vec2 M(vec3 p){vec3 U=normalize(vec3(sin(roll),cos(roll)*cos(pt),sin(pt))),S=vec3(cos(roll),-sin(roll),0.);vec3 hl=hp-S*.155-U*.06,hr=hp+S*.155-U*.06;vec3 z=vec3(1.,1.,1.12);
float L=leg(p,hl,kl,al),Q=leg(p,hr,kr,ar),w=rc(p*z,(hp+U*.36)*z,(hp+U*.02)*z,.285,.335),hy=dot(p-hp,U);
float u=sm(sm(L,Q,.05),w,.12);float fold=.010*sin(p.y*15.+sin(p.x*9.+p.z*5.)*2.2)*smoothstep(.45,-.2,hy)+.006*sin(p.x*26.+p.y*5.+p.z*17.);
float cl=max(L,dot(p-al,normalize(al-kl))),cq=max(Q,dot(p-ar,normalize(ar-kr)));
float b=max(sm(sm(cl,cq,.05),w,.12),hy-.34);float band=smoothstep(.012,0.,abs(hy-.24))*.012;return vec2(max(b+fold+band,-(u+.055)),u);}
float hs(vec3 p){return fract(sin(dot(p,vec3(12.9,78.2,37.7)))*43758.5);}
void main(){vec2 q=(gl_FragCoord.xy*2.-R)/min(R.y,R.x*1.28);float c=cos(yaw),s=sin(yaw);mat3 Y=mat3(c,0.,-s,0.,1.,0.,s,0.,c);
vec3 ro=Y*vec3(0.,.25,5.2),rd=Y*normalize(vec3(q*.285,-1.)+vec3(0.,-.045,0.));float t=3.6;vec2 d=vec2(1.);float mn=1.;
for(int i=0;i<76;i++){d=M(ro+rd*t);mn=min(mn,d.x/t);if(d.x<.0016||t>7.)break;t+=d.x*.82;}
if(t>7.||d.x>.02){gl_FragColor=vec4(0.);return;}
vec3 p=ro+rd*t;vec2 e=vec2(.004,0.);vec3 n=normalize(vec3(M(p+e.xyy).x-M(p-e.xyy).x,M(p+e.yxy).x-M(p-e.yxy).x,M(p+e.yyx).x-M(p-e.yyx).x));
vec3 cell=floor((p-hp)*46.);vec3 g=n;vec3 r=transpose_(Y)*reflect(rd,normalize(g));
float f=pow(1.-max(dot(-rd,n),0.),4.);vec3 col=env(r)*mix(vec3(1.,.74,.33),vec3(1.,.95,.85),f)*1.12+vec3(.11,.062,.016);
col+=vec3(1.,.9,.65)*0.;
if(d.y<-.04)col*=.14;gl_FragColor=vec4(pow(col,vec3(.84)),1.);}`.replace(
    "transpose_(Y)",
    "mat3(c,0.,s,0.,1.,0.,-s,0.,c)",
  );
function GL(cv, fs, px) {
  const g = cv.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!g) return null;
  const P = g.createProgram();
  for (const [t, s] of [
    [g.VERTEX_SHADER, VS],
    [g.FRAGMENT_SHADER, fs],
  ]) {
    const o = g.createShader(t);
    g.shaderSource(o, s);
    g.compileShader(o);
    if (!g.getShaderParameter(o, g.COMPILE_STATUS)) console.error(g.getShaderInfoLog(o));
    g.attachShader(P, o);
  }
  g.linkProgram(P);
  g.useProgram(P);
  g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
  g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
  g.enableVertexAttribArray(0);
  g.bindAttribLocation(P, 0, "a");
  g.linkProgram(P);
  g.useProgram(P);
  g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
  const L = {},
    u = (n, ...v) => {
      L[n] ??= g.getUniformLocation(P, n);
      g["uniform" + v.length + "f"](L[n], ...v);
    };
  return {
    g,
    u,
    draw() {
      const w = Math.max(2, Math.round(cv.clientWidth * px)),
        h = Math.max(2, Math.round(cv.clientHeight * px));
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
      }
      g.viewport(0, 0, w, h);
      u("R", w, h);
      g.drawArrays(g.TRIANGLES, 0, 3);
    },
  };
}
function glyph(G, s) {
  if (!G) return;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const x = c.getContext("2d");
  x.fillStyle = "#000";
  x.fillRect(0, 0, 256, 256);
  x.textAlign = "center";
  x.textBaseline = "alphabetic";
  x.lineJoin = "round";
  const one = s.length < 2;
  x.font = one ? "500 112px LoraX,serif" : "700 58px GeistMonoX,monospace";
  const m = x.measureText(s),
    y = 128 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
  for (let i = 7; i >= 0; i--) {
    const v = Math.round(255 * (1 - i / 8));
    x.strokeStyle = x.fillStyle = `rgb(${v},${v},${v})`;
    x.lineWidth = i * 1.5 + 0.1;
    x.strokeText(s, 128, y);
    x.fillText(s, 128, y);
  }
  const g = G.g;
  g.bindTexture(g.TEXTURE_2D, g.createTexture());
  g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, true);
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, c);
  for (const p of [g.TEXTURE_MIN_FILTER, g.TEXTURE_MAG_FILTER])
    g.texParameteri(g.TEXTURE_2D, p, g.LINEAR);
  for (const p of [g.TEXTURE_WRAP_S, g.TEXTURE_WRAP_T])
    g.texParameteri(g.TEXTURE_2D, p, g.CLAMP_TO_EDGE);
}
function invite(el, mode) {
  el.innerHTML = TPL;
  const bg = field(el.querySelector(".bg"), el);
  decorate(el);
  const $ = (s) => el.querySelector(s),
    dpr = Math.min(devicePixelRatio || 1, 2);
  const paper = stationery(),
    ff = $(".ff"),
    pk = $(".pocket canvas"),
    fp = $(".flap .o canvas");
  let art = 0,
    dent = [0.5, 0.5, 0],
    pin = false;
  const letterhead = () => {
    if (!paper) return;
    const w = el.clientWidth,
      h = el.clientHeight;
    if (w) el.style.setProperty("--sheet", `url(${paper.sheet(w, h)})`);
  };
  const seal = GL($(".seal canvas"), SEAL, dpr),
    half = GL($(".flap .hw"), SEAL, dpr),
    press = GL($(".wax"), SEAL, dpr),
    tr = GL($(".tr"), TROU, Math.min(dpr, 1.5) * 0.8);
  let st = "",
    mx = 0,
    my = 0,
    tx = 0,
    ty = 0,
    hold = 0,
    holding = false,
    E = 0.35,
    ph = 0,
    yaw = 0,
    vy = 0,
    score = 0,
    drag = null,
    name = "",
    pokes = 0,
    ft,
    pressAt = 0,
    busy = false;
  const cap = (a, b) => {
    $(".cap p").textContent = a;
    $(".cap span").textContent = b;
  };
  const sig = pad($(".pad")),
    game = headGame(el, $(".stamp"));
  const tune = player();
  let step = 0,
    turn = 0,
    doneAt = 0;
  const clipFrame = afterParty({
    at: $(".share"),
    font: "LoraX,Georgia,serif",
    weight: 500,
    tight: 0.035,
    colours: () => ["#170f0b", "#f6ecd8"],
    beat: () => tune.beat() ?? 0,
    sound: () => tune.raw(),
    seek(b) {
      step = 0;
      doneAt = -9e9;
      tune.at(b);
    },
    draw(x, w, h, put) {
      const B = $(".bg"),
        T = $(".tr"),
        G = $(".sg2"),
        k = Math.max(w / B.width, h / B.height);
      x.drawImage(B, (w - B.width * k) / 2, (h - B.height * k) / 2, B.width * k, B.height * k);
      const r = T.getBoundingClientRect();
      put(T, [r.left, r.top, r.width, r.height], [0, 190, w, h * 0.77 - 190]);
      if (G.width) x.drawImage(G, (w - 460) / 2, 80, 460, (460 * G.height) / G.width);
    },
  });
  const doneBeat = (b) => performance.now() - doneAt < 4000;
  $(".mute").onclick = () => {
    const m = tune.toggle();
    $(".mute").textContent = m ? "sound off" : "sound on";
    $(".mute").setAttribute("aria-pressed", !m);
  };
  let shut;
  const lock = (ms) => {
    const h = $(".shield");
    h.hidden = false;
    clearTimeout(shut);
    shut = setTimeout(() => (h.hidden = true), ms);
  };
  const lay = () => el.querySelectorAll(".in").forEach(frame_);
  new ResizeObserver(lay).observe(el);
  document.fonts.ready.then(lay);
  let li = 0.35;
  for (const x of el.querySelectorAll(".letter .ln,.letter .foil")) {
    x.style.setProperty("--i", (li += x.matches(".req") ? 0.2 : 0.27).toFixed(2) + "s");
    if (x.matches(".req")) li += 0.75;
  }
  const show = (s, on) => {
    const x = $(s);
    x.classList.toggle("on", on);
    x.inert = !on;
  };
  const frame = (f) => $(".head").style.setProperty("--f", f);
  Promise.all(
    ["italic 500 90px LoraX", "700 10px GeistMonoX", "600 8px GeistMonoX"].map((f) =>
      document.fonts.load(f),
    ),
  ).then(() => {
    if (!paper) return;
    const who = (new URLSearchParams(location.search).get("to") || "You").slice(0, 18);
    $(".to").textContent = who;
    paper.ink(address(who));
    art = 1;
    letterhead();
    let rz;
    new ResizeObserver(() => {
      clearTimeout(rz);
      rz = setTimeout(letterhead, 250);
    }).observe(el);
  });
  document.fonts.load("700 58px GeistMonoX").then(() => {
    glyph(seal, "m&h");
    glyph(half, "m&h");
  });
  glyph(seal, "m&h");
  glyph(half, "m&h");
  /* soft wax, a snap, then the flap goes up with half the seal still on it and lands open on "oh baby" */
  let brokeAt = 0,
    flapT = 0;
  const wax = (G, o) => {
    for (const k in o) G.u(k, ...[].concat(o[k]));
    G.draw();
  };
  const mutable = (on) => {
    $(".mute").classList.toggle("gone", !on);
    $(".mute").inert = !on;
  };
  function go(s) {
    lock(RM ? 80 : s === "front" || s === "back" ? 300 : 550);
    st = s;
    busy = false;
    for (const x of [".letter", ".reply", ".sign", ".done"]) show(x, false);
    $(".sign").classList.remove("fold");
    $(".cap").classList.remove("gone");
    $(".skip").classList.remove("gone");
    $(".scene").classList.toggle("gone", !["front", "back"].includes(s));
    $(".skip").classList.toggle("gone", !["front", "back", "shokoto"].includes(s));
    $(".skip").inert = !["front", "back", "shokoto"].includes(s);
    $(".txt").classList.toggle("gone", s === "shokoto");
    el.querySelector(".after").hidden = s !== "done";
    $(".front").inert = s !== "front";
    $(".seal").inert = s !== "back";
    const sealed = s === "front" || s === "back";
    if (sealed) tune.inside();
    mutable(["letter", "reply", "sign", "done"].includes(s) || (sealed && tune.raw().ctx));
    $(".mute").classList.toggle("paper", !sealed && s !== "done");
    if (s === "done") {
      step = 0;
      doneAt = performance.now();
      if (live.stage) doneAt -= 2 * SPB * 1000; // no standing about first: they answered long ago
      tune.full();
    } else if (["reply", "sign"].includes(s)) tune.under();
    else if (s !== "letter" && !sealed) tune.stop();
    if (s === "front") {
      el.classList.remove("back", "open", "out");
      brokeAt = flapT = 0;
      el.style.setProperty("--fa", "0deg");
      hold = 0;
      cap("Turn it over.", "");
      dare();
    } else hush();
    turn = performance.now() / 1000 + 1.2;
    if (s === "back") {
      el.classList.add("back");
      cap("Break the seal.", "hold it down");
    }
    if (s === "letter") {
      setTimeout(() => st === "letter" && tune.under(), 5200);
      $(".cap").classList.add("gone");
      $(".letter").scrollTop = 0;
      show(".letter", true);
    }
    if (s === "reply") {
      $(".cap").classList.add("gone");
      $(".reply").scrollTop = 0;
      show(".reply", true);
    }
    if (s === "sign") {
      $(".cap").classList.add("gone");
      show(".sign", true);
      inked();
    }
    if (s === "shokoto") {
      score = 0;
      show(".done", true);
      cap("Show me you can dance.", "drag the shokoto");
      const b = document.createElement("i");
      b.className = "bar";
      b.innerHTML = "<i></i>";
      $(".cap span").append(b);
    }
    if (s === "done" || s === "no") {
      $(".cap").classList.add("gone");
      show(".done", true);
      E = s === "done" ? 1.1 : 0.12;
      $(".done h2").textContent = s === "done" ? live.title(name, `See you there, ${name}.`) : "Next year, then.";
      $(".share").hidden = s === "done" && !live.canBring();
      $(".sg2").hidden = s !== "done";
      $(".done p").textContent =
        s === "done"
          ? live.ticketLine("Your ticket's in your email. Start practising.")
          : "Shame. The link still works if you change your mind.";
      if (s === "done") {
        live.ending($(".share"), "go");
      }
      $(".share span").textContent = s === "done" ? "Add a +1" : "Actually, I'm coming";
    }
  }
  function open() {
    if (busy || st !== "back") return;
    busy = true;
    holding = false;
    hold = 1;
    navigator.vibrate?.([14, 50, 26]);
    brokeAt = performance.now();
    tune.leak();
    $(".cap").classList.add("gone");
    if (RM) return void setTimeout(() => go("letter"), 60);
    setTimeout(() => el.classList.add("open"), 540);
    setTimeout(rise, 1290);
  }
  /* the card you can see in the envelope is the page: it comes out, comes closer and unfolds */
  function rise() {
    const r = $(".note").getBoundingClientRect(),
      h = el.getBoundingClientRect(),
      L = $(".letter"),
      k = r.width / h.width,
      vis = Math.max(0, h.height - r.height / k);
    $(".note").style.visibility = "hidden";
    el.classList.add("out");
    go("letter");
    L.style.transformOrigin = "0 0";
    L.animate(
      [
        {
          transform: `translate(${r.left - h.left}px,${r.top - h.top}px) scale(${k})`,
          clipPath: `inset(0 0 ${vis}px 0)`,
          opacity: 1,
        },
        { transform: "none", clipPath: "inset(0 0 0 0)", opacity: 1 },
      ],
      { duration: 900, easing: "cubic-bezier(.55,0,.12,1)" },
    );
    setTimeout(() => ($(".note").style.visibility = ""), 1000);
  }
  el.addEventListener("pointerdown", () => tune.prime());
  el.addEventListener("keydown", () => tune.prime());
  el.addEventListener("click", () => {
    if ((st !== "front" && st !== "back") || busy) return;
    tune.inside();
    mutable(true);
  });
  $(".front").onclick = (e) => {
    if (!e.target.closest(".stamp") && !game.on) go("back");
  };
  /* Until the seal goes, the envelope can be turned back as often as they like. */
  $(".scene").addEventListener("click", (e) => {
    if (st === "back" && !busy && e.target.closest(".pocket, .flap")) go("front");
  });
  $(".stamp").onclick = (e) => {
    hush();
    game.start();
  };
  /* He starts it. The lines keep coming until you hit him, turn the letter over, or beat him. */
  const DARE = ["Hit me.", "Go on.", "Scared?", "One tap. Easy."];
  let dn = 0,
    dt_;
  const db = $(".dare");
  function hush() {
    clearTimeout(dt_);
    db.classList.remove("pop");
    $(".stamp").classList.remove("dares");
  }
  function dare(ms = 1300) {
    hush();
    dt_ = setTimeout(() => {
      if (st !== "front" || game.on) return;
      db.textContent = game.won ? "Fine. Read your post." : DARE[dn++ % DARE.length];
      db.classList.add("pop");
      $(".stamp").classList.toggle("dares", !game.won);
      dt_ = setTimeout(() => {
        db.classList.remove("pop");
        if (!game.won) dare(900);
      }, 3400);
    }, ms);
  }
  el.addEventListener("gameover", () => st === "front" && dare(700));
  const S = $(".seal");
  S.onpointerdown = (e) => {
    holding = true;
    S.setPointerCapture?.(e.pointerId);
  };
  S.onpointerup = S.onpointercancel = () => (holding = false);
  S.oncontextmenu = (e) => e.preventDefault();
  S.onclick = (e) => {
    if (e.detail === 0) open();
  };
  const tail = () => {
    const L = $(".letter");
    L.classList.toggle("end", L.scrollHeight - L.clientHeight - L.scrollTop < 60);
  };
  $(".letter").addEventListener("scroll", tail, { passive: true });
  new ResizeObserver(tail).observe($(".letter"));
  $(".yes").onclick = () => go("reply");
  $(".nah").onclick = () => go("no");
  $(".bk").onclick = () => go("letter");
  $(".bk2").onclick = () => go("reply");
  const inked = () => {
    $(".sealit").disabled = sig.len() < 40;
    $(".hint").classList.toggle("gone", sig.len() > 4);
    $(".sign .err").textContent = "";
  };
  $(".pad").addEventListener("ink", inked);
  $(".clr").onclick = () => sig.clear();
  $(".typ").onclick = () => {
    sig.strokes = typed($(".reply form").n.value.trim() || "Guest");
    inked();
  };
  $(".sealit").onclick = seal_;
  $(".share").onclick = () => {
    if (st === "no") return go("reply");
    $(".plus").inert = false;
    $(".plus").classList.add("on");
    $(".plus input").focus({ preventScroll: true });
  };
  const shutPlus = () => {
    $(".plus").classList.remove("on");
    $(".plus").inert = true;
    $(".share").focus({ preventScroll: true });
  };
  $(".nvm").onclick = shutPlus;
  $(".plus form").onsubmit = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const f = e.target,
      er = $(".plus .err");
    if (!f.pn.value.trim()) {
      er.textContent = "What's their name?";
      return f.pn.focus();
    }
    if (!/^\S+@\S+\.\S+$/.test(f.pe.value)) {
      er.textContent = "That email doesn't look right.";
      return f.pe.focus();
    }
    er.textContent = "";
    live
      .send(
        f.querySelector(".go"),
        () => live.bring(f.pn.value, f.pe.value, f.pk.value),
        (error) => (er.textContent = error.message),
      )
      .then((sent) => {
        if (!sent) return;
        shutPlus();
        f.reset();
        $(".done p").textContent = live.brought(sent.name);
        $(".share").hidden = !live.canBring();
      });
  };
  $(".skip").onclick = () => live.leave();
  $(".reply form").oninput = (e) => {
    $(".reply .err").textContent = "";
    if (e.target.name === "n") {
      const v = e.target.value.trim(),
        h = $(".who");
      h.textContent = v || "Who's this?";
      h.style.fontSize = v.length > 13 ? Math.max(21, (42 * 13) / v.length) + "px" : "";
    }
  };
  $(".reply form").onsubmit = (e) => {
    e.preventDefault();
    if (busy) return;
    const f = e.target,
      bad = (m, i) => {
        $(".err").textContent = m;
        i.focus();
      };
    $(".err").textContent = "";
    if (!f.n.value.trim()) return bad("I need a name for the door.", f.n);
    if (!/^\S+@\S+\.\S+$/.test(f.e.value)) return bad("That email doesn't look right.", f.e);
    if (!f.s.checked) return bad("No shine, no dance, no entry. Tick the box.", f.s);
    if (!live.wished(f.hb, $(".reply .go"), (m) => ($(".reply .err").textContent = m))) return;
    document.activeElement?.blur();
    go("sign");
  };
  const typed = (n) => Object.assign([], { text: n });
  async function seal_() {
    if (busy || sig.len() < 40) return;
    busy = true;
    const f = $(".reply form"),
      answered = await live.send(
        $(".sealit"),
        () =>
          live.rsvp({
            name: f.n.value,
            email: f.e.value,
            phone: f.t.value,
            instagram: f.ig.value,
            shiny: f.s.checked,
            signature: sig.strokes.text
              ? { typed: sig.strokes.text }
              : { aspect: $(".pad").clientWidth / $(".pad").clientHeight, strokes: sig.strokes },
          }),
        (error) => {
          busy = false;
          if (error.field) go("reply");
          $(error.field ? ".reply .err" : ".sign .err").textContent = error.message;
        },
      );
    if (!answered) return;
    const n = $(".reply form").n.value.trim() || "Guest";
    name = n.split(/\s+/)[0];
    glyph(press, [...name][0].toUpperCase());
    lock(RM ? 600 : 3000);
    $(".sign").classList.add("fold");
    setTimeout(
      () => {
        pressAt = performance.now();
        $(".press").classList.add("on");
        setTimeout(() => navigator.vibrate?.(34), 1050);
      },
      RM ? 0 : 260,
    );
    setTimeout(
      () => {
        $(".press").classList.remove("on");
        pressAt = 0;
        go("done");
      },
      RM ? 500 : 2900,
    );
  }
  el.addEventListener("pointermove", (e) => {
    const r = el.getBoundingClientRect();
    tx = ((e.clientX - r.left) / r.width - 0.5) * 2;
    ty = ((e.clientY - r.top) / r.height - 0.42) * 2;
    if (st === "front" && !game.on) {
      const a = Math.atan2(ty + 0.35, tx - 0.55),
        d = Math.hypot(ty + 0.35, tx - 0.55);
      frame(d < 0.12 ? 0 : 1 + ((Math.round((a + Math.PI / 2) / (Math.PI / 4)) + 8) % 8));
    }
    if (drag != null) {
      const dx = e.clientX - drag;
      moved += Math.abs(dx);
      drag = e.clientX;
      vy += dx * 0.0011;
      E = Math.min(1.7, E + Math.abs(dx) * 0.006);
      if (st === "shokoto" && !busy) {
        score = Math.min(1, score + Math.abs(dx) / 1500);
        if (score >= 1) {
          busy = true;
          cap("Fine. You can come in.", "");
          setTimeout(() => go("letter"), 1300);
        }
      }
    }
  });
  const fr_ = $(".front");
  fr_.addEventListener("pointerdown", () => (pin = true));
  for (const n of ["pointerup", "pointercancel", "pointerleave"])
    fr_.addEventListener(n, () => (pin = false));
  fr_.addEventListener("pointermove", (e) => {
    const r = $(".float").getBoundingClientRect();
    dent[0] = (e.clientX - r.left) / r.width;
    dent[1] = (e.clientY - r.top) / r.height;
    if (e.pointerType === "mouse" && !pin) dent[2] = Math.max(dent[2], 0.16);
  });
  let moved = 0;
  $(".tr").onpointerdown = (e) => {
    drag = e.clientX;
    moved = 0;
    $(".tr").setPointerCapture?.(e.pointerId);
  };
  $(".tr").onpointerup = () => {
    drag = null;
    if (st === "done" && moved < 8) step ^= 1;
  };
  $(".tr").onpointercancel = () => (drag = null);
  if (!RM && window.DeviceOrientationEvent && !DeviceOrientationEvent.requestPermission)
    addEventListener("deviceorientation", (e) => {
      if (e.gamma == null) return;
      tx = Math.max(-1, Math.min(1, e.gamma / 28));
      ty = Math.max(-1, Math.min(1, (e.beta - 45) / 32));
    });
  let last = performance.now(),
    nod = 0;
  const knee = (h, a, s) => {
    const d = a.map((v, i) => v - h[i]),
      l = Math.hypot(...d),
      b = Math.sqrt(Math.max(0.0, 0.66 * 0.66 - (l * l) / 4));
    return [(h[0] + a[0]) / 2 + s * b * 0.55, (h[1] + a[1]) / 2, (h[2] + a[2]) / 2 + b * 0.84];
  };
  function loop(now) {
    tick(loop);
    if (live.holding()) {
      doneAt += now - last;
      last = now;
      return;
    }
    const dt = Math.min(0.05, (now - last) / 1000),
      T = now / 1000;
    last = now;
    mx += (tx - mx) * 0.08;
    my += (ty - my) * 0.08;
    const sw = RM ? 0 : 1;
    bg(dt, st === "shokoto" || st === "done" || st === "no" ? 0.35 : game.on ? 0.2 : 0.75);
    el.style.setProperty("--lx", (0.5 + mx * 0.4 + Math.sin(T * 0.45) * 0.12 * sw).toFixed(3));
    if (st === "sign") sig.draw(T);
    if (pressAt) sig.drawOn($(".sg1"), sig.strokes, T, [0.5 + mx * 0.3, 0.3]);
    if (st === "done") sig.drawOn($(".sg2"), sig.strokes, T, [0.5 + mx * 0.4, 0.3]);
    if (holding && !busy) {
      hold = Math.min(1, hold + dt / 1.05);
      if (hold >= 1) open();
    } else if (!busy) hold = Math.max(0, hold - dt * 2.2);
    if (st === "front" && !RM && !game.on) {
      // He nods along on the stamp, to the song once it's playing. Bigger while he's daring them.
      const b = tune.beat() ?? T / SPB,
        big = $(".stamp").classList.contains("dares") ? 1 : 0.55;
      nod += (big - nod) * 0.06;
      const down = Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * b), 1.6);
      $(".head").style.transform =
        `translateY(${(5 * down * nod).toFixed(2)}px) rotate(${(7 * Math.sin(Math.PI * b + 0.5) * nod).toFixed(2)}deg)`;
    }
    if (st === "front" || st === "back") {
      const a = mx * 13 + Math.sin(T * 0.8) * 4 * sw,
        b = -my * 9 + Math.sin(T * 0.63) * 3 * sw,
        j = holding ? Math.sin(T * 70) * hold * 1.1 * sw : 0;
      $(".env").style.setProperty("--ry", (a + j).toFixed(2) + "deg");
      $(".env").style.setProperty("--rx", b.toFixed(2) + "deg");
      const Lt = [mx + Math.sin(T * 0.5) * 0.22 * sw, my + Math.cos(T * 0.37) * 0.18 * sw];
      dent[2] += ((pin ? 1 : 0) - dent[2]) * (pin ? 0.22 : 0.1);
      if (art && paper.ok()) {
        if (st === "front" || turn > T) paper.to(ff, 0, [0, 0, 1, 1], Lt, dent);
        if (st === "back" || turn > T) {
          const D = [1 - dent[0], dent[1], dent[2]];
          paper.to(pk, 1, [0, 0, 1, 1], Lt);
          paper.to(fp, 2, [0, 0, 1, 0.64], Lt);
        }
        $(".env").classList.toggle("lit", true);
      } else $(".env").classList.remove("lit");
      if (st === "back" && seal) {
        const e = brokeAt ? (now - brokeAt) / 1000 : 0,
          k = Math.min(1, Math.max(0, (e - 0.06) / 0.72));
        flapT = k * k * (3 - 2 * k);
        const fa = flapT * 180;
        el.style.setProperty("--fa", fa.toFixed(2) + "deg");
        const heat = Math.min(1, hold * 1.05),
          o = {
            tilt: [a / 16, -b / 16],
            heat,
            glow: brokeAt ? Math.max(0, 1 - e / 0.9) : hold,
            T: T % 100,
            zm: 2.42,
          };
        wax(seal, {
          ...o,
          side: brokeAt ? -1 : 0,
          gap: brokeAt
            ? Math.max(0.0001, 2.3 * (1 - Math.cos((Math.min(fa, 90) * Math.PI) / 180)))
            : 0,
        });
        $(".hw").style.visibility = brokeAt ? "visible" : "hidden";
        if (half && brokeAt && fa < 95)
          wax(half, { ...o, tilt: [a / 16, -b / 16 - fa / 60], side: 1, gap: 0 });
        $(".seal").classList.toggle("lit", !seal.g.isContextLost());
      }
    }
    if (pressAt && press) {
      press.u("tilt", Math.sin(T * 2) * 0.8, 0.3);
      {
        const q = Math.max(0, 1 - (now - pressAt - 900) / 900) * 0.8;
        press.u("side", 0);
        press.u("zm", 1.532);
        press.u("gap", 0);
        press.u("heat", q * 0.45);
        press.u("glow", q);
      }
      press.u("T", T % 100);
      press.draw();
    }
    if (tr && ["shokoto", "done", "no"].includes(st)) {
      const base = st === "done" ? 0.85 : st === "shokoto" ? 0.3 : 0.1;
      E += (base - E) * dt * 0.9;
      ph += dt * (3.1 + E * 2.6) * (RM ? 0.12 : 1);
      yaw += (vy - yaw * 0.9) * dt * 3;
      vy *= 0.94;
      const theirs = st === "done" && step === 0;
      let P, Y;
      if (theirs) {
        const bt = tune.beat() ?? wrapBeat(20 + (now - doneAt) / 1000 / SPB);
        const go_ = RM ? 1 : Math.max(0, Math.min(1, (bt - 22) * 2.2)),
          still = doneBeat(bt) ? go_ : 1;
        P = choreo(bt, RM ? 0.25 : still);
        Y = P.turn + Math.sin(bt * 0.4) * 0.12 * still;
      } else {
        const s = Math.sin(ph),
          e = E,
          up = (v) => Math.max(0, v),
          hx = s * 0.13 * e,
          hy = 0.42 - 0.05 * e + Math.abs(Math.cos(ph)) * 0.075 * e,
          h = [hx, hy, 0],
          aL = [-0.27 - 0.1 * e + up(s) * 0.1 * e, -0.88 + up(s) * 0.4 * e, up(s) * 0.32 * e],
          aR = [0.27 + 0.1 * e - up(-s) * 0.1 * e, -0.88 + up(-s) * 0.4 * e, up(-s) * 0.32 * e];
        P = {
          pitch: 0,
          hip: h,
          roll: -0.05 * s * e,
          aL,
          aR,
          kL: knee([hx - 0.155, hy - 0.06, 0], aL, -1),
          kR: knee([hx + 0.155, hy - 0.06, 0], aR, 1),
        };
        Y = Math.sin(ph * 0.25) * 0.38;
      }
      tr.u("hp", ...P.hip);
      tr.u("kl", ...P.kL);
      tr.u("al", ...P.aL);
      tr.u("kr", ...P.kR);
      tr.u("ar", ...P.aR);
      tr.u("roll", P.roll);
      tr.u("pt", P.pitch);
      tr.u("T", T % 100);
      tr.u("yaw", yaw + Y + mx * 0.2);
      tr.draw();
      live.drawn();
      clipFrame();
      const bar = $(".cap .bar");
      bar && bar.style.setProperty("--p", score);
    }
  }
  live.redraw=s=>{sig.strokes=s.typed?typed(s.typed):s.strokes};
  if (live.guest) {
    const s = live.guest.signature;
    name = live.guest.name;
    sig.strokes = s.typed ? typed(s.typed) : s.strokes;
  }
  go(mode);
  tick(loop);
  return { go, open, sig, game, tune };
}
/* The envelope is one sheet of lit paper: cotton grain, laid lines, pressed ink, raised foil, gilt edges. Light follows the tilt; it gives a little under your finger. */
const PAPER = `#version 300 es
precision highp float;uniform vec2 R,L;uniform vec4 G;uniform vec3 P;uniform int M;uniform sampler2D A;out vec4 o;
${ENV}
float hs(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hs(i),hs(i+vec2(1,0)),f.x),mix(hs(i+vec2(0,1)),hs(i+1.),f.x),f.y);}
float tooth(vec2 p){float w=vn(p*9.);return .30*vn(p*150.)+.22*vn(p*310.+7.)+.34*vn(vec2(p.x*26.+w*5.,p.y*170.))+.22*vn(vec2(p.x*150.,p.y*22.+w*4.))+.07*sin(p.y*690.)+.05*sin(p.x*118.);}
float ev(float x){float t=(x-.44)/.12;return x<.44?x*2.041:.898+.244*t*(1.-t);}
float seam(vec2 u){return u.y-1.+1.05*min(u.x,1.-u.x);}
float rim(vec2 u){vec2 a=min(u,1.-u)*vec2(1.42,1.);if(M==2){float x=min(u.x,1.-u.x);return min(a.y+.1,(ev(x)-u.y/.64)*.40);}return M==3?1.:min(a.x,a.y);}
float bead(float d,float at,float w){float k=(d-at)/w;return exp(-k*k);}
float H(vec2 u){vec2 p=u*vec2(1.42,1.);float h=tooth(p)*.0011;
 if(M==0){vec3 a=textureLod(A,u,1.6).rgb,b=textureLod(A,u,3.2).rgb;h+=(a.g*.7+b.g*.5)*.0058-(a.r*.6+b.r*.6)*.006;}
 if(M==1)h+=smoothstep(-.001,.004,seam(u))*.0035;
 float d=rim(u);if(M!=3){h-=bead(d,.052,.0045)*.0024;h+=smoothstep(0.,.013,d)*.006;}
 vec2 q=p-P.xy*vec2(1.42,1.);h-=P.z*.016*exp(-dot(q,q)*46.);return h;}
void main(){vec2 f=vec2(gl_FragCoord.x,R.y-gl_FragCoord.y)/R,u=mix(G.xy,G.zw,f),p=u*vec2(1.42,1.);float e=(G.w-G.y)/R.y*1.1;
 vec2 g=vec2(H(u+vec2(e/1.42,0.))-H(u-vec2(e/1.42,0.)),H(u+vec2(0.,e))-H(u-vec2(0.,e)))/(2.*e);
 vec3 n=normalize(vec3(-g*1.25,1.));vec3 l=normalize(vec3(L.x*.95-.38,L.y*.75-.62,.82));float df=max(0.,dot(n,l))/l.z*.82;
 vec3 c=mix(vec3(.95,.895,.79),vec3(1.,.972,.905),clamp(df,0.,1.2));if(M==3)df=mix(.92,df,.42);c*=.56+.48*df;
 vec2 hp=vec2(.71+L.x*.62,.40+L.y*.45);c*=M==3?1.02:.92+.16*exp(-dot(p-hp,p-hp)*2.6);c+=vec3(1.,.9,.7)*.05*pow(max(0.,dot(reflect(-l,n),vec3(0.,0.,1.))),18.);
 float fl=smoothstep(.79,.83,vn(p*vec2(38.,150.)+vn(p*12.)*6.))*.05;c*=1.-fl*vec3(.7,.9,1.2)*(M==3?.3:.8);
 if(M==1){float s=seam(u);c*=s<0.?.955-.20*exp(s*30.):1.;}
 if(M==2){float v=u.y/.64;c*=1.02-.10*exp(-v*26.);}
 vec3 gold=env(normalize(reflect(normalize(vec3((u-.5)*.9+L*vec2(-.8,-.55),-1.)),n)*vec3(1.,-1.,1.)));gold=pow(gold*vec3(1.,.73,.33)*1.18+vec3(.30,.165,.035),vec3(.78));float sw=pow(.5+.5*sin((p.x*.95+p.y*.55+L.x*.9-L.y*.4)*4.6),5.);gold+=vec3(.62,.46,.20)*sw+vec3(.10,.065,.02);
 float gi=0.;if(M==0){vec3 a=texture(A,u).rgb;float rough=smoothstep(.12,.62,vn(p*130.)*.6+vn(p*34.)*.55);c=mix(c,vec3(.24,.13,.10),a.b*.80*rough);c=mix(c,vec3(.13,.075,.045)*(.7+.5*df),a.r);gi=a.g;vec3 sh=textureLod(A,u-vec2(.0035,.0055)*vec2(1.+L.x,1.+L.y),2.).rgb;c*=1.-.30*sh.g*(1.-a.g);}
 if(M!=3)gi=max(gi,1.-smoothstep(.0075,.0095,rim(u)));c=mix(c,gold,gi);o=vec4(clamp(c,0.,1.),1.);}`;
/* A broad nib on canvas, same maths as the letter's flourishes. */
function quill(k, d, max, min) {
  const c = document.createElementNS(NS, "path");
  c.setAttribute("d", d);
  const n = c.getTotalLength(),
    N = Math.ceil(n / 1.2),
    A = [],
    B = [];
  for (let i = 0; i <= N; i++) {
    const s = (i / N) * n,
      p = c.getPointAtLength(s),
      a = c.getPointAtLength(Math.max(0, s - 0.6)),
      b = c.getPointAtLength(Math.min(n, s + 0.6)),
      th = Math.atan2(b.y - a.y, b.x - a.x),
      u = i / N,
      tp = Math.min(1, u * 8, (1 - u) * 8),
      w =
        ((min + (max - min) * Math.pow(Math.abs(Math.sin(th - 0.35)), 1.7)) * (0.2 + 0.8 * tp)) / 2;
    A.push([p.x - Math.sin(th) * w, p.y + Math.cos(th) * w]);
    B.unshift([p.x + Math.sin(th) * w, p.y - Math.cos(th) * w]);
  }
  k.beginPath();
  for (const [x, y] of A.concat(B)) k.lineTo(x, y);
  k.fill();
  for (const [x, y, r] of [
    [...(c.getPointAtLength(n) && [c.getPointAtLength(n).x, c.getPointAtLength(n).y]), max * 0.42],
  ]) {
    k.beginPath();
    k.arc(x, y, r, 0, 7);
    k.fill();
  }
}
function address(who) {
  const c = document.createElement("canvas");
  c.width = 1600;
  c.height = 1127;
  const k = c.getContext("2d");
  k.scale(4, 4);
  k.fillStyle = "#000";
  k.fillRect(0, 0, 400, 282);
  k.globalCompositeOperation = "lighter";
  /* postmark */ k.save();
  k.translate(212, 54);
  k.rotate(-0.13);
  k.strokeStyle = k.fillStyle = "#00f";
  k.lineWidth = 1.5;
  for (const r of [32, 20.5]) {
    k.beginPath();
    k.arc(0, 0, r, 0, 7);
    k.stroke();
  }
  k.font = "600 8px GeistMonoX,monospace";
  k.textAlign = "center";
  k.textBaseline = "middle";
  const ring = (s, a0, sp, r, fl) =>
    [...s].forEach((ch, i) => {
      k.save();
      k.rotate(a0 + (i - (s.length - 1) / 2) * sp);
      k.translate(0, fl ? r : -r);
      k.fillText(ch, 0, 0);
      k.restore();
    });
  ring("LONDON", 0, 0.27, 26.2);
  ring("M&H", 0, -0.27, 26.2, 1);
  k.font = "700 10px GeistMonoX,monospace";
  k.fillText("22 JAN", 0, -5.5);
  k.fillText("2027", 0, 6.5);
  for (let j = 0; j < 5; j++) {
    k.beginPath();
    for (let x = 36; x <= 128; x += 1.5) {
      const y = -19 + j * 9.5 + Math.sin((x - 36) * 0.21) * 2.7;
      x === 36 ? k.moveTo(x, y) : k.lineTo(x, y);
    }
    k.stroke();
  }
  k.restore();
  /* the name */ k.fillStyle = "#0f0";
  let f = 118;
  k.textAlign = "left";
  k.textBaseline = "alphabetic";
  do k.font = `italic 500 ${--f}px LoraX,serif`;
  while (k.measureText(who).width > 236);
  const w = k.measureText(who).width,
    l = 196 - w / 2,
    r = l + w,
    b = 208 - (118 - f) * 0.22;
  k.fillText(who, l, b);
  const h = f * 0.7;
  quill(
    k,
    `M${l + f * 0.16} ${b - h + 2}C${l - 8} ${b - h - 14} ${l - 46} ${b - h - 2} ${l - 44} ${b - h + 27}C${l - 42} ${b - h + 49} ${l - 13} ${b - h + 46} ${l - 15} ${b - h + 28}C${l - 17} ${b - h + 16} ${l - 33} ${b - h + 20} ${l - 29} ${b - h + 31}`,
    4.6,
    0.9,
  );
  quill(
    k,
    `M${r - 3} ${b - 5}C${r + 30} ${b - 20} ${r + 62} ${b + 4} ${r + 30} ${b + 19}C${r - 22} ${b + 42} ${l + w * 0.42} ${b + 8} ${l - 8} ${b + 27}C${l - 42} ${b + 39} ${l - 62} ${b + 16} ${l - 42} ${b + 9}C${l - 30} ${b + 6} ${l - 26} ${b + 19} ${l - 37} ${b + 20}`,
    5.4,
    0.95,
  );
  quill(
    k,
    `M${r + 24} ${b + 36}C${r - 10} ${b + 46} ${r - 34} ${b + 42} ${l + w * 0.55} ${b + 37}`,
    2.6,
    0.6,
  );
  return c;
}
function stationery() {
  const cv = document.createElement("canvas"),
    g = cv.getContext("webgl2", { antialias: false, alpha: false, preserveDrawingBuffer: true });
  if (!g) return null;
  const Q = g.createProgram();
  for (const [t, s] of [
    [
      g.VERTEX_SHADER,
      "#version 300 es\nvoid main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.-1.,0.,1.);}",
    ],
    [g.FRAGMENT_SHADER, PAPER],
  ]) {
    const o = g.createShader(t);
    g.shaderSource(o, s);
    g.compileShader(o);
    if (!g.getShaderParameter(o, g.COMPILE_STATUS)) console.error(g.getShaderInfoLog(o));
    g.attachShader(Q, o);
  }
  g.linkProgram(Q);
  g.useProgram(Q);
  const U = Object.fromEntries(
      ["R", "L", "G", "P", "M"].map((n) => [n, g.getUniformLocation(Q, n)]),
    ),
    d = Math.min(devicePixelRatio || 1, 2);
  g.bindTexture(g.TEXTURE_2D, g.createTexture());
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
  g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR_MIPMAP_LINEAR);
  const ink = (c) => {
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, c);
    g.generateMipmap(g.TEXTURE_2D);
  };
  const run = (w, h, m, reg, L, P) => {
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }
    g.viewport(0, 0, w, h);
    g.uniform2f(U.R, w, h);
    g.uniform2f(U.L, ...L);
    g.uniform4f(U.G, ...reg);
    g.uniform3f(U.P, ...P);
    g.uniform1i(U.M, m);
    g.drawArrays(g.TRIANGLES, 0, 3);
  };
  return {
    ink,
    ok: () => !g.isContextLost(),
    to(t, m, reg, L, P = [0, 0, 0]) {
      const w = Math.round(t.clientWidth * d),
        h = Math.round(t.clientHeight * d);
      if (!w || !h) return;
      run(w, h, m, reg, L, P);
      if (t.width !== w || t.height !== h) {
        t.width = w;
        t.height = h;
      }
      t.getContext("2d").drawImage(cv, 0, 0);
    },
    sheet(w, h) {
      run(
        Math.round(w * d),
        Math.round(h * d),
        3,
        [0, 0, (w / h / 1.42) * (h / 300), h / 300],
        [0.1, -0.1],
        [0, 0, 0],
      );
      return cv.toDataURL("image/jpeg", 0.86);
    },
  };
}

window.app = invite(document.getElementById("p"), live.guest ? "done" : "front");
