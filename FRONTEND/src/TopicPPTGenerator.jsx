import React, { useState } from "react";
import Navbar from "./Navbar";
import Footer from "./Footer";
import { API_BASE_URL, getAuthHeaders } from "./api";
import "./TopicPPTGenerator.css";

const TopicPPTGenerator = () => {
  const [topic, setTopic] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (topic.trim() === "") {
      alert("Please enter a topic!");
      return;
    }

    setLoading(true);

    try {
      const response = await fetch(`${API_BASE_URL}/api/ppt`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...getAuthHeaders(),
        },
        credentials: "include",
        body: JSON.stringify({ topic }),
      });

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        throw new Error(errorBody.error || "Failed to generate PPT.");
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Generated_PPT_${topic.replace(/[^a-z0-9_-]/gi, "_")}.pptx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
    } catch (error) {
      alert(error.message || "Failed to generate PPT. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Navbar />
      <div className="ppt-container">
        <h2>Generate a PowerPoint</h2>
        <p>Enter a topic, and we'll create a structured PPT for you.</p>
        <form onSubmit={handleSubmit} className="ppt-form">
          <input
            type="text"
            placeholder="Enter topic for PPT..."
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            className="ppt-input"
          />
          <button type="submit" className="ppt-button" disabled={loading}>
            {loading ? "Generating..." : "Generate PPT"}
          </button>
        </form>
      </div>
      <Footer />
    </>
  );
};

export default TopicPPTGenerator;
