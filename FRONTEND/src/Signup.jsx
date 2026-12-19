import { useState, useEffect } from "react";
import { useNavigate, Link } from "react-router-dom";
import { FaUser, FaEnvelope, FaLock, FaGoogle } from "react-icons/fa";

import Navbar from "./Navbar";
import Footer from "./Footer";
import { API_BASE_URL } from "./api";
import { getUsableStoredToken } from "./api";
import "./Signup.css";

const Signup = () => {
  const [formData, setFormData] = useState({
    username: "",
    email: "",
    password: "",
  });

  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    const token = getUsableStoredToken();

    if (token) {
      navigate("/");
    }
  }, [navigate]);

  const handleChange = (e) => {
    setFormData({
      ...formData,
      [e.target.name]: e.target.value,
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (!formData.username || !formData.email || !formData.password) {
      setError("All fields are required");
      return;
    }

    setError("");
    setLoading(true);

    try {
      const response = await fetch(`${API_BASE_URL}/api/auth/signup`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "include",
        body: JSON.stringify(formData),
      });

      const data = await response.json();

      if (response.ok && data.token) {
        localStorage.setItem("token", data.token);
        navigate("/");
      } else if (response.ok) {
        setError("The server did not return an authentication token.");
      } else {
        if (data.msg?.toLowerCase().includes("already")) {
          setError("Email is already registered. Sign in with your existing password.");
        } else {
          setError(data.msg || "Signup failed");
        }
      }
    } catch (error) {
      console.error("Signup Error:", error);
      setError(
        error instanceof TypeError
          ? `Could not connect to the server at ${API_BASE_URL}. Please try again later.`
          : "Something went wrong"
      );
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = () => {
    window.open(`${API_BASE_URL}/api/auth/google`, "_self");
  };

  return (
    <div className="signup-container">
      <Navbar />

      <div className="signup-wrapper">
        <div className="signup-box">

          <div className="signup-left">
            HELLO <br /> WELCOME!
          </div>

          <div className="signup-right">
            <h2>Sign Up</h2>

            {error && (
              <p className="error-message">
                {error}
              </p>
            )}

            <form
              onSubmit={handleSubmit}
              className="signup-form"
            >
              <div className="input-group-signup">
                <FaUser className="input-icon" />

                <input
                  type="text"
                  name="username"
                  placeholder="Username"
                  value={formData.username}
                  onChange={handleChange}
                  required
                />
              </div>

              <div className="input-group-signup">
                <FaEnvelope className="input-icon" />

                <input
                  type="email"
                  name="email"
                  placeholder="Email"
                  value={formData.email}
                  onChange={handleChange}
                  required
                />
              </div>

              <div className="input-group-signup">
                <FaLock className="input-icon" />

                <input
                  type="password"
                  name="password"
                  placeholder="Password"
                  value={formData.password}
                  onChange={handleChange}
                  required
                />
              </div>

              <button
                type="submit"
                className="signup-button"
                disabled={loading}
              >
                {loading ? (
                  <span className="spinner"></span>
                ) : (
                  "Sign Up"
                )}
              </button>
            </form>

            <p className="or-continue-with">
              or continue with
            </p>

            <div className="google-login-container">
              <button
                onClick={handleGoogleLogin}
                className="google-button"
                type="button"
              >
                <FaGoogle className="google-icon" />
              </button>
            </div>

            <p className="login-link">
              Already have an account?{" "}
              <Link
                className="highlight-login"
                to="/login"
              >
                Login
              </Link>
            </p>
          </div>

        </div>
      </div>

      <Footer />
    </div>
  );
};

export default Signup;