/* The two addresses a link may give a page, for testing on one's own computer:
     ?api=http://localhost:5001        the course API, instead of CONFIG.server.url
     ?gw=ws://localhost:5011/term      the terminal gateway, instead of the one the API names
   The page sends the sign-in to the first and a terminal ticket to the second, so an address from a link counts only
   when this page is itself on localhost or 127.0.0.1 and the address is too. Anywhere else both are ''. Otherwise a
   link such as index.html?next=quiz-board.html?api=https://other.example would hand a login to that host.
   Load this after config.js. No other file may read `api` or `gw` from the link: tools/test_link_override.cjs checks. */
window.LinkOverride = (function () {
    'use strict';
    var q = new URLSearchParams(location.search);
    var here = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    function local(name, rule) {
        var v = q.get(name) || '';
        return here && rule.test(v) ? v : '';
    }
    return {
        api: local('api', /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/*$/).replace(/\/+$/, ''),
        gw: local('gw', /^wss?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/)
    };
})();
