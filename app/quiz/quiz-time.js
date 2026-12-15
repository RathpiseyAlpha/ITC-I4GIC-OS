/* Quiz room times, shared by quiz-rooms.html, quiz-board.html and the rooms themselves (e.g. semaphore-quest.html).
   Every time is shown, and typed on the board, in Phnom Penh time (UTC+7, no daylight saving), whatever the computer's own
   time zone. Countdowns run from the server's clock: sync(server now) once per answer, then QuizTime.now(). */
(function () {
    'use strict';
    var TZ = 'Asia/Phnom_Penh', OFFSET = 7 * 3600, skew = 0;

    function sync(serverNow) { if (serverNow) skew = serverNow - Date.now() / 1000; }
    function now() { return Date.now() / 1000 + skew; }

    // "Tue 16 Dec, 09:00"
    function when(ts) {
        if (!ts) return '—';
        return new Date(ts * 1000).toLocaleString('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short',
            hour: '2-digit', minute: '2-digit', hour12: false });
    }
    // "09:00" alone when the day is the same as ref's
    function clock(ts, ref) {
        if (!ts) return '—';
        var day = function (t) { return new Date((t + OFFSET) * 1000).toISOString().slice(0, 10); };
        if (ref && day(ts) === day(ref)) return new Date(ts * 1000).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
        return when(ts);
    }
    // "2 d 3 h", "1 h 05 min", "12:03"
    function left(sec) {
        sec = Math.max(0, Math.ceil(sec));
        var d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
        if (d) return d + ' d ' + h + ' h';
        if (h) return h + ' h ' + ('0' + m).slice(-2) + ' min';
        return m + ':' + ('0' + s).slice(-2);
    }
    // the same rule as quests.room_state on the server
    function state(sch, t) {
        t = t || now();
        if (!sch || !sch.opens_at || !sch.closes_at) return 'none';
        if (t < sch.opens_at) return 'scheduled';
        if (t < sch.closes_at) return 'open';
        if (sch.late_until && t < sch.late_until) return 'late';
        return 'closed';
    }
    // the next moment the state changes, or 0
    function nextChange(sch, t) {
        var s = state(sch, t);
        return s === 'scheduled' ? sch.opens_at : s === 'open' ? sch.closes_at : s === 'late' ? sch.late_until : 0;
    }
    // <input type="datetime-local"> in Phnom Penh time: "2026-12-16T09:00" <-> seconds
    function toInput(ts) { return ts ? new Date((ts + OFFSET) * 1000).toISOString().slice(0, 16) : ''; }
    function fromInput(v) {
        var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || '');
        return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 1000 - OFFSET : null;
    }

    window.QuizTime = { TZ: TZ, sync: sync, now: now, when: when, clock: clock, left: left, state: state, nextChange: nextChange,
        toInput: toInput, fromInput: fromInput };
})();
