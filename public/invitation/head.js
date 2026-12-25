var HeadEngine = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all) __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if ((from && typeof from === "object") || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, {
            get: () => from[key],
            enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable,
          });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // ../../../.t3/scratch/2026-12-24-by-any-chance-for-milakndhenny-52c86917/shiny-shokoto/src/game-head.ts
  var game_head_exports = {};
  __export(game_head_exports, {
    mountHead: () => mountHead,
  });
  var DIRECTIONS = 8;
  var WINCE = 9;
  var TEARY = 10;
  var ANNOYED = 11;
  var SIGH = 12;
  var SHOCKED = 13;
  var NEAR = 48;
  var IDLE_AFTER = 2800;
  var WINCE_MS = 420;
  var TEARY_MS = 1100;
  var TEARY_AFTER_CLICKS = 3;
  var ANNOY_AFTER_CLICKS = 5;
  var CLICK_WINDOW_MS = 4e3;
  var ANNOYED_MS = 1800;
  var RAGE_CHANCE = 0.4;
  var CHARGE = 900;
  var FIRE = 1800;
  var RAGE_MS = CHARGE + FIRE + 500;
  var FRAME_EYES = [
    [36, 48, 60, 48],
    // 0 straight
    [42, 44, 66, 43],
    // 1 up
    [44, 44, 68, 43],
    // 2 up-right
    [45, 47, 68, 47],
    // 3 right
    [45, 51, 68, 50],
    // 4 down-right
    [37, 53, 61, 53],
    // 5 down
    [35, 51, 58, 51],
    // 6 down-left
    [33, 48, 57, 48],
    // 7 left
    [31, 46, 56, 46],
    // 8 up-left
    [36, 47, 60, 47],
    // 9 wince
    [36, 47, 60, 47],
    // 10 teary
    [36, 48, 61, 48],
    // 11 annoyed
    [36, 48, 60, 48],
    // 12 sigh
    [36, 44, 61, 44],
    // 13 shocked
  ];
  var SIGH_MS = 1e3;
  var SHOCKED_MS = 1100;
  var DASH_MS = 320;
  var TELEPORT_MS = 170;
  var CHARGE_MS = 900;
  var ULTRA_MS = 8e3;
  var LEVELS = [
    {
      invite: "Hit me.",
      taunts: ["Missed me.", "Too slow.", "Nearly!"],
      caught: "Ow! Fine, you got me.",
    },
    {
      invite: "Bet you can't do it again.",
      taunts: ["Nope.", "Over here.", "Yawn.", "Try harder."],
      caught: "Ow! Okay, okay.",
    },
    {
      invite: "Last one. Final form.",
      taunts: ["Mm.", "Relax.", "Barely moving.", "Breathe."],
      caught: "You think you won innit",
    },
  ];
  var FLAMES = [
    "M80 198C40 196 18 170 20 135C21 112 12 98 6 70C20 84 26 88 30 92C28 66 34 40 46 18C50 44 56 58 62 64C64 40 72 20 80 2C88 20 96 40 98 64C104 58 110 44 114 18C126 40 132 66 130 92C134 88 140 84 154 70C148 98 139 112 140 135C142 170 120 196 80 198Z",
    "M80 198C38 196 16 168 18 136C19 110 14 96 12 60C22 78 28 86 32 90C30 62 38 44 40 26C52 46 56 56 62 62C66 42 76 26 82 6C90 22 94 42 96 62C104 54 112 46 120 26C124 46 130 62 128 90C132 86 140 78 148 60C146 96 141 110 142 136C144 168 122 196 80 198Z",
  ];
  var FLAME_SVG = `<svg viewBox="0 0 160 200" aria-hidden="true">${FLAMES.map(
    (d) =>
      `<g class="flame"><path d="${d}" class="flame-outer"/><path d="${d}" class="flame-inner" transform="translate(80 200) scale(0.7) translate(-80 -200)"/></g>`,
  ).join("")}</svg>`;
  function mountHead(
    head,
    signal,
    { rest = 0, still = false, dare = false, onTouch = () => {}, onWin = () => {} } = {},
  ) {
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = rest;
    let lastMove = 0;
    let idleTimer = 0;
    let moodTimer = 0;
    let busy = false;
    let clicks = [];
    let lasered = false;
    const syncEyes = (next) => {
      const [lx, ly, rx, ry] = FRAME_EYES[next] ?? FRAME_EYES[0];
      head.style.setProperty("--eye-lx", `${lx}px`);
      head.style.setProperty("--eye-ly", `${ly}px`);
      head.style.setProperty("--eye-rx", `${rx}px`);
      head.style.setProperty("--eye-ry", `${ry}px`);
    };
    syncEyes(frame);
    const show = (next) => {
      if (next === frame) return;
      frame = next;
      head.style.setProperty("--frame", String(next));
      syncEyes(next);
    };
    const lookAt = (x2, y2) => {
      const rect = head.getBoundingClientRect();
      const dx = x2 - (rect.left + rect.width / 2);
      const dy = y2 - (rect.top + rect.height / 2);
      if (Math.hypot(dx, dy) < NEAR) return show(0);
      const angle = (Math.atan2(dx, -dy) + Math.PI * 2) % (Math.PI * 2);
      show(1 + (Math.round(angle / ((Math.PI * 2) / DIRECTIONS)) % DIRECTIONS));
    };
    const idle = () => {
      window.clearTimeout(idleTimer);
      if (reducedMotion.matches || still) return;
      idleTimer = window.setTimeout(
        () => {
          if (!busy && performance.now() - lastMove > IDLE_AFTER) {
            show(frame === 0 ? 1 + Math.floor(Math.random() * DIRECTIONS) : 0);
          }
          idle();
        },
        1400 + Math.random() * 1600,
      );
    };
    const settle = () => {
      busy = false;
      delete head.dataset.mood;
      show(rest);
    };
    const feel = (mood, next, ms, then) => {
      window.clearTimeout(moodTimer);
      busy = true;
      head.dataset.mood = mood;
      show(next);
      moodTimer = window.setTimeout(then, ms);
    };
    const coolDown = () => feel("sigh", SIGH, SIGH_MS, settle);
    const bubble = head.querySelector("[data-head-bubble]");
    let level = 0;
    let dodges = 0;
    let x = 0;
    let y = 0;
    let dodgedAt = 0;
    let saidAt = 0;
    let sayTimer = 0;
    let homeTimer = 0;
    let levelTimer = 0;
    let aura;
    const eyes = document.createElement("span");
    eyes.className = "head-eyes";
    head.append(eyes);
    if (dare && bubble) {
      level = 1;
    }
    const mode = (state) => {
      if (state) head.dataset.mode = state;
      else delete head.dataset.mode;
    };
    const place = () => {
      if (!bubble) return;
      bubble.style.maxWidth = "";
      const card = head.offsetParent?.getBoundingClientRect();
      const left = (card?.left ?? 0) + head.offsetLeft + x;
      const roomLeft = left - 20;
      const roomRight = innerWidth - left - head.offsetWidth - 20;
      const right = bubble.offsetWidth > roomLeft && roomRight > roomLeft;
      head.toggleAttribute("data-bubble-right", right);
      bubble.style.maxWidth = `${Math.max(80, right ? roomRight : roomLeft)}px`;
    };
    const say = (text, ms = 1600) => {
      if (!bubble) return;
      saidAt = performance.now();
      bubble.textContent = text;
      place();
      bubble.dataset.show = "";
      window.clearTimeout(sayTimer);
      if (ms) sayTimer = window.setTimeout(() => delete bubble.dataset.show, ms);
    };
    const taunt = (ms = 900) => {
      const lines = LEVELS[level - 1]?.taunts ?? [];
      say(lines[Math.floor(Math.random() * lines.length)] ?? "", ms);
    };
    const effect = (className, css, keyframes, ms, delay = 0, card = head.offsetParent) => {
      if (!card) return;
      const el = document.createElement("span");
      el.className = className;
      el.style.cssText = css;
      card.append(el);
      el.animate(keyframes, {
        duration: ms,
        delay,
        easing: "cubic-bezier(0.2, 0.7, 0.3, 1)",
        fill: "backwards",
      }).finished.then(
        () => el.remove(),
        () => el.remove(),
      );
    };
    const centre = (atX, atY = 0) => [
      head.offsetLeft + atX + head.offsetWidth / 2,
      head.offsetTop + atY + head.offsetHeight / 2,
    ];
    const ghost = (atX, atY, opacity, ms) =>
      effect(
        "head-ghost",
        `left:${head.offsetLeft + atX}px;top:${head.offsetTop + atY}px;background-position:${getComputedStyle(head).backgroundPosition}`,
        [{ opacity }, { opacity: 0 }],
        ms,
      );
    const trail = (at, to, atY = 0, toY = 0) => {
      const lean = to < at ? -1 : 1;
      for (let index = 0; index < 3; index += 1) {
        ghost(
          at + (to - at) * index * 0.3,
          atY + (toY - atY) * index * 0.3,
          0.25 + index * 0.15,
          260 + index * 60,
        );
      }
      const [fromX, cy] = centre(at, atY);
      const [toX] = centre(to);
      for (const [index, dy] of [-28, -6, 16, 34].entries()) {
        const width = Math.abs(toX - fromX) * (0.55 + Math.random() * 0.45);
        effect(
          "head-streak",
          `left:${lean < 0 ? toX : toX - width}px;top:${cy + dy}px;width:${width}px;transform-origin:${lean < 0 ? "left" : "right"}`,
          [
            { opacity: 0.9, transform: "scaleX(1)" },
            { opacity: 0, transform: "scaleX(0)" },
          ],
          220 + index * 40,
          index * 15,
        );
      }
      const base = head.offsetTop + atY + head.offsetHeight - 10;
      for (let index = 0; index < 4; index += 1) {
        const size = 10 + Math.random() * 10;
        const cx = head.offsetLeft + at + head.offsetWidth * (0.25 + index * 0.17);
        effect(
          "head-dust",
          `left:${cx - size / 2}px;top:${base - size / 2}px;width:${size}px;height:${size}px`,
          [
            { opacity: 0.3, transform: "translate(0, 0) scale(0.4)" },
            {
              opacity: 0,
              transform: `translate(${-lean * (10 + Math.random() * 26)}px, ${-(6 + Math.random() * 16)}px) scale(1.8)`,
            },
          ],
          560 + Math.random() * 260,
          index * 20,
        );
      }
    };
    const flare = (atX, delay = 0, atY = 0) => {
      const [cx, cy] = centre(atX, atY);
      for (const dy of [-34, -16, 0, 18, 36]) {
        const width = 34 + Math.random() * 34;
        effect(
          "head-streak",
          `left:${cx - width / 2}px;top:${cy + dy}px;width:${width}px`,
          [
            { opacity: 1, transform: "scaleX(0.1)" },
            { opacity: 0, transform: "scaleX(1.6)" },
          ],
          240,
          delay,
        );
      }
    };
    const moveTo = (toX, toY) => {
      x = toX;
      y = toY;
      head.style.translate = `${x}px ${y}px`;
      if (aura) aura.style.translate = `${x}px ${y}px`;
      place();
    };
    const dash = (to, ms = DASH_MS) => {
      const from = x;
      const fromY = y;
      const lean = to < from ? -1 : 1;
      const toY = to ? spotY : 0;
      moveTo(to, toY);
      trail(from, to, fromY, toY);
      head.animate(
        [
          { translate: `${from}px ${fromY}px`, rotate: "0deg", scale: "1 1" },
          {
            translate: `${from}px ${fromY + 4}px`,
            rotate: "0deg",
            scale: "1.12 0.88",
            offset: 0.12,
          },
          {
            translate: `${(from + to) / 2}px ${(fromY + toY) / 2 - 16}px`,
            rotate: `${lean * 14}deg`,
            scale: "1.18 0.9",
            offset: 0.5,
          },
          { translate: `${to}px ${toY + 3}px`, rotate: "0deg", scale: "1.1 0.9", offset: 0.82 },
          { translate: `${to}px ${toY}px`, rotate: "0deg", scale: "1 1" },
        ],
        { duration: ms, easing: "ease-out" },
      );
      if (level !== 3) show(to < from ? 3 : 7);
    };
    const teleport = (to) => {
      const from = x;
      const fromY = y;
      const toY = to ? spotY : 0;
      moveTo(to, toY);
      if (Math.random() < 0.5) trail(from, to, fromY, toY);
      else {
        flare(from, 0, fromY);
        flare(to, TELEPORT_MS * 0.5, toY);
      }
      const zip = [
        { translate: `${from}px ${fromY}px`, scale: "1 1" },
        { translate: `${from}px ${fromY}px`, scale: "0.06 1.3", offset: 0.45 },
        { translate: `${to}px ${toY}px`, scale: "0.06 1.3", offset: 0.55 },
        { translate: `${to}px ${toY}px`, scale: "1 1" },
      ];
      head.animate(zip, { duration: TELEPORT_MS });
      aura?.animate(zip, { duration: TELEPORT_MS });
    };
    let spotY = 0;
    const range = () => {
      const card = head.offsetParent;
      return [
        64 - head.offsetTop,
        (card?.clientHeight ?? 600) - head.offsetTop - head.offsetHeight - 84,
      ];
    };
    const nextSpot = () => {
      const [up, down] = range();
      do spotY = up + Math.random() * (down - up);
      while (Math.abs(spotY - y) < 90);
      const room = head.offsetLeft - 8;
      const gap = head.offsetWidth * 1.2;
      const spots = [-room, -room * 0.66, -room * 0.33, 0].filter(
        (spot) => Math.abs(spot - x) >= gap,
      );
      return spots[Math.floor(Math.random() * spots.length)] ?? (x < -room / 2 ? 0 : -room);
    };
    const wearAura = (kind) => {
      const card = head.offsetParent;
      if (!card) return;
      aura?.remove();
      aura = document.createElement("span");
      aura.className = `head-aura head-aura-${kind}`;
      aura.innerHTML = FLAME_SVG;
      aura.style.left = `${head.offsetLeft + head.offsetWidth / 2 - 80}px`;
      aura.style.top = `${head.offsetTop + head.offsetHeight - 178}px`;
      aura.style.translate = `${x}px ${y}px`;
      card.append(aura);
      aura.animate(
        [
          { opacity: 0, scale: "0.3" },
          { opacity: 1, scale: "1.25", offset: 0.6 },
          { opacity: 1, scale: "1" },
        ],
        { duration: kind === "flame" ? 380 : 900, easing: "ease-out" },
      );
    };
    const dropAura = () => {
      const leaving = aura;
      aura = void 0;
      leaving
        ?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: "forwards" })
        .finished.then(
          () => leaving.remove(),
          () => leaving.remove(),
        );
    };
    const powerUp = () => {
      busy = true;
      show(0);
      mode("charging");
      say("Oh, it's like that?", CHARGE_MS);
      const shake = [];
      for (let index = 0; index < 14; index += 1) {
        shake.push({ translate: `${x + (index % 2 ? 2 : -2)}px ${y + (index % 3) - 1}px` });
      }
      head.animate([...shake, { translate: `${x}px ${y}px` }], { duration: CHARGE_MS });
      const [cx, cy] = centre(x, y);
      for (let index = 0; index < 12; index += 1) {
        effect(
          "head-charge",
          `left:${cx}px;top:${cy}px;rotate:${Math.random() * 360}deg`,
          [
            { opacity: 0, transform: "translateX(110px) scaleX(1)" },
            { opacity: 1, offset: 0.3 },
            { opacity: 0, transform: "translateX(36px) scaleX(0.3)" },
          ],
          300,
          (index / 12) * CHARGE_MS * 0.75,
        );
      }
      levelTimer = window.setTimeout(() => {
        mode("flame");
        wearAura("flame");
        effect(
          "head-ring",
          `left:${cx - 50}px;top:${cy - 50}px`,
          [
            { opacity: 1, transform: "scale(0.4)" },
            { opacity: 0, transform: "scale(2.8)" },
          ],
          520,
        );
        say("Can't touch me.", 1400);
      }, CHARGE_MS);
    };
    let sparks = 0;
    const ultra = () => {
      busy = true;
      show(0);
      mode("ultra");
      wearAura("ultra");
      say("Now I'm not even trying.", 1800);
      sparks = window.setInterval(() => {
        const [cx, cy] = centre(x, y);
        effect(
          "head-spark",
          `left:${cx + (Math.random() - 0.5) * 120}px;top:${cy + 20 + Math.random() * 40}px;height:${6 + Math.random() * 10}px`,
          [
            { opacity: 0, transform: "translateY(0)" },
            { opacity: 1, offset: 0.2 },
            { opacity: 0, transform: `translateY(${-70 - Math.random() * 60}px)` },
          ],
          700 + Math.random() * 400,
        );
      }, 90);
      levelTimer = window.setTimeout(() => {
        window.clearInterval(sparks);
        mode("spent");
        dropAura();
        moveTo(0, 0);
        say("Okay. That was everything I had.", 2400);
      }, ULTRA_MS);
    };
    const sidestep = (px, py) => {
      const card = head.offsetParent?.getBoundingClientRect();
      if (!card) return;
      const [hx, hy] = centre(x, y);
      const dx = card.left + hx - px;
      const dy = card.top + hy - py;
      const reach = head.offsetWidth * 0.62;
      const distance = Math.hypot(dx, dy);
      if (distance >= reach) return;
      const angle = distance < 1 ? Math.random() * Math.PI * 2 : Math.atan2(dy, dx);
      const push = reach + 10 - distance;
      const nx = Math.min(
        card.width - head.offsetLeft - head.offsetWidth,
        Math.max(-head.offsetLeft, x + Math.cos(angle) * push),
      );
      const [up, down] = range();
      const ny = Math.min(down, Math.max(up, y + Math.sin(angle) * push));
      const [fromX, fromY] = [x, y];
      const now = performance.now();
      if (Math.hypot(nx - x - Math.cos(angle) * push, ny - y - Math.sin(angle) * push) > 4) {
        flare(x, 0, y);
        const to = nextSpot();
        moveTo(to, spotY);
        flare(x, 60, y);
      } else moveTo(nx, ny);
      if (now - dodgedAt > 60) {
        for (const [index, along] of [0, 0.4, 0.75].entries()) {
          ghost(
            fromX + (x - fromX) * along,
            fromY + (y - fromY) * along,
            0.55 - index * 0.13,
            800 - index * 120,
          );
        }
      }
      dodgedAt = now;
      if (now - saidAt > 2600 && Math.random() < 0.3) taunt(1e3);
    };
    const wander = () => {
      window.clearTimeout(homeTimer);
      homeTimer = window.setTimeout(() => {
        if (level === 1 && x) {
          dash(0, 600);
          say("Scared?", 2200);
        } else if (level === 2 && head.dataset.mode === "flame" && x) teleport(0);
      }, 6e3);
    };
    const dodge = (event) => {
      if (!level || event.button > 0) return;
      onTouch();
      const state = head.dataset.mode;
      delete head.dataset.dare;
      if (level === 1 && dodges < 3) {
        dodgedAt = performance.now();
        dash(nextSpot());
        say(LEVELS[0]?.taunts[dodges] ?? "");
        dodges += 1;
        wander();
      } else if (level === 2 && !state) {
        dodgedAt = performance.now();
        powerUp();
      } else if (level === 2 && state === "flame" && dodges < 4) {
        dodgedAt = performance.now();
        teleport(nextSpot());
        if (Math.random() < 0.6) taunt();
        dodges += 1;
        wander();
      } else if (level === 3 && !state) {
        dodgedAt = performance.now();
        ultra();
        sidestep(event.clientX, event.clientY);
      } else if (level === 3 && state === "ultra") {
        sidestep(event.clientX, event.clientY);
      }
    };
    let audio;
    const sound = (delay, length, peak) => {
      if (!audio) {
        audio = new AudioContext();
        live.keepAwake(audio);
      }
      if (audio.state !== "running") audio.resume().catch(() => {});
      const start = audio.currentTime + delay;
      const end = start + length;
      const volume = audio.createGain();
      volume.gain.setValueAtTime(0, start);
      volume.gain.linearRampToValueAtTime(peak, start + Math.min(0.03, length / 4));
      volume.gain.setValueAtTime(peak, Math.max(start, end - 0.15));
      volume.gain.linearRampToValueAtTime(0, end);
      volume.connect(audio.destination);
      return { context: audio, start, end, volume };
    };
    const tone = (type, from, to, delay, length, peak) => {
      const { context, start, end, volume } = sound(delay, length, peak);
      const osc = context.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(from, start);
      osc.frequency.exponentialRampToValueAtTime(to, end);
      osc.connect(volume);
      osc.start(start);
      osc.stop(end);
    };
    const zap = (delay, length) => {
      const { context, start, end, volume } = sound(delay, length, 0.05);
      const filter = context.createBiquadFilter();
      filter.frequency.value = 2400;
      filter.connect(volume);
      const wobble = context.createOscillator();
      const depth = context.createGain();
      wobble.frequency.value = 28;
      depth.gain.value = 60;
      wobble.connect(depth);
      for (const detune of [-12, 12]) {
        const saw = context.createOscillator();
        saw.type = "sawtooth";
        saw.detune.value = detune;
        saw.frequency.setValueAtTime(1400, start);
        saw.frequency.exponentialRampToValueAtTime(220, end);
        depth.connect(saw.frequency);
        saw.connect(filter);
        saw.start(start);
        saw.stop(end);
      }
      wobble.start(start);
      wobble.stop(end);
    };
    const rageTimers = [];
    let rageFrame = 0;
    const later = (ms, run) => rageTimers.push(window.setTimeout(run, ms));
    const overlay = (className, css, keyframes, ms, delay = 0) =>
      effect(`head-fx ${className}`, css, keyframes, ms, delay, document.body);
    const koi = (kind, detail) => window.dispatchEvent(new CustomEvent(`koi:${kind}`, { detail }));
    const eyesAt = () => {
      const box = head.getBoundingClientRect();
      const [lx, ly, rx, ry] = FRAME_EYES[frame] ?? FRAME_EYES[0];
      return [
        [box.left + (lx / 96) * box.width, box.top + (ly / 104) * box.height],
        [box.left + (rx / 96) * box.width, box.top + (ry / 104) * box.height],
      ];
    };
    const rage = (then = coolDown) => {
      lasered = true;
      rageTimers.length = 0;
      feel("rage", ANNOYED, RAGE_MS, then);
      koi("panic", 1.2);
      const main = document.querySelector(".scene");
      const [[ex, ey]] = eyesAt();
      overlay(
        "head-vignette",
        `--x:${ex + 12}px;--y:${ey}px`,
        [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }],
        CHARGE + FIRE + 1400,
      );
      head.animate(
        [
          { scale: 1, rotate: "0deg" },
          { rotate: "-2deg", offset: 0.1 },
          { rotate: "2deg", offset: 0.16 },
          { rotate: "-2deg", offset: 0.22 },
          { scale: 1.14, rotate: "0deg", offset: CHARGE / (CHARGE + FIRE) },
          { scale: 1.14, offset: 0.97 },
          { scale: 1 },
        ],
        { duration: CHARGE + FIRE, easing: "ease-out" },
      );
      tone("sine", 110, 640, 0, CHARGE / 1e3, 0.035);
      later(CHARGE - 120, () => {
        for (const [fx, fy] of eyesAt())
          overlay(
            "head-flare",
            `left:${fx}px;top:${fy}px`,
            [
              { opacity: 0, transform: "scaleX(0)" },
              { opacity: 1, transform: "scaleX(1)", offset: 0.3 },
              { opacity: 0, transform: "scaleX(1.4)" },
            ],
            420,
          );
      });
      later(CHARGE, () => {
        zap(0, FIRE / 1e3);
        koi("panic", 2.5);
        main?.animate(
          Array.from({ length: 12 }, (_, i) => ({
            translate:
              i % 11
                ? `${Math.round(Math.random() * 4 - 2)}px ${Math.round(Math.random() * 3 - 1.5)}px`
                : "0 0",
          })),
          { duration: FIRE },
        );
        const table = document.querySelector(".scene .env")?.getBoundingClientRect();
        const [[sx, sy]] = eyesAt();
        const onScreen2 = table && table.bottom > 60 && table.top < innerHeight - 60;
        const top = onScreen2 ? Math.max(table.top + 14, 20) : sy + 40;
        const bottom = onScreen2 ? Math.min(table.bottom - 14, innerHeight - 20) : sy + 200;
        const left = onScreen2 ? table.left + table.width * 0.12 : sx - 230;
        const width = onScreen2 ? Math.min(table.width * 0.6, 520) : 140;
        const path = (t) => [
          left + width * (t + 0.35 * Math.sin(t * Math.PI * 2)),
          top + (bottom - top) * t,
        ];
        const rows = [...document.querySelectorAll(".scene .to, .scene .pm")];
        const hit = /* @__PURE__ */ new Set();
        const beams = eyesAt().map(() => {
          const beam = document.createElement("span");
          beam.className = "head-fx head-laser";
          document.body.append(beam);
          return beam;
        });
        const spark = document.createElement("span");
        spark.className = "head-fx head-hit";
        document.body.append(spark);
        const trail2 = [];
        const started = performance.now();
        let scorchedAt = 0;
        const frame2 = (now) => {
          const t = Math.min(1, (now - started) / FIRE);
          const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
          const [tx, ty] = path(eased);
          const reach = Math.min(1, (now - started) / 140);
          eyesAt().forEach(([bx, by], i) => {
            const dx = tx + (i ? 10 : -10) - bx;
            const dy = ty - by;
            beams[i].style.width = `${Math.hypot(dx, dy) * reach}px`;
            beams[i].style.transform =
              `translate(${bx}px, ${by}px) rotate(${Math.atan2(dy, dx)}rad) scaleY(${0.7 + Math.random() * 0.7})`;
          });
          spark.style.transform = `translate(${tx}px, ${ty}px) scale(${reach * (0.8 + Math.random() * 0.5)})`;
          if (reach === 1 && now - scorchedAt > 34) {
            scorchedAt = now;
            trail2.push([tx + scrollX, ty + scrollY]);
            if (trail2.length % 6 === 1) koi("scare", { x: tx, y: ty });
            overlay(
              "head-scorch",
              `left:${tx + scrollX}px;top:${ty + scrollY}px;rotate:${Math.random() * 60 - 30}deg`,
              [
                { opacity: 0 },
                { opacity: 0.7, offset: 0.05 },
                { opacity: 0.5, offset: 0.6 },
                { opacity: 0 },
              ],
              FIRE + 2200 - (now - started),
            );
          }
          for (const row of rows) {
            const box = row.getBoundingClientRect();
            if (hit.has(row) || ty < box.top || ty > box.bottom) continue;
            hit.add(row);
            row.animate(
              [
                {
                  opacity: 0.35,
                  translate: "-5px 0",
                  filter:
                    "drop-shadow(3px 0 rgba(255, 40, 30, 0.6)) drop-shadow(-3px 0 rgba(0, 200, 255, 0.6))",
                },
                { translate: "4px 0", offset: 0.2 },
                { opacity: 0.7, translate: "-2px 0", offset: 0.45 },
                { opacity: 1, translate: "0 0", filter: "none" },
              ],
              { duration: 520, easing: "ease-out" },
            );
          }
          if (t < 1) {
            rageFrame = requestAnimationFrame(frame2);
            return;
          }
          for (const el of [...beams, spark])
            el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120 }).finished.then(
              () => el.remove(),
              () => el.remove(),
            );
          land(tx, ty, trail2);
        };
        rageFrame = requestAnimationFrame(frame2);
      });
    };
    const land = (tx, ty, trail2) => {
      tone("sine", 130, 38, 0, 0.45, 0.12);
      koi("panic", 3);
      koi("scare", { x: tx, y: ty });
      if (!reducedMotion.matches)
        overlay(
          "head-flash head-invert",
          "",
          [{ opacity: 1 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }],
          90,
        );
      overlay("head-flash", "", [{ opacity: 0.5 }, { opacity: 0 }], 260, 80);
      for (const [size, delay] of [
        [1, 0],
        [1.8, 60],
      ])
        overlay(
          "head-impact",
          `left:${tx}px;top:${ty}px`,
          [
            { opacity: 1, transform: "scale(0.3)" },
            { opacity: 0, transform: `scale(${2.6 * size})` },
          ],
          480,
          delay,
        );
      (reducedMotion.matches ? null : document.querySelector(".scene"))?.animate(
        [
          {
            translate: "-6px 3px",
            filter:
              "drop-shadow(5px 0 rgba(255, 40, 30, 0.5)) drop-shadow(-5px 0 rgba(0, 200, 255, 0.5))",
          },
          { translate: "5px -3px", offset: 0.2 },
          { translate: "-3px 2px", offset: 0.45 },
          { translate: "1px 0", offset: 0.7 },
          { translate: "0 0", filter: "none" },
        ],
        { duration: 460, easing: "ease-out" },
      );
      trail2.forEach(([px, py], i) => {
        if (i % 3) return;
        overlay(
          "head-smoke",
          `left:${px}px;top:${py}px`,
          [
            { opacity: 0, transform: "translate(0, 0) scale(0.6)" },
            { opacity: 0.5, offset: 0.2 },
            { opacity: 0, transform: `translate(${Math.random() * 16 - 8}px, -48px) scale(2.4)` },
          ],
          1600,
          200 + i * 12,
        );
      });
    };
    let over = false;
    const caught = () => {
      onTouch();
      const was = level;
      level = was === 3 ? 0 : was + 1;
      over = was === 3;
      dodges = 0;
      window.clearTimeout(homeTimer);
      mode();
      dropAura();
      say(LEVELS[was - 1]?.caught ?? "", 2200);
      const home = () => {
        settle();
        if (x || y) dash(0, 700);
        if (level) levelTimer = window.setTimeout(() => invite(0), 1100);
        else window.setTimeout(onWin, 900);
      };
      if (was === 3) feel("wince", WINCE, 900, () => rage(() => feel("sigh", SIGH, SIGH_MS, home)));
      else feel("wince", WINCE, 900, home);
    };
    const poke = (event) => {
      if (over) return;
      const state = head.dataset.mode;
      if (state === "charging" || state === "ultra" || performance.now() - dodgedAt < 700) return;
      const keyboard = event.detail === 0;
      if (level && (keyboard || (head.dataset.dare === void 0 && (dodges > 0 || state))))
        return caught();
      if (level) return;
      const mood = head.dataset.mood;
      if (mood === "annoyed" || mood === "rage" || mood === "sigh") return;
      const now = performance.now();
      clicks = [...clicks.filter((at) => now - at < CLICK_WINDOW_MS), now];
      if (clicks.length >= ANNOY_AFTER_CLICKS) {
        clicks = [];
        if (!reducedMotion.matches && (!lasered || Math.random() < RAGE_CHANCE)) rage();
        else {
          feel("annoyed", ANNOYED, ANNOYED_MS, coolDown);
          koi("panic", 0.8);
        }
      } else if (clicks.length >= TEARY_AFTER_CLICKS) {
        feel("teary", TEARY, TEARY_MS, settle);
      } else {
        feel("wince", WINCE, WINCE_MS, settle);
      }
    };
    const invite = (delay = 900) => {
      if (signal.aborted || !level) return;
      if (document.documentElement.dataset.intro)
        return void window.setTimeout(() => invite(delay), 300);
      const showInvite = () => {
        if (signal.aborted || !level) return;
        head.dataset.dare = "";
        say(LEVELS[level - 1]?.invite ?? "", 0);
      };
      if (!delay) return showInvite();
      levelTimer = window.setTimeout(showInvite, delay);
    };
    document.addEventListener(
      "pointermove",
      (event) => {
        if (still || event.pointerType !== "mouse" || reducedMotion.matches) return;
        const state = head.dataset.mode;
        if (state === "ultra") return sidestep(event.clientX, event.clientY);
        if (state === "flame" && dodges < 4) {
          const rect = head.getBoundingClientRect();
          const near = Math.hypot(
            event.clientX - (rect.left + rect.width / 2),
            event.clientY - (rect.top + rect.height / 2),
          );
          if (near < rect.width * 0.75 && performance.now() - dodgedAt > 220) {
            dodgedAt = performance.now();
            teleport(nextSpot());
            if (Math.random() < 0.6) taunt();
            dodges += 1;
            wander();
          }
          return;
        }
        if (busy) return;
        lastMove = performance.now();
        lookAt(event.clientX, event.clientY);
      },
      { passive: true, signal },
    );
    let settleTimer = 0;
    const glance = (next, ms) => {
      if (still || busy || reducedMotion.matches) return;
      lastMove = performance.now();
      next();
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => !busy && show(0), ms);
    };
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (event.pointerType === "mouse" || head.contains(event.target)) return;
        glance(() => lookAt(event.clientX, event.clientY), 1400);
      },
      { passive: true, signal },
    );
    let lastY = window.scrollY;
    let onScreen = false;
    const seen = new IntersectionObserver(([entry]) => (onScreen = Boolean(entry?.isIntersecting)));
    seen.observe(head);
    window.addEventListener(
      "scroll",
      () => {
        const y2 = window.scrollY;
        const delta = y2 - lastY;
        lastY = y2;
        if (!onScreen || Math.abs(delta) < 4 || matchMedia("(hover: hover)").matches) return;
        glance(() => show(delta > 0 ? 5 : 1), 500);
      },
      { passive: true, signal },
    );
    head.addEventListener("click", poke, { signal });
    head.addEventListener("pointerdown", dodge, { signal });
    document.addEventListener(
      "click",
      (event) => {
        const mood = head.dataset.mood;
        const played = event.target instanceof Element && event.target.closest("[data-play]");
        if (played && mood !== "annoyed" && mood !== "rage" && mood !== "sigh")
          feel("shocked", SHOCKED, SHOCKED_MS, settle);
      },
      { signal },
    );
    signal.addEventListener("abort", () => {
      window.clearTimeout(idleTimer);
      window.clearTimeout(moodTimer);
      window.clearTimeout(settleTimer);
      window.clearTimeout(sayTimer);
      window.clearTimeout(homeTimer);
      window.clearTimeout(levelTimer);
      window.clearInterval(sparks);
      seen.disconnect();
      for (const timer of rageTimers) window.clearTimeout(timer);
      cancelAnimationFrame(rageFrame);
      for (const el of document.querySelectorAll(".head-fx")) el.remove();
      void audio?.close();
    });
    const sheet = new Image();
    sheet.src = HEADURL;
    void sheet.decode().then(() => {
      if (signal.aborted) return;
      head.dataset.ready = "true";
      idle();
    });
    return {
      begin() {
        level ||= 1;
        over = false;
        dodges = 0;
        settle();
        if (level === 1) {
          dodgedAt = performance.now();
          dash(nextSpot());
          say("Missed me.");
          dodges = 1;
          wander();
        } else invite(0);
      },
      // Walk away mid-game: everything stops and he goes home.
      leave() {
        for (const timer of [moodTimer, homeTimer, levelTimer, sayTimer, ...rageTimers])
          window.clearTimeout(timer);
        window.clearInterval(sparks);
        cancelAnimationFrame(rageFrame);
        for (const el of document.querySelectorAll(".head-fx")) el.remove();
        delete head.dataset.dare;
        if (bubble) delete bubble.dataset.show;
        mode();
        dropAura();
        settle();
        dodges = 0;
        if (x || y) dash(0, 420);
      },
      state: () => ({ level, dodges, mode: head.dataset.mode, mood: head.dataset.mood }),
    };
  }
  return __toCommonJS(game_head_exports);
})();
