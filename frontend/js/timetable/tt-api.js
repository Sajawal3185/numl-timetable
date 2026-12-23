/* ==========================================================================
   tt-api.js  -  TEMPORARY request helper for the Timetable Automation pages.

   TEMPORARY: the release plan (F-3) gives the shared helper to the owner of
   frontend/js/api.js as NUML.api(). That file does not exist on main yet, so
   this one stands in. When NUML.api lands, replace TTApi.request() calls with
   it and delete this file. Keep the same rules when you do:

     1. The JWT is the only thing stored (localStorage[TT_CONFIG.TOKEN_KEY]).
     2. It is sent as "Authorization: Bearer <token>".
     3. A 401 from ANY call except login clears the token and goes to the
        timetable login. Login is excluded because a wrong password is also a
        401 and must show a message, not reload the page.
     4. Every non-2xx status becomes an ApiError with a readable message. So
        does a 2xx whose body isn't JSON (a wrong API_BASE or a proxy page), an
        empty 2xx other than 204 No Content, and a request with no answer
        within REQUEST_TIMEOUT_MS.

   Load order: tt-config.js, tt-mock.js, tt-api.js, then the page scripts.
   ========================================================================== */
(function () {
  "use strict";

  const C = window.TT_CONFIG;

  /* An Error that also carries the HTTP status and the raw FastAPI "detail",
     so a page can special-case 409 (show the conflicts list) without parsing
     the message string. status 0 = the request never got an answer.
     retryAfter = seconds from a Retry-After header (the per-address limits), or null. */
  class ApiError extends Error {
    constructor(status, detail, message, retryAfter) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.detail = detail;
      this.retryAfter = retryAfter == null ? null : retryAfter;
    }
  }

  /* No answer within this long -> "took too long", instead of a button stuck on "Sending…". */
  const REQUEST_TIMEOUT_MS = 20000;

  /* ---- Token storage -------------------------------------------------- */
  /* try/catch because storage can throw (private mode, blocked site data).
     Failing closed (no token) just means "log in again". */
  function getToken() {
    try { return localStorage.getItem(C.TOKEN_KEY) || ""; } catch (e) { return ""; }
  }
  function setToken(token) {
    try { localStorage.setItem(C.TOKEN_KEY, token); } catch (e) { /* login will fail visibly on next page */ }
  }
  function clearToken() {
    try { localStorage.removeItem(C.TOKEN_KEY); } catch (e) { /* nothing stored then */ }
    try { sessionStorage.removeItem(C.LOGIN_NOTICE_KEY); } catch (e) { /* nothing stored then */ }
  }

  /* A staff login (not a reload, not an already-signed-in visit): the first
     Timetable page then shows the unread notifications once (R47, Q12).
     Per tab, so another open tab does not show it too. */
  function flagFreshLogin(user) {
    if (!user || user.role === "student") return;   // students go to the Archive
    try { sessionStorage.setItem(C.LOGIN_NOTICE_KEY, "1"); } catch (e) { /* no popup then */ }
  }

  /* replace() instead of href= so the Back button does not return to a page
     that will just bounce again. */
  function goToLogin() {
    clearToken();
    window.location.replace(C.PAGES.login);
  }

  /* ---- Turning FastAPI errors into sentences ----------------------------
     FastAPI sends {"detail": ...} where detail is
       - a string                     (HTTPException("..."))
       - a list of {loc, msg}         (422 validation errors)
       - an object {message, ...}     (the swap 409 with its conflicts list) */
  function detailText(detail) {
    if (detail == null) return "";
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      return detail.map((d) => {
        const where = Array.isArray(d.loc) ? d.loc.filter((p) => p !== "body").join(".") : "";
        return where ? where + ": " + d.msg : String(d.msg || "");
      }).join("; ");
    }
    if (typeof detail === "object" && detail.message) return String(detail.message);
    return "";
  }

  /* "in 30 seconds" / "in about 2 minutes" from Retry-After seconds; "" if unknown. */
  function waitText(seconds) {
    if (!(seconds > 0)) return "";
    if (seconds < 90) {
      const s = Math.ceil(seconds);
      return "in " + s + (s === 1 ? " second" : " seconds");
    }
    return "in about " + Math.ceil(seconds / 60) + " minutes";
  }

  function describe(status, detail, retryAfter) {
    const text = detailText(detail);
    if (status === 0) {
      return text || "Cannot reach the server. Check your internet connection and try again.";
    }
    if (status === 429) {
      // The per-address limit answers Laravel's own "Too Many Attempts."; the code
      // endpoints answer a sentence of their own ("Please wait a minute...").
      const wait = waitText(retryAfter);
      if (!text || /^too many attempts\.?$/i.test(text)) {
        return "Too many requests from your network. " + (wait ? "Try again " + wait + "." : "Please wait a minute and try again.");
      }
      return wait ? text + " (Try again " + wait + ".)" : text;
    }
    if (status === 400) return text || "The request was not valid.";
    if (status === 401) return text || "Please log in again.";
    if (status === 403) return "Not allowed: " + (text || "your role cannot do this.");
    if (status === 404) return "Not found: " + (text || "the item does not exist.");
    if (status === 409) return text || "This clashes with something that already exists.";
    if (status === 422) return "Please check the form: " + (text || "some values are invalid.");
    if (status >= 500) return "Server error (" + status + "). Please try again, and tell the backend team if it repeats.";
    return text || "Request failed (status " + status + ").";
  }

  function queryString(query) {
    if (!query) return "";
    const params = new URLSearchParams();
    Object.keys(query).forEach((k) => {
      const v = query[k];
      if (v !== undefined && v !== null && v !== "") params.append(k, String(v));
    });
    const s = params.toString();
    return s ? "?" + s : "";
  }

  /* The error text from a body: FastAPI's {"detail"}, else Laravel's own
     {"message"} or {"errors": {field: [msg]}}, so even an unexpected shape
     shows a sentence. */
  function bodyDetail(data) {
    if (!data || typeof data !== "object") return null;
    if (data.detail != null) return data.detail;
    if (typeof data.message === "string" && data.message) return data.message;
    if (data.errors && typeof data.errors === "object") {
      const first = Object.values(data.errors)[0];
      const msg = Array.isArray(first) ? first[0] : first;
      if (typeof msg === "string") return msg;
    }
    return null;
  }

  /* ---- The one function every page uses ---------------------------------
     options.query          object -> ?a=1&b=2 (empty values dropped)
     options.body           sent as JSON; a FormData (a file upload) is sent as
                            it is, and the browser sets its multipart header
     options.redirectOn401  false only for the login call and the login
                            page's "already logged in?" check
     options.public         true for the signup and forgot-password calls: no
                            Authorization header (a stale token means nothing there)
     options.timeoutMs      overrides REQUEST_TIMEOUT_MS */
  async function request(method, path, options) {
    const opts = options || {};
    const token = opts.public ? "" : getToken();
    let status;
    let data = null;
    let retryAfter = null;

    if (C.API_BASE) {
      const isForm = typeof FormData !== "undefined" && opts.body instanceof FormData;
      const headers = { Accept: "application/json" };
      if (opts.body !== undefined && !isForm) headers["Content-Type"] = "application/json";
      if (token) headers.Authorization = "Bearer " + token;

      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), opts.timeoutMs || REQUEST_TIMEOUT_MS);
      let raw;
      try {
        const res = await fetch(C.API_BASE.replace(/\/+$/, "") + path + queryString(opts.query), {
          method,
          headers,
          body: opts.body === undefined ? undefined : (isForm ? opts.body : JSON.stringify(opts.body)),
          signal: abort.signal
        });
        status = res.status;
        const ra = Number(res.headers.get("Retry-After"));
        if (ra > 0) retryAfter = ra;
        raw = await res.text();
      } catch (e) {
        throw new ApiError(0, null, abort.signal.aborted
          ? "The server took too long to answer. Please try again."
          : describe(0, null));
      } finally {
        clearTimeout(timer);
      }

      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch (e) {
          // Not JSON: a wrong API_BASE, or a proxy/HTML error page. Never a success,
          // and never raw HTML in a message.
          if (status >= 200 && status < 300) {
            throw new ApiError(0, null, "The server sent an unexpected answer. Please try again later.");
          }
          data = raw.trim().startsWith("<") ? null : { detail: raw.slice(0, 200) };
        }
      } else if (status >= 200 && status < 300 && status !== 204) {
        // An empty 200 is no answer either (Amna's review of #135): every success
        // of this API has a JSON body, except 204 No Content (the deletes).
        throw new ApiError(0, null, "The server sent an unexpected answer. Please try again later.");
      }
    } else {
      try {
        // Mock mode: same inputs, same {status, data} outputs as the network path,
        // so nothing above or below this branch knows which one ran.
        const res = await window.TTMock.handle({
          method, path, query: opts.query || {}, body: opts.body, token
        });
        status = res.status;
        data = res.data;
      } catch (e) {
        throw new ApiError(0, null, describe(0, null));
      }
    }

    if (status >= 200 && status < 300) return data;

    const detail = bodyDetail(data);
    if (status === 401 && opts.redirectOn401 !== false) {
      goToLogin();
    }
    throw new ApiError(status, detail, describe(status, detail, retryAfter), retryAfter);
  }

  /* A student logged in here (or still holding an old Timetable session): the
     Timetable is for staff, and the student's timetable is in the Archive. The
     same token works there, so they are handed over instead of logging in again:
     the Archive's session ("numlToken" + "numlUser", common.js) gets this token
     and profile, the Timetable's is cleared, and they land on My Timetable.
     An Archive session already in this browser is replaced on purpose: the person
     who just logged in is the one at the keyboard, as when they log in on the
     Archive's own login page (it overwrites the session too). */
  function studentToArchive(me) {
    const token = getToken();
    try {
      if (token) localStorage.setItem("numlToken", token);
      localStorage.setItem("numlUser", JSON.stringify(me));
    } catch (e) { /* storage blocked: the Archive login page will ask instead */ }
    clearToken();
    window.location.replace(C.PAGES.archiveTimetable);
  }

  window.TTApi = {
    ApiError, request, describe, detailText,
    getToken, setToken, clearToken, goToLogin, flagFreshLogin,
    isMock: !C.API_BASE,
    studentToArchive
  };
})();
