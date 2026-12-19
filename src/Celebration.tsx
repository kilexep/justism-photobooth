import { useEffect, useRef } from 'react';

const colors = ['#ffb42f', '#ff5b79', '#f9ef52', '#42d9c8', '#587eff', '#be75ff', '#99ea57', '#ff824c'];
const duration = 3.2;

function makeConfetti() {
  return [-1, 1].flatMap((side) => Array.from({ length: 72 }, () => ({
    x: side === -1 ? .025 : .975,
    y: .94 + Math.random() * .06,
    vx: -side * (.16 + Math.random() * .72),
    vy: -(1.05 + Math.random() * .86),
    delay: Math.random() * .17,
    width: 5 + Math.random() * 8,
    height: 8 + Math.random() * 14,
    rotation: Math.random() * Math.PI * 2,
    spin: (Math.random() - .5) * 12,
    color: colors[Math.floor(Math.random() * colors.length)],
  })));
}

export default function Celebration() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      canvas.hidden = true;
      return;
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    const particles = makeConfetti();
    const started = performance.now();
    let frame = 0;
    let width = 0;
    let height = 0;

    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      width = bounds.width;
      height = bounds.height;
      const scale = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
    };
    const finish = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      canvas.hidden = true;
      canvas.width = 0;
      canvas.height = 0;
    };
    const draw = (now: number) => {
      const elapsed = (now - started) / 1000;
      if (elapsed >= duration) { finish(); return; }
      context.clearRect(0, 0, width, height);
      context.globalAlpha = Math.min(1, (duration - elapsed) * 2);
      for (const paper of particles) {
        const time = elapsed - paper.delay;
        if (time < 0) continue;
        const x = width * (paper.x + paper.vx * (1 - Math.exp(-.8 * time)) / .8);
        const y = height * (paper.y + paper.vy * time + .8 * time * time);
        context.save();
        context.translate(x, y);
        context.rotate(paper.rotation + paper.spin * time);
        context.scale(Math.cos(paper.rotation + time * 7), 1);
        context.fillStyle = paper.color;
        context.fillRect(-paper.width / 2, -paper.height / 2, paper.width, paper.height);
        context.restore();
      }
      frame = requestAnimationFrame(draw);
    };
    resize();
    window.addEventListener('resize', resize);
    frame = requestAnimationFrame(draw);
    return finish;
  }, []);

  return <canvas ref={ref} className="celebration-confetti" data-testid="confetti" aria-hidden="true" />;
}
