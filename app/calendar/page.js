/* The instructor's course calendar (course-calendar.html). The calendar itself (coursecal.js) is shared with the ICT and Cloud Computing
   sites: this file signs in as the other instructor pages do and calls GET and POST /api/admin/calendar. The server checks the admin role.
   The server's address comes only from config.js, never from the link, because the sign-in is sent to it. */
import { mountCalendar } from './coursecal.js?v=1';

const API = (CONFIG.server.url || '').replace(/\/+$/, '');
const token = sessionStorage.getItem('authToken') || '';
const SAY = {
  403: 'Only the instructor can open the calendar. Your sign-in may have ended: go to the portal, sign in and come back.',
  404: 'The course server does not have the calendar yet. Update the server, then open this page again.',
};

async function api(action, body) {
  let res;
  try {
    res = await fetch(`${API}/api/admin/calendar${action ? '/' + action : ''}`, {
      method: action ? 'POST' : 'GET', mode: 'cors', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: action ? JSON.stringify(body || {}) : undefined,
    });
  } catch {
    throw new Error('The course server did not answer. Check the Internet and try again.');
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data) return data;
  // The calendar explains its own refusals (also a 404 for a session that was removed). Only the two answers from outside it are replaced.
  const own = data && data.error && data.error !== 'Unauthorized' ? data.error : '';
  const err = new Error(own || SAY[res.status] || 'The calendar could not be read. Try again.');
  err.data = data || {};
  throw err;
}

if (token) mountCalendar(document.getElementById('calendar'), { api });
else location.replace('index.html?next=course-calendar.html');
