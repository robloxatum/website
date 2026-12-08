// A small canvas particle engine for the Epic raffle spin: sparks off the
// wheel, confetti cannons, firework bursts and gently falling confetti. One
// canvas, one animation loop that only runs while something is on screen, and
// a hard cap on particles so it stays smooth on a laptop driving a projector.

const MAX_PARTICLES = 650;
// Confetti in the club's yellow and navy (light and dark of each, so the navy
// still shows against the dark page as it turns).
const CONFETTI = [
  ["#f0c413", "#fff1a6"],
  ["#f6d23f", "#fff7cc"],
  ["#d9a90a", "#ffe066"],
  ["#163956", "#6f9fd0"],
  ["#0b2a4a", "#4f7fb2"],
  ["#2b6a9e", "#9cc6ee"],
];
const SPARK = ["#fff6d0", "#ffd34d", "#ffb020", "#ffffff"];
const FIREWORK = ["#f0c413", "#ffe680", "#ffffff", "#6fb4ff", "#ffcf3a"];

type Kind = "confetti" | "spark" | "ember";
type Particle = {
  kind: Kind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  color: string;
  shade: string;
  rot: number;
  spin: number;
  flip: number;
  flipSpeed: number;
  drag: number;
  gravity: number;
};

const pick = <T,>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)];
const rand = (a: number, b: number) => a + Math.random() * (b - a);

