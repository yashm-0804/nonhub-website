/*
 * NON HUB — soft interface sounds, synthesised with the Web Audio API (no audio files).
 *   hover a button / link   faint blip
 *   click / tap             soft "tock"
 *   hover the entry pass    airy three-note shimmer
 *   scroll                  very quiet ticks, like scroll-wheel notches
 *   enter a new section     gentle two-note chime
 * Browsers only allow sound after the visitor's first click, tap or key press,
 * so nothing plays before that. A speaker button in the nav mutes everything;
 * the choice is remembered. Turn the feature off with soundEffects: false in config.js.
 */
(function () {
  "use strict";
  var C = window.NON_HUB || {};
  var Ctx = window.AudioContext || window.webkitAudioContext;
  if (C.soundEffects === false || !Ctx) return;

  var KEY = "nonhub_sound";
  var on = true;
  try { on = localStorage.getItem(KEY) !== "off"; } catch (e) {}
  var ac = null, master = null;

  function ensure() {
    if (!ac) {
      ac = new Ctx();
      var soften = ac.createBiquadFilter();
      soften.type = "lowpass"; soften.frequency.value = 6500;
      master = ac.createGain(); master.gain.value = 0.6;
      master.connect(soften); soften.connect(ac.destination);
    }
    if (ac.state === "suspended") ac.resume();
  }
  function ready() { return on && ac && ac.state === "running"; }

  // first gesture unlocks audio (browser rule)
  ["pointerdown", "keydown", "touchend"].forEach(function (ev) {
    document.addEventListener(ev, function () { if (on) ensure(); }, { capture: true, passive: true });
  });

  // one soft tone with a quick fade
  function tone(freq, dur, gain, type, freqEnd, delay, attack) {
    var t = ac.currentTime + (delay || 0);
    var o = ac.createOscillator(), g = ac.createGain();
    o.type = type || "sine";
    o.frequency.setValueAtTime(freq, t);
    if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + (attack || 0.004));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + dur + 0.02);
  }

  var S = {
    click: function () {
      tone(820, 0.08, 0.09, "triangle", 480);
      tone(1640, 0.03, 0.02, "sine");
    },
    hover: function () { tone(1320, 0.05, 0.022, "sine", 1480); },
    ticket: function () {
      [659.25, 987.77, 1318.51].forEach(function (f, i) {
        tone(f, 0.75, 0.032 - i * 0.008, "sine", null, i * 0.045, 0.06);
      });
    },
    tick: function (down) { tone(down ? 2000 : 2300, 0.016, 0.012, "sine"); },
    chime: function () {
      tone(783.99, 0.35, 0.03, "sine", null, 0, 0.01);
      tone(1046.5, 0.45, 0.026, "sine", null, 0.09, 0.01);
    }
  };
  function play(name, arg) { if (ready()) S[name](arg); }

  /* ---------- clicks ---------- */
  var clickable = "a, button, summary, [role='button'], input[type='submit']";
  document.addEventListener("click", function (e) {
    var el = e.target.closest && e.target.closest(clickable);
    if (el && !el.classList.contains("sfx-toggle")) play("click");
  }, true);

  /* ---------- hovers (mouse only) ---------- */
  var hoverable = ".btn, .icon-btn, .menu a, .offer summary, .qa__btn, .chips li, .master, .closing__links a, .brand";
  var lastHover = 0;
  document.addEventListener("pointerover", function (e) {
    if (e.pointerType !== "mouse" || !e.target.closest) return;
    var el = e.target.closest(hoverable);
    if (!el || (e.relatedTarget && el.contains(e.relatedTarget))) return;
    var now = performance.now();
    if (now - lastHover < 70) return;
    lastHover = now;
    play("hover");
  });

  var lastTicket = 0;
  Array.prototype.forEach.call(document.querySelectorAll(".ticket"), function (t) {
    t.addEventListener("pointerenter", function (e) {
      if (e.pointerType !== "mouse") return;
      var now = performance.now();
      if (now - lastTicket < 900) return;
      lastTicket = now;
      play("ticket");
    });
  });

  /* ---------- scrolling ---------- */
  var lastY = window.scrollY, acc = 0, lastTick = 0;
  var sections = Array.prototype.map.call(document.querySelectorAll(".menu a[href^='#']"), function (a) {
    return document.getElementById(a.getAttribute("href").slice(1));
  }).filter(Boolean);
  function currentSection() {
    var line = window.innerHeight * 0.4, cur = null;
    sections.forEach(function (s) { if (s.getBoundingClientRect().top <= line) cur = s; });
    if (cur && cur.getBoundingClientRect().bottom < line) cur = null;
    return cur;
  }
  var lastSection = currentSection();
  window.addEventListener("scroll", function () {
    var y = window.scrollY, d = y - lastY;
    lastY = y; acc += Math.abs(d);
    var now = performance.now();
    if (acc >= 140 && now - lastTick > 60) { acc = 0; lastTick = now; play("tick", d > 0); }
    var sec = currentSection();
    if (sec !== lastSection) { if (sec) play("chime"); lastSection = sec; }
  }, { passive: true });

  /* ---------- mute toggle ---------- */
  var btn = document.createElement("button");
  btn.type = "button";
  btn.className = "sfx-toggle icon-btn";
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4V5z"/>' +
    '<path class="sfx-waves" d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>' +
    '<path class="sfx-x" d="m16 9 6 6m0-6-6 6"/></svg>';
  function paint() {
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.setAttribute("aria-label", on ? "Mute sound effects" : "Turn on sound effects");
    btn.title = on ? "Sound effects on" : "Sound effects off";
  }
  btn.addEventListener("click", function () {
    on = !on;
    try { localStorage.setItem(KEY, on ? "on" : "off"); } catch (e) {}
    paint();
    if (on) { ensure(); setTimeout(function () { play("chime"); }, 30); }
  });
  paint();
  var slot = document.querySelector("[data-sfx-slot]");
  if (slot) slot.appendChild(btn);
  else { btn.classList.add("sfx-toggle--float"); document.body.appendChild(btn); }
})();
