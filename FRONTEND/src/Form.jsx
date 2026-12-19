import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import Navbar from "./Navbar";
import Upload from "./Upload";
import Difficulty from "./Difficulty";
import Footer from "./Footer";
import axios from "axios";
import { API_BASE_URL, getAuthHeaders, handleUnauthorized } from "./api";
import "./Form.css";

const STEPS = [
  "Question paper",
  "Marking scheme",
  "Student answer sheet",
  "Evaluation",
];

export default function Form() {
  const { evaluationId: routeEvaluationId } = useParams();
  const [step, setStep] = useState(0);
  const [questionPapers, setQuestionPapers] = useState([]);
  const [answerSheets, setAnswerSheets] = useState([]);
  const [maximumMarks, setMaximumMarks] = useState("");
  const [questions, setQuestions] = useState([]);
  const [paperSources, setPaperSources] = useState([]);
  const [previewError, setPreviewError] = useState("");
  const [examDetails, setExamDetails] = useState(null);
  const [evaluationId, setEvaluationId] = useState("");
  const [difficulty, setDifficulty] = useState("Medium");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const navigate = useNavigate();

  useEffect(
    () => () => paperSources.forEach((source) => URL.revokeObjectURL(source.objectUrl)),
    [paperSources]
  );

  useEffect(() => {
    if (!routeEvaluationId) return undefined;
    let active = true;
    const resumeWorkflow = async () => {
      setLoading(true);
      setError("");
      try {
        const response = await axios.get(
          `${API_BASE_URL}/api/evaluations/${routeEvaluationId}`,
          { headers: getAuthHeaders() }
        );
        if (!active) return;
        const evaluation = response.data.evaluation;
        setEvaluationId(evaluation._id);
        setMaximumMarks(String(evaluation.maximumMarks || ""));
        setQuestions(evaluation.questions || []);
        setExamDetails(evaluation.examDetails || {});
        if (evaluation.workflowStage === "answer_sheet_uploaded" || evaluation.workflowStage === "legacy") {
          navigate(`/scorecard/${evaluation._id}`, { replace: true });
          return;
        }
        setStep(evaluation.workflowStage === "marking_scheme_confirmed" ? 2 : 1);
        const files = response.data.questionPaper?.files || [];
        const sources = await Promise.all(
          files.map(async (file) => {
            const document = await axios.get(`${API_BASE_URL}${file.url}`, {
              headers: getAuthHeaders(),
              responseType: "blob",
            });
            return { ...file, objectUrl: URL.createObjectURL(document.data) };
          })
        );
        if (active) setPaperSources(sources);
        else sources.forEach((source) => URL.revokeObjectURL(source.objectUrl));
      } catch (requestError) {
        handleUnauthorized(requestError);
        if (active) {
          setError(
            requestError.response?.data?.message ||
              "The saved examination workflow could not be resumed."
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    resumeWorkflow();
    return () => {
      active = false;
    };
  }, [routeEvaluationId, navigate]);

  const distributionTotal = useMemo(
    () => questions.reduce((total, question) => total + Number(question.maxMarks || 0), 0),
    [questions]
  );

  const runAnalysis = async (event) => {
    event.preventDefault();
    setError("");
    if (!questionPapers.length || !Number(maximumMarks) || Number(maximumMarks) <= 0) {
      setError("Upload a question paper and enter its maximum marks.");
      return;
    }

    const formData = new FormData();
    questionPapers.forEach((file) => formData.append("questionPaper", file));
    formData.append("maximumMarks", maximumMarks);
    formData.append("difficulty", difficulty);
    setLoading(true);
    try {
      const response = await axios.post(
        `${API_BASE_URL}/api/evaluations/question-paper`,
        formData,
        { headers: getAuthHeaders(), timeout: 600000 }
      );
      setEvaluationId(response.data.id);
      setMaximumMarks(String(response.data.maximumMarks));
      setQuestions(response.data.questions || []);
      setExamDetails(response.data.examDetails || {});
      setStep(1);
      setPreviewError("");
      Promise.all(
        (response.data.questionPaper?.files || []).map(async (file) => {
          const document = await axios.get(`${API_BASE_URL}${file.url}`, {
            headers: getAuthHeaders(),
            responseType: "blob",
          });
          return { ...file, objectUrl: URL.createObjectURL(document.data) };
        })
      )
        .then((sources) => setPaperSources(sources))
        .catch((previewRequestError) => {
          setPreviewError(
            previewRequestError.response?.data?.message ||
              "The original paper preview could not be loaded."
          );
        });
    } catch (requestError) {
      handleUnauthorized(requestError);
      const responseMessage =
        requestError.response?.data?.message ||
        requestError.response?.data?.error ||
        "";
      const status = requestError.response?.status || null;
      const code = requestError.code || null;

      console.error("Question paper analysis request failed:", {
        method: requestError.config?.method?.toUpperCase() || "POST",
        url: requestError.config?.url || `${API_BASE_URL}/api/evaluations/question-paper`,
        status,
        code,
        message: responseMessage || requestError.message || "No response received.",
      });

      setError(
        responseMessage ||
          (status
            ? `Question paper analysis failed (HTTP ${status}).`
            : `Could not reach the backend (${code || "network error"}).`)
      );
    } finally {
      setLoading(false);
    }
  };

  const confirmMarkingScheme = async () => {
    setError("");
    setLoading(true);
    try {
      const response = await axios.post(
        `${API_BASE_URL}/api/evaluations/${evaluationId}/marking-scheme/confirm`,
        {
          questions: questions.map(({ questionNumber, maxMarks }) => ({
            questionNumber,
            maxMarks: Number(maxMarks),
          })),
        },
        { headers: getAuthHeaders(), timeout: 600000 }
      );
      setQuestions(response.data.questions || questions);
      setStep(2);
    } catch (requestError) {
      handleUnauthorized(requestError);
      setError(
        requestError.response?.data?.message ||
          "The marking scheme could not be confirmed."
      );
    } finally {
      setLoading(false);
    }
  };

  const uploadAnswerSheet = async (event) => {
    event.preventDefault();
    setError("");
    if (!answerSheets.length) {
      setError("Upload the student's answer sheet to continue.");
      return;
    }

    const formData = new FormData();
    answerSheets.forEach((file) => formData.append("answerCopy", file));
    setLoading(true);
    try {
      await axios.post(
        `${API_BASE_URL}/api/evaluations/${evaluationId}/answer-sheet`,
        formData,
        { headers: getAuthHeaders(), timeout: 600000 }
      );
      setStep(3);
      navigate(`/scorecard/${evaluationId}`);
    } catch (requestError) {
      handleUnauthorized(requestError);
      setError(
        requestError.response?.data?.message ||
          requestError.response?.data?.error ||
          "Answer sheet processing failed."
      );
    } finally {
      setLoading(false);
    }
  };

  const updateMaximumForQuestion = (index, value) => {
    setQuestions((current) =>
      current.map((question, questionIndex) =>
        questionIndex === index
          ? { ...question, maxMarks: value === "" ? "" : Number(value) }
          : question
      )
    );
  };

  return (
    <>
      <Navbar />
      <main className="exam-workflow">
        <header className="exam-workflow-header">
          <p>AI-EvaluAIte examination evaluation</p>
          <h1>Evaluate an examination</h1>
          <p>Analyze and confirm the question paper before the student answer sheet is accepted.</p>
        </header>

        <ol className="exam-workflow-steps" aria-label="Evaluation steps">
          {STEPS.map((label, index) => (
            <li
              key={label}
              className={index === step ? "active" : index < step ? "complete" : ""}
              aria-current={index === step ? "step" : undefined}
            >
              <span>{index + 1}</span>{label}
            </li>
          ))}
        </ol>

        {error && <p className="evaluation-error" role="alert">{error}</p>}
        {loading && routeEvaluationId && (
          <p role="status">Loading your saved examination workflow…</p>
        )}

        {step === 0 && !routeEvaluationId && (
          <form className="exam-workflow-panel" onSubmit={runAnalysis}>
            <h2>1. Upload question paper</h2>
            <p>Upload PDF, JPG, JPEG, or PNG question paper pages (up to 20 MB total).</p>
            <Upload key="question-paper" onFileUpload={setQuestionPapers} />
            <label className="exam-maximum-input">
              Configured maximum marks
              <input
                type="number"
                min="0.5"
                max="10000"
                step="0.5"
                value={maximumMarks}
                onChange={(event) => setMaximumMarks(event.target.value)}
                required
              />
            </label>
            <Difficulty onDifficultyChange={setDifficulty} />
            <button className="submit-btn" type="submit" disabled={loading}>
              {loading ? "Analyzing questions and printed marks…" : "Analyze question paper"}
            </button>
          </form>
        )}

        {step === 1 && (
          <section className="exam-workflow-panel">
            <h2>2. Review and confirm the marking scheme</h2>
            <p>
              Confirm every question and sub-question. The total must equal {maximumMarks} marks.
              Printed marks are shown separately from the proposed allocation.
            </p>
            {examDetails?.examName && <p><strong>{examDetails.examName}</strong></p>}
            {examDetails?.subject && <p>Subject: {examDetails.subject}</p>}
            {examDetails?.reviewNotes?.length > 0 && (
              <aside className="exam-review-notes" role="note">
                <strong>Teacher review needed</strong>
                <ul>
                  {examDetails.reviewNotes.map((note, index) => (
                    <li key={`${index}-${note}`}>{note}</li>
                  ))}
                </ul>
              </aside>
            )}
            <section className="exam-paper-preview">
              <h3>Original question paper</h3>
              {previewError && <p className="evaluation-error" role="alert">{previewError}</p>}
              {paperSources.map((source) => (
                <article key={source.filename}>
                  <strong>{source.filename}</strong>
                  {source.mimeType === "application/pdf" ? (
                    <iframe title={`Original question paper ${source.filename}`} src={source.objectUrl} />
                  ) : (
                    <img src={source.objectUrl} alt={`Original question paper ${source.filename}`} />
                  )}
                </article>
              ))}
            </section>
            <div className="exam-question-list">
              {questions.map((question, index) => (
                <article className="exam-question-item" key={`${question.questionNumber}-${index}`}>
                  <div>
                    <strong>{question.questionNumber}{question.section ? ` · ${question.section}` : ""}</strong>
                    <p>{question.question}</p>
                    <small>
                      Printed marks: {question.printedMarks ?? "Not detected"} · extraction confidence{" "}
                      {Math.round(Number(question.extractionConfidence || 0) * 100)}%
                    </small>
                  </div>
                  <label>
                    Maximum marks
                    <input
                      type="number"
                      min="0.5"
                      step="0.5"
                      value={question.maxMarks ?? ""}
                      onChange={(event) => updateMaximumForQuestion(index, event.target.value)}
                    />
                  </label>
                </article>
              ))}
            </div>
            <p className={Math.abs(distributionTotal - Number(maximumMarks)) <= 0.01 ? "exam-total-valid" : "exam-total-invalid"}>
              Confirmed distribution: {distributionTotal} / {maximumMarks}
            </p>
            <button
              className="submit-btn"
              type="button"
              onClick={confirmMarkingScheme}
              disabled={loading || !questions.length}
            >
              {loading ? "Generating independent model answers and rubrics…" : "Confirm scheme and generate model answers"}
            </button>
          </section>
        )}

        {step === 2 && (
          <form className="exam-workflow-panel" onSubmit={uploadAnswerSheet}>
            <h2>3. Upload student answer sheet</h2>
            <p>
              The {maximumMarks}-mark scheme is confirmed. The model answers and question-specific
              rubrics were generated independently from the question paper, not from student work.
            </p>
            <Upload key="student-answer-sheet" onFileUpload={setAnswerSheets} />
            <button className="submit-btn" type="submit" disabled={loading}>
              {loading ? "Extracting and matching student answers…" : "Upload answer sheet"}
            </button>
          </form>
        )}
      </main>
      <Footer />
    </>
  );
}
