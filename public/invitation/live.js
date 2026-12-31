/* What joins an invitation to the site: the song, the reply, the +1, the present and the way out.
   Every invitation talks to the server through this, so the five of them can stay completely different. */
const live = (() => {
  const config = JSON.parse(document.getElementById("invitation").textContent);

  /* On a guest's own page only the dancing is wanted: no song, no buttons, nothing to ask. See stage.css. */
  if (config.stage) {
    const root = document.documentElement;
    root.classList.add("stage", config.design);
  }

  const HOLD = 400;
  let heldUntil = 0;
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
  if (!config.stage && matchMedia(REDUCED).matches) {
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
  const bytes = config.stage
    ? new Promise(() => {})
    : fetch("/audio/shiny-shokoto-v1.mp3").then((response) => {
        if (!response.ok) throw new Error("The song didn't load");
        return response.arrayBuffer();
      });
  bytes.catch(() => {});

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
  const clipping = new URLSearchParams(location.search).has("clip");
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
    // Someone still waiting can correct their own address without an inbox round trip.
    const check = answer?.check?.fix ? answer.check : null;
    const open = box(
      "Fix my RSVP",
      `
      <style>
        h2:focus{outline:none}h2{font:inherit;font-weight:700;font-size:21px;line-height:1.15;letter-spacing:-.05em;margin:0 40px 18px 0}
        #close{position:absolute;top:12px;right:10px;width:44px;height:44px;min-height:0;margin:0;border:0;background:none;color:inherit;font-size:28px;line-height:1}form{position:relative;margin:-26px -24px -24px;padding:26px 24px 20px}
        #save{background:#fff;color:#120d0a;font-weight:700;margin-top:18px}.row{display:flex;justify-content:space-between;margin:18px 0 6px;font-size:14px}.hint{color:#e0d4c9}canvas{display:block;cursor:crosshair}canvas:focus-visible{outline:2px solid #e8b64c;outline-offset:3px}.foot{margin:14px 0 0;font-size:14px;color:#e0d4c9}label,a{font-size:14px}
        label{margin:10px 0 4px}input{height:44px}a{color:inherit;display:inline-flex;align-items:center;min-height:44px}
        canvas{width:100%;height:auto;background:#fff7eb;border-radius:8px;touch-action:none}
        .said:empty{display:none}button:disabled{opacity:.5}
      </style>
      <form>
      <button type="button" id="close" aria-label="Close">×</button>
      <h2 tabindex="-1" autofocus>What needs fixing?</h2>
      ${
        check
          ? `<label for="address">Your email</label><input id="address" type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false">`
          : ""
      }
      <div class="row"><span id="sign">Signature</span><span class="hint">Tap to change it</span></div>
      <canvas width="840" height="336" tabindex="0" role="textbox" aria-labelledby="sign" aria-description="Draw your signature, or type it"></canvas>
      <p class="said" role="alert"></p>
      <button id="save">Save changes</button>
      <p class="foot">${check ? "Name or number" : "Name or email"} wrong? <a href="${managePath}">Change it here</a></p>
      </form>`,
    );
    if (!open) return;
    live.editing = true;
    manageLink.style.visibility = "hidden";
    open.dialog.addEventListener("close", () => {
      live.editing = false;
      manageLink.style.visibility = "";
    });
    const one = (selector) => open.find(selector)[0];
    const form = one("form"),
      problem = one(".said"),
      pad = one("canvas");
    const signed = signature.on(pad, answer?.signature);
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
    form.onsubmit = async (e) => {
      e.preventDefault();
      const redone = signed();
      const email = check && one("#address").value.trim();
      const moved = check && email !== check.email;
      if (check && !moved && !redone) {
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
      if (redone || !moved) {
        const result = await submit({
          action: "redo",
          fix: check?.fix || answer.redo,
          signature: redone,
        });
        if (!result) return;
        answer.signature = result.signature;
        live.redraw(result.signature);
      }
      if (!moved) return open.dialog.close();
      form.innerHTML = `<p role="status" tabindex="-1">Fixed. ${answer.emailed ? "I've emailed you again." : "Your email's running late, but I've got you down."}</p><button type="button">Close</button>`;
      form.querySelector("button").onclick = () => open.dialog.close();
      form.querySelector("p").focus();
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
  if (!config.stage) document.body.append(manageLink);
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
    stage: !!config.stage,
    /* The picture waiting on the page is this first frame (scripts/dance-stills.mjs takes it), so the dancing is held
       on it until the one has faded into the other. Two frames after it's drawn, it's really on the screen. */
    drawn() {
      if (!config.stage || heldUntil) return;
      heldUntil = performance.now() + HOLD;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => parent.postMessage("dancing", location.origin)),
      );
    },
    holding: () => performance.now() < heldUntil,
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

    async rsvp({ name, email, phone, instagram, shiny, signature: signed }) {
      answer = await post("reply", {
        design: config.design,
        name,
        email,
        phone,
        instagram,
        shiny,
        signature: signature.tidy(signed),
      });
      answer.signature = signed;
      // So signing in for the ticket already knows who they are. Same key as lib/shared/storage-keys.ts.
      try {
        const key = "mah-browser-profile-v1";
        const known = JSON.parse(localStorage.getItem(key)) || {};
        localStorage.setItem(
          key,
          JSON.stringify({ ...known, name, email }),
        );
      } catch {}
      this.guest = { ticket: answer.ticket, plusOnesLeft: answer.plusOnesLeft };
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
        // "Make a clip" in the email came for that, so it's the one big button. It needs their tap for the sound.
        const film = clipping && later?.querySelector("button");
        if (film && !film.hidden) {
          film.className = `wa ${look}`;
          film.querySelector("span")?.remove(); // " to post" is for the small one
          group?.remove();
          group = null;
          links.before(film);
        }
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

    /* Anybody who has just answered or holds their own ticket can bring someone, waiting or in,
       and only as many as they've been given. */
    canBring() {
      const { ticket, plusOnesLeft } = this.guest || {};
      return Boolean((ticket || answer?.check?.fix) && plusOnesLeft > 0);
    },
    /* Said once their +1's email has gone. True whether or not Abel says who gets in. */
    brought: (name) =>
      `I've emailed ${name} their own invite. Ask them to RSVP from that email. They'll need their own ticket.`,
    async bring(name, email, relation) {
      const sent = await post("plus-one", {
        ticket: this.guest.ticket,
        fix: this.guest.ticket ? undefined : answer.check.fix,
        name,
        email,
        relation,
      });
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
