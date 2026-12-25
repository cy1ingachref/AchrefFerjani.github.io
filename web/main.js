// The page's hands. It moves bytes and draws; every decision is made in engine.wasm (Blood).
const $ = (id) => document.getElementById(id);
const enc = new TextEncoder(), dec = new TextDecoder();
const still = matchMedia("(prefers-reduced-motion: reduce)");

const EXAMPLES = [
  ["SQL injection", "' OR 1=1 --"],
  ["XSS", "<img src=x onerror=alert(1)>"],
  ["SSRF", "http://169.254.169.254/latest/meta-data/"],
  ["Open redirect", "/login?next=//evil.example"],
  ["Path traversal", "../../../../etc/passwd"],
  ["Unsigned JWT", "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiJhZG1pbiJ9."],
  ["Command injection", "8.8.8.8; cat /etc/hosts"],
  ["Template injection", "{{7*7}}"],
];

if (!still.matches) document.documentElement.classList.add("motion");

const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};

const { instance } = await WebAssembly.instantiate(await (await fetch("engine.wasm")).arrayBuffer(), {});
const wasm = instance.exports;
wasm.__wasm_call_ctors?.();

const alloc = (bytes) => {
  const p = wasm.blood_alloc(bytes, 16) >>> 0;
  if (!p) throw new Error("engine is out of memory");
  return p;
};
// Send text in, get text (or a number) back.
function ask(fn, text, room = 4096) {
  const src = enc.encode(text);
  const a = alloc(src.length || 1), b = room ? alloc(room) : 0;
  try {
    new Uint8Array(wasm.memory.buffer, a, src.length).set(src);
    if (!room) return fn(a, src.length) >>> 0;
    const n = fn(a, src.length, b, room) >>> 0;
    return dec.decode(new Uint8Array(wasm.memory.buffer, b, n).slice());
  } finally {
    wasm.blood_free(a, src.length || 1);
    if (room) wasm.blood_free(b, room);
  }
}
const lines = (text) => text.split("\n").filter(Boolean).map((l) => l.split("\t"));

// ── The ink ─────────────────────────────────────────────────────────────────
const ink = await makeInk().catch((e) => (console.warn("No ink:", e.message), null));

