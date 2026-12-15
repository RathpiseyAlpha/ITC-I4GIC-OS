/* Text mode for the visualization pages: "Key points" (less text, the default) or "Full" (every explanation).
   The choice is kept in localStorage under os-text, like os-theme, so it follows the student from page to page.

   How a page opts in:
   1. Load this file in <head>, right after the theme line: <script src="viz-text.js"></script>
      (it sets html[data-text] before the page is drawn, and defines vizText for the page's own script).
   2. Mark static HTML: class "more" = only in Full, class "key" = only in Key points (rules in os-theme.css).
   3. For text written by the page's script, use vizText.pick(keyText, fullText) and re-render on the
      'textmodechange' event of window.
   The switch itself is added above the theme button once the page has loaded. */
(function () {
  var KEY = 'os-text', root = document.documentElement;
  function lite() { return root.getAttribute('data-text') === 'lite'; }
  function apply(m) { if (m === 'lite') root.setAttribute('data-text', 'lite'); else root.removeAttribute('data-text'); }
  try { apply(localStorage.getItem(KEY) || 'lite'); } catch (e) { apply('lite'); }

  window.vizText = {
    lite: lite,
    pick: function (k, f) { return lite() ? k : (f === undefined ? k : f); }
  };

  function syncObjectives() {
    // Key points: the learning objectives box starts folded (its title stays visible).
    var d = document.querySelectorAll('details.lobj');
    for (var i = 0; i < d.length; i++) d[i].open = !lite();
  }

  function build() {
    var css = document.createElement('style');
    css.textContent =
      '.textBtn{position:fixed;right:16px;bottom:64px;z-index:120;display:inline-flex;padding:3px;gap:2px;border-radius:999px;' +
      'background:var(--s4,#243446);border:1px solid var(--s6,#33485f);box-shadow:0 4px 14px rgba(0,0,0,.25);font:600 13px/1 var(--sans,system-ui,sans-serif)}' +
      '.textBtn button{border:0;background:transparent;color:var(--muted,#8aa0b6);border-radius:999px;padding:7px 12px;cursor:pointer;font:inherit}' +
      '.textBtn button[aria-pressed=true]{background:var(--accent,#60a5fa);color:var(--on-accent,#fff)}' +
      '.textBtn .lab{align-self:center;padding:0 6px 0 8px;color:var(--muted,#8aa0b6);font-weight:500}' +
      '@media (max-width:640px){.textBtn .lab{display:none}}' +
      '.fsRoot:fullscreen ~ .textBtn{display:none}';
    document.head.appendChild(css);
    var box = document.createElement('div');
    box.className = 'textBtn';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Text on this page');
    box.innerHTML = '<span class="lab">Text</span><button type="button" data-m="lite" title="Pictures first, one key line per step">Key points</button>' +
                    '<button type="button" data-m="full" title="Every explanation in full">Full</button>';
    document.body.appendChild(box);
    function render() {
      var b = box.querySelectorAll('button');
      for (var i = 0; i < b.length; i++) b[i].setAttribute('aria-pressed', String((b[i].getAttribute('data-m') === 'lite') === lite()));
    }
    box.addEventListener('click', function (e) {
      var m = e.target && e.target.getAttribute && e.target.getAttribute('data-m');
      if (!m) return;
      apply(m);
      try { localStorage.setItem(KEY, m); } catch (err) {}
      render(); syncObjectives();
      window.dispatchEvent(new Event('textmodechange'));
    });
    render(); syncObjectives();
  }
  if (document.body) build(); else document.addEventListener('DOMContentLoaded', build);
})();
