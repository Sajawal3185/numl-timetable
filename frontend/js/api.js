// frontend/js/api.js
// Owner: Taha. Others ask Taha for changes.
(function () {
  const API_BASE = "https://numl-timetable-api.onrender.com";  // "" = use mock files
  const MOCK_DIR = "../mock/";
  const TOKEN_KEY = "numlToken";
  const LOGIN_PAGE = "login.html";
  const LOGIN_PATH = "/api/auth/login";

  window.NUML = window.NUML || {};
  const NUML = window.NUML;
  NUML.API_BASE = API_BASE;   // archive.js needs it for file downloads (blobs, not JSON)

  NUML.getToken = () => localStorage.getItem(TOKEN_KEY);
  NUML.setToken = (t) => localStorage.setItem(TOKEN_KEY, t);
  NUML.clearToken = () => localStorage.removeItem(TOKEN_KEY);

  function mockUrl(path) {
    const clean = path.split("?")[0].replace(/^\/api\//, "").replace(/\//g, "-");
    return MOCK_DIR + clean + ".json";
  }

  NUML.api = async function (path, options = {}) {
    if (!API_BASE) {
      const res = await fetch(mockUrl(path));
      if (!res.ok) throw new Error("Mock file missing: " + mockUrl(path));
      return res.json();
    }

    const headers = Object.assign({}, options.headers);
    const token = NUML.getToken();
    if (token) headers["Authorization"] = "Bearer " + token;

    let body = options.body;
    if (body && !(body instanceof FormData) && typeof body === "object") {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(body);
    }

    const res = await fetch(API_BASE + path, Object.assign({}, options, { headers, body }));

    if (res.status === 401 && path !== LOGIN_PATH) {
      // the admin login on admin pages or for an admin (common.js), the student
      // one elsewhere; chosen BEFORE anything is cleared, like logout()
      const loginPage = NUML.loginPage ? NUML.loginPage() : LOGIN_PAGE;
      NUML.clearToken();
      // "login.html", or "login" under Netlify's Pretty URLs
      const here = location.pathname.split("/").pop().toLowerCase();
      if (here !== LOGIN_PAGE && here + ".html" !== LOGIN_PAGE) location.href = loginPage;
      throw new Error("Unauthorized");
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // detail is a sentence; a validation list ([{msg}] or strings) is joined into one
      const detail = Array.isArray(data.detail)
        ? data.detail.map((d) => (d && d.msg) || String(d)).join(" ")
        : data.detail;
      const err = new Error(typeof detail === "string" && detail ? detail : "Request failed");
      err.status = res.status;
      err.detail = data.detail;
      // signup/forgot: a 429 WITH Retry-After is the per-minute limit, without it a lockout
      const retry = res.headers.get("Retry-After");
      err.retryAfter = retry == null ? null : Number(retry);
      throw err;
    }
    return data;
  };
})();