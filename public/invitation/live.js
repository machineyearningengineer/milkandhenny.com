/* What joins an invitation to the site: the song, the reply, the +1, the present and the way out.
   Every invitation talks to the server through this, so the five of them can stay completely different. */
const live = (() => {
  const config = JSON.parse(document.getElementById("invitation").textContent);

  const managePath = config.path + "?manage=1";
  /* A small box over any of the five. The page underneath listens for taps and keys anywhere, and none of these are for it. */
  function box(label, html) {
    const dialog = document.createElement("dialog");
    if (!dialog.showModal) return null;
    dialog.setAttribute("aria-label", label);
    dialog.style.cssText =
      "position:fixed;inset:0;margin:auto;width:min(340px,calc(100vw - 40px));height:fit-content;padding:0;border:0;outline:0;background:none;z-index:999";
    const inside = document.createElement("div");
    inside.attachShadow({
      mode: "open",
    }).innerHTML = `<style>:host{display:block;box-sizing:border-box;padding:26px 24px 24px;border-radius:14px;background:#120d0a;color:#fff;font:17px/1.45 GeistMonoX,ui-monospace,monospace;text-align:left}p{margin:0 0 20px}button{display:block;box-sizing:border-box;width:100%;min-height:50px;margin:10px 0 0;border:1px solid #fff;border-radius:25px;background:none;color:#fff;font:inherit;cursor:pointer}button:first-of-type{background:#fff;color:#120d0a}label{display:block;margin:0 0 8px}input{display:block;box-sizing:border-box;width:100%;height:50px;margin:0;padding:0 12px;border:1px solid #fff;border-radius:4px;background:none;color:#fff;font:inherit;font-size:16px}.said{min-height:1.45em;margin:8px 0 4px;font-size:15px}:is(button,input):focus-visible{outline:2px solid #e8b64c;outline-offset:3px}</style>${html}`;
    for (const type of ["pointerdown", "pointerup", "touchstart", "touchend", "click", "keydown"])
      dialog.addEventListener(type, (event) => event.stopPropagation());
    dialog.addEventListener("close", () => dialog.remove());
    dialog.append(inside);
    document.body.append(dialog);
    dialog.showModal();
    return { dialog, find: (selector) => [...inside.shadowRoot.querySelectorAll(selector)] };
  }

  /* A phone set to reduce motion gets the dancing held almost still, which looks broken to anyone who has
     forgotten the setting. So it asks first. A yes lasts until they close the tab, and starts the page again. */
  const REDUCED = "(prefers-reduced-motion:reduce)";
  function askToDance() {
    const asked = box(
      "Your phone has motion turned down",
      "<p>Your phone has motion turned down. This one's got a lot of dancing in it.</p><button>Let it dance</button><button>Keep it still</button>",
    );
    if (!asked) return;
    const [dance, still] = asked.find("button");
    const choose = (choice) => {
      try {
        sessionStorage.setItem("mh-motion", choice);
        if (choice === "dance") return location.reload();
      } catch {}
      asked.dialog.close();
    };
    dance.onclick = () => choose("dance");
    still.onclick = () => choose("still");
  }
  if (matchMedia(REDUCED).matches) {
    let choice = null;
    try {
      choice = sessionStorage.getItem("mh-motion");
    } catch {}
    if (choice === "dance") {
      const real = window.matchMedia.bind(window);
      window.matchMedia = (query) =>
        real(query.includes("prefers-reduced-motion") ? "not all" : query);
      for (const sheet of document.styleSheets)
        for (let i = sheet.cssRules.length - 1; i >= 0; i--)
          if (sheet.cssRules[i].conditionText?.includes("prefers-reduced-motion"))
            sheet.deleteRule(i);
    } else if (choice !== "still") askToDance();
  }

  async function post(path, body) {
    let response;
    try {
      response = await fetch(path === "manage" ? config.path : `/api/invitation/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error("No signal. Try that again.");
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "That didn't go through. Try again.");
      error.field = data.field;
      throw error;
    }
    return data;
  }

  /* Fetched once, straight away, so it's there by the first tap. Decoding uses the bytes up, hence the copy. */
  const bytes = fetch("/audio/shiny-shokoto-v1.mp3").then((response) => {
    if (!response.ok) throw new Error("The song didn't load");
    return response.arrayBuffer();
  });
  bytes.catch(() => {});

  const four = (value) => Math.round(value * 1e4) / 1e4;
  /* Points run from 0 to 1 across the pad, whichever invitation they came from.
     A very long scrawl is thinned out, not cut short. */
  function tidy(signature) {
    if (signature.typed) return { typed: signature.typed.trim().slice(0, 40) };
    const strokes = signature.strokes.filter((stroke) => stroke.length).slice(0, 120);
    const every = Math.ceil(strokes.reduce((sum, stroke) => sum + stroke.length, 0) / 5000) || 1;
    return {
      aspect: four(signature.aspect),
      strokes: strokes.map((stroke) =>
        stroke
          .filter((_, i) => i % every === 0 || i === stroke.length - 1)
          .map(([x, y]) => [four(x), four(y)]),
      ),
    };
  }

  /* They pressed play, so an iPhone on silent still plays it, and whatever else was playing stops. */
  try {
    if (navigator.audioSession) navigator.audioSession.type = "playback";
  } catch {}

  const waiting = new WeakSet();
  const managed = config.managed;
  let answer =
    managed && !managed.entry.ticket ? { waiting: true, whatsapp: config.guest.whatsapp } : null;
  if (answer) document.documentElement.classList.add("on-hold");
  let bringing = new URLSearchParams(location.search).get("bring") === "1";
  let group = null,
    links = null;
  const next = document.createElement("span");
  next.setAttribute("role", "status");
  /* The clip and the present are for people coming back from their email, not for the moment they answer. */
  const style = document.createElement("style");
  style.textContent = ".links :is(.after,.lk){display:contents!important}.on-hold :is(.after,.lk){display:none!important}";
  /* Only the homepage offers a way past: anyone sent the link came for the party. */
  if (!config.site)
    style.textContent += '.skip.mono,.site,#skip,#site,[data-go="site"]{display:none!important}';
  style.textContent +=
    ".wa{display:flex;align-items:center;justify-content:center;text-decoration:none;white-space:nowrap;pointer-events:auto}" +
    ".links{display:flex;flex-wrap:wrap;gap:0 22px;font-size:15px;pointer-events:auto}.links>*{white-space:nowrap}.links [hidden]{display:none!important}" +
    ".links>a{min-height:44px;display:flex;align-items:center;color:inherit;text-decoration:underline;text-underline-offset:4px;text-decoration-thickness:1px}.links>span{min-height:44px;display:flex;align-items:center;flex-wrap:wrap;white-space:normal}" +
    ".links button{display:block;text-transform:inherit;width:auto!important;height:auto!important;min-width:0;min-height:44px!important;margin:0!important;padding:0!important;border:0;background:none;color:inherit;font:inherit!important;letter-spacing:inherit!important;cursor:pointer;text-decoration:underline;text-underline-offset:4px;text-decoration-thickness:1px}";
  document.head.append(style);

  function editor() {
    const guest = managed?.entry;
    // Someone still waiting can correct their own address without an inbox round trip.
    const check = !guest && answer?.check?.fix ? answer.check : null;
    const open = box(
      guest ? "Manage my RSVP" : "Fix my RSVP",
      `
      <style>
        h2:focus{outline:none}h2{font:inherit;font-weight:700;font-size:21px;line-height:1.15;letter-spacing:-.05em;margin:0 40px 18px 0}
        #close{position:absolute;top:12px;right:10px;width:44px;height:44px;min-height:0;margin:0;border:0;background:none;color:inherit;font-size:28px;line-height:1}form{position:relative;margin:-26px -24px -24px;padding:26px 24px 20px}
        #save{background:#fff;color:#120d0a;font-weight:700;margin-top:18px}.row{display:flex;justify-content:space-between;margin:18px 0 6px;font-size:14px}.hint{color:#e0d4c9}canvas{display:block;cursor:crosshair}canvas:focus-visible{outline:2px solid #e8b64c;outline-offset:3px}.foot{margin:14px 0 0;font-size:14px;color:#e0d4c9}label,summary,a,.help{font-size:14px}
        label{margin:10px 0 4px}input,select{height:44px}a{color:inherit;display:inline-flex;align-items:center;min-height:44px}
        select{display:block;width:100%;font:inherit;color:inherit;background:#120d0a}
        summary{cursor:pointer;padding:12px 0;text-decoration:underline;text-underline-offset:4px}
        canvas{width:100%;height:auto;background:#fff7eb;border-radius:8px;touch-action:none}
        button.minor{font:inherit;font-size:14px;background:none;color:inherit;border:0;text-decoration:underline;margin:0;min-height:44px}
        .help{margin:8px 0;color:#e0d4c9}.said:empty{display:none}button:disabled{opacity:.5}
      </style>
      <form>
      <button type="button" id="close" aria-label="Close">×</button>
      <h2 tabindex="-1" autofocus>${guest ? "My RSVP" : "What needs fixing?"}</h2>
      ${
        guest
          ? `<div id="links"></div><label for="name">Full name</label><input id="name" required maxlength="120" autocomplete="name">
      <label for="phone">Phone (optional)</label><input id="phone" type="tel" autocomplete="tel">
      <label for="instagram">Instagram (optional)</label><input id="instagram" autocapitalize="none">
      <label for="address">RSVP email</label><select id="address"></select>
      <details><summary>Verify another email</summary>
      <p class="help">Only add your own address. It will also let you sign in to your Milk &amp; Henny account. Save other changes first.</p>
      <label for="newemail">New email</label><input id="newemail" type="text" inputmode="email" autocomplete="off">
      <button id="verify" type="button">Send verification link</button><p class="help" role="status" id="sent"></p><a href="/access?returnTo=${encodeURIComponent(managePath)}">Verify your current email again</a></details>`
          : check
            ? `<label for="address">Your email</label><input id="address" type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false">`
            : ""
      }
      <div class="row"><span id="sign">Signature</span><span class="hint">Tap to change it</span></div>
      <canvas width="840" height="336" tabindex="0" role="textbox" aria-labelledby="sign" aria-description="Draw your signature, or type it"></canvas>
      <p class="said" role="alert"></p>
      <button id="save">Save changes</button>
      ${guest ? `<details><summary>Withdraw RSVP</summary><p class="help">${guest.ticket ? "Your ticket will stop working and your spot will be released." : "You’ll lose your place in the queue."} This can’t be undone.</p><button type="button" id="withdraw">Yes, withdraw my RSVP</button></details>` : `<p class="foot">${check ? "Name or number" : "Name or email"} wrong? <a href="${managePath}">Change it here</a></p>`}
      </form>`,
    );
    if (!open) return;
    live.editing = true;
    let leaving = false;
    manageLink.style.visibility = "hidden";
    open.dialog.addEventListener("close", () => {
      // They came from their own page to change something, so that's where closing it goes.
      if (guest && !leaving) location.replace(manageLink.href);
      live.editing = false;
      manageLink.style.visibility = "";
    });
    const one = (selector) => open.find(selector)[0];
    const form = one("form"),
      problem = one(".said"),
      pad = one("canvas");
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
    /* What they signed with last time, until they touch it. */
    function show(signature) {
      ctx.clearRect(0, 0, 840, 336);
      if (signature?.typed) {
        ctx.font = "italic 130px LoraX,Georgia,serif";
        ctx.fillText(signature.typed, 420, 176, 760);
      } else if (signature?.strokes) {
        const aspect = signature.aspect || 2.5,
          w = Math.min(840, 336 * aspect),
          h = w / aspect;
        for (const stroke of signature.strokes) {
          ctx.beginPath();
          for (const [x, y] of stroke)
            ctx.lineTo((840 - w) / 2 + x * w, (336 - h) / 2 + y * h);
          ctx.stroke();
        }
      }
    }
    show(guest ? config.guest?.signature : answer?.signature);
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
    one("#close").onclick = () => open.dialog.close();
    let busy = false;
    async function submit(data, path = "manage") {
      if (busy) return;
      busy = true;
      problem.textContent = "";
      for (const b of form.querySelectorAll("button")) b.disabled = true;
      try {
        return await post(path, data);
      } catch (e) {
        problem.textContent = e.message;
        problem.scrollIntoView({ block: "nearest" });
      } finally {
        busy = false;
        for (const b of form.querySelectorAll("button")) b.disabled = false;
      }
    }
    open.dialog.addEventListener("cancel", (e) => {
      if (busy) e.preventDefault();
    });
    if (check) one("#address").value = check.email;
    if (guest) {
      for (const field of ["name", "phone", "instagram"])
        one("#" + field).value = guest[field] || "";
      for (const email of managed.emails)
        one("#address").add(new Option(email, email, false, email === guest.email));
      if (managed.emails.length === 1) {
        const address = one("#address");
        address.disabled = true;
        address.style.cssText = "appearance:none;opacity:1;color:inherit;border:0;height:26px";
      }
      for (const other of managed.other) {
        const link = document.createElement("a");
        link.href = "?manage=1&edit=1&entry=" + other.id;
        link.textContent = "Switch to " + other.name;
        one("#links").append(link);
      }
      one("#verify").onclick = async () => {
        const email = one("#newemail").value.trim();
        if (await submit({ action: "verify", email }))
          one("#sent").textContent =
            "Open the link in your new inbox, then select that address and save.";
      };
      one("#newemail").onkeydown = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          one("#verify").click();
        }
      };
      one("#withdraw").onclick = async () => {
        if (await submit({ action: "withdraw", id: guest.id, previousEmail: guest.email })) {
          leaving = true;
          open.dialog.close();
          location.replace(config.path + "?withdrawn=1");
        }
      };
    }
    form.onsubmit = async (e) => {
      e.preventDefault();
      const signature = typed.trim()
        ? { typed: typed.trim() }
        : strokes.length
          ? tidy({ aspect: 2.5, strokes })
          : undefined;
      if (!guest) {
        const email = check && one("#address").value.trim();
        const moved = check && email !== check.email;
        if (check && !moved && !signature) {
          problem.textContent = "Change your email or signature first.";
          return;
        }
        if (moved) {
          const fixed = await submit({ fix: check.fix, email }, "fix-email");
          if (!fixed) return;
          check.email = fixed.email;
          check.fix = fixed.fix;
          answer.emailed = fixed.emailed;
          one("#address").value = fixed.email;
        }
        if (signature || !moved) {
          const result = await submit({ action: "redo", fix: check?.fix || answer.redo, signature });
          if (!result) return;
          answer.signature = result.signature;
          live.redraw(result.signature);
        }
        if (!moved) return open.dialog.close();
        form.innerHTML = `<p role="status" tabindex="-1">Fixed. ${answer.emailed ? "I've emailed you again." : "Your email's running late, but I've got you down."}</p><button type="button">Close</button>`;
        form.querySelector("button").onclick = () => open.dialog.close();
        form.querySelector("p").focus();
        return;
      }
      const data = {
        action: "save",
        id: guest.id,
        previousEmail: guest.email,
        email: one("#address").value,
        name: one("#name").value,
        phone: one("#phone").value,
        instagram: one("#instagram").value,
        signature,
      };
      if (await submit(data)) {
        history.replaceState(null, "", managePath + "&entry=" + guest.id + "#saved");
        location.reload();
      }
    };
  }

  const manageLink = document.createElement("a");
  manageLink.href = managed ? managePath + "&entry=" + managed.entry.id : managePath;
  manageLink.textContent = config.guest ? "My RSVP" : "Already RSVP’d?";
  manageLink.style.cssText =
    "position:fixed;z-index:48;left:50%;transform:translateX(-50%);top:calc(48px + env(safe-area-inset-top));display:flex;align-items:center;min-height:44px;padding:0 13px;white-space:nowrap;border-radius:24px;background:#160f0de0;color:#fff;font:13px GeistMonoX,monospace;letter-spacing:-.035em;text-decoration:underline;text-underline-offset:3px";
  manageLink.addEventListener("click", (e) => {
    e.stopPropagation();
    if (answer?.check?.fix || answer?.redo) {
      e.preventDefault();
      editor();
    }
  });
  const flatHeader = () => {
    if (manageLink.dataset.flat) return;
    manageLink.dataset.flat = "true";
    const light = ["cloth", "player"].includes(config.design);
    manageLink.style.cssText +=
      ";top:calc(40px + env(safe-area-inset-top));background:transparent;color:" +
      (light ? "#17120c" : "#fff") +
      ";font-weight:600";
    if (light) {
      manageLink.style.left = config.design === "cloth" ? "24px" : "20px";
      manageLink.style.transform = "none";
      manageLink.style.padding = "0";
    }
  };
  document.body.append(manageLink);
  if (!config.guest) {
    const hide = (e) => {
      if (e.composedPath().includes(manageLink) || e.target.closest?.("dialog")) return;
      if (!answer) manageLink.remove();
      document.removeEventListener("pointerdown", hide, true);
    };
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("focusin", (e) => {
      if (!answer && e.target.matches("input,textarea")) manageLink.remove();
    });
  }
  const editing = new URLSearchParams(location.search).has("edit");
  if (managed && editing)
    setTimeout(() => {
      const existing = document.querySelector("dialog[open]");
      if (existing) existing.addEventListener("close", editor, { once: true });
      else editor();
    }, 0);
  if (new URLSearchParams(location.search).has("withdrawn")) {
    const notice = box(
      "RSVP withdrawn",
      "<p>Your RSVP has been withdrawn.</p><button>Close</button>",
    );
    if (notice) notice.find("button")[0].onclick = () => notice.dialog.close();
    history.replaceState(null, "", location.pathname);
  }

  return {
    guest: config.guest || null,
    presents: false, // the ticket email asks, at /present
    site: !!config.site,
    song: () => bytes.then((buffer) => buffer.slice(0)),

    /* A phone only lets sound start as a finger lifts, and a call or an alarm can stop it.
       So every tap puts it right, as long as it's `wanted`. */
    keepAwake(ctx, wanted = () => true) {
      // Back from the email, nobody has tapped yet. Some browsers would play anyway; wait to be asked.
      if (navigator.userActivation && !navigator.userActivation.hasBeenActive) {
        ctx.resume = () => Promise.resolve();
        void ctx.suspend();
      }
      const again = () => {
        delete ctx.resume;
        if (ctx.state !== "running" && ctx.state !== "closed" && wanted())
          ctx.resume().catch(() => {});
      };
      for (const tap of ["pointerup", "touchend", "click", "keydown"])
        addEventListener(tap, again, { capture: true, passive: true });
    },

    /* Runs one request from one button. Taps while it's out do nothing; what goes wrong is handed to `failed`. */
    async send(button, request, failed) {
      if (waiting.has(button)) return null;
      waiting.add(button);
      button.setAttribute("aria-busy", "true");
      const label = button.querySelector("span") || button;
      const said = label.textContent;
      label.textContent = said === said.toUpperCase() ? "ONE SEC" : "One sec";
      try {
        return await request();
      } catch (error) {
        failed(error);
        return null;
      } finally {
        label.textContent = said;
        button.removeAttribute("aria-busy");
        waiting.delete(button);
      }
    },

    /* The last tick. Forget it and the button says it for you; press that and it ticks itself. */
    wished(box, button, say) {
      if (button.dataset.wish === "thanks") return false;
      if (box.checked) return true;
      const label = button.querySelector("span") || button;
      const put = (text) => {
        if (usual === usual.toUpperCase()) text = text.toUpperCase();
        if (usual === usual.toLowerCase()) text = text.toLowerCase();
        label.textContent = text;
      };
      const usual = (button.dataset.usual ??= label.textContent);
      const settle = () => {
        label.textContent = usual;
        delete button.dataset.wish;
        box.removeAttribute("aria-invalid");
        say("");
      };
      if (!button.dataset.wish) {
        button.dataset.wish = "forgot";
        put("Happy birthday, Abel");
        say("Wow. Not even a happy birthday?");
        box.setAttribute("aria-invalid", "true");
        box.onchange = () => button.dataset.wish === "forgot" && settle();
        button.focus();
        return false;
      }
      button.dataset.wish = "thanks";
      box.checked = true;
      box.removeAttribute("aria-invalid");
      put("Aw, thank you");
      say("And nobody even had to remind you.");
      setTimeout(() => {
        settle();
        box.form.requestSubmit();
      }, 1500);
      return false;
    },

    async rsvp({ name, email, phone, instagram, shiny, signature }) {
      answer = await post("reply", {
        design: config.design,
        name,
        email,
        phone,
        instagram,
        shiny,
        signature: tidy(signature),
      });
      answer.signature = signature;
      // So signing in for the ticket already knows who they are. Same key as lib/shared/storage-keys.ts.
      try {
        const key = "mah-browser-profile-v1";
        const known = JSON.parse(localStorage.getItem(key)) || {};
        localStorage.setItem(
          key,
          JSON.stringify({ ...known, name, email }),
        );
      } catch {}
      this.guest = { ticket: answer.ticket, plusOnesLeft: 1 };
      document.documentElement.classList.add("on-hold");
      return answer;
    },

    /* How things stand with their ticket: "waiting" for a yes, "back" from the email, on the list "again", email "late", or plain "in". */
    standing() {
      if (!answer) return this.guest ? "back" : "in";
      if (answer.waiting) return "waiting";
      if (!answer.emailed) return "late";
      return answer.already ? "again" : "in";
    },
    /* The big line at the end. `usual` is what it says when they're straight in. */
    title(name, usual) {
      return this.standing() === "waiting" ? `I've got you down, ${name}.` : usual;
    },
    ticketLine(usual) {
      return {
        waiting:
          "I'll let you know when I accept your RSVP." +
          (answer?.emailed === false ? " Your email's running late." : ""),
        back: "Your ticket's in your email. Don't forget the shine.",
        late: "You're on the list. Your ticket email is running late.",
        again: "You were already on the list, so I've sent your ticket again.",
        in: usual,
      }[this.standing()];
    },

    /* The end of every invitation: one big button, the WhatsApp, with small links under it.
       `plus` is the +1 button, or a marker where the design has its own. Safe to call again. */
    ending(plus, look) {
      if (!config.guest) manageLink.textContent = "Something wrong? Fix it";
      flatHeader();
      if (!manageLink.isConnected) document.body.append(manageLink);

      const url = (answer || this.guest || {}).whatsapp;
      if (!links) {
        links = document.createElement("div");
        links.className = "links";
        plus.insertAdjacentElement("afterend", links);
        if (url) {
          group = document.createElement("a");
          group.target = "_blank";
          group.rel = "noopener";
          group.textContent = "Join the WhatsApp";
          links.before(group);
          if (plus.matches("button")) {
            plus.classList.remove(...look.split(" "));
            links.append(plus);
          }
        }
        links.append(next);
        // The clip and the present wait until they come back from their email.
        const later = document.querySelector(".after,.lk");
        if (later) links.append(later);
      }
      if (group) {
        group.href = url;
        group.className = `wa ${look}`;
      }

      const proof = () => answer?.check?.fix || answer?.redo;
      next.textContent = "";
      next.hidden = !proof();
      const done = () => (next.textContent = "Done. You'll hear about the next one.");
      if (answer?.next) done();
      else if (proof()) {
        // Marketing consent, so it's asked once they're in and never assumed.
        const yes = document.createElement("button");
        yes.type = "button";
        yes.textContent = "Invite me to the next one too";
        yes.onclick = async () => {
          const saved = await this.send(
            yes,
            () => post("next", { fix: proof() }),
            (error) => {
              next.querySelector("i")?.remove();
              const problem = document.createElement("i");
              problem.textContent = ` ${error.message}`;
              next.append(problem);
            },
          );
          if (!saved) return;
          answer.next = true;
          done();
        };
        next.append(yes);
      }

      // Somebody waiting who didn't leave their Instagram can say who they are.
      if (answer?.waiting && answer.message && !links.querySelector(".who-am-i")) {
        const say = document.createElement("a");
        say.className = "who-am-i";
        say.target = "_blank";
        say.rel = "noopener";
        say.textContent = "Not sure I'll know you? Message me";
        say.href = answer.message;
        links.prepend(say);
      }

      // "Add my +1" in the ticket email lands on the form itself, once.
      if (bringing && this.canBring()) {
        bringing = false;
        setTimeout(() => (plus.matches("button") ? plus : document.querySelector("#b")).click(), 700);
      }
      return group;
    },

    /* Only somebody holding their own ticket can bring someone, and only as many as they've been given. */
    canBring() {
      const { ticket, plusOnesLeft } = this.guest || {};
      return Boolean(ticket && plusOnesLeft > 0);
    },
    /* Said once their +1's email has gone. True whether or not Abel says who gets in. */
    brought: (name) =>
      `I've emailed ${name} their own invite. They're not on the list until they RSVP from it.`,
    async bring(name, email, relation) {
      const sent = await post("plus-one", { ticket: this.guest.ticket, name, email, relation });
      this.guest.plusOnesLeft = sent.left;
      return sent;
    },

    async present(pounds) {
      const { url } = await post("present", { amountMinor: Math.round(pounds * 100) });
      location.href = url;
    },
    /* Three buttons in a row: a fiver, a tenner, and one that turns into a box for any amount.
       Hands back a function that puts the row how it was. */
    gifts(row, note) {
      const [five, ten, other] = row.querySelectorAll("button");
      const give = (button, pounds) =>
        this.send(
          button,
          () => this.present(pounds),
          (error) => (note.textContent = error.message),
        );
      five.onclick = () => give(five, 5);
      ten.onclick = () => give(ten, 10);

      const form = document.createElement("form");
      form.className = "any-amount";
      form.noValidate = true;
      form.innerHTML = `<label>£<input inputmode="decimal" autocomplete="off" aria-label="How much, in pounds"></label><button class="${other.className}">Go</button>`;
      const input = form.querySelector("input");
      form.onsubmit = (event) => {
        event.preventDefault();
        const pounds = Number(input.value.replace(/[£,\s]/g, ""));
        if (!(pounds >= 1 && pounds <= 500)) {
          note.textContent = "Anything from £1 to £500.";
          return input.focus();
        }
        give(form.querySelector("button"), pounds);
      };
      const show = (any) => {
        for (const button of [five, ten, other]) button.hidden = any;
        note.textContent = "";
        if (any) row.append(form);
        else form.remove();
      };
      other.onclick = () => {
        show(true);
        input.value = "10";
        input.focus();
        input.select(); // so typing replaces it
      };
      return () => show(false);
    },

    /* Off to the ordinary site, which then leaves them alone for a week. */
    leave() {
      document.cookie = "mh-site=1; path=/; max-age=604800; samesite=lax";
      location.href = "/";
    },
  };
})();
