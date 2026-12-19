import { useState } from "react";
import {
  HashRouter as Router,  // ⬅️ Use HashRouter instead of BrowserRouter
  Routes,
  Route,
  Navigate,
} from "react-router-dom";
import HeroSection from "./HeroSection";
import Footer from "./Footer";
import WhyChoose from "./WhyChoose";
import Form from "./Form";
import Signup from "./Signup";
import Login from "./Login";
import Scorecard from "./Scorecard";
import DetailAnalysis from "./DetailedAnalysis";
import Board from "./Board";
import Features from "./Features";
import TopicPPTGenerator from "./TopicPPTGenerator";
import Dashboard from "./Dashboard";
import Learning from "./Learning";
import { getUsableStoredToken } from "./api";

function App() {
  const [isAuthenticated] = useState(() => {
    const url = new URL(window.location.href);
    const token = url.searchParams.get("token");

    if (token) {
      localStorage.setItem("token", token);
      url.searchParams.delete("token");
      window.history.replaceState(null, "", url.toString());
      return true;
    }

    return Boolean(getUsableStoredToken());
  });

  const ProtectedRoute = ({ children }) => {
    return isAuthenticated || getUsableStoredToken() ? (
      children
    ) : (
      <Navigate to="/signup" replace />
    );
  };

  return (
    <Router> 
  
      <Routes>
        <Route path="/signup" element={<Signup />} />
        <Route path="/login" element={<Login />} />

        <Route
          path="/"
          element={
            <>
              <HeroSection />
              <WhyChoose />
              <Features />
              <Footer />
            </>
          }
        />
        <Route
          path="/forms"
          element={
            <ProtectedRoute>
              <Form />
            </ProtectedRoute>
          }
        />
        <Route
          path="/forms/:evaluationId"
          element={
            <ProtectedRoute>
              <Form />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/learning"
          element={
            <ProtectedRoute>
              <Learning />
            </ProtectedRoute>
          }
        />
        <Route
          path="/scorecard/:evaluationId"
          element={
            <ProtectedRoute>
              <Scorecard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/Board"
          element={
            <ProtectedRoute>
              <Board />
            </ProtectedRoute>
          }
        />
        <Route
          path="/analysis"
          element={
            <ProtectedRoute>
              <DetailAnalysis />
            </ProtectedRoute>
          }
        />
        <Route
          path="/TopicPPTGenerator"
          element={
            <ProtectedRoute>
              <TopicPPTGenerator />
            </ProtectedRoute>
          }
        />
      </Routes>
    </Router>
  );
}

export default App;
