import { useEffect, useState } from 'react';
import { BookOpen, Dices, RefreshCw, Sparkles, X } from 'lucide-react';
import { Dice3DOverlay } from './Dice3DOverlay';
import {
  ORACLE_LIKELIHOOD_TARGETS,
  rerollStorySpark,
  rollFateOracle,
} from '../engine/oracle';
import type { OracleLikelihood, OracleResult, OracleVerdict } from '../engine/oracle';
import type { RollResolution } from '../engine/types';

export interface OracleJournalSubmitPayload {
  playerAction: string;
  prose: string;
  sceneHook: string;
  location?: string;
  newCanonFact?: string;
  roll?: RollResolution;
  noteTag?: string;
}

export interface OracleModalProps {
  open: boolean;
  rngState: number;
  currentLocation: string;
  canLogToCampaign: boolean;
  onClose: () => void;
  onUpdateRngState: (nextRngState: number) => void;
  onLogJournalBeat: (payload: OracleJournalSubmitPayload) => void;
}

const LIKELIHOOD_OPTIONS: ReadonlyArray<{
  id: OracleLikelihood;
  label: string;
  chance: string;
}> = [
  { id: 'unlikely', label: 'Unlikely', chance: '25%' },
  { id: 'even', label: 'Even', chance: '50%' },
  { id: 'likely', label: 'Likely', chance: '75%' },
];

const VERDICT_STYLES: Record<OracleVerdict, string> = {
  'YES, AND': 'text-[#4ade80] border-[#4ade80]/40 bg-[#4ade80]/10',
  YES: 'text-[#4ade80] border-[#4ade80]/30 bg-[#4ade80]/10',
  'YES, BUT': 'text-[#d97706] border-[#d97706]/40 bg-[#d97706]/10',
  'NO, BUT': 'text-[#d97706] border-[#d97706]/35 bg-[#d97706]/10',
  NO: 'text-[#ef4444] border-[#ef4444]/35 bg-[#ef4444]/10',
  'NO, AND': 'text-[#ef4444] border-[#ef4444]/50 bg-[#ef4444]/15',
};

