/* Somebody's own page. It arrives whole; this moves between its stages, sends what they change and starts the dancing.
   A stage is an address (#ticket, #plus-one, #details, #leave), so the phone's own back button works too. */
(() => {
  const html = document.documentElement,
    back = document.getElementById("back");
  let stages = document.getElementById("stages"),
    depth = 0,
    saved = false, // what they changed is said at the top, so go up there to see it
    signed = null;
  const find = (id) => document.getElementById(id);

  /* ---------- the stages ---------- */
  function show(moved) {
    const id = location.hash.slice(1);
    const next = (id && stages.querySelector(`:scope > [id="${CSS.escape(id)}"]`)) || find("home");
    const now = stages.querySelector(":scope > section:not([hidden])");
    const home = next.id === "home";
    back.hidden = home;
    back.previousElementSibling.hidden = !home; // it takes the logo's place
    // Opened from its own address there is nothing behind it but their page.
    back.textContent = `← ${(history.state?.depth && next.dataset.back) || "my RSVP"}`;
    document.body.classList.toggle("inside", !home);
    if (next !== now) {
      now.hidden = true;
      next.hidden = false;
    }
    if (next.id === "details") {
      const pad = next.querySelector("canvas");
      signed ??= signature.on(pad, JSON.parse(pad.dataset.signature));
    }
    if (!moved || next === now) return;
    stages.dataset.way = depth < (history.state?.depth ?? 0) ? "on" : "back";
    scrollTo(0, 0);
    next.querySelector("h1").focus({ preventScroll: true });
  }
  addEventListener("popstate", () => {
    show(true);
    depth = history.state?.depth ?? 0;
    if (saved) requestAnimationFrame(() => scrollTo(0, 0));
    saved = false;
  });
  function open(hash) {
    history.pushState({ depth: depth + 1 }, "", location.pathname + location.search + hash);
    show(true);
    depth++;
  }
  document.addEventListener("click", (event) => {
    const link = event.target.closest?.('a[href^="#"]');
    if (!link || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    if (link !== back) open(link.getAttribute("href"));
    else if (depth) history.back();
    else home();
  });
  /* Straight home from however far in, leaving nothing to go "back" into. */
  function home() {
    if (depth) {
      history.go(-depth);
    } else {
      history.replaceState(null, "", location.pathname + location.search);
      show(true);
    }
  }

  /* ---------- sending ---------- */
  async function post(url, body) {
    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error("No signal. Try again in a minute.");
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "That didn't go through. Try again.");
    return data;
  }
  /* The server says how they stand now. Only the words are swapped, so the dancing never stops. */
  async function refresh(words) {
    try {
      const response = await fetch(location.pathname + location.search);
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const fresh = page.getElementById("stages");
      if (!response.ok || !fresh) throw new Error();
      const open = stages.querySelector(":scope > section:not([hidden])").id;
      for (const section of fresh.children) section.hidden = section.id !== open;
      if (!fresh.querySelector(":scope > section:not([hidden])")) fresh.firstElementChild.hidden = false;
      stages.replaceWith(fresh);
      stages = fresh;
      signed = null;
      document.title = page.title;
    } catch {
      return location.reload();
    }
    find("said").textContent = words;
    wire();
    saved = true;
    home();
    scrollTo(0, 0);
  }
  const send = {
    async "plus-one"(form, given) {
      const { ticket, id } = form.dataset;
      const { name } = ticket
        ? await post("/api/invitation/plus-one", { ticket, ...given })
        : await post("/shiny-shokoto", { action: "add-plus-one", id, ...given });
      await refresh(`I've emailed ${name} their own invite. Ask them to RSVP from that email. They'll need their own ticket.`);
    },
    async "change-plus-one"(form, given) {
      const { name, emailed } = await post("/shiny-shokoto", {
        action: "change-plus-one",
        id: form.dataset.id,
        previousEmail: form.dataset.email,
        ...given,
      });
      await refresh(emailed ? `I've emailed ${name} their own invite. Ask them to RSVP from that email. They'll need their own ticket.` : "Saved.");
    },
    async "remove-plus-one"(form) {
      await post("/shiny-shokoto", {
        action: "remove-plus-one",
        id: form.dataset.id,
        previousEmail: form.dataset.email,
      });
      await refresh("They're off. You can bring somebody else.");
    },
    async save(form, given) {
      await post("/shiny-shokoto", {
        action: "save",
        id: form.dataset.id,
        previousEmail: form.dataset.email,
        ...given,
        signature: signed?.(),
      });
      await refresh("Saved.");
    },
    async withdraw(form) {
      await post("/shiny-shokoto", {
        action: "withdraw",
        id: form.dataset.id,
        previousEmail: form.dataset.email,
      });
      location.replace("/shiny-shokoto?withdrawn=1");
    },
    async return(form) {
      await post("/shiny-shokoto", { action: "return", id: form.dataset.id });
      await refresh("You're back on.");
    },
  };
  document.addEventListener("submit", async (event) => {
    const form = event.target,
      button = form.querySelector(".main"),
      said = form.querySelector(".said");
    event.preventDefault();
    if (button.disabled) return;
    const label = button.textContent;
    said.textContent = "";
    button.disabled = true;
    button.textContent = "One sec";
    try {
      await send[form.dataset.send](form, Object.fromEntries(new FormData(form)));
    } catch (error) {
      said.textContent = error.message;
    }
    button.disabled = false;
    button.textContent = label;
  });

  /* ---------- the dancing ---------- */
  const picture = document.querySelector("[data-dance]");
  function dance() {
    if (!picture || matchMedia("(prefers-reduced-motion:reduce)").matches) return;
    if (navigator.connection?.saveData) return;
    // Every one of them is drawn by the graphics chip. Done in software it would drag the whole page down.
    const real = { failIfMajorPerformanceCaveat: true };
    const chip = document.createElement("canvas").getContext("webgl2", real);
    if (!chip) return;
    chip.getExtension("WEBGL_lose_context")?.loseContext();
    const frame = document.createElement("iframe");
    frame.inert = true;
    frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true");
    frame.src = picture.dataset.dance;
    addEventListener("message", (event) => {
      if (event.source === frame.contentWindow && event.data === "dancing")
        picture.classList.add("dancing");
    });
    picture.append(frame);
  }
  // Scrolled up over the dancer, the words need it quieter.
  const reading = () => document.body.classList.toggle("reading", scrollY > 90);
  addEventListener("scroll", reading, { passive: true });
  if (document.readyState === "complete") dance();
  else addEventListener("load", dance, { once: true });

  /* ---------- the small things, again whenever the words are swapped ---------- */
  function wire() {
    const someoneElse = find("notme");
    if (someoneElse)
      someoneElse.onclick = () => {
        try {
          localStorage.removeItem("mah-browser-profile-v1");
        } catch {}
      };
    const next = find("next");
    if (!next) return;
    next.onclick = async () => {
      next.disabled = true;
      try {
        await post("/shiny-shokoto", { action: "next" });
        next.querySelector("em").textContent = "You'll hear about it";
      } catch (error) {
        find("said").textContent = error.message;
        next.disabled = false;
      }
    };
  }
  wire();
  depth = history.state?.depth ?? 0;
  // An older link straight to their details.
  const url = new URL(location.href);
  if (url.searchParams.has("edit")) {
    url.searchParams.delete("edit");
    url.hash = "details";
    history.replaceState(null, "", url);
  }
  show(false);
  html.classList.add("ready");
})();
