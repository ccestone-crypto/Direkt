// Sign-in state for the header. Backend functions only serve signed-in users.
import { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";

export function AuthButton() {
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
      <button className="btn btn-outline" onClick={() => base44.auth.logout(window.location.href)}>Sign out</button>
    </span>
  ) : (
    <button className="btn btn-primary" onClick={() => base44.auth.redirectToLogin(window.location.href)}>Sign in</button>
  );
}
