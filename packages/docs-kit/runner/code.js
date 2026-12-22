/*
 * The docs runner's code frame (todo/interactive_docs.md §5.1). It is loaded with
 * sandbox="allow-scripts" (an opaque origin: no storage, no cookies) and a CSP with
 * connect-src 'none', so the reader's code has no network at all. ctx.fetch asks the trusted
 * frame, which prices, confirms, signs and sends the request and posts back the response.
 * A classic script on purpose: a module script would need CORS from an opaque origin.
 */
(function () {
  'use strict';
  var parentWindow = window.parent;
  var pending = new Map();
  var counter = 0;
  // Belt and braces: the CSP already blocks these; removing them makes failures obvious.
  ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker'].forEach(function (name) {
    try { Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false }); } catch (_e) { /* ignore */ }
  });
  try { Object.defineProperty(navigator, 'sendBeacon', { value: undefined }); } catch (_e) { /* ignore */ }
  var send = function (message) { parentWindow.postMessage(message, '*'); };
  var text = function (values) { return values.map(function (v) { return typeof v === 'string' ? v : JSON.stringify(v); }).join(' '); };
  var plain = function (value) { return JSON.parse(JSON.stringify(value === undefined ? null : value)); };

  function ctxFetch(input, init) {
    init = init || {};
    var body = init.body;
    if (body !== undefined && body !== null && typeof body !== 'string') return Promise.reject(new Error('ctx.fetch takes a string body (use JSON.stringify)'));
    return new Promise(function (resolve, reject) {
      var reqId = String(++counter);
      pending.set(reqId, { resolve: resolve, reject: reject });
      var headers = init.headers instanceof Headers ? Object.fromEntries(init.headers) : (init.headers || {});
      send({ type: 'fetch', reqId: reqId, url: String(input), method: String(init.method || 'GET').toUpperCase(), headers: plain(headers), body: body === undefined ? null : body });
    });
  }

  window.addEventListener('message', function (event) {
    if (event.source !== parentWindow) return;
    var message = event.data || {};
    if (message.type === 'fetch-result') {
      var waiter = pending.get(message.reqId);
      if (!waiter) return;
      pending.delete(message.reqId);
      if (message.ok) waiter.resolve(new Response(message.body, { status: message.status, headers: message.headers }));
      else { var error = new Error(message.error); error.code = message.code; waiter.reject(error); }
      return;
    }
    if (message.type !== 'run-cell') return;
    var scope = message.scope || {};
    var ctx = {
      fetch: ctxFetch, sites: Object.freeze(scope.sites || {}), dba: Object.freeze(scope.dba || {}), state: scope.state || {},
      log: function () { send({ type: 'log', text: text(Array.prototype.slice.call(arguments)) }); },
      show: function (kind, data) { send({ type: 'show', kind: String(kind), data: plain(data) }); }
    };
    var url = URL.createObjectURL(new Blob([message.source], { type: 'text/javascript' }));
    import(url).then(function (module) {
      if (typeof module.run !== 'function') throw new Error('a step exports async function run(ctx)');
      return module.run(ctx);
    }).then(function () {
      send({ type: 'cell-done', id: message.id, state: plain(ctx.state) });
    }).catch(function (error) {
      send({ type: 'cell-error', id: message.id, message: String(error && error.message || error) });
    }).finally(function () { URL.revokeObjectURL(url); });
  });
  send({ type: 'ready' });
})();
