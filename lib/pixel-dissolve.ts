export type ThemeOrigin = { x: number; y: number };
export type DissolveOptions = {
  palette?: readonly [string, string, string];
};

let running = false;

/** Apply the theme synchronously in update; other calls are ignored while busy. */
export async function dissolveTheme(
  update: () => void,
  origin: ThemeOrigin = { x: window.innerWidth / 2, y: window.innerHeight / 2 },
  options: DissolveOptions = {},
) {
  if (running) return;
  running = true;
  try {
    await runDissolve(update, origin, options);
  } finally {
    running = false;
  }
}

const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const coverDuration = 220;
const revealDuration = 380;

async function runDissolve(update: () => void, origin: ThemeOrigin, options: DissolveOptions) {
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (motion.matches || document.visibilityState === "hidden") {
    update();
    return;
  }

  let canvas: HTMLCanvasElement | undefined;
  let backdrop: HTMLStyleElement | undefined;
  let cleanup: (() => void) | undefined;
  let frame: number | null = null;
  let updated = false;
  const commit = () => {
    if (updated) return;
    updated = true;
    update();
  };

  try {
    canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      commit();
      return;
    }

    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    const cell = Math.max(16, Math.ceil(Math.sqrt(width * height / 6000)));
    canvas.width = Math.ceil(width / cell);
    canvas.height = Math.ceil(height / cell);
    canvas.setAttribute("data-theme-dissolve", "");
    canvas.setAttribute("aria-hidden", "true");
    Object.assign(canvas.style, {
      position: "fixed", inset: "0", width: "100vw", height: "100dvh",
      maxWidth: "none", maxHeight: "none", margin: "0", padding: "0", border: "0",
      background: "transparent", pointerEvents: "none", zIndex: "2147483647",
      imageRendering: "pixelated",
    });

    const colors = window.getComputedStyle(document.documentElement);
    const fallback = document.documentElement.classList.contains("dark")
      ? ["#111214", "#191a1d", "#33251f"]
      : ["#f6f5f2", "#ffffff", "#f4e7df"];
    const paletteColors = options.palette ?? ["--background", "--surface", "--accent-subtle"].map(
      (token, index) => colors.getPropertyValue(token).trim() || fallback[index],
    );
    const palette = paletteColors.map((color) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data;
    });
    context.clearRect(0, 0, canvas.width, canvas.height);

    const image = context.createImageData(canvas.width, canvas.height);
    const count = canvas.width * canvas.height;
    const cover = new Float32Array(count);
    const reveal = new Float32Array(count);
    let seed = (Date.now() ^ Math.round(origin.x * 97 + origin.y * 193)) >>> 0;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let index = 0; index < count; index += 1) {
      const x = index % canvas.width;
      const y = Math.floor(index / canvas.width);
      const grain = bayer[(x % 4) + (y % 4) * 4] / 16;
      cover[index] = random() * 0.7 + grain * 0.3;
      reveal[index] = random() * 0.7 + (1 - grain) * 0.3;
      const tint = random();
      const color = palette[tint < 0.78 ? 0 : tint < 0.96 ? 1 : 2];
      image.data[index * 4] = color[0];
      image.data[index * 4 + 1] = color[1];
      image.data[index * 4 + 2] = color[2];
    }

    backdrop = document.createElement("style");
    backdrop.textContent = "[data-theme-dissolve]::backdrop{background:transparent;pointer-events:none}";
    document.head.append(backdrop);
    document.body.append(canvas);
    if (typeof canvas.showPopover === "function") {
      canvas.popover = "manual";
      try {
        canvas.showPopover();
      } catch {
        canvas.removeAttribute("popover");
      }
    }

    await new Promise<void>((resolve) => {
      let done = false;
      let start: number | undefined;
      let revealStart: number | undefined;
      const finish = () => {
        if (done) return;
        done = true;
        if (frame !== null) window.cancelAnimationFrame(frame);
        frame = null;
        resolve();
      };
      const skip = () => {
        try { commit(); } finally { finish(); }
      };
      const onMotion = () => { if (motion.matches) skip(); };
      const onVisibility = () => { if (document.visibilityState === "hidden") skip(); };
      const paint = (progress: number, dissolving: boolean) => {
        for (let index = 0; index < count; index += 1) {
          const visible = dissolving ? reveal[index] > progress : cover[index] <= progress;
          image.data[index * 4 + 3] = visible ? 255 : 0;
        }
        context.putImageData(image, 0, 0);
      };
      const tick = (time: number) => {
        frame = null;
        if (done) return;
        try {
          start ??= time;
          if (revealStart === undefined) {
            const progress = Math.min(1, (time - start) / coverDuration);
            paint(progress, false);
            if (progress === 1) {
              commit();
              revealStart = time;
            }
          } else {
            const progress = Math.min(1, (time - revealStart) / revealDuration);
            paint(progress, true);
            if (progress === 1) {
              finish();
              return;
            }
          }
          frame = window.requestAnimationFrame(tick);
        } catch {
          skip();
        }
      };

      motion.addEventListener("change", onMotion);
      document.addEventListener("visibilitychange", onVisibility);
      window.addEventListener("resize", skip);
      window.addEventListener("pagehide", skip);
      const timeout = window.setTimeout(skip, 1200);
      cleanup = () => {
        motion.removeEventListener("change", onMotion);
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("resize", skip);
        window.removeEventListener("pagehide", skip);
        window.clearTimeout(timeout);
      };
      frame = window.requestAnimationFrame(tick);
    });
  } catch {
    commit();
  } finally {
    cleanup?.();
    if (frame !== null) window.cancelAnimationFrame(frame);
    canvas?.remove();
    backdrop?.remove();
  }
}
