import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Check,
  Copy,
  Dices,
  Loader2,
  X,
} from 'lucide-react';
import type { AiCallMeta } from '../engine/aiClient';
import { buildClipboardPacket, estimateTokens } from '../engine/contextBuilder';
import { formatGameTime, rollDeterministicD100 } from '../engine/gatekeeper';
import type { ProviderSettings, ReaderFontSize } from '../engine/storage';
import type {
  AdjudicationOutput,
  CampaignState,
  DifficultyTier,
  RollResolution,
  RollTier,
  StatKey,
  TurnBeat,
  WorldCartridge,
  WoundLevel,
} from '../engine/types';

export type TurnStatus = 'idle' | 'adjudicating' | 'narrating';

export interface PendingTurn {
  playerAction: string;
  adjudication: AdjudicationOutput;
}

export interface LocalClipboardRoll {
  resolution: RollResolution;
  nextRngState: number;
}

export interface PaperbackReaderProps {
  campaign: CampaignState;
  cartridge: WorldCartridge;
  settings: ProviderSettings;
  pureBookMode: boolean;
  readerFontSize: ReaderFontSize;
  status: TurnStatus;
  pendingTurn: PendingTurn | null;
  clipboardAction: string | null;
  lastCallMeta: AiCallMeta | null;
  turnError: string | null;
  onDismissError: () => void;
  onSubmitAction: (action: string) => void;
  onCommitRoll: () => void;
  onBackOutRoll: () => void;
  onDismissClipboard: () => void;
  onCommitClipboardJson: (
    playerAction: string,
    rawJson: string,
    localRoll: LocalClipboardRoll | null
  ) => string | null;
  onOpenSettings: () => void;
  onOpenCaseForUndo: () => void;
  onStartNewOperator: () => void;
  onTogglePureBookMode: () => void;
  onCycleFontSize: () => void;
  canRewriteLatest?: boolean;
  isRewriting?: boolean;
  onRewriteLatest?: () => void;
  onStartLegacyRunner?: (newName: string) => void;
}

const BOOK_SERIF_STYLE = {
  fontFamily: "Georgia, 'Iowan Old Style', 'Palatino Linotype', 'Book Antiqua', serif",
} as const;

const FONT_SIZE_CLASSES: Record<ReaderFontSize, string> = {
  sm: 'text-[15.5px]',
  md: 'text-[17px]',
  lg: 'text-[18.5px]',
};

const FONT_SIZE_BADGE: Record<ReaderFontSize, string> = {
  sm: 'A-',
  md: 'A',
  lg: 'A+',
};

const WOUND_PENALTIES: Record<WoundLevel, number> = {
  0: 0,
  1: -5,
  2: -15,
  3: -30,
};

const TIER_SHORT_LABELS: Record<RollTier, string> = {
  crit_success: 'Crit',
  success: 'Clean',
  partial: 'Partial',
  fail: 'Fail',
  crit_fail: 'Crit Fail',
};

const TIER_COLORS: Record<RollTier, string> = {
  crit_success: 'text-[#4ade80]',
  success: 'text-[#4ade80]',
  partial: 'text-[#d97706]',
  fail: 'text-[#dc2626]',
  crit_fail: 'text-[#dc2626]',
};

const DIFFICULTY_LABELS: Record<DifficultyTier, string> = {
  routine: 'Routine',
  risky: 'Risky',
  desperate: 'Desperate',
  suicide: 'Suicide',
};

