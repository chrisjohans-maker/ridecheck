// fetch() with one time limit for the whole download: the headers AND the body.
// AbortSignal.timeout() isn't on iOS < 16.4, and a limit that stops once the
// headers arrive lets a connection that stalls mid-body hang its caller
// forever (a "Fetching weather…" spinner that never clears). json() and
// text() on the returned response share the same deadline as the request.
export function fetchWithTimeout(url, opts = {}, ms = 8000, doFetch = (...a) => fetch(...a)) {
  const controller = new AbortController();
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error(`Timed out after ${ms} ms`)); }, ms);
  });
  expired.catch(() => {}); // nobody may be listening by the time it fires
  const inTime = p => Promise.race([p, expired]);
  return inTime(doFetch(url, { ...opts, signal: controller.signal })).then(res => {
    for (const k of ['json', 'text']) {
      const read = typeof res[k] === 'function' ? res[k].bind(res) : null;
      if (read) res[k] = () => inTime(read()).finally(() => clearTimeout(timer));
    }
    return res;
  }, err => { clearTimeout(timer); throw err; });
}
