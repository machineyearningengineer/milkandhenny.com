/* "Save to my phone": the ticket as one picture for their photos, so it opens at the door with no signal.
   Drawn here from the code already on the page. Nothing is sent anywhere. Used by /ticket and a guest's own page. */
(() => {
  // From iOS 27 a screenshot of a code can become a Wallet pass. Older ones would look for a button that isn't there.
  const ios = /iPhone.*Version\/(\d+)/.exec(navigator.userAgent);
  if (ios && Number(ios[1]) >= 27) document.documentElement.classList.add("makes-passes");

  const WIDTH = 1080,
    HEIGHT = 1620;

  function load(code) {
    const picture = new Image();
    picture.src =
      code.tagName === "IMG"
        ? code.src
        : `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(code))}`;
    return picture.decode().then(() => picture);
  }

  async function draw(code, { title, name, lines, reference }) {
    const canvas = document.createElement("canvas"),
      pen = canvas.getContext("2d");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const family = getComputedStyle(document.body).fontFamily;
    const picture = await load(code);
    await document.fonts.ready;
    // Black on white whatever the page looks like: a scanner has to read it off a dim screen.
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, WIDTH, HEIGHT);
    pen.drawImage(picture, 120, 120, 840, 840);
    // The frame every ticket has.
    pen.strokeStyle = "#a8a29e";
    pen.lineWidth = 9;
    pen.beginPath();
    pen.roundRect(110, 110, 860, 860, 36);
    pen.stroke();
    pen.fillStyle = "#1c1917";
    pen.textAlign = "center";
    const write = (text, y, size, weight) => {
      pen.font = `${weight} ${size}px ${family}`;
      const wide = pen.measureText(text).width;
      if (wide > 960) pen.font = `${weight} ${(size * 960) / wide}px ${family}`;
      pen.fillText(text, WIDTH / 2, y);
    };
    write(title, 1090, 76, 700);
    write(name, 1180, 54, 500);
    lines.forEach((line, index) => write(line, 1290 + index * 60, 40, 500));
    write(reference, 1540, 36, 500);
    return new Promise((done, fail) =>
      canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("No picture"))), "image/png"),
    );
  }

  document.addEventListener("click", async (event) => {
    const button = event.target.closest?.("[data-ticket-picture]");
    if (!button || button.disabled) return;
    const says = button.querySelector("[data-says]"),
      label = says.textContent;
    button.disabled = true;
    try {
      const code = document.querySelector(button.dataset.code);
      const blob = await draw(code, JSON.parse(button.dataset.ticketPicture));
      const file = new File([blob], "ticket.png", { type: "image/png" });
      // A phone's own sheet has "Save Image", which is the only way into an iPhone's photos.
      if (matchMedia("(pointer:coarse)").matches && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
      } else {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = file.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
        says.textContent = "Saved";
        setTimeout(() => (says.textContent = label), 3000);
      }
    } catch (error) {
      if (error?.name !== "AbortError") {
        says.textContent = "Take a screenshot";
        setTimeout(() => (says.textContent = label), 5000);
      }
    }
    button.disabled = false;
  });
})();
