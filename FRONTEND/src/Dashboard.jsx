import { useEffect, useState } from "react";
import axios from "axios";
import { Link } from "react-router-dom";
import Navbar from "./Navbar";
import Footer from "./Footer";
import { API_BASE_URL, getAuthHeaders, handleUnauthorized } from "./api";
import "./Dashboard.css";

export default function Dashboard() {
  const [evaluations, setEvaluations] = useState([]);
  const [summary, setSummary] = useState({
    total: 0,
    completed: 0,
    needsReview: 0,
    averagePercentage: 0,
  });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    axios
      .get(`${API_BASE_URL}/api/evaluations`, { headers: getAuthHeaders() })
      .then((response) => {
        if (!active) return;
        setEvaluations(response.data.evaluations || []);
        setSummary(response.data.summary || {
          total: 0,
          completed: 0,
          needsReview: 0,
          averagePercentage: 0,
        });
      })
      .catch((requestError) => {
        handleUnauthorized(requestError);
        if (active) {
          setError(
            requestError.response?.data?.message ||
              "Could not load evaluation history."
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="dashboard-page">
      <Navbar />
      <main className="dashboard-content">
        <header className="dashboard-header">
          <div>
            <p>AI-EvaluAIte</p>
            <h1>Evaluation dashboard</h1>
          </div>
          <Link className="dashboard-new-button" to="/forms">
            New evaluation
          </Link>
        </header>

        {error && <p className="dashboard-error" role="alert">{error}</p>}
        {loading ? (
          <p>Loading evaluation history...</p>
        ) : (
          <>
            <section className="dashboard-summary" aria-label="Evaluation summary">
              <div><span>Total evaluations</span><strong>{summary.total}</strong></div>
              <div><span>Completed</span><strong>{summary.completed}</strong></div>
              <div><span>Needs review</span><strong>{summary.needsReview}</strong></div>
              <div><span>Average score</span><strong>{Number(summary.averagePercentage || 0).toFixed(1)}%</strong></div>
            </section>

            <section className="dashboard-history">
              <h2>Recent evaluations</h2>
              {evaluations.length ? (
                <div className="dashboard-history-list">
                  {evaluations.map((evaluation) => (
                    <Link
                      className="dashboard-history-item"
                      key={evaluation._id}
                      to={
                        evaluation.workflowStage &&
                        evaluation.workflowStage !== "legacy" &&
                        evaluation.status !== "evaluated"
                          ? `/forms/${evaluation._id}`
                          : `/scorecard/${evaluation._id}`
                      }
                    >
                      <div>
                        <strong>
                          {evaluation.status === "evaluated"
                            ? `${evaluation.totalAwarded ?? 0} / ${evaluation.totalMaximum ?? 0}`
                            : "Needs review"}
                        </strong>
                        <span>
                          {evaluation.difficulty} difficulty · {evaluation.questions?.length || 0} questions
                        </span>
                      </div>
                      <span>
                        {evaluation.status === "evaluated"
                          ? `${Number(evaluation.percentage || 0).toFixed(1)}%`
                          : "Continue"}
                      </span>
                    </Link>
                  ))}
                </div>
              ) : (
                <div className="dashboard-empty">
                  <p>No evaluations yet.</p>
                  <Link to="/forms">Upload the first answer sheet</Link>
                </div>
              )}
            </section>
          </>
        )}
      </main>
      <Footer />
    </div>
  );
}
