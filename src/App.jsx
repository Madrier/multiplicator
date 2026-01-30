import React, { useEffect, useMemo, useState } from "react";

const MIN = 1;
const MAX = 10;
const DEFAULT_SESSION_LEN = 10;

const STORAGE_KEY = "mul_tables_progress_v1";

const MODE = {
  MCQ: "QCM",
  TF: "VRAI_FAUX",
  TYPE: "SAISIE",
};

// Intervalles simples (ms) pour "spaced repetition light"
const BOX_INTERVALS = [
  0,                 // box 0: tout de suite
  5 * 60 * 1000,      // 5 min
  30 * 60 * 1000,     // 30 min
  6 * 60 * 60 * 1000, // 6 h
  24 * 60 * 60 * 1000,// 1 j
  3 * 24 * 60 * 60 * 1000, // 3 j
];

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function factId(a, b) {
  return `${a}x${b}`;
}

function loadProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveProgress(p) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
}

function buildFacts(selectedTables, maxMultiplier = 10) {
  const facts = [];
  for (let a = MIN; a <= MAX; a++) {
    if (!selectedTables[a]) continue;
    for (let b = MIN; b <= maxMultiplier; b++) {
      facts.push({ a, b, id: factId(a, b) });
    }
  }
  return facts;
}

function initFactStat(now = Date.now()) {
  return {
    box: 0,
    seen: 0,
    correct: 0,
    lastTs: 0,
    dueTs: now, // révisable immédiatement
    streak: 0,
  };
}

// Choisit une question : priorise "due", puis pondère par box faible
function pickNextFact(facts, progress, now = Date.now()) {
  if (facts.length === 0) return null;

  const enriched = facts.map((f) => {
    const s = progress[f.id] ?? initFactStat(now);
    const due = s.dueTs <= now;
    // poids : due fortement + box faible + jamais vu
    const neverSeen = s.seen === 0;
    const weight =
      (due ? 8 : 1) +
      (6 - clamp(s.box, 0, 5)) +
      (neverSeen ? 2 : 0);
    return { f, s, weight };
  });

  const sum = enriched.reduce((acc, x) => acc + x.weight, 0);
  let r = Math.random() * sum;
  for (const x of enriched) {
    r -= x.weight;
    if (r <= 0) return x.f;
  }
  return enriched[enriched.length - 1].f;
}

function makeDistractors(a, b, correct, maxAnswer = 100) {
  const set = new Set();

  // proches
  [1, 2, 10].forEach((d) => {
    set.add(correct + d);
    set.add(correct - d);
  });

  // même table (voisins)
  set.add(a * clamp(b - 1, 1, 10));
  set.add(a * clamp(b + 1, 1, 10));

  // tables voisines
  set.add(clamp(a - 1, 1, 10) * b);
  set.add(clamp(a + 1, 1, 10) * b);

  // petit piège (swap)
  set.add(b * a);

  // nettoie
  set.delete(correct);
  const arr = [...set].filter((x) => Number.isInteger(x) && x >= 0 && x <= maxAnswer);

  return shuffle(arr).slice(0, 10);
}

function nextDueFromBox(box, now) {
  const interval = BOX_INTERVALS[clamp(box, 0, 5)] ?? 0;
  return now + interval;
}

function updateProgress(progress, fact, isCorrect, now = Date.now()) {
  const id = fact.id;
  const prev = progress[id] ?? initFactStat(now);

  let box = prev.box;
  let streak = prev.streak;

  if (isCorrect) {
    box = clamp(box + 1, 0, 5);
    streak = streak + 1;
  } else {
    box = clamp(box - 1, 0, 5);
    streak = 0;
  }

  const next = {
    ...prev,
    box,
    streak,
    seen: prev.seen + 1,
    correct: prev.correct + (isCorrect ? 1 : 0),
    lastTs: now,
    dueTs: nextDueFromBox(box, now),
  };

  return { ...progress, [id]: next };
}

function formatTables(selectedTables) {
  const t = [];
  for (let i = 1; i <= 10; i++) if (selectedTables[i]) t.push(i);
  return t.length ? t.join(", ") : "—";
}

