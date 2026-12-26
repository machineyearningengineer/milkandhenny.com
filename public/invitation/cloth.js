(() => {
  const $ = (s) => document.querySelector(s),
    RM = matchMedia("(prefers-reduced-motion:reduce)").matches,
    Q = new URLSearchParams(location.search);
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x),
    mix = (a, b, t) => a + (b - a) * t,
    ss = (a, b, x) => {
      x = clamp((x - a) / (b - a), 0, 1);
      return x * x * (3 - 2 * x);
    };
  const cv = $("#c"),
    D = 4.5; // camera distance; screen half-height = 1 world unit
  let W = 1,
    H = 1,
    A = 1,
    state = "cloth";

  /* ---------- shaders ---------- */
  const VS = `#version 300 es
layout(location=0)in vec3 p;layout(location=1)in vec4 n;layout(location=2)in vec2 uv;layout(location=3)in vec2 cq;
uniform float A;uniform vec4 sh;uniform float cutM;out vec3 P;out vec4 N;out vec2 U,C,Q;
void main(){P=p;N=n;U=uv;Q=cq;float w=(${D.toFixed(1)}-p.z)/${D.toFixed(1)};vec2 s=p.xy/w;C=cutM>1.5?cq:s;
if(sh.w>0.){vec2 q=p.xy+vec2(.10,-.16)*(p.z+.03)+sh.xy*(p.z*.6+.02);gl_Position=vec4(q.x/A,q.y,sh.z,1.);return;}
gl_Position=vec4(p.x/A,p.y,-p.z*.25*w,w);}`;
  const FS = `#version 300 es
precision highp float;in vec3 P;in vec4 N;in vec2 U,C,Q;out vec4 o;uniform vec4 sigR;uniform sampler2D sg;
uniform vec4 sh,lab;uniform vec2 ext,poly[12];uniform float cutM,chalk,px,isT,lean;uniform sampler2D tx;
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+1.),f.x),f.y);}
float box(vec3 r,vec3 d,vec3 u,vec2 e,float b){float k=dot(r,d);if(k<.02)return 0.;vec3 v=cross(d,u);vec2 a=abs(vec2(dot(r,u),dot(r,v))/k),q=a-e,g=a/(e+b);
 return smoothstep(b,-b,q.x)*smoothstep(b,-b,q.y)*(.20+1.65*exp(-dot(g,g)*3.4));}
/* a small photo studio: big overhead bank, two strips, a floor bounce */
vec3 env(vec3 r,float b){r.x+=lean;r=normalize(r);
 vec3 c=mix(vec3(.040,.036,.028),vec3(.16,.155,.15),smoothstep(-.5,.95,r.y+.25*r.x));
 c*=mix(1.,.35,smoothstep(.75,1.,r.z)*(1.-.45*isT)); // the camera's own dark spot, so flat cloth goes deep
 c+=vec3(1.,.985,.95)*2.7*box(r,normalize(vec3(-.18,.86,.62)),normalize(vec3(1.,.2,0.)),vec2(1.05,.26),b*1.5)*(.35+.65*smoothstep(-.9,.5,r.x));
 c+=vec3(.95,1.,.97)*2.3*box(r,normalize(vec3(-.88,.14,.46)),vec3(0.,1.,0.),vec2(.95,.22),b*2.2);
 c+=vec3(1.,.96,.84)*3.6*box(r,normalize(vec3(.80,.14,.56)),normalize(vec3(.12,1.,0.)),vec2(.80,.13),b*1.25);
 c+=vec3(.9,1.,.75)*.20*box(r,normalize(vec3(.25,-.80,.50)),vec3(1.,0.,0.),vec2(1.2,.30),b*2.5);
 return c;}
float sd(vec2 p){float d=1e9,s=1.;for(int i=0,j=11;i<12;j=i,i++){vec2 e=poly[j]-poly[i],w=p-poly[i],b=w-e*clamp(dot(w,e)/dot(e,e),0.,1.);d=min(d,dot(b,b));
 bvec3 c=bvec3(p.y>=poly[i].y,p.y<poly[j].y,e.x*w.y>e.y*w.x);if(all(c)||all(not(c)))s=-s;}return s*sqrt(d);}
void main(){float cd=1.;if(cutM>.5)cd=sd(C);if(cutM>1.5&&cd<0.)discard;
 if(sh.w>0.){o=vec4(.03,.02,.0,1.)*sh.w;return;}
 vec3 V=normalize(vec3(0.,0.,${D.toFixed(1)})-P),n=normalize(N.xyz);float back=1.;if(dot(n,V)<0.){n=-n;back=isT>.5?.32:.8;}
 float ao=clamp(N.w,0.,1.);
 vec3 B=normalize(cross(n,vec3(0.,1.,.001))+vec3(1e-4,0,0)),T=cross(n,B); // B across, T down the warp
 /* lame crinkle: tiny, stretched along the warp */
 vec2 w=U*vec2(26.,9.);float e=.35;float c0=vn(w)+.5*vn(w*2.7+7.);vec2 g=vec2(vn(w+vec2(e,0))+.5*vn((w+vec2(e,0))*2.7+7.)-c0,vn(w+vec2(0,e))+.5*vn((w+vec2(0,e))*2.7+7.)-c0)/e;
 vec3 m=normalize(n-(B*g.x*.050+T*g.y*.022));
 /* weave, 3 css px twill */
 float tw=sin((U.x+U.y*.55)*6.2832/(3.1*px));m=normalize(m+B*tw*.016);
 vec3 I=-V;
 vec3 r0=reflect(I,m),L=env(r0,.17)*.62;
 vec3 soft=vec3(0.);for(int i=-2;i<=2;i++){float f=float(i);soft+=env(reflect(I,normalize(m+B*f*.085+T*f*.02)),.42);}L+=soft*.2*.56;
 float fr=pow(1.-max(dot(n,V),0.),5.);
 vec3 base=vec3(.84,.465,.085),F=mix(base,vec3(1.,.93,.78),fr*.75);
 vec3 col=L*F*mix(.16,1.,ao);
 col+=pow(L,vec3(3.))*vec3(.040,.036,.026); // hot spots bleach to white
 col+=base*vec3(.30,.20,.10)*(.55+.45*n.y)*ao*.42;
 /* metal thread: glints on a 1.6 px lattice, only where a light nearly catches */
 vec2 gu=U/(1.15*px),ce=floor(gu);float dotm=smoothstep(.62,.25,length(fract(gu)-.5));float a=h1(ce),b=h1(ce+17.3);vec3 q=normalize(m+(B*(a-.5)+T*(b-.5))*.62);
 vec3 gl=env(reflect(I,q),.05);float gk=max(0.,gl.g-1.1)*step(.72,h1(ce+3.1))*dotm;col+=vec3(1.,.80,.42)*gk*.17*ao;
 col*=1.+.05*(a-.5)+.045*tw;
 /* hems and seams */
 if(isT>.5){float s1=abs(U.y-ext.x*.048);col*=1.-.55*smoothstep(1.6*px,0.,s1);float s2=abs(ext.y-U.y-7.*px);col*=1.-.4*smoothstep(1.4*px,0.,s2);}
 else{vec2 ed=min(U,ext-U);float dd=min(ed.x,ed.y);col*=1.-.45*smoothstep(1.4*px,0.,abs(dd-9.*px));}
  col*=back;
 /* satin stitch: thread lies along d, so it shines across it */
 if(sigR.z>0.){vec2 q=isT>.5?Q:(U-sigR.xy)/sigR.zw;if(q.x>0.&&q.x<1.&&q.y>0.&&q.y<1.&&(isT<.5||back>.9)){vec2 ts=1./vec2(textureSize(sg,0));vec4 t=texture(sg,q);
  float hx=texture(sg,q+vec2(ts.x*2.,0.)).r-texture(sg,q-vec2(ts.x*2.,0.)).r,hy=texture(sg,q+vec2(0.,ts.y*2.)).r-texture(sg,q-vec2(0.,ts.y*2.)).r;
  vec3 X=isT>.5?T:-B,Y=isT>.5?B:T;float sd0=texture(sg,q-vec2(3.,7.)*ts).r;col*=1.-.55*smoothstep(.1,.6,sd0);
  float cv=smoothstep(.10,.32,t.r);if(cv>0.){vec2 d=(t.gb-.5)*2.;d/=length(d)+1e-3;vec3 D3=normalize(X*d.x+Y*d.y),E3=cross(n,D3);
   vec3 tn=normalize(n-(X*hx+Y*hy)*1.15);vec3 l=vec3(0.);for(int i=-2;i<=2;i++)l+=env(reflect(I,normalize(tn+E3*float(i)*.13)),.34);l=l*.2;
   vec3 th=vec3(.002,.165,.080);vec3 tc=l*th*1.5+th*(.34+.18*tn.y)+pow(l,vec3(3.))*vec3(.05,.10,.07);tc*=.62+.5*t.r;col=mix(col,tc,cv);}}}
 /* sewn label */
 if(lab.z>0.){vec2 q=(U-lab.xy)/lab.zw+.5;vec2 k=abs(q-.5);if(k.x<.5&&k.y<.5){vec4 t=texture(tx,q);float li=.62+.36*n.y+.18*n.x+.25*max(0.,n.z);li=mix(.55,1.05,clamp(li,0.,1.))*mix(.6,1.,ao);
  col=mix(col,t.rgb*t.rgb*li*(1.+.04*sin(U.y*6.2832/(2.*px))),t.a);}
  else{vec2 z=max(k-.5,0.)*lab.zw;col*=1.-.45*exp(-length(z)/(3.*px));}}
 if(cutM>.5&&cutM<1.5){float y=1.-C.y;float on=smoothstep(chalk+.015,chalk-.015,y);float ln=smoothstep(1.7*px,.7*px,abs(cd));float br=.72+.5*vn(C/px*.7);
  float ds=smoothstep(-.35,-.15,sin((C.y+C.x*.9)/px*.33));col=mix(col,vec3(.012,.008,.004),ln*on*ds*min(1.,br+.2));}
 col=(col*(2.51*col+.03))/(col*(2.43*col+.59)+.14);
 o=vec4(pow(clamp(col,0.,1.),vec3(.4545)),1.);}`;

  /* ---------- cloth solver: verlet + position constraints ---------- */
  const SHK = 0.09; // low shear stiffness is what lets it fall in long clean folds
  class Body {
    constructor(n, cons) {
      this.n = n;
      this.p = new Float32Array(n * 3);
      this.q = new Float32Array(n * 3);
      this.w = new Float32Array(n).fill(1);
      this.nm = new Float32Array(n * 3);
      this.cons = cons;
    }
    seal() {
      const c = this.cons;
      this.ci = new Int32Array(c.length * 2);
      this.cr = new Float32Array(c.length);
      this.ck = new Float32Array(c.length);
      c.forEach(([a, b, r, k], i) => {
        this.ci[i * 2] = a * 3;
        this.ci[i * 2 + 1] = b * 3;
        this.cr[i] = r;
        this.ck[i] = k;
      });
      this.cons = null;
    }
    solve() {
      const { p, w, ci, cr, ck } = this;
      for (let i = 0, j = 0; i < cr.length; i++, j += 2) {
        const a = ci[j],
          b = ci[j + 1],
          wa = w[(a / 3) | 0],
          wb = w[(b / 3) | 0],
          s = wa + wb;
        if (!s) continue;
        const x = p[b] - p[a],
          y = p[b + 1] - p[a + 1],
          z = p[b + 2] - p[a + 2],
          d = Math.sqrt(x * x + y * y + z * z) + 1e-9,
          r = cr[i];
        let k = ck[i];
        if (k < 0) {
          if (d > r) continue;
          k = -k;
        } // bend only pushes
        const f = ((d - r) / d / s) * k,
          fa = f * wa,
          fb = f * wb;
        p[a] += x * fa;
        p[a + 1] += y * fa;
        p[a + 2] += z * fa;
        p[b] -= x * fb;
        p[b + 1] -= y * fb;
        p[b + 2] -= z * fb;
      }
    }
  }

  /* ---------- the sheet ---------- */
  function makeSheet(full, opt = {}) {
    // full = how much wider the cloth is than the space it hangs in
    const cell = clamp(
        Math.sqrt(((A * 2 + 0.3) * full * 2.6) / (A > 1 ? 15000 : 8200)),
        0.018,
        0.034,
      ),
      span = A * 2 + 0.34,
      top = 1.16,
      len = 2.42;
    const C = Math.ceil((span * full) / cell) + 1,
      R = Math.ceil((len * (opt.long || 1)) / cell) + 1,
      cons = [],
      id = (i, j) => j * C + i;
    for (let j = 0; j < R; j++)
      for (let i = 0; i < C; i++) {
        if (j > 0) cons.push([id(i, j - 1), id(i, j), cell, 1]);
        if (i > 0) cons.push([id(i - 1, j), id(i, j), cell, 1]);
        if (i > 0 && j > 0) {
          cons.push([id(i - 1, j - 1), id(i, j), cell * 1.4142, SHK]);
          cons.push([id(i, j - 1), id(i - 1, j), cell * 1.4142, SHK]);
        }
        if (i > 1) cons.push([id(i - 2, j), id(i, j), cell * 1.96, -0.5]);
        if (j > 1) cons.push([id(i, j - 2), id(i, j), cell * 1.94, -0.4]);
        if (i > 4) cons.push([id(i - 5, j), id(i, j), cell * 4.7, -0.22]);
        if (j > 4) cons.push([id(i, j - 5), id(i, j), cell * 4.55, -0.12]);
      }
    const b = new Body(C * R, cons);
    Object.assign(b, { C, R, cell, span, top, full, pins: [], free: 0, t: 0, base: opt.z || 0 });
    b.seal();
    b.shear = (k) => {
      for (let i = 0; i < b.cr.length; i++)
        if (Math.abs(b.cr[i] - cell * 1.4142) < 1e-5) b.ck[i] = k;
    };
    return b;
  }

  const N2 = (x, s) => {
    const f = (k) => {
      const v = Math.sin(k * 127.1 + s * 311.7) * 43758.5453;
      return v - Math.floor(v);
    };
    const i = Math.floor(x),
      u = x - i,
      t = u * u * (3 - 2 * u);
    return mix(f(i), f(i + 1), t);
  };
  function hang(b) {
    // drape: gathered along a hidden rail with dips between the gathers, so it falls in cowls
    const { C, R, cell, span, top } = b,
      G = Math.max(2, Math.round(span / (A > 1 ? 0.86 : 0.62)));
    b.hooks = [];
    b.rail = new Float32Array(C * 3);
    for (let j = 0; j < R; j++)
      for (let i = 0; i < C; i++) {
        const o = (j * C + i) * 3,
          u = i / (C - 1),
          v = j * cell,
          s = u * G + 0.26 * Math.sin(u * 5 + 0.6) + 0.1 * Math.sin(u * G * 3.1),
          c = s - Math.floor(s);
        const dip = (0.03 + 0.19 * N2(Math.floor(s) * 1.37 + 0.5, 11)) * Math.sin(Math.PI * c) ** 2,
          ph =
            s * 6.2832 * 1.5 +
            (A > 1 ? 1.6 * v * Math.sin(u * G * 1.7 + 1) : 1.5 * Math.sin(v * 1.7 + u * 7)),
          fade = 1 / (1 + j * 0.12);
        b.p[o] =
          (u - 0.5) * span +
          0.035 * Math.sin(s * 6.2832) +
          0.07 * v * Math.sin(v * 1.1 + u * 5 + 0.5);
        b.p[o + 1] = top + 0.02 - dip * (0.35 + 0.65 * fade) - v * 0.97;
        b.p[o + 2] =
          0.18 +
          0.08 * (0.72 + 0.5 * Math.sin(u * G * 1.9 + v * 1.6)) * Math.sin(ph) +
          0.03 * Math.sin(ph * 0.5 + v * 2);
        if (!j) {
          b.p[o + 2] = 0.17 + 0.05 * Math.sin(ph);
          b.w[o / 3] = 0;
          b.rail.set([b.p[o], b.p[o + 1], b.p[o + 2]], i * 3);
        }
      }
    b.q.set(b.p);
    const n = Math.max(5, Math.round(span / 0.24));
    for (let h = 0; h < n; h++) {
      const a = Math.round((h / n) * C),
        z = Math.round(((h + 1) / n) * C);
      b.hooks.push({ a, z, x: ((a + z) / 2 / C - 0.5) * span, on: true });
    }
    b.held = new Uint8Array(C).fill(1);
  }
  let sheet = null,
    time = 0,
    grab = null,
    poke = null,
    breath = 1;
  function stepSheet(b, dt, g) {
    const { p, q, w, nm, C, R } = b,
      n = b.n,
      h = dt * dt,
      damp = b.free ? 0.9965 : b.cut ? 0.972 : 0.991;
    b.t += dt;
    const T = time;
    for (let i = 0; i < n; i++) {
      if (!w[i]) continue;
      const o = i * 3;
      let vx = (p[o] - q[o]) * damp,
        vy = (p[o + 1] - q[o + 1]) * damp,
        vz = (p[o + 2] - q[o + 2]) * damp;
      const nx = nm[o],
        ny = nm[o + 1],
        nz = nm[o + 2],
        dr = (vx * nx + vy * ny + vz * nz) * (b.free ? 0.03 : 0.012);
      vx -= nx * dr;
      vy -= ny * dr;
      vz -= nz * dr;
      {
        const m = b.vm || 0.055,
          l = Math.sqrt(vx * vx + vy * vy + vz * vz);
        if (l > m) {
          const k = m / l;
          vx *= k;
          vy *= k;
          vz *= k;
        }
      }
      q[o] = p[o];
      q[o + 1] = p[o + 1];
      q[o + 2] = p[o + 2];
      const X = p[o],
        Y = p[o + 1],
        wd =
          breath *
          (b.free ? 0 : 1) *
          (0.75 * Math.sin(X * 2.1 + T * 0.9 + Y * 1.3) * Math.sin(T * 0.37 + Y * 2) +
            0.55 * Math.sin(X * 3.7 - T * 1.25 - Y * 2.6)) *
          (0.35 + 0.5 * (1 - Y));
      p[o] += vx + h * wd * 0.35;
      p[o + 1] += vy - h * g;
      p[o + 2] += vz + h * (wd + (b.free ? 0 : -0.5 * (p[o + 2] - 0.17)));
    }
    if (grab) {
      const G = grab,
        z = G.z;
      for (let k = 0; k < G.v.length; k++) {
        const o = G.v[k] * 3,
          f = G.f[k];
        p[o] += (G.x + G.o[k * 3] - p[o]) * f;
        p[o + 1] += (G.y + G.o[k * 3 + 1] - p[o + 1]) * f;
        p[o + 2] += (z + G.o[k * 3 + 2] * 0.5 - p[o + 2]) * f;
      }
    }
    if (poke) {
      const P = poke,
        r = P.r;
      for (let i = 0; i < n; i++) {
        const o = i * 3,
          x = p[o] - P.x,
          y = p[o + 1] - P.y,
          d = x * x + y * y;
        if (d < r * r && w[i]) {
          const f = 1 - d / (r * r);
          p[o + 2] -= P.f * f * f;
          p[o] += P.vx * f * 0.12;
          p[o + 1] += P.vy * f * 0.12;
        }
      }
    }
    if (b.anc && !b.free && !(cutSeq && cutSeq.up)) {
      const a = b.anc;
      for (let i = 0; i < n; i++) {
        const o = i * 3;
        p[o] += (a[o] - p[o]) * 0.1;
        p[o + 1] += (a[o + 1] - p[o + 1]) * 0.1;
        p[o + 2] += (a[o + 2] - p[o + 2]) * 0.012;
      }
    }
    b.solve();
    if (b.rail)
      for (let i = 0; i < C; i++)
        if (b.held[i]) {
          const X = b.rail[i * 3],
            Y = b.rail[i * 3 + 1],
            Z = b.rail[i * 3 + 2];
          for (let j = 1; j < R; j++) {
            const o = (j * C + i) * 3,
              x = p[o] - X,
              y = p[o + 1] - Y,
              z = p[o + 2] - Z,
              d = Math.sqrt(x * x + y * y + z * z),
              m = j * b.cell * 1.015;
            if (d > m) {
              const k = (m / d - 1) * 0.5;
              p[o] += x * k;
              p[o + 1] += y * k;
              p[o + 2] += z * k;
            }
          }
        }
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      if (p[o + 2] < b.base + 0.02) {
        p[o + 2] = b.base + 0.02;
        q[o] += (p[o] - q[o]) * 0.04;
      }
      if (b.floor) {
        const f = b.floor[i];
        if (p[o + 1] < f) {
          p[o + 1] = f;
          q[o] += (p[o] - q[o]) * 0.35;
          q[o + 1] = f;
          q[o + 2] += (p[o + 2] - q[o + 2]) * 0.35;
        }
        if (p[o + 2] > 0.62) p[o + 2] = 0.62;
      }
    }
  }
  /* normals on the sim grid (for air drag) */
  function gridN(b) {
    const { p, nm, C, R } = b;
    for (let j = 0; j < R; j++)
      for (let i = 0; i < C; i++) {
        const o = (j * C + i) * 3,
          l = i ? o - 3 : o,
          r = i < C - 1 ? o + 3 : o,
          u = j ? o - C * 3 : o,
          d = j < R - 1 ? o + C * 3 : o;
        const ax = p[r] - p[l],
          ay = p[r + 1] - p[l + 1],
          az = p[r + 2] - p[l + 2],
          bx = p[u] - p[d],
          by = p[u + 1] - p[d + 1],
          bz = p[u + 2] - p[d + 2];
        let x = ay * bz - az * by,
          y = az * bx - ax * bz,
          z = ax * by - ay * bx;
        const k = 1 / (Math.sqrt(x * x + y * y + z * z) + 1e-9);
        nm[o] = x * k;
        nm[o + 1] = y * k;
        nm[o + 2] = z * k;
      }
  }
  /* B-spline refine once: smooth reflections need smooth normals */
  function refine(b) {
    const { p, C, R } = b,
      FC = C * 2 - 1,
      FR = R * 2 - 1;
    if (!b.f) {
      b.f = new Float32Array(FC * FR * 7);
      b.tmp = new Float32Array(FC * R * 4);
      b.bl = new Float32Array(C * R);
      b.b2 = new Float32Array(C * R);
      b.FC = FC;
      b.FR = FR;
    }
    const { f, tmp, bl, b2 } = b,
      rad = 4;
    for (let j = 0; j < R; j++) {
      let s = 0,
        c = 0;
      for (let i = -rad; i < C; i++) {
        if (i + rad < C) {
          s += p[(j * C + i + rad) * 3 + 2];
          c++;
        }
        if (i - rad - 1 >= 0) {
          s -= p[(j * C + i - rad - 1) * 3 + 2];
          c--;
        }
        if (i >= 0) b2[j * C + i] = s / c;
      }
    }
    for (let i = 0; i < C; i++) {
      let s = 0,
        c = 0;
      for (let j = -rad; j < R; j++) {
        if (j + rad < R) {
          s += b2[(j + rad) * C + i];
          c++;
        }
        if (j - rad - 1 >= 0) {
          s -= b2[(j - rad - 1) * C + i];
          c--;
        }
        if (j >= 0) bl[j * C + i] = clamp(0.8 + (p[(j * C + i) * 3 + 2] - s / c) * 13, 0.12, 1);
      }
    }
    for (let j = 0; j < R; j++)
      for (let i = 0; i < C; i++) {
        const s = j * C + i,
          o = (j * FC + i * 2) * 4,
          l = i ? s - 1 : s,
          r = i < C - 1 ? s + 1 : s,
          e = i && i < C - 1;
        for (let k = 0; k < 4; k++) {
          const a = k < 3 ? p[s * 3 + k] : bl[s],
            L = k < 3 ? p[l * 3 + k] : bl[l],
            Z = k < 3 ? p[r * 3 + k] : bl[r];
          tmp[o + k] = e ? (L + 6 * a + Z) * 0.125 : a;
          if (i < C - 1) tmp[o + 4 + k] = (a + Z) * 0.5;
        }
      }
    for (let j = 0; j < R; j++)
      for (let i = 0; i < FC; i++) {
        const s = (j * FC + i) * 4,
          o = (j * 2 * FC + i) * 7,
          u = j ? s - FC * 4 : s,
          d = j < R - 1 ? s + FC * 4 : s,
          e = j && j < R - 1;
        for (let k = 0; k < 4; k++) {
          const t = k < 3 ? k : 6,
            a = tmp[s + k];
          f[o + t] = e ? (tmp[u + k] + 6 * a + tmp[d + k]) * 0.125 : a;
          if (j < R - 1) f[o + FC * 7 + t] = (a + tmp[d + k]) * 0.5;
        }
      }
    for (let j = 0; j < FR; j++)
      for (let i = 0; i < FC; i++) {
        const o = (j * FC + i) * 7,
          l = i ? o - 7 : o,
          r = i < FC - 1 ? o + 7 : o,
          u = j ? o - FC * 7 : o,
          d = j < FR - 1 ? o + FC * 7 : o;
        const ax = f[r] - f[l],
          ay = f[r + 1] - f[l + 1],
          az = f[r + 2] - f[l + 2],
          bx = f[u] - f[d],
          by = f[u + 1] - f[d + 1],
          bz = f[u + 2] - f[d + 2];
        const x = ay * bz - az * by,
          y = az * bx - ax * bz,
          z = ax * by - ay * bx,
          k = 1 / (Math.sqrt(x * x + y * y + z * z) + 1e-9);
        f[o + 3] = x * k;
        f[o + 4] = y * k;
        f[o + 5] = z * k;
      }
  }

  /* ---------- the trousers: sewn from four panels, worn by nobody ---------- */
  let tr = null;
  function makeTrousers(cx, floor, S) {
    const K = 17,
      R = 66,
      rc = 19,
      map = new Map(),
      pos = [],
      uv = [],
      row = [],
      side = [],
      idx = [],
      cons = [],
      yc = 0.7;
    const yOf = (r) => (r <= rc ? mix(1, yc, r / rc) : mix(yc, 0, (r - rc) / (R - rc)));
    const shape = (s, f, r, k) => {
      const y = yOf(r),
        t = k / K,
        d = clamp((yc - y) / yc, 0, 1);
      const rx = mix(0.112, 0.128, ss(0, 0.35, d)) + 0.026 * ss(0.4, 1, d),
        rz = mix(0.135, 0.13, ss(0, 0.3, d)) + 0.026 * ss(0.4, 1, d),
        lc = 0.112 + 0.105 * ss(0, 1, d);
      const lx = lc + rx * Math.cos(Math.PI * t),
        lz = rz * Math.sin(Math.PI * t);
      const h = clamp((1 - y) / 0.3, 0, 1),
        a = mix(0.158, 0.222, ss(0, 0.8, h)),
        bz = mix(0.108, 0.138, ss(0, 0.8, h)),
        hx = a * Math.cos((Math.PI / 2) * t),
        hz = bz * Math.sin((Math.PI / 2) * t);
      const m = ss(yc, yc + 0.25, y);
      return [s * mix(lx, hx, m), y, f * mix(lz, hz, m)];
    };
    const leg = [],
      LT = 0.655,
      LL = 0.5,
      LW = 0.19;
    const vid = (s, f, r, k) => {
      let key;
      if (k === K && r === rc) key = "c";
      else if (k === K && r < rc) key = `m${f},${r}`;
      else if (k === 0 || k === K) key = `e${s},${r},${k}`;
      else key = `${s},${f},${r},${k}`;
      let i = map.get(key);
      if (i === undefined) {
        i = pos.length / 3;
        map.set(key, i);
        const q = shape(s, f, r, k);
        pos.push(...q);
        uv.push((K - k) * 0.0205 * S, (1 - q[1]) * S);
        {
          const d = clamp((yc - q[1]) / yc, 0, 1),
            lc = 0.112 + 0.105 * ss(0, 1, d);
          leg.push((LT - q[1]) / LL, s > 0 && (f > 0 || k === 0) ? 0.5 - (q[0] - lc) / LW : -9);
        }
        row.push(r);
        side.push(k === K && r <= rc ? 0 : s);
      }
      return i;
    };
    const P = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]],
      dist = (a, b) => {
        const x = P(a),
          y = P(b);
        return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
      };
    const seen = new Set(),
      add = (a, b, k, m) => {
        if (a === b) return;
        const q = a < b ? a * 1e5 + b : b * 1e5 + a;
        if (seen.has(q)) return;
        seen.add(q);
        cons.push([a, b, dist(a, b) * S * m, k]);
      };
    for (let r = 0; r <= R; r++)
      for (const s of [-1, 1])
        for (const f of [1, -1])
          for (let k = 0; k <= K; k++) {
            const a = vid(s, f, r, k);
            if (r) add(vid(s, f, r - 1, k), a, 1, r > 4 ? 0.895 : 1);
            if (k) add(vid(s, f, r, k - 1), a, 1, r > 6 ? 1.03 - 0.02 * ss(20, R, r) : 1);
            if (r && k) {
              add(vid(s, f, r - 1, k - 1), a, 0.3, 1.03);
              add(vid(s, f, r - 1, k), vid(s, f, r, k - 1), 0.3, 1.03);
              const b = vid(s, f, r - 1, k - 1),
                c = vid(s, f, r - 1, k),
                d = vid(s, f, r, k - 1);
              if (s * f < 0) idx.push(b, d, a, b, a, c);
              else idx.push(b, a, d, b, c, a);
            }
            if (r > 2) add(vid(s, f, r - 3, k), a, -0.1, 0.97);
            if (k > 2) add(vid(s, f, r, k - 3), a, -0.12, r > R - 3 ? 0.975 : 0.96);
          }
    const b = new Body(pos.length / 3, cons);
    b.seal();
    b.local = new Float32Array(pos);
    b.uv = new Float32Array(uv);
    b.leg = new Float32Array(leg);
    b.row = row;
    b.side = side;
    b.idx = new Uint16Array(idx);
    const nb = Array.from({ length: b.n }, () => new Set());
    for (let i = 0; i < idx.length; i += 3) {
      const [x, y, z] = [idx[i], idx[i + 1], idx[i + 2]];
      nb[x].add(y).add(z);
      nb[y].add(x).add(z);
      nb[z].add(x).add(y);
    }
    b.ns = new Int32Array(b.n + 1);
    const nl = [];
    nb.forEach((s, i) => {
      nl.push(...s);
      b.ns[i + 1] = nl.length;
    });
    b.nl = new Int32Array(nl);
    b.f = new Float32Array(b.n * 7);
    b.n2 = new Float32Array(b.n * 3);
    Object.assign(b, {
      cx,
      floor,
      S,
      yaw: 0,
      vy: 0,
      E: 0,
      goE: 0,
      ph: 0,
      back: 0,
      run: 0,
      stride: 0,
      rcIdx: map.get("c"),
      R,
      rc,
      K,
      vid,
    });
    b.w = b.w.map((_, i) => (row[i] < 3 ? 0 : 1));
    for (let i = 0; i < b.n; i++) {
      b.p[i * 3] = b.q[i * 3] = cx + pos[i * 3] * S;
      b.p[i * 3 + 1] = b.q[i * 3 + 1] = floor + pos[i * 3 + 1] * S;
      b.p[i * 3 + 2] = b.q[i * 3 + 2] = pos[i * 3 + 2] * S;
    }
    b.pose = pose(b);
    return b;
  }

  const lerp3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  /* Abel's step, fitted to this pair: blends in from standing with E, and over to the second step with M */
  function pose(b) {
    const E = b.E,
      F = 0.67,
      B = b.beat || 0,
      G = shokotoDance(B, 1),
      k = G.shake,
      N = step2({ E: 0, ph: 0 }),
      fit = (v) => [v[0] * F, (v[1] - 0.36) * F + 0.905, v[2] * F];
    G.hip[2] += 0.07 * k;
    const roll = -G.roll * E,
      hx = G.hip[0] * F * E,
      hy = (G.hip[1] - 0.36) * F * E,
      hz = G.hip[2] * F * E,
      jt = (k) => [hx + k * 0.092 * Math.cos(roll), 0.845 + hy + k * 0.092 * Math.sin(roll), hz];
    const ank = [lerp3(N.ank[0], fit(G.aL), E), lerp3(N.ank[1], fit(G.aR), E)];
    const hips = [jt(-1), jt(1)];
    const kn = [lerp3(N.knees[0], fit(G.kL), E), lerp3(N.knees[1], fit(G.kR), E)];
    let J = {
      hx,
      hy,
      hz,
      roll,
      twist: 0,
      pitch: G.pitch * E,
      flat: k * E,
      hips,
      knees: kn,
      ank,
      turn: G.turn * E,
    };
    if (b.M > 0.001) {
      const O = step2(b),
        m = b.M,
        l = (a, c) => a + (c - a) * m;
      J = {
        hx: l(J.hx, O.hx),
        hy: l(J.hy, O.hy),
        hz: l(J.hz, O.hz),
        roll: l(J.roll, O.roll),
        twist: l(0, O.twist),
        pitch: J.pitch * (1 - m),
        flat: J.flat * (1 - m),
        hips: J.hips.map((v, i) => lerp3(v, O.hips[i], m)),
        knees: J.knees.map((v, i) => lerp3(v, O.knees[i], m)),
        ank: J.ank.map((v, i) => lerp3(v, O.ank[i], m)),
        turn: J.turn * (1 - m),
      };
    }
    return b.run || b.peek ? peeking(b, b.run ? running(b, J) : J) : J;
  }
  /* round the edge of the page: the waist comes in first, the feet stay where they can leave */
  function peeking(b, J) {
    const k = (b.peek || 0) * (1 - b.run);
    if (!k) return J;
    const tip = (v) => {
      const y = v[1] - 0.06,
        a = 0.36 * k;
      return [v[0] - y * Math.sin(a), 0.06 + y * Math.cos(a), v[2]];
    };
    const [hx, hy, hz] = tip([J.hx, 0.86 + J.hy, J.hz]);
    return {
      ...J,
      hx,
      hy: hy - 0.86,
      hz,
      roll: J.roll + 0.36 * k,
      hips: J.hips.map(tip),
      knees: J.knees.map((v) => lerp3(v, tip(v), 0.9)),
    };
  }
  /* legging it: a sprint on the spot, facing its own front. `run` blends it in from whatever it was caught doing */
  function running(b, J) {
    const m = b.run,
      a = b.stride,
      l = (x, y) => x + (y - x) * m,
      hy = -0.085 + 0.05 * Math.abs(Math.cos(a)),
      hips = [-1, 1].map((k) => [k * 0.092, 0.845 + hy, 0]),
      ank = [0, 1].map((i) => {
        const f = a + i * Math.PI;
        return [i ? 0.12 : -0.12, 0.06 + 0.27 * Math.max(0, Math.cos(f)), 0.31 * Math.sin(f)];
      }),
      knees = hips.map((h, i) => {
        const d = ank[i].map((v, k) => v - h[k]),
          len = Math.min(0.8, Math.hypot(...d)),
          bend = Math.sqrt(0.402 * 0.402 - (len * len) / 4),
          n = Math.hypot(d[1], d[2]);
        // bent forwards, square to the leg
        return [(h[0] + ank[i][0]) / 2, (h[1] + ank[i][1]) / 2 + (d[2] / n) * bend, (h[2] + ank[i][2]) / 2 - (d[1] / n) * bend];
      });
    return {
      hx: l(J.hx, 0),
      hy: l(J.hy, hy),
      hz: l(J.hz, 0),
      roll: l(J.roll, 0),
      twist: l(J.twist, 0.22 * Math.sin(a)),
      pitch: l(J.pitch, 0.3),
      flat: l(J.flat, 0),
      hips: J.hips.map((v, i) => lerp3(v, hips[i], m)),
      knees: J.knees.map((v, i) => lerp3(v, knees[i], m)),
      ank: J.ank.map((v, i) => lerp3(v, ank[i], m)),
      turn: J.turn * (1 - m),
    };
  }
  /* second step: bounce, step and swivel */
  function step2(b) {
    const e = b.E,
      a = b.ph,
      s = Math.sin(a),
      up = (v) => Math.max(0, v),
      bob = Math.pow(Math.abs(Math.cos(a)), 1.4);
    const phrase = 0.5 + 0.5 * Math.sin(a * 0.125),
      hx = (0.055 + 0.025 * phrase) * s * e,
      hy = -0.022 * e + 0.03 * bob * e,
      hz = 0.02 * Math.sin(a * 2) * e;
    const roll = -0.13 * s * e,
      twist = (0.2 * Math.sin(a) + 0.12 * Math.sin(a * 0.5)) * e,
      c = Math.cos(twist),
      q = Math.sin(twist);
    const joint = (k) => [
      hx + k * 0.092 * c,
      0.845 + hy + k * 0.092 * Math.sin(roll),
      hz - k * 0.092 * q,
    ];
    const hips = [joint(-1), joint(1)];
    const l = up(s),
      r = up(-s),
      ank = [
        [
          -0.215 - 0.035 * e + l * 0.055 * e,
          0.055 + l * 0.13 * e,
          l * (0.06 + 0.13 * phrase) * e + 0.015,
        ],
        [
          0.215 + 0.035 * e - r * 0.055 * e,
          0.055 + r * 0.13 * e,
          r * (0.06 + 0.13 * phrase) * e + 0.015,
        ],
      ];
    const knees = hips.map((h, i) => {
      const k = i ? 1 : -1,
        A = ank[i],
        d = [A[0] - h[0], A[1] - h[1], A[2] - h[2]],
        len = Math.hypot(...d),
        half = 0.402,
        bend = Math.sqrt(Math.max(0.0004, half * half - (len * len) / 4)),
        sw = 0.3 + 0.22 * Math.sin(a * 0.5) * e;
      return [
        (h[0] + A[0]) / 2 + k * bend * sw,
        (h[1] + A[1]) / 2,
        (h[2] + A[2]) / 2 + bend * Math.sqrt(1 - sw * sw),
      ];
    });
    return { hx, hy, hz, roll, twist, hips, knees, ank };
  }
  function stepTrousers(b, dt, drive) {
    const { p, q, w, nm, S, cx, floor, local, row, side } = b,
      h = dt * dt,
      J = pose(b),
      cy = Math.cos(b.yaw + J.turn),
      sy = Math.sin(b.yaw + J.turn);
    const wld = (x, y, z) => [cx + (x * cy + z * sy) * S, floor + y * S, (-x * sy + z * cy) * S + b.back];
    const ct = Math.cos(J.twist),
      st = Math.sin(J.twist),
      cr = Math.cos(J.roll),
      sr = Math.sin(J.roll),
      cp = Math.cos(J.pitch),
      sp_ = Math.sin(J.pitch);
    const caps = [];
    for (let i = 0; i < 2; i++) {
      const H = wld(...J.hips[i]),
        N = wld(...J.knees[i]),
        A = wld(...J.ank[i]);
      caps.push(
        [H, N, (0.082 - 0.034 * J.flat) * S, 0.056 * S, i],
        [N, A, 0.056 * S, 0.048 * S, i],
      );
    }
    caps.push([
      wld(...J.hips[0]),
      wld(...J.hips[1]),
      (0.092 - 0.05 * J.flat) * S,
      (0.092 - 0.05 * J.flat) * S,
      2,
    ]);
    for (let i = 0; i < b.n; i++) {
      const o = i * 3;
      if (!w[i]) {
        let x = local[o],
          y0 = local[o + 1] - 0.86,
          z0 = local[o + 2],
          y = y0 * cp - z0 * sp_,
          z = z0 * cp + y0 * sp_;
        const x1 = x * cr - y * sr,
          y1 = x * sr + y * cr,
          x2 = x1 * ct + z * st,
          z2 = -x1 * st + z * ct,
          P = wld(x2 + J.hx, y1 + 0.86 + J.hy, z2 + J.hz);
        q[o] = p[o];
        q[o + 1] = p[o + 1];
        q[o + 2] = p[o + 2];
        p[o] = P[0];
        p[o + 1] = P[1];
        p[o + 2] = P[2];
        continue;
      }
      let vx = (p[o] - q[o]) * 0.985,
        vy = (p[o + 1] - q[o + 1]) * 0.985,
        vz = (p[o + 2] - q[o + 2]) * 0.985;
      const dr = (vx * nm[o] + vy * nm[o + 1] + vz * nm[o + 2]) * 0.045;
      vx -= nm[o] * dr;
      vy -= nm[o + 1] * dr;
      vz -= nm[o + 2] * dr;
      q[o] = p[o];
      q[o + 1] = p[o + 1];
      q[o + 2] = p[o + 2];
      p[o] += vx;
      p[o + 1] += vy - h * 6.5 * S;
      p[o + 2] += vz;
    }
    /* a weak memory of the body, so the cloth can swing but never slips off the leg */
    const bone = (a, c) => {
      const x = c[0] - a[0],
        y = c[1] - a[1],
        z = c[2] - a[2],
        l = Math.hypot(x, y, z) + 1e-6;
      return [x / l, y / l, z / l];
    };
    const dir = [0, 1].map((i) => [bone(J.hips[i], J.knees[i]), bone(J.knees[i], J.ank[i])]);
    const seg = (a, c, t) => [
      a[0] + (c[0] - a[0]) * t,
      a[1] + (c[1] - a[1]) * t,
      a[2] + (c[2] - a[2]) * t,
    ];
    for (let i = 0; i < b.n; i++) {
      if (!w[i]) continue;
      const o = i * 3,
        X = local[o],
        Y = local[o + 1],
        Z =
          local[o + 2] *
          (local[o + 2] < 0 ? 1 - 0.55 * J.flat * ss(0.45, 0.6, Y) * ss(0.97, 0.88, Y) : 1);
      let t = null,
        k = 0.05,
        lift = 0;
      const up = ss(0.6 + 0.16 * J.flat, 0.8 + 0.12 * J.flat, Y);
      let a = null,
        c = null;
      if (up > 0 || !side[i]) {
        const y0 = Y - 0.86,
          y = y0 * cp - Z * sp_,
          z = Z * cp + y0 * sp_,
          x1 = X * cr - y * sr,
          y1 = X * sr + y * cr;
        a = [x1 * ct + z * st + J.hx, y1 + 0.86 + J.hy, -x1 * st + z * ct + J.hz];
      }
      if (up < 1) {
        const e = side[i],
          n = e > 0 ? 1 : 0,
          d = clamp((0.7 - Y) / 0.7, 0, 1),
          lc = 0.112 + 0.105 * ss(0, 1, d),
          m =
            Y > 0.47
              ? seg(J.hips[n], J.knees[n], clamp((0.845 - Y) / 0.375, 0, 1))
              : seg(J.knees[n], J.ank[n], (0.47 - Y) / 0.415);
        const ox = e ? X - e * lc : X - 0.0,
          tw = J.twist * 0.5,
          cc = Math.cos(tw),
          sn = Math.sin(tw);
        if (e) {
          let vx = ox * cc + Z * sn,
            vy = 0,
            vz = -ox * sn + Z * cc;
          const q = ss(0.56, 0.38, Y),
            D0 = dir[n][0],
            D1 = dir[n][1];
          let ux = mix(D0[0], D1[0], q),
            uy = mix(D0[1], D1[1], q),
            uz = mix(D0[2], D1[2], q);
          const fall = 0.6 * ss(0.5, 0.1, Y) * ss(-0.35, -0.75, uy);
          ux *= 1 - fall;
          uz *= 1 - fall;
          const L = Math.hypot(ux, uy, uz) + 1e-6;
          ux /= L;
          uy /= L;
          uz /= L;
          /* turn the ring with the bone: rotate (0,-1,0) onto u */ const wx = -uz,
            wz = ux,
            co = -uy,
            kk = 1 / (1 + Math.max(co, -0.8));
          const c1x = -wz * vy,
            c1y = wz * vx - wx * vz,
            c1z = wx * vy;
          vx += c1x + -wz * c1y * kk;
          vy += c1y + (wz * c1x - wx * c1z) * kk;
          vz += c1z + wx * c1y * kk;
          lift = ss(0.12, 0.5, 1 - co);
          c = [m[0] + vx, m[1] + vy, m[2] + vz];
        } else c = a;
      }
      t = !a || up === 0 ? c : !c ? a : seg(c, a, up);
      k =
        mix(0.012 + 0.035 * lift, 0.08, ss(0.36, 0.7, Y)) * (0.55 + 0.45 * (Y > 0.3 ? 1 : Y / 0.3));
      k *= 1 - 0.75 * J.flat * ss(0.42, 0.55, Y) * ss(0.95, 0.86, Y);
      const hem = ss(0.52, 0.2, Y);
      k += 0.04 * hem;
      const T = wld(t[0], t[1], t[2]);
      {
        const far = Math.hypot(T[0] - p[o], T[1] - p[o + 1], T[2] - p[o + 2]) / S;
        k += 0.3 * ss(0.07, 0.2, far) * ss(0.2, 0.45, Y) + 0.25 * ss(0.16, 0.34, far);
      }
      p[o] += (T[0] - p[o]) * k;
      p[o + 1] += (T[1] - p[o + 1]) * k * Math.max(lift, 0.25, 0.6 * hem, ss(0.42, 0.72, Y));
      p[o + 2] += (T[2] - p[o + 2]) * k;
    }
    for (let it = 0; it < 2; it++) {
      b.solve();
      for (let i = 0; i < b.n; i++) {
        if (!w[i]) continue;
        const o = i * 3,
          sd = side[i];
        for (const [a, c, r0, r1, l] of caps) {
          if (l < 2 && sd && (l === 0) !== sd < 0) continue;
          const x = c[0] - a[0],
            y = c[1] - a[1],
            z = c[2] - a[2],
            X = p[o] - a[0],
            Y = p[o + 1] - a[1],
            Z = p[o + 2] - a[2],
            t = clamp((X * x + Y * y + Z * z) / (x * x + y * y + z * z), 0, 1),
            dx = X - x * t,
            dy = Y - y * t,
            dz = Z - z * t,
            d2 = dx * dx + dy * dy + dz * dz,
            r = r0 + (r1 - r0) * t;
          if (d2 < r * r) {
            const d = Math.sqrt(d2) + 1e-6,
              f = (r - d) / d;
            p[o] += dx * f;
            p[o + 1] += dy * f;
            p[o + 2] += dz * f;
            q[o] += (p[o] - q[o]) * 0.12;
            q[o + 2] += (p[o + 2] - q[o + 2]) * 0.12;
          }
        }
        if (p[o + 1] < floor - 0.085 * S) {
          p[o + 1] = floor - 0.085 * S;
          q[o] += (p[o] - q[o]) * 0.4;
          q[o + 2] += (p[o + 2] - q[o + 2]) * 0.4;
        }
      }
    }
  }
  function meshN(b) {
    const { nm, n2, idx, f, ns, nl } = b;
    b.a ??= new Float32Array(b.n * 3);
    b.b ??= new Float32Array(b.n * 3);
    let p = b.p;
    for (const t of [b.a, b.b]) {
      for (let i = 0; i < b.n; i++) {
        const o = i * 3;
        const hem = b.row[i] === b.R;
        if (b.row[i] < 1) {
          t[o] = p[o];
          t[o + 1] = p[o + 1];
          t[o + 2] = p[o + 2];
          continue;
        }
        let X = 0,
          Y = 0,
          Z = 0,
          m = 0;
        for (let j = ns[i]; j < ns[i + 1]; j++) {
          if (hem && b.row[nl[j]] !== b.R) continue;
          const q = nl[j] * 3;
          m++;
          X += p[q];
          Y += p[q + 1];
          Z += p[q + 2];
        }
        t[o] = mix(p[o], X / m, 0.5);
        t[o + 1] = mix(p[o + 1], Y / m, 0.5);
        t[o + 2] = mix(p[o + 2], Z / m, 0.5);
      }
      p = t;
    }
    nm.fill(0);
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 3,
        c = idx[i + 1] * 3,
        d = idx[i + 2] * 3,
        ux = p[c] - p[a],
        uy = p[c + 1] - p[a + 1],
        uz = p[c + 2] - p[a + 2],
        vx = p[d] - p[a],
        vy = p[d + 1] - p[a + 1],
        vz = p[d + 2] - p[a + 2],
        x = uy * vz - uz * vy,
        y = uz * vx - ux * vz,
        z = ux * vy - uy * vx;
      nm[a] += x;
      nm[a + 1] += y;
      nm[a + 2] += z;
      nm[c] += x;
      nm[c + 1] += y;
      nm[c + 2] += z;
      nm[d] += x;
      nm[d + 1] += y;
      nm[d + 2] += z;
    }
    for (let i = 0; i < b.n * 3; i += 3) {
      const k = 1 / (Math.hypot(nm[i], nm[i + 1], nm[i + 2]) + 1e-12);
      nm[i] *= k;
      nm[i + 1] *= k;
      nm[i + 2] *= k;
    }
    for (let i = 0; i < b.n; i++) {
      let x = nm[i * 3] * 2,
        y = nm[i * 3 + 1] * 2,
        z = nm[i * 3 + 2] * 2,
        X = 0,
        Y = 0,
        Z = 0;
      const m = ns[i + 1] - ns[i];
      for (let j = ns[i]; j < ns[i + 1]; j++) {
        const o = nl[j] * 3;
        x += nm[o];
        y += nm[o + 1];
        z += nm[o + 2];
        X += p[o];
        Y += p[o + 1];
        Z += p[o + 2];
      }
      const k = 1 / (Math.hypot(x, y, z) + 1e-9),
        o = i * 3,
        F = i * 7;
      x *= k;
      y *= k;
      z *= k;
      n2[o] = x;
      n2[o + 1] = y;
      n2[o + 2] = z;
      const cc = ((X / m - p[o]) * x + (Y / m - p[o + 1]) * y + (Z / m - p[o + 2]) * z) / b.S;
      /* position gets a light smoothing too */
      f[F] = p[o];
      f[F + 1] = p[o + 1];
      f[F + 2] = p[o + 2];
      {
        const e = f[F + 1] - b.floor,
          ct = 0.976,
          st = 0.216,
          Z = f[F + 2];
        f[F + 1] = b.floor + e * ct - Z * st;
        f[F + 2] = Z * ct + (e - b.S * 0.5) * st * 0.5;
      }
      f[F + 3] = x;
      f[F + 4] = y * 0.976 - z * 0.216;
      f[F + 5] = z * 0.976 + y * 0.216;
      f[F + 6] = clamp(0.88 - cc * 95, 0.2, 1);
    }
  }

  /* ---------- GL ---------- */
  let gl = null,
    pr,
    U = {},
    bufs = new Map(),
    dpr = 1,
    labTex,
    sigTex,
    legTex,
    sigR = null,
    legOn = false;
  function initGL() {
    if (Q.has("nogl")) return false;
    gl = cv.getContext("webgl2", {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: "high-performance",
    });
    if (!gl) return false;
    pr = gl.createProgram();
    for (const [t, s] of [
      [gl.VERTEX_SHADER, VS],
      [gl.FRAGMENT_SHADER, FS],
    ]) {
      const o = gl.createShader(t);
      gl.shaderSource(o, s);
      gl.compileShader(o);
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) {
        console.error(gl.getShaderInfoLog(o));
        return false;
      }
      gl.attachShader(pr, o);
    }
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return false;
    gl.useProgram(pr);
    for (const n of [
      "A",
      "sh",
      "lab",
      "ext",
      "poly",
      "cutM",
      "chalk",
      "px",
      "isT",
      "lean",
      "sigR",
      "tx",
      "sg",
    ])
      U[n] = gl.getUniformLocation(pr, n);
    gl.enable(gl.DEPTH_TEST);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    labTex = gl.createTexture();
    sigTex = gl.createTexture();
    legTex = gl.createTexture();
    for (const t of [sigTex, legTex]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        1,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array([0, 128, 128, 255]),
      );
    }
    gl.uniform1i(U.tx, 0);
    gl.uniform1i(U.sg, 1);
    return true;
  }
  function size() {
    W = innerWidth;
    H = cv.clientHeight || innerHeight;
    A = W / H;
    if (!gl) return;
    const w = Math.round(W * dpr),
      h = Math.round(H * dpr);
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }
  }
  function mesh(b, uvs, idx) {
    const m = {
      vao: gl.createVertexArray(),
      d: gl.createBuffer(),
      u: gl.createBuffer(),
      c: gl.createBuffer(),
      i: gl.createBuffer(),
      n: idx.length,
      t: idx instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
    };
    gl.bindVertexArray(m.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.d);
    gl.bufferData(gl.ARRAY_BUFFER, b.f.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.u);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.c);
    gl.bufferData(gl.ARRAY_BUFFER, uvs.byteLength, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.i);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    b.m = m;
  }
  function kill(b) {
    if (b && b.m) {
      const m = b.m;
      gl.deleteVertexArray(m.vao);
      for (const k of ["d", "u", "c", "i"]) gl.deleteBuffer(m[k]);
      b.m = null;
    }
  }
  function sheetMesh(b) {
    refine(b);
    const { FC, FR, cell } = b,
      uv = new Float32Array(FC * FR * 2),
      ix = new Uint32Array((FC - 1) * (FR - 1) * 6);
    let k = 0;
    for (let j = 0; j < FR; j++)
      for (let i = 0; i < FC; i++) {
        uv[(j * FC + i) * 2] = (i * cell) / 2;
        uv[(j * FC + i) * 2 + 1] = (j * cell) / 2;
        if (i && j) {
          const d = j * FC + i,
            c = d - 1,
            a = d - FC,
            e = a - 1;
          ix.set([e, c, d, e, d, a], k);
          k += 6;
        }
      }
    mesh(b, uv, ix);
  }
  let cutM = 0,
    chalk = 0,
    poly = new Float32Array(24),
    lab = null,
    lean = 0,
    leanT = 0;
  function draw() {
    size();
    gl.viewport(0, 0, cv.width, cv.height);
    gl.clearColor(0, 0, 0, 0);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform1f(U.A, A);
    gl.uniform1f(U.px, 2 / H);
    gl.uniform1f(U.lean, lean);
    gl.uniform1f(U.chalk, chalk);
    gl.uniform2fv(U.poly, poly);
    const put = (b, isT) => {
      const m = b.m;
      gl.bindVertexArray(m.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, m.d);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.f);
      gl.uniform1f(U.isT, isT);
      gl.uniform1f(U.cutM, isT ? 0 : cutM);
      if (isT) gl.uniform2f(U.ext, b.S, b.S);
      else gl.uniform2f(U.ext, (b.C - 1) * b.cell, (b.R - 1) * b.cell);
      if (!isT && lab && !b.cut) gl.uniform4f(U.lab, ...lab);
      else gl.uniform4f(U.lab, 0, 0, 0, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, isT ? legTex : sigTex);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, labTex);
      if (isT && legOn) gl.uniform4f(U.sigR, 0, 0, 1, 1);
      else if (!isT && b.cut && sigR) gl.uniform4f(U.sigR, ...sigR);
      else gl.uniform4f(U.sigR, 0, 0, 0, 0);
    };
    const go = (b) => gl.drawElements(gl.TRIANGLES, b.m.n, b.m.t, 0);
    const showT = tr && tr.show;
    if (showT) {
      put(tr, 1);
      gl.uniform4f(U.sh, 0, 0, 0, 0);
      go(tr);
    }
    if (sheet && sheet.show) {
      put(sheet, 0);
      if (sheet.free || sheet.sh) {
        // soft shadow: a few offset flat layers behind the cloth, each pixel once per layer
        gl.enable(gl.BLEND);
        const n = 8;
        for (let i = 0; i < n; i++) {
          const a = i * 2.4,
            r = 0.01 + 0.05 * Math.sqrt(i / n);
          gl.uniform4f(U.sh, Math.cos(a) * r, Math.sin(a) * r, 0.98 - i * 0.004, 0.03);
          go(sheet);
        }
        gl.disable(gl.BLEND);
      }
      gl.uniform4f(U.sh, 0, 0, 0, 0);
      go(sheet);
    }
  }
  /* woven label, stitched on; also the quiet way through */
  function drawLabel() {
    const l2 = live.site ? "just here for the site" : "";
    const c = document.createElement("canvas");
    c.width = 1024;
    c.height = 384;
    const x = c.getContext("2d");
    x.fillStyle = "#f6f4ee";
    x.fillRect(0, 0, 1024, 384);
    x.fillStyle = "#0b1410";
    x.textAlign = "center";
    x.font = "800 104px GeistMonoX,monospace";
    x.letterSpacing = "-8px";
    x.fillText("milk & henny", 508, l2 ? 168 : 226);
    x.font = "500 55px GeistMonoX,monospace";
    x.letterSpacing = "-2px";
    x.fillText(l2, 511, 276);
    const w = x.measureText(l2).width;
    x.fillRect(512 - w / 2, 292, w, 3);
    x.strokeStyle = "#9a6a08";
    x.lineWidth = 7;
    x.setLineDash([22, 14]);
    x.beginPath();
    x.moveTo(20, 20);
    x.lineTo(1004, 20);
    x.moveTo(20, 364);
    x.lineTo(1004, 364);
    x.stroke();
    gl.bindTexture(gl.TEXTURE_2D, labTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const an = gl.getExtension("EXT_texture_filter_anisotropic");
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  }
  const toW = (x, y, z = 0) => {
      const k = (D - z) / D;
      return [((x - W / 2) / (H / 2)) * k, (-(y - H / 2) / (H / 2)) * k];
    },
    toS = (x, y, z) => {
      const k = D / (D - z);
      return [W / 2 + (x * k * H) / 2, H / 2 - (y * k * H) / 2];
    };
  function nearest(b, x, y) {
    let best = -1,
      bd = 1e9;
    for (let i = 0; i < b.n; i++) {
      const o = i * 3,
        s = toS(b.p[o], b.p[o + 1], b.p[o + 2]),
        d = (s[0] - x) ** 2 + (s[1] - y) ** 2 - b.p[o + 2] * 900;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return best;
  }
  function placeLabel() {
    const b = sheet,
      i = nearest(b, W / 2, H - Math.max(78, H * 0.105)),
      c = i % b.C,
      r = (i / b.C) | 0,
      w = (208 * 2) / H,
      h = (78 * 2) / H;
    lab = [c * b.cell, r * b.cell, w, h];
    b.lc = c;
    b.lr = r;
    b.lw = Math.round(w / 2 / b.cell);
    b.lh = Math.round(h / 2 / b.cell);
    $("#site").style.cssText = "width:208px;height:78px";
  }
  function stiffLabel() {
    // a woven label is stiffer than lame, so the patch behind it stays nearly flat
    const b = sheet;
    if (!lab || b.free || b.cut) return;
    const { p, C } = b,
      W1 = b.lw + 2,
      H1 = b.lh + 2;
    let n = 0,
      mx = 0,
      my = 0,
      mz = 0,
      sxx = 1e-6,
      sxz = 0,
      syy = 1e-6,
      syz = 0,
      sux = 0,
      suu = 1e-6;
    for (let j = -H1; j <= H1; j++)
      for (let i = -W1; i <= W1; i++) {
        const o = ((b.lr + j) * C + b.lc + i) * 3;
        mx += p[o];
        my += p[o + 1];
        mz += p[o + 2];
        n++;
      }
    mx /= n;
    my /= n;
    mz /= n;
    for (let j = -H1; j <= H1; j++)
      for (let i = -W1; i <= W1; i++) {
        const o = ((b.lr + j) * C + b.lc + i) * 3,
          x = p[o] - mx,
          y = p[o + 1] - my,
          z = p[o + 2] - mz;
        sxx += x * x;
        sxz += x * z;
        syy += y * y;
        syz += y * z;
      }
    const gx = clamp(sxz / sxx, -0.35, 0.35),
      gy = clamp(syz / syy, -0.3, 0.3);
    for (let j = -H1; j <= H1; j++)
      for (let i = -W1; i <= W1; i++) {
        const o = ((b.lr + j) * C + b.lc + i) * 3,
          e = Math.max(Math.abs(i) - b.lw, Math.abs(j) - b.lh, 0),
          k = e > 1 ? 0.25 : 0.6;
        const x = mx + i * b.cell * 0.985,
          y = my - j * b.cell * 0.985,
          z = mz + gx * (x - mx) + gy * (y - my);
        p[o] += (x - p[o]) * k * 0.5;
        p[o + 1] += (y - p[o + 1]) * k * 0.35;
        p[o + 2] += (z - p[o + 2]) * k;
      }
  }
  function trackLabel() {
    const b = sheet,
      at = (i, j) => {
        const o = ((b.lr + j) * b.C + b.lc + i) * 3;
        return toS(b.p[o], b.p[o + 1], b.p[o + 2]);
      },
      l = at(-b.lw, 0),
      r = at(b.lw, 0),
      u = at(0, -b.lh),
      d = at(0, b.lh),
      X = [r[0] - l[0], r[1] - l[1]],
      Y = [d[0] - u[0], d[1] - u[1]],
      c = at(0, 0);
    $("#site").style.transform =
      `matrix(${X[0] / 208},${X[1] / 208},${Y[0] / 78},${Y[1] / 78},${c[0] - X[0] / 2 - Y[0] / 2},${c[1] - X[1] / 2 - Y[1] / 2})`;
  }

  /* ---------- pages ---------- */
  const pages = ["invite", "reply", "sign", "done", "plus", "no"];
  function page(s, focus = true) {
    nosy(s);
    state = s;
    document.body.dataset.s = s;
    for (const k of pages) {
      const e = $("#" + k),
        on = k === s;
      e.classList.toggle("on", on);
      e.inert = !on;
      if (on) e.scrollTop = 0;
    }
    $("#mute").classList.toggle("off", s === "cloth");
    $("#hold").classList.toggle("off", s !== "done");
    cv.classList.toggle("gone", s === "plus");
    cv.classList.toggle("sunk", s === "reply" || s === "no" || s === "plus");
    if (focus) {
      const h = $("#" + s).querySelector("h1,h2");
      h.focus({ preventScroll: true });
    }
  }
  const hideCover = () => {
    $("#pull").classList.add("off");
    $("#site").classList.add("off");
  };

  /* ---------- reveal ---------- */
  function letGo(h) {
    if (!h.on) return;
    h.on = false;
    for (let i = h.a; i < h.z; i++) {
      sheet.w[i] = 1;
      sheet.held[i] = 0;
    }
  }
  let dropping = false;
  function drop(x = 0) {
    // let the remaining hooks go, nearest first
    if (dropping || state !== "cloth") return;
    dropping = true;
    hideCover();
    if (RM) {
      page("invite");
      cv.style.opacity = 0;
      setTimeout(() => {
        kill(sheet);
        sheet = null;
        cv.style.opacity = "";
        if (sheet) return;
        draw();
      }, 320);
      return;
    }
    sheet.free = 1;
    sheet.shear(0.4);
    heapFloor(sheet);
    hideBehind();
    if (tr) {
      tr.show = true;
      caught = { t: 0, heard: 0, step: 0 };
    }
    sheet.hooks
      .filter((h) => h.on)
      .sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))
      .forEach((h, i) => setTimeout(() => sheet && letGo(h), i * (A > 1 ? 26 : 38)));
    if (!caught) invite();
  }
  function invite() {
    page("invite", false);
    setTimeout(() => state === "invite" && $("#h1").focus({ preventScroll: true }), 900);
  }

  /* ---------- caught ---------- */
  /* There's somebody behind the cloth. They dance to the muffled song and knock it about, and when it comes down they're
     caught: the record scratches, they freeze, then they run for it and the invitation carries on as if nothing happened. */
  let caught = null,
    knock = -1;
  const behind = () => Math.min(1.12, A * 1.85);
  function hideBehind() {
    if (tr || RM || !gl) return;
    const S = behind();
    tr = makeTrousers(0, -0.5 * S - 0.1, S);
    tr.back = -0.75;
    for (let i = 0; i < tr.n; i++) tr.p[i * 3 + 2] = tr.q[i * 3 + 2] += tr.back;
    meshN(tr);
    mesh(tr, tr.uv, tr.idx);
    gl.bindBuffer(gl.ARRAY_BUFFER, tr.m.c);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, tr.leg);
    tr.goE = 1; // it isn't drawn, and doesn't move, until the cloth comes off
    for (let i = 0; i < 45; i++) {
      stepTrousers(tr, 1 / 90);
      if (i % 3 === 0) meshN(tr);
    }
    meshN(tr);
  }
  /* a hip into the back of the cloth, one side then the other, on the beat. Before anyone has touched it there's no song,
     so it only fidgets now and then */
  function bump() {
    if (state !== "cloth" || dropping || pv || RM) return;
    const n = Math.floor(on ? bt : time * K);
    if (n === knock || (!on && n % 7 > 1)) return;
    knock = n;
    const S = behind();
    poke = {
      x: (n % 2 ? 0.17 : -0.17) * S,
      y: 0.3 * S - 0.1,
      r: on ? 0.42 : 0.5,
      f: on ? -0.01 : -0.0018,
      vx: 0,
      vy: 0,
      die: performance.now() + 90,
    };
  }
  function runAway(dt) {
    const c = caught,
      b = tr;
    if (!b) {
      caught = null;
      return;
    }
    c.t += dt;
    if (st && AC.state === "running" && !pv) c.heard += dt;
    if (!c.stop) {
      // long enough to see them at it, and to hear the song before it stops
      if (c.t > 1.7 && (c.heard > 1 || c.t > 2.6)) {
        c.stop = c.t;
        scratch();
      }
      return;
    }
    const t = c.t - c.stop - 0.85; // a beat and a half of nothing
    if (t < 0) return;
    if (state === "cloth") invite();
    b.run = ss(0, 0.16, t);
    b.yaw = 1.45 * ss(0, 0.22, t);
    b.stride += dt * 23;
    const foot = Math.floor(b.stride / Math.PI);
    if (foot !== c.step) {
      c.step = foot;
      patter(b.cx / A);
    }
    // one step back to wind up, then gone
    const go = t < 0.26 ? -0.35 * Math.sin((t / 0.26) * Math.PI) : Math.min(3.4, 9 * (t - 0.26)),
      dx = go * dt * Math.max(0.75, A);
    b.cx += dx;
    for (let i = 0; i < b.n; i++) {
      b.p[i * 3] += dx * 0.92;
      b.q[i * 3] += dx * 0.92;
    }
    if (b.cx > A * 1.2 + 0.5 * b.S) {
      kill(tr);
      tr = caught = null;
      again();
    }
  }
  /* They got away, but they can't leave it alone: while someone's filling in the form they lean in from the side, standing
     on the line for the name, and leg it the moment the page is touched. Gone for good after the third time. */
  let spy = null;
  const quiet = () => {
    if (spy) spy.wait = 5;
    if (spy?.t >= 0 && !spy.off) spy.off = 0.001;
  };
  for (const e of ["pointerdown", "keydown", "input"]) addEventListener(e, quiet, true);
  $("#reply").addEventListener("scroll", quiet, { passive: true });
  function nosy(s) {
    if (spy) {
      if (spy.t >= 0) offstage();
      if (sheet && !sheet.show) {
        sheet.show = true;
        draw();
      }
      // the heap was only out of sight: back to where the page expects it, without being seen on the way
      cv.style.transition = "none";
      cv.classList.add("sunk");
      cv.getBoundingClientRect();
      cv.style.transition = "";
    }
    spy = s === "reply" && !RM && gl ? { t: -1, wait: 1.1, off: 0, times: spy?.times || 0, step: 0 } : null;
  }
  function offstage() {
    kill(tr);
    tr = null;
    spy.t = -1;
    spy.off = 0;
    draw();
  }
  function lookIn(dt) {
    const c = spy;
    if (c.t < 0) {
      const typing = form.contains(document.activeElement) && document.activeElement.matches("input:not([type=checkbox])");
      c.wait -= dt;
      if (c.wait > 0 || typing || c.times > 2 || (sheet && !sheet.asleep)) return;
      const wide = W >= 800,
        line = form.n.getBoundingClientRect(),
        fl = wide ? -0.93 : 1 - line.bottom / (H / 2),
        S = wide ? 0.6 : Math.min((line.bottom - 58) / (H / 2), A * 0.85);
      if (S < 0.3) return; // scrolled away: nowhere to stand
      if (sheet) sheet.show = false;
      cv.style.transition = "none";
      cv.classList.remove("sunk");
      cv.getBoundingClientRect();
      cv.style.transition = "";
      tr = makeTrousers(A + 0.5 * S, fl, S);
      tr.peek = 1;
      tr.home = A + 0.5 * S;
      meshN(tr);
      mesh(tr, tr.uv, tr.idx);
      gl.bindBuffer(gl.ARRAY_BUFFER, tr.m.c);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, tr.leg);
      tr.show = true;
      tr.goE = 0.35; // they can't help it
      c.t = 0;
      c.times++;
      return;
    }
    c.t += dt;
    const b = tr;
    let x;
    if (!c.off) {
      // a look, back out, then a proper one
      const i = c.t - 0.6; // time for the cloth to hang right, out of sight
      x = 0.4 * ss(0, 0.5, i) - 0.4 * ss(1, 1.25, i) + 0.62 * ss(1.7, 2.5, i);
      b.cx += (b.home - x * b.S - b.cx) * Math.min(1, dt * 14);
      b.yaw = 0.25;
      return;
    }
    c.off += dt;
    const t = c.off - 0.16; // caught again
    b.goE = 0;
    if (t < 0) return;
    b.run = ss(0, 0.12, t);
    b.yaw = mix(0.25, 1.45, ss(0, 0.16, t));
    b.stride += dt * 25;
    const foot = Math.floor(b.stride / Math.PI);
    if (foot !== c.step) {
      c.step = foot;
      patter(0.9);
    }
    const dx = Math.min(2.6, 9 * t) * dt * Math.max(0.6, b.S);
    b.cx += dx;
    for (let i = 0; i < b.n; i++) {
      b.p[i * 3] += dx * 0.92;
      b.q[i * 3] += dx * 0.92;
    }
    if (b.cx > A + 0.75 * b.S) offstage();
  }
  let heapPx = 0;
  function heapFloor(b) {
    // where each thread comes to rest: a rumpled heap along the bottom edge
    const { C, R, cell } = b,
      hh = (heapPx * 2) / H;
    b.floor = new Float32Array(b.n);
    for (let j = 0; j < R; j++)
      for (let i = 0; i < C; i++) {
        const u = i * cell,
          v = j * cell,
          e = 0.62 + 0.38 * Math.sin(u * 2.3 + 1.1) * Math.sin(u * 0.9 + 0.4);
        const f = Math.abs(Math.sin(v * 4.4 + 1.7 * Math.sin(u * 2.4 + v) + u * 1.1)),
          r = N2(u * 5 + v * 2.2, 3) * 0.3 + N2(v * 6 - u * 2, 7) * 0.22;
        b.floor[i + j * C] = -1.06 + hh * e * (0.25 + 0.55 * f + r) * (1.04 - 0.35 * (j / R));
      }
  }
  let pv = null;
  const pull = $("#pull");
  pull.addEventListener("pointerdown", (e) => {
    if (e.button || dropping || !sheet) return;
    pull.setPointerCapture(e.pointerId);
    const b = sheet,
      i = nearest(b, e.clientX, e.clientY),
      o = i * 3,
      z = b.p[o + 2],
      [x, y] = toW(e.clientX, e.clientY, z);
    const v = [],
      f = [],
      of = [],
      r = 0.15,
      ci = i % b.C,
      ri = (i / b.C) | 0,
      k = Math.ceil(r / b.cell);
    for (let a = -k; a <= k; a++)
      for (let c = -k; c <= k; c++) {
        const I = ci + a,
          J = ri + c;
        if (I < 0 || J < 0 || I >= b.C || J >= b.R) continue;
        const d = (Math.hypot(a, c) * b.cell) / r;
        if (d > 1) continue;
        const q = J * b.C + I;
        v.push(q);
        f.push((1 - d * d) ** 2 * 0.9);
        const s = 1 - 0.2 * d; // fingers gather it
        of.push((b.p[q * 3] - x) * s, (b.p[q * 3 + 1] - y) * s, b.p[q * 3 + 2] - z);
      }
    pv = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      x: e.clientX,
      y: e.clientY,
      t: performance.now(),
      vx: 0,
      vy: 0,
      lt: performance.now(),
      far: 0,
    };
    grab = { v, f, o: of, x, y, z: Math.max(0.03, z - 0.1), v0: z };
    breath = 0.4;
  });
  pull.addEventListener("pointermove", (e) => {
    const n = performance.now();
    if (!pv) {
      if (e.pointerType === "mouse" && !RM && sheet && !dropping) {
        const [x, y] = toW(e.clientX, e.clientY, 0.2);
        const p0 = poke,
          dx = p0 ? x - p0.x : 0,
          dy = p0 ? y - p0.y : 0;
        poke = {
          x,
          y,
          r: 0.2,
          f: clamp(Math.hypot(dx, dy) * 0.12, 0, 0.01),
          vx: clamp(dx, -0.05, 0.05),
          vy: clamp(dy, -0.05, 0.05),
          die: n + 60,
        };
      }
      return;
    }
    if (e.pointerId !== pv.id) return;
    const dt = Math.max(4, n - pv.lt);
    pv.vx = mix(pv.vx, (e.clientX - pv.x) / dt, 0.5);
    pv.vy = mix(pv.vy, (e.clientY - pv.y) / dt, 0.5);
    pv.x = e.clientX;
    pv.y = e.clientY;
    pv.lt = n;
    const d = Math.hypot(pv.x - pv.x0, pv.y - pv.y0);
    pv.far = Math.max(pv.far, d);
    if (!grab) return;
    [grab.x, grab.y] = toW(e.clientX, e.clientY, 0.35);
    if (d > 8) grab.z = mix(grab.z, 0.36, 0.25);
    if (d > Math.min(110, H * 0.15) && !dropping) {
      drop(grab.x);
    }
  });
  const end = (e) => {
    if (!pv || e.pointerId !== pv.id) return;
    setTimeout(leak, 0); // a phone only lets sound start as the finger lifts
    const v = Math.hypot(pv.vx, pv.vy),
      fast = performance.now() - pv.lt < 90 && v > 0.35,
      p = pv;
    pv = null;
    breath = 1;
    if (!grab) return;
    const g = grab;
    grab = null;
    if (!dropping) {
      if (p.far > 26 && (fast || p.far > 44)) drop(g.x);
      else if (p.far < 10) tap(p.x, p.y);
    }
  };
  addEventListener("pointerup", end);
  addEventListener("pointercancel", end);
  let taps = 0;
  function tap(x, y) {
    if (RM) return drop();
    const [wx, wy] = toW(x, y, 0.2);
    poke = { x: wx, y: wy, r: 0.3, f: 0.035, vx: 0, vy: -0.05, die: performance.now() + 70 };
    taps++;
    navigator.vibrate?.(5);
    if (taps > 1) return drop(wx); // first tap slips one side off its hooks, the second brings it down
    sheet.shear(0.4);
    const s = wx < 0 ? -1 : 1,
      hs = sheet.hooks.filter((h) => h.x * s >= A * 0.25);
    hs.sort((a, b) => (b.x - a.x) * s).forEach((h, i) =>
      setTimeout(() => sheet && !dropping && letGo(h), 60 + i * 90),
    );
  }
  pull.addEventListener("click", (e) => {
    if (e.detail === 0) {
      drop();
      leak();
    }
  });
  pull.addEventListener("contextmenu", (e) => e.preventDefault());
  $("#site").onclick = () => live.leave();

  /* ---------- the cut ---------- */
  function layoutTr() {
    const wide = W >= 800;
    let cx, fl, S;
    if (live.stage) return [0, -0.86, Math.min(1.62, A * 1.4)];
    if (wide) {
      S = Math.min(1.25, A * 0.78);
      cx = A - 0.15 - 0.42 * S;
      fl = -0.64;
    } else {
      const under = $(".done .links") || $("#dt"),
        t = under.getBoundingClientRect(),
        top = 1 - (t.bottom + (H < 620 ? 0 : 6)) / (H / 2);
      fl = -1 + 44 / (H / 2) + 0.075;
      S = Math.min(top - fl, (A * 2) / 1.02);
    }
    return wide
      ? [cx, fl, S]
      : [
          Math.max(A * 0.11, -A + 0.9 * Math.min(S * 0.93, (A * 2) / 1.42)),
          fl,
          Math.min(S * 0.93, (A * 2) / 1.42),
        ];
  }
  function buildTr(show) {
    if (!gl) {
      const s = $("#spin").style,
        wide = W >= 800;
      s.cssText = wide
        ? "right:9vw;bottom:8vh;height:78vh;width:34vw"
        : "left:15%;right:15%;bottom:24px;top:" +
          ($(".done .acts").getBoundingClientRect().bottom + 16) +
          "px";
      return;
    }
    kill(tr);
    const [cx, fl, S] = layoutTr();
    tr = makeTrousers(cx, fl, S);
    meshN(tr);
    for (let i = 0; i < (RM ? 160 : 90); i++) {
      stepTrousers(tr, 1 / 90);
      if (i % 3 === 0) meshN(tr);
    }
    meshN(tr);
    mesh(tr, tr.uv, tr.idx);
    gl.bindBuffer(gl.ARRAY_BUFFER, tr.m.c);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, tr.leg);
    tr.show = show;
    const a = toS(cx - 0.42 * S, fl + S, 0),
      b = toS(cx + 0.42 * S, fl, 0);
    $("#spin").style.cssText =
      `left:${a[0]}px;top:${a[1]}px;width:${b[0] - a[0]}px;height:${b[1] - a[1]}px`;
  }
  function outline() {
    const b = tr,
      pt = (i) => {
        const o = i * 7,
          z = b.f[o + 2],
          k = D / (D - z);
        return [b.f[o] * k, b.f[o + 1] * k];
      },
      ex = (r, s, dir) => {
        let v = null;
        for (const f of [1, -1])
          for (let k = 0; k <= b.K; k++) {
            const q = pt(b.vid(s, f, r, k));
            if (!v || (q[0] - v[0]) * dir > 0) v = q;
          }
        return v;
      };
    const R = b.R,
      m = 30,
      l = 48,
      P = [
        ex(0, -1, -1),
        ex(0, 1, 1),
        ex(12, 1, 1),
        ex(l, 1, 1),
        ex(R, 1, 1),
        ex(R, 1, -1),
        ex(l, 1, -1),
        pt(b.rcIdx),
        ex(l, -1, 1),
        ex(R, -1, 1),
        ex(R, -1, -1),
        ex(l, -1, -1),
      ];
    poly = new Float32Array(P.flat());
  }
  /* ---------- the track ---------- */
  /* As muffled as a phone's speaker can still play. Much lower and there's nothing left to hear. */
  const LOW = 450;
  const K = 121.6 / 60,
    B0 = 0.949,
    lap = (b) => (b < 64 ? b : 8 + ((b - 8) % 56));
  let AC = null,
    out = null,
    filt = null,
    buf = null,
    st = null,
    nxt = null,
    on = false,
    bt = 0,
    go = null,
    ct = 0,
    muted = false,
    paused = false,
    lvl = 0,
    cutHz = LOW,
    hush = false,
    sewn = 0;
  function audio() {
    if (!AC) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      AC = new C();
      live.keepAwake(AC, () => on && !paused);
      out = AC.createGain();
      out.gain.value = 0;
      out.connect(AC.destination);
      filt = AC.createBiquadFilter();
      filt.type = "lowpass";
      filt.frequency.value = LOW;
      filt.connect(out);
      live
        .song()
        .then((bytes) => AC.decodeAudioData(bytes))
        .then((b) => {
          buf = b;
          if (go !== null) nxt = play(20, AC.currentTime + (go - bt) / K, out);
          else if (!st && !hush) {
            bt = lap(bt);
            st = play(bt, AC.currentTime + 0.02, state === "done" ? out : filt);
          }
        })
        .catch(() => {});
    }
    if (AC.state !== "running" && !paused) AC.resume().catch(() => {});
    return AC;
  }
  /* the whole track once, then round from the first "oh baby" */
  function play(from, at, to) {
    const s = AC.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.loopStart = B0 + 8 / K;
    s.loopEnd = B0 + 64 / K;
    s.connect(to);
    const n = AC.currentTime,
      late = Math.max(0, n - at);
    s.start(Math.max(n, at), B0 + from / K + late);
    return { s, at, from };
  }
  /* it comes on under the cloth, underwater */
  function leak() {
    if (on) return void audio();
    on = true;
    bt = 0;
    audio();
    if (state === "cloth") hideBehind();
  }
  /* the needle dragged off the record, then nothing */
  function scratch() {
    hush = true;
    if (!AC || !buf || AC.state !== "running") return cutSong();
    const n = AC.currentTime,
      from = B0 + lap(bt) / K,
      s = AC.createBufferSource(),
      g = AC.createGain();
    cutSong();
    s.buffer = buf;
    s.playbackRate.setValueCurveAtTime(new Float32Array([1, 3.2, 0.5, 2.6, 3.4, 0.6, 0.15]), n, 0.34);
    g.gain.setValueAtTime(1, n);
    g.gain.setValueAtTime(1, n + 0.27);
    g.gain.linearRampToValueAtTime(0, n + 0.35);
    s.connect(g).connect(out);
    s.start(n, from);
    s.stop(n + 0.36);
    hiss(n, 0.33, 0.5, 900, 5200);
  }
  function hiss(at, len, loud, f0, f1, pan = 0) {
    const N = Math.ceil(AC.sampleRate * len),
      b = AC.createBuffer(1, N, AC.sampleRate),
      d = b.getChannelData(0),
      s = AC.createBufferSource(),
      f = AC.createBiquadFilter(),
      g = AC.createGain();
    for (let i = 0; i < N; i++) d[i] = Math.random() * 2 - 1;
    s.buffer = b;
    f.type = "bandpass";
    f.Q.value = 1.6;
    f.frequency.setValueAtTime(f0, at);
    f.frequency.exponentialRampToValueAtTime(f1, at + len);
    g.gain.setValueAtTime(loud, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + len);
    s.connect(f).connect(g);
    if (AC.createStereoPanner) {
      const p = AC.createStereoPanner();
      p.pan.value = clamp(pan, -1, 1);
      g.connect(p).connect(out);
    } else g.connect(out);
    s.start(at);
  }
  /* bare feet on a hard floor, off to the right */
  const patter = (pan) => AC && AC.state === "running" && hiss(AC.currentTime, 0.055, 1.1, 1100, 320, pan);
  /* they've gone. it carries on, muffled, from where it stopped */
  function again() {
    if (!hush) return;
    hush = false;
    lvl = 0;
    cutHz = LOW;
    if (AC && buf && !st) st = play(lap(bt), AC.currentTime + 0.02, filt);
  }
  /* the beat of the song runs everything. if the sound is blocked the count carries on without it */
  function clock(now) {
    const d = Math.min(1, (now - ct) / 1000 || 0);
    ct = now;
    if (!on || paused) return;
    if (hush) {
      if (out) out.gain.value = muted ? 0 : 0.9;
      return;
    }
    bt += d * K;
    if (st && AC.state === "running") {
      const w = st.from + (AC.currentTime - (AC.outputLatency || 0) - st.at) * K,
        e = w - bt;
      bt += Math.abs(e) > 0.15 ? e : e * 0.15;
    }
    if (go !== null && bt >= go) {
      bt = 20 + bt - go;
      go = null;
      st = nxt;
      nxt = null;
      if (tr) tr.goE = 1;
    }
    if (!AC) return;
    let v = 0.9,
      f = LOW;
    if (state === "cloth") {
      // it gets clearer the further they pull, and it's all there once the cloth is off
      f = dropping ? 9000 : LOW + Math.min(500, pv ? pv.far * 4 : 0);
    } else if (state === "reply") {
      v = 0.42;
      f = 600 * Math.pow(2, ["n", "e", "s"].filter((k) => !chk[k]()).length / 3);
    } else if (state === "sign") {
      v = stroke ? 0.55 : 0.42;
      f = 1200 + 700 * sewn;
    } else if (state === "cutting" || go !== null) {
      v = 0.8;
      f = tr?.show ? 4200 : 1700;
    } else if (state === "plus") v = 0.35;
    else if (state === "no") v = 0.4;
    const q = 1 - Math.exp(-d * (f > 4000 ? 40 : state === "done" ? 20 : 2.2));
    lvl += (v - lvl) * q;
    cutHz *= Math.pow(f / cutHz, q);
    out.gain.value = muted ? 0 : lvl;
    filt.frequency.value = cutHz;
    filt.Q.value = mix(4, 0.5, ss(300, 4000, cutHz));
  }
  /* scissors on a beat, trousers dead still, one beat of nothing, then the lot */
  function cue() {
    if (!on) leak();
    bt = lap(bt);
    if (st)
      st = (({ s, at, from }) => ({
        s,
        at: AC.currentTime - (AC.outputLatency || 0) - (bt - from) / K,
        from,
      }))(st);
    const c = Math.ceil(bt + 1.9 * K);
    go = c + 4;
    if (st) {
      const at = st.at + (go - st.from) / K;
      st.s.stop(at - 1 / K);
      nxt?.s.stop();
      nxt = play(20, at, out);
    }
    return c;
  }
  /* everything playing or lined up to play, so there's never two of it */
  function cutSong() {
    for (const s of [st, nxt]) s?.s.stop();
    st = nxt = null;
  }
  function reveal() {
    on = true;
    bt = 20;
    go = null;
    if (!audio()) return;
    cutSong();
    st = buf ? play(20, AC.currentTime + 0.02, out) : null;
  }
  $("#mute").onclick = () => {
    muted = !muted;
    const b = $("#mute");
    b.setAttribute("aria-pressed", muted);
    if (out) out.gain.value = muted ? 0 : lvl;
  };
  $("#hold").onclick = () => {
    paused = !paused;
    const b = $("#hold");
    b.classList.toggle("p", paused);
    b.setAttribute("aria-label", paused ? "Play" : "Pause");
    if (AC) paused ? AC.suspend() : AC.resume();
  };
  document.addEventListener("visibilitychange", () => {
    if (AC) document.hidden ? AC.suspend() : paused || AC.resume();
  });
  document.addEventListener("click", () => {
    if (state !== "cloth") leak();
  });

  /* ---------- needle and thread: strokes become satin stitch, one stitch at a time ---------- */
  class Needle {
    // code: true writes height + thread direction for the shader, false paints thread for a flat page
    constructor(x, code, pitch) {
      this.x = x;
      this.code = code;
      this.pitch = pitch;
      this.p = null;
    }
    clear() {
      const { x, code } = this,
        c = x.canvas;
      if (code) {
        x.fillStyle = "rgb(0,128,128)";
        x.fillRect(0, 0, c.width, c.height);
      } else x.clearRect(0, 0, c.width, c.height);
    }
    one(px, py, tx, ty, w) {
      const x = this.x,
        a = 0.32,
        dx = -ty + tx * a,
        dy = tx + ty * a,
        l = Math.hypot(dx, dy),
        ux = dx / l,
        uy = dy / l,
        j = 0.86 + Math.random() * 0.14;
      w *= 0.95 + Math.random() * 0.1;
      for (const [h, k] of [
        [0.5, 1],
        [0.8, 0.74],
        [1, 0.42],
      ]) {
        x.strokeStyle = this.code
          ? `rgb(${(255 * h * j) | 0},${((ux * 0.5 + 0.5) * 255) | 0},${((uy * 0.5 + 0.5) * 255) | 0})`
          : `hsl(${158 - h * 4} 88% ${8 + h * j * (17 + 13 * Math.abs(ux))}%)`;
        x.lineWidth = this.pitch * 1.35;
        x.beginPath();
        x.moveTo(px - ux * w * k, py - uy * w * k);
        x.lineTo(px + ux * w * k, py + uy * w * k);
        x.stroke();
      }
    }
    begin(x, y, w) {
      this.p = [x, y, w];
      this.m = [x, y, w];
      this.run = 0;
      this.left = 0;
      this.t = null;
    }
    add(x, y, w) {
      const p = this.p,
        m = this.m,
        n = [(p[0] + x) / 2, (p[1] + y) / 2, (p[2] + w) / 2],
        len = Math.hypot(n[0] - m[0], n[1] - m[1]);
      if (len < 0.4) return;
      const N = Math.ceil(len / 1.2);
      let ox = m[0],
        oy = m[1];
      for (let i = 1; i <= N; i++) {
        const t = i / N,
          a = (1 - t) * (1 - t),
          b = 2 * t * (1 - t),
          c = t * t,
          qx = a * m[0] + b * p[0] + c * n[0],
          qy = a * m[1] + b * p[1] + c * n[1],
          d = Math.hypot(qx - ox, qy - oy);
        this.left += d;
        this.run += d;
        if (this.left >= this.pitch && d > 0) {
          this.left -= this.pitch;
          const W = mix(m[2], n[2], t);
          this.t = [(qx - ox) / d, (qy - oy) / d];
          this.one(qx, qy, ...this.t, W * Math.sqrt(Math.min(1, 0.12 + this.run / (W * 1.6))));
        }
        ox = qx;
        oy = qy;
      }
      this.m = n;
      this.p = [x, y, w];
    }
    end() {
      if (!this.p) return;
      const [x, y, w] = this.p;
      if (!this.t) {
        for (let i = -w; i <= w; i += this.pitch)
          this.one(x + i, y, 1, 0, Math.sqrt(Math.max(1, w * w - i * i)) * 1.05);
      } else {
        const [a, b] = this.t,
          [mx, my] = this.m;
        for (let d = this.pitch; d < w; d += this.pitch)
          this.one(mx + a * d, my + b * d, a, b, w * Math.sqrt(1 - (d / w) ** 2));
      }
      this.p = null;
    }
    type(s, W, H, cy = H / 2) {
      const x = this.x,
        c = document.createElement("canvas");
      c.width = W;
      c.height = H;
      const y = c.getContext("2d");
      const old = this.x;
      this.x = y;
      for (let i = -H; i < W + H; i += this.pitch) this.one(i, H / 2, 1, 0, H);
      this.x = old;
      y.globalCompositeOperation = "destination-in";
      let f = H * 0.62;
      y.font = `800 ${f}px GeistMonoX,monospace`;
      y.letterSpacing = -f * 0.07 + "px";
      y.wordSpacing = -f * 0.28 + "px";
      f = Math.min(f, (f * W * (this.code ? 0.76 : 0.96)) / y.measureText(s).width);
      y.font = `800 ${f}px GeistMonoX,monospace`;
      y.letterSpacing = -f * 0.07 + "px";
      y.wordSpacing = -f * 0.28 + "px";
      y.textAlign = this.code ? "center" : "left";
      y.textBaseline = "middle";
      y.fillText(s, this.code ? W / 2 : 4, cy);
      x.drawImage(c, 0, 0);
    }
  }
  let cutSeq = null,
    first = "",
    signature = null,
    strokes = [],
    typed = "",
    needle = null,
    sigC = null,
    sigDirty = false,
    box = null,
    stroke = null;
  const pad = $("#pad"),
    bar = $("#bar");
  function upload(t, c) {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
  }
  /* which bit of cloth is under this pixel */
  function under(x, y) {
    const b = sheet,
      i = nearest(b, x, y),
      c = clamp(i % b.C, 1, b.C - 2),
      r = clamp((i / b.C) | 0, 1, b.R - 2),
      at = (a, e) => {
        const o = ((r + e) * b.C + c + a) * 3;
        return toS(b.p[o], b.p[o + 1], b.p[o + 2]);
      },
      s = at(0, 0),
      l = at(-1, 0),
      q = at(1, 0),
      u = at(0, -1),
      d = at(0, 1);
    const ax = (q[0] - l[0]) / 2,
      ay = (q[1] - l[1]) / 2,
      bx = (d[0] - u[0]) / 2,
      by = (d[1] - u[1]) / 2,
      D2 = ax * by - ay * bx || 1e-6,
      X = x - s[0],
      Y = y - s[1];
    return [
      (c + clamp((X * by - Y * bx) / D2, -1.5, 1.5)) * b.cell,
      (r + clamp((Y * ax - X * ay) / D2, -1.5, 1.5)) * b.cell,
    ];
  }
  function calibrate() {
    const [u, v] = under(box.x + box.w / 2, box.y + box.h / 2),
      k = (2 / H) * 0.89,
      w = box.w * k * 1.12,
      h = box.h * k * 1.1;
    sigR = [u - w / 2, v - h / 2, w, h];
    sheet.anc = sheet.p.slice();
  }
  function clearSig() {
    strokes = [];
    stroke = null;
    typed = "";
    needle.clear();
    sigDirty = true;
    wake = 2;
  }
  function startSign() {
    page("sign");
    $("#esig").textContent = "";
    signature = null;
    $("#typed").classList.add("off");
    $("#how").classList.remove("off");
    $("#ty").value = "";
    bar.classList.add("on");
    bar.inert = false;
    const b0 = $("#how").getBoundingClientRect().bottom,
      top = b0 + (H < 620 ? 22 : 40),
      bw = Math.min(W, 980);
    box = {
      x: W >= 800 ? Math.max(0, (W - bw) / 2) : 0,
      y: top,
      w: bw,
      h: H - top - (H < 620 ? 74 : 100),
    };
    pad.style.cssText = `left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px`;
    pad.classList.remove("off");
    sigC = document.createElement("canvas");
    const tw = 1024,
      th = Math.round(clamp((tw * box.h) / box.w, 256, 1300));
    sigC.width = tw;
    sigC.height = th;
    needle = new Needle(sigC.getContext("2d"), !!gl, gl ? (tw / box.w) * 1.9 : (tw / box.w) * 1.9);
    sigR = null;
    clearSig();
    if (!gl) {
      pad.replaceChildren(sigC);
      return;
    }
    kill(sheet);
    cutM = 0;
    legOn = false;
    const b = makeSheet(1.07, { z: 0.34, long: 1.04 });
    b.cut = 1;
    b.shear(0.05);
    b.sh = 1;
    b.show = true;
    b.yS = 1 - (b0 + (H < 620 ? 8 : 16)) / (H / 2);
    const y0 = RM ? b.yS : -1.12;
    const k = A > 1 ? Math.round(A * 3.2) : 2.5;
    b.rail = new Float32Array(b.C * 3);
    b.held = new Uint8Array(b.C).fill(1);
    for (let j = 0; j < b.R; j++)
      for (let i = 0; i < b.C; i++) {
        const o = (j * b.C + i) * 3,
          u = i / (b.C - 1),
          v = j * b.cell;
        b.p[o] = (u - 0.5) * b.span;
        b.p[o + 1] = y0 - v * 0.985;
        b.p[o + 2] =
          0.52 +
          (b.span / (k * 6.2832)) *
            0.42 *
            Math.sin(u * k * 6.2832 + 0.5 * v * Math.sin(u * k * 2.1) + Math.sin(u * 9));
      }
    for (let i = 0; i < b.C; i++) b.w[i] = 0;
    b.rail.set(b.p.subarray(0, b.C * 3));
    b.q.set(b.p);
    b.y0 = y0;
    b.nm.fill(0);
    sheet = b;
    gridN(b);
    if (RM)
      for (let i = 0; i < 60; i++) {
        b.vm = 0.003;
        stepSheet(b, 1 / 90, 6);
      }
    b.vm = 0;
    sheetMesh(b);
    cv.style.transition = "none";
    requestAnimationFrame(() => (cv.style.transition = ""));
    cutSeq = RM ? null : { t: 0, st: -1 };
    wake = 2;
  }
  /* writing */
  const inkW = (v) => mix(W >= 800 ? 9 : 7.2, W >= 800 ? 4.2 : 3.4, clamp(v / 1.6, 0, 1));
  function sew(x, y, w, how) {
    if (gl && !sigR) calibrate();
    let X, Y, K;
    if (gl) {
      const [u, v] = under(x, y);
      X = ((u - sigR[0]) / sigR[2]) * sigC.width;
      Y = ((v - sigR[1]) / sigR[3]) * sigC.height;
    } else {
      X = ((x - box.x) / box.w) * sigC.width;
      Y = ((y - box.y) / box.h) * sigC.height;
    }
    K = sigC.width / box.w;
    needle[how](X, Y, w * K * 0.93);
    sigDirty = true;
    wake = 2;
  }
  pad.addEventListener("pointerdown", (e) => {
    if (e.button || (cutSeq && (cutSeq.up || cutSeq.t < 0.7)) || stroke) return;
    e.preventDefault();
    pad.setPointerCapture(e.pointerId);
    if (typed) clearSig();
    $("#esig").textContent = "";
    const w = inkW(0.4);
    stroke = {
      id: e.pointerId,
      p: [],
      w,
      lx: e.clientX,
      ly: e.clientY,
      sx: e.clientX,
      sy: e.clientY,
      t: e.timeStamp,
    };
    strokes.push(stroke.p);
    stroke.p.push([(e.clientX - box.x) / box.w, (e.clientY - box.y) / box.h, w / box.w]);
    sew(e.clientX, e.clientY, w, "begin");
    dent(e.clientX, e.clientY, 0, 0);
    navigator.vibrate?.(4);
  });
  function dent(x, y, dx, dy) {
    if (!gl || RM) return;
    const [a, b] = toW(x, y, 0.52);
    poke = { x: a, y: b, r: 0.12, f: 0.0055, vx: 0, vy: 0, die: performance.now() + 60 };
  }
  pad.addEventListener("pointermove", (e) => {
    const s = stroke;
    if (!s || e.pointerId !== s.id) return;
    const ev = e.getCoalescedEvents?.() || [];
    for (const c of ev.length ? ev : [e]) {
      const x = clamp(c.clientX, box.x + 4, box.x + box.w - 4),
        y = clamp(c.clientY, box.y + 4, box.y + box.h - 4);
      s.sx = mix(s.sx, x, 0.62);
      s.sy = mix(s.sy, y, 0.62);
      const d = Math.hypot(s.sx - s.lx, s.sy - s.ly);
      if (d < 1.6) continue;
      const v = d / Math.max(3, c.timeStamp - s.t);
      s.t = c.timeStamp;
      s.w = mix(s.w, inkW(v), 0.22);
      dent(s.sx, s.sy, s.sx - s.lx, s.sy - s.ly);
      s.lx = s.sx;
      s.ly = s.sy;
      s.p.push([(s.sx - box.x) / box.w, (s.sy - box.y) / box.h, s.w / box.w]);
      sew(s.sx, s.sy, s.w, "add");
    }
  });
  const lift = (e) => {
    if (!stroke || e.pointerId !== stroke.id) return;
    needle.end();
    stroke = null;
    sewn = Math.min(1, sewn + 0.34);
    sigDirty = true;
    wake = 2;
  };
  pad.addEventListener("pointerup", lift);
  pad.addEventListener("pointercancel", lift);
  pad.addEventListener("contextmenu", (e) => e.preventDefault());
  $("#again").onclick = () => {
    clearSig();
    $("#ty").value = "";
    $("#esig").textContent = "";
    if (gl && !RM)
      poke = { x: 0, y: -0.1, r: 0.7, f: 0.02, vx: 0, vy: -0.05, die: performance.now() + 70 };
  };
  $("#typeit").onclick = () => {
    $("#how").classList.add("off");
    $("#typed").classList.remove("off");
    $("#ty").focus();
  };
  $("#drawit").onclick = () => {
    $("#typed").classList.add("off");
    $("#how").classList.remove("off");
    clearSig();
    $("#h5").focus();
  };
  $("#ty").oninput = () => {
    const v = $("#ty").value;
    clearSig();
    typed = v.trim();
    if (typed) {
      if (gl && !sigR) calibrate();
      needle.type(typed, sigC.width, sigC.height, sigC.height * 0.45);
      sigDirty = true;
      wake = 2;
    }
    $("#esig").textContent = "";
  };
  $("#ty").onkeydown = (e) => {
    if (e.key === "Enter") confirmSign();
  };
  /* sew the saved signature again somewhere else, cropped to its ink */
  function resew(c, code, pitch, wMin, wMax) {
    const n = new Needle(c.getContext("2d"), code, pitch);
    n.clear();
    const S = signature;
    if (S.typed) {
      n.type(S.typed, c.width, c.height, c.height * 0.53);
      return;
    }
    const as = S.aspect,
      P = S.strokes.flat();
    let x0 = 1e9,
      x1 = -1e9,
      y0 = 1e9,
      y1 = -1e9;
    for (const [x, y] of P) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y / as);
      y1 = Math.max(y1, y / as);
    }
    const m = wMax * 1.3,
      k = Math.min(
        (c.width - 2 * m) / Math.max(0.02, x1 - x0),
        (c.height - 2 * m) / Math.max(0.02, y1 - y0),
      ),
      ox = code ? (c.width - (x1 - x0) * k) / 2 : m,
      oy = (c.height - (y1 - y0) * k) / 2;
    for (const s of S.strokes)
      (s.forEach(([x, y, w], i) =>
        n[i ? "add" : "begin"](
          (x - x0) * k + ox,
          (y / as - y0) * k + oy,
          w ? clamp(w * k, wMin, wMax) : (wMin + wMax) / 2, // a saved signature has no thickness
        ),
      ),
        n.end());
  }
  function signedOff() {
    const nm = $("#fn");
    nm.textContent = " " + first + ".";
    nm.previousSibling.textContent = live.standing() === "waiting" ? "Got you down," : "You're in,";
    const c = $("#sig");
    const S = signature;
    let as = 3;
    if (S.strokes) {
      const P = S.strokes.flat(),
        X = P.map((p) => p[0]),
        Y = P.map((p) => p[1] / S.aspect);
      as = clamp(
        (Math.max(...X) - Math.min(...X) + 0.04) / (Math.max(...Y) - Math.min(...Y) + 0.04),
        1.2,
        4.4,
      );
    } else as = clamp(S.typed.length * 0.75, 2, 4.4);
    c.height = 220;
    c.width = Math.round(220 * as);
    resew(c, false, 4.2, 6, 11);
    $("#dt").textContent =
      `${gl ? `That's your name down the leg, ${first}.` : `Nice handwriting, ${first}.`} ${live.ticketLine("Your ticket's in your email.")}`;
    $("#share").hidden = !live.canBring();
    live.ending($("#share"), "go");
    if (gl) {
      const l = document.createElement("canvas");
      l.width = 1024;
      l.height = 389;
      resew(l, true, 7, 13, 22);
      upload(legTex, l);
      legOn = true;
    }
  }
  async function confirmSign() {
    if (state !== "sign" || cutSeq?.up) return;
    if (!typed && !strokes.some((s) => s.length)) {
      $("#esig").textContent = "That's a blank bit of cloth. Sign it first.";
      return;
    }
    signature = typed
      ? { typed }
      : {
          strokes: strokes.map((s) => s.map((p) => p.map((v) => +v.toFixed(4)))),
          aspect: box.w / box.h,
        };
    const answered = await live.send(
      $("#signed"),
      () =>
        live.rsvp({
          name: form.n.value,
          email: form.e.value,
          phone: form.t.value,
          instagram: form.ig.value,
          shiny: form.s.checked,
          signature,
        }),
      (error) => {
        if (!error.field) return ($("#esig").textContent = error.message);
        pad.classList.add("off");
        bar.classList.remove("on");
        bar.inert = true;
        kill(sheet);
        sheet = null;
        page("reply");
        err(error.field, error.message).focus();
      },
    );
    if (!answered || state !== "sign") return;
    pad.classList.add("off");
    bar.classList.remove("on");
    bar.inert = true;
    document.activeElement?.blur();
    signedOff();
    if (!gl || RM) {
      reveal();
      page("done");
      buildTr(true);
      if (gl) {
        kill(sheet);
        sheet = null;
        draw();
        wake = 30;
      }
      return;
    }
    cutSeq = cutSeq || {};
    state = "cutting";
    const c = cue();
    Object.assign(cutSeq, { up: true, t: 0, st: -1, b0: bt, cut: (c - bt) / K });
  }
  $("#signed").onclick = confirmSign;
  function runCut(dt) {
    const s = cutSeq,
      b = sheet,
      CUT = s.cut;
    s.t = s.up && go !== null ? (bt - s.b0) / K : s.t + dt;
    const rail = (y) => {
      for (let i = 0; i < b.C; i++) {
        const o = i * 3;
        b.q[o + 1] = b.p[o + 1];
        b.p[o + 1] = b.rail[o + 1] = y + 0.012 * Math.sin(i * b.cell * 9);
      }
    };
    if (!s.up) {
      rail(mix(b.y0, b.yS, 1 - Math.pow(1 - clamp(s.t / 1.0, 0, 1), 3)));
      return;
    }
    if (s.st === -1) {
      rail(mix(b.yS, 1.17, ss(0, 0.8, s.t)));
      if (s.t > 0.85) {
        s.st = 1;
        document.body.classList.add("cover");
        page("done", false);
        state = "cutting";
        buildTr(false);
        outline();
      }
    }
    if (s.st === 1 && s.t > 0.95) {
      cutM = 1;
      chalk = mix(-0.05, 2.1, ss(0.95, CUT - 0.15, s.t));
    }
    if (s.st === 1 && s.t > CUT) {
      s.st = 2; /* freeze the outline into the cloth, then drop the offcut */
      const f = b.f,
        c = new Float32Array(b.FC * b.FR * 2);
      for (let i = 0; i < c.length / 2; i++) {
        const o = i * 7,
          k = D / (D - f[o + 2]);
        c[i * 2] = f[o] * k;
        c[i * 2 + 1] = f[o + 1] * k;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, b.m.c);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, c);
      cutM = 2;
      tr.show = true;
      b.free = 1;
      b.shear(0.4);
      navigator.vibrate?.([10, 30, 14]);
      for (let i = 0; i < b.C; i++)
        setTimeout(
          () => {
            b.w[i] = 1;
            b.held[i] = 0;
          },
          Math.abs(i / b.C - 0.5) * 260,
        );
      document.body.classList.remove("cover");
    }
    if (s.st === 2 && state === "cutting" && s.t > CUT + 0.6) {
      state = "done";
      $("#h3").focus({ preventScroll: true });
    }
    if (s.st === 2 && s.t > CUT + 1.75) {
      kill(sheet);
      sheet = null;
      cutM = 0;
      cutSeq = null;
    }
  }

  /* ---------- the +1 ---------- */
  $("#share").onclick = () => page("plus");
  $("#pback").onclick = () => page("done");
  const pf = $("#plus form");
  pf.onsubmit = (e) => {
    e.preventDefault();
    const n = pf.pn.value.trim(),
      bad = err("pn", n ? "" : "Who is it though?"),
      be = err(
        "pe",
        /^\S+@\S+\.\S+$/.test(pf.pe.value.trim()) ? "" : "That email won't reach them.",
      );
    if (bad || be) {
      (bad || be).focus();
      return;
    }
    live
      .send(
        pf.querySelector(".go"),
        () => live.bring(n, pf.pe.value, pf.pk.value),
        (error) => err("pe", error.message),
      )
      .then((sent) => {
        if (!sent) return;
        $("#dt").textContent = live.brought(sent.name);
        $("#share").hidden = !live.canBring();
        pf.reset();
        page("done");
      });
  };

  const spin = $("#spin");
  let sp = null,
    sp0 = 0,
    second = false;
  spin.addEventListener("pointerdown", (e) => {
    sp = sp0 = e.clientX;
    spin.far = 0;
    spin.setPointerCapture(e.pointerId);
  });
  spin.addEventListener("pointermove", (e) => {
    if (sp === null || !tr) return;
    const d = e.clientX - sp;
    sp = e.clientX;
    spin.far = Math.max(spin.far, Math.abs(sp - sp0));
    tr.vy += d * 0.035;
  });
  spin.addEventListener("pointerup", () => {
    if (sp !== null && spin.far < 8) second = !second;
    sp = null;
  });
  spin.addEventListener("pointercancel", () => (sp = null));
  spin.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      second = !second;
    }
  });

  /* ---------- the clip and the present, shared/after.js ---------- */
  const clipFrame = afterParty({
    at: $("#aft"),
    font: "GeistMonoX,monospace",
    colours: () => ["#f4f4f2", "#15130f"],
    beat: () => lap(bt),
    sound: () => ({ ctx: AC, buf }),
    seek(b) {
      if (paused) $("#hold").click();
      second = false;
      on = true;
      go = null;
      bt = b;
      if (!audio() || !buf) return;
      cutSong();
      st = play(b, AC.currentTime + 0.03, out);
    },
    draw(x, w, h, put) {
      const wide = W > H,
        s = $("#sig");
      put(cv, wide ? [W * 0.45, 0, W * 0.55, H] : [0, H * 0.5, W, H * 0.5], [
        0,
        180,
        w,
        h * 0.76 - 180,
      ]);
      if (s.width) {
        const k = Math.min((w * 0.62) / s.width, 180 / s.height);
        x.drawImage(s, (w - s.width * k) / 2, 84, s.width * k, s.height * k);
      }
    },
  });
  /* ---------- buttons ---------- */
  $("#yes").onclick = () => page("reply");
  $("#nah").onclick = () => page("no");
  $("#undo").onclick = () => page("reply");
  $("#back").onclick = () => page("invite");
  const form = $("#reply form"),
    err = (id, m) => {
      const i = $("#" + id);
      $("#e" + id).textContent = m;
      m ? i.setAttribute("aria-invalid", "true") : i.removeAttribute("aria-invalid");
      return m ? i : null;
    };
  const chk = {
    n: () => (form.n.value.trim() ? "" : "I need a name for the door."),
    e: () =>
      /^\S+@\S+\.\S+$/.test(form.e.value.trim())
        ? ""
        : form.e.value.trim()
          ? "That email won't reach you. Have another look."
          : "I need somewhere to tell you.",
    s: () => (form.s.checked ? "" : "No shine, no dance, no entry. Tick it."),
  };
  for (const k in chk)
    form[k].addEventListener(k === "s" ? "change" : "input", () => {
      if (form[k].hasAttribute("aria-invalid")) err(k, chk[k]());
    });
  form.onsubmit = (e) => {
    e.preventDefault();
    if (state !== "reply") return;
    let f = null;
    for (const k in chk) f = err(k, chk[k]()) && !f ? form[k] : f;
    if (f) {
      f.focus();
      return;
    }
    if (!live.wished(form.hb, $("#reply .go"), (m) => ($("#ehb").textContent = m))) return;
    const s = form.n.value.trim().split(/\s+/)[0];
    first = s.length > 14 ? s.slice(0, 13) + "…" : s;
    startSign();
  };

  /* ---------- loop ---------- */
  let last = 0,
    acc = 0,
    wake = 0,
    settled = 0,
    slow = 0,
    frames = 0;
  let raf = 0,
    tm = 0;
  function next() {
    raf = requestAnimationFrame(tick);
    tm = setTimeout(() => {
      cancelAnimationFrame(raf);
      tick(performance.now());
    }, 120);
  } // some viewers never deliver a frame
  function tick(now) {
    cancelAnimationFrame(raf);
    clearTimeout(tm);
    next();
    if (live.holding()) return void (ct = last = now);
    try {
      frame(now);
    } catch (e) {
      console.error(e);
      lost();
    }
  }
  function frame(now) {
    clock(now);
    if (!gl) return;
    let dt = clamp((now - last) / 1000 || 0.016, 0.001, 0.05);
    last = now;
    if (now - t0 > 2500) {
      slow = mix(slow, dt, 0.03);
      if (slow > 0.024 && dpr > 1.3) {
        dpr = Math.max(1.25, dpr - 0.25);
        slow = 0.016;
      }
    } // slow phone: fewer pixels
    const live = sheet && !sheet.asleep,
      dance = tr && tr.show;
    if (spy) lookIn(dt);
    if (!live && !dance && !cutSeq && !wake) return;
    if (wake) wake--;
    if (RM) dt *= 0.22;
    if (poke && now > poke.die) poke = null;
    bump();
    if (caught) runAway(dt);
    lean = mix(lean, leanT, 0.05);
    acc = Math.min(acc + dt, caught ? 0.025 : 0.05); // two cloths at once: a slow phone goes slower, not jerkier
    const h = 1 / 120;
    let any = 0;
    if (live) {
      let k = 0;
      while (acc >= h && k < 5) {
        time += h;
        if (cutSeq) runCut(h);
        if (!sheet) break;
        stepSheet(sheet, h, sheet.free ? 7.6 : 6);
        stiffLabel();
        acc -= h;
        k++;
        any = 1;
      }
      if (sheet) {
        if (any) {
          gridN(sheet);
          refine(sheet);
        }
        if (state === "cloth" && !dropping) trackLabel();
        if (sheet.floor && dropping) {
          settled += dt;
          if (settled > (tr?.run ? 2.2 : 3.4)) sheet.asleep = 1; // the heap's still by then, and running needs the room
        }
      }
    } else {
      time += dt;
    }
    if (tr && tr.show) {
      const b = tr;
      const still =
        paused || ((caught?.stop || spy?.off) && !b.run && (spy?.off || caught.t - caught.stop > 0.2)) || (!RM && !b.goE && !spy && Math.abs(b.vy) < 0.02);
      if (!still) {
        b.E += ((RM ? 0.12 : b.goE) - b.E) * Math.min(1, dt * (RM ? 3 : 18));
        const T = RM ? (time * 0.6) % 16 : b.back ? bt % 11 : b.goE ? lap(bt) : 20,
          b0 = Math.abs(T - (b.beat ?? T)) < 1.5 ? (b.beat ?? T) : T;
        b.M = clamp((b.M || 0) + (second || RM ? 1 : -1) * dt * 2.5, 0, 1);
        b.vy *= Math.exp(-dt * 1.7);
        b.yaw += b.vy * dt;
        if (sp === null && !b.run) {
          const tgt = Math.round(b.yaw / 6.2832) * 6.2832 + 0.24 * Math.sin(b.ph * 0.25) * b.E;
          b.yaw += (tgt - b.yaw) * dt * 1.4;
        }
        const ns = clamp(Math.round(dt * 120), 1, caught || spy ? 2 : 5);
        for (let i = 1; i <= ns; i++) {
          b.beat = mix(b0, T, i / ns);
          b.ph = b.beat * Math.PI * (RM ? 0.5 : 1);
          if (i === 4) meshN(b);
          stepTrousers(b, 1 / 120);
        }
        meshN(b);
      }
    }
    if (sigDirty && gl) {
      sigDirty = false;
      upload(sigTex, sigC);
    }
    draw();
    clipFrame();
  }
  if (!RM && window.DeviceOrientationEvent && !DeviceOrientationEvent.requestPermission)
    addEventListener("deviceorientation", (e) => {
      if (e.gamma != null) leanT = clamp(e.gamma / 90, -0.3, 0.3);
    });

  /* ---------- start ---------- */
  let t0 = 0,
    rw = 0;
  function measure() {
    size();
    rw = W;
    heapPx = W >= 800 ? H * 0.12 : clamp(H * 0.1, H < 620 ? 36 : 46, 92);
    document.documentElement.style.setProperty("--heap", heapPx + "px");
  }
  function setup() {
    measure();
    kill(sheet);
    sheet = makeSheet(1.19);
    hang(sheet);
    gridN(sheet);
    for (let i = 0; i < 150; i++) {
      sheet.vm = i < 60 ? 0.0008 : 0.004;
      time += 1 / 90;
      stepSheet(sheet, 1 / 90, 6);
      if (i % 2) gridN(sheet);
    }
    placeLabel();
    for (let i = 0; i < 30; i++) {
      time += 1 / 120;
      stepSheet(sheet, 1 / 120, 6);
      stiffLabel();
    }
    sheet.vm = 0;
    gridN(sheet);
    sheetMesh(sheet);
    sheet.show = true;
    trackLabel();
  }
  function lost() {
    if (!gl) return;
    const s = state;
    sheet = tr = cutSeq = caught = spy = null;
    again();
    document.body.classList.remove("cover");
    noGL();
    if (s === "sign") startSign();
    else if (s === "cutting" || s === "done") {
      page("done", false);
      buildTr(true);
    } else page(s === "cloth" ? "invite" : s, false);
  }
  function noGL() {
    size();
    document.documentElement.classList.add("nogl");
    cv.classList.add("off");
    hideCover();
    gl = null;
    live.guest ? restore() : page("invite", false);
  }
  /* back from the email: the trousers are already cut and signed */
  live.redraw=s=>{signature=s;signedOff()};
  function restore() {
    // Losing the graphics just after answering lands here too, with the name and signature already in hand.
    if (live.guest.signature) {
      first = live.guest.name;
      signature = live.guest.signature;
    }
    hideCover();
    signedOff();
    page("done", false);
    if (gl) {
      buildTr(true);
      tr.goE = 1;
    }
    reveal();
    addEventListener("pointerdown", () => audio());
  }
  function start() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    if (!initGL()) return noGL();
    cv.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      lost();
    });
    if (live.guest) {
      // Theirs is already cut, so the uncut cloth is never hung: working out how it falls held the page up.
      measure();
      restore();
    } else {
      setup();
      drawLabel();
    }
    (document.fonts?.load("800 100px GeistMonoX") || Promise.resolve())
      .then(() => live.guest || drawLabel())
      .then(() => RM && (wake = 2))
      .catch(() => {});
    draw();
    live.drawn();
    t0 = last = performance.now();
    next();
    let rt;
    addEventListener("resize", () => {
      clearTimeout(rt);
      rt = setTimeout(() => {
        if (!gl) return;
        const w = innerWidth !== rw;
        size();
        if (state === "cloth" && !dropping) {
          if (w) {
            setup();
            drawLabel();
          }
        } else if (state === "sign") {
          if (w && !cutSeq?.up) startSign();
        } else if (state === "done" && !cutSeq) {
          buildTr(true);
          tr.goE = 1;
        } else if (w && sheet && !cutSeq) {
          kill(sheet);
          sheet = null;
        }
        rw = innerWidth;
        draw();
      }, 160);
    });
  }
  window.__c = {
    get s() {
      return state;
    },
    get sheet() {
      return sheet;
    },
    get tr() {
      return tr;
    },
    get dpr() {
      return dpr;
    },
    drop,
    startSign,
    confirmSign,
    get sig() {
      return signature;
    },
    get beat() {
      return lap(bt);
    },
    get go() {
      return go;
    },
    get hz() {
      return [lvl, cutHz];
    },
    get ctx() {
      return AC;
    },
  };
  start();
})();
