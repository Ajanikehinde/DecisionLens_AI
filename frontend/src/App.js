import React from "react";
import "@/App.css";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { AuthProvider } from "@/contexts/AuthContext";
import ProtectedRoute from "@/components/ProtectedRoute";
import PublicOnlyRoute from "@/components/PublicOnlyRoute";
import Layout from "@/components/Layout";
import Login from "@/pages/Login";
import Register from "@/pages/Register";
import Dashboard from "@/pages/Dashboard";
import Decisions from "@/pages/Decisions";
import NewDecision from "@/pages/NewDecision";
import AIChat from "@/pages/AIChat";
import Analytics from "@/pages/Analytics";
import Sources from "@/pages/Sources";
import Settings from "@/pages/Settings";
import About from "@/pages/About";
import DecisionDetail from "@/pages/DecisionDetail";
import Pricing from "@/pages/Pricing";
import NotFound from "@/pages/NotFound";

function App() {
  return (
    <div className="App">
      <BrowserRouter>
        <AuthProvider>
          <Routes>
            {/* A session restored from the shared cookie jar -- on refresh, or after a
                sign-in in another tab -- must not be left looking at the sign-in form. */}
            <Route
              path="/login"
              element={
                <PublicOnlyRoute>
                  <Login />
                </PublicOnlyRoute>
              }
            />
            <Route
              path="/register"
              element={
                <PublicOnlyRoute>
                  <Register />
                </PublicOnlyRoute>
              }
            />
            <Route
              path="/"
              element={
                <ProtectedRoute>
                  <Layout />
                </ProtectedRoute>
              }
            >
              <Route index element={<Dashboard />} />
              <Route path="decisions" element={<Decisions />} />
              <Route path="decisions/new" element={<NewDecision />} />
              <Route path="decisions/:id" element={<DecisionDetail />} />
              <Route path="chat" element={<AIChat />} />
              <Route path="analytics" element={<Analytics />} />
              <Route path="sources" element={<Sources />} />
              <Route path="pricing" element={<Pricing />} />
              <Route path="settings" element={<Settings />} />
              <Route path="about" element={<About />} />
              {/* Any unmatched path stays inside the layout and keeps its URL. It must not be
                  a redirect: the previous `<Navigate to="/">` rewrote the address bar, so a
                  deep link that failed to match was indistinguishable from "the app returned
                  me to the dashboard", and the original path was lost from history. */}
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </div>
  );
}

export default App;