async function makeInk() {
  await document.fonts.load("900 100px Archivo");
  const plate = $("plate"), canvas = $("ink"), h1 = plate.querySelector("h1");
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: false, antialias: false });
  if (!gl) throw new Error("WebGL is off");
  const STRIDE = wasm.engine_dot_size();
  const program = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, `attribute vec2 at; attribute vec2 ink; attribute vec2 vel; uniform vec2 size; uniform mediump float dot;
      varying float plate; varying vec2 dir; varying vec2 cut;
      void main() { plate = ink.x; float v = length(vel); dir = v > .01 ? vel / v : vec2(1., 0.);
        float d = dot * (1. + ink.y * .18); cut = vec2(d, d + min(v * dot * .28, dot * 5.)); gl_Position = vec4(at / size * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
        gl_PointSize = cut.y; }`],
    [gl.FRAGMENT_SHADER, `precision mediump float; varying float plate; varying vec2 dir; varying vec2 cut;
      // A round dot at rest, a streak along its path when it moves.
      void main() { vec2 p = (gl_PointCoord - .5) * cut.y; float half_run = (cut.y - cut.x) * .5;
        float along = clamp(p.x * dir.x + p.y * dir.y, -half_run, half_run);
        float a = clamp(cut.x * .5 - length(p - dir * along) + .25, 0., 1.);
        vec3 c = plate < .5 ? vec3(1., .29, .227) : vec3(.173, .224, .961);
        gl_FragColor = vec4(mix(vec3(1.), c, a), 1.); }`],
  ]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(program, s);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const at = gl.getAttribLocation(program, "at"), tone = gl.getAttribLocation(program, "ink"), vel = gl.getAttribLocation(program, "vel");
  const uSize = gl.getUniformLocation(program, "size"), uDot = gl.getUniformLocation(program, "dot");
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.enableVertexAttribArray(at);
  gl.enableVertexAttribArray(tone);
  gl.enableVertexAttribArray(vel);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, STRIDE, 0);
  gl.vertexAttribPointer(tone, 2, gl.FLOAT, false, STRIDE, 8);
  gl.vertexAttribPointer(vel, 2, gl.FLOAT, false, STRIDE, 24);
  // Overprinting: each dot multiplies what is under it, like real ink.
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.DST_COLOR, gl.ZERO);
  gl.clearColor(1, 1, 1, 1);

  let dots = 0, bytes = 0, count = 0, w = 0, h = 0, px = 0, py = 0, reach = 0, last = 0, frame = 0, live = true, step = 5;
  let ox = 0, oy = 0, dx = 0, dy = 0, fall = 0;
  const TRAIL = 170, trail = alloc(TRAIL * STRIDE);
  let shots = [], waves = [];

  function lay(apart) {
    canvas.style.height = plate.parentElement.offsetHeight + "px";
    const box = canvas.getBoundingClientRect(), ratio = Math.min(devicePixelRatio || 1, 2);
    w = box.width; h = box.height;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    const css = getComputedStyle(h1), size = parseFloat(css.fontSize);
    step = Math.max(size / 58, 2);
    // Set the name in the same type at the same place, then read it back on a grid.
    const c = document.createElement("canvas");
    c.width = Math.ceil(w); c.height = Math.ceil(h);
    const g = c.getContext("2d", { willReadFrequently: true });
    c.style.cssText = "position:absolute;visibility:hidden";
    g.font = `900 ${size}px Archivo`;
    g.fontStretch = "ultra-expanded";
    g.letterSpacing = css.letterSpacing;
    for (const span of h1.children) {
      const r = span.getBoundingClientRect();
      const m = g.measureText(span.textContent);
      const ascent = m.fontBoundingBoxAscent, descent = m.fontBoundingBoxDescent;
      const base = r.top - box.top + (r.height - ascent - descent) / 2 + ascent;
      // Match the DOM's width even where canvas can't set the width axis.
      const sx = r.width / m.width;
      g.setTransform(sx, 0, 0, 1, r.left - box.left, base);
      g.fillText(span.textContent, 0, 0);
    }
    const px4 = g.getImageData(0, 0, c.width, c.height).data, points = [];
    let row = 0;
    for (let y = step / 2; y < h; y += step * 0.866, row++)
      for (let x = (row % 2) * step * 0.5; x < w; x += step)
        if (px4[((y | 0) * c.width + (x | 0)) * 4 + 3] > 110) points.push(x, y);
    if (dots) wasm.blood_free(dots, bytes);
    bytes = points.length * STRIDE;
    dots = alloc(bytes || 1);
    const p = alloc(points.length * 4 || 1);
    new Float32Array(wasm.memory.buffer, p, points.length).set(points);
    count = wasm.engine_print(p, points.length, dots, points.length, apart) >>> 0;
    wasm.blood_free(p, points.length * 4 || 1);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uSize, w, h);
    gl.uniform1f(uDot, step * ratio * 1.12);
    if (!count) throw new Error("nothing to print");
    draw();
  }
  function draw() {
    gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(wasm.memory.buffer, dots, count * STRIDE), gl.DYNAMIC_DRAW);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.POINTS, 0, count);
    for (const s of shots) {
      wasm.engine_shot(trail, TRAIL, s.x0, s.y0, s.x1, s.y1, s.t);
      gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(wasm.memory.buffer, trail, TRAIL * STRIDE), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.POINTS, 0, TRAIL);
    }
  }
  function tick(now) {
    frame = 0;
    const dt = Math.min(Math.max((now - last) / 16.667, 0.2), 2.5);
    last = now;
    // Shots fly, land, and each landing sends a front through the name.
    for (const s of shots) {
      s.t += dt / 22;
      if (s.t >= 1 && !s.landed) { s.landed = true; waves.push({ kind: s.kind, x: s.x1, y: s.y1, r: 0 }); s.then?.(); }
    }
    shots = shots.filter((s) => s.t < 1.4);
    const size = Math.min(w, 1500);
    for (const v of waves) {
      const next = v.r + w * 0.05 * dt;
      wasm.engine_strike(dots, count, v.kind, v.x, v.y, size, v.r, next);
      v.r = next;
    }
    waves = waves.filter((v) => v.r < w * 1.1);
    const energy = wasm.engine_step(dots, count, px, py, dx, dy, reach, fall, now / 700, dt);
    dx *= 0.8; dy *= 0.8;
    draw();
    if (energy > count * 0.0004 || shots.length || waves.length) wake();
  }
  function wake() {
    if (frame || !live) return;
    if (performance.now() - last > 100) last = performance.now() - 16;
    frame = requestAnimationFrame(tick);
  }

  lay(still.matches ? 0 : innerWidth * 0.12);
  plate.classList.add("inked");
  if (!still.matches) wake();

  const move = (e) => {
    if (still.matches) return;
    const r = canvas.getBoundingClientRect();
    px = e.clientX - r.left; py = e.clientY - r.top;
    if (reach) { dx += (px - ox) * 0.35; dy += (py - oy) * 0.35; }
    ox = px; oy = py;
    reach = Math.max(w * 0.09, 50);
    wake();
  };
  plate.addEventListener("pointermove", move);
  plate.addEventListener("pointerleave", () => { reach = 0; wake(); });
  plate.addEventListener("pointercancel", () => { reach = 0; wake(); });
  plate.addEventListener("click", (e) => {
    const r = canvas.getBoundingClientRect();
    fire(e.clientX - r.left, e.clientY - r.top);
  });
  // Phones resize the window when the address bar hides; only a real change re-prints.
  // Scrolling away lets the red plate drip into the red section below.
  if (!still.matches) addEventListener("scroll", () => {
    const p = Math.min(Math.max(scrollY / h - 0.32, 0) / 0.6, 1);
    fall = p * h * 0.95;
    wake();
  }, { passive: true });
  let was = innerWidth, tall = innerHeight, later;
  addEventListener("resize", () => {
    if (innerWidth === was && (innerHeight === tall || matchMedia("(pointer: coarse)").matches)) return;
    was = innerWidth; tall = innerHeight;
    clearTimeout(later);
    later = setTimeout(() => lay(0), 120);
  });
  new IntersectionObserver(([e]) => {
    live = e.isIntersecting;
    if (live) wake();
  }).observe(plate);
  canvas.addEventListener("webglcontextlost", () => { live = false; plate.classList.remove("inked"); canvas.hidden = true; });

  return {
    get live() { return live; },
    // Throw a payload from the Fire button. Resolves when it lands.
    hit(kind, x, y) {
      if (still.matches || !live) return Promise.resolve();
      const box = canvas.getBoundingClientRect(), name = h1.getBoundingClientRect(), b = $("fire").getBoundingClientRect();
      const span = Math.min(name.width, w) * 0.7;
      return new Promise((then) => {
        shots.push({
          kind, then, t: 0, x0: b.left + b.width / 2 - box.left, y0: b.top - box.top,
          x1: x ?? name.left - box.left + span * (0.25 + Math.random() * 0.75),
          y1: y ?? name.top - box.top + name.height * (0.3 + Math.random() * 0.4),
        });
        wake();
      });
    },
  };
}

