/* ============ Alex Play — снегопад (новогодняя настройка) ============ */
/* Лёгкий canvas-снег поверх страницы: pointer-events:none, не мешает кликам.
   Отключается, если в системе включено «уменьшить движение». */
(function () {
  var reduced = false;
  try {
    reduced = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  } catch (e) {}

  function start() {
    if (!document.body || document.getElementById("ny-snow")) return;

    var cv = document.createElement("canvas");
    cv.id = "ny-snow";
    cv.setAttribute("aria-hidden", "true");
    document.body.appendChild(cv);
    var ctx = cv.getContext("2d");
    if (!ctx) return;

    var W = 0, H = 0;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var flakes = [];

    function make(init) {
      return {
        x: Math.random() * W,
        y: init ? Math.random() * H : -8,
        r: 1 + Math.random() * 2.4,
        vy: 0.35 + Math.random() * 0.95,   /* скорость падения, px/кадр */
        ph: Math.random() * Math.PI * 2,
        sw: 0.4 + Math.random() * 1.1,     /* сила раскачки из-за ветра */
        a: 0.35 + Math.random() * 0.5      /* прозрачность */
      };
    }

    function resize() {
      W = window.innerWidth;
      H = window.innerHeight;
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      cv.style.width = W + "px";
      cv.style.height = H + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var n = Math.min(90, Math.max(30, Math.round((W * H) / 16000)));
      flakes = [];
      for (var i = 0; i < n; i++) flakes.push(make(true));
    }

    var last = 0;
    function frame(t) {
      if (!last) last = t;
      var dt = Math.min(50, t - last) / 16.7;
      last = t;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = "#fff";
      for (var i = 0; i < flakes.length; i++) {
        var f = flakes[i];
        f.y += f.vy * dt;
        f.ph += 0.02 * f.sw * dt;
        f.x += Math.sin(f.ph) * f.sw * dt;
        if (f.y > H + 8) { flakes[i] = make(false); continue; }
        if (f.x > W + 8) f.x = -8;
        else if (f.x < -8) f.x = W + 8;
        ctx.globalAlpha = f.a;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, 6.2832);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      requestAnimationFrame(frame);
    }

    resize();
    window.addEventListener("resize", resize);
    if (reduced) {
      /* «уменьшить движение»: снег есть, но лежит спокойно, без анимации */
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = "#fff";
      for (var j = 0; j < flakes.length; j++) {
        var s = flakes[j];
        ctx.globalAlpha = s.a;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, 6.2832);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      return;
    }
    requestAnimationFrame(frame);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
