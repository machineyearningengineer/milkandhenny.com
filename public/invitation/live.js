/* What joins an invitation to the site: the song, the reply, the +1, the present and the way out.
   Every invitation talks to the server through this, so the five of them can stay completely different. */
const live = (() => {
  const config = JSON.parse(document.getElementById("invitation").textContent);

  /* A small box over any of the five. The page underneath listens for taps and keys anywhere, and none of these are for it. */
  function box(label, html) {
    const dialog = document.createElement("dialog");
    if (!dialog.showModal) return null;
    dialog.setAttribute("aria-label", label);
    dialog.style.cssText =
      "position:fixed;inset:0;margin:auto;width:min(340px,calc(100vw - 40px));height:fit-content;padding:0;border:0;outline:0;background:none;z-index:999";
    const inside = document.createElement("div");
    inside.attachShadow({ mode: "open" }).innerHTML =
      `<style>:host{display:block;box-sizing:border-box;padding:26px 24px 24px;border-radius:14px;background:#120d0a;color:#fff;font:17px/1.45 GeistMonoX,ui-monospace,monospace;text-align:left}p{margin:0 0 20px}button{display:block;box-sizing:border-box;width:100%;min-height:50px;margin:10px 0 0;border:1px solid #fff;border-radius:25px;background:none;color:#fff;font:inherit;cursor:pointer}button:first-of-type{background:#fff;color:#120d0a}label{display:block;margin:0 0 8px}input{display:block;box-sizing:border-box;width:100%;height:50px;margin:0;padding:0 12px;border:1px solid #fff;border-radius:4px;background:none;color:#fff;font:inherit;font-size:16px}.said{min-height:1.45em;margin:8px 0 4px;font-size:15px}:is(button,input):focus-visible{outline:2px solid #e8b64c;outline-offset:3px}</style>${html}`;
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
          if (sheet.cssRules[i].conditionText?.includes("prefers-reduced-motion")) sheet.deleteRule(i);
    } else if (choice !== "still") askToDance();
  }

  async function post(path, body) {
    let response;
    try {
      response = await fetch(`/api/invitation/${path}`, {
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
  let answer = null;
  let group = null;
  /* Until Abel says yes there's no ticket to bring someone on, film or thank anyone for. */
  const style = document.createElement("style");
  style.textContent = ".on-hold :is(.after,.clip,.give){display:none!important}";
  /* Only the homepage offers a way past: anyone sent the link came for the party. */
  if (!config.site)
    style.textContent += '.skip.mono,.site,#skip,#site,[data-go="site"]{display:none!important}';
  style.textContent +=
    ".pair{display:flex;gap:10px}.pair>*{white-space:nowrap}.pair>[hidden]{display:none}" +
    ".wa{display:flex;align-items:center;justify-content:center;text-decoration:none;pointer-events:auto}" +
    ".wa i{font-style:inherit}.pair>:not([hidden])+.wa i{display:none}";
  style.textContent +=
    ".chk{pointer-events:auto;overflow-wrap:anywhere;text-wrap:balance}" +
    ".chk button{display:inline;width:auto;height:auto;min-height:0;margin:-14px -8px;padding:14px 8px;border:0;background:none;color:inherit;font:inherit;letter-spacing:inherit;white-space:nowrap;cursor:pointer;text-decoration:underline;text-underline-offset:4px;text-decoration-thickness:1px}";
  document.head.append(style);

  return {
    guest: config.guest || null,
    presents: config.presents,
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

    async rsvp({ name, email, phone, instagram, shiny, marketing, signature }) {
      answer = await post("reply", {
        design: config.design,
        name,
        email,
        phone,
        instagram,
        shiny,
        marketing,
        signature: tidy(signature),
      });
      this.guest = { ticket: answer.ticket, plusOne: null };
      document.documentElement.classList.toggle("on-hold", Boolean(answer.waiting));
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
        waiting: "I'll let you know when I accept your RSVP.",
        back: "Your ticket's in your email. Don't forget the shine.",
        late: "You're on the list. Your ticket email is running late.",
        again: "You were already on the list, so I've sent your ticket again.",
        in: usual,
      }[this.standing()];
    },

    /* Shows somebody waiting the address they gave, under `line`, so a typo gets caught while they're still here. */
    checkEmail(line, look = "") {
      if (!answer?.check) return null;
      document.querySelector(".chk")?.remove(); // some of them draw the last screen more than once
      const note = document.createElement("p");
      note.className = `chk ${look}`;
      note.setAttribute("role", "status");
      const said = document.createElement("span");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Fix it";
      const show = () => {
        said.textContent = answer.emailed
          ? `I've emailed ${answer.check.email}. Wrong? `
          : `Your email's running late. It's going to ${answer.check.email}. Wrong? `;
        button.hidden = !answer.check.fix;
      };
      button.onclick = () => {
        const open = box(
          "Fix your email",
          '<form novalidate><label for="e">Your email</label><input id="e" type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" aria-describedby="s"><p class="said" id="s" role="alert"></p><button>Send it again</button><button type="button">Leave it</button></form>',
        );
        if (!open) return;
        const [form, input, problem, send, leave] = open.find("form,input,.said,button");
        input.value = answer.check.email;
        input.focus();
        leave.onclick = () => open.dialog.close();
        form.onsubmit = async (event) => {
          event.preventDefault();
          problem.textContent = "";
          const fixed = await this.send(
            send,
            () => post("fix-email", { fix: answer.check.fix, email: input.value }),
            (error) => (problem.textContent = error.message),
          );
          if (!fixed) return;
          answer.check = { email: fixed.email, fix: fixed.fix };
          answer.emailed = fixed.emailed;
          show();
          open.dialog.close();
        };
      };
      show();
      note.append(said, button);
      line.insertAdjacentElement("afterend", note);
      return note;
    },

    /* The way into the WhatsApp. It shares a row with `plus`, the +1 button, and has the row to itself
       while there's no +1 to bring: waiting for a yes, or already brought. */
    whatsapp(plus, look) {
      const url = (answer || this.guest || {}).whatsapp;
      if (!url) return null;
      if (!group) {
        group = document.createElement("a");
        group.target = "_blank";
        group.rel = "noopener";
        const pair = document.createElement("div");
        pair.className = "pair";
        plus.replaceWith(pair);
        pair.append(plus, group);
      }
      group.href = url;
      group.className = `wa ${look}`;
      group.setAttribute("aria-label", "Join the WhatsApp");
      group.innerHTML = "<span><i>Join the </i>WhatsApp</span>";
      return group;
    },

    /* Only somebody holding their own ticket can bring someone, only once, and not if they're a +1 themselves. */
    canBring() {
      const { ticket, plusOne, noPlusOne } = this.guest || {};
      return Boolean(ticket && !plusOne && !noPlusOne);
    },
    async bring(name, email) {
      const sent = await post("plus-one", { ticket: this.guest.ticket, name, email });
      this.guest.plusOne = sent.name;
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
