import { computeSuggestedTension, formatGameTime } from './gatekeeper';
import type {
  CampaignState,
  NpcRecord,
  PromptPacket,
  RollResolution,
  SceneTension,
  WorldCartridge,
  WorldClock,
} from './types';

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function selectRelevantNpcs(state: CampaignState, maxNpcs = 3): NpcRecord[] {
  const locationLower = state.location.toLowerCase();
  const locationTokens = locationLower
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4);

  const lastBeat = state.beats[state.beats.length - 1];
  const lastBeatText = lastBeat
    ? `${lastBeat.playerAction} ${lastBeat.prose} ${lastBeat.sceneHook}`.toLowerCase()
    : '';

  const scored = state.npcs.map((npc, index) => {
    let score = 0;
    const npcLastSeen = npc.lastSeen.toLowerCase();
    const firstName = npc.name.split(/\s+/)[0]?.toLowerCase() ?? '';
    const lastName = npc.name.split(/\s+/).slice(-1)[0]?.toLowerCase() ?? '';

    if (npcLastSeen === locationLower) {
      score += 4;
    } else if (
      locationTokens.some((token) => npcLastSeen.includes(token))
    ) {
      score += 2;
    }

    if (
      (firstName.length >= 3 && lastBeatText.includes(firstName)) ||
      (lastName.length >= 3 && lastBeatText.includes(lastName))
    ) {
      score += 3;
    }

    return { npc, score, index };
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored
    .filter((entry) => entry.score > 0)
    .slice(0, maxNpcs)
    .map((entry) => entry.npc);
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 3).trimEnd()}...`;
}

function formatSceneBlocking(state: CampaignState): string {
  const actors = Array.isArray(state.sceneActors) ? state.sceneActors : [];
  if (actors.length === 0) {
    return 'No one else is physically present here.';
  }
  return actors
    .slice(0, 5)
    .map(
      (a) =>
        `- ${truncateText(a.name, 28)} | ${truncateText(a.position, 56)} | ${truncateText(a.doing, 52)} | ${truncateText(a.motive, 48)}`
    )
    .join('\n');
}

function formatSceneLandmarks(state: CampaignState): string {
  const landmarks = Array.isArray(state.sceneLandmarks) ? state.sceneLandmarks : [];
  if (landmarks.length === 0) {
    return 'None locked yet.';
  }
  return landmarks
    .slice(0, 5)
    .map(
      (l) =>
        `- ${truncateText(l.name, 32)} | ${truncateText(l.distance, 36)} | ${truncateText(l.state, 52)}`
    )
    .join('\n');
}

function resolveClockMinutes(state: CampaignState, cartridge: WorldCartridge): number {
  return typeof state.gameClockMinutes === 'number' && Number.isFinite(state.gameClockMinutes)
    ? state.gameClockMinutes
    : (cartridge.startingClockMinutes ?? 14);
}

function describeTensionWave(tension: SceneTension): string {
  if (tension === 'quiet') {
    return 'quiet (breather: aftermath/observation/choice; NO forced surprise attacker)';
  }
  if (tension === 'hot') {
    return 'hot (fast lethal pressure, immediate danger or pursuit)';
  }
  return 'tense (coiled pressure, sharp verbal friction, or watchfulness)';
}

export function buildAdjudicatorPrompt(
  state: CampaignState,
  cartridge: WorldCartridge,
  playerAction: string
): PromptPacket {
  const system = [
    `Impartial rules referee for "${cartridge.title}" (${cartridge.genreTag}). Judge ONLY legality & d100 need.`,
    'Block impossible moves (missing gear, teleporting, god-moding) via impossibleReason. Check TIME, ACTIVE SCENE BLOCKING, and SCENE LANDMARKS before setting difficulty/impossibility.',
    'Stats: nerve = violence/melee/gunplay/grit; hands = stealth/locks/sleight/mechanics; eyes = spotting/casing/aim; talk = bluff/intimidate/negotiate.',
    'NO ROLLS FOR ROUTINE TALK OR TRAVEL: Normal conversation, asking questions, walking into a public shop, or looking around a quiet room MUST set requiresRoll: false. Only set requiresRoll: true when there is active resistance, deception, danger, or a genuinely difficult skill check.',
    'For risky moves: set difficulty (routine|risky|desperate|suicide), stat, 1 sharp stakes sentence, and clockTickIds ONLY for directly triggered clocks (else []).',
    'ONLY flat JSON: {"requiresRoll":bool,"stat":"nerve|hands|eyes|talk","difficulty":"routine|risky|desperate|suicide","stakes":"","impossibleReason":"","clockTickIds":[]}',
  ].join('\n');

  const condition = `${cartridge.lexicon.woundLabels[state.woundLevel]}${state.bleeding ? ' · BLEEDING' : ''}`;
  const items =
    state.inventory.length > 0
      ? state.inventory.map((i) => `${i.name}(${i.slots}s)`).join(', ')
      : 'None';
  const clocks = state.clocks
    .filter((c) => !c.triggered)
    .map((c) => `${c.id}:${c.filled}/${c.max}`)
    .join(', ');
  const relevantNpcs = selectRelevantNpcs(state, 3);
  const npcsLine =
    relevantNpcs.length > 0
      ? relevantNpcs.map((n) => `${n.name} (${n.role}, ${n.disposition})`).join('; ')
      : 'None present';

  const clockLabel = formatGameTime(resolveClockMinutes(state, cartridge));

  const user = [
    `TIME: ${clockLabel} | LOCATION: ${state.location}`,
    `ACTIVE SCENE BLOCKING:\n${formatSceneBlocking(state)}`,
    `SCENE LANDMARKS & DISTANCES:\n${formatSceneLandmarks(state)}`,
    `CONDITION: ${condition}`,
    `INVENTORY: ${items}`,
    `ACTIVE CLOCKS: ${clocks || 'None'}`,
    `SCENE NPCS: ${npcsLine}`,
    `ACTION: ${truncateText(playerAction.trim(), 220)}`,
  ].join('\n');

  return {
    system,
    user,
    estimatedTokens: estimateTokens(system) + estimateTokens(user),
  };
}

export function buildNarratorPrompt(
  state: CampaignState,
  cartridge: WorldCartridge,
  playerAction: string,
  roll: RollResolution | null,
  pendingClockEvents: WorldClock[]
): PromptPacket {
  const system = [
    `Narrate "${cartridge.title}" (${cartridge.genreTag}). ${cartridge.settingBrief}`,
    'STATE-BEFORE-PROSE JSON ORDER (output keys in THIS order so physical reality locks first):',
    '{"physicalFacts":"1 dry sentence of exact cause/effect","location":"...","minutesElapsed":2,"sceneTension":"quiet|tense|hot","sceneActors":[{"name":"","position":"","doing":"","motive":""}],"sceneLandmarks":[{"name":"","distance":"","state":""}],"prose":"...","sceneHook":"","currencyDirtyDelta":0,"currencyCleanDelta":0,"heatDelta":0,"woundDelta":0,"setBleeding":"none","addItems":[],"removeItemNames":[],"clockDeltas":[],"npcUpdates":[],"newCanonFact":""}',
    'CRAFT: 2nd-person present ("you"), 75-155 words, 2-3 short paragraphs (\\n\\n). Hard verbs, concrete nouns, <=1 adj/noun. Never print stats/dice/HP or parrot input.',
    'DIALOGUE: When a conscious NPC is within earshot, include >=1 sharp line ("...") driven by Wants/Fears.',
    'VOICE EXAMPLE — BAD: "A deafening roar echoes down the rain-slicked alley as hot crimson paints the damp brick wall." GOOD: "The shot cracks off the brick. Something hot punches through your sleeve and spins you half-around into the fence."',
    'BANNED: shiver down spine, palpable tension, testament to, eyes narrow, smirk darkly, neon-drenched, symphony of, dance of shadows, unspoken promise/threat, blood runs cold, air crackles, hot crimson, deafening roar, piercing gaze, cold sweat, heart hammers, adrenaline surges, like a predator, "What do you do next?", "The choice is yours.", "Your move."',
    'OUTCOME: crit_success = decisive win+edge; success = clean win+control (never ambush-negate); partial = MANDATORY "Yes, but..." (core goal succeeds + sharp cost); fail = fails+stakes hit; crit_fail = hard fail+ugly twist.',
    'CAUSALITY & BLOCKING: Obey ACTIVE SCENE BLOCKING & SCENE LANDMARKS. Only listed or logically entering actors may act—no invented stowaways. Never re-open an exited car door; clarify who leaves vs stays and drop departed actors. Start on immediate action (no weather recap/echoed openings/stale distances). Update sceneActors & sceneLandmarks at beat end ([] if alone/new room).',
    'NO PLAYER PUPPETING: Narrate ONLY what the player explicitly typed and the world\'s immediate reaction. Never make the player pocket an item, accept a job, leave a room, or agree to a deal they did not type.',
    'CONCRETE LOGIC: Never hand the player a vague "mystery parcel" or cryptic hint when they ask a direct question. If an NPC offers work, a trade, or an item, they must state concretely what the job is, what the item is, and what it pays.',
    'END ON THE SCENE, NOT A COMMAND: Set sceneHook to "" (empty string). End the final paragraph of prose on a natural beat—never suggest or command what the player should do next.',
    'CLOCKS & HEAT: clockDeltas [] unless directly triggered. heatDelta: 0 on quiet/unwitnessed moves; raise Heat ONLY on police, cameras, sirens, gunshots, or witnesses. Respect SUGGESTED PACING WAVE.',
  ].join('\n');

  const relevantNpcs = selectRelevantNpcs(state, 3).map((n) => ({
    name: n.name,
    role: truncateText(n.role, 26),
    disp: n.disposition,
    wants: truncateText(n.wants, 44),
    fears: truncateText(n.fears, 40),
    leverage: truncateText(n.leverage, 44),
  }));

  const tier1Ledger = JSON.stringify({
    loc: state.location,
    cash: {
      dirty: state.dirtyCurrency,
      clean: state.cleanCurrency,
    },
    heat: state.heat,
    cond: {
      wound: cartridge.lexicon.woundLabels[state.woundLevel],
      bleeding: state.bleeding,
    },
    items: state.inventory.map((i) => `${i.name}(${i.slots}s)`),
    clocks: state.clocks.map((c) => `${c.id}:${c.filled}/${c.max}${c.triggered ? '!' : ''}`),
    npcs: relevantNpcs,
  });

  const canonList = state.canonFacts
    .slice(-12)
    .map((fact) => `- ${truncateText(fact, 48)}`)
    .join('\n');

  const recentBeats = state.beats
    .slice(-2)
    .map((b) => `[T${b.turn}] ${truncateText(b.prose, 240)}`)
    .join('\n');

  const clockEventBlock =
    pendingClockEvents.length > 0
      ? `MANDATORY CLOCK EVENTS:\n${pendingClockEvents
          .map((c) => `- ${c.label}: ${c.onFullPrompt}`)
          .join('\n')}`
      : '';

  const tierDirective = roll
    ? roll.tier === 'partial'
      ? ' [MANDATORY YES-BUT: core objective succeeds, immediate cost hits]'
      : roll.tier === 'crit_success'
        ? ' [DECISIVE WIN + BONUS EDGE]'
        : roll.tier === 'crit_fail'
          ? ' [HARD FAILURE + UGLY TWIST]'
          : ''
    : '';

  const outcomeLine = roll
    ? `OUTCOME: ${roll.tier.toUpperCase()}${tierDirective} (roll ${roll.roll} vs target ${roll.target} on ${roll.stat}/${roll.difficulty}). Stakes: ${roll.stakes}`
    : 'OUTCOME: AUTOMATIC (no roll required)';

  const clockLabel = formatGameTime(resolveClockMinutes(state, cartridge));
  const suggestedTension = computeSuggestedTension(state, roll ?? undefined);

  const sections = [
    `TIME: ${clockLabel} | SUGGESTED PACING WAVE: ${describeTensionWave(suggestedTension)}`,
    `TIER1_LEDGER: ${tier1Ledger}`,
    `SCENE LANDMARKS & DISTANCES:\n${formatSceneLandmarks(state)}`,
    `ACTIVE SCENE BLOCKING:\n${formatSceneBlocking(state)}`,
    `TIER2_ARC: ${state.arcSummary ? truncateText(state.arcSummary, 200) : 'Opening chapter.'}`,
    `TIER2_CANON:\n${canonList || '- None yet.'}`,
    `TIER3_RECENT:\n${recentBeats}`,
  ];

  if (clockEventBlock) {
    sections.push(clockEventBlock);
  }

  sections.push(`ACTION: ${truncateText(playerAction.trim(), 220)}`);
  sections.push(outcomeLine);

  const user = sections.join('\n\n');

  return {
    system,
    user,
    estimatedTokens: estimateTokens(system) + estimateTokens(user),
  };
}

export function buildClipboardPacket(
  state: CampaignState,
  cartridge: WorldCartridge,
  playerAction: string,
  roll: RollResolution | null
): string {
  const packet = buildNarratorPrompt(state, cartridge, playerAction, roll, []);
  const clockLabel = formatGameTime(resolveClockMinutes(state, cartridge));
  return [
    '=== POCKET GREMLIN // CLIPBOARD BRIDGE PACKET ===',
    `Cartridge: ${cartridge.title} v${cartridge.version} | Turn ${state.turn + 1} | ${clockLabel} | ~${packet.estimatedTokens} tokens`,
    '',
    '--- SYSTEM INSTRUCTIONS (STATE-BEFORE-PROSE JSON ORDER) ---',
    packet.system,
    '',
    '--- TURN CONTEXT (CLOCK, LANDMARKS & BLOCKING INCLUDED) ---',
    packet.user,
    '',
    '--- REPLY WITH VALID FLAT JSON ONLY (physicalFacts, location, minutesElapsed, sceneTension, sceneActors, sceneLandmarks, prose, sceneHook, ...) ---',
  ].join('\n');
}