export function OracleModal({
  open,
  rngState,
  currentLocation,
  canLogToCampaign,
  onClose,
  onUpdateRngState,
  onLogJournalBeat,
}: OracleModalProps) {
  const [question, setQuestion] = useState('');
  const [likelihood, setLikelihood] = useState<OracleLikelihood>('even');
  const [pendingDiceResult, setPendingDiceResult] = useState<OracleResult | null>(
    null
  );
  const [result, setResult] = useState<OracleResult | null>(null);

  // Offline journal beat fields
  const [journalProse, setJournalProse] = useState('');
  const [journalHook, setJournalHook] = useState('');
  const [journalLocation, setJournalLocation] = useState('');
  const [journalCanon, setJournalCanon] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !pendingDiceResult) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, pendingDiceResult, onClose]);

  if (!open) return null;

  const handleRollFate = () => {
    const rolled = rollFateOracle(rngState, question, likelihood);
    onUpdateRngState(rolled.nextRngState);
    setPendingDiceResult(rolled);
  };

  const handleDiceSettled = () => {
    if (!pendingDiceResult) return;
    setResult(pendingDiceResult);
    setPendingDiceResult(null);
  };

  const handleRerollSpark = () => {
    if (!result) return;
    const spark = rerollStorySpark(rngState);
    onUpdateRngState(spark.nextRngState);
    setResult({
      ...result,
      sparkVerb: spark.sparkVerb,
      sparkNoun: spark.sparkNoun,
      nextRngState: spark.nextRngState,
    });
  };

  const handleSubmitJournal = () => {
    const trimmedProse = journalProse.trim();
    if (!trimmedProse || !canLogToCampaign) return;

    const actionText =
      question.trim() || result?.question || 'Solo Oracle Journal Entry';
    const noteTag = result
      ? `Oracle: ${result.verdict} · ${result.sparkVerb} + ${result.sparkNoun}`
      : 'Offline Journal';

    onLogJournalBeat({
      playerAction: actionText,
      prose: trimmedProse,
      sceneHook: journalHook.trim(),
      location: journalLocation.trim() || undefined,
      newCanonFact: journalCanon.trim() || undefined,
      roll: result?.roll,
      noteTag,
    });

    setQuestion('');
    setJournalProse('');
    setJournalHook('');
    setJournalLocation('');
    setJournalCanon('');
    setResult(null);
    onClose();
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-[2px] p-3 sm:p-5"
        role="dialog"
        aria-modal="true"
        aria-label="Solo Fate Oracle"
        onClick={(e) => {
          if (e.target === e.currentTarget && !pendingDiceResult) {
            onClose();
          }
        }}
      >
        <div className="w-full max-w-lg max-h-[92vh] bg-[#151411] border border-[#2b2924] rounded-2xl text-[#eae6dc] flex flex-col shadow-2xl overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between gap-3 px-4 py-3.5 border-b border-[#2b2924] shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-[#d97706]/15 border border-[#d97706]/35 flex items-center justify-center shrink-0">
                <Dices className="w-4 h-4 text-[#d97706]" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2 className="font-serif text-lg font-medium text-[#eae6dc] leading-tight">
                  Solo Fate Oracle
                </h2>
                <p className="text-[11px] font-mono text-[#9a9488] truncate">
                  100% Offline · Deterministic 3D d100 + Story Spark
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Solo Fate Oracle"
              className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-lg text-[#9a9488] hover:text-[#eae6dc] hover:bg-[#22201c] transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
            {/* Yes/No Question + Likelihood */}
            <section className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3.5 space-y-3">
              <div className="space-y-1.5">
                <label
                  htmlFor="oracle-question-input"
                  className="block text-xs font-medium text-[#cfc9bc]"
                >
                  Ask a Yes/No Fate Question
                </label>
                <input
                  id="oracle-question-input"
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="Does the dock guard notice the cut padlock?"
                  className="w-full min-h-[42px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-3 text-sm text-[#eae6dc] placeholder:text-[#68635a]"
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-[#cfc9bc]">
                  Likelihood
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {LIKELIHOOD_OPTIONS.map((opt) => {
                    const selected = likelihood === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setLikelihood(opt.id)}
                        className={`min-h-[42px] px-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer flex flex-col items-center justify-center leading-tight ${
                          selected
                            ? 'bg-[#d97706]/15 border-[#d97706] text-[#eae6dc]'
                            : 'bg-[#121210] border-[#2b2924] text-[#9a9488] hover:text-[#eae6dc]'
                        }`}
                      >
                        <span>{opt.label}</span>
                        <span className="font-mono text-[10px] text-[#9a9488] tabular-nums">
                          {opt.chance}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                onClick={handleRollFate}
                className="w-full min-h-[46px] px-4 rounded-xl bg-[#d97706] hover:bg-[#b45309] active:scale-[0.99] text-[#121210] font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Dices className="w-4 h-4" aria-hidden="true" />
                <span>
                  Roll 3D Fate ({ORACLE_LIKELIHOOD_TARGETS[likelihood]}% target)
                </span>
              </button>
            </section>

            {/* Oracle Verdict & Story Spark Card */}
            {result && (
              <section
                aria-label="Oracle Result"
                className="rounded-xl bg-[#1a1916] border border-[#343129] p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <p className="text-[11px] font-mono text-[#9a9488] uppercase tracking-wider">
                      Fate Verdict
                    </p>
                    <span
                      className={`inline-block px-2.5 py-1 rounded-md border font-mono text-base font-bold tracking-wide ${VERDICT_STYLES[result.verdict]}`}
                    >
                      {result.verdict}
                    </span>
                  </div>
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <p className="text-lg font-semibold text-[#eae6dc]">
                      {result.roll.roll}
                      <span className="text-xs text-[#8f897c]">
                        {' '}
                        / {result.target}
                      </span>
                    </p>
                    <p className="text-[11px] text-[#9a9488] uppercase">
                      {result.likelihood}
                    </p>
                  </div>
                </div>

                <p className="text-xs text-[#b5afa2] italic">
                  &ldquo;{result.question}&rdquo;
                </p>

                <div className="pt-3 border-t border-[#26241f] flex items-center justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <p className="text-[11px] font-mono text-[#9a9488] flex items-center gap-1">
                      <Sparkles className="w-3 h-3 text-[#d97706]" aria-hidden="true" />
                      <span>Story Spark</span>
                    </p>
                    <p className="font-mono text-sm font-semibold tracking-wide text-[#eae6dc]">
                      {result.sparkVerb} + {result.sparkNoun}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleRerollSpark}
                    className="min-h-[38px] px-3 rounded-lg bg-[#25231e] hover:bg-[#302d26] border border-[#34312b] text-xs font-medium text-[#eae6dc] flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-[#d97706]" aria-hidden="true" />
                    <span>Re-roll Spark</span>
                  </button>
                </div>
              </section>
            )}

            {/* Offline Manual Journal Beat Entry */}
            {canLogToCampaign && (
              <section className="rounded-xl bg-[#1a1916] border border-[#2b2924] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-medium text-[#cfc9bc] flex items-center gap-1.5">
                    <BookOpen className="w-3.5 h-3.5 text-[#d97706]" aria-hidden="true" />
                    <span>Log Offline Journal Beat</span>
                  </h3>
                  <span className="text-[10px] font-mono text-[#807a6e]">
                    Undo-safe · Local Save
                  </span>
                </div>

                <div className="space-y-1">
                  <label htmlFor="oracle-journal-prose" className="sr-only">
                    Scene Beat Prose
                  </label>
                  <textarea
                    id="oracle-journal-prose"
                    rows={3}
                    value={journalProse}
                    onChange={(e) => setJournalProse(e.target.value)}
                    placeholder="Write 1–3 sentences narrating how the scene unfolds from the Oracle verdict..."
                    className="w-full rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none p-2.5 font-serif text-sm text-[#eae6dc] placeholder:text-[#68635a] leading-relaxed"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    aria-label="Optional next scene hook"
                    value={journalHook}
                    onChange={(e) => setJournalHook(e.target.value)}
                    placeholder="Optional pressure hook..."
                    className="min-h-[38px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-2.5 text-xs text-[#eae6dc] placeholder:text-[#68635a]"
                  />
                  <input
                    type="text"
                    aria-label="Optional location update"
                    value={journalLocation}
                    onChange={(e) => setJournalLocation(e.target.value)}
                    placeholder={`Location (${currentLocation})`}
                    className="min-h-[38px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-2.5 text-xs text-[#eae6dc] placeholder:text-[#68635a]"
                  />
                </div>

                <input
                  type="text"
                  aria-label="Optional permanent canon fact"
                  value={journalCanon}
                  onChange={(e) => setJournalCanon(e.target.value)}
                  placeholder="Optional Canon Fact to lock into Story Memory..."
                  className="w-full min-h-[38px] rounded-lg bg-[#121210] border border-[#2d2b25] focus:border-[#d97706] focus:outline-none px-2.5 text-xs text-[#eae6dc] placeholder:text-[#68635a]"
                />

                <button
                  type="button"
                  disabled={journalProse.trim().length === 0}
                  onClick={handleSubmitJournal}
                  className="w-full min-h-[44px] px-4 rounded-lg bg-[#25231e] hover:bg-[#302d26] disabled:opacity-45 border border-[#34312b] text-xs font-semibold text-[#eae6dc] transition-colors cursor-pointer disabled:cursor-not-allowed"
                >
                  Log Beat to Story
                </button>
              </section>
            )}
          </div>
        </div>
      </div>

      {pendingDiceResult && (
        <Dice3DOverlay
          roll={pendingDiceResult.roll}
          statLabel="FATE ORACLE"
          isNarrating={false}
          onDone={handleDiceSettled}
        />
      )}
    </>
  );
}
