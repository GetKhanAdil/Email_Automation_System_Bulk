import { useState } from "react";
import { api } from "../lib/api.js";
import { useToast } from "../lib/toast.jsx";
import { IconMail } from "../components/Icons.jsx";

export default function Login({ onSuccess }) {
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const toast = useToast();

  const finish = (data) => {
    localStorage.setItem("mf_token", data.token);
    localStorage.setItem("mf_role", data.role);
    onSuccess(data.role);
  };

  const ownerLogin = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const { data } = await api.post("/login", { mode: "owner", password });
      toast.success("Welcome back!");
      finish(data);
    } catch {
      toast.error("Incorrect password");
    } finally {
      setLoading(false);
    }
  };

  const guestLogin = async () => {
    setLoading(true);
    try {
      const { data } = await api.post("/login", { mode: "guest" });
      toast.success("Browsing as guest");
      finish(data);
    } catch {
      toast.error("Could not start guest session");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-brand-600 to-brand-900 p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white p-8 shadow-xl dark:bg-slate-900">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-600 text-white">
            <IconMail />
          </span>
          <div>
            <h1 className="text-xl font-extrabold">MailFlow</h1>
            <p className="text-sm text-slate-500">Email Automation for Placement Cells</p>
          </div>
        </div>

        <form onSubmit={ownerLogin} className="space-y-4">
          <div>
            <label className="label">Owner password</label>
            <input
              type="password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter owner password"
              autoFocus
            />
          </div>
          <button className="btn btn-primary w-full" disabled={loading}>
            {loading ? "Please wait…" : "Sign in as Owner"}
          </button>
        </form>

        <div className="my-4 flex items-center gap-3 text-xs text-slate-400">
          <span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
          or
          <span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
        </div>

        <button className="btn btn-ghost w-full border border-slate-200 dark:border-slate-700" disabled={loading} onClick={guestLogin}>
          Continue as Guest
        </button>
        <p className="mt-3 text-center text-xs text-slate-400">
          Guests can explore the app, but must add their own Gmail app password and Groq API key in Settings to send emails or use AI.
        </p>
      </div>
    </div>
  );
}
