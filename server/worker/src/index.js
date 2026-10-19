// Brain Press company control, on Cloudflare Workers.
//
// One Worker serves both sides:
//   /enroll, /heartbeat, /events, /command-done   the desktop app
//   everything else                               the owner's dashboard
//
// The app's contract is identical to the PHP version, so moving a fleet across
// is only a change of address in control.config.json.
import { handleApi, json } from './api.js';
import { handleDashboard } from './dashboard.js';

const API_ACTIONS = new Set(['enroll', 'heartbeat', 'events', 'command-done']);

export default {
  async fetch(request, env) {
    if (!env.DB) return json({ error: 'No database is bound to this Worker.' }, 500);

    const url = new URL(request.url);
    const action = url.pathname.replace(/^\/+|\/+$/g, '').split('/').pop();

    if (API_ACTIONS.has(action)) {
      try {
        return await handleApi(action, request, env);
      } catch (error) {
        return json({ error: `The dashboard could not handle that: ${error.message}` }, 500);
      }
    }

    try {
      return await handleDashboard(request, env);
    } catch (error) {
      return new Response(`Dashboard error: ${error.message}`, { status: 500 });
    }
  }
};
