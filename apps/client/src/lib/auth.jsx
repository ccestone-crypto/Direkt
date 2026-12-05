// Sign-in state for the header. Backend functions only serve signed-in users.
import { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";

const RETURN_KEY = "direkt.returnHash";

// What happens when a page needs a signed-in user and the visitor isn't one. HQ keeps the
// default (Base44 login); the public client app sends visitors to its interest form instead.
let signedOutHandler = null;
export function setSignedOutHandler(fn) {
  signedOutHandler = fn;
}
/** Called by callSignedIn() for signed-out visitors. */
export function handleSignedOut() {
  if (signedOutHandler) signedOutHandler();
  else signIn();
}

/**
 * Send the visitor to Base44's login. The return address carries no #/page: Base44 hands the token
 * back as ?access_token=..., which the SDK only reads from the query string, so the page is kept in
 * sessionStorage and restored by restoreAfterLogin().
 */
export function signIn() {
  try {
    sessionStorage.setItem(RETURN_KEY, window.location.hash);
  } catch {}
  base44.auth.redirectToLogin(window.location.origin + window.location.pathname);
}

/** Call once at startup: puts the visitor back on the page they signed in from. */
export function restoreAfterLogin() {
  try {
    const hash = sessionStorage.getItem(RETURN_KEY);
    if (hash == null) return;
    sessionStorage.removeItem(RETURN_KEY);
    if (hash && !window.location.hash) window.location.hash = hash;
  } catch {}
}

/** `signedOut` replaces the Sign in button (the client app shows "Register interest"). */
export function AuthButton({ signedOut } = {}) {
  const [user, setUser] = useState(undefined); // undefined = checking, null = signed out
  useEffect(() => {
    base44.auth
      .isAuthenticated()
      .then((ok) => (ok ? base44.auth.me() : null))
      .then(setUser)
      .catch(() => setUser(null));
  }, []);
  if (user === undefined) return null;
  return user ? (
    <span className="row small">
      <span className="muted">{user.email}</span>
      <button className="btn btn-outline" onClick={() => base44.auth.logout(window.location.origin + window.location.pathname)}>Sign out</button>
    </span>
  ) : (
    signedOut ?? <button className="btn btn-primary" onClick={signIn}>Sign in</button>
  );
}