function normalizeLocationKey(location: string): string {
  return location
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function shortenModelName(model: string): string {
  return model.replace(/^gemini-/, '').trim() || model;
}

function getDeltaTone(entry: string): string {
  const lower = entry.toLowerCase();
  if (lower.includes('fatal') || lower.includes('wound') || lower.includes('bleed')) {
    return 'text-[#ef4444]';
  }
  if (lower.includes('heat +') || lower.includes('triggered') || lower.includes('lost:')) {
    return 'text-[#d97706]';
  }
  if (
    lower.includes('+$') ||
    lower.includes('picked up:') ||
    lower.includes('healed') ||
    lower.includes('stopped')
  ) {
    return 'text-[#4ade80]';
  }
  return 'text-[#9a9488]';
}

function summarizeFootnote(
  beat: TurnBeat,
  cartridge: WorldCartridge
): { label: string; toneClass: string } {
  const hasSevereDelta = beat.deltaSummary.some((d) => {
    const l = d.toLowerCase();
    return l.includes('fatal') || l.includes('wound') || l.includes('bleed');
  });
  const hasWarmDelta = beat.deltaSummary.some((d) => {
    const l = d.toLowerCase();
    return l.includes('heat +') || l.includes('triggered') || l.includes('+$') || l.includes('picked up:');
  });

  if (beat.roll) {
    const r = beat.roll;
    const statLabel = cartridge.lexicon.statLabels[r.stat];
    const op = r.roll <= r.target ? '≤' : '>';
    const base = `§ ${statLabel} ${r.roll} ${op} ${r.target} · ${TIER_SHORT_LABELS[r.tier]}`;
    const toneClass =
      hasSevereDelta || r.tier === 'fail' || r.tier === 'crit_fail'
        ? 'text-[#e05252]'
        : r.tier === 'partial'
          ? 'text-[#d97706]'
          : 'text-[#4ade80]';
    return { label: base, toneClass };
  }

  // Delta-only beat (no roll)
  const compactParts: string[] = [];
  let itemGains = 0;
  let itemLosses = 0;
  for (const raw of beat.deltaSummary) {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('picked up:')) {
      itemGains += 1;
    } else if (lower.startsWith('lost:')) {
      itemLosses += 1;
    } else if (compactParts.length < 2) {
      compactParts.push(trimmed);
    }
  }
  if (itemGains > 0) {
    compactParts.unshift(`+${itemGains} item${itemGains === 1 ? '' : 's'}`);
  }
  if (itemLosses > 0 && compactParts.length < 2) {
    compactParts.push(`-${itemLosses} item${itemLosses === 1 ? '' : 's'}`);
  }
  const summaryText =
    compactParts.slice(0, 2).join(' · ') || `${beat.deltaSummary.length} note${beat.deltaSummary.length === 1 ? '' : 's'}`;

  const toneClass = hasSevereDelta
    ? 'text-[#e05252]'
    : hasWarmDelta
      ? 'text-[#d97706]'
      : 'text-[#8c8579]';

  return { label: `§ ${summaryText}`, toneClass };
}

