/*! HON embed code (backlog #4, docs/architecture/HON_EMBED_CODE.md).
 * <script src="https://app.myhonos.com/embed.js" data-hon-form="<form id>" async></script>
 * puts that HON lead form where the line is, in a frame on HON's own address that grows to fit.
 * <script src="https://app.myhonos.com/embed.js" data-hon-chat="<bubble code>" async></script>
 * puts the school's chat bubble in the bottom right corner of every page that has the line (0781).
 * Nothing on the outside page is read or sent; a frame only tells this script its height, or whether the chat is open. */
(function (factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else if (typeof window !== 'undefined' && typeof document !== 'undefined') api.run(document, window);
})(function () {
  var FORM = /^[a-f0-9]{48}$/;
  var MIN = 200, MAX = 4000;
  var CHAT_SIZES = { closed: ['88px', '88px'], open: ['min(400px, 100vw)', 'min(700px, 100vh)'] };

  /** HON's address, taken from where this script was loaded: https only (http just for a local test server). */
  function originOf(src) {
    try {
      var url = new URL(src);
      if (url.protocol === 'https:' || (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))) return url.origin;
    } catch (e) { /* not a usable address */ }
    return null;
  }

  /** The frame for one script tag, or null when the tag asks for nothing valid. */
  function frameFor(doc, script, origin) {
    var id = script.getAttribute('data-hon-form');
    if (!id || !FORM.test(id)) return null;
    var frame = doc.createElement('iframe');
    frame.setAttribute('src', origin + '/embed/form/' + id);
    frame.setAttribute('title', 'Enquiry form');
    frame.setAttribute('loading', 'lazy');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('data-hon-embed', 'form');
    frame.style.width = '100%';
    frame.style.maxWidth = '720px';
    frame.style.border = '0';
    frame.style.display = 'block';
    frame.style.height = '720px';
    return frame;
  }

  /** A height report counts only from HON's address and from one of our own frames, as a whole number in range. */
  function heightFrom(event, origin, frames) {
    if (!event || event.origin !== origin) return null;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.type !== 'hon-embed-height') return null;
    var h = data.height;
    if (typeof h !== 'number' || h !== Math.floor(h) || h < MIN || h > MAX) return null;
    for (var i = 0; i < frames.length; i++) if (frames[i].contentWindow === event.source) return { frame: frames[i], height: h };
    return null;
  }

  /** The corner frame for a chat bubble tag, or null when the code is not valid. It starts small and hidden until the bubble says it is on. */
  function chatFrameFor(doc, script, origin) {
    var key = script.getAttribute('data-hon-chat');
    if (!key || !FORM.test(key)) return null;
    var frame = doc.createElement('iframe');
    frame.setAttribute('src', origin + '/embed/chat/' + key);
    frame.setAttribute('title', 'Chat with us');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('data-hon-embed', 'chat');
    var s = frame.style;
    s.position = 'fixed'; s.right = '0'; s.bottom = '0'; s.zIndex = '2147483000';
    s.border = '0'; s.background = 'transparent'; s.colorScheme = 'normal'; s.display = 'none';
    s.width = CHAT_SIZES.closed[0]; s.height = CHAT_SIZES.closed[1];
    return frame;
  }

  /** A chat size report: only from HON's address and our own chat frame, and only 'closed', 'open' or 'off'. */
  function chatStateFrom(event, origin, frame) {
    if (!event || event.origin !== origin || !frame || frame.contentWindow !== event.source) return null;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.type !== 'hon-chat-size') return null;
    return data.state === 'open' || data.state === 'closed' || data.state === 'off' ? data.state : null;
  }

  function applyChatState(frame, state) {
    if (state === 'off') { frame.style.display = 'none'; return; }
    frame.style.display = 'block';
    frame.style.width = CHAT_SIZES[state][0];
    frame.style.height = CHAT_SIZES[state][1];
  }

  function runChat(doc, win) {
    var state = win.__honEmbed || (win.__honEmbed = { frames: {}, listening: {} });
    if (state.chat) return;
    var scripts = doc.querySelectorAll('script[data-hon-chat]');
    for (var i = 0; i < scripts.length; i++) {
      var script = scripts[i];
      if (script.getAttribute('data-hon-chat') === null || script.getAttribute('data-hon-done') === '1') continue;
      script.setAttribute('data-hon-done', '1');
      var origin = originOf(script.src);
      var frame = origin && chatFrameFor(doc, script, origin);
      if (!frame || !doc.body) continue;
      doc.body.appendChild(frame);
      state.chat = frame;
      win.addEventListener('message', function (event) {
        var next = chatStateFrom(event, origin, frame);
        if (next) applyChatState(frame, next);
      });
      return; // one bubble per page, even if the line was pasted twice
    }
  }

  function run(doc, win) {
    runChat(doc, win);
    var scripts = doc.querySelectorAll('script[data-hon-form]');
    for (var i = 0; i < scripts.length; i++) {
      var script = scripts[i];
      if (script.getAttribute('data-hon-form') === null || script.getAttribute('data-hon-done') === '1') continue;
      script.setAttribute('data-hon-done', '1');
      var origin = originOf(script.src);
      if (!origin) continue;
      var frame = frameFor(doc, script, origin);
      if (!frame || !script.parentNode) continue;
      script.parentNode.insertBefore(frame, script.nextSibling);
      var state = win.__honEmbed || (win.__honEmbed = { frames: {}, listening: {} });
      (state.frames[origin] = state.frames[origin] || []).push(frame);
      if (!state.listening[origin]) {
        state.listening[origin] = true;
        (function (o) {
          win.addEventListener('message', function (event) {
            var hit = heightFrom(event, o, state.frames[o]);
            if (hit) hit.frame.style.height = hit.height + 'px';
          });
        })(origin);
      }
    }
  }

  return { run: run, originOf: originOf, frameFor: frameFor, heightFrom: heightFrom, chatFrameFor: chatFrameFor, chatStateFrom: chatStateFrom, applyChatState: applyChatState, MIN: MIN, MAX: MAX };
});
