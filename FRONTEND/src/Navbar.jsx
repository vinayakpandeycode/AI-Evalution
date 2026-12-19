import { useState, useEffect } from "react";
import { useNavigate, Link } from "react-router-dom";
import { API_BASE_URL } from "./api";
import { getUsableStoredToken } from "./api";
import "./Navbar.css";

function Navbar() {
  const [isScrolled, setIsScrolled] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 0);
    };
    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const navigate = useNavigate(); 

  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const tokenFromUrl = urlParams.get("token");

    if (tokenFromUrl) {
      localStorage.setItem("token", tokenFromUrl);
      window.history.replaceState(null, "", window.location.pathname); 
      setIsLoggedIn(true);
    } else {
      const token = getUsableStoredToken();
      setIsLoggedIn(!!token);
    }
  }, []);


  const handleLogout = async () => {
    try {
      await fetch(`${API_BASE_URL}/api/auth/logout`, {
        method: "POST",
        credentials: "include",
      });
    } catch (error) {
      console.error("Could not clear the server auth cookie:", error);
    } finally {
      localStorage.removeItem("token");
      setIsLoggedIn(false);
      navigate("/login");
    }
  };

  return (
    <div className="app">
      <nav className={`navbar content ${isScrolled ? "scrolled" : ""}`}>
        <div className="logo">
          AI-Evaluate
        </div>

        <button className="hamburger" onClick={() => setMenuOpen(!menuOpen)}>
          &#9776;
        </button>

        <ul className={`nav-links ${menuOpen ? "open" : ""}`}>
          <li><Link to="/dashboard">Dashboard</Link></li>
          <li><Link to="/learning">Learning</Link></li>
          <li><Link to="/forms">Forms</Link></li>
          <li><Link to="/Board">White Board</Link></li>
          <li><Link to="/TopicPPTGenerator">Generate PPT<span className="new-badge">New</span></Link></li>
        </ul>
        
        {isLoggedIn ? (
          <button className="sign-up" onClick={handleLogout}>Logout</button>
        ) : (
          <button className="sign-up" onClick={() => navigate("/signup")}>Sign Up</button>
        )}

        {menuOpen && (
          <div className="mobile-menu">
            <ul>
              <li><Link to="/dashboard">Dashboard</Link></li>
              <li><Link to="/learning">Learning</Link></li>
              <li><Link to="/forms">Forms</Link></li>
              <li><Link to="/Board">White Board</Link></li>
              <li><Link to="/TopicPPTGenerator">Generate PPT<span className="new-badge">New</span></Link></li>
            </ul>
          </div>
        )}
      </nav>
    </div>
  );
}

export default Navbar;