export class EpicParticles {
  private ctx: CanvasRenderingContext2D;
  private parts: Particle[] = [];
  private frame = 0;
  private last = 0;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private drizzleUntil = 0;
  private drizzleCarry = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
    this.resize();
  }

  resize() {
    // Sharp enough on a retina laptop, without filling 4x the pixels.
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
  }

  private add(p: Omit<Particle, "age">) {
    if (this.parts.length >= MAX_PARTICLES) return;
    this.parts.push({ ...p, age: 0 });
    this.start();
  }

  /** Sparks thrown off the rim of a wheel turning clockwise. `strength` 0 to 1. */
  sparks(cx: number, cy: number, r: number, strength: number) {
    const n = Math.round(strength * 5 + Math.random());
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const speed = rand(250, 650) * (0.4 + strength);
      // Along the rim (clockwise) and a little outwards.
      const vx = -Math.sin(a) * speed + Math.cos(a) * speed * 0.35;
      const vy = Math.cos(a) * speed + Math.sin(a) * speed * 0.35;
      this.add({
        kind: "spark",
        x: cx + Math.cos(a) * r,
        y: cy + Math.sin(a) * r,
        vx,
        vy,
        life: rand(0.25, 0.6),
        size: rand(1.5, 3),
        color: pick(SPARK),
        shade: "",
        rot: 0,
        spin: 0,
        flip: 0,
        flipSpeed: 0,
        drag: 2.2,
        gravity: 700,
      });
    }
  }

  /** Sparks off both sides of a box (the name reel). */
  sideSparks(rect: DOMRect, strength: number) {
    const n = Math.round(strength * 4 + Math.random());
    for (let i = 0; i < n; i++) {
      const left = Math.random() < 0.5;
      this.add({
        kind: "spark",
        x: left ? rect.left : rect.right,
        y: rect.top + rect.height * rand(0.35, 0.65),
        vx: (left ? -1 : 1) * rand(200, 600) * (0.4 + strength),
        vy: rand(-350, 100),
        life: rand(0.25, 0.55),
        size: rand(1.5, 3),
        color: pick(SPARK),
        shade: "",
        rot: 0,
        spin: 0,
        flip: 0,
        flipSpeed: 0,
        drag: 2,
        gravity: 700,
      });
    }
  }

  private confetti(x: number, y: number, vx: number, vy: number) {
    const [color, shade] = pick(CONFETTI);
    const s = Math.min(this.w, this.h);
    this.add({
      kind: "confetti",
      x,
      y,
      vx,
      vy,
      life: rand(4, 6.5),
      size: rand(0.012, 0.02) * Math.max(s, 500),
      color,
      shade,
      rot: rand(0, Math.PI * 2),
      spin: rand(-8, 8),
      flip: rand(0, Math.PI * 2),
      flipSpeed: rand(6, 14),
      drag: 1.6,
      gravity: 520,
    });
  }

  /** Confetti cannons from both bottom corners, up and inwards. */
  cannons(perSide = 140) {
    const power = Math.max(this.h, 600);
    for (const side of [-1, 1]) {
      const x = side < 0 ? 0 : this.w;
      for (let i = 0; i < perSide; i++) {
        const a = rand(52, 78) * (Math.PI / 180); // from the floor
        const speed = rand(0.9, 1.7) * power;
        this.confetti(x + side * -rand(0, 20), this.h + rand(0, 20), -side * Math.cos(a) * speed, -Math.sin(a) * speed);
      }
    }
  }

  /** One firework: a ring of glowing embers at (x, y), or a random spot up top. */
  firework(x = rand(0.15, 0.85) * this.w, y = rand(0.12, 0.42) * this.h, count = 70) {
    const color = pick(FIREWORK);
    const speed = rand(0.28, 0.4) * Math.min(Math.max(this.w, 600), 1400);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + rand(-0.05, 0.05);
      const v = speed * rand(0.75, 1);
      this.add({
        kind: "ember",
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        life: rand(1, 1.5),
        size: rand(2, 3.2),
        color: Math.random() < 0.25 ? "#ffffff" : color,
        shade: "",
        rot: 0,
        spin: 0,
        flip: 0,
        flipSpeed: 0,
        drag: 2.4,
        gravity: 160,
      });
    }
  }

  /** Confetti falling gently from the top for `ms` milliseconds. */
  drizzle(ms: number) {
    this.drizzleUntil = performance.now() + ms;
    this.start();
  }

  /** Stop adding anything; what's on screen falls away. */
  stopDrizzle() {
    this.drizzleUntil = 0;
  }

  clear() {
    this.parts = [];
    this.drizzleUntil = 0;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.parts = [];
  }

  private start() {
    if (this.frame) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.step);
  }

  private step = (now: number) => {
    // A hidden tab or a slow frame: don't let everything jump.
    const dt = Math.min((now - this.last) / 1000, 1 / 20);
    this.last = now;

    if (now < this.drizzleUntil) {
      this.drizzleCarry += dt * 40;
      while (this.drizzleCarry >= 1) {
        this.drizzleCarry -= 1;
        this.confetti(rand(0, this.w), -20, rand(-40, 40), rand(40, 140));
      }
    }

    const { ctx } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    const alive: Particle[] = [];
    for (const p of this.parts) {
      p.age += dt;
      if (p.age >= p.life || p.y > this.h + 60) continue;
      const drag = Math.exp(-p.drag * dt);
      p.vx *= drag;
      p.vy = p.vy * drag + p.gravity * dt;
      if (p.kind === "confetti") {
        // Falling confetti drifts to a gentle flutter.
        p.vy = Math.min(p.vy, 170);
        p.vx += Math.sin(p.flip * 0.5) * 30 * dt;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
      p.flip += p.flipSpeed * dt;
      alive.push(p);
    }
    this.parts = alive;

    const d = this.dpr;
    // Confetti first (normal blending), then the glowing things on top.
    for (const p of alive) {
      if (p.kind !== "confetti") continue;
      const fade = Math.min(1, (p.life - p.age) / 0.6);
      const turn = Math.cos(p.flip);
      ctx.globalAlpha = fade;
      ctx.fillStyle = turn > 0.3 ? p.shade : p.color;
      const c = Math.cos(p.rot);
      const s = Math.sin(p.rot);
      ctx.setTransform(c * d, s * d, -s * turn * d, c * turn * d, p.x * d, p.y * d);
      ctx.fillRect(-p.size / 2, -p.size * 0.3, p.size, p.size * 0.6);
    }
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.globalCompositeOperation = "lighter";
    for (const p of alive) {
      if (p.kind === "confetti") continue;
      const fade = 1 - p.age / p.life;
      ctx.globalAlpha = fade;
      ctx.strokeStyle = p.color;
      ctx.fillStyle = p.color;
      if (p.kind === "spark") {
        // A short streak along its path.
        ctx.lineWidth = p.size;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03);
        ctx.stroke();
      } else {
        ctx.globalAlpha = fade * 0.25;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = fade;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;

    if (alive.length || now < this.drizzleUntil) this.frame = requestAnimationFrame(this.step);
    else this.frame = 0;
  };
}
