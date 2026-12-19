import { useCallback, useEffect, useState } from "react";
import axios from "axios";
import Navbar from "./Navbar";
import Footer from "./Footer";
import { API_BASE_URL, getAuthHeaders } from "./api";
import "./Learning.css";

const EMPTY_INSIGHTS = {
  dataAvailable: false,
  evaluationCount: 0,
  weakAreas: [],
  strengths: [],
  performance: [],
};

function formatTime(seconds) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function Learning() {
  const [tab, setTab] = useState("practice");
  const [subject, setSubject] = useState("");
  const [topic, setTopic] = useState("");
  const [difficulty, setDifficulty] = useState("Medium");
  const [count, setCount] = useState(10);
  const [durationMinutes, setDurationMinutes] = useState(15);
  const [activeTest, setActiveTest] = useState(null);
  const [selectedAnswers, setSelectedAnswers] = useState([]);
  const [currentQuestion, setCurrentQuestion] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [testResult, setTestResult] = useState(null);
  const [solverFile, setSolverFile] = useState(null);
  const [solverSubject, setSolverSubject] = useState("");
  const [detailLevel, setDetailLevel] = useState("step_by_step");
  const [solutions, setSolutions] = useState([]);
  const [solutionId, setSolutionId] = useState("");
  const [insights, setInsights] = useState(EMPTY_INSIGHTS);
  const [studyPlan, setStudyPlan] = useState([]);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadHistoryAndInsights = useCallback(async () => {
    const [historyResponse, insightsResponse] = await Promise.all([
      axios.get(`${API_BASE_URL}/api/study/history`, {
        headers: getAuthHeaders(),
      }),
      axios.get(`${API_BASE_URL}/api/study/recommendations`, {
        headers: getAuthHeaders(),
      }),
    ]);
    setHistory(historyResponse.data.history || []);
    setInsights(insightsResponse.data || EMPTY_INSIGHTS);
  }, []);

  useEffect(() => {
    loadHistoryAndInsights().catch((requestError) => {
      setError(
        requestError.response?.data?.message ||
          "Could not load learning history."
      );
    });
  }, [loadHistoryAndInsights]);

  const generateTest = async (event) => {
    event.preventDefault();
    setError("");
    setNotice("");
    setLoading(true);
    setTestResult(null);

    try {
      const response = await axios.post(
        `${API_BASE_URL}/api/study/mcqs`,
        { subject, topic, difficulty, count: Number(count), durationMinutes: Number(durationMinutes) },
        { headers: getAuthHeaders() }
      );
      setActiveTest(response.data);
      setSelectedAnswers(response.data.questions.map(() => -1));
      setCurrentQuestion(0);
      setRemainingSeconds(response.data.durationMinutes * 60);
      setNotice("Practice test generated and saved to your history.");
      await loadHistoryAndInsights();
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          "Could not generate the practice test."
      );
    } finally {
      setLoading(false);
    }
  };

  const loadPracticeTest = async (id) => {
    setError("");
    setNotice("");
    try {
      const response = await axios.get(`${API_BASE_URL}/api/study/${id}`, {
        headers: getAuthHeaders(),
      });
      setActiveTest(response.data);
      setSelectedAnswers(response.data.questions.map(() => -1));
      setCurrentQuestion(0);
      setRemainingSeconds(response.data.durationMinutes * 60);
      setTestResult(null);
      setTab("practice");
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          "Could not load the saved practice test."
      );
    }
  };

  const submitTest = useCallback(async (confirmSubmission) => {
    if (!activeTest || submitting || testResult) return;
    if (confirmSubmission && !window.confirm("Submit this test now? Unanswered questions will be marked incorrect.")) {
      return;
    }

    setError("");
    setSubmitting(true);
    try {
      const response = await axios.post(
        `${API_BASE_URL}/api/study/${activeTest.id}/attempt`,
        { answers: selectedAnswers },
        { headers: getAuthHeaders() }
      );
      setTestResult(response.data);
      setNotice("Test submitted. Your score and answer review are ready.");
      await loadHistoryAndInsights();
    } catch (requestError) {
      setError(
        requestError.response?.data?.message || "Could not submit this test."
      );
    } finally {
      setSubmitting(false);
    }
  }, [activeTest, loadHistoryAndInsights, selectedAnswers, submitting, testResult]);

  useEffect(() => {
    if (!activeTest || testResult || submitting || remainingSeconds <= 0) return undefined;
    const timer = window.setTimeout(() => {
      setRemainingSeconds((remaining) => {
        return Math.max(0, remaining - 1);
      });
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [activeTest, remainingSeconds, submitting, testResult]);

  useEffect(() => {
    if (activeTest && !testResult && remainingSeconds === 0 && !submitting) {
      submitTest(false);
    }
  }, [activeTest, remainingSeconds, submitting, submitTest, testResult]);

  const solvePaper = async (event) => {
    event.preventDefault();
    if (!solverFile) {
      setError("Choose a PDF or image question paper.");
      return;
    }
    setError("");
    setNotice("");
    setSolutions([]);
    setLoading(true);
    const formData = new FormData();
    formData.append("questionPaper", solverFile);
    formData.append("subject", solverSubject);
    formData.append("detailLevel", detailLevel);

    try {
      const response = await axios.post(
        `${API_BASE_URL}/api/study/solver`,
        formData,
        { headers: getAuthHeaders() }
      );
      setSolutions(response.data.solutions || []);
      setSolutionId(response.data.id);
      setNotice("Solutions generated and saved to your learning history.");
      await loadHistoryAndInsights();
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          "The uploaded question paper could not be solved."
      );
    } finally {
      setLoading(false);
    }
  };

  const createStudyPlan = async () => {
    setError("");
    setLoading(true);
    try {
      const response = await axios.post(
        `${API_BASE_URL}/api/study/study-plan`,
        {},
        { headers: getAuthHeaders() }
      );
      setStudyPlan(response.data.planDays || []);
      setNotice("Study plan created from your evaluation history.");
      await loadHistoryAndInsights();
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          "Could not create a personalized study plan."
      );
    } finally {
      setLoading(false);
    }
  };

  const updatePlanDay = async (id, day, completed) => {
    setError("");
    try {
      await axios.patch(
        `${API_BASE_URL}/api/study/${id}/plan-days/${day}`,
        { completed },
        { headers: getAuthHeaders() }
      );
      await loadHistoryAndInsights();
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          "Could not update study plan progress."
      );
    }
  };

  const downloadReport = async (id) => {
    setError("");
    try {
      const response = await axios.get(
        `${API_BASE_URL}/api/study/${id}/report.pdf`,
        { headers: getAuthHeaders(), responseType: "blob" }
      );
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `learning-${id}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          "Could not download the report."
      );
    }
  };

  const selectedQuestion = activeTest?.questions[currentQuestion];
  return (
    <div className="learning-page">
      <Navbar />
      <main className="learning-content">
        <header className="learning-header">
          <div>
            <p className="learning-eyebrow">AI-EvaluAIte learning</p>
            <h1>Practice and improve</h1>
            <p>Practice tests and recommendations use your saved evaluation data.</p>
          </div>
        </header>

        <nav className="learning-tabs" aria-label="Learning tools">
          {[
            ["practice", "MCQ practice"],
            ["solver", "Question solver"],
            ["progress", "Personalized learning"],
          ].map(([key, label]) => (
            <button
              type="button"
              key={key}
              className={tab === key ? "active" : ""}
              onClick={() => {
                setTab(key);
                setError("");
              }}
            >
              {label}
            </button>
          ))}
        </nav>

        {error && <p className="learning-alert error" role="alert">{error}</p>}
        {notice && <p className="learning-alert success" role="status">{notice}</p>}

        {tab === "practice" && (
          <section className="learning-card">
            {!activeTest && (
              <>
                <h2>Generate a practice test</h2>
                <form className="learning-form" onSubmit={generateTest}>
                  <label>
                    Subject
                    <input value={subject} onChange={(event) => setSubject(event.target.value)} required maxLength={120} />
                  </label>
                  <label>
                    Topic
                    <input value={topic} onChange={(event) => setTopic(event.target.value)} required maxLength={120} />
                  </label>
                  <label>
                    Difficulty
                    <select value={difficulty} onChange={(event) => setDifficulty(event.target.value)}>
                      <option>Easy</option>
                      <option>Medium</option>
                      <option>Hard</option>
                    </select>
                  </label>
                  <label>
                    Questions (1–20)
                    <input type="number" min="1" max="20" value={count} onChange={(event) => setCount(event.target.value)} required />
                  </label>
                  <label>
                    Timer in minutes
                    <input type="number" min="1" max="180" value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} required />
                  </label>
                  <button type="submit" disabled={loading}>{loading ? "Generating..." : "Generate and start"}</button>
                </form>
              </>
            )}

            {activeTest && !testResult && selectedQuestion && (
              <div className="practice-test">
                <header className="practice-test-header">
                  <div>
                    <h2>{activeTest.title}</h2>
                    <p>Question {currentQuestion + 1} of {activeTest.questions.length}</p>
                  </div>
                  <strong className={remainingSeconds < 60 ? "timer urgent" : "timer"}>
                    {formatTime(remainingSeconds)}
                  </strong>
                </header>
                <h3>{selectedQuestion.prompt}</h3>
                <fieldset className="practice-options">
                  <legend className="visually-hidden">Answer options</legend>
                  {selectedQuestion.options.map((option, index) => (
                    <label key={`${index}-${option}`}>
                      <input
                        type="radio"
                        name={`question-${currentQuestion}`}
                        checked={selectedAnswers[currentQuestion] === index}
                        onChange={() => setSelectedAnswers((answers) =>
                          answers.map((answer, answerIndex) =>
                            answerIndex === currentQuestion ? index : answer
                          )
                        )}
                      />
                      <span>{option}</span>
                    </label>
                  ))}
                </fieldset>
                <div className="practice-navigation">
                  <button type="button" onClick={() => setCurrentQuestion((index) => Math.max(0, index - 1))} disabled={currentQuestion === 0}>Previous</button>
                  <span>{selectedAnswers.filter((answer) => answer >= 0).length} answered</span>
                  {currentQuestion < activeTest.questions.length - 1 ? (
                    <button type="button" onClick={() => setCurrentQuestion((index) => Math.min(activeTest.questions.length - 1, index + 1))}>Next</button>
                  ) : (
                    <button type="button" onClick={() => submitTest(true)} disabled={submitting}>{submitting ? "Submitting..." : "Submit test"}</button>
                  )}
                </div>
              </div>
            )}

            {testResult && (
              <div className="test-review">
                <h2>Test result: {testResult.score} / {testResult.maximum} ({Number(testResult.percentage).toFixed(1)}%)</h2>
                <p>Review each answer and explanation below.</p>
                {testResult.review.map((item, index) => (
                  <article className="review-item" key={`${item.questionNumber}-${index}`}>
                    <h3>{item.questionNumber}. {item.prompt}</h3>
                    <p>Your answer: {item.selectedOption < 0 ? "Unanswered" : item.options[item.selectedOption]}</p>
                    <p>Correct answer: {item.options[item.correctOption]}</p>
                    <p>{item.explanation}</p>
                  </article>
                ))}
                <div className="learning-actions">
                  <button type="button" onClick={() => downloadReport(activeTest.id)}>Download test report</button>
                  <button type="button" onClick={() => { setActiveTest(null); setTestResult(null); }}>Create another test</button>
                </div>
              </div>
            )}
          </section>
        )}

        {tab === "solver" && (
          <section className="learning-card">
            <h2>Question paper solver</h2>
            <p>Upload a PDF or image. Unreadable questions are not guessed.</p>
            <form className="learning-form" onSubmit={solvePaper}>
              <label>
                Question paper
                <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={(event) => setSolverFile(event.target.files?.[0] || null)} required />
              </label>
              <label>
                Subject (optional)
                <input value={solverSubject} onChange={(event) => setSolverSubject(event.target.value)} maxLength={120} />
              </label>
              <label>
                Explanation detail
                <select value={detailLevel} onChange={(event) => setDetailLevel(event.target.value)}>
                  <option value="concise">Concise</option>
                  <option value="standard">Standard</option>
                  <option value="step_by_step">Step by step</option>
                </select>
              </label>
              <button type="submit" disabled={loading}>{loading ? "Extracting and solving..." : "Solve paper"}</button>
            </form>
            {solutions.length > 0 && (
              <div className="solver-results">
                <div className="learning-actions">
                  <h3>Extracted question solutions</h3>
                  <button type="button" onClick={() => downloadReport(solutionId)}>Download solution PDF</button>
                </div>
                {solutions.map((solution, index) => (
                  <article className="review-item" key={`${solution.questionNumber}-${index}`}>
                    <h3>{solution.questionNumber}. {solution.question}</h3>
                    <p>{solution.answer}</p>
                    {solution.steps?.length > 0 && <ol>{solution.steps.map((step, stepIndex) => <li key={stepIndex}>{step}</li>)}</ol>}
                    <small>AI confidence estimate: {Math.round(solution.confidence * 100)}%</small>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === "progress" && (
          <>
            <section className="learning-card">
              <div className="learning-section-heading">
                <div>
                  <h2>Based on your evaluations</h2>
                  <p>{insights.evaluationCount} completed evaluation(s) analyzed.</p>
                </div>
                <button type="button" onClick={createStudyPlan} disabled={loading || !insights.weakAreas.length}>
                  {loading ? "Creating..." : "Generate 7-day study plan"}
                </button>
              </div>
              {!insights.dataAvailable ? (
                <p className="learning-empty">Complete an evaluation to receive evidence-based recommendations.</p>
              ) : (
                <div className="learning-insights-grid">
                  <section>
                    <h3>Areas to revise</h3>
                    {insights.weakAreas.length ? (
                      <ul>{insights.weakAreas.map((area) => <li key={area.topic}><strong>{area.topic}</strong><span>Noted {area.occurrences} time(s) · Questions {area.associatedQuestions.join(", ")}</span></li>)}</ul>
                    ) : <p>No missing concepts were recorded in your evaluations.</p>}
                  </section>
                  <section>
                    <h3>Demonstrated strengths</h3>
                    {insights.strengths.length ? <ul>{insights.strengths.map((area) => <li key={area.topic}><strong>{area.topic}</strong><span>Noted {area.occurrences} time(s)</span></li>)}</ul> : <p>No strength concepts were recorded yet.</p>}
                  </section>
                </div>
              )}
              {studyPlan.length > 0 && (
                <div className="study-plan">
                  <h3>Your 7-day plan</h3>
                  {studyPlan.map((day) => <article key={day.day}><strong>Day {day.day}: {day.focus}</strong><ul>{day.activities.map((activity, index) => <li key={index}>{activity}</li>)}</ul></article>)}
                </div>
              )}
              {insights.performance.length > 0 && (
                <section className="performance-history">
                  <h3>Evaluation performance history</h3>
                  {insights.performance.slice().reverse().map((entry, index) => (
                    <div className="performance-history-item" key={`${entry.date}-${index}`}>
                      <span>{new Date(entry.date).toLocaleDateString()}</span>
                      <div className="performance-meter" aria-label={`${Number(entry.percentage || 0).toFixed(1)} percent`}>
                        <span style={{ width: `${Math.min(100, Math.max(0, Number(entry.percentage || 0)))}%` }} />
                      </div>
                      <strong>{entry.awarded} / {entry.maximum} · {Number(entry.percentage || 0).toFixed(1)}%</strong>
                    </div>
                  ))}
                </section>
              )}
            </section>

            <section className="learning-card">
              <h2>Learning history</h2>
              {history.length ? (
                <div className="learning-history">
                  {history.map((item) => (
                    <article key={item._id}>
                      <div><strong>{item.title}</strong><span>{item.kind.replaceAll("_", " ")} · {new Date(item.createdAt).toLocaleDateString()}</span></div>
                      <div className="learning-actions">
                        {item.attempts?.length > 0 && <span>Best: {Math.max(...item.attempts.map((attempt) => attempt.maximum ? attempt.score / attempt.maximum * 100 : 0)).toFixed(1)}%</span>}
                        {item.kind === "practice_test" && <button type="button" onClick={() => loadPracticeTest(item._id)}>Practice again</button>}
                        {item.kind !== "practice_test" && <button type="button" onClick={() => downloadReport(item._id)}>PDF</button>}
                      </div>
                      {item.kind === "study_plan" && (
                        <div className="saved-plan-days">
                          {item.planDays.map((day) => (
                            <label key={day.day}>
                              <input
                                type="checkbox"
                                checked={day.completed}
                                onChange={(event) => updatePlanDay(item._id, day.day, event.target.checked)}
                              />
                              Day {day.day}: {day.focus}
                            </label>
                          ))}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              ) : <p className="learning-empty">Your saved practice tests, plans, and solutions will appear here.</p>}
            </section>
          </>
        )}
      </main>
      <Footer />
    </div>
  );
}
