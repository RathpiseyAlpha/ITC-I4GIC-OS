/* Previous / next topic buttons for every visualization page, in course order (the same order as "Course order" on
   index.html). Each page loads this file last; it adds a small bar at the bottom left (the theme button is at the
   bottom right). To add a page, put it in ORDER at its place in the course. */
(function () {
  var ORDER = [
    ['interrupts-dual-mode.html', 'Interrupts & Dual-Mode Operation'],
    ['trap-vs-interrupt.html', 'Traps vs Interrupts'],
    ['storage-caching.html', 'Storage Hierarchy & Caching'],
    ['system-call-path.html', 'System Calls & Kernel Structures'],
    ['process-memory.html', 'A Process in Memory'],
    ['process-states.html', 'Process States & the PCB'],
    ['context-switch.html', 'Context Switch & the PCB'],
    ['fork-tree.html', 'fork() Process Tree'],
    ['zombie-orphan.html', 'Zombie & Orphan Processes'],
    ['pipe.html', 'Ordinary Pipe'],
    ['bounded-buffer.html', 'Bounded Buffer (in / out)'],
    ['threads-in-motion.html', 'Threads in Motion'],
    ['threading-models.html', 'Threading Models'],
    ['amdahls-law.html', "Amdahl's Law"],
    ['cpu-scheduling.html', 'CPU Scheduling Simulator'],
    ['burst-prediction.html', 'Predicting the Next CPU Burst'],
    ['mlfq.html', 'Multilevel Feedback Queue'],
    ['critical-section.html', 'Critical Section & Race Conditions'],
    ['semaphore-patterns.html', 'Semaphore Patterns'],
    ['semaphore-quest.html', 'Semaphore Quest'],
    ['producer-consumer.html', 'Semaphores: Producer / Consumer'],
    ['pc-sandbox.html', 'Semaphore Sandbox'],
    ['dining-philosophers.html', 'Dining Philosophers'],
    ['readers-writers.html', 'Readers–Writers'],
    ['rag-deadlock.html', 'Resource Allocation Graph'],
    ['bankers-algorithm.html', "Banker's Algorithm"],
    ['deadlock-detection.html', 'Multi-Instance Deadlock Detection'],
    ['deadlock-playground.html', 'Deadlock Control Room'],
    ['paging-translation.html', 'Paging & Address Translation'],
    ['tlb.html', 'TLB'],
    ['eat-calculator.html', 'Effective Access Time'],
    ['contiguous-allocation.html', 'Contiguous Allocation'],
    ['page-replacement.html', 'Page Replacement'],
    ['demand-paging.html', 'Demand Paging & Virtual Memory'],
    ['file-allocation.html', 'File Allocation Methods'],
    ['file-permissions.html', 'UNIX File Permissions'],
    ['permission-playground.html', 'Permission Playground']
  ];
  var here = decodeURIComponent((location.pathname.split('/').pop() || '').split('?')[0]);
  var i = -1;
  for (var k = 0; k < ORDER.length; k++) if (ORDER[k][0] === here) { i = k; break; }
  if (i < 0 || !document.body) return;

  var css = document.createElement('style');
  css.textContent =
    '.vizNav{position:fixed;left:16px;bottom:16px;z-index:120;display:flex;gap:8px;align-items:center;font:600 13px/1.2 var(--sans,system-ui,sans-serif)}' +
    '.vizNav a{display:inline-flex;align-items:center;gap:6px;text-decoration:none;border-radius:999px;padding:9px 15px;border:1px solid var(--s6,#33485f);' +
    'background:var(--s4,#243446);color:var(--ink,#e7eef7);box-shadow:0 4px 14px rgba(0,0,0,.25);transition:.15s;max-width:46vw}' +
    '.vizNav a:hover{border-color:var(--accent,#60a5fa);transform:translateY(-1px)}' +
    '.vizNav a.next{background:var(--accent,#60a5fa);border-color:var(--accent,#60a5fa);color:var(--on-accent,#fff)}' +
    '.vizNav a.next span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.vizNav .lab{font-weight:500;opacity:.85}' +
    '@media (max-width:640px){.vizNav .t{display:none}.vizNav a{padding:9px 13px}}' +
    '.fsRoot:fullscreen ~ .vizNav{display:none}';
  document.head.appendChild(css);

  var nav = document.createElement('nav');
  nav.className = 'vizNav';
  nav.setAttribute('aria-label', 'Topics');
  var html = '';
  if (i > 0) html += '<a class="prev" href="' + ORDER[i - 1][0] + '" title="Previous topic: ' + ORDER[i - 1][1] + '">← <span class="t">Previous</span></a>';
  if (i < ORDER.length - 1) html += '<a class="next" href="' + ORDER[i + 1][0] + '" title="Next topic: ' + ORDER[i + 1][1] + '"><span><span class="lab">Next topic:</span> ' + ORDER[i + 1][1] + '</span> →</a>';
  else html += '<a class="next" href="index.html"><span>All visualizations</span> →</a>';
  nav.innerHTML = html;
  document.body.appendChild(nav);

  // Shift+N and Shift+P also move between topics (plain arrows stay with each page's own steps).
  document.addEventListener('keydown', function (e) {
    var tg = (e.target.tagName || '').toLowerCase();
    if (tg === 'input' || tg === 'select' || tg === 'textarea' || !e.shiftKey) return;
    if (e.key === 'N' && i < ORDER.length - 1) location.href = ORDER[i + 1][0];
    if (e.key === 'P' && i > 0) location.href = ORDER[i - 1][0];
  });
})();
