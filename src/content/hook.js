// Runs in the page's own JavaScript world (manifest "world": "MAIN") on LeetCode and CodeChef.
// Both sites submit code with fetch/XHR, so we watch those calls and pass the submit request
// (code + language) and its response (submission id) to the extension's content script.
(() => {
  if (window.__cpSyncHooked) return;
  window.__cpSyncHooked = true;

  const WATCH = [
    /\/problems\/[^/]+\/submit\/?(?:[?#]|$)/, // LeetCode, incl. /contest/api/<c>/problems/<slug>/submit/
    /\/api\/ide\/submit\/?(?:[?#]|$)/, // CodeChef
  ];
  const watched = (method, url) =>
    String(method).toUpperCase() === 'POST' && WATCH.some((re) => re.test(url));
  const absolute = (u) => {
    try {
      return new URL(u, location.href).href;
    } catch {
      return String(u);
    }
  };

  function serialize(body) {
    if (body == null) return null;
    if (typeof body === 'string') return body;
    if (body instanceof URLSearchParams) return Object.fromEntries(body);
    if (body instanceof FormData) {
      const o = {};
      for (const [k, v] of body) if (typeof v === 'string') o[k] = v;
      return o;
    }
    return null;
  }

  const post = (data) => window.postMessage({ source: 'cp-sync-hook', ...data }, location.origin);

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    let bodyPromise = null;
    let url = '';
    let method = 'GET';
    try {
      const isReq = typeof Request !== 'undefined' && input instanceof Request;
      url = absolute(isReq ? input.url : input);
      method = init?.method || (isReq ? input.method : 'GET');
      if (watched(method, url)) {
        bodyPromise =
          init && 'body' in init
            ? Promise.resolve(serialize(init.body))
            : isReq
              ? input
                  .clone()
                  .text()
                  .catch(() => null)
              : Promise.resolve(null);
      }
    } catch {}
    const p = origFetch.apply(this, arguments);
    if (bodyPromise) {
      p.then((res) =>
        res
          .clone()
          .text()
          .then(async (text) =>
            post({ url, method, body: await bodyPromise, status: res.status, response: text }),
          ),
      ).catch(() => {});
    }
    return p;
  };

  const XHR = XMLHttpRequest.prototype;
  const origOpen = XHR.open;
  const origSend = XHR.send;
  XHR.open = function (method, url) {
    try {
      this.__cpSync = { method: String(method), url: absolute(url) };
    } catch {}
    return origOpen.apply(this, arguments);
  };
  XHR.send = function (body) {
    const info = this.__cpSync;
    if (info && watched(info.method, info.url)) {
      const sent = serialize(body);
      this.addEventListener('load', () => {
        let text = null;
        try {
          if (this.responseType === '' || this.responseType === 'text') text = this.responseText;
          else if (this.responseType === 'json') text = JSON.stringify(this.response);
        } catch {}
        post({ url: info.url, method: info.method, body: sent, status: this.status, response: text });
      });
    }
    return origSend.apply(this, arguments);
  };
})();