// ── Attack and verdict ──────────────────────────────────────────────────────
const payload = $("payload");
let shown = "";

function marked(text, start, end) {
  const b = enc.encode(text), code = el("code");
  code.append(dec.decode(b.slice(0, start)), el("mark", dec.decode(b.slice(start, end))), dec.decode(b.slice(end)));
  return code;
}
const detect = (text) =>
  lines(ask(wasm.engine_detect, text)).map(([id, name, cwe, start, end, why]) => ({ id: +id, name, cwe, start: +start, end: +end, why }));

function evidence(text, f) {
  const list = $("evidence");
  list.replaceChildren();
  const add = (term, node) => {
    const d = el("div"), dd = el("dd");
    dd.append(node);
    d.append(el("dt", term), dd);
    list.append(d);
  };
  shown = text;
  add("Finding", `${f.name}, ${f.cwe}`);
  add("Input", marked(text, f.start, f.end));
  add("Proof", `Bytes ${f.start} to ${f.end} match. ${f.why}`);
}

let round = 0;
async function fire(x, y, mine = true) {
  const turn = ++round;
  const text = payload.value, out = $("verdict");
  if (!text.trim()) {
    out.replaceChildren(el("p", "Type an attack first, or pick one above."));
    payload.focus();
    return;
  }
  const found = detect(text);
  out.replaceChildren();
  if (!found.length) {
    const p = el("p", "No rule fired. If that was an attack, you found a gap in my rules. ");
    const a = el("a", "Tell me about it");
    a.href = "#contact";
    p.append(a, ".");
    out.append(p);
    ink?.hit(99, x, y);
    return;
  }
  out.append(el("p", "Incoming."));
  await ink?.hit(found[0].id, x, y);
  if (turn !== round) return;
  out.replaceChildren();
  const f = found[0], line = el("p");
  line.append(el("strong", `Caught: ${f.name}`), " ", el("span", f.cwe, "cwe"));
  const p = el("p");
  p.append(marked(text, f.start, f.end));
  out.append(line, p, el("p", f.why + (found.length > 1 ? ` Also caught: ${found.slice(1).map((g) => g.name).join(", ")}.` : "")));
  evidence(text, f);
  if (mine) $("evidence-title").textContent = "The evidence for your last shot";
  found.slice(1).forEach((g, i) => setTimeout(() => ink?.hit(g.id, x, y), i * 260));
}