export function PaperbackReader({
  campaign,
  cartridge,
  settings,
  pureBookMode,
  readerFontSize,
  status,
  pendingTurn,
  clipboardAction,
  lastCallMeta,
  turnError,
  onDismissError,
  onSubmitAction,
  onCommitRoll,
  onBackOutRoll,
  onDismissClipboard,
  onCommitClipboardJson,
  onOpenSettings,
  onOpenCaseForUndo,
  onStartNewOperator,
  onTogglePureBookMode,
  onCycleFontSize,
  canRewriteLatest = false,
  isRewriting = false,
  onRewriteLatest,
  onStartLegacyRunner,
}: PaperbackReaderProps) {
  const [draftAction, setDraftAction] = useState('');
  const [legacyCallsign, setLegacyCallsign] = useState('');
  const [expandedFootnotes, setExpandedFootnotes] = useState<Record<string, boolean>>({});
  const [useLocalRoll, setUseLocalRoll] = useState(false);
  const [clipboardStat, setClipboardStat] = useState<StatKey>('hands');
  const [clipboardDifficulty, setClipboardDifficulty] = useState<DifficultyTier>('risky');
  const [clipboardJson, setClipboardJson] = useState('');
  const [clipboardError, setClipboardError] = useState<string | null>(null);
  const [copiedPacket, setCopiedPacket] = useState(false);

  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (campaign.beats.length <= 1 && !pendingTurn && !clipboardAction && status === 'idle') {
      return;
    }
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [campaign.beats.length, pendingTurn, clipboardAction, status]);

  useEffect(() => {
    if (!clipboardAction) {
      setClipboardJson('');
      setClipboardError(null);
      setUseLocalRoll(false);
      setCopiedPacket(false);
    }
  }, [clipboardAction]);

  const localClipboardRoll = useMemo<LocalClipboardRoll | null>(() => {
    if (!clipboardAction || !useLocalRoll) return null;
    const syntheticAdj: AdjudicationOutput = {
      requiresRoll: true,
      stat: clipboardStat,
      difficulty: clipboardDifficulty,
      stakes: 'Complication or exposure on a missed check.',
      impossibleReason: '',
      clockTickIds: [],
    };
    return rollDeterministicD100(campaign, cartridge, syntheticAdj);
  }, [campaign, cartridge, clipboardAction, clipboardDifficulty, clipboardStat, useLocalRoll]);

  const clipboardPacketText = useMemo(() => {
    if (!clipboardAction) return '';
    return buildClipboardPacket(
      campaign,
      cartridge,
      clipboardAction,
      localClipboardRoll?.resolution ?? null
    );
  }, [campaign, cartridge, clipboardAction, localClipboardRoll]);

  const clipboardPacketTokens = useMemo(
    () => (clipboardPacketText ? estimateTokens(clipboardPacketText) : 0),
    [clipboardPacketText]
  );

  const handleTextareaChange = (value: string) => {
    setDraftAction(value);
    const el = textareaRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
    }
  };

  const submitCurrentDraft = () => {
    const cleaned = draftAction.trim();
    if (!cleaned || status !== 'idle' || isRewriting || !campaign.alive) return;
    setDraftAction('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    onSubmitAction(cleaned);
  };

  const handleCopyClipboardPacket = async () => {
    if (!clipboardPacketText) return;
    try {
      await navigator.clipboard.writeText(clipboardPacketText);
      setCopiedPacket(true);
      window.setTimeout(() => setCopiedPacket(false), 1800);
    } catch {
      setClipboardError('Clipboard access was blocked by the browser. Select and copy manually.');
    }
  };

  const handleCommitClipboard = () => {
    if (!clipboardAction) return;
    setClipboardError(null);
    const err = onCommitClipboardJson(clipboardAction, clipboardJson, localClipboardRoll);
    if (err) {
      setClipboardError(err);
    } else {
      setClipboardJson('');
    }
  };

  const toggleFootnote = (beatId: string) => {
    const isLatestBeat = campaign.beats[campaign.beats.length - 1]?.id === beatId;
    const willOpen = !expandedFootnotes[beatId];
    setExpandedFootnotes((prev) => ({
      ...prev,
      [beatId]: !prev[beatId],
    }));
    if (isLatestBeat && willOpen) {
      window.setTimeout(() => {
        feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }, 40);
    }
  };

  const computedStakesPreview = useMemo(() => {
    if (!pendingTurn || !pendingTurn.adjudication.requiresRoll) return null;
    const adj = pendingTurn.adjudication;
    const baseTarget = cartridge.rules.difficultyTargets[adj.difficulty];
    const statBonus = campaign.stats[adj.stat];
    const woundPenalty = WOUND_PENALTIES[campaign.woundLevel];
    const target = Math.max(5, Math.min(95, baseTarget + statBonus + woundPenalty));
    return { baseTarget, statBonus, woundPenalty, target };
  }, [campaign.stats, campaign.woundLevel, cartridge.rules.difficultyTargets, pendingTurn]);

  const isBusy = status !== 'idle' || isRewriting;

  const providerStatusText = useMemo(() => {
    if (isRewriting) {
      return 'Rewriting latest beat...';
    }
    if (settings.mode === 'clipboard') {
      return 'Clipboard';
    }
    if (lastCallMeta?.fellBackFrom) {
      return `${shortenModelName(lastCallMeta.modelUsed)} · ~${lastCallMeta.estimatedTokens.toLocaleString()} tok`;
    }
    if (lastCallMeta) {
      const tokPart =
        lastCallMeta.estimatedTokens > 0
          ? ` · ~${lastCallMeta.estimatedTokens.toLocaleString()} tok`
          : '';
      return `${shortenModelName(lastCallMeta.modelUsed)}${tokPart}${
        lastCallMeta.linterRewrote ? ' · Edited' : ''
      }`;
    }
    if (settings.mode === 'ollama') {
      return `Ollama · ${settings.ollamaModel}`;
    }
    const writerShort = shortenModelName(settings.writerModel || settings.primaryModel);
    const refShort = shortenModelName(settings.refereeModel || settings.primaryModel);
    return writerShort === refShort ? writerShort : `${writerShort} / ${refShort}`;
  }, [
    isRewriting,
    lastCallMeta,
    settings.mode,
    settings.ollamaModel,
    settings.primaryModel,
    settings.refereeModel,
    settings.writerModel,
  ]);

  const proseSizeClass = FONT_SIZE_CLASSES[readerFontSize];

  return (
    <div className="flex flex-col min-h-[calc(100dvh-3rem)] bg-[#131210] text-[#e8e2d5]">
      {/* Chronological Dark-Paperback Thriller Page */}
      <main className="flex-1 w-full max-w-[62ch] mx-auto px-5 sm:px-7 pt-7 sm:pt-10 pb-10">
        <div className={pureBookMode ? 'space-y-4' : 'space-y-6'}>
          {campaign.beats.map((beat, index) => {
            const prevBeat = index > 0 ? campaign.beats[index - 1] : null;
            const isOpening = index === 0;
            const locationChanged =
              !isOpening &&
              prevBeat !== null &&
              normalizeLocationKey(prevBeat.location) !== normalizeLocationKey(beat.location);
            const isLatest = index === campaign.beats.length - 1;
            const paragraphs = beat.prose
              .split(/\n{2,}/)
              .map((p) => p.trim())
              .filter(Boolean);

            const hasMechanicsFootnote = Boolean(beat.roll) || beat.deltaSummary.length > 0;
            const showRewriteAction = Boolean(isLatest && canRewriteLatest && onRewriteLatest);
            const hasFootnote = hasMechanicsFootnote || showRewriteAction;
            const isFootnoteOpen = Boolean(expandedFootnotes[beat.id]);
            const footnoteSummary = hasFootnote
              ? hasMechanicsFootnote
                ? summarizeFootnote(beat, cartridge)
                : { label: '§ Note', toneClass: 'text-[#8c8579]' }
              : null;

            const beatClockLabel =
              typeof beat.gameClockMinutes === 'number' && Number.isFinite(beat.gameClockMinutes)
                ? formatGameTime(beat.gameClockMinutes)
                : isOpening
                  ? formatGameTime(campaign.gameClockMinutes)
                  : '';

            const showActionCue =
              !pureBookMode && beat.turn > 0 && beat.playerAction.trim().length > 0;

            return (
              <article key={beat.id} className="space-y-3">
                {/* Turn 0 Chapter Masthead */}
                {isOpening && (
                  <header className="text-center pb-5 pt-1 space-y-2.5">
                    <p
                      className="text-[11px] uppercase tracking-[0.28em] text-[#8c8579]"
                      style={BOOK_SERIF_STYLE}
                    >
                      Chapter I
                    </p>
                    <h1
                      className="text-2xl sm:text-[26px] font-normal tracking-[0.03em] text-[#e8e2d5]"
                      style={BOOK_SERIF_STYLE}
                    >
                      {cartridge.title}
                    </h1>
                    <div className="h-px w-14 mx-auto bg-[#2d2922]" aria-hidden="true" />
                    <p className="text-[11px] uppercase tracking-[0.16em] text-[#8c8579] leading-relaxed pt-0.5">
                      {beatClockLabel ? `${beatClockLabel} — ` : ''}
                      {beat.location}
                    </p>
                  </header>
                )}

                {/* Paperback Scene Ornament & Stamp on Location Change */}
                {locationChanged && (
                  <div className="py-4 text-center space-y-2">
                    <p
                      aria-hidden="true"
                      className="text-xs tracking-[0.55em] pl-[0.55em] text-[#8c8579]/70 select-none"
                      style={BOOK_SERIF_STYLE}
                    >
                      * * *
                    </p>
                    <p className="text-[10.5px] uppercase tracking-[0.17em] text-[#8c8579]">
                      {beatClockLabel ? `${beatClockLabel} — ` : ''}
                      {beat.location}
                    </p>
                  </div>
                )}

                {/* Whispered Player Action Cue (hidden in Pure Book mode) */}
                {showActionCue && (
                  <p
                    className="text-[13px] italic leading-relaxed text-[#7d766b] mb-2.5"
                    style={BOOK_SERIF_STYLE}
                  >
                    — {beat.playerAction.trim()}
                  </p>
                )}

                {/* True Multi-Paragraph Book Prose */}
                <div
                  className={`${proseSizeClass} leading-[1.82] text-[#e8e2d5] tracking-[0.008em]`}
                  style={BOOK_SERIF_STYLE}
                >
                  {paragraphs.map((para, pIdx) => {
                    const useDropCap = isOpening && pIdx === 0;
                    const useIndent = pIdx > 0;
                    return (
                      <p
                        key={pIdx}
                        className={[
                          'mb-3.5 last:mb-0',
                          useIndent ? 'indent-4' : '',
                          useDropCap
                            ? 'first-letter:float-left first-letter:text-[3.1rem] first-letter:leading-[0.82] first-letter:pr-2.5 first-letter:pt-1 first-letter:font-normal first-letter:text-[#d97706]'
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        {para}
                      </p>
                    );
                  })}
                </div>

                {/* Closing Scene Hook on Latest Beat Only */}
                {isLatest && beat.sceneHook.trim().length > 0 && (
                  <p
                    className={`border-l-[1.5px] pl-3.5 pt-0.5 mt-4 italic leading-[1.72] ${
                      beat.tension === 'quiet'
                        ? 'border-[#8c8579]/35 text-[#cbc3b5]'
                        : 'border-[#d97706]/55 text-[#dfd6c3]'
                    } ${readerFontSize === 'lg' ? 'text-[17px]' : readerFontSize === 'sm' ? 'text-[14.5px]' : 'text-[15.5px]'}`}
                    style={BOOK_SERIF_STYLE}
                  >
                    {beat.sceneHook}
                  </p>
                )}

                {/* Whisper-Quiet Tap-to-Expand Margin Footnote */}
                {hasFootnote && footnoteSummary && (
                  <div className="pt-0.5 space-y-2">
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => toggleFootnote(beat.id)}
                        aria-expanded={isFootnoteOpen}
                        className={`inline-flex items-center gap-1.5 rounded bg-[#25231f]/80 hover:bg-[#2d2a24] px-2.5 py-1 font-mono text-[11px] tabular-nums transition-colors cursor-pointer ${footnoteSummary.toneClass}`}
                      >
                        <span>{footnoteSummary.label}</span>
                      </button>
                    </div>

                    {isFootnoteOpen && (
                      <div className="rounded-lg bg-[#1a1815] border border-[#2a2721] px-3.5 py-2.5 font-mono text-[11px] tabular-nums space-y-1.5 text-[#a59e91]">
                        {beat.roll && (
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <span className={TIER_COLORS[beat.roll.tier]}>
                                {cartridge.lexicon.statLabels[beat.roll.stat]} (
                                {DIFFICULTY_LABELS[beat.roll.difficulty]}) · Rolled{' '}
                                {beat.roll.roll} vs Target {beat.roll.target}
                              </span>
                              <span className="text-[#7d766b]">
                                {TIER_SHORT_LABELS[beat.roll.tier]}
                              </span>
                            </div>
                            <p className="text-[#8c8579]">
                              Base {beat.roll.baseTarget}
                              {beat.roll.statBonus >= 0
                                ? ` + ${cartridge.lexicon.statLabels[beat.roll.stat]} ${beat.roll.statBonus}`
                                : ` - ${Math.abs(beat.roll.statBonus)}`}
                              {beat.roll.woundPenalty < 0
                                ? ` - Wound ${Math.abs(beat.roll.woundPenalty)}`
                                : ' - Wound 0'}{' '}
                              = Target {beat.roll.target}
                            </p>
                            {beat.roll.stakes && (
                              <p className="text-[#b8b0a1] font-sans text-[11.5px] leading-snug">
                                Stakes: {beat.roll.stakes}
                              </p>
                            )}
                          </div>
                        )}

                        {beat.deltaSummary.length > 0 && (
                          <ul
                            className={`space-y-0.5 ${
                              beat.roll ? 'pt-1.5 border-t border-[#26231e]' : ''
                            }`}
                          >
                            {beat.deltaSummary.map((delta, dIdx) => (
                              <li key={dIdx} className={getDeltaTone(delta)}>
                                · {delta}
                              </li>
                            ))}
                          </ul>
                        )}

                        {showRewriteAction && (
                          <div
                            className={
                              hasMechanicsFootnote
                                ? 'pt-2 border-t border-[#26231e] flex items-center justify-between gap-2'
                                : 'flex items-center justify-between gap-2'
                            }
                          >
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={onRewriteLatest}
                              className="inline-flex items-center gap-1.5 rounded bg-[#25231f] hover:bg-[#302c25] border border-[#343029] disabled:opacity-45 px-2.5 py-1.5 font-mono text-[11px] text-[#d97706] hover:text-[#f59e0b] transition-colors cursor-pointer disabled:cursor-not-allowed"
                            >
                              <span>
                                {isRewriting
                                  ? 'Rewriting beat...'
                                  : beat.roll
                                    ? '↻ Rewrite Beat (keep roll)'
                                    : '↻ Rewrite Beat'}
                              </span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}

          {/* Live Busy Indicator */}
          {isBusy && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2.5 py-2 text-xs font-mono text-[#8c8579]"
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#d97706]" aria-hidden="true" />
              <span>
                {isRewriting
                  ? 'Rewriting latest beat...'
                  : status === 'adjudicating'
                    ? 'Weighing the odds...'
                    : 'Setting the next page...'}
              </span>
            </div>
          )}

          {/* Clipboard Bridge Panel */}
          {settings.mode === 'clipboard' && clipboardAction && (
            <section
              aria-label="Clipboard Bridge turn workflow"
              className="rounded-xl bg-[#1a1815] border border-[#2a2721] p-4 space-y-3.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <p className="text-xs font-mono text-[#d97706]">
                    Clipboard Bridge · Turn {campaign.turn + 1}
                  </p>
                  <p
                    className="italic text-sm text-[#cfc9bc] break-words"
                    style={BOOK_SERIF_STYLE}
                  >
                    — {clipboardAction.trim()}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onDismissClipboard}
                  aria-label="Cancel clipboard turn"
                  className="min-h-[40px] min-w-[40px] -mt-1 -mr-1 flex items-center justify-center rounded-lg text-[#8c8579] hover:text-[#e8e2d5] hover:bg-[#25231f] transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              {/* Optional Local Deterministic d100 Roll */}
              <div className="rounded-lg bg-[#141310] border border-[#27241e] p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs text-[#e8e2d5] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={useLocalRoll}
                      onChange={(e) => setUseLocalRoll(e.target.checked)}
                      className="w-4 h-4 accent-[#d97706] rounded cursor-pointer"
                    />
                    <span>Roll d100 Locally</span>
                  </label>
                  {localClipboardRoll && (
                    <span
                      className={`font-mono text-xs tabular-nums ${
                        TIER_COLORS[localClipboardRoll.resolution.tier]
                      }`}
                    >
                      {localClipboardRoll.resolution.roll}{' '}
                      {localClipboardRoll.resolution.roll <= localClipboardRoll.resolution.target
                        ? '≤'
                        : '>'}{' '}
                      {localClipboardRoll.resolution.target} ·{' '}
                      {TIER_SHORT_LABELS[localClipboardRoll.resolution.tier]}
                    </span>
                  )}
                </div>

                {useLocalRoll && (
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1 text-[11px] text-[#8c8579]">
                      <span>Stat</span>
                      <select
                        value={clipboardStat}
                        onChange={(e) => setClipboardStat(e.target.value as StatKey)}
                        className="w-full min-h-[38px] rounded bg-[#1a1815] border border-[#2d2a23] px-2 text-xs text-[#e8e2d5]"
                      >
                        {(['nerve', 'hands', 'eyes', 'talk'] as StatKey[]).map((key) => (
                          <option key={key} value={key}>
                            {cartridge.lexicon.statLabels[key]} (+{campaign.stats[key]})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1 text-[11px] text-[#8c8579]">
                      <span>Difficulty</span>
                      <select
                        value={clipboardDifficulty}
                        onChange={(e) =>
                          setClipboardDifficulty(e.target.value as DifficultyTier)
                        }
                        className="w-full min-h-[38px] rounded bg-[#1a1815] border border-[#2d2a23] px-2 text-xs text-[#e8e2d5]"
                      >
                        {(['routine', 'risky', 'desperate', 'suicide'] as DifficultyTier[]).map(
                          (tier) => (
                            <option key={tier} value={tier}>
                              {DIFFICULTY_LABELS[tier]} (
                              {cartridge.rules.difficultyTargets[tier]})
                            </option>
                          )
                        )}
                      </select>
                    </label>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleCopyClipboardPacket}
                className="w-full min-h-[44px] px-4 rounded-lg border border-[#343029] hover:bg-[#23201b] text-xs font-medium text-[#e8e2d5] flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                {copiedPacket ? (
                  <>
                    <Check className="w-4 h-4 text-[#4ade80]" aria-hidden="true" />
                    <span className="text-[#4ade80]">
                      Copied Micro-Context Packet (~{clipboardPacketTokens} tok)
                    </span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4 text-[#d97706]" aria-hidden="true" />
                    <span>
                      Copy Micro-Context Packet (~{clipboardPacketTokens} tok)
                    </span>
                  </>
                )}
              </button>

              <div className="space-y-1.5">
                <label
                  htmlFor="clipboard-json-input"
                  className="block text-xs text-[#8c8579]"
                >
                  Paste flat JSON reply from any AI chat
                </label>
                <textarea
                  id="clipboard-json-input"
                  rows={4}
                  value={clipboardJson}
                  onChange={(e) => {
                    setClipboardJson(e.target.value);
                    if (clipboardError) setClipboardError(null);
                  }}
                  placeholder='{"physicalFacts":"...","location":"","minutesElapsed":2,"sceneTension":"tense","sceneActors":[],"sceneLandmarks":[],"prose":"...","sceneHook":"...","currencyDirtyDelta":0,"currencyCleanDelta":0,"heatDelta":0,"woundDelta":0,"setBleeding":"none","addItems":[],"removeItemNames":[],"clockDeltas":[],"npcUpdates":[],"newCanonFact":""}'
                  className="w-full rounded-lg bg-[#131210] border border-[#2d2a23] focus:border-[#d97706] focus:outline-none p-2.5 font-mono text-xs text-[#e8e2d5] placeholder:text-[#5c574e] resize-y"
                />
              </div>

              {clipboardError && (
                <p role="alert" className="text-xs font-mono text-[#ef4444]">
                  {clipboardError}
                </p>
              )}

              <button
                type="button"
                onClick={handleCommitClipboard}
                disabled={clipboardJson.trim().length === 0}
                className="w-full min-h-[44px] px-4 rounded-lg bg-[#d97706] hover:bg-[#b45309] disabled:opacity-45 disabled:hover:bg-[#d97706] text-[#131210] font-medium text-sm transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                Commit JSON Beat
              </button>
            </section>
          )}

          <div ref={feedEndRef} />
        </div>
      </main>

      {/* Sleek Margin Composer (Bottom Sticky Bar) */}
      <footer className="sticky bottom-0 z-20 bg-[#131210]/95 backdrop-blur-md border-t border-[#26231e]">
        <div className="w-full max-w-[62ch] mx-auto px-5 sm:px-7 py-2.5 space-y-2">
          {/* Inline Stakes & Roll Pause Card directly above composer */}
          {pendingTurn && status === 'idle' && (
            <section
              aria-label={
                pendingTurn.adjudication.impossibleReason
                  ? 'Action blocked'
                  : 'Stakes and roll check'
              }
              className="rounded-xl bg-[#1a1815] border border-[#2e2a23] p-3.5 space-y-2.5"
            >
              {pendingTurn.adjudication.impossibleReason ? (
                <>
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      className="w-4 h-4 text-[#d97706] shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <div className="space-y-1 min-w-0">
                      <p className="text-[11px] font-mono uppercase tracking-wider text-[#d97706]">
                        Move Blocked
                      </p>
                      <p
                        className="text-[15px] leading-relaxed text-[#e8e2d5]"
                        style={BOOK_SERIF_STYLE}
                      >
                        {pendingTurn.adjudication.impossibleReason}
                      </p>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={onBackOutRoll}
                      className="min-h-[44px] px-4 rounded-lg border border-[#343029] hover:bg-[#23201b] text-xs font-medium text-[#e8e2d5] transition-colors cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </>
              ) : (
                computedStakesPreview && (
                  <>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="flex items-center gap-2 font-mono text-xs">
                        <Dices className="w-4 h-4 text-[#d97706] shrink-0" aria-hidden="true" />
                        <span className="text-[#e8e2d5] font-medium">
                          {cartridge.lexicon.statLabels[pendingTurn.adjudication.stat]} ·{' '}
                          {DIFFICULTY_LABELS[pendingTurn.adjudication.difficulty]}
                        </span>
                      </div>
                      <span className="font-mono text-xs text-[#d97706] tabular-nums">
                        Target ≤ {computedStakesPreview.target}
                      </span>
                    </div>

                    <p className="font-mono text-[11px] text-[#8c8579] tabular-nums">
                      Base {computedStakesPreview.baseTarget}
                      {computedStakesPreview.statBonus >= 0
                        ? ` + ${computedStakesPreview.statBonus} ${cartridge.lexicon.statLabels[pendingTurn.adjudication.stat]}`
                        : ` - ${Math.abs(computedStakesPreview.statBonus)}`}
                      {computedStakesPreview.woundPenalty < 0
                        ? ` - ${Math.abs(computedStakesPreview.woundPenalty)} wound`
                        : ''}
                    </p>

                    <p
                      className="text-[15px] leading-relaxed text-[#e8e2d5]"
                      style={BOOK_SERIF_STYLE}
                    >
                      <span className="text-[#d97706] not-italic font-sans text-xs font-medium mr-1.5">
                        On fail:
                      </span>
                      {pendingTurn.adjudication.stakes || 'Things go sideways fast.'}
                    </p>

                    <div className="flex items-center gap-2.5 pt-0.5">
                      <button
                        type="button"
                        onClick={onCommitRoll}
                        className="flex-1 min-h-[44px] px-4 rounded-lg bg-[#d97706] hover:bg-[#b45309] active:scale-[0.99] text-[#131210] font-medium text-sm transition-colors flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                      >
                        <Dices className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>Roll 3D Dice</span>
                      </button>
                      <button
                        type="button"
                        onClick={onBackOutRoll}
                        className="min-h-[44px] px-4 rounded-lg border border-[#343029] hover:bg-[#23201b] text-sm text-[#cfc8ba] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Back Out
                      </button>
                    </div>
                  </>
                )
              )}
            </section>
          )}

          {turnError && (
            <div
              role="alert"
              className="flex items-start justify-between gap-2 rounded-lg bg-[#231515] border border-[#dc2626]/40 px-3 py-2 text-xs text-[#fca5a5]"
            >
              <span className="break-words">{turnError}</span>
              <button
                type="button"
                onClick={onDismissError}
                aria-label="Dismiss error"
                className="shrink-0 p-1 text-[#fca5a5] hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          {!campaign.alive ? (
            <div className="rounded-xl bg-[#1a1514] border border-[#dc2626]/40 p-4 space-y-3">
              <div className="space-y-1">
                <p className="font-mono text-xs uppercase tracking-[0.2em] text-[#dc2626]">
                  FLATLINED
                </p>
                <p
                  className="text-[15px] leading-relaxed text-[#e8e2d5]"
                  style={BOOK_SERIF_STYLE}
                >
                  {campaign.deathCause || 'Caldera Bay claimed another operator.'}
                </p>
                <p className="font-mono text-[11px] text-[#8c8579] tabular-nums">
                  {campaign.operatorName} · Survived {campaign.turn} turn
                  {campaign.turn === 1 ? '' : 's'} · {campaign.location}
                </p>
              </div>

              {onStartLegacyRunner ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    onStartLegacyRunner(legacyCallsign);
                    setLegacyCallsign('');
                  }}
                  className="space-y-2 pt-1"
                >
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <input
                      type="text"
                      maxLength={24}
                      aria-label="New runner callsign"
                      value={legacyCallsign}
                      onChange={(e) => setLegacyCallsign(e.target.value)}
                      placeholder="New runner callsign..."
                      className="flex-1 min-h-[44px] rounded-lg bg-[#131210] border border-[#2f2a24] focus:border-[#d97706] focus:outline-none px-3 text-sm text-[#e8e2d5] placeholder:text-[#6e685d]"
                    />
                    <button
                      type="submit"
                      className="min-h-[44px] px-4 rounded-lg bg-[#d97706] hover:bg-[#b45309] text-xs font-semibold text-[#131210] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      New Runner, Same City
                    </button>
                  </div>
                  <p className="text-[11px] font-mono text-[#8c8579]">
                    3 hours later · Clocks, grudges &amp; canon carry over
                  </p>
                </form>
              ) : null}

              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#2a2320]">
                <button
                  type="button"
                  onClick={onOpenCaseForUndo}
                  className="flex-1 min-h-[40px] px-3 rounded-lg border border-[#343029] hover:bg-[#23201b] text-xs font-medium text-[#cfc8ba] transition-colors whitespace-nowrap cursor-pointer"
                >
                  Case / Undo
                </button>
                <button
                  type="button"
                  onClick={onStartNewOperator}
                  className="min-h-[40px] px-3 rounded-lg border border-[#343029] hover:bg-[#241616] text-xs font-medium text-[#9a9488] hover:text-[#fca5a5] transition-colors whitespace-nowrap cursor-pointer"
                >
                  Fresh Wipe
                </button>
              </div>
            </div>
          ) : (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submitCurrentDraft();
                }}
                className="flex items-end gap-2"
              >
                <textarea
                  ref={textareaRef}
                  id="player-action-input"
                  aria-label="Write your next move"
                  rows={1}
                  value={draftAction}
                  disabled={isBusy || Boolean(pendingTurn)}
                  onChange={(e) => handleTextareaChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      submitCurrentDraft();
                    }
                  }}
                  placeholder={
                    isRewriting
                      ? 'Rewriting latest beat...'
                      : pendingTurn
                        ? 'Resolve stakes above before acting...'
                        : 'Write your next move...'
                  }
                  className="flex-1 min-h-[44px] max-h-[128px] rounded-xl bg-[#181613] border border-[#28251f] focus:border-[#d97706]/80 focus:outline-none px-3.5 py-2.5 text-[15px] text-[#e8e2d5] placeholder:text-[#6e685d] resize-none leading-snug disabled:opacity-50 transition-colors"
                />
                <button
                  type="submit"
                  disabled={isBusy || Boolean(pendingTurn) || draftAction.trim().length === 0}
                  aria-label="Submit action"
                  className="min-h-[44px] min-w-[44px] rounded-xl bg-[#d97706] hover:bg-[#b45309] disabled:opacity-35 disabled:hover:bg-[#d97706] text-[#131210] flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:cursor-not-allowed"
                >
                  <ArrowUp className="w-5 h-5" aria-hidden="true" />
                </button>
              </form>

              {/* Minimal 1-Line Reader Utility Strip */}
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#8c8579]">
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="truncate tabular-nums hover:text-[#e8e2d5] transition-colors cursor-pointer text-left py-1"
                  title="Open AI Rig settings"
                >
                  {providerStatusText}
                </button>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={onTogglePureBookMode}
                    aria-pressed={pureBookMode}
                    title={
                      pureBookMode
                        ? 'Pure Book mode: past actions hidden'
                        : 'Log mode: past actions shown'
                    }
                    className={`px-2 py-0.5 rounded border text-[10.5px] transition-colors whitespace-nowrap cursor-pointer ${
                      pureBookMode
                        ? 'border-[#d97706]/50 bg-[#d97706]/15 text-[#d97706]'
                        : 'border-[#2a2721] bg-[#1a1815] text-[#8c8579] hover:text-[#e8e2d5]'
                    }`}
                  >
                    {pureBookMode ? 'Book' : 'Log'}
                  </button>
                  <button
                    type="button"
                    onClick={onCycleFontSize}
                    aria-label={`Cycle reader font size (currently ${readerFontSize})`}
                    title={`Font size: ${readerFontSize.toUpperCase()} (tap to cycle)`}
                    className="px-2 py-0.5 rounded border border-[#2a2721] bg-[#1a1815] text-[10.5px] text-[#8c8579] hover:text-[#e8e2d5] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {FONT_SIZE_BADGE[readerFontSize]}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}
