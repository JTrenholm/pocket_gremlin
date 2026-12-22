import { formatGameTime } from './gatekeeper';
import type {
  CampaignState,
  SceneLandmark,
  WorldCartridge,
  WorldClock,
} from './types';

function normLoc(location: string): string {
  return location
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function createLegacyRunner(
  deadState: CampaignState,
  cartridge: WorldCartridge,
  newOperatorName: string
): CampaignState {
  const cleanName = newOperatorName.trim() || 'New Runner';
  const baseMinutes = Number.isFinite(deadState.gameClockMinutes)
    ? deadState.gameClockMinutes
    : (cartridge.startingClockMinutes ?? 14);
  const nextMinutes = Math.max(0, Math.floor(baseMinutes)) + 180;

  const deathReason = deadState.deathCause.trim() || 'killed on a bad run';
  const legacyFact = `${deadState.operatorName} died at ${deadState.location} (${deathReason}) after ${deadState.turn} turns. Word is already moving through the district.`;

  let nextArcSummary = deadState.arcSummary.trim();
  let nextCanonFacts = [...deadState.canonFacts, legacyFact];
  if (nextCanonFacts.length > 12) {
    const oldestFour = nextCanonFacts.slice(0, 4).join(' ');
    nextArcSummary = nextArcSummary
      ? `${nextArcSummary} ${oldestFour}`.slice(-420)
      : oldestFour.slice(-420);
    nextCanonFacts = nextCanonFacts.slice(4);
  }

  const cooledHeat = Math.max(0, Math.floor((Number.isFinite(deadState.heat) ? deadState.heat : 0) * 0.25));
  const nextRng = ((deadState.rngState ^ 0x9e3779b9) >>> 0) || 1;
  const nextTension = cartridge.startingTension ?? 'tense';

  const nextLandmarks: SceneLandmark[] = (cartridge.initialLandmarks ?? []).map((lm) => ({
    ...lm,
  }));

  const diedAtStart =
    normLoc(deadState.location) === normLoc(cartridge.startingLocation);

  if (diedAtStart && nextLandmarks.length < 5) {
    nextLandmarks.push({
      name: 'Yellow Tape & Dark Oil-Mixed Stain',
      distance: 'Near the curb',
      state: `Leftover trace from ${deadState.operatorName}'s last night`,
    });
  }

  const openingLead = diedAtStart
    ? `Three hours after ${deadState.operatorName} went down here at ${cartridge.startingLocation}, wet pavement still holds the stink of diesel and harbor brine along the curb.`
    : `Three hours after ${deadState.operatorName} went down at ${deadState.location}, wet pavement still holds the stink of diesel and harbor brine around ${cartridge.startingLocation}.`;

  const openingProse = [
    `${openingLead} Crews along the docks already trade quiet rumors about who took the fall, and every bolt-hole door stays chained twice as tight tonight.`,
    `You check the weight of your kit under the streetlamp while damp air settles over the brickwork. Whatever ${deadState.operatorName} left unfinished is still in play, and the same players are already moving to claim the gap before sunrise.`,
  ].join('\n\n');

  const now = Date.now();

  return {
    schemaVersion: 1,
    cartridgeId: cartridge.id,
    operatorName: cleanName,
    turn: 0,
    rngState: nextRng,
    alive: true,
    deathCause: '',
    location: cartridge.startingLocation,
    gameClockMinutes: nextMinutes,
    sceneTension: nextTension,
    dirtyCurrency: cartridge.startingDirty,
    cleanCurrency: cartridge.startingClean,
    heat: cooledHeat,
    woundLevel: 0,
    bleeding: false,
    bleedCounter: 0,
    stats: { ...cartridge.rules.baseStats },
    inventory: cartridge.startingItems.map((item) => ({ ...item })),
    npcs: deadState.npcs.map((npc) => ({ ...npc })),
    clocks: deadState.clocks.map((clock) => ({ ...clock })),
    sceneActors: (cartridge.initialSceneActors ?? []).map((actor) => ({ ...actor })),
    sceneLandmarks: nextLandmarks,
    arcSummary: nextArcSummary,
    canonFacts: nextCanonFacts,
    beats: [
      {
        id: `beat-0-legacy-${now}`,
        turn: 0,
        playerAction: '',
        prose: openingProse,
        sceneHook: cartridge.openingHook,
        location: cartridge.startingLocation,
        gameClockMinutes: nextMinutes,
        tension: nextTension,
        deltaSummary: [],
        timestamp: now,
      },
    ],
    undoStack: [],
    updatedAt: now,
  };
}

export function exportNovelMarkdown(
  state: CampaignState,
  cartridge: WorldCartridge
): string {
  const startMinutes = state.beats[0]?.gameClockMinutes ?? state.gameClockMinutes;
  const endMinutes = state.gameClockMinutes;
  const statusLabel = state.alive ? 'In Progress' : 'Flatlined';

  const parts: string[] = [
    `# ${cartridge.title}\n\n`,
    `*${state.operatorName} · ${formatGameTime(startMinutes)} — ${formatGameTime(endMinutes)} · ${statusLabel}*\n\n---\n\n`,
  ];

  let prevLoc = '';
  let prevMins = startMinutes;

  state.beats.forEach((beat, index) => {
    const beatMins =
      typeof beat.gameClockMinutes === 'number' && Number.isFinite(beat.gameClockMinutes)
        ? beat.gameClockMinutes
        : prevMins;
    const cleanProse = beat.prose.trim();

    if (index === 0) {
      parts.push(
        `## Chapter I — ${beat.location}\n*${formatGameTime(beatMins)}*\n\n${cleanProse}\n`
      );
    } else {
      const locationChanged = normLoc(beat.location) !== normLoc(prevLoc);
      const timeJumped = beatMins - prevMins >= 60;

      if (locationChanged || timeJumped) {
        parts.push(
          `\n* * *\n\n*${formatGameTime(beatMins)} — ${beat.location}*\n\n${cleanProse}\n`
        );
      } else {
        parts.push(`\n${cleanProse}\n`);
      }
    }

    prevLoc = beat.location;
    prevMins = beatMins;
  });

  const finalBeat = state.beats[state.beats.length - 1];
  if (finalBeat && finalBeat.sceneHook.trim().length > 0) {
    parts.push(`\n> *${finalBeat.sceneHook.trim()}*\n`);
  }

  if (!state.alive) {
    parts.push(`\n---\n\n**END — ${state.deathCause.trim() || 'Dead in the street'}**\n`);
  }

  return parts.join('');
}

export function getNewlyTriggeredClocks(
  prev: CampaignState,
  curr: CampaignState
): WorldClock[] {
  const prevById = new Map<string, WorldClock>();
  for (const clock of prev.clocks) {
    prevById.set(clock.id, clock);
  }

  const newlyTriggered: WorldClock[] = [];
  for (const clock of curr.clocks) {
    if (!clock.triggered) continue;
    const prior = prevById.get(clock.id);
    if (prior && !prior.triggered) {
      newlyTriggered.push({ ...clock });
    }
  }
  return newlyTriggered;
}
