(function () {
  "use strict";
  var C = window.NON_HUB || {};
  var EV = C.event || {};
  var CACHE_KEY = "nonhub_count";
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function get(obj, path) { return path.split(".").reduce(function (o, k) { return o == null ? undefined : o[k]; }, obj); }
  function fmt(n) { return Number(n).toLocaleString("en-IN"); }

  /* ---------- Fill text from config ---------- */
  $all("[data-config]").forEach(function (el) {
    var v = get(C, el.getAttribute("data-config"));
    if (v) el.textContent = v;
  });
  $all("[data-year]").forEach(function (el) { el.textContent = new Date().getFullYear(); });
  $all("[data-contact]").forEach(function (el) {
    var type = el.getAttribute("data-contact");
    var v = (C.contact || {})[type];
    if (!v) { el.hidden = true; return; }
    var a = document.createElement("a");
    a.href = type === "email" ? "mailto:" + v : "tel:" + v.replace(/\s+/g, "");
    a.textContent = v;
    el.appendChild(a);
  });

  /* ---------- Masters (from config) ---------- */
  var grid = document.getElementById("mastersGrid");
  if (grid && Array.isArray(C.masters) && C.masters.length) {
    grid.textContent = "";
    C.masters.forEach(function (m) {
      if (!m || !m.name) return;
      var card = document.createElement(m.link ? "a" : "div");
      card.className = "master glass";
      card.setAttribute("data-spot", "");
      if (m.link) { card.href = m.link; card.target = "_blank"; card.rel = "noopener"; }
      var ph = document.createElement("div");
      ph.className = "master__photo";
      if (m.photo) {
        var img = document.createElement("img");
        img.src = m.photo; img.alt = m.name; img.loading = "lazy";
        ph.appendChild(img);
      } else {
        ph.textContent = m.name.split(/\s+/).map(function (w) { return w[0]; }).join("").slice(0, 2).toUpperCase();
      }
      var h = document.createElement("h4"); h.textContent = m.name;
      card.appendChild(ph); card.appendChild(h);
      if (m.role) { var r = document.createElement("p"); r.textContent = m.role; card.appendChild(r); }
      if (m.focus) { var f = document.createElement("p"); f.className = "master__focus"; f.textContent = m.focus; card.appendChild(f); }
      grid.appendChild(card);
    });
  }

  /* ---------- Register buttons → Google Form ---------- */
  var formUrl = C.formUrl || "#";
  if (/REPLACE/i.test(formUrl)) console.warn("[NON HUB] Set formUrl in assets/js/config.js");
  $all("[data-register]").forEach(function (a) { a.href = formUrl; a.rel = "noopener"; });

  /* ---------- Nav: mobile menu, scrolled state, active section ---------- */
  var nav = document.getElementById("nav");
  var toggle = document.getElementById("navToggle");
  var links = document.getElementById("navLinks");
  if (toggle && links) {
    var setOpen = function (open) {
      links.classList.toggle("is-open", open);
      nav.classList.toggle("is-open", open);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    };
    toggle.addEventListener("click", function () { setOpen(!links.classList.contains("is-open")); });
    links.addEventListener("click", function (e) { if (e.target.tagName === "A") setOpen(false); });
  }

  var progress = document.getElementById("progress");
  function onScroll() {
    var y = window.scrollY;
    if (nav) nav.classList.toggle("is-scrolled", y > 20);
    if (progress) {
      var max = document.documentElement.scrollHeight - window.innerHeight;
      progress.style.transform = "scaleX(" + (max > 0 ? Math.min(y / max, 1) : 0) + ")";
    }
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // Highlight the menu link for the section in view
  if (links) {
    var navItems = $all("a[href^='#']", links).map(function (a) {
      return { a: a, el: document.getElementById(a.getAttribute("href").slice(1)) };
    }).filter(function (x) { return x.el; });
    var setActive = function () {
      var line = window.innerHeight * 0.4, cur = null;
      navItems.forEach(function (x) { if (x.el.getBoundingClientRect().top <= line) cur = x; });
      if (cur && cur.el.getBoundingClientRect().bottom < line) cur = null;
      navItems.forEach(function (x) { x.a.classList.toggle("is-active", x === cur); });
    };
    window.addEventListener("scroll", setActive, { passive: true });
    window.addEventListener("resize", setActive);
    setActive();
  }

  /* ---------- Registration counter ---------- */
  var counterEls = $all("[data-counter]");
  var current = 0;

  function paint(n) { counterEls.forEach(function (el) { el.textContent = fmt(n); }); }

  function animateTo(target) {
    var start = current, t0 = null, dur = reduceMotion ? 0 : 1200;
    current = target;
    if (start === target || !dur) { paint(target); return; }
    function step(ts) {
      if (!t0) t0 = ts;
      var p = Math.min((ts - t0) / dur, 1);
      paint(Math.round(start + (target - start) * (1 - Math.pow(1 - p, 3))));
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function renderSeats(count) {
    var limit = Number(C.seatLimit) || 0;
    if (!limit) { $all("[data-seats-wrap]").forEach(function (el) { el.hidden = true; }); return; }
    var left = Math.max(limit - count, 0);
    $all("[data-seats-left]").forEach(function (el) { el.textContent = fmt(left); });
    $all("[data-seat-limit]").forEach(function (el) { el.textContent = fmt(limit); });
    $all("[data-progress]").forEach(function (el) { el.style.width = Math.min(count / limit * 100, 100).toFixed(1) + "%"; });
    if (left === 0) {
      $all("[data-register]").forEach(function (a) {
        if (!a.dataset.full) { a.dataset.full = "1"; a.textContent = "Seats full — join the waitlist"; }
      });
    }
  }

  function setCount(n) {
    n = Math.max(0, Math.floor(Number(n) || 0));
    animateTo(n);
    renderSeats(n);
    $all("[data-hide-zero]").forEach(function (el) { el.hidden = n === 0; });
    try { localStorage.setItem(CACHE_KEY, String(n)); } catch (e) {}
  }

  function fetchCount() {
    if (!C.counterEndpoint) return Promise.resolve(Number(C.fallbackCount) || 0);
    var url = C.counterEndpoint + (C.counterEndpoint.indexOf("?") > -1 ? "&" : "?") + "action=count&t=" + Date.now();
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function (d) {
      if (!d || typeof d.count !== "number") throw new Error("Bad response");
      return d.count;
    });
  }

  function refresh() {
    return fetchCount().then(setCount).catch(function (err) {
      console.warn("[NON HUB] Counter unavailable:", err.message);
      if (!current) setCount(Number(C.fallbackCount) || 0);
    });
  }

  if (counterEls.length) {
    var cached = null;
    try { cached = localStorage.getItem(CACHE_KEY); } catch (e) {}
    if (cached !== null && C.counterEndpoint) { current = Number(cached) || 0; paint(current); renderSeats(current); }
    refresh();
    var every = Math.max(Number(C.refreshSeconds) || 60, 15) * 1000;
    setInterval(function () { if (!document.hidden) refresh(); }, every);
  }

  /* ---------- Countdowns ---------- */
  var cds = $all("[data-countdown]");
  if (cds.length && EV.startISO) {
    var start = new Date(EV.startISO).getTime();
    var end = EV.endISO ? new Date(EV.endISO).getTime() : start;
    var pad = function (n) { return String(n).padStart(2, "0"); };
    var tick = function () {
      var now = Date.now(), diff = Math.max(Math.floor((start - now) / 1000), 0);
      var vals = { d: pad(Math.floor(diff / 86400)), h: pad(Math.floor(diff % 86400 / 3600)), m: pad(Math.floor(diff % 3600 / 60)), s: pad(diff % 60) };
      cds.forEach(function (cd) {
        Object.keys(vals).forEach(function (k) { var el = cd.querySelector('[data-cd="' + k + '"]'); if (el) el.textContent = vals[k]; });
        var label = cd.querySelector("[data-cd-label]");
        if (label && now >= start) label.textContent = now <= end ? "NON HUB is live now" : "That's a wrap — see you at the next one";
      });
      return now < start;
    };
    if (tick()) { var iv = setInterval(function () { if (!tick()) clearInterval(iv); }, 1000); }
  }

  /* ---------- Reactive effects ---------- */
  // Cursor spotlight on cards
  if (finePointer) {
    document.addEventListener("pointermove", function (e) {
      var el = e.target.closest && e.target.closest("[data-spot]");
      if (!el) return;
      var r = el.getBoundingClientRect();
      el.style.setProperty("--mx", (e.clientX - r.left) + "px");
      el.style.setProperty("--my", (e.clientY - r.top) + "px");
    }, { passive: true });
  }

  // 3D tilt on the ticket
  if (finePointer && !reduceMotion) {
    $all("[data-tilt]").forEach(function (el) {
      el.addEventListener("pointermove", function (e) {
        var r = el.getBoundingClientRect();
        var x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
        el.style.transform = "rotateY(" + (x * 10).toFixed(2) + "deg) rotateX(" + (-y * 10).toFixed(2) + "deg)";
      });
      el.addEventListener("pointerleave", function () { el.style.transform = ""; });
    });

    // Magnetic buttons
    $all("[data-magnetic]").forEach(function (el) {
      el.addEventListener("pointermove", function (e) {
        var r = el.getBoundingClientRect();
        var x = e.clientX - (r.left + r.width / 2), y = e.clientY - (r.top + r.height / 2);
        el.style.transform = "translate(" + (x * .1).toFixed(1) + "px," + (y * .2).toFixed(1) + "px)";
      });
      el.addEventListener("pointerleave", function () { el.style.transform = ""; });
    });
  }

  // Reveal on scroll, staggered within each group
  if ("IntersectionObserver" in window && !reduceMotion) {
    var targets = $all("main .card, main .master, main .section__head, main .split__head");
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("is-in"); io.unobserve(e.target); } });
    }, { threshold: 0.12 });
    targets.forEach(function (el) {
      var sibs = el.parentElement ? Array.prototype.indexOf.call(el.parentElement.children, el) : 0;
      el.style.setProperty("--d", Math.min(sibs, 5) * 0.07 + "s");
      el.classList.add("reveal");
      io.observe(el);
    });
  }

  /* Exposed for the confirmation page and for testing */
  window.NON_HUB_API = { fetchCount: fetchCount, refresh: refresh, setCount: setCount };
})();
