/* HON 3D drop hero: product switching, color swatches with 3D texture swap,
   cursor tilt, drag to spin, and snowflakes that move away from the pointer. */
(function () {
  var NAMED = {
    'black': '#141414', 'royal blue': '#1E3A72', 'true royal': '#2F55A4', 'dark smoke gry': '#5A5E63', 'dark smoke grey': '#5A5E63',
    'olive drab green': '#5B5E3A', 'true navy': '#1E2A4A', 'true red': '#B8202E', 'dark green': '#1F4D2E', 'wine red': '#6E1A26',
    'purple': '#5B2C83', 'navy blue': '#1C2740', 'navy': '#1C2740', 'apricot': '#E6D3B0', 'white': '#F5F5F2', 'red': '#B3202C',
    'natural/black': '#141414', 'natural/navy': '#1C2740', 'natural/red': '#B3202C', 'natural/spruce': '#1F4A3A'
  };
  var CREAM = '#EFE6D2';
  var FLAKE = '<svg viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round"><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7"/><path d="M12 5l-2-2M12 5l2-2M12 19l-2 2M12 19l2 2M5.8 8.6L3 8.9M5.8 8.6L4.6 6M18.2 15.4l2.8-.3M18.2 15.4l1.2 2.6M5.8 15.4L3 15.1M5.8 15.4L4.6 18M18.2 8.6l2.8.3M18.2 8.6L19.4 6"/></svg>';

  function swatchFill(c) {
    var n = (c.name || '').toLowerCase();
    var base = c.swatch || NAMED[n] || NAMED[n.split('/').pop()] || '#888';
    if (n.indexOf('natural/') === 0) return 'linear-gradient(135deg,' + CREAM + ' 0 50%,' + base + ' 50% 100%)';
    return base;
  }

  function init(root) {
    if (root.dataset.honReady) return;
    root.dataset.honReady = '1';
    var dataEl = root.querySelector('[data-products]');
    var ITEMS = [];
    try { ITEMS = JSON.parse(dataEl.textContent); } catch (e) { return; }
    if (!ITEMS.length) return;
    var q = function (s) { return root.querySelector(s); };
    var mv = q('[data-mv]'), flat = q('[data-flat]'), flatImg = q('[data-flat-img]'), view = q('[data-view]'), stage = q('[data-stage]');
    var list = q('[data-list]'), loading = q('[data-loading]');
    var reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    var cur = 0, switching = false, picked = {}, origTex = null, texCache = {}, colorSpinning = false;
    var base = 0, spin = 0, blur = 0, dragging = false, lastX = 0, vel = 0;

    ITEMS.forEach(function (it, i) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'hon-hero__pick'; b.setAttribute('aria-pressed', i === 0 ? 'true' : 'false');
      b.innerHTML = '<span class="hon-hero__th"><img src="' + it.thumb + '" alt="" loading="lazy" width="64" height="64"></span><span><span class="hon-hero__nm"></span><span class="hon-hero__pr"></span></span>';
      b.querySelector('.hon-hero__nm').textContent = (it.who === 'Everyone' ? '' : it.who + ' ') + it.name;
      b.querySelector('.hon-hero__pr').textContent = (it.colors[0] && it.colors[0].price) || '';
      b.addEventListener('click', function () { go(i); });
      list.appendChild(b);
    });
    q('[data-prev]').addEventListener('click', function () { go((cur - 1 + ITEMS.length) % ITEMS.length); });
    q('[data-next]').addEventListener('click', function () { go((cur + 1) % ITEMS.length); });

    function color(it) { return it.colors[picked[it.handle] || 0] || {}; }
    function baseSlot() { try { return mv.model.materials[0].pbrMetallicRoughness.baseColorTexture; } catch (e) { return null; } }

    function applyColor(it) {
      var slot = baseSlot(); if (!slot) return Promise.resolve();
      var c = color(it);
      // no texture file for this color: show the model's own colors
      if (!c.tex) { if (origTex) slot.setTexture(origTex); return Promise.resolve(); }
      if (!texCache[c.tex]) texCache[c.tex] = mv.createTexture(c.tex);
      return texCache[c.tex].then(function (t) { if (ITEMS[cur] === it && color(it) === c) slot.setTexture(t); }).catch(function () { if (origTex) slot.setTexture(origTex); });
    }

    function showFlat(it) { mv.style.visibility = 'hidden'; flat.hidden = false; flatImg.src = color(it).img || it.img; flatImg.alt = it.who + ' ' + it.name; }
    function show3D() { flat.hidden = true; mv.style.visibility = 'visible'; }
    function load(it) {
      if (!it.glb) { loading.hidden = true; showFlat(it); return; }
      if (mv.getAttribute('src') === it.glb && shownSrc === it.glb) { loading.hidden = true; show3D(); applyColor(it); return; }
      // while the 3D file downloads, show only the loading note (no photo card on top)
      flat.hidden = true; mv.style.visibility = 'hidden'; loading.hidden = false;
      shownSrc = null;
      mv.setAttribute('src', it.glb);
    }
    // The viewer's 'load' event can fire before this script is listening, so check readiness
    // on every frame as well and finish setup once per loaded model.
    var shownSrc = null, camR = '105%';
    // Frame every item the same way: its height fills ~72% of the 3D area, unless that would push
    // its width past ~92% (wide items such as jackets with arms out), then width decides.
    function fitCamera() {
      try {
        var dm = mv.getDimensions(), w = stage.clientWidth, h = stage.clientHeight;
        if (!dm || !w || !h) return;
        var span = 2 * Math.tan((28 / 2) * Math.PI / 180), aspect = w / h;
        var r = Math.max(dm.y / (span * 0.72), dm.x / (span * aspect * 0.92), 0.1);
        camR = r.toFixed(3) + 'm';
        mv.minCameraOrbit = 'auto auto 0.05m'; mv.maxCameraOrbit = 'auto auto 100m';
      } catch (e) { camR = '105%'; }
    }
    window.addEventListener('resize', function () { if (shownSrc) fitCamera(); });
    function ensureShown() {
      var it = ITEMS[cur];
      if (!it.glb || shownSrc === it.glb) return;
      if (!mv.loaded || mv.getAttribute('src') !== it.glb || !baseSlot()) return;
      shownSrc = it.glb;
      fitCamera();
      var slot = baseSlot(); origTex = slot ? slot.texture : null; texCache = {};
      loading.hidden = true; show3D();
      applyColor(it);
    }
    mv.addEventListener('load', ensureShown);
    setInterval(ensureShown, 400); // also covers browsers that pause animation frames
    mv.addEventListener('error', function () { loading.hidden = true; showFlat(ITEMS[cur]); });

    function renderColors(it) {
      var box = q('[data-swatches]'), sel = picked[it.handle] || 0, cs = it.colors.filter(function (c) { return c.name; });
      box.innerHTML = '';
      q('[data-color-name]').textContent = cs.length ? cs[sel].name : 'One color';
      q('[data-color-count]').textContent = cs.length > 1 ? '(' + cs.length + ' colors)' : '';
      cs.forEach(function (c, i) {
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'hon-hero__sw'; b.title = c.name; b.setAttribute('aria-label', c.name); b.setAttribute('aria-pressed', i === sel ? 'true' : 'false');
        var dot = document.createElement('i'); dot.style.background = swatchFill(c); b.appendChild(dot);
        b.addEventListener('click', function () {
          if ((picked[it.handle] || 0) === i) return;
          picked[it.handle] = i; renderColors(it); fillPrice(it);
          if (it.glb) colorSpin(it); else showFlat(it);
        });
        box.appendChild(b);
      });
    }
    function fillPrice(it) {
      var c = color(it);
      q('[data-price]').textContent = c.price || '';
      var go = q('[data-go]');
      go.href = it.url + (c.variant ? '?variant=' + c.variant : '');
      go.textContent = it.handle.indexOf('tote') > -1 ? 'View item' : 'Choose size';
    }
    function fill(it) {
      q('[data-who]').textContent = it.who; q('[data-name]').textContent = it.name; q('[data-desc]').textContent = it.desc;
      renderColors(it); fillPrice(it);
      [].forEach.call(list.children, function (b, i) { b.setAttribute('aria-pressed', i === cur ? 'true' : 'false'); });
      load(it);
    }

    function colorSpin(it) {
      if (reduced || switching || colorSpinning) { applyColor(it); return; }
      colorSpinning = true; var t0 = performance.now(), swapped = false;
      (function step(now) {
        var k = Math.min(1, (now - t0) / 800), e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        spin = 360 * e; blur = 8 * Math.sin(Math.PI * k);
        if (!swapped && k >= .5) { swapped = true; applyColor(it); }
        if (k < 1) requestAnimationFrame(step); else { spin = 0; blur = 0; colorSpinning = false; }
      })(t0);
    }

    // snowflakes
    var spec = root.dataset.snow !== 'on' ? [] : [[46,6,52,1],[62,84,70,1],[30,78,40,1],[72,22,46,1],[52,62,34,1],[4,10,28,0],[20,34,22,0],[36,8,26,0],[54,40,18,0],[66,10,26,0],[84,64,24,0],[94,88,30,0],[14,58,18,0],[78,92,22,0],[42,24,16,0],[90,36,20,0]];
    var fgBox = q('[data-flakes-fg]'), bgBox = q('[data-flakes-bg]');
    var fl = spec.map(function (s, i) {
      var el = document.createElement('div'); el.className = 'hon-hero__flake'; el.innerHTML = FLAKE;
      el.style.cssText = 'left:' + s[0] + '%;top:' + s[1] + '%;width:' + s[2] + 'px;height:' + s[2] + 'px;opacity:' + (s[3] ? .8 : .32) + ';' + (s[3] ? 'filter:drop-shadow(0 6px 10px rgba(0,0,0,.35))' : 'filter:blur(1px)');
      (s[3] ? fgBox : bgBox).appendChild(el);
      return { el: el, op: s[3] ? .8 : .32, rx: 0, ry: 0, bx: 0, by: 0, nbx: 0, nby: 0, a: i * 37 % 360, dir: i % 2 ? 1 : -1 };
    });
    var burst = null;

    function go(i) {
      if (switching || i === cur) return;
      if (reduced) { cur = i; fill(ITEMS[i]); return; }
      switching = true;
      fl.forEach(function (f) { f.nbx = (Math.random() - .5) * 220; f.nby = (Math.random() - .5) * 170; });
      burst = performance.now();
      var t0 = performance.now();
      (function ph1(now) {
        var k = Math.min(1, (now - t0) / 600), qq = k * k; spin = 360 * qq; blur = 12 * qq;
        if (k < 1) return requestAnimationFrame(ph1);
        cur = i; fill(ITEMS[i]); var t1 = performance.now();
        (function ph2(n2) {
          var k2 = Math.min(1, (n2 - t1) / 1300), b = 1 + 2 * Math.pow(k2 - 1, 3) + Math.pow(k2 - 1, 2);
          spin = 360 + 360 * b; blur = 12 * (1 - k2);
          if (k2 < 1) requestAnimationFrame(ph2); else { spin = 0; blur = 0; switching = false; }
        })(t1);
      })(t0);
    }

    // pointer
    var m = { x: 0, y: 0, px: -9999, py: -9999 }, c = { x: 0, y: 0 };
    root.addEventListener('pointermove', function (e) {
      var r = root.getBoundingClientRect(); m.x = (e.clientX - r.left) / r.width - .5; m.y = (e.clientY - r.top) / r.height - .5; m.px = e.clientX - r.left; m.py = e.clientY - r.top;
      if (dragging) { var dx = e.clientX - lastX; lastX = e.clientX; base += dx * .45; vel = dx * .45; }
    });
    root.addEventListener('pointerleave', function () { m.x = 0; m.y = 0; m.px = -9999; m.py = -9999; });
    stage.addEventListener('pointerdown', function (e) { dragging = true; lastX = e.clientX; stage.classList.add('is-drag'); try { stage.setPointerCapture(e.pointerId); } catch (_) {} });
    window.addEventListener('pointerup', function () { dragging = false; stage.classList.remove('is-drag'); });
    stage.addEventListener('keydown', function (e) { if (e.key === 'ArrowLeft') base -= 20; if (e.key === 'ArrowRight') base += 20; });

    var durs = [5,7,6,8,5.5,6.5,9,11,10,7.5,8.5,6,9.5,7,8,6.8], last = performance.now(), visible = true;
    if ('IntersectionObserver' in window) new IntersectionObserver(function (en) { visible = en[0].isIntersecting; }).observe(root);
    function frame(now) {
      var dt = (now - last) / 1000; last = now;
      ensureShown();
      if (visible) {
        var t = now / 1000;
        c.x += (m.x - c.x) * .05; c.y += (m.y - c.y) * .05;
        if (!dragging && !reduced) { vel *= .94; base += vel + (Math.abs(vel) < .2 ? 14 * dt : 0); }
        view.style.filter = blur > .2 ? 'blur(' + blur.toFixed(1) + 'px)' : 'none';
        if (!flat.hidden) flatImg.style.transform = 'rotateY(' + ((reduced ? 0 : c.x * 30) + spin) + 'deg) rotateX(' + (-c.y * 16) + 'deg)';
        else mv.cameraOrbit = (base + c.x * 40 + spin).toFixed(2) + 'deg ' + (82 + c.y * 18).toFixed(2) + 'deg ' + camR;
        if (!reduced) {
          fgBox.style.transform = 'translate(' + c.x * 50 + 'px,' + c.y * 50 + 'px)';
          bgBox.style.transform = 'translate(' + c.x * -25 + 'px,' + c.y * -25 + 'px)';
          var W = root.clientWidth, H = root.clientHeight, el2 = burst ? now - burst : 0;
          fl.forEach(function (f, i) {
            var el = f.el, ox = el.offsetLeft + el.offsetWidth / 2, oy = el.offsetTop + el.offsetHeight / 2;
            var dx = m.px - (ox + f.bx + f.rx), dy = m.py - (oy + f.by + f.ry), d = Math.sqrt(dx * dx + dy * dy) || 1, tx = 0, ty = 0, sp = 1;
            if (d < 300) { var k = (300 - d) / 300; tx = -dx / d * k * 90; ty = -dy / d * k * 90; sp = 1 + k * 4; }
            f.rx += (tx - f.rx) * .1; f.ry += (ty - f.ry) * .1; f.a += .15 * sp * f.dir;
            var phs = (t + i * .7) * (Math.PI * 2 / durs[i % 16]), fy = Math.sin(phs) * 14;
            var x = f.bx + f.rx + Math.cos(phs * .5) * 10, y = f.by + f.ry + fy, s = 1, o = f.op;
            if (burst) {
              var toX = W / 2 - ox, toY = H / 2 - oy;
              if (el2 < 500) { var qq = Math.pow(el2 / 500, 2); x += (toX - x) * qq; y += (toY - y) * qq; s = 1 - .9 * qq; o = f.op * (1 - qq); }
              else if (el2 < 800) { x = toX; y = toY; s = .1; o = 0; }
              else if (el2 < 1700) { var kk = (el2 - 800) / 900, bo = 1 + 2.70158 * Math.pow(kk - 1, 3) + 1.70158 * Math.pow(kk - 1, 2); x = toX + (f.nbx + f.rx - toX) * bo; y = toY + (f.nby + f.ry + fy - toY) * bo; s = .1 + .9 * bo; o = f.op * Math.min(1, kk * 1.6); }
            }
            el.style.transform = 'translate(' + x + 'px,' + y + 'px) rotate(' + f.a + 'deg) scale(' + s + ')'; el.style.opacity = o;
          });
          if (burst && el2 >= 1700) { fl.forEach(function (f) { f.bx = f.nbx; f.by = f.nby; }); burst = null; }
        }
      }
      requestAnimationFrame(frame);
    }

    fill(ITEMS[0]);
    requestAnimationFrame(frame);
  }

  function boot() { document.querySelectorAll('.hon-hero').forEach(init); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  document.addEventListener('shopify:section:load', boot);
})();
