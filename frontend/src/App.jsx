import { useState, useEffect } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import Layout from "./components/Layout.jsx";
import Login from "./pages/Login.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import Compose from "./pages/Compose.jsx";
import Companies from "./pages/Companies.jsx";
import Templates from "./pages/Templates.jsx";
import History from "./pages/History.jsx";
import Analytics from "./pages/Analytics.jsx";
import Settings from "./pages/Settings.jsx";
import Calendar from "./pages/Calendar.jsx";
import FollowUps from "./pages/FollowUps.jsx";

export default function App() {
  const [authed, setAuthed] = useState(false);
  const [role, setRole] = useState("guest");

  useEffect(() => {
    if (localStorage.getItem("mf_token")) {
      setAuthed(true);
      setRole(localStorage.getItem("mf_role") || "guest");
    }
  }, []);

  const logout = () => {
    localStorage.removeItem("mf_token");
    localStorage.removeItem("mf_role");
    setAuthed(false);
  };

  if (!authed) {
    return <Login onSuccess={(r) => { setRole(r || "guest"); setAuthed(true); }} />;
  }

  const isOwner = role === "owner";

  return (
    <Layout onLogout={logout} role={role}>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/companies" element={<Companies />} />
        <Route path="/compose" element={<Compose />} />
        <Route path="/templates" element={<Templates />} />
        {/* Reply detection runs on the owner's inbox — owner only */}
        {isOwner && <Route path="/follow-ups" element={<FollowUps />} />}
        <Route path="/history" element={<History />} />
        <Route path="/calendar" element={<Calendar />} />
        <Route path="/analytics" element={<Analytics />} />
        <Route path="/settings" element={<Settings role={role} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}
