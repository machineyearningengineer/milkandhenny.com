(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s),
    $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const { PI, sin, cos, abs, min, max, exp, sqrt, hypot, random, round, floor } = Math,
    TAU = PI * 2;
  const clamp = (x, a = 0, b = 1) => min(b, max(a, x)),
    mix = (a, b, t) => a + (b - a) * t,
    smooth = (x) => ((x = clamp(x)), x * x * (3 - 2 * x));
  const RM = matchMedia("(prefers-reduced-motion:reduce)");
  const Q = new URLSearchParams(location.search);

  /* one ground, one ink, per moment */
  const INK = "#3A0610",
    LOOK = {
      ring: ["#B9B41C", INK],
      letter: ["#F7A7A0", INK],
      reply: ["#F0561D", INK],
      sign: ["#F0561D", INK],
      in: ["#3A0610", "#F7A7A0"],
      no: ["#F3E3C8", INK],
    };
  // On a guest's own page the trousers are spun out of the words, in the page's own colours.
  if (live.stage) LOOK.in = LOOK.ring;
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.substr(i, 2), 16) / 255),
    MILK = rgb("#FFF6EA");
  document.documentElement.style.setProperty("--fg4", LOOK.in[1]);

  let cv = $("#c");
  let W = 1,
    H = 1,
    D = 1000,
    dpr = 1;
  const FONT = "GeistMonoX, ui-monospace, Menlo, monospace";
  const CW = 0.72,
    CH = 1.3,
    MID = 0.27; // glyph cell in ems, centre sits .27em above the baseline
  const MAXN = 2600,
    ST = 14,
    buf = new Float32Array(MAXN * ST);
  const BELT = "milk & henny  spin me  ";
  const YARN =
    $$("#letter p")
      .map((p) => p.textContent)
      .join(" ") + " ";

  /* ---------- drawing: instanced WebGL2, or plain 2D if that is missing ---------- */
  const cells = new Map();
  let em = 176,
    cols = 1,
    rows = 6,
    atlas,
    dirtyAtlas = true;
  function cell(ch) {
    let i = cells.get(ch);
    if (i === undefined) {
      i = cells.size;
      cells.set(ch, i);
      dirtyAtlas = true;
    }
    return i;
  }
  cell("•");
  for (const c of YARN + BELT + "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'’-?!.&+[](x)")
    cell(c);
  function paintAtlas() {
    em = max(W, H) > 1000 && W > 700 ? 288 : 176;
    const cw = Math.ceil(em * CW),
      ch = Math.ceil(em * CH);
    rows = 6;
    cols = Math.ceil(cells.size / rows);
    while (cols * cw > 4000) {
      rows++;
      cols = Math.ceil(cells.size / rows);
    }
    atlas = atlas || document.createElement("canvas");
    atlas.width = cols * cw;
    atlas.height = rows * ch;
    const x = atlas.getContext("2d");
    x.fillStyle = "#fff";
    x.font = `700 ${em}px ${FONT}`;
    x.textAlign = "center";
    for (const [c, i] of cells) {
      const cx = ((i % cols) + 0.5) * cw,
        cy = (((i / cols) | 0) + 0.5) * ch;
      if (c === "•") {
        x.beginPath();
        x.arc(cx, cy, em * 0.235, 0, TAU);
        x.fill();
      } else x.fillText(c, cx, cy + MID * em);
    }
    dirtyAtlas = false;
  }
  function makeGL() {
    if (Q.has("nogl")) return null;
    const gl = cv.getContext("webgl2", {
      antialias: false,
      alpha: false,
      powerPreference: "high-performance",
    });
    if (!gl) return null;
    const prog = (v, f) => {
      const p = gl.createProgram();
      for (const [t, s] of [
        [gl.VERTEX_SHADER, v],
        [gl.FRAGMENT_SHADER, f],
      ]) {
        const o = gl.createShader(t);
        gl.shaderSource(o, "#version 300 es\nprecision highp float;" + s);
        gl.compileShader(o);
        if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(o));
        gl.attachShader(p, o);
      }
      gl.linkProgram(p);
      const u = {};
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
        const n = gl.getActiveUniform(p, i).name;
        u[n] = gl.getUniformLocation(p, n);
      }
      return { p, u };
    };
    const IR = `uniform vec4 iris;uniform vec3 view;float hole(){vec2 c=vec2(gl_FragCoord.x,view.y*view.z-gl_FragCoord.y)/view.z-iris.xy;vec2 r=max(iris.zw,vec2(.001));float k=length(c/r);return iris.z<1.?0.:clamp((1.-k)*min(r.x,r.y)*view.z+.5,0.,1.);}`;
    const bg = prog(
      `in vec2 q;void main(){gl_Position=vec4(q*2.-1.,.999,1);}`,
      IR + `uniform vec3 a,b;out vec4 o;void main(){o=vec4(mix(a,b,hole()),1);}`,
    );
    const ty = prog(
      `in vec2 q;in vec4 p;in vec4 r;in vec4 m;in vec2 j;uniform vec2 vp,grid;uniform float D,T,tile;out vec2 uv;out vec2 fa;
    vec3 rot(vec3 v){return v+2.*cross(r.xyz,cross(r.xyz,v)+r.w*v);}
    void main(){vec3 n=rot(vec3(0,0,1));vec2 l=(q-.5)*vec2(${CW},${CH});vec3 c=p.xyz;float s=p.w;
      vec3 e=normalize(vec3(vp*.5,D)-c);float face=dot(n,e);
      if(tile>.5){l=(q-.5)*vec2(.8,1.05)*(m.w>1.5?1.4:1.);c-=n*s*.34;if(face<=0.||m.w<.5)s=0.;}
      vec3 k=rot(normalize(vec3(j*.34,1)));
      float f=smoothstep(.988,.9992,dot(k,normalize(vec3(sin(T*.8)*.55,-.3,1))))+smoothstep(.988,.9992,dot(k,normalize(vec3(cos(T*.53)*.8,.25,1))))+smoothstep(.99,.9994,dot(k,normalize(vec3(sin(T*.37+2.)*.3,.55*cos(T*.6),1))));
      f=smoothstep(.3,.7,f)*min(m.z,1.)*step(0.,face);s*=1.+.16*f;f=max(f,m.z-1.);
      vec3 w=c+rot(vec3(l*s,0));
      float a=face<0.?mix(.42,.3,min(m.w,1.)):mix(.5,1.,smoothstep(0.,.75,face));
      fa=vec2(f,a*m.y);float i=m.x;uv=(vec2(mod(i,grid.x),floor(i/grid.x))+q)/grid;
      gl_Position=vec4((w.x*2./vp.x-1.),(1.-w.y*2./vp.y),-w.z/4000.,1.-w.z/D);}`,
      IR +
        `in vec2 uv;in vec2 fa;uniform sampler2D tx;uniform vec3 ia,ib,milk;uniform float tile;out vec4 o;void main(){if(tile>.5){o=vec4(1);return;}
      float t=texture(tx,uv,-.7).r*fa.y;o=vec4(mix(mix(ia,ib,hole()),milk,fa.x)*t,t);}`,
    );
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const inst = gl.createBuffer();
    const vb = gl.createVertexArray();
    gl.bindVertexArray(vb);
    let l = gl.getAttribLocation(bg.p, "q");
    gl.enableVertexAttribArray(l);
    gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
    const vt = gl.createVertexArray();
    gl.bindVertexArray(vt);
    l = gl.getAttribLocation(ty.p, "q");
    gl.enableVertexAttribArray(l);
    gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, inst);
    gl.bufferData(gl.ARRAY_BUFFER, buf.byteLength, gl.DYNAMIC_DRAW);
    let off = 0;
    for (const [n, c] of [
      ["p", 4],
      ["r", 4],
      ["m", 4],
      ["j", 2],
    ]) {
      l = gl.getAttribLocation(ty.p, n);
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, c, gl.FLOAT, false, ST * 4, off * 4);
      gl.vertexAttribDivisor(l, 1);
      off += c;
    }
    const tex = gl.createTexture();
    gl.enable(gl.BLEND);
    return {
      type: "gl",
      draw(n, t) {
        gl.viewport(0, 0, cv.width, cv.height);
        if (dirtyAtlas) {
          paintAtlas();
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, atlas);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          const an = gl.getExtension("EXT_texture_filter_anisotropic");
          if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 4);
        }
        gl.depthMask(true);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.disable(gl.DEPTH_TEST);
        gl.useProgram(bg.p);
        gl.bindVertexArray(vb);
        gl.blendFunc(gl.ONE, gl.ZERO);
        gl.uniform3fv(bg.u.a, look.g);
        gl.uniform3fv(bg.u.b, look.g2);
        gl.uniform4f(bg.u.iris, iris.x, iris.y, iris.rx, iris.ry);
        gl.uniform3f(bg.u.view, W, H, dpr);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (!n) return;
        gl.useProgram(ty.p);
        gl.bindVertexArray(vt);
        gl.bindBuffer(gl.ARRAY_BUFFER, inst);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf, 0, n * ST);
        const u = ty.u;
        gl.uniform2f(u.vp, W, H);
        gl.uniform2f(u.grid, cols, rows);
        gl.uniform1f(u.D, D);
        gl.uniform1f(u.T, t);
        gl.uniform4f(u.iris, iris.x, iris.y, iris.rx, iris.ry);
        gl.uniform3f(u.view, W, H, dpr);
        gl.uniform3fv(u.ia, look.i);
        gl.uniform3fv(u.ib, look.i2);
        gl.uniform3fv(u.milk, MILK);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.uniform1f(u.tile, 1);
        gl.colorMask(false, false, false, false);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
        gl.colorMask(true, true, true, true);
        gl.depthMask(false);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.uniform1f(u.tile, 0);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
      },
    };
  }
  function make2D() {
    const x = cv.getContext("2d"),
      css = (c) => `rgb(${c.map((v) => round(v * 255))})`;
    let names;
    if (!x) return { type: "none", draw() {} };
    return {
      type: "2d",
      draw(n) {
        if (dirtyAtlas || !names) {
          names = [...cells.keys()];
          dirtyAtlas = false;
        }
        x.setTransform(dpr, 0, 0, dpr, 0, 0);
        x.globalAlpha = 1;
        x.fillStyle = css(look.g);
        x.fillRect(0, 0, W, H);
        if (iris.rx > 1) {
          x.fillStyle = css(look.g2);
          x.beginPath();
          x.ellipse(iris.x, iris.y, iris.rx, iris.ry, 0, 0, TAU);
          x.fill();
        }
        x.fillStyle = css(iris.rx > 1 ? look.i2 : look.i);
        x.textAlign = "center";
        x.font = `700 40px ${FONT}`;
        for (let o = 0; o < n * ST; o += ST) {
          const [px, py, pz, s, a, b, c, w, ci, al, , so] = buf.subarray(o, o + 12),
            f = 1 / (1 - pz / D),
            nz = 1 - 2 * (a * a + b * b);
          if (f <= 0 || s < 0.5 || al < 0.02 || (so > 0.5 && nz < 0)) continue;
          const k = (s / 40) * f * dpr;
          x.setTransform(
            k * (1 - 2 * (b * b + c * c)),
            k * 2 * (a * b + c * w),
            k * 2 * (a * b - c * w),
            k * (1 - 2 * (a * a + c * c)),
            ((px - W / 2) * f + W / 2) * dpr,
            ((py - H / 2) * f + H / 2) * dpr,
          );
          x.globalAlpha = al * (nz < 0 ? 0.4 : mix(0.5, 1, smooth(nz / 0.75)));
          if (names[ci] === "•") {
            x.beginPath();
            x.arc(0, 0, 9.4, 0, TAU);
            x.fill();
          } else x.fillText(names[ci], 0, MID * 40);
        }
      },
    };
  }
  let R;
  try {
    R = makeGL();
  } catch (e) {
    console.warn(e.message);
  }
  R = R || make2D();
  // if the graphics context dies or throws, carry on in plain 2D on a fresh canvas
  function fallTo2D() {
    if (R.type === "2d") return;
    const n = cv.cloneNode();
    cv.replaceWith(n);
    cv = n;
    cv.width = round(W * dpr);
    cv.height = round(H * dpr);
    drawn = false;
    R = make2D();
    document.documentElement.classList.add("nogl");
    for (const g of gl) if (g.B.k === "dom" && g.B.live && !g.A) g.dead = 1;
    wake();
  }
  cv.addEventListener("webglcontextlost", fallTo2D);
  let drawn = false;
  function paintFrame(n) {
    try {
      R.draw(n, RM.matches ? now * 0.25 : now);
    } catch (e) {
      if (R.type === "2d") return;
      console.warn(e.message);
      fallTo2D();
      try {
        R.draw(n, now);
      } catch {
        return;
      }
    }
    if (!drawn && R.type !== "none") {
      drawn = true;
      cv.style.visibility = "visible";
    }
  }

  /* ---------- colour and the hole in the middle of the ring ---------- */
  const look = {
    g: rgb(LOOK.ring[0]),
    i: rgb(INK),
    g2: rgb(LOOK.ring[0]),
    i2: rgb(INK),
    name: "ring",
  };
  const iris = { x: 0, y: 0, rx: 0, ry: 0, t0: -1, r0: 0, R: 0, sq: 0.3 };
  function paint(name) {
    look.name = name;
    look.g = look.g2 = rgb(LOOK[name][0]);
    look.i = look.i2 = rgb(LOOK[name][1]);
    iris.rx = iris.ry = 0;
    iris.t0 = -1;
    theme(name);
  }
  function theme(name) {
    const r = document.documentElement.style;
    r.setProperty("--g", LOOK[name][0]);
    r.setProperty("--fg", LOOK[name][1]);
    $("meta[name=theme-color]").content = LOOK[name][0];
  }

  /* ---------- where a letter can be ---------- */
  const T = { x: 0, y: 0, z: 0, a: 0, b: 0, c: 0, w: 1, s: 1, al: 1, fl: 1, so: 0 };
  function basis(ax, ay, az, bx, by, bz, cx, cy, cz) {
    // columns -> quaternion
    const tr = ax + by + cz;
    let s;
    if (tr > 0) {
      s = 0.5 / sqrt(tr + 1);
      T.w = 0.25 / s;
      T.a = (bz - cy) * s;
      T.b = (cx - az) * s;
      T.c = (ay - bx) * s;
    } else if (ax > by && ax > cz) {
      s = 2 * sqrt(1 + ax - by - cz);
      T.w = (bz - cy) / s;
      T.a = 0.25 * s;
      T.b = (bx + ay) / s;
      T.c = (cx + az) / s;
    } else if (by > cz) {
      s = 2 * sqrt(1 + by - ax - cz);
      T.w = (cx - az) / s;
      T.a = (bx + ay) / s;
      T.b = 0.25 * s;
      T.c = (cy + bz) / s;
    } else {
      s = 2 * sqrt(1 + cz - ax - by);
      T.w = (ay - bx) / s;
      T.a = (cx + az) / s;
      T.b = (cy + bz) / s;
      T.c = 0.25 * s;
    }
  }
  const st = {
    cx: 0,
    cy: 0,
    S: 400,
    R: 140,
    tilt: 0.34,
    roll: -0.12,
    k: 0,
    yaw: 0.5,
    om: 0,
    wob: 0,
    bias: 0,
    mid: 0,
    A: 0,
    squat: 0,
    settle: false,
    auto: false,
    engaged: false,
    hoop: false,
    step: 1,
    dm: 1,
    face: 0,
    phase: 0,
    dropped: false,
    hit: 0,
    lean: 0,
    n: 24,
    hx: 0,
    hy: 0,
    e: 0,
  };
  const G = new Float64Array(9);
  let beltN = BELT.length;
  const LT = 0.262; // where the legs start
  const prof = (u, a, b, c) => (u < 0.5 ? mix(a, b, smooth(u * 2)) : mix(b, c, smooth(u * 2 - 1)));
  const legs = [0, 1].map(() => Array.from({ length: 24 }, () => new Float64Array(14)));
  const N_HIP = 5,
    N_LEG = 20,
    PITCH = 0.0365,
    FS = 0.0465;

  /* two steps: 1 = the shared one from dance.js, 0 = the older two-step people get by tapping the trousers */
  const PIV = 0.225,
    JS = 0.625; // pelvis pivot, and dance.js units -> trouser heights
  const H0 = { x: 0, y: 0, z: 0, r: 0, p: 0, k: 0, turn: 0, d: null };
  const ramp = (a, b, v) => smooth((v - a) / (b - a));
  function hips(B, o) {
    const A = st.A,
      s0 = sin(B * PI) * A,
      b = abs(cos(B * PI)),
      d = (o.d = shokotoDance(B, A)),
      m = st.dm;
    o.p = d.pitch * m;
    o.k = d.shake * m;
    o.x = mix(0.05 * s0, JS * d.hip[0], m);
    o.y = mix(0.03 * b * A, JS * (0.36 - d.hip[1]), m) + st.squat * 0.12;
    o.z = JS * d.hip[2] * m;
    o.r = mix(0.1 * s0, d.roll, m);
    o.turn = d.turn * m;
    return o;
  }
  const P = new Float64Array(9),
    N = new Float64Array(9),
    cum = new Float64Array(17);
  function limbs(B, side, h) {
    // N: socket, knee, ankle of the shared step. P: hip, bend, foot of the older one. Same space as the waist.
    const A = st.A,
      c = cos(h.r),
      s = sin(h.r),
      lx = side * 0.107,
      ly = LT - PIV,
      d = h.d,
      a = side < 0 ? d.aL : d.aR,
      k = side < 0 ? d.kL : d.kR;
    const lp = ly * cos(h.p);
    N[0] = P[0] = h.x + c * lx - s * lp;
    N[1] = P[1] = PIV + h.y + s * lx + c * lp;
    N[2] = P[2] = h.z - ly * sin(h.p);
    const wide = side * (0.03 + 0.03 * h.k) * (1 - clamp((a[1] + 0.8) / 0.35)); // flares this wide need the feet further apart
    N[3] = k[0] * JS + wide * 0.6;
    N[4] = LT + (0.3 - k[1]) * JS;
    N[5] = k[2] * JS;
    const out = (side * wide) / (hypot(a[0], a[2]) || 1);
    N[6] = a[0] * (JS * (wide ? 1 : 0.94) + out);
    N[7] = LT + (0.3 - a[1]) * JS;
    N[8] = a[2] * (JS + out); // pushed out along the line from the middle, so a planted foot stays planted when the belt twists

    const ph = B * PI,
      S = sin(ph) * side,
      lift = smooth(max(0, S) * 1.25) * A,
      v = smooth((sin(ph / 8) + 0.25) * 2.5),
      tw = sin(ph * 2 + side) * A;
    P[6] = side * (0.165 + 0.05 * A + 0.09 * lift * (1 - v));
    P[7] = 1 - 0.17 * lift;
    P[8] = 0.02 + 0.1 * lift * v - 0.05 * lift * (1 - v);
    P[3] =
      (P[0] + P[6]) / 2 + side * (0.015 + 0.12 * lift * (1 - v) + 0.02 * A) + 0.05 * tw * v * side;
    P[4] = 0.72 - 0.12 * lift;
    P[5] = 0.04 + 0.13 * lift;
  }
  function along(u, k) {
    // a point on the leg: thigh, rounded knee, shin
    const q = 1 - u,
      old =
        q * q * q * P[k] +
        3 * q * q * u * (k === 1 ? P[1] + 0.2 : P[k]) +
        3 * q * u * u * P[k + 3] +
        u * u * u * P[k + 6];
    if (st.dm < 0.001) return old;
    const a = N[k],
      b = N[k + 3],
      c = N[k + 6],
      m1 = (a + b) / 2,
      m2 = (b + c) / 2;
    let n;
    if (u < 0.25) n = mix(a, m1, u * 4);
    else if (u > 0.75) n = mix(m2, c, u * 4 - 3);
    else {
      const v = (u - 0.25) * 2,
        w = 1 - v;
      n = w * w * m1 + 2 * w * v * b + v * v * m2;
    }
    return mix(old, n, st.dm);
  }
  const G2 = new Float64Array(9);
  let M = G,
    ox = 0,
    oy = 0; // G turns the trousers, G2 turns the hoop once it has come off the waist
  function turnTo(o, tl, ro, ya) {
    // Rz * Rx * Ry, y pointing down
    const cy = cos(ya),
      sy = sin(ya),
      ct = cos(tl),
      sn = sin(tl),
      cr = cos(ro),
      sr = sin(ro),
      m3 = -sy * sn,
      m5 = cy * sn;
    o[0] = cr * cy - sr * m3;
    o[1] = -sr * ct;
    o[2] = cr * sy - sr * m5;
    o[3] = sr * cy + cr * m3;
    o[4] = cr * ct;
    o[5] = sr * sy + cr * m5;
    o[6] = -sy * ct;
    o[7] = -sn;
    o[8] = cy * ct;
  }
  const HR = 0.4; // hoop radius, in trouser heights
  let pc = 1,
    ps = 0,
    qc = 1,
    qs = 0;
  const hl = {};
  function frame(t) {
    const B = RM.matches ? 0.25 : rawBeat();
    st.dm += ((st.step ? 1 : 0) - st.dm) * 0.12;
    hips(song(max(0, B)), H0);
    st.e = smooth(st.k * 3.2);
    st.hx = H0.x * st.e;
    st.hy = H0.y * st.e;
    pc = cos(H0.r * st.e);
    ps = sin(H0.r * st.e);
    qc = cos(H0.p * st.e);
    qs = sin(H0.p * st.e);
    // the big kick goes out to one side, so the whole pair steps across to make room for it
    st.lean =
      st.S * (W < 900 ? 0.12 : 0.06) * clamp((-H0.d.aL[0] - 0.36) / 0.3) * st.dm * st.A * st.e;
    const w1 = st.wob * cos(st.yaw + t * 2),
      w2 = st.wob * 0.8 * sin(st.yaw + t * 2);
    if (st.hoop) {
      turnTo(G, 0.12, 0, 0.16 * sin(t * (RM.matches ? 0.2 : 0.6)) + H0.turn);
      turnTo(
        G2,
        st.tilt + w1 + 0.05 * sin(t * (RM.matches ? 0.3 : 1.3)),
        st.roll + w2 + 0.05 * cos(t * (RM.matches ? 0.3 : 1.3)),
        st.yaw,
      );
      st.bx = st.bz = mix(st.R, HR * st.S, st.e);
    } else {
      turnTo(G, st.tilt + w1, st.roll + w2, st.yaw + H0.turn * st.e);
      st.bx = mix(st.R, 0.182 * st.S, st.e);
      st.bz = mix(st.R, 0.125 * st.S, st.e);
    }
    const flare = 1 + min(0.42, abs(st.hoop ? 0 : st.om) * 0.028) * smooth(st.k * 1.5);
    for (let r = 0; r < N_LEG; r++) {
      const u0 = r / (N_LEG - 1),
        Bl = B - u0 * 0.09;
      hips(song(max(0, Bl)), hl); // the hems arrive a touch late, like cloth
      for (let i = 0; i < 2; i++) {
        const L = legs[i][r];
        limbs(Bl, i ? 1 : -1, hl);
        cum[0] = 0;
        for (let k = 1, x = P[0], y = P[1], z = P[2]; k <= 16; k++) {
          const X = along(k / 16, 0),
            Y = along(k / 16, 1),
            Z = along(k / 16, 2);
          cum[k] = cum[k - 1] + hypot(X - x, Y - y, Z - z);
          x = X;
          y = Y;
          z = Z;
        }
        let c = 0;
        const want = u0 * cum[16];
        while (c < 15 && cum[c + 1] < want) c++;
        const u = clamp((c + (want - cum[c]) / (cum[c + 1] - cum[c])) / 16),
          h = 0.04,
          ua = max(0, u - h),
          ub = min(1, u + h);
        L[0] = along(u, 0);
        L[1] = along(u, 1);
        L[2] = along(u, 2);
        let dx = along(ub, 0) - along(ua, 0),
          dy = along(ub, 1) - along(ua, 1),
          dz = along(ub, 2) - along(ua, 2),
          l = 1 / hypot(dx, dy, dz);
        dx *= l;
        dy *= l;
        dz *= l;
        // the first rows hang square to the hips, then turn to follow the thigh, so they never ride over each other
        const v = ramp(-0.05, 0.6, u),
          cp = cos(hl.p);
        dx = mix(-sin(hl.r) * cp, dx, v);
        dy = mix(cos(hl.r) * cp, dy, v);
        dz = mix(-sin(hl.p), dz, v);
        l = 1 / hypot(dx, dy, dz);
        dx *= l;
        dy *= l;
        dz *= l;
        let sx = 1 - dx * dx,
          sy = -dy * dx,
          sz = -dz * dx;
        l = 1 / hypot(sx, sy, sz);
        sx *= l;
        sy *= l;
        sz *= l;
        L[3] = dx;
        L[4] = dy;
        L[5] = dz;
        L[6] = sx;
        L[7] = sy;
        L[8] = sz;
        L[9] = sy * dz - sz * dy;
        L[10] = sz * dx - sx * dz;
        L[11] = sx * dy - sy * dx;
        const f = mix(1, flare, u * u);
        L[12] = prof(u, 0.116, 0.098, 0.152) * f;
        L[13] = prof(u, 0.142, 0.108, 0.15) * f;
      }
    }
  }
  function place(x, y, z) {
    T.x = st.cx + ox + st.lean + (M[0] * x + M[1] * y + M[2] * z);
    T.y = st.cy + oy + (M[3] * x + M[4] * y + M[5] * z);
    T.z = M[6] * x + M[7] * y + M[8] * z;
  }
  function orient(xx, xy, xz, yx, yy, yz) {
    // tangent + down
    let l = 1 / hypot(xx, xy, xz);
    xx *= l;
    xy *= l;
    xz *= l;
    let d = xx * yx + xy * yy + xz * yz;
    yx -= d * xx;
    yy -= d * xy;
    yz -= d * xz;
    l = 1 / hypot(yx, yy, yz);
    yx *= l;
    yy *= l;
    yz *= l;
    const zx = xy * yz - xz * yy,
      zy = xz * yx - xx * yz,
      zz = xx * yy - xy * yx,
      g = M;
    basis(
      g[0] * xx + g[1] * xy + g[2] * xz,
      g[3] * xx + g[4] * xy + g[5] * xz,
      g[6] * xx + g[7] * xy + g[8] * xz,
      g[0] * yx + g[1] * yy + g[2] * yz,
      g[3] * yx + g[4] * yy + g[5] * yz,
      g[6] * yx + g[7] * yy + g[8] * yz,
      g[0] * zx + g[1] * zy + g[2] * zz,
      g[3] * zx + g[4] * zy + g[5] * zz,
      g[6] * zx + g[7] * zy + g[8] * zz,
    );
  }
  // the same two, for anything sewn to the hips
  function placeHip(x, y, z) {
    const S = st.S,
      y0 = y - PIV * S,
      d = y0 * qc + z * qs;
    z = z * qc - y0 * qs;
    place(
      H0.x * st.e * S + pc * x - ps * d,
      (PIV + H0.y * st.e) * S + ps * x + pc * d,
      z + H0.z * st.e * S,
    );
  }
  const orientHip = (a, b0, c0, d, e0, f0) => {
    const b = b0 * qc + c0 * qs,
      c = c0 * qc - b0 * qs,
      e = e0 * qc + f0 * qs,
      f = f0 * qc - e0 * qs;
    orient(pc * a - ps * b, ps * a + pc * b, c, pc * d - ps * e, ps * d + pc * e, f);
  };
  const onHoop = () => {
      M = G2;
      ox = H0.x * 0.55 * st.e * st.S;
      oy = (H0.y * 0.5 + 0.045) * st.e * st.S;
    },
    offHoop = () => {
      M = G;
      ox = oy = 0;
    };

  const ptr = { x: 0, y: 0, on: 0, want: 0 };
  function target(F, g, t) {
    T.al = 1;
    T.fl = 1;
    T.so = 0;
    const S = st.S;
    switch (F.k) {
      case "belt": {
        const th =
            ((F.j + (F.j > 12 && state === "ring" ? 6 * smooth(st.k) : 0) - st.bias) / beltN) * TAU,
          s = sin(th),
          c = cos(th);
        if (st.hoop) {
          onHoop();
          place(st.bx * s, 0, st.bz * c);
          orient(c, 0, -s, 0, 1, 0);
          offHoop();
        } else {
          placeHip(st.bx * s, 0, st.bz * c);
          orientHip(st.bx * c, 0, -st.bz * s, 0, 1, 0);
        }
        const per = PI * (3 * (st.bx + st.bz) - sqrt((3 * st.bx + st.bz) * (st.bx + 3 * st.bz)));
        T.s = per / beltN / 0.61;
        T.so = st.k > 0.9 && !st.hoop ? 1 : 0;
        if (st.hoop && g.ch !== "•") {
          T.fl = 2;
          T.so = 2;
          T.s *= 1.35;
        }
        break;
      }
      case "hoop": {
        const m = F.m,
          w = (sigW() * S * st.bx) / (HR * S),
          th = (m.bx * w) / st.bx,
          s = sin(th),
          c = cos(th),
          ca = cos(m.an),
          sa = sin(m.an);
        onHoop();
        place(st.bx * s, m.by * w, st.bx * c);
        orient(ca * c, sa, -ca * s, -sa * c, ca, sa * s);
        offHoop();
        T.s = m.f * w * 1.12;
        T.fl = 2;
        T.so = st.e > 0.9 ? 2 : 0;
        break;
      }
      case "ink": {
        T.x = pad.x + F.u * pad.w;
        T.y = pad.y + F.v * pad.h;
        T.s = F.f * pad.w;
        const heat = RM.matches ? 0 : exp(-(t - F.b) * 1.5),
          dx = T.x - pad.px,
          dy = T.y - pad.py,
          q = RM.matches ? 0 : exp(-(dx * dx + dy * dy) / 2600) * pad.on;
        T.z = q * 30;
        T.fl = 1 + heat;
        const ry = RM.matches
            ? 0
            : 0.5 * sin(t * 2.1 - F.i * 0.16) + clamp(dx / 40, -1, 1) * q * 0.9,
          s1 = sin(F.an / 2),
          c1 = cos(F.an / 2),
          s2 = sin(ry / 2),
          c2 = cos(ry / 2);
        T.a = -s1 * s2;
        T.b = c1 * s2;
        T.c = s1 * c2;
        T.w = c1 * c2;
        break;
      }
      case "body": {
        const th = F.th,
          s = sin(th),
          c = cos(th);
        if (F.r < N_HIP) {
          const u = (F.r + 1) / (N_HIP + 0.5),
            a = mix(0.182, 0.216, smooth(u * 1.2)) * S,
            b = mix(0.125, 0.15, smooth(u * 1.2)) * S,
            y = (0.074 + F.r * PITCH) * S;
          placeHip(a * s, y, b * c);
          orientHip(a * c, 0, -b * s, 0.09 * s, 1, 0.06 * c);
        } else {
          const L = legs[F.leg][F.r - N_HIP],
            a = L[12] * S,
            b = L[13] * S,
            x = L[0] * S + L[6] * a * s + L[9] * b * c,
            y = L[1] * S + L[7] * a * s + L[10] * b * c,
            z = L[2] * S + L[8] * a * s + L[11] * b * c;
          place(x, y, z);
          orient(
            L[6] * a * c - L[9] * b * s,
            L[7] * a * c - L[10] * b * s,
            L[8] * a * c - L[11] * b * s,
            L[3],
            L[4],
            L[5],
          );
        }
        T.s = FS * S;
        T.so = 1;
        T.fl = 1 + st.hit;
        break;
      }
      case "tuck": {
        const s = sin(F.th),
          c = cos(F.th);
        placeHip(st.bx * s, 0, st.bz * c);
        orientHip(st.bx * c, 0, -st.bz * s, 0, 1, 0);
        T.s = FS * S;
        T.al = 0;
        break;
      }
      case "dom": {
        T.x = F.x;
        T.y = F.y - F.sec.scrollTop;
        T.z = 0;
        T.a = T.b = T.c = 0;
        T.w = 1;
        T.s = F.fs;
        T.fl = F.live && !RM.matches ? 0.95 : 0;
        if (F.live && !RM.matches) {
          const dx = T.x - ptr.x,
            dy = T.y - ptr.y,
            r = F.fs * 1.3,
            i = exp(-(dx * dx + dy * dy) / (r * r)) * ptr.on,
            ry = 0.42 * sin(t * 1.15 - F.i * 0.55) + clamp(dx / r, -1, 1) * i * 1.1,
            rx = 0.2 * sin(t * 0.8 - F.i * 0.4) - clamp(dy / r, -1, 1) * i * 0.8;
          T.z = i * F.fs * 0.5;
          const a = sin(rx / 2),
            b = sin(ry / 2),
            ca = cos(rx / 2),
            cb = cos(ry / 2);
          T.a = a * cb;
          T.b = ca * b;
          T.c = -a * b;
          T.w = ca * cb;
        }
        break;
      }
      case "iris": {
        const r = iris.R * (1 + F.o),
          c = cos(F.an),
          s = sin(F.an);
        T.x = iris.x + r * c;
        T.y = iris.y + r * s * mix(iris.sq, 1, iris.p || 0);
        T.z = 90 * F.o + 30;
        const h = (F.an + PI / 2) / 2;
        T.a = T.b = 0;
        T.c = sin(h);
        T.w = cos(h);
        T.s = F.fs * (1 + (iris.R / max(W, H)) * 1.1);
        T.fl = 0.6;
        break;
      }
      case "fall":
        T.x = F.x;
        T.y = H + F.d;
        T.z = F.z;
        T.a = F.q[0];
        T.b = F.q[1];
        T.c = F.q[2];
        T.w = F.q[3];
        T.s = F.fs;
        break;
      case "snap":
        T.x = F.x;
        T.y = F.y;
        T.z = F.z;
        T.a = F.q[0];
        T.b = F.q[1];
        T.c = F.q[2];
        T.w = F.q[3];
        T.s = F.s;
        T.al = F.al;
        T.so = 0;
        break;
    }
  }
  const rq = (m = 1) => {
    let q = [(random() - 0.5) * m, (random() - 0.5) * m, (random() - 0.5) * m * 0.6, 1 - m * 0.9],
      l = hypot(...q);
    return q.map((v) => v / l);
  };

  /* ---------- letters ---------- */
  let gl = []; // every letter in the air
  const letter = (ch, A, B, t0, om = 8, z = 0.72) => ({
    ch,
    ci: cell(ch),
    A,
    B,
    t0,
    om,
    z,
    e: 0,
    j0: random() * 2 - 1,
    j1: random() * 2 - 1,
    x: 0,
    y: 0,
    zz: 0,
    a: 0,
    b: 0,
    c: 0,
    w: 1,
    s: 0,
    al: 0,
    pop: -9,
    lift: 0,
  });
  const snap = (g) => ({
    k: "snap",
    x: g.x,
    y: g.y,
    z: g.zz,
    q: [g.a, g.b, g.c, g.w],
    s: g.s,
    al: g.al,
  });
  const move = (g, B, t0, om = 8, z = 0.72, e = 0) => {
    const pr = g.A ? spring(now - g.t0, g) : 1;
    g.A = pr > 0.96 || now < g.t0 ? (now < g.t0 && g.A ? g.A : g.B) : snap(g);
    g.B = B;
    g.t0 = t0;
    g.om = om;
    g.z = z;
    g.e = e;
  };
  function spring(t, g) {
    if (t <= 0) return 0;
    if (g.e) {
      t = t / g.om;
      return t >= 1 ? 1 : t * t;
    }
    const zo = g.z * g.om,
      wd = g.om * sqrt(1 - g.z * g.z);
    return 1 - exp(-zo * t) * (cos(wd * t) + (zo / wd) * sin(wd * t));
  }
  function step(t) {
    let back = 0,
      front = gl.length;
    for (const g of gl) {
      if (g.dead) continue;
      let al, s, so, fl;
      if (g.A) {
        const w = spring(t - g.t0, g);
        if ((t - g.t0) * g.om * g.z > (g.e ? 1e9 : 7.5) || (g.e && w >= 1)) {
          if (g.B.k === "fall") {
            g.dead = 1;
            continue;
          }
          g.A = null;
        }
        if (w <= 0) {
          target(g.A, g, t);
          g.x = T.x;
          g.y = T.y;
          g.zz = T.z;
          g.a = T.a;
          g.b = T.b;
          g.c = T.c;
          g.w = T.w;
          s = T.s;
          al = T.al;
          so = T.so;
          fl = T.fl;
        } else {
          target(g.A || g.B, g, t);
          const x = T.x,
            y = T.y,
            z = T.z,
            a = T.a,
            b = T.b,
            c = T.c,
            q = T.w,
            s1 = T.s,
            a1 = T.al,
            f1 = T.fl;
          target(g.B, g, t);
          const c1 = clamp(w);
          g.x = mix(x, T.x, w);
          g.y = mix(y, T.y, w);
          g.zz = mix(z, T.z, w) + g.lift * sin(PI * c1);
          const d = a * T.a + b * T.b + c * T.c + q * T.w < 0 ? -1 : 1;
          g.a = mix(a, T.a * d, w);
          g.b = mix(b, T.b * d, w);
          g.c = mix(c, T.c * d, w);
          g.w = mix(q, T.w * d, w);
          const l = 1 / (hypot(g.a, g.b, g.c, g.w) || 1);
          g.a *= l;
          g.b *= l;
          g.c *= l;
          g.w *= l;
          s = max(0, mix(s1, T.s, w));
          al = mix(a1, T.al, clamp(w * 1.6));
          so = w > 0.97 ? T.so : 0;
          fl = max(f1, T.fl, g.B.k === "dom" ? 1 - c1 : 0);
        }
      } else {
        target(g.B, g, t);
        g.x = T.x;
        g.y = T.y;
        g.zz = T.z;
        g.a = T.a;
        g.b = T.b;
        g.c = T.c;
        g.w = T.w;
        s = T.s;
        al = T.al;
        so = T.so;
        fl = T.fl;
      }
      g.s = s;
      g.al = al;
      const pp = t - g.pop;
      if (pp < 1.4) {
        const v = 1 - exp(-7 * pp) * cos(11 * pp);
        s *= max(0, v);
        const h = (1 - clamp(v)) * PI * 0.5,
          sh = sin(h),
          ch = cos(h),
          a = g.a,
          b = g.b,
          c = g.c,
          w = g.w;
        g.a2 = a * ch - c * sh;
        g.b2 = b * ch + w * sh;
        g.c2 = c * ch + a * sh;
        g.w2 = w * ch - b * sh;
      } else {
        g.a2 = g.a;
        g.b2 = g.b;
        g.c2 = g.c;
        g.w2 = g.w;
      }
      if (s < 0.3 || al < 0.01) continue;
      const nz = 1 - 2 * (g.a2 * g.a2 + g.b2 * g.b2),
        i = nz < 0 ? back++ : --front;
      if (i >= MAXN) continue;
      let o = i * ST;
      buf[o++] = g.x;
      buf[o++] = g.y;
      buf[o++] = g.zz;
      buf[o++] = s;
      buf[o++] = g.a2;
      buf[o++] = g.b2;
      buf[o++] = g.c2;
      buf[o++] = g.w2;
      buf[o++] = g.ci;
      buf[o++] = al;
      buf[o++] = fl;
      buf[o++] = so;
      buf[o++] = g.j0;
      buf[o] = g.j1;
    }
    if (front > back) buf.copyWithin(back * ST, front * ST, gl.length * ST);
    const n = back + gl.length - front;
    if (gl.some((g) => g.dead)) gl = gl.filter((g) => !g.dead);
    return n;
  }

  /* the belt */
  let guest = "",
    belt = [];
  const beltText = (name = guest || "you") => {
    const n = Array.from(name).slice(0, 18),
      b = [];
    st.mid = (n.length - 1) / 2;
    st.n = max(24, n.length * 2 + 6);
    for (let j = 0; j < st.n; j++)
      b.push(j < n.length ? n[j] : j === n.length || j === st.n - 1 ? " " : "•");
    return b;
  };
  function setBelt(chars, t0, from) {
    beltN = chars.length;
    belt = chars.map((ch, j) => {
      if (ch === " ") return null;
      const B = { k: "belt", j };
      const g = letter(ch, from ? from(j) : null, B, t0 + j * 0.012, 7, 0.62);
      gl.push(g);
      return g;
    });
  }
  const nameBelt = (name) => setChars(beltText(name)); // the typed name takes its place among the dots
  function setChars(next) {
    belt.splice(next.length).forEach((g) => {
      if (g) g.dead = 1;
    }); // a long name makes room by adding places
    next.forEach((ch, j) => {
      let g = belt[j];
      if (ch === " ") {
        if (g) {
          RM.matches ? (g.dead = 1) : drop(g);
          belt[j] = null;
        }
        return;
      }
      if (!g) {
        g = belt[j] = letter(ch, null, { k: "belt", j }, 0);
        gl.push(g);
      } else if (g.ch === ch) return;
      g.ch = ch;
      g.ci = cell(ch);
      if (!RM.matches) g.pop = now;
    });
    if (RM.matches) {
      beltN = st.n;
      st.bias = st.mid;
    }
  }
  const gapText = () =>
    Array.from({ length: 24 }, (_, j) => {
      st.n = 24;
      st.mid = 4;
      return j < 9 ? " " : "•";
    }); // room for a signature
  /* the trousers, knitted one round at a time below the belt */
  let body = [];
  function setBody(dots) {
    body = [];
    let yi = 0;
    const adv = FS * 0.6 * 0.985;
    const row = (r, leg, a, b) => {
      const n = round((PI * (3 * (a + b) - sqrt((3 * a + b) * (a + 3 * b)))) / adv),
        K = 240,
        cum = [0];
      for (let i = 1; i <= K; i++) {
        const p = ((i - 0.5) / K) * TAU - PI * 0.5;
        cum[i] = cum[i - 1] + (hypot(a * cos(p), b * sin(p)) / K) * TAU;
      }
      let c = 0;
      for (let i = 0; i < n; i++) {
        const L = ((i + (dots && r % 2 ? 0.5 : 0)) / n) * cum[K];
        while (cum[c + 1] < L) c++;
        const th = ((c + (L - cum[c]) / (cum[c + 1] - cum[c])) / K) * TAU - PI * 0.5;
        const ch = dots ? "•" : YARN[yi++ % YARN.length];
        body.push({ ch, B: { k: "body", r, leg, th }, o: (r + i / n) / (N_HIP + N_LEG) });
      }
    };
    for (let r = dots ? -2 : 0; r < N_HIP; r++) {
      const u = smooth(((r + 1) / (N_HIP + 0.5)) * 1.2);
      row(r, 0, mix(0.182, 0.216, u), mix(0.125, 0.15, u));
    }
    for (let r = 0; r < N_LEG; r++)
      for (let l = 0; l < 2; l++) {
        const u = r / (N_LEG - 1);
        row(r + N_HIP, l, prof(u, 0.116, 0.098, 0.152), prof(u, 0.142, 0.108, 0.15));
      }
    body.sort((a, b) => a.o - b.o);
  }

  /* real text on the page, letter by letter */
  const rg = document.createRange();
  function measure(sec) {
    const out = [];
    let i = 0;
    for (const el of $$("[data-fly]", sec)) {
      const live = el.classList.contains("live"),
        fs = parseFloat(getComputedStyle(el).fontSize),
        asc = fontAsc * fs,
        w = document.createTreeWalker(el, 4);
      let n;
      while ((n = w.nextNode())) {
        let o = 0;
        for (const ch of Array.from(n.data)) {
          const a = o;
          o += ch.length;
          if (!ch.trim()) continue;
          rg.setStart(n, a);
          rg.setEnd(n, o);
          const r = rg.getClientRects()[0];
          if (!r) continue;
          out.push({
            k: "dom",
            ch,
            x: r.left + 0.3 * fs,
            y: r.top + asc - MID * fs + sec.scrollTop,
            fs,
            live,
            sec,
            i: i++,
          });
        }
      }
    }
    return out;
  }
  let fontAsc = 1.005;

  /* ---------- moments ---------- */
  let state = "",
    now = 0,
    sec = null,
    timers = [],
    swapAt = 0;
  const later = (s, f) => timers.push({ at: now + s, f });
  function focusOn(el) {
    el && el.focus({ preventScroll: true });
  }
  function show(name) {
    for (const s of $$("section")) {
      const on = s.id === name;
      s.classList.toggle("on", on);
      s.inert = !on;
      if (!on) s.classList.remove("fly");
    }
    sec = $("#" + name);
    sec.scrollTop = 0;
  }
  function slot() {
    const el = $(".slot", sec);
    if (!el) return;
    const r = el.getBoundingClientRect(),
      ringy = state === "ring",
      top = r.top + (sec.scrollTop || 0);
    st.slot = { x: r.left + r.width / 2, y: top + r.height / 2, top, w: r.width, h: r.height };
    st.gS = ringy
      ? min(r.height * 0.72, r.width * 1.04, 760)
      : min(
          r.height * ((H < 700 || W < 900) && state === "in" ? 0.8 : 0.92),
          r.width * (W < 900 ? 0.86 : 0.78),
          720,
        );
    padRect();
    st.gR =
      state === "reply" || state === "sign"
        ? min(r.width * 0.46, W < 900 ? r.height * 1.02 : 320)
        : state === "in"
          ? st.gS * 0.36
          : min(r.width * 0.465, r.height * 0.46, 390);
  }
  const RINGED = { ring: 1, reply: 1, sign: 1, in: 1 };
  function stage(dt, jump) {
    if (!st.slot || !RINGED[state]) return;
    const e = smooth(st.k * 2.4),
      s = st.slot,
      q = jump ? 1 : 1 - exp(-dt * 7),
      sc = sec && state !== "ring" ? sec.scrollTop : 0;
    const spare = s.h - st.gS;
    let drop = spare * (state === "ring" ? 0.52 : H < 700 ? 1 : 0.6);
    // a short, tall name stands above the trousers: keep it off "Fix it" when room is tight
    if (state === "in" && W < 900) drop = max(drop, min(spare, st.gS * 0.25));
    if (live.stage) drop = 0.1 * s.h;
    const ty = mix(s.y, s.top + drop, e) - sc;
    st.cx = mix(st.cx, s.x, q);
    st.cy = mix(st.cy, ty, q);
    st.S = mix(st.S, st.gS, q);
    st.R = mix(st.R, st.gR, q);
    st.tilt = mix(st.tilt, state === "in" ? 0.34 : mix(state === "ring" ? 0.42 : 0.44, 0.15, e), q);
    st.roll = mix(st.roll, state === "in" ? -0.1 : mix(state === "ring" ? -0.17 : -0.07, 0, e), q);
  }
  function openIris(name, x, y, r, sq, quick) {
    if (iris.t0 >= 0) {
      look.g = look.g2;
      look.i = look.i2;
    }
    look.g2 = rgb(LOOK[name][0]);
    look.i2 = rgb(LOOK[name][1]);
    look.name = name;
    Object.assign(iris, { x, y, r0: r, R: r, sq, p: 0, t0: now, dur: quick || 1.05, rx: 0, ry: 0 });
    later(0.5, () => theme(name));
  }
  function irisStep() {
    if (iris.t0 < 0) return;
    const u = clamp((now - iris.t0) / iris.dur),
      far = hypot(max(iris.x, W - iris.x), max(iris.y, H - iris.y)) + 80;
    const e = u < 0.28 ? -0.18 * sin((u / 0.28) * PI) * (1 - u) : 0,
      v = clamp((u - 0.2) / 0.8);
    iris.R = iris.r0 * (1 + e) + (far - iris.r0) * v * v * (1.6 - 0.6 * v);
    iris.p = smooth(u * 1.7);
    iris.rx = iris.R * smooth(u * 4);
    iris.ry = iris.rx * mix(iris.sq, 1, iris.p);
    if (u >= 1) {
      gl.forEach((g) => {
        if (g.B.k === "iris") g.dead = 1;
      });
      look.g = look.g2;
      look.i = look.i2;
      iris.t0 = -1;
      iris.rx = iris.ry = 0;
    }
  }
  // letters join the rim at the point nearest to them, so nothing has to cross the middle
  function toIris(list) {
    const at = (g) => Math.atan2(g.y - iris.y, g.x - iris.x),
      n = list.length;
    if (!n) return;
    list = list.map((g) => [at(g), g]).sort((a, b) => a[0] - b[0]);
    list.forEach(([, g], i) =>
      move(
        g,
        {
          k: "iris",
          an: list[0][0] + (i / n) * TAU,
          o: n > 60 ? 0.04 + (i % 3) * 0.17 : 0.04,
          fs: clamp(g.s || 20, 15, n > 60 ? 20 : 34),
        },
        now + random() * 0.06,
        12,
        0.85,
      ),
    );
  }

  function go(name, opt = {}) {
    if (name === state) return;
    const prev = state,
      old = sec;
    timers = timers.filter((x) => x.keep);
    if (!opt.pop && prev) history.pushState({ s: name }, "", "#" + (name === "ring" ? "" : name));
    const calm = RM.matches || !prev;
    // whatever is written on the page lifts off it
    let left = [];
    if (old && prev !== "ring" && !calm) {
      const flying = gl.some((g) => g.B.k === "dom" && !g.B.live);
      if (!flying)
        for (const m of measure(old)) {
          if (m.live || m.y - old.scrollTop < -20 || m.y - old.scrollTop > H + 20) continue;
          const g = letter(m.ch, null, m, 0);
          g.x = m.x;
          g.y = m.y - old.scrollTop;
          g.s = m.fs;
          g.al = 1;
          gl.push(g);
        }
      left = gl.filter((g) => g.B.k === "dom");
    }
    const wasBody = gl.filter((g) => g.B.k === "body"),
      same = !!prev && LOOK[prev][0] === LOOK[name][0],
      keepBelt = (prev === "sign" && name === "in") || (same && RINGED[prev] && RINGED[name]);
    soundFor(name);
    hold.hidden = true;
    if (name === "in" && !sig) plainSig(guest || "you");
    if (name !== "in")
      gl.forEach((g) => {
        if (g.B.k === "hoop" || g.B.k === "ink") RM.matches ? (g.dead = 1) : drop(g);
      });
    state = name;
    show(name);
    sec.classList.toggle("fly", !calm);
    if (name === "in") {
      const f = (guest || "").trim();
      $("#h-in").textContent = f ? live.title(f, `You're in, ${f}.`) : "You're in.";
      $("#h-in").style.setProperty("--n", max(8, Array.from(f).length + 1));
    }
    slot();
    if (calm) {
      gl = [];
      paint(name);
      st.k = name === "in" ? 1 : 0;
      if (prev) st.om = 0;
      stage(0, true);
    }
    const ringAt = st.slot && RINGED[prev];
    if (!calm && same) {
      look.name = name;
      left.forEach(drop);
    } else if (!calm) {
      if (ringAt)
        openIris(
          name,
          st.cx + (st.hx || 0) * st.S * st.e,
          st.cy + (st.hy || 0) * st.S * st.e,
          st.bx,
          max(0.2, sin(st.tilt)),
        );
      else openIris(name, W / 2, H * 0.45, min(W, H) * 0.3, 1);
      if (ringAt && !keepBelt) toIris(belt.filter((g) => g && !g.dead));
      toIris(left);
    }
    // letters the next page needs
    const D0 = calm ? [] : measure(sec),
      liveOnly = calm && R.type === "gl" ? measure(sec).filter((m) => m.live) : [];
    for (const m of liveOnly) gl.push(letter(m.ch, null, m, 0));
    if (D0.length) {
      let last = 0;
      const pool = new Map();
      if (name === "letter")
        for (const g of wasBody) {
          if (!pool.has(g.ch)) pool.set(g.ch, []);
          pool.get(g.ch).push(g);
        }
      const used = new Set();
      D0.forEach((m, i) => {
        const p = pool.get(m.ch),
          n = D0.length;
        let g;
        if (wasBody.length) {
          const d = now + 0.12 + (i / n) * 0.95 + random() * 0.12;
          g = p && p.length ? p.splice((random() * p.length) | 0, 1)[0] : null;
          if (g) {
            move(g, m, d, m.live ? 6.2 : 7.6, 0.74);
          } else {
            const s = wasBody[(random() * wasBody.length) | 0];
            g = letter(m.ch, snap(s), m, d, 7.6, 0.74);
            g.A.s = 0;
            gl.push(g);
          }
          g.lift = 60 + random() * 170;
          last = max(last, d);
        } else {
          const d = now + 0.42 + (i / n) * 0.5 + random() * 0.05;
          g = letter(
            m.ch,
            {
              k: "snap",
              x: W / 2 + (m.x - W / 2) * 1.5,
              y: H / 2 + (m.y - H / 2) * 1.5,
              z: -1500 - random() * 500,
              q: rq(0.9),
              s: m.fs,
              al: 0,
            },
            m,
            d,
            8.4,
            0.8,
          );
          gl.push(g);
          last = max(last, d);
        }
        used.add(g);
      });
      wasBody.forEach((g) => {
        if (!used.has(g)) drop(g);
      });
      const me = name;
      later(last - now + 0.95, () => {
        if (state !== me) return;
        sec.classList.remove("fly");
        gl.forEach((g) => {
          if (g.B.k === "dom" && (!g.B.live || R.type !== "gl")) g.dead = 1;
        });
      });
      setTimeout(() => {
        if (state === me) sec.classList.remove("fly");
      }, 5000); // whatever happens to the drawing, the words and buttons turn up
    } else wasBody.forEach((g) => drop(g));
    // the ring
    if (name === "ring") {
      setBody(false);
      st.hoop = st.dropped = false;
      st.step = 1;
      st.phase = 0;
      st.k = 0;
      st.engaged = st.settle = st.auto = false;
      st.A = 0;
      st.om = -0.42;
      st.yaw = PI + 0.6;
      st.bias = 5.5;
      stage(0, true);
      link("just here for the site", "site");
      setBelt(
        [...BELT],
        now + (calm ? 0 : 0.55),
        RM.matches
          ? null
          : (j) => ({
              k: "snap",
              x: st.cx + sin(j * 0.21) * W,
              y: st.cy + (j % 2 ? -1 : 1) * H * 0.7,
              z: -500,
              q: rq(1.5),
              s: 10,
              al: 0,
            }),
      );
      st.face = 0;
      if (RM.matches) {
        st.yaw = st.face = PI;
        st.om = 0;
        st.settle = true;
      }
    }
    if (name === "reply" || name === "sign") {
      body = [];
      st.hoop = st.dropped = false;
      st.k = 0;
      st.settle = true;
      st.engaged = st.auto = false;
      st.A = 0;
      st.face = 0;
      const cs = name === "sign" ? gapText() : beltText();
      if (keepBelt && !calm) {
        setChars(cs);
        st.om += 5;
      } else {
        st.bias = st.mid;
        st.yaw = calm ? 0 : -2.4;
        st.om = calm ? 0 : 6;
        stage(0, true);
        setBelt(
          cs,
          now + (calm ? 0 : 0.4),
          calm
            ? null
            : (j) => ({ k: "snap", x: st.cx, y: st.cy, z: -1600, q: rq(1), s: 14, al: 0 }),
        );
      }
      if (name === "sign") {
        ink = [];
        strokes = [];
        pen = null;
        typing = false;
        typeEl.parentNode.hidden = true;
        $("#swap").textContent = "type it";
        padEl.classList.remove("used");
        padRect();
      }
    }
    if (name === "in") {
      plus = "";
      pf.hidden = true;
      $("#add").hidden = !live.canBring();
      const say = $("#in .say");
      say.textContent = live.ticketLine((say.dataset.usual ??= say.textContent));
      live.ending($("#add"), "yes");
      slot(); // the words decide how much room the trousers get
      sec.classList.remove("plus");
      $(".said").textContent = "";
      setBody(!live.stage);
      st.settle = true;
      st.hoop = !live.stage;
      st.step = 1;
      st.face = 0;
      st.dropped = !!calm;
      hold.hidden = false;
      level = LOUD;
      if (keepBelt && !calm) {
        setChars(hoopText());
        sigToHoop();
        st.k = 0;
        st.om = 13;
        st.auto = true;
      } else {
        gl = gl.filter((g) => g.B.k !== "belt");
        st.dropped = true;
        st.k = 1;
        st.yaw = 0;
        st.mid = st.bias = 0;
        stage(0, true);
        setBelt(hoopText(), now, null);
        sigToHoop(true);
        for (const b of body) gl.push(letter(b.ch, null, b.B, 0));
      }
      play(REVEAL, calm ? 0 : 0.95);
    }
    if (!RINGED[name]) {
      body = [];
      belt = [];
      st.slot = null;
    }
    if (prev) setTimeout(() => focusOn($("h2", sec) || $("#spin")), 60);
    wake();
  }
  function drop(g) {
    const x = g.x + (random() - 0.5) * 260;
    move(
      g,
      {
        k: "fall",
        x,
        d: 120 + random() * 200,
        z: (random() - 0.3) * 300,
        q: rq(1.9),
        fs: g.s || 18,
      },
      now + random() * 0.4,
      0.85 + random() * 0.35,
      0.8,
      1,
    );
  }

  /* ---------- the thumb ---------- */
  let drag = null,
    moved = 0;
  function down(e) {
    if (e.button) return;
    drag = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      x0: e.clientX,
      y0: e.clientY,
      t: performance.now(),
      v: 0,
      moved: 0,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    wake();
  }
  function drags(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x,
      t = performance.now(),
      dt = max(4, t - drag.t) / 1000,
      r = st.bx * 1.15;
    if (state === "ring") {
      const dy = e.clientY - drag.y;
      st.tilt = clamp(st.tilt + dy * 0.002, -0.1, 0.9);
    }
    drag.moved += abs(dx);
    drag.x = e.clientX;
    drag.y = e.clientY;
    drag.t = t;
    turn(dx / r);
    drag.v = mix(drag.v, dx / r / dt, 0.45);
  }
  function up(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    moved = hypot(e.clientX - d.x0, e.clientY - d.y0);
    const idle = performance.now() - d.t > 90;
    st.om = clamp(idle ? 0 : d.v * 1.15, -17, 17);
    if (abs(st.om) > 1 || d.moved > 20) begin();
    wake();
  }
  function turn(a) {
    st.yaw += a;
  }
  function link(text, to) {
    const b = $("#ring .quiet");
    b.textContent = text;
    b.dataset.go = to;
  }
  // one spin starts the song. The belt stops dead and hangs there. Then the word lands and the trousers fall out of it.
  function begin() {
    if (state !== "ring" || st.phase) return;
    if (RM.matches) {
      go("letter");
      return;
    }
    st.phase = 1;
    st.engaged = true;
    level = [0.68, 230];
    play(START);
    link("straight to the letter", "letter");
  }
  function dropBody() {
    st.dropped = true;
    st.A = RM.matches ? 0.35 : 1;
    st.hit = 1;
    for (const b of body) {
      const g = letter(
        b.ch,
        { k: "tuck", th: b.B.th },
        b.B,
        now + max(0, b.B.r) * 0.005 + random() * 0.02,
        15 + random() * 2,
        0.5,
      );
      gl.push(g);
    }
  }
  function kick() {
    if (state !== "ring") return;
    if (st.phase === 2) {
      setPaused(!paused);
      return;
    }
    if (!st.phase) {
      st.om = clamp((st.om < 0 ? -1 : 1) * (abs(st.om) + 12), -17, 17);
      begin();
    }
    wake();
  }
  $("#step").addEventListener("click", (e) => {
    if (e.detail === 0 || moved < 10) {
      setPaused(false);
      st.step = st.step ? 0 : 1;
      wake();
    }
  });
  for (const s of $$(".slot")) {
    s.addEventListener("pointerdown", down);
    s.addEventListener("pointermove", drags);
    s.addEventListener("pointerup", up);
    s.addEventListener("pointercancel", up);
  }
  $("#spin").addEventListener("click", (e) => {
    if (e.detail === 0 || moved < 10) kick();
  }); // a tap is a small push, a drag is not also a tap
  addEventListener("keydown", (e) => {
    if (
      (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
      !/INPUT/.test(document.activeElement.tagName) &&
      st.slot
    ) {
      st.om = clamp(st.om + (e.key === "ArrowRight" ? 5 : -5), -17, 17);
      begin();
      wake();
    }
  });
  for (const n of ["pointermove", "pointerdown"])
    addEventListener(
      n,
      (e) => {
        ptr.x = e.clientX;
        ptr.y = e.clientY;
        ptr.want = 1;
        ptr.t = now;
      },
      { passive: true },
    );

  /* ---------- time ---------- */
  let raf = 0,
    late = 0,
    last = 0,
    slow = 0;
  // frames come from requestAnimationFrame, or from a timer if none has turned up in 120ms (some embedded viewers never send one)
  function next() {
    raf = requestAnimationFrame(tick);
    late = setTimeout(() => tick(performance.now()), 120);
  }
  function wake() {
    if (!raf) {
      last = performance.now();
      next();
    }
  }
  function tick(ms) {
    cancelAnimationFrame(raf);
    clearTimeout(late);
    raf = 0;
    if (live.holding()) {
      last = ms;
      return next();
    }
    resize();
    let dt = (ms - last) / 1000;
    last = ms;
    if (dt > 0.024 && dt < 0.2) {
      if (++slow > 50 && dpr > 1.25) {
        dpr = max(1.25, dpr - 0.5);
        cv.width = round(W * dpr);
        cv.height = round(H * dpr);
        slow = 0;
      }
    } else slow = max(0, slow - 0.5);
    dt = paused ? 0 : clamp(dt, 0, 0.13);
    now += dt;
    for (let i = 0; i < timers.length; i++)
      if (timers[i] && now >= timers[i].at) {
        const f = timers[i].f;
        timers.splice(i--, 1);
        f();
      }
    for (let k = Math.ceil(dt / 0.034), i = 0; i < k; i++) physics(dt / k);
    irisStep();
    frame(now);
    const n = step(now);
    paintFrame(n);
    if (state === "in") live.drawn();
    clipFrame();
    stats.n = n;
    stats.f++;
    const idle = !gl.length && iris.t0 < 0 && !timers.length;
    if (!idle) next();
  }
  const held0 = () => state === "ring" && st.phase === 1;
  function physics(dt) {
    ptr.want = now - (ptr.t || -9) < 1.6 ? 1 : 0;
    ptr.on += (ptr.want - ptr.on) * (1 - exp(-dt * 6));
    if (!st.slot) return;
    if (paused) return;
    if (state !== "ring") {
      const q = 1 - exp(-dt * 9);
      st.bias = mix(st.bias, st.mid, q);
      beltN = mix(beltN, st.n, q);
    }
    if (!drag) {
      const rm = RM.matches;
      let base = rm ? 0 : state === "ring" && !st.phase ? -0.42 : 0;
      st.om +=
        (base - st.om) *
        (1 -
          exp(
            -dt *
              (st.phase === 1 && state === "ring"
                ? 4.5
                : state === "in"
                  ? 1.35
                  : st.dropped
                    ? 1.9
                    : 0.95),
          ));
      const held = state === "ring" && st.phase === 1;
      if ((st.settle || st.phase) && abs(st.om) < 3.2) {
        const sway = held
            ? 0
            : (rm ? 0.12 * sin(now * 0.22) : (state === "ring" ? 0.14 : 0.2) * sin(now * 0.7)) +
              st.face,
          near = round((st.yaw - sway) / TAU) * TAU + sway,
          p = 1 - abs(st.om) / 3.2;
        st.om += ((near - st.yaw) * (held ? 90 : 16) - st.om * (held ? 17 : 4.2)) * dt * p;
      }
      turn(st.om * dt);
    }
    if ((state === "in" && st.auto) || held0()) st.k = clamp(st.k + dt / 0.8);
    st.hit *= exp(-dt * 7);
    if (
      !st.dropped &&
      ((state === "in" && st.auto && rawBeat() >= REVEAL) || (held0() && rawBeat() >= DROP))
    ) {
      st.k = 1;
      if (state === "ring") {
        st.phase = 2;
        hold.hidden = false;
      }
      st.auto = false;
      dropBody();
    }
    st.wob = mix(
      st.wob,
      min(0.16, abs(st.om) * 0.012) * (1 - 0.8 * smooth(st.k * 2)),
      1 - exp(-dt * 4),
    );
    st.A = st.dropped ? (RM.matches ? 0.35 : 1) : 0;
    if (state === "ring") {
      const b = rawBeat();
      if (st.phase) openUp(b);
      st.squat = st.phase === 2 ? ramp(MONEY - 0.6, MONEY, b) + st.hit * 0.3 : 0;
      if (st.phase === 2 && b >= MONEY) go("letter");
      beltN = mix(BELT.length, 29, smooth(st.k)); // the belt's words close up so the name fits across the front and 'spin me' sits square on the back
    } else st.squat = st.hit * 0.3;
    if (!pen) pad.on *= exp(-dt * 3);
    stage(dt);
  }
  const stats = { n: 0, f: 0 };

  /* ---------- the song. One clock for everything: beats of the song, carried on by the page's own clock if there is no sound ---------- */
  const BPS = 121.6 / 60,
    B0 = 0.949,
    LOOP = [8, 64],
    SHORT = !/[?&]long/.test(location.search),
    START = SHORT ? 20 : 8,
    DROP = SHORT ? 24 : 16,
    REVEAL = 20,
    MONEY = 40;
  let ac = null,
    vol,
    lp,
    src = null,
    srcT0 = 0,
    srcFrom = 0,
    muted = false,
    paused = false,
    beatAt = 0,
    level = [0, 300];
  const mute = $("#mute"),
    hold = $("#hold");
  let track = null;
  const getTrack = () =>
    track ||
    (track = (async () => {
      const O = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      try {
        return await new O(1, 1, 44100).decodeAudioData(await live.song());
      } catch {
        return ac
          ? live
              .song()
              .then((bytes) => ac.decodeAudioData(bytes))
              .catch(() => null)
          : null;
      }
    })());
  setTimeout(getTrack, 600); // unpacked early, so the first tap isn't late
  function unlock() {
    // only ever called from a tap or a key
    if (!ac) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return;
      try {
        ac = new C();
      } catch {
        return;
      }
      vol = ac.createGain();
      vol.gain.value = 0;
      lp = ac.createBiquadFilter();
      lp.type = "lowpass";
      lp.connect(vol);
      vol.connect(ac.destination);
    }
    if (ac.state !== "running" && !paused) ac.resume().catch(() => {});
  }
  const song = (b) => (b < LOOP[1] ? b : LOOP[0] + ((b - LOOP[0]) % (LOOP[1] - LOOP[0])));
  function rawBeat() {
    if (src && !paused && ac.state === "running" && ac.currentTime >= srcT0) {
      const b = (ac.currentTime - srcT0 - (ac.outputLatency || 0)) * BPS + srcFrom;
      beatAt = now - b / BPS;
    }
    return (now - beatAt) * BPS;
  }
  const beatNow = () => song(rawBeat());
  let playId = 0;
  async function play(from, wait = 0) {
    // the beat starts now, sound joins it wherever it has got to
    const id = ++playId;
    stopSrc(0.2);
    beatAt = now + wait - from / BPS;
    if (!ac) return;
    const b = await getTrack();
    if (!b || id !== playId || src) return;
    const at = rawBeat() + 0.04 * BPS,
      n = ac.currentTime + 0.04,
      late = max(0, (from - at) / BPS),
      s = (src = ac.createBufferSource());
    srcFrom = max(from, at);
    srcT0 = n + late;
    s.buffer = b;
    s.loop = true;
    s.loopStart = B0 + LOOP[0] / BPS;
    s.loopEnd = B0 + LOOP[1] / BPS;
    s.own = ac.createGain();
    s.connect(s.own);
    s.own.connect(lp);
    s.start(srcT0, B0 + song(srcFrom) / BPS);
    setLevel(...level, 0.02);
    mute.hidden = false;
  }
  function setLevel(v, f, sec = 1) {
    level = [v, f];
    if (!ac) return;
    const n = ac.currentTime;
    vol.gain.cancelScheduledValues(n);
    vol.gain.setTargetAtTime(muted ? 0 : v, n, sec / 3);
    tone(f, sec / 3);
  }
  function stopSrc(sec) {
    if (!src) return;
    rawBeat();
    const s = src,
      n = ac.currentTime;
    src = null;
    s.own.gain.setTargetAtTime(0, n, sec / 4);
    try {
      s.stop(n + sec + 0.05);
    } catch {}
  }
  const LOUD = [0.9, 19000],
    NEXT = { letter: [0.24, 1100], reply: [0.24, 1700], sign: [0.26, 2600] };
  // underwater to begin with, clearer as the word gets nearer, clearer again on the drop. Only the last page has all of it.
  const EQ = [
    [START, 230],
    [START + 3, 500],
    [START + 5.5, 1000],
    [DROP - 0.05, 1700],
    [DROP, 4000],
  ];
  function openUp(b) {
    if (!src) return;
    let i = EQ.findIndex((e) => b < e[0]);
    const f =
      i < 0
        ? 4000
        : i
          ? EQ[i - 1][1] *
            (EQ[i][1] / EQ[i - 1][1]) ** ((b - EQ[i - 1][0]) / (EQ[i][0] - EQ[i - 1][0]))
          : 230;
    // the underwater filter boosts the bass, so it sits lower until that's gone, or it crackles
    level = [mix(0.68, 0.9, clamp((f - 300) / 3000)), f];
    vol.gain.setTargetAtTime(muted ? 0 : level[0], ac.currentTime, 0.02);
    tone(f, 0.02);
  }
  function tone(f, k) {
    const n = ac.currentTime;
    for (const [p, v] of [
      [lp.frequency, f],
      [lp.Q, mix(5, 0.5, clamp((f - 300) / 3000))],
    ]) {
      p.cancelScheduledValues(n);
      p.setTargetAtTime(v, n, k);
    }
  }
  function soundFor(name) {
    // loud for the show, quiet while you read and write, gone if you leave
    setPaused(false);
    if (NEXT[name]) setLevel(...NEXT[name], 1.2);
    else if (name !== "in") {
      playId++;
      stopSrc(0.8);
      mute.hidden = true;
    }
  }
  function setPaused(v) {
    if (v === paused) return;
    paused = v;
    hold.textContent = v ? "play" : "pause";
    if (ac) v ? ac.suspend() : ac.resume().catch(() => {});
    wake();
  }
  hold.addEventListener("click", () => setPaused(!paused));
  mute.addEventListener("click", () => {
    muted = !muted;
    mute.textContent = muted ? "unmute" : "mute";
    setLevel(...level, 0.1);
  });
  for (const n of ["pointerup", "keydown", "click"])
    addEventListener(n, unlock, { capture: true, passive: true });

  const css3 = (c) => `rgb(${c.map((v) => round(v * 255))})`;
  const clipFrame = afterParty({
    at: $("#aft"),
    low: 1,
    font: "GeistMonoX,monospace",
    weight: 700,
    colours: () => [css3(look.g), css3(look.i)],
    beat: beatNow,
    sound: () => ({ ctx: ac, buf: playId && src ? src.buffer : null }),
    seek(b) {
      setPaused(false);
      st.step = 1;
      play(b);
    },
    draw(x, w, h, put) {
      const s = st.slot;
      if (s) put(cv, [0, max(0, s.top - 8), W, s.h + 16], [0, 40, w, h * 0.7]);
    },
  });
  /* ---------- signing: the line you draw is made of your own name, and it cools from milk to ink ---------- */
  const padEl = $("#pad"),
    typeEl = $("#typed");
  let ink = [],
    strokes = [],
    pen = null,
    typing = false,
    sig = null;
  const pad = { x: 0, y: 0, w: 1, h: 1, px: 0, py: 0, on: 0 };
  function padRect() {
    if (state !== "sign") return;
    const r = padEl.getBoundingClientRect();
    pad.x = r.left;
    pad.y = r.top;
    pad.w = r.width;
    pad.h = r.height;
  }
  const inkName = () => Array.from((guest || "you").toLowerCase());
  function inkAt(x, y, an, fs, ch) {
    const B = { k: "ink", u: x / pad.w, v: y / pad.h, an, f: fs / pad.w, b: now, i: ink.length },
      g = letter(ch, null, B, 0);
    if (!RM.matches) g.pop = now - 0.03;
    gl.push(g);
    ink.push(g);
    if (!RM.matches && pen && pen.speed > 0.5 && random() < 0.13) {
      const s = letter("•", null, { ...B, f: B.f * 0.5 }, 0);
      s.x = pad.x + x;
      s.y = pad.y + y;
      s.s = fs * 0.45;
      s.al = 1;
      gl.push(s);
      drop(s);
      s.t0 = now;
    } // loose sequins
    return g;
  }
  function penDown(e) {
    if (e.button || typing) return;
    e.preventDefault();
    try {
      padEl.setPointerCapture(e.pointerId);
    } catch {}
    padRect();
    const x = e.clientX - pad.x,
      y = e.clientY - pad.y;
    pen = {
      id: e.pointerId,
      x,
      y,
      mx: x,
      my: y,
      acc: 99,
      t: performance.now(),
      speed: 0,
      fs: 19,
      n: 0,
      cx: x,
      cy: y,
    };
    strokes.push([[x / pad.w, y / pad.h]]);
    pad.px = e.clientX;
    pad.py = e.clientY;
    pad.on = 1;
    $("#sign-e").textContent = "";
    padEl.classList.add("used");
    wake();
  }
  function penMove(e) {
    if (!pen || e.pointerId !== pen.id) return;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const q of evs.length ? evs : [e]) {
      const x = clamp(q.clientX - pad.x, 0, pad.w),
        y = clamp(q.clientY - pad.y, 0, pad.h),
        d = hypot(x - pen.x, y - pen.y);
      if (d < 1.5) continue;
      const t = performance.now(),
        v = d / max(4, t - pen.t);
      pen.t = t;
      pen.speed = mix(pen.speed, min(v, 3), 0.25);
      pen.fs = mix(pen.fs, clamp(17 + pen.speed * 7, 17, 30), 0.18); // quick strokes run bigger
      strokes.at(-1).push([x / pad.w, y / pad.h]);
      const nx = (pen.x + x) / 2,
        ny = (pen.y + y) / 2,
        k = Math.ceil(hypot(nx - pen.mx, ny - pen.my) / 2) + 1,
        nm = inkName(); // midpoint curve through the raw points
      for (let i = 1; i <= k; i++) {
        const u = i / k,
          w = 1 - u,
          X = w * w * pen.mx + 2 * w * u * pen.x + u * u * nx,
          Y = w * w * pen.my + 2 * w * u * pen.y + u * u * ny;
        pen.acc += hypot(X - pen.cx, Y - pen.cy);
        const an = Math.atan2(Y - pen.cy, X - pen.cx);
        pen.cx = X;
        pen.cy = Y;
        if (pen.acc >= pen.fs * 0.56 && ink.length < 900) {
          pen.acc = 0;
          const flip = cos(an) < -0.25 ? PI : 0;
          inkAt(X, Y, an + flip, pen.fs, nm[ink.length % nm.length]);
          pen.n++;
        }
      }
      pen.mx = nx;
      pen.my = ny;
      pen.x = x;
      pen.y = y;
    }
    pad.px = e.clientX;
    pad.py = e.clientY;
    wake();
  }
  function penUp(e) {
    if (!pen || e.pointerId !== pen.id) return;
    if (!pen.n) inkAt(pen.x, pen.y, 0, 15, "•");
    pen = null;
    wake();
  }
  padEl.addEventListener("pointerdown", penDown);
  padEl.addEventListener("pointermove", penMove);
  padEl.addEventListener("pointerup", penUp);
  padEl.addEventListener("pointercancel", penUp);
  function wipe() {
    for (const g of ink) RM.matches ? (g.dead = 1) : drop(g);
    ink = [];
    strokes = [];
    pen = null;
    padEl.classList.remove("used");
    wake();
  }
  function typeInk(v) {
    // the keyboard's way in: big letters that shuffle along as you type
    const cs = Array.from(v.trim()).slice(0, 28),
      fs = min(pad.h * 0.5, pad.w / (max(3, cs.length) * 0.62)),
      x0 = pad.w / 2 - (cs.length - 1) * fs * 0.3;
    padEl.classList.toggle("used", !!cs.length);
    const old = ink;
    ink = [];
    cs.forEach((ch, i) => {
      if (ch === " ") {
        if (old[i]) old[i].dead = 1;
        ink.push({ ch, gap: 1, dead: 1 });
        return;
      }
      const B = {
          k: "ink",
          u: (x0 + i * fs * 0.6) / pad.w,
          v: 0.56,
          an: 0,
          f: fs / pad.w,
          b: now,
          i,
        },
        g = old[i];
      if (g && !g.gap && g.ch === ch) {
        B.b = g.B.b;
        RM.matches ? (g.B = B) : move(g, B, now, 12, 0.7);
        ink.push(g);
      } else {
        if (g) g.dead = 1;
        const n = letter(ch, null, B, 0);
        if (!RM.matches) n.pop = now - 0.03;
        gl.push(n);
        ink.push(n);
      }
    });
    old.slice(cs.length).forEach((g) => g.gap || (RM.matches ? (g.dead = 1) : drop(g)));
    wake();
  }
  function mode(t) {
    typing = t;
    wipe();
    typeEl.parentNode.hidden = !t;
    $("#swap").textContent = t ? "draw it" : "type it";
    padRect();
    $("#sign-e").textContent = "";
    if (t) {
      typeEl.value = typeEl.value || $("#n").value.trim();
      typeInk(typeEl.value);
      typeEl.focus();
    }
  }
  $("#swap").addEventListener("click", () => mode(!typing));
  $("#again").addEventListener("click", () => {
    wipe();
    if (typing) {
      typeEl.value = "";
      typeEl.focus();
    }
  });
  typeEl.addEventListener("input", () => typeInk(typeEl.value));
  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  function keep() {
    // points from 0 to 1 across the pad, ready to store; and the same ink measured for the hoop
    const drawn = ink.filter((g) => !g.gap);
    if (drawn.length < (typing ? 1 : 6)) return false;
    sig = measured(
      drawn.map((g) => ({
        ch: g.ch,
        g,
        x: g.B.u * pad.w,
        y: g.B.v * pad.h,
        an: g.B.an,
        f: g.B.f * pad.w,
      })),
      typing ? { typed: typeEl.value.trim() } : { aspect: pad.w / pad.h, strokes },
    );
    return true;
  }
  /* letters placed anywhere, cropped to their ink */
  function measured(items, store) {
    let x0 = 1e9,
      x1 = -1e9,
      y0 = 1e9,
      y1 = -1e9;
    for (const { x, y, f } of items) {
      const half = f * 0.32;
      x0 = min(x0, x - half);
      x1 = max(x1, x + half);
      y0 = min(y0, y - half);
      y1 = max(y1, y + half);
    }
    const w = max(x1 - x0, 40),
      h = max(y1 - y0, w * 0.2),
      cx = (x0 + x1) / 2,
      cy = (y0 + y1) / 2;
    return {
      asp: w / h,
      items: items.map(({ ch, g, x, y, an, f }) => ({
        ch,
        g,
        bx: (x - cx) / w,
        by: (y - cy) / w,
        an,
        f: f / w,
      })),
      store,
    };
  }
  /* back from the email: write the saved line out of their name again */
  live.redraw=savedSig;
  function savedSig(saved) {
    if (saved.typed) return plainSig(saved.typed);
    const w = 340,
      h = w / saved.aspect,
      size = 19,
      name = inkName(),
      items = [],
      put = (x, y, an) =>
        items.length < 900 &&
        items.push({ ch: name[items.length % name.length], x, y, an, f: size });
    for (const s of saved.strokes) {
      let [px, py] = [s[0][0] * w, s[0][1] * h],
        gone = 99;
      if (s.length < 2) put(px, py, 0);
      for (const [u, v] of s.slice(1)) {
        const dx = u * w - px,
          dy = v * h - py,
          steps = Math.ceil(hypot(dx, dy) / 2) || 1,
          an = Math.atan2(dy, dx) + (dx < 0 ? PI : 0);
        for (let i = 1; i <= steps; i++) {
          gone += hypot(dx, dy) / steps;
          if (gone < size * 0.56) continue;
          gone = 0;
          put(px + (dx * i) / steps, py + (dy * i) / steps, an);
        }
        px += dx;
        py += dy;
      }
    }
    sig = measured(items, saved);
  }
  function plainSig(name) {
    const n = Array.from(name);
    sig = {
      asp: n.length * 0.68,
      items: n.map((ch, i) => ({
        ch,
        bx: (i - (n.length - 1) / 2) / n.length,
        by: 0,
        an: 0,
        f: 1 / (n.length * 0.6),
      })),
      store: { typed: name },
    };
  }
  const sigW = () => min(2 * HR, 0.36 * sig.asp); // how much of the hoop it takes, in trouser heights
  let plus = "";
  const hoopText = () => {
    const b = [],
      n = Array.from(plus).slice(0, 14),
      half = sigW() / HR / 2 + 0.13;
    st.mid = 0;
    st.n = 44;
    for (let j = 0; j < 44; j++) {
      const th = (abs(j <= 22 ? j : j - 44) / 44) * TAU,
        k = j - 22 + floor(n.length / 2);
      b.push(
        th < half
          ? " "
          : k >= 0 && k < n.length
            ? n[k]
            : n.length && (k === -1 || k === n.length)
              ? " "
              : "•",
      );
    }
    return b;
  };
  function sigToHoop(calm) {
    sig.items.forEach((m, i) => {
      const B = { k: "hoop", m };
      if (!calm && m.g && !m.g.dead) {
        move(m.g, B, now + 0.1 + (i / sig.items.length) * 0.75, 7.5, 0.68);
        m.g.lift = 90 + random() * 60;
      } else {
        m.g = letter(m.ch, null, B, 0);
        gl.push(m.g);
      }
    });
  }

  /* ---------- your +1 ---------- */
  const pf = $("#plus"),
    pn = $("#pn"),
    pe = $("#pe");
  $("#add").addEventListener("click", () => {
    $("#in").classList.add("plus");
    pf.hidden = false;
    $(".said").textContent = "";
    slot();
    pn.focus({ preventScroll: true });
    wake();
  });
  pn.addEventListener("input", () => {
    plus = (pn.value.trim().split(/\s+/)[0] || "").normalize("NFC");
    setChars(hoopText());
    st.face = PI;
    $("#pn-e").textContent = "";
    wake();
  });
  pe.addEventListener("input", () => {
    $("#pe-e").textContent = "";
  });
  pf.addEventListener("submit", (e) => {
    e.preventDefault();
    const a = pn.value.trim() ? "" : "Who is it, though?",
      b = /^\S+@\S+\.\S{2,}$/.test(pe.value.trim()) ? "" : "That email doesn't look right.";
    $("#pn-e").textContent = a;
    $("#pe-e").textContent = b;
    pn.setAttribute("aria-invalid", !!a);
    pe.setAttribute("aria-invalid", !!b);
    slot();
    if (a || b) {
      (a ? pn : pe).focus();
      return;
    }
    live
      .send(
        pf.querySelector(".yes"),
        () => live.bring(pn.value, pe.value, $("#pk").value),
        (error) => {
          $("#pe-e").textContent = error.message;
          slot();
          wake();
        },
      )
      .then((sent) => {
        if (!sent) return;
        $(".said").textContent = live.brought(sent.name);
        pf.hidden = true;
        $("#in").classList.remove("plus");
        $("#add").hidden = !live.canBring();
        pf.reset();
        slot();
        st.face = 0;
        if (!RM.matches) st.om += 12;
        $("#h-in").focus({ preventScroll: true });
        wake();
      });
  });

  /* ---------- page plumbing ---------- */
  function resize() {
    const w = innerWidth || W,
      h = innerHeight || H;
    if (w === W && h === H) return;
    W = w;
    H = h;
    D = max(900, 1.15 * max(W, H));
    dpr = min(devicePixelRatio || 1, 2);
    cv.width = round(W * dpr);
    cv.height = round(H * dpr);
    dirtyAtlas = true;
    if (sec) {
      slot();
      const m = measure(sec);
      for (const g of gl)
        if (g.B.k === "dom" && g.B.sec === sec) {
          const f = m[g.B.i];
          if (f) g.B = f;
        }
      wake();
    }
  }
  addEventListener("resize", resize);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (ac) ac.suspend();
    } else {
      if (ac && src && !paused) ac.resume();
      wake();
    }
  });
  $$("section").forEach((s) => s.addEventListener("scroll", wake, { passive: true }));
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]");
    if (b) b.dataset.go === "site" ? live.leave() : go(b.dataset.go);
  });
  addEventListener("popstate", () => {
    const s = location.hash.slice(1) || "ring";
    go(LOOK[s] && ((s !== "in" && s !== "sign") || done) ? s : "ring", { pop: 1 });
  });

  let done = false;
  const form = $("form");
  const rules = {
    n: (v) => (v.trim() ? "" : "I can't let you in without a name."),
    e: (v) =>
      /^\S+@\S+\.\S{2,}$/.test(v.trim())
        ? ""
        : v.trim()
          ? "That email doesn't look right."
          : "I need somewhere to tell you.",
    s: (v, el) => (el.checked ? "" : "This one's not optional, sorry."),
  };
  const check = (id) => {
    const el = $("#" + id),
      m = rules[id](el.value, el);
    $(`#${id}-e`).textContent = m;
    m ? el.setAttribute("aria-invalid", "true") : el.removeAttribute("aria-invalid");
    return !m;
  };
  for (const id in rules) {
    const el = $("#" + id);
    el.addEventListener("input", () => {
      if (el.hasAttribute("aria-invalid")) check(id);
    });
  }
  $("#n").addEventListener("input", (e) => {
    guest = (e.target.value.trim().split(/\s+/)[0] || "").normalize("NFC");
    nameBelt();
    if (abs(st.om) < 0.8 && !RM.matches) st.om += 0.6;
    wake();
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const bad = Object.keys(rules).filter((id) => !check(id));
    if (bad.length) {
      $("#" + bad[0]).focus();
      return;
    }
    if (!live.wished($("#hb"), $("#reply .yes"), (m) => ($("#hb-e").textContent = m))) return;
    document.activeElement.blur();
    done = true;
    typeEl.value = "";
    go("sign");
  });
  $("#sign-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!keep()) {
      $("#sign-e").textContent = typing ? "Type something first." : "That's not a signature yet.";
      return;
    }
    const answered = await live.send(
      e.target.querySelector(".yes"),
      () =>
        live.rsvp({
          name: $("#n").value,
          email: $("#e").value,
          phone: $("#t").value,
          instagram: $("#ig").value,
          shiny: $("#s").checked,
          signature: sig.store,
        }),
      (error) => {
        if (!error.field) return ($("#sign-e").textContent = error.message);
        go("reply");
        $(`#${error.field}-e`).textContent = error.message;
        $("#" + error.field).setAttribute("aria-invalid", "true");
      },
    );
    if (!answered) return;
    if (document.activeElement) document.activeElement.blur();
    go("in");
  });

  if (R.type !== "gl") document.documentElement.classList.add("nogl");
  $$("section").forEach((s) => (s.inert = true));
  (async () => {
    try {
      await Promise.race([
        document.fonts.load(`700 40px GeistMonoX`),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    } catch {}
    const m = document.createElement("canvas").getContext("2d");
    if (m) m.font = `700 100px ${FONT}`;
    const f = m ? m.measureText("x") : {};
    if (f.fontBoundingBoxAscent) fontAsc = f.fontBoundingBoxAscent / 100;
    resize();
    history.replaceState({ s: "ring" }, "", location.pathname + location.search);
    if (live.guest) {
      guest = live.guest.name;
      done = true;
      savedSig(live.guest.signature);
      go("in");
      // no sound without a tap, so the first one starts the song from the good bit
      document.addEventListener("click", () => play(REVEAL), { once: true, capture: true });
    } else go("ring");
    wake();
  })();
  window.ring = {
    st,
    go,
    seek(b) {
      playId++;
      stopSrc(0.05);
      beatAt = now - b / BPS;
    },
    pause: (v) => setPaused(v),
    get paused() {
      return paused;
    },
    get n() {
      return stats.n;
    },
    get frames() {
      return stats.f;
    },
    get state() {
      return state;
    },
    get type() {
      return R.type;
    },
    gl: () => gl,
    iris,
    kick,
    beat: () => beatNow(),
    get ink() {
      return ink.length;
    },
    sound: () =>
      ac && {
        vol: +vol.gain.value.toFixed(2),
        hz: Math.round(lp.frequency.value),
        state: ac.state,
      },
    get reply() {
      return { signature: sig && sig.store };
    },
    get dpr() {
      return dpr;
    },
  };
})();
