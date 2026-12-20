(function () {
  "use strict";
  var C = window.NON_HUB || {};
  var EV = C.event || {};
  // store.js / api.js are shared modules; if one failed to load, keep the page working without them.
  var Store = window.NonHubStore || { getMotion: function () { return null; }, setMotion: function () {}, getCount: function () { return null; }, setCount: function () {}, capturePartner: function () { return ""; } };
  var Api = window.NonHubApi || { get: function () { return Promise.reject(new Error("network")); } };
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function get(obj, path) { return path.split(".").reduce(function (o, k) { return o == null ? undefined : o[k]; }, obj); }
  function fmt(n) { return Number(n).toLocaleString("en-IN"); }

  /* ---------- Community partner tracking link (?p=<code>) ---------- */
  // Remember which community sent this visitor (store.js keeps it 30 days), then tidy the address bar so the code
  // isn't copied along when the visitor shares the page.
  try {
    if (Store.capturePartner(location.search) && window.history && history.replaceState) {
      var q = location.search.replace(/([?&])p=[^&#]*&?/, "$1").replace(/[?&]$/, "");
      history.replaceState(null, "", location.pathname + q + location.hash);
    }
  } catch (e) {}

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
  // One Master → a large featured card (photo + name, role, company, date, online); several → a row of cards.
  var grid = document.getElementById("mastersGrid");
  var masters = Array.isArray(C.masters) ? C.masters.filter(function (m) { return m && m.name; }) : [];
  if (grid && masters.length) {
    grid.textContent = "";
    var single = masters.length === 1;
    grid.classList.toggle("masters--single", single);
    var tones = ["art-portrait--1", "art-portrait--2", "art-portrait--3", "art-portrait--4"];
    function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
    masters.forEach(function (m, i) {
      var card = el(m.link ? "a" : "article", "master" + (single ? " master--feature" : ""));
      if (m.link) { card.href = m.link; card.target = "_blank"; card.rel = "noopener"; }
      var ph = el("div", "master__photo" + (m.photo ? "" : " art-portrait " + tones[i % 4]));
      if (m.photo) {
        var img = el("img");
        img.src = m.photo; img.alt = m.name; img.loading = "lazy";
        ph.appendChild(img);
      } else {
        ph.appendChild(el("span", "master__initials", m.name.split(/\s+/).map(function (w) { return w[0]; }).join("").slice(0, 2).toUpperCase()));
      }
      var body = el("div", "master__body");
      if (m.session) body.appendChild(el("p", "master__session", m.session));
      var cap = el("h3", "master__cap");
      cap.appendChild(el("span", "master__name", m.name));
      if (m.role) cap.appendChild(el("span", "master__role", m.role));
      if (m.org) cap.appendChild(el("span", "master__org", m.org));
      body.appendChild(cap);
      if (m.focus) body.appendChild(el("p", "master__focus", m.focus));
      if (single) {
        var meta = el("ul", "master__meta");
        if (EV.dateLabel) meta.appendChild(el("li", "", EV.dateLabel));
        if (EV.city) meta.appendChild(el("li", "", EV.city));
        if (meta.children.length) body.appendChild(meta);
      }
      card.appendChild(ph); card.appendChild(body);
      grid.appendChild(card);
    });
  }

  /* ---------- Register buttons → Google Form ---------- */
  var registerUrl = C.registerUrl || "register.html";
  $all("[data-register]").forEach(function (a) { a.href = registerUrl; });

  /* ---------- Nav: mobile menu, scrolled state, active section ---------- */
  var toggle = document.getElementById("navToggle");
  var links = document.getElementById("navLinks");
  if (toggle && links) {
    var setOpen = function (open) {
      links.classList.toggle("is-open", open);
      document.body.classList.toggle("menu-open", open);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    };
    toggle.addEventListener("click", function () { setOpen(!links.classList.contains("is-open")); });
    links.addEventListener("click", function (e) { if (e.target.closest && e.target.closest("a")) setOpen(false); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && links.classList.contains("is-open")) { setOpen(false); toggle.focus(); }
    });
  }

  /* ---------- Pause motion (nav button): stops the tape, glows and live dots ---------- */
  var still = Store.getMotion() === "still";
  function paintMotion() {
    document.documentElement.classList.toggle("is-still", still);
    $all("[data-motion-toggle]").forEach(function (b) {
      b.setAttribute("aria-pressed", still ? "true" : "false");
      b.setAttribute("aria-label", still ? "Play motion" : "Pause motion");
      b.title = still ? "Play motion" : "Pause motion";
    });
  }
  $all("[data-motion-toggle]").forEach(function (b) {
    b.addEventListener("click", function () {
      still = !still;
      Store.setMotion(still ? "still" : "live");
      paintMotion();
    });
  });
  paintMotion();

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
    if (left === 0) {
      $all("[data-register]").forEach(function (a) {
        if (!a.dataset.full) { a.dataset.full = "1"; a.textContent = "Seats full: join the waitlist"; }
      });
    }
  }

  // A "0 students registered" line undercuts the page, so counter lines stay hidden until the count is 1 or more.
  function hideZero(n) { $all("[data-hide-zero]").forEach(function (el) { el.hidden = n < 1; }); }

  function setCount(n) {
    n = Math.max(0, Math.floor(Number(n) || 0));
    animateTo(n);
    renderSeats(n);
    hideZero(n);
    Store.setCount(n);
  }

  function fetchCount() {
    if (!C.counterEndpoint) return Promise.resolve(Number(C.fallbackCount) || 0);
    return Api.get({ action: "count", t: Date.now() }).then(function (d) {
      if (d && d.ok === false) throw new Error(d.error);
      if (!d || typeof d.count !== "number") throw new Error("Bad response");
      // register.js listens for this to learn which payment methods are on (d.payments).
      try { document.dispatchEvent(new CustomEvent("nonhub:count", { detail: d })); } catch (e) {}
      return d.count;
    });
  }

  // Polling is gentle on the free-tier backend: at most once a minute, never while the tab is hidden,
  // and it backs off (x2, up to 10 min) after errors. A visible tab refreshes when it comes back.
  var failures = 0, timer = null, lastOk = 0;
  function refresh() {
    return fetchCount().then(function (n) { failures = 0; lastOk = Date.now(); setCount(n); }).catch(function (err) {
      failures++;
      console.warn("[NON HUB] Counter unavailable:", err.message);
      if (!current) setCount(Number(C.fallbackCount) || 0);
    });
  }
  function every() {
    var base = Math.max(Number(C.refreshSeconds) || 60, 60) * 1000;
    return Math.min(base * Math.pow(2, Math.min(failures, 4)), 600000);
  }
  function schedule() {
    clearTimeout(timer);
    if (document.hidden) return;
    timer = setTimeout(function () { refresh().then(schedule); }, every());
  }

  if (counterEls.length) {
    var cached = Store.getCount();
    if (cached !== null && C.counterEndpoint) { current = Number(cached) || 0; paint(current); renderSeats(current); hideZero(current); }
    refresh().then(schedule);
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) { clearTimeout(timer); return; }
      if (Date.now() - lastOk > every()) refresh().then(schedule); else schedule();
    });
  }

  /* ---------- Countdowns ---------- */
  var cds = $all("[data-countdown]");
  if (cds.length && EV.startISO) {
    var start = new Date(EV.startISO).getTime();
    var end = EV.endISO ? new Date(EV.endISO).getTime() : start;
    var pad = function (n) { return String(n).padStart(2, "0"); };
    // While the start time isn't announced (event.timeTBA), count whole days to the date instead of d/h/m
    // to a made-up hour: "13 days to go", then "Today" on the day.
    if (EV.timeTBA) {
      var dayTick = function () {
        var now = Date.now(), days = Math.ceil((start - now) / 86400000);
        cds.forEach(function (cd) {
          var n = cd.querySelector(".cd-n"), label = cd.querySelector("[data-cd-label]");
          cd.classList.toggle("is-over", now > end);
          if (now > end) { if (label) label.textContent = "That's a wrap. See you at the next one"; if (n) n.textContent = ""; return; }
          if (label) label.textContent = days > 0 ? "" : "It's today";
          if (n) n.textContent = days > 1 ? days + " days to go" : days === 1 ? "Tomorrow" : (EV.timeLabel || "Today");
        });
      };
      dayTick();
      setInterval(dayTick, 60000);
      cds = [];
    }
    var tick = function () {
      var now = Date.now(), diff = Math.max(Math.floor((start - now) / 1000), 0);
      var vals = { d: pad(Math.floor(diff / 86400)), h: pad(Math.floor(diff % 86400 / 3600)), m: pad(Math.floor(diff % 3600 / 60)) };
      cds.forEach(function (cd) {
        Object.keys(vals).forEach(function (k) { var el = cd.querySelector('[data-cd="' + k + '"]'); if (el) el.textContent = vals[k]; });
        cd.classList.toggle("is-over", now >= start);
        var label = cd.querySelector("[data-cd-label]");
        if (label && now >= start) label.textContent = now <= end ? "NON HUB is live now" : "That's a wrap. See you at the next one";
      });
      return now < start;
    };
    if (cds.length && tick()) { var iv = setInterval(function () { if (!tick()) clearInterval(iv); }, 15000); }
  }

  /* Exposed for the confirmation page and for testing */
  window.NON_HUB_API = { fetchCount: fetchCount, refresh: refresh, setCount: setCount };
})();