export default function App() {
  const [screen, setScreen] = useState("SETUP"); // SETUP | PLAY | RESULT
  const [selectedTables, setSelectedTables] = useState(() => {
    // par défaut : tout coché
    const obj = {};
    for (let i = 1; i <= 10; i++) obj[i] = true;
    return obj;
  });
  const [maxMultiplier, setMaxMultiplier] = useState(10);
  const [mode, setMode] = useState(MODE.MCQ);
  const [sessionLen, setSessionLen] = useState(DEFAULT_SESSION_LEN);

  const [progress, setProgress] = useState(() => loadProgress());

  const facts = useMemo(() => buildFacts(selectedTables, maxMultiplier), [selectedTables, maxMultiplier]);

  const [step, setStep] = useState(0);
  const [current, setCurrent] = useState(null);
  const [mcqOptions, setMcqOptions] = useState([]);
  const [tfProposition, setTfProposition] = useState(null);
  const [typed, setTyped] = useState("");
  const [feedback, setFeedback] = useState(null); // {ok:boolean, msg:string}
  const [wrongFacts, setWrongFacts] = useState([]);

  useEffect(() => {
    saveProgress(progress);
  }, [progress]);

  function startSession() {
    setStep(0);
    setWrongFacts([]);
    setFeedback(null);
    setTyped("");
    setScreen("PLAY");
    nextQuestion(0);
  }

  function nextQuestion(nextStep) {
    const now = Date.now();
    const f = pickNextFact(facts, progress, now);
    setCurrent(f);
    setFeedback(null);
    setTyped("");
    if (!f) return;

    const correct = f.a * f.b;

    if (mode === MODE.MCQ) {
      const distractors = makeDistractors(f.a, f.b, correct);
      const options = shuffle([correct, ...distractors.slice(0, 3)]);
      setMcqOptions(options);
    }

    if (mode === MODE.TF) {
      // 50% vrai, 50% faux (faux basé sur distracteurs)
      const isTrue = Math.random() < 0.5;
      if (isTrue) {
        setTfProposition({ shown: correct, isTrue: true });
      } else {
        const distractors = makeDistractors(f.a, f.b, correct);
        const shown = distractors.length ? distractors[0] : correct + 1;
        setTfProposition({ shown, isTrue: false });
      }
    }

    setStep(nextStep);
  }

  function answer(isCorrect) {
    if (!current) return;
    const now = Date.now();
    const updated = updateProgress(progress, current, isCorrect, now);
    setProgress(updated);

    if (!isCorrect) {
      setWrongFacts((prev) => [...prev, current]);
      setFeedback({
        ok: false,
        msg: `Presque 🙂 ${current.a}×${current.b} = ${current.a * current.b}. Astuce: ${current.a}×${current.b} = ${current.a}×${clamp(current.b - 1, 1, 10)} + ${current.a}.`,
      });
    } else {
      setFeedback({ ok: true, msg: "Bien joué ! ✅" });
    }

    // passer à la suite après un mini délai
    setTimeout(() => {
      const nextStep = step + 1;
      if (nextStep >= sessionLen) {
        setScreen("RESULT");
      } else {
        nextQuestion(nextStep);
      }
    }, 450);
  }

  const stats = useMemo(() => {
    const totalSeen = Object.values(progress).reduce((a, s) => a + (s.seen || 0), 0);
    const totalCorrect = Object.values(progress).reduce((a, s) => a + (s.correct || 0), 0);
    const rate = totalSeen ? Math.round((100 * totalCorrect) / totalSeen) : 0;
    return { totalSeen, totalCorrect, rate };
  }, [progress]);

  const currentCorrect = current ? current.a * current.b : null;

  return (
    <div style={styles.page}>
      <div style={styles.card}>
        <h1 style={{ margin: 0 }}>Tables de multiplication</h1>
        <p style={{ marginTop: 6, opacity: 0.8 }}>
          Tables: <b>{formatTables(selectedTables)}</b> • jusqu’à <b>×{maxMultiplier}</b> • mode <b>{mode}</b>
        </p>

        {screen === "SETUP" && (
          <>
            <section style={styles.section}>
              <h2 style={styles.h2}>Choisir les tables</h2>
              <div style={styles.grid10}>
                {Array.from({ length: 10 }, (_, i) => i + 1).map((t) => (
                  <label key={t} style={styles.checkbox}>
                    <input
                      type="checkbox"
                      checked={!!selectedTables[t]}
                      onChange={(e) => setSelectedTables((prev) => ({ ...prev, [t]: e.target.checked }))}
                    />
                    <span style={{ marginLeft: 8 }}>Table de {t}</span>
                  </label>
                ))}
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 10 }}>
                <button
                  onClick={() => {
                    const obj = {};
                    for (let i = 1; i <= 10; i++) obj[i] = true;
                    setSelectedTables(obj);
                  }}
                >
                  Tout cocher
                </button>
                <button
                  onClick={() => {
                    const obj = {};
                    for (let i = 1; i <= 10; i++) obj[i] = false;
                    setSelectedTables(obj);
                  }}
                >
                  Tout décocher
                </button>
              </div>
            </section>

            <section style={styles.section}>
              <h2 style={styles.h2}>Réglages</h2>

              <label style={styles.row}>
                <span>Jusqu’à ×</span>
                <select value={maxMultiplier} onChange={(e) => setMaxMultiplier(Number(e.target.value))}>
                  {[5, 6, 7, 8, 9, 10].map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>

              <label style={styles.row}>
                <span>Mode</span>
                <select value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value={MODE.MCQ}>QCM</option>
                  <option value={MODE.TF}>Vrai / Faux</option>
                  <option value={MODE.TYPE}>Saisie</option>
                </select>
              </label>

              <label style={styles.row}>
                <span>Questions</span>
                <select value={sessionLen} onChange={(e) => setSessionLen(Number(e.target.value))}>
                  {[5, 10, 15, 20].map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>

              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 12 }}>
                <button
                  style={styles.primary}
                  onClick={() => {
                    if (facts.length === 0) return;
                    startSession();
                  }}
                  disabled={facts.length === 0}
                >
                  Jouer ▶
                </button>

                <button
                  onClick={() => {
                    localStorage.removeItem(STORAGE_KEY);
                    setProgress({});
                  }}
                >
                  Réinitialiser progrès
                </button>
              </div>

              <p style={{ marginTop: 12, opacity: 0.8 }}>
                Progrès global: <b>{stats.rate}%</b> ({stats.totalCorrect}/{stats.totalSeen})
              </p>
            </section>
          </>
        )}

        {screen === "PLAY" && current && (
          <>
            <div style={{ ...styles.section, marginTop: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                <h2 style={styles.h2}>Question {step + 1}/{sessionLen}</h2>
                <button onClick={() => setScreen("SETUP")}>Quitter</button>
              </div>

              <div style={styles.questionBox}>
                <div style={{ fontSize: 28, fontWeight: 700 }}>
                  {current.a} × {current.b} = ?
                </div>
              </div>

              {mode === MODE.MCQ && (
                <div style={styles.answersGrid}>
                  {mcqOptions.map((opt) => (
                    <button key={opt} style={styles.answerBtn} onClick={() => answer(opt === currentCorrect)}>
                      {opt}
                    </button>
                  ))}
                </div>
              )}

              {mode === MODE.TF && tfProposition && (
                <div style={{ marginTop: 10 }}>
                  <div style={{ fontSize: 22, marginBottom: 10 }}>
                    {current.a} × {current.b} = <b>{tfProposition.shown}</b>
                  </div>
                  <div style={{ display: "flex", gap: 10 }}>
                    <button style={styles.answerBtn} onClick={() => answer(tfProposition.isTrue === true)}>
                      Vrai ✅
                    </button>
                    <button style={styles.answerBtn} onClick={() => answer(tfProposition.isTrue === false)}>
                      Faux ❌
                    </button>
                  </div>
                </div>
              )}

              {mode === MODE.TYPE && (
                <form
                  style={{ marginTop: 10, display: "flex", gap: 10, alignItems: "center" }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const val = Number(typed);
                    answer(val === currentCorrect);
                  }}
                >
                  <input
                    inputMode="numeric"
                    pattern="[0-9]*"
                    placeholder="Ta réponse…"
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    style={styles.input}
                    autoFocus
                  />
                  <button style={styles.primary} type="submit">
                    Valider
                  </button>
                </form>
              )}

              {feedback && (
                <div style={{ ...styles.feedback, borderColor: feedback.ok ? "#2ecc71" : "#e74c3c" }}>
                  {feedback.msg}
                </div>
              )}

              <div style={{ marginTop: 12, opacity: 0.75, fontSize: 13 }}>
                Astuce MVP : les questions “à revoir” reviennent plus souvent (progression stockée sur cet appareil).
              </div>
            </div>
          </>
        )}

        {screen === "RESULT" && (
          <div style={styles.section}>
            <h2 style={styles.h2}>Résultat</h2>
            <p>
              Erreurs dans cette session : <b>{wrongFacts.length}</b> / {sessionLen}
            </p>

            {wrongFacts.length > 0 ? (
              <div style={{ marginTop: 10 }}>
                <div style={{ fontWeight: 600, marginBottom: 6 }}>À revoir :</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {wrongFacts.slice(0, 20).map((f, idx) => (
                    <span key={`${f.id}_${idx}`} style={styles.pill}>
                      {f.a}×{f.b}={f.a * f.b}
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              <p>Parfait ! 🎉</p>
            )}

            <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap" }}>
              <button style={styles.primary} onClick={startSession}>
                Rejouer
              </button>
              <button onClick={() => setScreen("SETUP")}>Retour réglages</button>
            </div>
          </div>
        )}
      </div>

      <div style={{ opacity: 0.65, fontSize: 12, marginTop: 10 }}>
        Pro-tip : une fois stable, on le transforme en <b>PWA installable</b> (icône sur l’écran d’accueil).
      </div>
    </div>
  );
}

const styles = {
  page: {
    minHeight: "100vh",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "flex-start",
    padding: 18,
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Arial",
    background: "#f6f7fb",
    color: "#1b1b1b",
  },
  card: {
    width: "min(860px, 100%)",
    background: "white",
    borderRadius: 16,
    padding: 16,
    boxShadow: "0 8px 30px rgba(0,0,0,0.08)",
  },
  section: {
    marginTop: 16,
    paddingTop: 12,
    borderTop: "1px solid rgba(0,0,0,0.07)",
  },
  h2: { margin: "0 0 10px 0", fontSize: 18 },
  grid10: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
    gap: 8,
  },
  checkbox: {
    display: "flex",
    alignItems: "center",
    padding: 10,
    borderRadius: 12,
    border: "1px solid rgba(0,0,0,0.08)",
    background: "rgba(0,0,0,0.02)",
  },
  row: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
    padding: "8px 0",
    maxWidth: 360,
  },
  primary: {
    background: "#2563eb",
    color: "white",
    border: "none",
    padding: "10px 14px",
    borderRadius: 12,
    cursor: "pointer",
    fontWeight: 600,
  },
  questionBox: {
    padding: 14,
    borderRadius: 14,
    background: "rgba(37,99,235,0.08)",
    border: "1px solid rgba(37,99,235,0.18)",
    marginTop: 10,
  },
  answersGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: 10,
    marginTop: 12,
    maxWidth: 420,
  },
  answerBtn: {
    padding: "12px 14px",
    borderRadius: 14,
    border: "1px solid rgba(0,0,0,0.12)",
    background: "white",
    cursor: "pointer",
    fontSize: 18,
    fontWeight: 700,
  },
  input: {
    padding: "12px 14px",
    borderRadius: 14,
    border: "1px solid rgba(0,0,0,0.18)",
    fontSize: 18,
    width: 160,
  },
  feedback: {
    marginTop: 10,
    padding: 10,
    borderRadius: 12,
    border: "1px solid",
    background: "rgba(0,0,0,0.02)",
  },
  pill: {
    padding: "6px 10px",
    borderRadius: 999,
    border: "1px solid rgba(0,0,0,0.12)",
    background: "rgba(0,0,0,0.02)",
    fontSize: 13,
  },
};
