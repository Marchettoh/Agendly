/* Agendly · sito vetrina. Nessuna libreria esterna. */
(function () {
  'use strict';
  var doc = document.documentElement;
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };

  /* Anno nel footer */
  var y = $('#year');
  if (y) y.textContent = new Date().getFullYear();

  /* Menu mobile */
  var toggle = $('.nav-toggle');
  var header = $('.nav');
  if (toggle && header) {
    var setMenu = function (open) {
      header.classList.toggle('nav-open', open);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Chiudi il menu' : 'Apri il menu');
    };
    toggle.addEventListener('click', function () { setMenu(!header.classList.contains('nav-open')); });
    $$('.mobile-menu a').forEach(function (a) { a.addEventListener('click', function () { setMenu(false); }); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setMenu(false); });
  }

  /* Scroll: barra di avanzamento, nav, torna su, timeline */
  var bar = $('.progress');
  var toTop = $('.to-top');
  var timeline = $('#timeline');
  var fill = timeline && $('.tl-fill', timeline);
  var steps = timeline ? $$('.step', timeline) : [];
  var ticking = false;
  function onScroll() {
    ticking = false;
    var st = window.scrollY || doc.scrollTop;
    var max = doc.scrollHeight - window.innerHeight;
    if (bar) bar.style.transform = 'scaleX(' + (max > 0 ? Math.min(st / max, 1) : 0) + ')';
    if (header) header.classList.toggle('scrolled', st > 10);
    if (toTop) toTop.classList.toggle('show', st > 700);
    if (timeline && fill) {
      var r = timeline.getBoundingClientRect();
      var mid = window.innerHeight * 0.6;
      var p = Math.max(0, Math.min(1, (mid - r.top) / r.height));
      fill.style.transform = 'scaleY(' + p + ')';
      steps.forEach(function (s) {
        s.classList.toggle('on', s.getBoundingClientRect().top + 24 < mid);
      });
    }
  }
  window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
  window.addEventListener('resize', onScroll);
  onScroll();
  if (toTop) toTop.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' }); });

  /* Reveal + contatori */
  function countUp(el) {
    var target = parseInt(el.getAttribute('data-count'), 10);
    if (reduce || !target) { el.textContent = target; return; }
    var start = null, dur = 1100;
    el.textContent = '0';
    function step(t) {
      if (!start) start = t;
      var k = Math.min((t - start) / dur, 1);
      el.textContent = Math.round(target * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }
  var revealEls = $$('.reveal');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        en.target.classList.add('in');
        $$('[data-count]', en.target).forEach(countUp);
        io.unobserve(en.target);
      });
    }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
    revealEls.forEach(function (el) { io.observe(el); });
  } else {
    revealEls.forEach(function (el) { el.classList.add('in'); });
  }

  /* Luce che segue il mouse sulle card */
  $$('.glow-card, .aud').forEach(function (card) {
    card.addEventListener('pointermove', function (e) {
      var r = card.getBoundingClientRect();
      card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
      card.style.setProperty('--my', (e.clientY - r.top) + 'px');
    });
  });

  /* Mockup nell'hero: la stessa giornata vista da tre persone */
  var VIEWS = {
    tu: { show: ['lavoro', 'casa', 'pers'], note: 'Tu vedi tutto: casa e lavoro insieme.' },
    titolare: { show: ['lavoro'], note: 'Il titolare vede solo gli impegni di lavoro.' },
    famiglia: { show: ['casa'], note: 'La famiglia vede solo gli impegni di casa.' }
  };
  var order = ['tu', 'titolare', 'famiglia'];
  var tabs = $$('.viewer span');
  var evs = $$('.ev-list .ev');
  var note = $('#viewer-note');
  var vi = 0;
  function setView(key) {
    var v = VIEWS[key];
    tabs.forEach(function (t) { t.classList.toggle('on', t.getAttribute('data-v') === key); });
    evs.forEach(function (ev) { ev.classList.toggle('hide', v.show.indexOf(ev.getAttribute('data-s')) === -1); });
    if (note) note.textContent = v.note;
  }
  if (tabs.length && !reduce) {
    setInterval(function () {
      if (document.hidden) return;
      vi = (vi + 1) % order.length;
      setView(order[vi]);
    }, 3200);
  }

  /* Simulatore "chi vede cosa" */
  var ROLES = {
    tu: { name: 'Marco', test: function () { return true; } },
    titolare: { name: 'Il titolare', test: function (s) { return s.getAttribute('data-s') === 'lavoro'; } },
    famiglia: { name: 'La famiglia', test: function (s) { return s.getAttribute('data-s') === 'casa'; } },
    collega: { name: 'Un collega', test: function (s) { return s.getAttribute('data-team') === '1'; } }
  };
  var roleBtns = $$('.role');
  var slots = $$('.week .slot');
  var status = $('#sim-status');
  function setRole(key) {
    var role = ROLES[key];
    var seen = 0;
    roleBtns.forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-role') === key)); });
    slots.forEach(function (s) {
      var ok = role.test(s);
      if (ok) seen++;
      s.classList.toggle('off', !ok);
      s.setAttribute('aria-hidden', String(!ok));
    });
    if (status) status.textContent = role.name + ' vede ' + seen + ' impegni su ' + slots.length;
  }
  roleBtns.forEach(function (b) { b.addEventListener('click', function () { setRole(b.getAttribute('data-role')); }); });

  /* Cookie banner informativo (solo cookie tecnici) */
  var cookie = $('.cookie');
  var KEY = 'agendly.site.cookie-ok';
  var seenBanner = false;
  try { seenBanner = localStorage.getItem(KEY) === '1'; } catch (e) { /* storage non disponibile */ }
  if (cookie && !seenBanner) {
    setTimeout(function () { cookie.classList.add('show'); }, 900);
    var ok = $('[data-cookie-ok]', cookie);
    if (ok) ok.addEventListener('click', function () {
      try { localStorage.setItem(KEY, '1'); } catch (e) { /* ignora */ }
      cookie.classList.remove('show');
    });
  }
})();
