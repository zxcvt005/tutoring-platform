"use client";

import { useEffect, useRef } from "react";

type Flake = {
  x: number;
  y: number;
  r: number;
  speed: number;
  wind: number;
  phase: number;
  spin: number;
  alpha: number;
};

type Phase = "accumulate" | "plow" | "pause";

const PLOW_SRC = "/images/seasonal/snowplow.png";
const PLOW_WIDTH = 112;
const PLOW_HEIGHT = 78;

function prefersReducedMotion() {
  if (typeof window === "undefined") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isMobileViewport() {
  if (typeof window === "undefined") return true;
  return window.matchMedia("(max-width: 767px)").matches;
}

function buildDriftPath(width: number, height: number, seed: number) {
  if (height < 2 || width < 2) return "";
  const bumps = Math.max(6, Math.round(width / 70));
  let d = `M0 ${height + 10}`;
  d += ` L0 ${Math.max(3, height * 0.42)}`;
  for (let i = 0; i <= bumps; i++) {
    const x = (i / bumps) * width;
    const wobble =
      Math.sin(i * 1.55 + seed) * height * 0.28 +
      Math.cos(i * 0.85 + seed * 1.4) * height * 0.14;
    const y = Math.max(2, height * 0.22 + wobble);
    const cx = x - width / bumps / 2;
    if (i === 0) d += ` L${x.toFixed(1)} ${y.toFixed(1)}`;
    else {
      d += ` Q${cx.toFixed(1)} ${(y + height * 0.18).toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`;
    }
  }
  d += ` L${width} ${Math.max(3, height * 0.4)} L${width} ${height + 10} Z`;
  return d;
}

/**
 * Зимний декор кабинетов: снегопад + сугробы у низа viewport + PNG-снегоуборщик.
 * Только визуал; один экземпляр на CabinetShell.
 */
export function WinterDecor() {
  const snowCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const driftSvgRef = useRef<SVGPathElement | null>(null);
  const driftSvgSoftRef = useRef<SVGPathElement | null>(null);
  const driftWrapRef = useRef<SVGSVGElement | null>(null);
  const plowRef = useRef<HTMLImageElement | null>(null);
  const layerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const snowCanvas = snowCanvasRef.current;
    const driftPath = driftSvgRef.current;
    const driftSoft = driftSvgSoftRef.current;
    const driftWrap = driftWrapRef.current;
    const plowEl = plowRef.current;
    if (!snowCanvas || !driftPath || !driftSoft || !driftWrap || !plowEl) {
      return;
    }

    const snowCtx = snowCanvas.getContext("2d", { alpha: true });
    if (!snowCtx) return;

    let reduced = prefersReducedMotion();
    let mobile = isMobileViewport();
    let visible = document.visibilityState === "visible";
    let running = true;
    let snowRaf = 0;
    let cycleRaf = 0;
    let lastSnowTs = performance.now();
    let lastCycleTs = performance.now();

    const flakes: Flake[] = [];
    const seed = Math.random() * Math.PI * 2;

    const flakeCount = () => (reduced ? 0 : mobile ? 32 : 56);
    const maxDrift = () => (mobile ? 34 : 48);
    const accumulateRate = () => (mobile ? 1.35 : 1.85);
    const plowSpeed = () => (mobile ? 105 : 135);

    const spawn = (partial = false): Flake => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      return {
        x: Math.random() * w,
        y: partial ? Math.random() * h : -12 - Math.random() * 60,
        r: mobile ? 1.6 + Math.random() * 2.4 : 2 + Math.random() * 3.2,
        speed: 38 + Math.random() * 52,
        wind: (Math.random() - 0.5) * 28,
        phase: Math.random() * Math.PI * 2,
        spin: 0.6 + Math.random() * 1.4,
        alpha: 0.42 + Math.random() * 0.45,
      };
    };

    const resizeSnow = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      snowCanvas.width = Math.floor(w * dpr);
      snowCanvas.height = Math.floor(h * dpr);
      snowCanvas.style.width = `${w}px`;
      snowCanvas.style.height = `${h}px`;
      snowCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const syncFlakes = () => {
      const target = flakeCount();
      while (flakes.length < target) flakes.push(spawn(true));
      if (flakes.length > target) flakes.length = target;
    };

    resizeSnow();
    syncFlakes();

    const drawFlake = (f: Flake) => {
      // Мягкое ядро + лёгкий ореол — читается на светлом фоне Неодин
      snowCtx.beginPath();
      snowCtx.fillStyle = `rgba(210, 228, 245, ${f.alpha * 0.35})`;
      snowCtx.arc(f.x, f.y, f.r * 1.7, 0, Math.PI * 2);
      snowCtx.fill();
      snowCtx.beginPath();
      snowCtx.fillStyle = `rgba(255, 255, 255, ${f.alpha})`;
      snowCtx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      snowCtx.fill();
    };

    const tickSnow = (ts: number) => {
      if (!running) return;
      snowRaf = requestAnimationFrame(tickSnow);
      const w = window.innerWidth;
      const h = window.innerHeight;

      if (!visible || reduced) {
        snowCtx.clearRect(0, 0, w, h);
        lastSnowTs = ts;
        return;
      }

      const dt = Math.min(0.05, (ts - lastSnowTs) / 1000);
      lastSnowTs = ts;
      snowCtx.clearRect(0, 0, w, h);
      syncFlakes();

      for (const f of flakes) {
        f.phase += dt * f.spin;
        f.y += f.speed * dt;
        f.x += Math.sin(f.phase) * f.wind * dt;
        if (f.y > h + 16) {
          const next = spawn(false);
          f.x = next.x;
          f.y = -10 - Math.random() * 30;
          f.r = next.r;
          f.speed = next.speed;
          f.wind = next.wind;
          f.alpha = next.alpha;
          f.spin = next.spin;
        }
        if (f.x < -20) f.x = w + 20;
        if (f.x > w + 20) f.x = -20;
        drawFlake(f);
      }
    };

    // Drift + plow — без setState, только DOM
    let phase: Phase = reduced ? "pause" : "accumulate";
    let driftH = reduced ? 8 : 12;
    let clearedX = 0;
    let plowX = -PLOW_WIDTH - 24;
    let pauseLeft = 0;
    let plowShown = false;

    const updateDriftDom = () => {
      const w = window.innerWidth;
      const remaining = Math.max(0, w - clearedX);
      const h = Math.max(driftH, 0);
      if (h < 1.5 || remaining < 8) {
        driftWrap.style.opacity = "0";
        return;
      }
      driftWrap.style.opacity = "1";
      driftWrap.style.left = `${clearedX}px`;
      driftWrap.style.width = `${remaining}px`;
      driftWrap.style.height = `${h + 10}px`;
      driftWrap.setAttribute("viewBox", `0 0 ${remaining} ${h + 10}`);
      const d = buildDriftPath(remaining, Math.max(h, 1), seed);
      driftPath.setAttribute("d", d);
      driftSoft.setAttribute("d", d);
    };

    const updatePlowDom = () => {
      if (!plowShown) {
        plowEl.style.opacity = "0";
        plowEl.style.transform = `translate3d(${-PLOW_WIDTH - 40}px, 0, 0)`;
        return;
      }
      plowEl.style.opacity = "1";
      plowEl.style.transform = `translate3d(${plowX}px, 0, 0)`;
    };

    if (reduced) {
      updateDriftDom();
      updatePlowDom();
    }

    const tickCycle = (ts: number) => {
      if (!running) return;
      cycleRaf = requestAnimationFrame(tickCycle);
      if (!visible) {
        lastCycleTs = ts;
        return;
      }
      if (reduced) {
        lastCycleTs = ts;
        return;
      }

      const dt = Math.min(0.05, (ts - lastCycleTs) / 1000);
      lastCycleTs = ts;
      const w = window.innerWidth;
      const maxH = maxDrift();

      if (phase === "accumulate") {
        driftH = Math.min(maxH, driftH + accumulateRate() * dt);
        clearedX = 0;
        plowShown = false;
        updateDriftDom();
        updatePlowDom();
        if (driftH >= maxH - 0.15) {
          phase = "plow";
          plowX = -PLOW_WIDTH - 24;
          plowShown = true;
          updatePlowDom();
        }
      } else if (phase === "plow") {
        plowX += plowSpeed() * dt;
        // Лезвие ковша чуть впереди корпуса
        const blade = plowX + PLOW_WIDTH * 0.72;
        clearedX = Math.max(clearedX, blade);
        const progress = Math.min(1, clearedX / Math.max(1, w));
        driftH = maxH * (1 - progress * 0.97);
        updateDriftDom();
        updatePlowDom();
        if (plowX > w + 40) {
          phase = "pause";
          pauseLeft = 2.2;
          plowShown = false;
          driftH = 0;
          clearedX = 0;
          updateDriftDom();
          updatePlowDom();
        }
      } else {
        pauseLeft -= dt;
        if (pauseLeft <= 0) {
          phase = "accumulate";
          driftH = 8;
          clearedX = 0;
          updateDriftDom();
        }
      }
    };

    const onVisibility = () => {
      visible = document.visibilityState === "visible";
      if (visible) {
        lastSnowTs = performance.now();
        lastCycleTs = performance.now();
      }
    };
    const onResize = () => {
      mobile = isMobileViewport();
      reduced = prefersReducedMotion();
      resizeSnow();
      syncFlakes();
      updateDriftDom();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", onResize);
    snowRaf = requestAnimationFrame(tickSnow);
    cycleRaf = requestAnimationFrame(tickCycle);
    updateDriftDom();
    updatePlowDom();

    return () => {
      running = false;
      cancelAnimationFrame(snowRaf);
      cancelAnimationFrame(cycleRaf);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
      flakes.length = 0;
    };
  }, []);

  return (
    <div
      ref={layerRef}
      aria-hidden
      className="pointer-events-none fixed inset-0 z-[12] overflow-hidden"
    >
      <canvas ref={snowCanvasRef} className="absolute inset-0 h-full w-full" />

      <div className="absolute inset-x-0 bottom-0 h-28 max-md:h-24">
        <svg
          ref={driftWrapRef}
          className="absolute bottom-0"
          style={{ left: 0, width: "100%", height: 20, opacity: 0 }}
          preserveAspectRatio="none"
        >
          <path ref={driftSvgRef} fill="rgba(255,255,255,0.9)" />
          <path
            ref={driftSvgSoftRef}
            fill="rgba(220,234,248,0.55)"
            transform="translate(0, 2)"
          />
        </svg>

        <img
          ref={plowRef}
          src={PLOW_SRC}
          alt=""
          width={PLOW_WIDTH}
          height={PLOW_HEIGHT}
          draggable={false}
          className="absolute bottom-0 will-change-transform"
          style={{
            width: PLOW_WIDTH,
            height: PLOW_HEIGHT,
            opacity: 0,
            transform: `translate3d(${-PLOW_WIDTH - 40}px, 0, 0)`,
          }}
        />
      </div>
    </div>
  );
}
