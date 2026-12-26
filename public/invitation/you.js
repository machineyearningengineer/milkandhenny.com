/* Somebody's own page is already whole when it arrives. This only says "saved" and takes one yes. */
(() => {
  const said = document.getElementById("said");
  if (location.hash === "#saved") {
    said.textContent = "Saved.";
    history.replaceState(null, "", location.pathname + location.search);
  }
  const someoneElse = document.getElementById("notme");
  if (someoneElse)
    someoneElse.onclick = () => {
      try {
        localStorage.removeItem("mah-browser-profile-v1");
      } catch {}
    };
  const next = document.getElementById("next");
  if (!next) return;
  next.onclick = async () => {
    next.disabled = true;
    try {
      const response = await fetch("/shiny-shokoto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "next" }),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      const done = document.createElement("em");
      done.textContent = "You'll hear about it";
      next.replaceWith(done);
    } catch (error) {
      said.textContent =
        error instanceof TypeError ? "No signal. Try again in a minute." : error.message;
      next.disabled = false;
    }
  };
})();