const ammo = EXAMPLES.map(([name, text]) => {
  const b = el("button", name);
  b.type = "button";
  b.setAttribute("aria-pressed", "false");
  b.addEventListener("click", () => { payload.value = text; press(); fire(); });
  $("ammo").append(b);
  return b;
});
const press = () => ammo.forEach((b, i) => b.setAttribute("aria-pressed", String(EXAMPLES[i][1] === payload.value)));
payload.addEventListener("input", press);
$("attack").addEventListener("submit", (e) => { e.preventDefault(); fire(); });
$("replay").addEventListener("click", () => {
  payload.value = shown;
  press();
  $("top").scrollIntoView();
  setTimeout(fire, still.matches ? 0 : 700);
});
press();
evidence(EXAMPLES[0][1], detect(EXAMPLES[0][1])[0]);

// If nobody touches the page, it shows what it does: three shots, then it waits.
if (ink && !still.matches) {
  let mine = false, typing = null;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Whoever interrupts gets the whole attack in the box, not half of it.
  const stop = () => { mine = true; if (typing) { payload.value = typing; press(); } $("verdict").setAttribute("aria-live", "polite"); };
  for (const kind of ["pointerdown", "keydown", "focusin"]) addEventListener(kind, stop, { once: true, capture: true });
  (async () => {
    $("verdict").setAttribute("aria-live", "off");
    await wait(2600);
    for (const n of [1, 7, 0]) {
      const text = EXAMPLES[n][1];
      typing = text;
      for (let i = 1; i <= text.length; i++) {
        if (mine) return;
        while (!ink.live || document.hidden) { await wait(400); if (mine) return; }
        payload.value = text.slice(0, i);
        await wait(38);
      }
      typing = null;
      press();
      await wait(350);
      if (mine) return;
      $("fire").classList.add("down");
      fire(undefined, undefined, false);
      await wait(180);
      $("fire").classList.remove("down");
      await wait(4200);
    }
    stop();
  })();
}

// ── Things that move once, when you reach them ─────────────────────────────
document.querySelectorAll(".bars i").forEach((bar, i) => (bar.style.transitionDelay = `${i * 45}ms`));
{
  const seen = new IntersectionObserver((all) => {
    for (const e of all) if (e.isIntersecting) { e.target.classList.add("in"); seen.unobserve(e.target); }
  }, { rootMargin: "0px 0px -12% 0px" });
  document.querySelectorAll("h2, .tally").forEach((n) => seen.observe(n));
}

