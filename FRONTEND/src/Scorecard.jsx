import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import axios from "axios";
import Navbar from "./Navbar";
import Footer from "./Footer";
import { API_BASE_URL, getAuthHeaders } from "./api";
import "./Scorecard.css";

const questionTypeLabels = {
  mcq: "MCQ",
  very_short_answer: "Very short answer",
  short_answer: "Short answer",
  long_answer: "Long answer",
  numerical: "Numerical",
  programming: "Programming",
  descriptive: "Descriptive",
  diagram_based: "Diagram based",
};

function Scorecard() {
  const { evaluationId } = useParams();
  const [evaluation, setEvaluation] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [answers, setAnswers] = useState([]);
  const [examDetails, setExamDetails] = useState({
    examName: "",
    subject: "",
    classLevel: "",
    semester: "",
    examType: "",
    durationMinutes: null,
    totalMarks: null,
    instructions: [],
  });
  const [referenceAnswers, setReferenceAnswers] = useState([]);
  const [answerGenerationErrors, setAnswerGenerationErrors] = useState({});
  const [answerKeySource, setAnswerKeySource] = useState("teacher");
  const [answerKeyApproved, setAnswerKeyApproved] = useState(false);
  const [teacherMarks, setTeacherMarks] = useState([]);
  const [teacherFeedback, setTeacherFeedback] = useState({});
  const [sources, setSources] = useState([]);
  const [questionPaperSources, setQuestionPaperSources] = useState([]);
  const [selectedQuestionPaper, setSelectedQuestionPaper] = useState(0);
  const [selectedQuestion, setSelectedQuestion] = useState(0);
  const [selectedSource, setSelectedSource] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [annotationsVisible, setAnnotationsVisible] = useState(true);
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [unansweredConfirmed, setUnansweredConfirmed] = useState({});
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [processingStage, setProcessingStage] = useState("");
  const [error, setError] = useState("");
  const requestInFlight = useRef(false);

  const loadEvaluation = useCallback(async () => {
    const response = await axios.get(
      `${API_BASE_URL}/api/evaluations/${evaluationId}`,
      { headers: getAuthHeaders() }
    );
    setEvaluation(response.data.evaluation);
    setQuestions(
      response.data.evaluation.questions?.map((question) => ({
        ...question,
        answerIndex: question.answerIndex ?? null,
      })) || []
    );
    setAnswers(response.data.evaluation.answers || []);
    setUnansweredConfirmed({});
    setExamDetails({
      examName: response.data.evaluation.examDetails?.examName || "",
      subject: response.data.evaluation.examDetails?.subject || "",
      classLevel: response.data.evaluation.examDetails?.classLevel || "",
      semester: response.data.evaluation.examDetails?.semester || "",
      examType: response.data.evaluation.examDetails?.examType || "",
      durationMinutes: response.data.evaluation.examDetails?.durationMinutes ?? null,
      totalMarks: response.data.evaluation.examDetails?.totalMarks ?? null,
      instructions: response.data.evaluation.examDetails?.instructions || [],
    });
    setReferenceAnswers(
      response.data.evaluation.questions?.map((question) => {
        const label = `${question.questionNumber}. ${question.question}`;
        const reference = response.data.evaluation.referenceAnswers?.find(
          (item) => item.question === label
        );
        return {
          question: label,
          answer: reference?.answer || "",
          rationale: reference?.rationale || "",
          confidence: reference?.confidence ?? 0,
          rubric: reference?.rubric || [],
        };
      }) || []
    );
    setAnswerKeySource(response.data.evaluation.answerKeySource || "teacher");
    setAnswerKeyApproved(
      response.data.evaluation.answerKeyStatus === "approved"
    );
    setTeacherMarks(
      response.data.evaluation.questions?.map((question, index) => {
        const existing = response.data.evaluation.teacherEvaluationDetails?.find(
          (item) => item.questionNumber === question.questionNumber
        );
        return {
          questionNumber: question.questionNumber,
          marksAwarded:
            existing?.marksAwarded ??
            response.data.evaluation.evaluationDetails?.[index]?.marksAwarded ??
            0,
          feedback: existing?.feedback || "",
        };
      }) || []
    );
    setTeacherFeedback(
      Object.fromEntries(
        (response.data.evaluation.teacherEvaluationDetails || []).map((item) => [
          item.questionNumber,
          item.feedback || "",
        ])
      )
    );

    const fileSources = response.data.answerSheet?.files || [];
    const loadedSources = await Promise.all(
      fileSources.map(async (file) => {
        const document = await axios.get(`${API_BASE_URL}${file.url}`, {
          headers: getAuthHeaders(),
          responseType: "blob",
        });
        return {
          ...file,
          objectUrl: URL.createObjectURL(document.data),
        };
      })
    );
    setSources((previous) => {
      previous.forEach((source) => URL.revokeObjectURL(source.objectUrl));
      return loadedSources;
    });

    const paperFiles = response.data.questionPaper?.files || [];
    const loadedPaperSources = await Promise.all(
      paperFiles.map(async (file) => {
        const document = await axios.get(`${API_BASE_URL}${file.url}`, {
          headers: getAuthHeaders(),
          responseType: "blob",
        });
        return { ...file, objectUrl: URL.createObjectURL(document.data) };
      })
    );
    setQuestionPaperSources((previous) => {
      previous.forEach((source) => URL.revokeObjectURL(source.objectUrl));
      return loadedPaperSources;
    });
  }, [evaluationId]);

  useEffect(() => {
    let active = true;
    const initialize = async () => {
      try {
        setLoading(true);
        await loadEvaluation();
      } catch (requestError) {
        if (active) {
          setError(
            requestError.response?.data?.message ||
              requestError.response?.data?.error ||
              "Could not load this evaluation."
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    initialize();
    return () => {
      active = false;
    };
  }, [loadEvaluation]);

  useEffect(
    () => () => sources.forEach((source) => URL.revokeObjectURL(source.objectUrl)),
    [sources]
  );
  useEffect(
    () => () => questionPaperSources.forEach((source) => URL.revokeObjectURL(source.objectUrl)),
    [questionPaperSources]
  );

  const activeQuestion = questions[selectedQuestion];
  const activeEvaluation = evaluation?.evaluationDetails?.[selectedQuestion];
  const activeCorrectness =
    activeEvaluation?.correctness ||
    (activeEvaluation
      ? Number(activeEvaluation.marksAwarded) >= Number(activeQuestion?.maxMarks)
        ? "correct"
        : Number(activeEvaluation.marksAwarded) === 0
          ? "incorrect"
          : "partially_correct"
      : "");
  const assignedAnswerIndexes = useMemo(
    () => new Set(questions.map((question) => question.answerIndex).filter(Number.isInteger)),
    [questions]
  );
  const unmatchedAnswers = answers.filter(
    (_, index) => !assignedAnswerIndexes.has(index)
  );
  const referenceAnswersComplete =
    questions.length > 0 &&
    referenceAnswers.length === questions.length &&
    referenceAnswers.every(
      (reference) =>
        typeof reference?.answer === "string" && reference.answer.trim()
    );
  const activeSource = sources[selectedSource];

  const updateQuestion = (index, key, value) => {
    setQuestions((current) =>
      current.map((question, itemIndex) =>
        itemIndex === index
          ? {
              ...question,
              [key]: value,
              ...(key === "answerIndex"
                ? {
                    matchStatus: value === null ? "unmatched" : "matched",
                    matchConfidence: value === null ? 0 : 1,
                    requiresMatchReview: false,
                  }
                : {}),
              ...(key === "requiresMatchReview" && value === false
                ? { matchStatus: "matched" }
                : {}),
            }
          : question
      )
    );
    if (key === "answerIndex") {
      setUnansweredConfirmed((current) => ({
        ...current,
        [questions[index]?.questionNumber]: false,
      }));
    }
    if (key === "question" || key === "questionType") {
      setReferenceAnswers((current) =>
        current.map((reference, itemIndex) =>
          itemIndex === index
            ? { ...reference, answer: "", rationale: "", confidence: 0, rubric: [] }
            : reference
        )
      );
      setAnswerGenerationErrors((current) => {
        const next = { ...current };
        delete next[questions[index]?.questionNumber];
        return next;
      });
    } else if (key === "maxMarks") {
      setReferenceAnswers((current) =>
        current.map((reference, itemIndex) =>
          itemIndex === index ? { ...reference, rubric: [] } : reference
        )
      );
    }
    setReviewConfirmed(false);
    setAnswerKeyApproved(false);
  };

  const updateAnswer = (index, key, value) => {
    setAnswers((current) =>
      current.map((answer, itemIndex) =>
        itemIndex === index
          ? {
              ...answer,
              [key]: value,
              ...(key === "answer" ? { teacherVerified: false } : {}),
              ...(key === "pageNumber" ? { pageNumbers: [Number(value)] } : {}),
            }
          : answer
      )
    );
    setReviewConfirmed(false);
  };

  const addQuestion = () => {
    setQuestions((current) => [
      ...current,
      {
        questionNumber: `Q${current.length + 1}`,
        question: "",
        questionType: null,
        maxMarks: null,
        section: "",
        markingNotes: [],
        answerIndex: null,
        matchConfidence: 0,
        matchStatus: "unmatched",
        requiresMatchReview: true,
      },
    ]);
    setReferenceAnswers((current) => [...current, { question: "", answer: "" }]);
    setReviewConfirmed(false);
    setAnswerKeyApproved(false);
  };

  const addAnswer = () => {
    setAnswers((current) => [
      ...current,
      {
        questionNumber: "",
        answer: "",
        pageNumber: 1,
        pageNumbers: [1],
        confidence: 0,
      },
    ]);
  };

  const removeAnswer = (index) => {
    setAnswers((current) => current.filter((_, answerIndex) => answerIndex !== index));
    setQuestions((current) =>
      current.map((question) => {
        if (question.answerIndex === index) {
          return {
            ...question,
            answerIndex: null,
            matchConfidence: 0,
            matchStatus: "unmatched",
            requiresMatchReview: true,
          };
        }
        return question.answerIndex > index
          ? { ...question, answerIndex: question.answerIndex - 1 }
          : question;
      })
    );
    setReviewConfirmed(false);
  };

  const updateReferenceAnswer = (index, answer) => {
    setReferenceAnswers((current) =>
      current.map((reference, itemIndex) =>
        itemIndex === index ? { ...reference, answer } : reference
      )
    );
    setAnswerKeySource("teacher");
    setAnswerKeyApproved(false);
    setAnswerGenerationErrors((current) => {
      const next = { ...current };
      delete next[questions[index]?.questionNumber];
      return next;
    });
  };

  const generateSuggestedAnswerKey = async (questionNumbers) => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setProcessing(true);
    setProcessingStage("Generating question-specific model answers…");
    setError("");
    setAnswerGenerationErrors({});
    try {
      await axios.patch(
        `${API_BASE_URL}/api/evaluations/${evaluationId}/review`,
        {
          questions,
          answers,
          examDetails,
          referenceAnswers: questions.map((question, index) => ({
            question: `${question.questionNumber}. ${question.question}`,
            answer: referenceAnswers[index]?.answer || "",
            rationale: referenceAnswers[index]?.rationale || "",
            confidence: referenceAnswers[index]?.confidence ?? 0,
            rubric: referenceAnswers[index]?.rubric || [],
          })),
          answerKeySource,
          answerKeyApproved:
            answerKeySource === "teacher" && answerKeyApproved,
        },
        { headers: getAuthHeaders() }
      );
      const response = await axios.post(
        `${API_BASE_URL}/api/evaluations/${evaluationId}/answer-key/suggest`,
        questionNumbers ? { questionNumbers } : {},
        { headers: getAuthHeaders() }
      );
      setReferenceAnswers(response.data.referenceAnswers);
      setAnswerKeySource(response.data.answerKeySource);
      setAnswerKeyApproved(false);
      setAnswerGenerationErrors(
        Object.fromEntries(
          (response.data.failedQuestions || []).map((failure) => [
            failure.questionNumber,
            failure.message,
          ])
        )
      );
      setEvaluation((current) => ({
        ...current,
        referenceAnswers: response.data.referenceAnswers,
        answerKeySource: response.data.answerKeySource,
        answerKeyStatus: response.data.answerKeyStatus,
      }));
      if (response.data.failedQuestions?.length) {
        setError(
          `Could not generate an answer for ${response.data.failedQuestions
            .map((failure) => failure.questionNumber)
            .join(", ")}. Retry that question or enter its answer manually.`
        );
      }
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          requestError.response?.data?.error ||
          "An AI-suggested answer key could not be created."
      );
    } finally {
      requestInFlight.current = false;
      setProcessing(false);
      setProcessingStage("");
    }
  };

  const saveAndEvaluate = async (event) => {
    event.preventDefault();
    setError("");

    if (!reviewConfirmed) {
      setError("Confirm that you have reviewed the extracted text, marks, and matching.");
      return;
    }
    if (requestInFlight.current) return;

    if (questions.some((question) => !question.maxMarks || Number(question.maxMarks) <= 0)) {
      setError("Enter the maximum marks for every question; missing marks are not guessed.");
      return;
    }

    if (questions.some((question) => !question.questionType)) {
      setError("Choose a question type for every question.");
      return;
    }

    if (
      questions.some(
        (question) =>
          question.questionType === "mcq" &&
          (!["single", "multiple"].includes(question.mcqMode) ||
            !Array.isArray(question.options) ||
            question.options.length < 2)
      )
    ) {
      setError("Every MCQ needs at least two options and a single- or multiple-correct mode.");
      return;
    }

    if (!questions.length) {
      setError("No extracted questions are available to evaluate.");
      return;
    }
    if (
      evaluation.workflowStage !== "legacy" &&
      evaluation.workflowStage !== "answer_sheet_uploaded"
    ) {
      setError("Upload and review the student answer sheet before evaluation.");
      return;
    }
    if (evaluation.workflowStage === "answer_sheet_uploaded") {
      const unanswered = questions.filter((question) => {
        const answer =
          Number.isInteger(question.answerIndex) && answers[question.answerIndex];
        return !answer?.answer?.trim();
      });
      if (unanswered.some((question) => !unansweredConfirmed[question.questionNumber])) {
        setError("For every question without readable answer text, check the original and explicitly confirm that it is genuinely unanswered.");
        return;
      }
      if (
        answers.some(
          (answer) => Number(answer.confidence) < 0.75 && answer.teacherVerified !== true
        )
      ) {
        setError("Check every low-confidence transcription against the original answer sheet and mark it verified.");
        return;
      }
    }
    const localKeyIsComplete =
      referenceAnswers.length === questions.length &&
      referenceAnswers.every(
        (reference) =>
          typeof reference?.answer === "string" && reference.answer.trim()
      );
    if (
      answerKeySource === "teacher" &&
      localKeyIsComplete &&
      !answerKeyApproved
    ) {
      setError("Review and approve the teacher-provided answer key before evaluation.");
      return;
    }

    const assigned = questions
      .map((question) => question.answerIndex)
      .filter((answerIndex) => answerIndex !== null && answerIndex !== "");
    if (new Set(assigned).size !== assigned.length) {
      setError("An answer can only be matched to one question. Correct the duplicate match.");
      return;
    }
    if (
      questions.some(
        (question) =>
          Number.isInteger(question.answerIndex) &&
          question.requiresMatchReview === true
      )
    ) {
      setError("Verify every flagged question-to-answer match against the original answer sheet.");
      return;
    }
    if (
      answers.some(
        (answer, index) =>
          answer.answer?.trim() && !assignedAnswerIndexes.has(index)
      )
    ) {
      setError("Match or remove every extracted answer segment before evaluation.");
      return;
    }

    requestInFlight.current = true;
    setProcessing(true);
    setProcessingStage("Saving the reviewed questions, answers, and confirmed marks…");
    try {
      const reviewResponse = await axios.patch(
        `${API_BASE_URL}/api/evaluations/${evaluationId}/review`,
        {
          questions,
          answers,
          examDetails,
          referenceAnswers: questions.map((question, index) => ({
            question: `${question.questionNumber}. ${question.question}`,
            answer: referenceAnswers[index]?.answer || "",
            rationale: referenceAnswers[index]?.rationale || "",
            confidence: referenceAnswers[index]?.confidence ?? 0,
            rubric: referenceAnswers[index]?.rubric || [],
          })),
          answerKeySource,
          answerKeyApproved:
            answerKeySource === "teacher" && answerKeyApproved,
        },
        { headers: getAuthHeaders() }
      );

      let savedEvaluation = reviewResponse.data.evaluation;
      const referenceFor = (sourceEvaluation, question) =>
        sourceEvaluation.referenceAnswers?.find(
          (reference) =>
            reference.question ===
            `${question.questionNumber}. ${question.question}`
        );
      let missingQuestions = savedEvaluation.questions.filter(
        (question) => !referenceFor(savedEvaluation, question)?.answer?.trim()
      );

      if (missingQuestions.length) {
        setProcessingStage(
          `Generating AI reference answers for ${missingQuestions.length} question(s)…`
        );
        const answerKeyResponse = await axios.post(
          `${API_BASE_URL}/api/evaluations/${evaluationId}/answer-key/suggest`,
          {},
          { headers: getAuthHeaders() }
        );
        const generatedAnswers = answerKeyResponse.data.referenceAnswers || [];
        const failedQuestions = answerKeyResponse.data.failedQuestions || [];
        const generatedByQuestion = new Map(
          generatedAnswers.map((reference) => [reference.question, reference])
        );
        missingQuestions = savedEvaluation.questions.filter((question) => {
          const label = `${question.questionNumber}. ${question.question}`;
          return !generatedByQuestion.get(label)?.answer?.trim();
        });

        setReferenceAnswers(
          savedEvaluation.questions.map((question) => {
            const label = `${question.questionNumber}. ${question.question}`;
            return generatedByQuestion.get(label) || {
              question: label,
              answer: "",
            };
          })
        );
        setAnswerKeySource(answerKeyResponse.data.answerKeySource);
        setAnswerKeyApproved(
          answerKeyResponse.data.answerKeyStatus === "approved"
        );
        setAnswerGenerationErrors(
          Object.fromEntries(
            failedQuestions.map((failure) => [
              failure.questionNumber,
              failure.message,
            ])
          )
        );
        savedEvaluation = {
          ...savedEvaluation,
          referenceAnswers: generatedAnswers,
          answerKeySource: answerKeyResponse.data.answerKeySource,
          answerKeyStatus: answerKeyResponse.data.answerKeyStatus,
        };
        setEvaluation(savedEvaluation);

        if (failedQuestions.length || missingQuestions.length) {
          const affectedQuestions = [
            ...new Set([
              ...failedQuestions.map((failure) => failure.questionNumber),
              ...missingQuestions.map((question) => question.questionNumber),
            ]),
          ];
          setError(
            `AI could not create a validated answer for question(s) ${affectedQuestions.join(", ")}. Retry those questions or enter their answers manually.`
          );
          return;
        }
      } else {
        setReferenceAnswers(
          savedEvaluation.questions.map((question) => {
            const label = `${question.questionNumber}. ${question.question}`;
            return referenceFor(savedEvaluation, question) || {
              question: label,
              answer: "",
            };
          })
        );
        setAnswerKeySource(savedEvaluation.answerKeySource || "teacher");
        setAnswerKeyApproved(
          savedEvaluation.answerKeyStatus === "approved"
        );
      }

      const aiKeyIsValid =
        savedEvaluation.answerKeySource === "ai" &&
        ["ai_generated", "suggested"].includes(
          savedEvaluation.answerKeyStatus
        );
      const teacherKeyIsApproved =
        savedEvaluation.answerKeyStatus === "approved" &&
        Boolean(savedEvaluation.answerKeyApprovedAt);
      const persistedKeyIsComplete =
        savedEvaluation.questions.length > 0 &&
        savedEvaluation.questions.every(
          (question) =>
            typeof referenceFor(savedEvaluation, question)?.answer === "string" &&
            referenceFor(savedEvaluation, question).answer.trim()
        );
      if (!persistedKeyIsComplete) {
        setError("The saved answer key is incomplete; evaluation was not started.");
        return;
      }
      if (!aiKeyIsValid && !teacherKeyIsApproved) {
        setError("Approve the complete teacher-provided answer key before evaluation.");
        return;
      }

      setProcessingStage("Evaluating each mapped student answer…");
      const evaluationResponse = await axios.post(
        `${API_BASE_URL}/api/evaluations/${evaluationId}/evaluate`,
        {
          reviewConfirmed: true,
          unansweredConfirmed: savedEvaluation.questions
            .filter((question) => unansweredConfirmed[question.questionNumber])
            .map((question) => question.questionNumber),
        },
        { headers: getAuthHeaders() }
      );
      if (evaluationResponse.data.evaluation?.status !== "evaluated") {
        throw new Error("The evaluation did not finish successfully.");
      }
      await loadEvaluation();
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          requestError.response?.data?.details ||
          "Evaluation could not be completed."
      );
    } finally {
      requestInFlight.current = false;
      setProcessing(false);
      setProcessingStage("");
    }
  };

  const saveTeacherReview = async (approve = false) => {
    setProcessing(true);
    setError("");
    try {
      await axios.patch(
        `${API_BASE_URL}/api/evaluations/${evaluationId}/teacher-review`,
        {
          marks: teacherMarks.map((mark) => ({
            ...mark,
            feedback: teacherFeedback[mark.questionNumber] || "",
          })),
          approve,
        },
        { headers: getAuthHeaders() }
      );
      await loadEvaluation();
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ||
          requestError.response?.data?.error ||
          "Teacher review could not be saved."
      );
    } finally {
      setProcessing(false);
    }
  };

  const downloadReport = async () => {
    setError("");
    try {
      const response = await axios.get(
        `${API_BASE_URL}/api/evaluations/${evaluationId}/report.pdf`,
        { headers: getAuthHeaders(), responseType: "blob" }
      );
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `evaluation-${evaluationId}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (requestError) {
      setError(
        requestError.response?.data?.message || "The evaluation PDF could not be downloaded."
      );
    }
  };

  if (loading) return <p className="loading-data">Loading evaluation...</p>;

  if (error && !evaluation) {
    return (
      <div className="scorecard-container">
        <Navbar />
        <p className="evaluation-error" role="alert">{error}</p>
        <Footer />
      </div>
    );
  }

  if (!evaluation) return null;

  const hasProvisionalResults =
    evaluation.evaluationDetails?.length === questions.length &&
    questions.length > 0;
  const isReview =
    evaluation.status !== "evaluated" && !hasProvisionalResults;
  const totalAwarded = Number(evaluation.totalAwarded || 0);
  const totalMaximum = Number(evaluation.totalMaximum || 0);

  return (
    <div className="scorecard-container">
      <Navbar />
      <main className="evaluation-page">
        <header className="evaluation-header">
          <div>
            <p className="evaluation-eyebrow">AI-EvaluAIte examination review</p>
            <h1>{isReview ? "Review extracted documents" : "Evaluation report"}</h1>
            <p>
              {isReview
                ? "Check OCR, question marks, and answer matching before evaluation."
                : evaluation.answerKeyStatus === "ai_generated"
                  ? "Automatically graded from reliable extraction using an AI-generated, unapproved answer key. Treat this as provisional and have a teacher verify it."
                  : "Marks are AI-generated estimates and should be reviewed by a human examiner."}
            </p>
          </div>
          {(evaluation.status === "evaluated" || hasProvisionalResults) && (
            <button type="button" className="report-download-button" onClick={downloadReport}>
              Download evaluation PDF
            </button>
          )}
        </header>

        {error && <p className="evaluation-error" role="alert">{error}</p>}
        {evaluation.reviewReasons?.length > 0 && (
          <section className="review-panel" aria-label="Items needing review">
            <h2>Items needing verification</h2>
            <ul>
              {evaluation.reviewReasons.map((reason) => <li key={reason}>{reason}</li>)}
            </ul>
          </section>
        )}
        {!isReview && evaluation.sectionStatistics?.length > 0 && (
          <section className="evaluation-summary-cards" aria-label="Section-wise results">
            {evaluation.sectionStatistics.map((section) => (
              <div key={section.section}>
                <span>Section {section.section}</span>
                <strong>
                  {section.totalAwarded} / {section.totalMaximum}
                  {" · "}{Number(section.percentage || 0).toFixed(1)}%
                </strong>
              </div>
            ))}
          </section>
        )}

        {!isReview && (
          <section className="evaluation-summary-cards" aria-label="Evaluation summary">
            <div><span>Total marks</span><strong>{totalAwarded} / {totalMaximum}</strong></div>
            <div><span>Percentage</span><strong>{Number(evaluation.percentage || 0).toFixed(1)}%</strong></div>
            <div><span>Grade</span><strong>{evaluation.grade || "—"}</strong></div>
            <div><span>Correct / partial / incorrect</span><strong>{evaluation.correctQuestions || 0} / {evaluation.partiallyCorrectQuestions || 0} / {evaluation.incorrectQuestions || 0}</strong></div>
            <div><span>Attempted / unanswered</span><strong>{evaluation.attemptedQuestions || 0} / {evaluation.unattemptedQuestions || 0}</strong></div>
            {evaluation.workflowStage !== "legacy" && (
              <div><span>Unanswered marks</span><strong>{evaluation.unansweredMarks ?? 0}</strong></div>
            )}
            <div><span>Unmatched answers</span><strong>{unmatchedAnswers.length}</strong></div>
            <div>
              <span>Teacher verification</span>
              <strong>{evaluation.teacherReviewStatus || "pending"}</strong>
            </div>
            {evaluation.teacherReviewStatus === "approved" && (
              <div>
                <span>Teacher-approved total</span>
                <strong>
                  {evaluation.teacherTotalAwarded} / {evaluation.totalMaximum}
                  {Number.isFinite(evaluation.teacherPercentage)
                    ? ` (${evaluation.teacherPercentage.toFixed(1)}%)`
                    : ""}
                </strong>
              </div>
            )}
          </section>
        )}

        {isReview && (
          <form className="review-panel" onSubmit={saveAndEvaluate}>
            <div className="review-heading">
              <h2>Question and answer review</h2>
              <p>AI-extracted text may be inaccurate. Correct it before proceeding.</p>
              {questions.length === 0 && (
                <p>No structured questions were available. Add them manually from the original question paper.</p>
              )}
            </div>

            <button type="button" className="report-download-button" onClick={addQuestion}>
              Add question
            </button>
            <section className="review-question-grid" aria-label="Exam details">
              <label>
                Exam name
                <input
                  value={examDetails.examName}
                  onChange={(event) =>
                    setExamDetails((current) => ({ ...current, examName: event.target.value }))
                  }
                />
              </label>
              <label>
                Subject
                <input
                  value={examDetails.subject}
                  onChange={(event) =>
                    setExamDetails((current) => ({ ...current, subject: event.target.value }))
                  }
                />
              </label>
              <label>
                Class / grade
                <input
                  value={examDetails.classLevel}
                  onChange={(event) =>
                    setExamDetails((current) => ({ ...current, classLevel: event.target.value }))
                  }
                />
              </label>
              <label>
                Semester
                <input
                  value={examDetails.semester}
                  onChange={(event) =>
                    setExamDetails((current) => ({ ...current, semester: event.target.value }))
                  }
                />
              </label>
              <label>
                Exam type
                <input
                  value={examDetails.examType}
                  onChange={(event) =>
                    setExamDetails((current) => ({ ...current, examType: event.target.value }))
                  }
                />
              </label>
              <label>
                Duration in minutes
                <input
                  type="number"
                  min="1"
                  value={examDetails.durationMinutes ?? ""}
                  onChange={(event) =>
                    setExamDetails((current) => ({
                      ...current,
                      durationMinutes: event.target.value === "" ? null : Number(event.target.value),
                    }))
                  }
                />
              </label>
              <label>
                Printed total marks (not used to guess missing question marks)
                <input
                  type="number"
                  min="1"
                  value={examDetails.totalMarks ?? ""}
                  onChange={(event) =>
                    setExamDetails((current) => ({
                      ...current,
                      totalMarks: event.target.value === "" ? null : Number(event.target.value),
                    }))
                  }
                />
              </label>
              <label>
                Exam instructions (one per line)
                <textarea
                  value={(examDetails.instructions || []).join("\n")}
                  onChange={(event) =>
                    setExamDetails((current) => ({
                      ...current,
                      instructions: event.target.value.split("\n").filter(Boolean),
                    }))
                  }
                  rows="3"
                />
              </label>
            </section>
            {questions.map((question, index) => (
              <section className="review-question" key={`${question.questionNumber}-${index}`}>
                <div className="review-question-grid">
                  <label>
                    Question number
                    <input
                      value={question.questionNumber}
                      onChange={(event) => updateQuestion(index, "questionNumber", event.target.value)}
                      required
                    />
                    {Number(question.extractionConfidence) > 0 && (
                      <small>
                        AI extraction confidence estimate: {(Number(question.extractionConfidence) * 100).toFixed(0)}%
                      </small>
                    )}
                  </label>
                  <label>
                    Question type
                    <select
                      value={question.questionType || ""}
                      onChange={(event) =>
                        updateQuestion(
                          index,
                          "questionType",
                          event.target.value || null
                        )
                      }
                      required
                    >
                      <option value="">Choose type</option>
                      <option value="mcq">Multiple choice (MCQ)</option>
                      <option value="very_short_answer">Very short answer</option>
                      <option value="short_answer">Short answer</option>
                      <option value="long_answer">Long answer</option>
                      <option value="numerical">Numerical</option>
                      <option value="programming">Programming</option>
                      <option value="descriptive">Descriptive</option>
                      <option value="diagram_based">Diagram based</option>
                    </select>
                  </label>
                  <label>
                    Maximum marks
                    <input
                      type="number"
                      min="0.5"
                      step="0.5"
                      value={question.maxMarks ?? ""}
                      onChange={(event) =>
                        updateQuestion(
                          index,
                          "maxMarks",
                          event.target.value === "" ? null : Number(event.target.value)
                        )
                      }
                      required
                    />
                  </label>
                  <label className="review-match">
                    Matched student answer
                    {question.answerIndex !== null && (
                      <small>
                        {question.matchStatus === "low_confidence"
                          ? "Low-confidence match — verify manually"
                          : "Match confidence"}{" "}
                        {question.matchConfidence
                          ? `${Math.round(Number(question.matchConfidence) * 100)}%`
                          : ""}
                      </small>
                    )}
                    <select
                      value={question.answerIndex ?? ""}
                      onChange={(event) =>
                        updateQuestion(
                          index,
                          "answerIndex",
                          event.target.value === "" ? null : Number(event.target.value)
                        )
                      }
                    >
                      <option value="">No confident match — check original</option>
                      {answers.map((answer, answerIndex) => (
                        <option key={answerIndex} value={answerIndex}>
                          {answer.questionNumber || `Answer ${answerIndex + 1}`} · page {answer.pageNumber}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {question.answerIndex !== null &&
                  question.requiresMatchReview === true && (
                    <label className="review-confirmation">
                      <input
                        type="checkbox"
                        checked={false}
                        onChange={() =>
                          updateQuestion(index, "requiresMatchReview", false)
                        }
                      />
                      I verified this question-to-answer match against the original.
                    </label>
                  )}
                {evaluation.workflowStage === "answer_sheet_uploaded" &&
                  (question.answerIndex === null ||
                    !answers[question.answerIndex]?.answer?.trim()) && (
                    <label className="review-confirmation">
                      <input
                        type="checkbox"
                        checked={Boolean(unansweredConfirmed[question.questionNumber])}
                        onChange={(event) =>
                          setUnansweredConfirmed((current) => ({
                            ...current,
                            [question.questionNumber]: event.target.checked,
                          }))
                        }
                      />
                      I checked the original answer sheet and confirm this question is genuinely unanswered.
                    </label>
                  )}
                <label>
                  Question text
                  <textarea
                    value={question.question}
                    onChange={(event) => updateQuestion(index, "question", event.target.value)}
                    required
                  />
                </label>
                <label>
                  Marking notes (optional)
                  <textarea
                    value={(question.markingNotes || []).join("\n")}
                    onChange={(event) =>
                      updateQuestion(
                        index,
                        "markingNotes",
                        event.target.value.split("\n").filter(Boolean)
                      )
                    }
                    rows="2"
                  />
                </label>
                {question.questionType === "mcq" && (
                  <div className="review-question-grid">
                    <label>
                      Correct-option rule
                      <select
                        value={question.mcqMode || ""}
                        onChange={(event) =>
                          updateQuestion(index, "mcqMode", event.target.value || null)
                        }
                        required
                      >
                        <option value="">Choose rule</option>
                        <option value="single">Single correct option</option>
                        <option value="multiple">Multiple correct options</option>
                      </select>
                    </label>
                    <label>
                      Options (one per line, e.g. A: option text)
                      <textarea
                        value={(question.options || [])
                          .map((option) => `${option.label}: ${option.text}`)
                          .join("\n")}
                        onChange={(event) => {
                          const options = event.target.value
                            .split("\n")
                            .map((line) => {
                              const match = line.match(/^\s*([A-H])\s*[:.)-]\s*(.+)\s*$/i);
                              return match
                                ? { label: match[1].toUpperCase(), text: match[2].trim() }
                                : null;
                            })
                            .filter(Boolean);
                          updateQuestion(index, "options", options);
                        }}
                        rows="3"
                        required
                      />
                    </label>
                  </div>
                )}
              </section>
            ))}

            <section className="review-answers">
              <h3>Extracted student answers — correct OCR where necessary</h3>
              {answers.length === 0 && (
                <p>No structured answers were available. Add transcription from the original answer sheet.</p>
              )}
              <button type="button" className="report-download-button" onClick={addAnswer}>
                Add answer
              </button>
              {answers.map((answer, index) => (
                <div className="review-answer" key={`answer-${index}`}>
                  <span className="review-answer-meta">
                    <span>
                      {answer.questionNumber || `Unnumbered answer ${index + 1}`} · page{(answer.pageNumbers?.length || 1) > 1 ? "s" : ""} {(answer.pageNumbers?.length ? answer.pageNumbers : [answer.pageNumber]).join(", ")} · AI transcription confidence estimate {(Number(answer.confidence || 0) * 100).toFixed(0)}%
                    </span>
                    <input
                      aria-label={`Question number for answer ${index + 1}`}
                      value={answer.questionNumber}
                      placeholder="Question number (if known)"
                      onChange={(event) => updateAnswer(index, "questionNumber", event.target.value)}
                    />
                    <input
                      aria-label={`Page number for answer ${index + 1}`}
                      type="number"
                      min="1"
                      value={answer.pageNumber}
                      onChange={(event) => updateAnswer(index, "pageNumber", Number(event.target.value))}
                    />
                  </span>
                  <textarea
                    aria-label={`Student answer transcription ${index + 1}`}
                    value={answer.answer}
                    onChange={(event) => updateAnswer(index, "answer", event.target.value)}
                    rows="4"
                  />
                  <button
                    type="button"
                    className="report-download-button"
                    onClick={() => removeAnswer(index)}
                  >
                    Remove extracted segment
                  </button>
                  {evaluation.workflowStage === "answer_sheet_uploaded" &&
                    Number(answer.confidence) < 0.75 && (
                      <label className="review-confirmation">
                        <input
                          type="checkbox"
                          checked={answer.teacherVerified === true}
                          onChange={(event) =>
                            updateAnswer(index, "teacherVerified", event.target.checked)
                          }
                        />
                        I checked this transcription against the original answer sheet.
                      </label>
                    )}
                </div>
              ))}
            </section>

            <section className="review-answer-key">
              <h3>AI model answers and marking rubrics</h3>
              <p>
                {answerKeyApproved
                  ? "Teacher-approved answer key. Evaluation will use these saved answers and rubrics."
                  : answerKeySource === "ai" && referenceAnswersComplete
                    ? "The complete AI-generated answer key and rubrics are validated and will be used for evaluation."
                    : "Existing answers are kept. Missing answers are generated from each question and the exam context before evaluation."}
              </p>
              <button
                type="button"
                className="report-download-button"
                onClick={() => generateSuggestedAnswerKey()}
                disabled={
                  processing ||
                  !questions.some((_, index) => !referenceAnswers[index]?.answer?.trim())
                }
              >
                {processing ? "Generating model answers…" : "Generate missing model answers"}
              </button>
              {questions.map((question, index) => (
                <div className="review-reference-answer" key={`reference-${index}`}>
                  <label htmlFor={`reference-answer-${index}`}>
                    {question.questionNumber} · {question.question}
                  </label>
                  <textarea
                    id={`reference-answer-${index}`}
                    value={referenceAnswers[index]?.answer || ""}
                    onChange={(event) =>
                      updateReferenceAnswer(index, event.target.value)
                    }
                    rows="3"
                  />
                  {referenceAnswers[index]?.rationale && (
                    <p>AI explanation: {referenceAnswers[index].rationale}</p>
                  )}
                  {answerGenerationErrors[question.questionNumber] && (
                    <div className="review-generation-error" role="alert">
                      {answerGenerationErrors[question.questionNumber]}
                      <button
                        type="button"
                        className="report-download-button"
                        onClick={() =>
                          generateSuggestedAnswerKey([question.questionNumber])
                        }
                        disabled={processing}
                      >
                        Retry this question
                      </button>
                    </div>
                  )}
                  {!referenceAnswers[index]?.answer?.trim() &&
                    !answerGenerationErrors[question.questionNumber] && (
                      <button
                        type="button"
                        className="report-download-button"
                        onClick={() =>
                          generateSuggestedAnswerKey([question.questionNumber])
                        }
                        disabled={processing}
                      >
                        Generate answer for this question
                      </button>
                    )}
                  {referenceAnswers[index]?.answer?.trim() &&
                    (answerKeySource === "ai" || !answerKeyApproved) && (
                    <button
                      type="button"
                      className="report-download-button"
                      onClick={() =>
                        generateSuggestedAnswerKey([question.questionNumber])
                      }
                      disabled={processing}
                    >
                      Regenerate AI answer
                    </button>
                  )}
                  {referenceAnswers[index]?.rubric?.length > 0 && (
                    <ul className="generated-rubric-list">
                      {referenceAnswers[index].rubric.map((criterion, criterionIndex) => (
                        <li key={`${criterion.criterion}-${criterionIndex}`}>
                          {criterion.criterion}
                          {Number.isFinite(criterion.availableMarks)
                            ? ` (${criterion.availableMarks} marks)`
                            : ""}
                        </li>
                      ))}
                    </ul>
                  )}
                  {answerKeySource === "ai" && referenceAnswers[index]?.confidence > 0 && (
                    <small>
                      Model-answer confidence estimate: {(referenceAnswers[index].confidence * 100).toFixed(0)}%
                    </small>
                  )}
                </div>
              ))}
              {answerKeySource !== "ai" && (
                <label className="review-confirmation">
                  <input
                    type="checkbox"
                    checked={answerKeyApproved}
                    onChange={(event) => setAnswerKeyApproved(event.target.checked)}
                    disabled={!referenceAnswersComplete}
                  />
                  I have reviewed and approve every teacher-provided reference answer.
                </label>
              )}
            </section>

            <label className="review-confirmation">
              <input
                type="checkbox"
                checked={reviewConfirmed}
                onChange={(event) => setReviewConfirmed(event.target.checked)}
              />
              I have checked the extracted questions, maximum marks, answer text, and matches.
            </label>
            {processingStage && (
              <p className="review-progress" role="status" aria-live="polite">
                {processingStage}
              </p>
            )}
            <button type="submit" className="report-download-button" disabled={processing}>
              {processing
                ? processingStage || "Processing evaluation…"
                : "Confirm and evaluate"}
            </button>
          </form>
        )}

        {questionPaperSources.length > 0 && (
          <section className="answer-sheet-section">
            <div className="answer-sheet-heading">
              <div>
                <h2>Original question paper</h2>
                <p>Use the original paper to verify extracted questions and marks.</p>
              </div>
              {questionPaperSources.length > 1 && (
                <div className="answer-sheet-navigation">
                  <button
                    type="button"
                    onClick={() => setSelectedQuestionPaper((current) => Math.max(0, current - 1))}
                    disabled={selectedQuestionPaper === 0}
                  >
                    Previous file
                  </button>
                  <span>{selectedQuestionPaper + 1} / {questionPaperSources.length}</span>
                  <button
                    type="button"
                    onClick={() => setSelectedQuestionPaper((current) => Math.min(questionPaperSources.length - 1, current + 1))}
                    disabled={selectedQuestionPaper >= questionPaperSources.length - 1}
                  >
                    Next file
                  </button>
                </div>
              )}
            </div>
            {questionPaperSources[selectedQuestionPaper]?.mimeType === "application/pdf" ? (
              <iframe
                title={`Original question paper: ${questionPaperSources[selectedQuestionPaper].filename}`}
                className="answer-sheet-pdf"
                src={questionPaperSources[selectedQuestionPaper].objectUrl}
              />
            ) : (
              <img
                className="answer-sheet-image"
                src={questionPaperSources[selectedQuestionPaper]?.objectUrl}
                alt="Original question paper"
              />
            )}
          </section>
        )}

        <section className="answer-sheet-section">
          <div className="answer-sheet-heading">
            <div>
              <h2>Original answer sheet</h2>
              <p>Original uploads are preserved; examiner notes are stored separately.</p>
            </div>
            {sources.length > 1 && (
              <div className="answer-sheet-navigation">
                <button
                  type="button"
                  onClick={() => setSelectedSource((current) => Math.max(0, current - 1))}
                  disabled={selectedSource === 0}
                >
                  Previous file
                </button>
                <span>{selectedSource + 1} / {sources.length}</span>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedSource((current) => Math.min(sources.length - 1, current + 1))
                  }
                  disabled={selectedSource >= sources.length - 1}
                >
                  Next file
                </button>
              </div>
            )}
          </div>
          {activeSource && (
            <div className="answer-sheet-viewer">
              <div className="answer-sheet-controls">
                <span>{activeSource.filename}</span>
                {activeSource.mimeType.startsWith("image/") && (
                  <>
                    <button type="button" onClick={() => setZoom((value) => Math.max(1, value - 0.1))}>−</button>
                    <span>{Math.round(zoom * 100)}%</span>
                    <button type="button" onClick={() => setZoom((value) => Math.min(2, value + 0.1))}>+</button>
                  </>
                )}
              </div>
              {activeSource.mimeType === "application/pdf" ? (
                <iframe
                  title={`Original answer sheet: ${activeSource.filename}`}
                  className="answer-sheet-pdf"
                  src={activeSource.objectUrl}
                />
              ) : (
                <div className="answer-sheet-image-wrap">
                  <img
                    className="answer-sheet-image"
                    src={activeSource.objectUrl}
                    alt={`Original answer sheet page ${selectedSource + 1}`}
                    style={{ transform: `scale(${zoom})` }}
                  />
                </div>
              )}
            </div>
          )}
        </section>

        {!isReview && activeQuestion && (
          <>
            <section className="question-results">
              <nav className="question-tabs" aria-label="Questions">
                {questions.map((question, index) => (
                  <button
                    type="button"
                    key={`${question.questionNumber}-${index}`}
                    className={index === selectedQuestion ? "active" : ""}
                    onClick={() => setSelectedQuestion(index)}
                  >
                    {question.questionNumber}
                  </button>
                ))}
              </nav>

              <article className="question-result-card">
                <div className="question-result-heading">
                  <div>
                    <p>
                      {questionTypeLabels[activeQuestion.questionType] || "Question"}
                      {activeQuestion.section ? ` · ${activeQuestion.section}` : ""}
                      {" · "}{activeQuestion.questionNumber}
                    </p>
                    <h2>{activeQuestion.question}</h2>
                  </div>
                  <div className="question-score-wrap">
                    <strong className="question-score">
                      {activeEvaluation?.marksAwarded ?? 0} / {activeQuestion.maxMarks}
                    </strong>
                    {activeEvaluation && (
                      <strong className={`question-correctness ${activeCorrectness}`}>
                        {activeCorrectness.replace("_", " ")}
                      </strong>
                    )}
                  </div>
                </div>

                <div className="comparison-grid">
                  <section>
                    <h3>Student's answer</h3>
                    <p>
                      {activeQuestion.answerIndex === null
                        ? activeQuestion.answerStatus === "unanswered"
                          ? "Teacher-confirmed unanswered."
                          : "No answer could be matched. Check the original before treating it as unanswered."
                        : answers[activeQuestion.answerIndex]?.answer || "No answer text"}
                    </p>
                  </section>
                  <section>
                    <h3>
                      {evaluation.answerKeyStatus === "ai_generated"
                        ? "AI-generated answer key (not teacher-approved)"
                        : "Approved reference answer"}
                    </h3>
                    <p>{activeEvaluation?.idealAnswer || "No model answer returned."}</p>
                  </section>
                </div>
                {activeQuestion.questionType === "mcq" && (
                  <p>
                    MCQ mode: {activeQuestion.mcqMode === "multiple" ? "multiple correct" : "single correct"}.
                    {" "}Options: {(activeQuestion.options || [])
                      .map((option) => `${option.label}: ${option.text}`)
                      .join(" · ")}
                  </p>
                )}

                <section className="rubric-section">
                  <h3>AI model marking points</h3>
                  {evaluation.referenceAnswers?.[selectedQuestion]?.rubric?.length ? (
                    <ul>
                      {evaluation.referenceAnswers[selectedQuestion].rubric.map((criterion, index) => (
                        <li key={`${criterion.criterion}-${index}`}>
                          <span>{criterion.criterion}</span>
                          <strong>
                            {Number.isFinite(criterion.availableMarks)
                              ? `${criterion.availableMarks} marks`
                              : "mark allocation needs review"}
                          </strong>
                        </li>
                      ))}
                    </ul>
                  ) : <p>No model rubric was saved for this question.</p>}
                </section>

                <section className="rubric-section">
                  <h3>Marking breakdown</h3>
                  {activeEvaluation?.rubricBreakdown?.length ? (
                    <ul>
                      {activeEvaluation.rubricBreakdown.map((criterion, index) => (
                        <li key={`${criterion.criterion}-${index}`}>
                          <span>{criterion.criterion || "Criterion"}</span>
                          <strong>{criterion.awardedMarks} / {criterion.availableMarks}</strong>
                        </li>
                      ))}
                    </ul>
                  ) : <p>No criterion breakdown was returned.</p>}
                  {activeEvaluation && (
                    <p>
                      AI grading confidence estimate: {(Number(activeEvaluation.confidence || 0) * 100).toFixed(0)}%
                    </p>
                  )}
                </section>

                {activeEvaluation?.correctConcepts?.length > 0 && (
                  <section className="missing-concepts">
                    <h3>Correct concepts demonstrated</h3>
                    <ul>{activeEvaluation.correctConcepts.map((point, index) => <li key={index}>{point}</li>)}</ul>
                  </section>
                )}
                {activeEvaluation?.mistakes?.length > 0 && (
                  <section className="mistake-section">
                    <h3>Mistake analysis</h3>
                    {activeEvaluation.mistakes.map((mistake, index) => (
                      <article key={`${mistake.category}-${index}`}>
                        <strong>{mistake.category || "Correction"}</strong>
                        {mistake.studentStatement && <p>Student wrote: “{mistake.studentStatement}”</p>}
                        <p>{mistake.whatIsWrong || mistake.explanation}</p>
                        {mistake.correctExplanation && <p>Correction: {mistake.correctExplanation}</p>}
                        <p>Marks deducted: {mistake.marksDeducted || 0}</p>
                        {mistake.improvement && <p>How to improve: {mistake.improvement}</p>}
                      </article>
                    ))}
                  </section>
                )}

                {activeEvaluation?.missingConcepts?.length > 0 && (
                  <section className="missing-concepts">
                    <h3>Missing concepts</h3>
                    <ul>{activeEvaluation.missingConcepts.map((point, index) => <li key={index}>{point}</li>)}</ul>
                  </section>
                )}
                {activeEvaluation?.explanation && (
                  <p className="examiner-explanation"><strong>Examiner feedback:</strong> {activeEvaluation.explanation}</p>
                )}
                {activeEvaluation?.improvementSuggestions?.length > 0 && (
                  <section className="improvement-section">
                    <h3>Improvement suggestions</h3>
                    <ul>{activeEvaluation.improvementSuggestions.map((point, index) => <li key={index}>{point}</li>)}</ul>
                  </section>
                )}
              </article>
            </section>

            <section className="review-panel teacher-review-panel">
              <h2>Teacher mark review</h2>
              <p>
                AI marks remain unchanged; teacher marks are stored separately.
                {evaluation.teacherReviewStatus === "approved"
                  ? " Teacher review approved."
                  : " Review and approve the teacher marks when ready."}
              </p>
              {questions.map((question, index) => (
                <div className="review-question-grid" key={`teacher-mark-${question.questionNumber}`}>
                  <span>
                    {question.questionNumber} · AI: {evaluation.evaluationDetails?.[index]?.marksAwarded ?? 0} / {question.maxMarks}
                  </span>
                  <label>
                    Teacher marks
                    <input
                      type="number"
                      min="0"
                      max={question.maxMarks}
                      step="0.5"
                      value={teacherMarks[index]?.marksAwarded ?? ""}
                      onChange={(event) =>
                        setTeacherMarks((current) =>
                          current.map((item, itemIndex) =>
                            itemIndex === index
                              ? { ...item, marksAwarded: event.target.value === "" ? "" : Number(event.target.value) }
                              : item
                          )
                        )
                      }
                    />
                  </label>
                  <label>
                    Teacher feedback
                    <input
                      value={teacherFeedback[question.questionNumber] || ""}
                      onChange={(event) =>
                        setTeacherFeedback((current) => ({
                          ...current,
                          [question.questionNumber]: event.target.value,
                        }))
                      }
                    />
                  </label>
                </div>
              ))}
              <div className="review-question-grid">
                <button
                  type="button"
                  className="report-download-button"
                  disabled={processing}
                  onClick={() => saveTeacherReview(false)}
                >
                  Save teacher marks
                </button>
                <button
                  type="button"
                  className="report-download-button"
                  disabled={processing}
                  onClick={() => saveTeacherReview(true)}
                >
                  Approve teacher report
                </button>
              </div>
              {evaluation.teacherTotalAwarded !== null &&
                evaluation.teacherTotalAwarded !== undefined && (
                  <p>
                    Teacher total: {evaluation.teacherTotalAwarded} / {totalMaximum}
                    {" · "}{Number(evaluation.teacherPercentage || 0).toFixed(1)}%
                    {" · Grade "}{evaluation.teacherGrade}
                  </p>
                )}
            </section>

            {unmatchedAnswers.length > 0 && (
              <section className="unmatched-answers">
                <h2>Unmatched extra answers</h2>
                {unmatchedAnswers.map((answer, index) => (
                  <p key={`extra-${index}`}>
                    Page {answer.pageNumber}, {answer.questionNumber || "unlabelled"}: {answer.answer}
                  </p>
                ))}
              </section>
            )}

            <section className="annotation-panel">
              <div className="annotation-heading">
                <div>
                  <h2>Examiner annotations</h2>
                  <p>Page-level notes are used when exact handwriting coordinates are not reliable.</p>
                </div>
                <button
                  type="button"
                  onClick={() => setAnnotationsVisible((visible) => !visible)}
                >
                  {annotationsVisible ? "Hide notes" : "Show notes"}
                </button>
              </div>
              {annotationsVisible && (
                <div className="annotation-list">
                  {activeEvaluation?.annotations?.length ? (
                    activeEvaluation.annotations.map((annotation, index) => (
                      <article key={`annotation-${index}`}>
                        <strong>{annotation.type || "Examiner note"} · Page {annotation.pageNumber || "unknown"}</strong>
                        <p>{annotation.text}</p>
                        {annotation.explanation && <p>{annotation.explanation}</p>}
                      </article>
                    ))
                  ) : (
                    <p>No reliable word-level annotation coordinates were detected for this answer.</p>
                  )}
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

export default Scorecard;
