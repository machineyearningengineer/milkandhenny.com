/* One line for the screen. The name is kept on this phone so the second one is quicker. */
(() => {
  const $ = (id) => document.getElementById(id),
    form = $("f"),
    button = form.querySelector("button");
  try {
    $("n").value = localStorage.getItem("mh-note-name") || "";
  } catch {}
  $("b").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    $("n").value ? form.requestSubmit() : $("n").focus();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    $("e").textContent = "";
    try {
      const response = await fetch(`/api/invitation/note/${location.pathname.split("/").pop()}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: $("b").value, name: $("n").value }),
      }).catch(() => {
        throw new Error("No signal. Try that again.");
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "That didn't send. Try again.");
      try {
        localStorage.setItem("mh-note-name", $("n").value.trim());
      } catch {}
      $("b").value = "";
      $("h").textContent = "Look up.";
      button.textContent = "Put another one up";
      $("h").focus();
      scrollTo(0, 0);
    } catch (error) {
      $("e").textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
})();
