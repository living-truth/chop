const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const code = fs.readFileSync(require("node:path").join(__dirname, "../docs/app.js"), "utf8");
const authCode = code.split("/* ---------- auth screen ---------- */")[1].replace(/\n}\s*$/, "");
const user = { user: { id: "test-user" }, access_token: "test-token" };

function harness({ hash = "", search = "", remembered = null, requestError = null, updateError = null } = {}) {
  const elements = new Map(), calls = [], timers = [];
  const state = new Map(remembered ? [["chop_password_recovery", remembered]] : []);
  let authCallback;
  const $ = id => {
    if (!elements.has(id)) elements.set(id, {
      hidden: id === "recovery-form", disabled: false, value: "", textContent: "",
      addEventListener(type, handler) { this[type] = handler; },
      focus() {}, reportValidity() { return this.value.includes("@"); }
    });
    return elements.get(id);
  };
  const sb = { auth: {
    onAuthStateChange(fn) { authCallback = fn; },
    async resetPasswordForEmail(email, options) { calls.push(["request", email, options.redirectTo]); return { error: requestError }; },
    async updateUser({ password }) {
      calls.push(["update", password]);
      if (!updateError) authCallback("USER_UPDATED", user);
      return { error: updateError };
    },
    async signOut(options) { calls.push(["signOut", options.scope]); authCallback("SIGNED_OUT", null); return { error: null }; }
  }};
  const context = {
    $, sb, session: null, initClient: () => true, URLSearchParams,
    location: { origin: "https://living-truth.github.io", pathname: "/chop/", hash, search, href: "https://living-truth.github.io/chop/" + search + hash },
    sessionStorage: { setItem: (k, v) => state.set(k, v), getItem: k => state.get(k) ?? null, removeItem: k => state.delete(k) },
    history: { replaceState() {} }, hideLoader() {}, render() { calls.push(["render"]); },
    reload: async () => calls.push(["reload"]), finishOpenRouter: async () => {},
    store: { get: () => true }, healthPrompt() {}, showWelcome() {}, toast: msg => calls.push(["toast", msg]),
    setTimeout: (fn, delay) => { if (delay !== 9000) timers.push(fn); }
  };
  vm.runInNewContext(authCode, context);
  const flush = async () => { while (timers.length) { timers.shift()(); await Promise.resolve(); } };
  return { $, calls, state, fire: (event, s) => authCallback(event, s), flush, submit: id => $(id).submit({ preventDefault() {} }) };
}

test("requests a reset for the entered email with a clean app URL", async () => {
  const h = harness({hash: "#today", search: "?or=1"});
  await h.$("a-forgot").click();
  assert.equal(h.calls.length, 0);
  h.$("a-email").value = "test@example.com";
  await h.$("a-forgot").click();
  assert.deepEqual(h.calls[0], ["request", "test@example.com", "https://living-truth.github.io/chop/"]);
  assert.match(h.$("a-note").textContent, /If an account exists/);
  assert.equal(h.$("a-forgot").disabled, false);
});

test("request errors do not expose account existence or leave the button disabled", async () => {
  const h = harness({ requestError: new Error("unknown user") });
  h.$("a-email").value = "test@example.com";
  await h.$("a-forgot").click();
  assert.doesNotMatch(h.$("a-note").textContent, /unknown user/);
  assert.equal(h.$("a-forgot").disabled, false);
});

test("recovery intercepts initial session and checks matching passwords", async () => {
  const h = harness({ hash: "#type=recovery&access_token=sample" });
  h.fire("INITIAL_SESSION", user);
  h.fire("PASSWORD_RECOVERY", user);
  await h.flush();
  assert.equal(h.$("recovery-form").hidden, false);
  assert.equal(h.$("app").hidden, true);
  assert.equal(h.calls.length, 0);
  h.$("r-pass").value = "sample-password"; h.$("r-confirm").value = "mismatch";
  await h.submit("recovery-form");
  assert.match(h.$("r-note").textContent, /don't match/);
  assert.equal(h.calls.length, 0);
  h.$("r-confirm").value = "sample-password";
  await h.submit("recovery-form"); await h.flush();
  assert.deepEqual(h.calls[0], ["update", "sample-password"]);
  assert.equal(h.$("r-pass").value, "");
  assert.equal(h.$("r-confirm").value, "");
  assert.equal(h.state.size, 0);
  assert.equal(h.$("app").hidden, false);
  assert.equal(h.calls.filter(x => x[0] === "reload").length, 1);
});

test("recovery survives reload and stays open after update failure", async () => {
  const h = harness({ remembered: "test-user", updateError: new Error("Weak password") });
  h.fire("INITIAL_SESSION", user); await h.flush();
  assert.equal(h.$("recovery-form").hidden, false);
  h.$("r-pass").value = h.$("r-confirm").value = "weak-password";
  await h.submit("recovery-form"); await h.flush();
  assert.match(h.$("r-note").textContent, /Weak password/);
  assert.equal(h.$("recovery-form").hidden, false);
  assert.equal(h.$("r-go").disabled, false);
  assert.equal(h.$("app").hidden, true);
});

test("cancel clears recovery and signs out only this device", async () => {
  const h = harness();
  h.fire("PASSWORD_RECOVERY", user);
  await h.$("r-cancel").click(); await h.flush();
  assert.deepEqual(h.calls[0], ["signOut", "local"]);
  assert.equal(h.state.size, 0);
  assert.equal(h.$("auth-form").hidden, false);
  assert.equal(h.$("recovery-form").hidden, true);
});

test("expired or invalid link cannot use an unrelated existing session", async () => {
  const h = harness({ hash: "#error=access_denied&error_code=otp_expired" });
  h.fire("INITIAL_SESSION", user); await h.flush();
  assert.equal(h.$("recovery-form").hidden, true);
  assert.equal(h.$("app").hidden, true);
  assert.match(h.$("a-note").textContent, /expired/);
  assert.equal(h.calls.length, 0);
});

test("normal session and subsequent same-token events load the existing app once", async () => {
  const h = harness();
  h.fire("INITIAL_SESSION", user); h.fire("SIGNED_IN", user); await h.flush();
  assert.equal(h.$("app").hidden, false);
  assert.equal(h.calls.filter(x => x[0] === "reload").length, 1);
});

test("recovery session ending never submits password against a different user", async () => {
  const h = harness(); h.fire("PASSWORD_RECOVERY", user); h.fire("SIGNED_OUT", null);
  await h.flush(); h.$("r-pass").value = h.$("r-confirm").value = "sample-password";
  await h.submit("recovery-form");
  assert.equal(h.calls.some(x => x[0] === "update"), false);
});