// ── netmon: one small network ───────────────────────────────────────────────
{
  const ROUTER = 1, LAPTOP = 23, PHONE = 42;
  const table = alloc(64 * 4);
  new Uint32Array(wasm.memory.buffer, table, 64).fill(0);
  const hear = (ip, card) => wasm.engine_arp(table, 64, ip, card);
  [ROUTER, LAPTOP, PHONE].forEach((n) => hear(n, n));
  let bad = false;

  // The route is a wire with a middle. Spoofing pulls the middle down to the laptop.
  const route = $("route"), packets = Array.from({ length: 5 }, () => {
    const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    c.setAttribute("r", 6);
    $("packets").append(c);
    return c;
  });
  let mid = 60, to = 60, speed = 0, shownLan = false, last = 0, clock = 0;
  const place = () => {
    route.setAttribute("d", `M90 60 L280 ${mid} L470 60`);
    packets.forEach((c, i) => {
      const t = (clock + i / packets.length) % 1, half = t < 0.5 ? t * 2 : 2 - t * 2;
      c.setAttribute("cx", 90 + 380 * t);
      c.setAttribute("cy", 60 + (mid - 60) * half);
    });
  };
  const run = (now) => {
    const dt = Math.min((now - last) / 16.667, 2);
    last = now;
    clock = (clock + dt * 0.0055) % 1;
    speed = (speed + (to - mid) * 0.045 * dt) * (1 - 0.16 * dt);
    mid += speed * dt;
    place();
    if (shownLan) requestAnimationFrame(run);
  };
  const bend = (y) => {
    to = y;
    if (still.matches) { mid = y; place(); }
  };
  place();
  if (!still.matches) new IntersectionObserver(([e]) => {
    const start = e.isIntersecting && !shownLan;
    shownLan = e.isIntersecting;
    if (start) { last = performance.now(); requestAnimationFrame(run); }
  }).observe($("lan"));

  $("spoof").addEventListener("click", () => {
    bad = !bad;
    const alarm = hear(ROUTER, bad ? LAPTOP : ROUTER);
    $("lan").classList.toggle("spoofed", bad);
    bend(bad ? 190 : 60);
    $("spoof").textContent = bad ? "Restore the router" : "Spoof the router";
    const says = $("arp-says");
    says.classList.toggle("bad", alarm === 2);
    says.textContent = alarm === 2
      ? "ARP spoofing. The router’s address moved to a card that already answers for the laptop, so the phone’s traffic now passes through it."
      : "The router’s address is back on its own card. Traffic goes straight there again.";
  });
}

// ── JWTAuditor ──────────────────────────────────────────────────────────────
{
  const WEAK = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.XbPfbIHMI6arZ3Y922BhjWgQzWXcXNrz0ogtVhfEd2o";
  const token = $("token");
  const audit = () => {
    $("audit-says").replaceChildren(...lines(ask(wasm.engine_audit, token.value)).map(([level, why], i) => {
      const li = el("li", null, level);
      li.style.animationDelay = `${i * 110}ms`;
      li.append(el("b", level[0] + level.slice(1).toLowerCase()), el("span", why));
      return li;
    }));
  };
  $("audit").addEventListener("click", audit);
  $("weak").addEventListener("click", () => { token.value = WEAK; audit(); });
  $("unsigned").addEventListener("click", () => { token.value = EXAMPLES[5][1]; audit(); });
  token.value = WEAK;
}

// ── Sigma ───────────────────────────────────────────────────────────────────
{
  const RULES = [, "PsExec service created, T1021.002", "Suspicious PowerShell, T1059.001", "Anomalous DNS, T1071.004", "LSASS credential dumping, T1003.001"];
  const cache = {};
  let scan = 0;
  const run = async (name, quick) => {
    const turn = ++scan;
    $("baseline").setAttribute("aria-pressed", String(name === "baseline"));
    $("planted").setAttribute("aria-pressed", String(name === "attack"));
    const says = $("sigma-says");
    try {
      cache[name] ??= (await (await fetch(`logs/${name}.jsonl`)).text()).split("\n").filter((l) => l.trim());
    } catch {
      says.textContent = "The log didn’t load. Check your connection and press the button again.";
      return;
    }
    if (turn !== scan) return;
    let alerts = 0;
    const rows = cache[name].map((l) => {
      const n = ask(wasm.engine_sigma, l, 0), li = el("li");
      if (n) { alerts++; li.append(el("strong", RULES[n])); li.dataset.hit = ""; }
      const { Timestamp, ...rest } = JSON.parse(l);
      li.append(Object.entries(rest).map(([k, v]) => `${k}: ${v}`).join("  "));
      return li;
    });
    $("log").replaceChildren(...rows);
    // Read the log the way the rules do: one event at a time.
    if (!quick && !still.matches) {
      says.textContent = "Scanning.";
      for (const li of rows) {
        li.classList.add("reading");
        await new Promise((r) => setTimeout(r, 95));
        if (turn !== scan) return;
        li.classList.remove("reading");
        if ("hit" in li.dataset) li.classList.add("hit");
      }
    } else rows.forEach((li) => "hit" in li.dataset && li.classList.add("hit"));
    says.textContent = `${cache[name].length} events, ${alerts || "no"} alerts.` + (alerts ? " Every planted event was caught." : " The rules stay quiet on normal admin work.");
  };
  $("baseline").addEventListener("click", () => run("baseline"));
  $("planted").addEventListener("click", () => run("attack"));
  run("baseline", true);
}
